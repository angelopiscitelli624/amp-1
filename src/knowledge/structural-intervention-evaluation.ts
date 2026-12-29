import "server-only";

import type { PoolClient } from "pg";
import { getDatasetEvidence } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { forecastScoring, recordForecastScoreInputs, scoreForecasts } from "./forecast-score-comparison";
import type { ScientificRelease } from "./release-types";
import { getRelease } from "./releases";
import { projectStructuralScenario, readForecastChanges, type ArchivedStructuralForecast } from "./structural-forecast";
import type { Provenance } from "./write-handler";
import { finiteNumber, KnowledgeWriteError, list, object, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
const fields = `
  id, slug, snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance
`;

export function sourceUrl(input: Record<string, unknown>, key: string) {
  const value = string(input, key, 2_000);
  if (!URL.canParse(value) || !["http:", "https:"].includes(new URL(value).protocol)) {
    throw new KnowledgeWriteError(400, `${key} must be an HTTP or HTTPS URL.`);
  }
  return value;
}

function readPolicy(value: unknown) {
  const input = object(value);
  const effectiveDate = string(input, "effectiveDate", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || !Number.isFinite(Date.parse(effectiveDate)) ||
      new Date(effectiveDate).toISOString().slice(0, 10) !== effectiveDate) {
    throw new KnowledgeWriteError(400, "Supply the policy effective date as YYYY-MM-DD.");
  }
  return {
    label: string(input, "label", 250),
    jurisdiction: string(input, "jurisdiction", 250),
    effectiveDate,
    implementation: string(input, "implementation"),
    implementationSourceUrl: sourceUrl(input, "implementationSourceUrl"),
    reportedResults: list(input, "reportedResults", (result) => ({
      label: string(result, "label", 250), value: finiteNumber(result, "value"), unit: string(result, "unit", 100),
      scope: string(result, "scope"), sourceUrl: sourceUrl(result, "sourceUrl"),
    })),
  };
}

function projectRetrospectiveRelease(
  release: ScientificRelease, evidenceIds: string[], changes: { entityId: string; change: number }[],
  outcome: DatasetEvidence,
) {
  if (release.domainId !== outcome.domainId || release.snapshot.structuralEvidence?.some(({ id }) => id === outcome.id)) {
    throw new KnowledgeWriteError(422, "Use a separate outcome record in the same domain as the forecast release.");
  }
  return projectStructuralScenario(release, evidenceIds, changes, outcome);
}

export function readStructuralScenario(value: unknown) {
  const input = object(value);
  return { changes: readForecastChanges(input), assumptions: string(input, "assumptions"), sourceUrl: sourceUrl(input, "sourceUrl") };
}

export type StructuralInterventionEvaluation = {
  id: string;
  slug: string;
  snapshot: {
    kind: "retrospective-replay";
    policy: ReturnType<typeof readPolicy>;
    scenario: { assumptions: string; sourceUrl: string; changes: { entityId: string; change: number }[] };
    anchorEvidence: DatasetEvidence[];
    outcome: DatasetEvidence;
    forecasts: (ArchivedStructuralForecast & { observedMinusForecast: number })[];
    comparisonInputs?: ReturnType<typeof recordForecastScoreInputs<typeof forecastScoring.retrospective>>;
    design: string;
    limitations: string;
  };
};

export async function readStructuralInterventionEvaluation(client: Reader, caseSlug: string) {
  const { rows: [record] } = await client.query<StructuralInterventionEvaluation>(
    `select ${fields} from scientific_knowledge.structural_intervention_evaluations where slug = $1`, [caseSlug],
  );
  if (!record) throw new KnowledgeWriteError(404, "Structural intervention evaluation was not found.");
  const { snapshot } = record;
  snapshot.comparisonInputs ??= recordForecastScoreInputs(forecastScoring.retrospective, snapshot.forecasts, snapshot.outcome);
  return record;
}

export async function writeStructuralInterventionEvaluation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const caseSlug = slug(input);
  const policy = readPolicy(input.policy);
  const scenario = readStructuralScenario(input.scenario);
  const outcomeId = uuid(input, "outcomeEvidenceId");
  const [firstId, secondId] = [uuid(input, "firstReleaseId"), uuid(input, "secondReleaseId")];
  if (firstId === secondId) throw new KnowledgeWriteError(400, "Select two distinct forecast releases.");
  if (!Array.isArray(input.anchorEvidenceIds) || !input.anchorEvidenceIds.length || input.anchorEvidenceIds.length > 64) {
    throw new KnowledgeWriteError(400, "Supply 1 to 64 pre-policy anchor evidence IDs.");
  }
  const anchorEvidenceIds = input.anchorEvidenceIds.map((id) => uuid({ id }, "id"));
  if (anchorEvidenceIds.includes(outcomeId) || new Set(anchorEvidenceIds).size !== anchorEvidenceIds.length) {
    throw new KnowledgeWriteError(400, "Anchor evidence IDs must be distinct and exclude the evaluation outcome.");
  }
  const [first, second, outcome] = await Promise.all([
    getRelease(client, firstId), getRelease(client, secondId), getDatasetEvidence(client, outcomeId),
  ]);
  const projections = [first, second].map((release) => projectRetrospectiveRelease(release, anchorEvidenceIds, scenario.changes, outcome));
  const comparisonInputs = recordForecastScoreInputs(forecastScoring.retrospective, projections, outcome);
  const scores = scoreForecasts(comparisonInputs.forecasts, comparisonInputs.outcome.value);
  const forecasts = projections.map((forecast, index) => ({ ...forecast, observedMinusForecast: scores[index].observedMinusForecast }));
  const anchorEvidence = anchorEvidenceIds.map((id) => first.snapshot.structuralEvidence!.find((record) => record.id === id));
  const snapshot = {
    kind: "retrospective-replay", policy, scenario, anchorEvidence, outcome, forecasts, comparisonInputs,
    design: string(input, "design"), limitations: string(input, "limitations"),
  };
  const { rows: [record] } = await client.query(
    `insert into scientific_knowledge.structural_intervention_evaluations
       (slug, first_release_id, second_release_id, outcome_evidence_id, snapshot, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning ${fields}`,
    [caseSlug, firstId, secondId, outcomeId, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale],
  );
  return record;
}
