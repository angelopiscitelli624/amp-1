import "server-only";

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { readReleasePin } from "./comparison-inputs";
import type { Contributor } from "./contributor-permissions";
import type { Provenance } from "./graph-types";
import { executeIntervention, forecastIntervention, interventionForecastResponse, readInterventionAssignments } from "./intervention-forecast";
import type { ReleasePin } from "./release-types";
import { getRelease } from "./releases";
import type { Provenance as WriteProvenance } from "./write-handler";
import { checkFields, KnowledgeWriteError, object, revision, string, uuid } from "./write-input";
import { nextRevision } from "./write-records";

type Reader = Pick<PoolClient, "query">;
type ScenarioPin = { id: string; version: number };
type Forecast = ReturnType<typeof forecastIntervention>;
type Scenario = ScenarioPin & {
  previousVersion: number | null;
  label: string;
  snapshot: {
    format: 1;
    release: ReleasePin;
    conditions: ReturnType<typeof readConditions>;
    forecast: Forecast;
  };
  provenance: Provenance & { authorizationRole?: Contributor["role"] };
};
type StoredScenario = Omit<Scenario, "snapshot"> & {
  snapshot: Scenario["snapshot"] & { executionRequest?: ReturnType<typeof executeIntervention>["execution"]["request"] };
};

const summaryFields = `scenario_id as id, version, previous_version as "previousVersion", label,
  (jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', published_at)
   || jsonb_strip_nulls(jsonb_build_object('contributorId', contributor_id, 'authorizationRole', authorization_role))) as provenance`;

function readCondition(value: unknown) {
  const input = object(value);
  checkFields(input, ["assumptions", "assignments"], "Scenario condition");
  return { assumptions: string(input, "assumptions"), assignments: readInterventionAssignments(input) };
}

function readConditions(value: unknown) {
  const input = object(value);
  checkFields(input, ["policy", "market"], "Scenario conditions");
  return { policy: readCondition(input.policy), market: readCondition(input.market) };
}

function scenarioAssignments(conditions: ReturnType<typeof readConditions>) {
  return { assignments: [...conditions.policy.assignments, ...conditions.market.assignments] };
}

async function getScenarioRelease(client: Reader, pin: ReleasePin) {
  const release = await getRelease(client, pin.id);
  if (release.snapshotSha256 !== pin.snapshotSha256) {
    throw new KnowledgeWriteError(422, "The scenario must pin the exact model release fingerprint.");
  }
  return release;
}

async function readStoredScenario(client: Reader, { id, version }: ScenarioPin) {
  const { rows: [record] } = await client.query<StoredScenario>(
    `select ${summaryFields}, snapshot from scientific_knowledge.structural_scenario_revisions
     where (scenario_id, version) = ($1, $2)`, [id, version],
  );
  if (!record) throw new KnowledgeWriteError(404, "Structural scenario version was not found.");
  return record;
}

export async function getStructuralScenario(client: Reader, pin: ScenarioPin): Promise<Scenario> {
  const record = await readStoredScenario(client, pin);
  const snapshot = { ...record.snapshot };
  delete snapshot.executionRequest;
  return { ...record, snapshot };
}

export async function listStructuralScenarios(client: Reader, releaseId: string) {
  const { rows } = await client.query<Omit<Scenario, "snapshot">>(
    `select ${summaryFields} from scientific_knowledge.structural_scenario_revisions
     where release_id = $1 order by published_at desc, scenario_id, version desc`, [releaseId],
  );
  return { scenarios: rows };
}

export async function publishStructuralScenario(client: Reader, input: Record<string, unknown>, provenance: WriteProvenance, principal: Contributor) {
  checkFields(input, ["scenarioId", "expectedVersion", "label", "release", "conditions", "source", "rationale"], "Structural scenario");
  const label = string(input, "label", 250);
  const pin = object(input.release);
  checkFields(pin, ["id", "snapshotSha256"], "Scenario release");
  const release = readReleasePin(pin);
  const conditions = readConditions(input.conditions);
  const id = "scenarioId" in input ? uuid(input, "scenarioId") : randomUUID();
  let version = 1;
  if ("scenarioId" in input) {
    const expectedVersion = revision(input, "expectedVersion");
    const { rows: [latest] } = await client.query<{ version: number; releaseId: string }>(
      `select version, release_id as "releaseId" from scientific_knowledge.structural_scenario_revisions
       where scenario_id = $1 order by version desc limit 1`, [id],
    );
    if (!latest) throw new KnowledgeWriteError(404, "Structural scenario was not found.");
    version = nextRevision(latest.version, expectedVersion);
    if (latest.releaseId !== release.id) throw new KnowledgeWriteError(422, "A scenario revision must keep its model release pin.");
  } else if ("expectedVersion" in input) {
    throw new KnowledgeWriteError(400, "expectedVersion requires a scenarioId.");
  }

  const result = executeIntervention(await getScenarioRelease(client, release), scenarioAssignments(conditions));
  const snapshot: StoredScenario["snapshot"] = { format: 1, release, conditions,
    forecast: interventionForecastResponse(result), executionRequest: result.execution.request };
  const { rows: [record] } = await client.query<Scenario>(
    `insert into scientific_knowledge.structural_scenario_revisions
       (scenario_id, version, release_id, label, snapshot, author, source, rationale, contributor_id, authorization_role)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning ${summaryFields}, snapshot - 'executionRequest' as snapshot`,
    [id, version, release.id, label, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale, principal.id, principal.role],
  );
  return record;
}

export async function replayStructuralScenario(client: Reader, pin: ScenarioPin) {
  const scenario = await readStoredScenario(client, pin);
  const { conditions, executionRequest, forecast: archived, release: releasePin } = scenario.snapshot;
  const release = await getScenarioRelease(client, releasePin);
  const input = scenarioAssignments(conditions);
  const forecast = executionRequest ?
    interventionForecastResponse(executeIntervention(release, input, executionRequest)) :
    forecastIntervention(release, input, archived.method);
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(forecast)), scenario.snapshot.forecast)) {
    throw new KnowledgeWriteError(409, "The current forecast engine did not reproduce the archived scenario.");
  }
  return { id: scenario.id, version: scenario.version, forecast };
}

export async function compareStructuralScenarios(client: Reader, referencePin: ScenarioPin, alternativePin: ScenarioPin) {
  if (referencePin.id === alternativePin.id && referencePin.version === alternativePin.version) {
    throw new KnowledgeWriteError(400, "Select two distinct scenario versions.");
  }
  const [reference, alternative] = await Promise.all(
    [referencePin, alternativePin].map((pin) => getStructuralScenario(client, pin)),
  );
  const left = reference.snapshot.forecast;
  const right = alternative.snapshot.forecast;
  if (!isDeepStrictEqual(reference.snapshot.release, alternative.snapshot.release) ||
      !isDeepStrictEqual(left.method, right.method) || !isDeepStrictEqual(left.intervened.entityIds, right.intervened.entityIds)) {
    throw new KnowledgeWriteError(422, "Compare scenarios with the same model release, forecast method, and indexed variables.");
  }
  const results = left.variables.map((variable, index) => {
    const referenceMean = left.intervened.mean[index];
    const alternativeMean = right.intervened.mean[index];
    const meanDifference = alternativeMean - referenceMean;
    if (!Number.isFinite(meanDifference)) throw new KnowledgeWriteError(422, "Scenario differences must be finite.");
    return {
      ...variable, referenceMean, alternativeMean, meanDifference,
      referenceVariance: left.intervened.covariance[index][index],
      alternativeVariance: right.intervened.covariance[index][index],
    };
  });
  const differences = new Map(left.intervened.entityIds.map((id, index) => [id, results[index].meanDifference]));
  results.sort((a, b) => (a.referencePeriod?.start ?? "").localeCompare(b.referencePeriod?.start ?? "") ||
    (a.referencePeriod?.end ?? "").localeCompare(b.referencePeriod?.end ?? ""));
  const aggregateDifferences = left.aggregateEffects?.map(({ variableId, source, contributions }) => ({
    variableId, source, meanDifference: differences.get(variableId)!,
    contributions: contributions.map(({ variableId, weight }) => {
      const subgroupMeanDifference = differences.get(variableId)!;
      return { variableId, weight, subgroupMeanDifference, weightedMeanDifference: weight * subgroupMeanDifference };
    }),
  }));
  function summary({ id, version, label, snapshot }: Scenario) {
    return { id, version, label, conditions: snapshot.conditions };
  }
  return { release: reference.snapshot.release, method: left.method, reference: summary(reference),
    alternative: summary(alternative), results, ...(aggregateDifferences && { aggregateDifferences }) };
}
