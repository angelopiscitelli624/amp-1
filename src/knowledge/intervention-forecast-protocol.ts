import "server-only";

import type { PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { readReleasePin } from "./comparison-inputs";
import { rollingQueryScope } from "./daily-count-window";
import { lockForecastSource, verifiedRollingEvidence } from "./datasets";
import type { RollingDatasetWindow } from "./dataset-types";
import { forecastScoring } from "./forecast-score-comparison";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { releasePin } from "./release-types";
import { getRelease } from "./releases";
import { projectStructuralContinuation, projectStructuralScenario, type ArchivedContinuationForecast,
  type ArchivedStructuralForecast } from "./structural-forecast";
import { readStructuralScenario, sourceUrl } from "./structural-intervention-evaluation";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Program = "general" | "massachusetts-adu";
type Scenario = ReturnType<typeof readStructuralScenario>;
type Context = {
  population: string; geography: string; intervention: string; comparisonCondition: string;
  timeHorizon: { start: string; end: string };
};
type OutcomeInput = { slug: string; anchorEvidenceId: string; measure: string; collectionPeriod: string; sourceUrl: string };
type Feed = Pick<RollingDatasetWindow, "series" | "timeZone" | "kind">;
type ContinuationScenario = { kind: "continuation"; assumptions: string; sourceUrl: string };

export const forecastRegistrationTable = "scientific_knowledge.intervention_forecast_registrations";
const provenanceSql = "jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at)";
export const forecastRegistrationFields = `id, slug, domain_id as "domainId", supersedes_id as "supersedesId", snapshot,
  ${provenanceSql} as provenance`;
export type ForecastRegistration<Snapshot> = {
  id: string; slug: string; domainId: string; supersedesId: string | null; snapshot: Snapshot; provenance: RecordedProvenance;
};

export function readForecastAnchorIds(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) {
    throw new KnowledgeWriteError(400, "Supply 1 to 64 pinned anchor evidence IDs.");
  }
  const ids = value.map((id) => uuid({ id }, "id"));
  if (new Set(ids).size !== ids.length) throw new KnowledgeWriteError(400, "Anchor evidence IDs must be distinct.");
  return ids;
}

export async function loadForecastInputs(client: Reader, releaseIds: string[], evidenceIds: string[], continuation = false) {
  if (new Set(releaseIds).size !== releaseIds.length) throw new KnowledgeWriteError(400, "Select distinct forecast releases.");
  const releases = await Promise.all(releaseIds.map((id) => getRelease(client, id)));
  const [first] = releases;
  if (releases.some(({ domainId }) => domainId !== first.domainId)) {
    throw new KnowledgeWriteError(422, "Forecast releases must be in the same domain.");
  }
  const evidenceKind = continuation ? "trainingEvidence" : "structuralEvidence";
  const anchorEvidence = evidenceIds.map((id) => {
    const record = first.snapshot[evidenceKind]?.find((entry) => entry.id === id);
    if (!record || releases.some(({ snapshot }) => !snapshot[evidenceKind]?.some((entry) => entry.id === id))) {
      throw new KnowledgeWriteError(422, "Each anchor must be pinned in every forecast release.");
    }
    return record;
  });
  return { releases, domainId: first.domainId, anchorEvidence, evidenceIds };
}

export function buildForecastProtocol(
  context: Context, scenario: Scenario, outcomes: OutcomeInput[], { releases, anchorEvidence, evidenceIds }: Awaited<ReturnType<typeof loadForecastInputs>>,
) {
  const result = outcomes.map((outcome) => {
    const anchor = anchorEvidence.find(({ id }) => id === outcome.anchorEvidenceId);
    if (!anchor) throw new KnowledgeWriteError(422, "Each outcome must select a measure from the pinned anchors.");
    const { observation, transformation, target } = anchor;
    return {
      outcome: {
        ...outcome, target, rowKey: observation.rowKey, unit: observation.unit,
        transformation: { slug: transformation.slug, kind: transformation.kind, version: transformation.version },
      },
      forecast: {
        outcome: outcome.slug,
        forecasts: releases.map((release) => projectStructuralScenario(release, evidenceIds, scenario.changes, anchor)),
      },
    };
  });
  const protocol = {
    version: 1 as const, ...context, scenario, anchorEvidenceIds: evidenceIds,
    models: result[0].forecast.forecasts.map(({ release, causalAssumptions }) => ({ release: releasePin(release), causalAssumptions })),
    outcomes: result.map(({ outcome }) => outcome),
    procedure: "fixed-assignment-linear-gaussian-v1" as const,
    scoring: forecastScoring.prospective,
  };
  return { protocol, predictions: result.map(({ forecast }) => forecast) };
}

export type FixedInterventionForecastProtocol = ReturnType<typeof buildForecastProtocol>["protocol"];
type FixedProtocol = FixedInterventionForecastProtocol;
type ContinuationProtocol = Omit<FixedProtocol, "version" | "procedure" | "scenario" | "models" | "outcomes"> & {
  version: 2;
  procedure: "linear-gaussian-continuation-v1";
  scenario: ContinuationScenario;
  models: { release: ReturnType<typeof releasePin> }[];
  outcomes: (FixedProtocol["outcomes"][number] & { feed: Feed })[];
};
export type InterventionForecastProtocol = FixedProtocol | ContinuationProtocol;

async function buildContinuationProtocol(
  client: Reader, context: Context, scenario: ContinuationScenario, outcomes: OutcomeInput[],
  { releases, anchorEvidence, evidenceIds }: Awaited<ReturnType<typeof loadForecastInputs>>,
) {
  const records = new Map(releases.flatMap(({ snapshot }) =>
    [...snapshot.trainingEvidence ?? [], ...snapshot.structuralEvidence ?? []].map((record) => [record.id, record] as const)));
  const training = new Map(await Promise.all([...records.values()].map(async (record) =>
    [record.id, (await verifiedRollingEvidence(client, record)).window] as const)));
  const result = outcomes.map((input) => {
    const anchor = anchorEvidence.find(({ id }) => id === input.anchorEvidenceId);
    const window = training.get(input.anchorEvidenceId);
    if (!anchor || !window || anchor.dataset.sourceUrl !== input.sourceUrl ||
        input.collectionPeriod !== `${context.timeHorizon.start} to ${context.timeHorizon.end}` ||
        [...training.values()].some((record) => record.period.end >= context.timeHorizon.start ||
          record.series !== window.series || record.kind !== window.kind || record.timeZone !== window.timeZone ||
          (window.kind === "observed" && rollingQueryScope(record) !== rollingQueryScope(window)))) {
      throw new KnowledgeWriteError(422, "Continuation training and benchmark evidence must use one rolling feed and end before the forecast window.");
    }
    const { target, observation, transformation } = anchor;
    const feed = { series: window.series, timeZone: window.timeZone, kind: window.kind };
    return {
      outcome: { ...input, target, rowKey: observation.rowKey, unit: observation.unit, feed,
        transformation: { slug: transformation.slug, kind: transformation.kind, version: transformation.version } },
      prediction: { outcome: input.slug, forecasts: releases.map((release) => projectStructuralContinuation(release, anchor.id)) },
    };
  });
  const protocol: ContinuationProtocol = {
    version: 2, ...context, scenario, anchorEvidenceIds: evidenceIds, models: releases.map((release) => ({ release: releasePin(release) })),
    outcomes: result.map(({ outcome }) => outcome), procedure: "linear-gaussian-continuation-v1", scoring: forecastScoring.prospective,
  };
  return { protocol, predictions: result.map(({ prediction }) => prediction) };
}

type StoredProtocol =
  | (ForecastRegistration<{ protocol: FixedProtocol; forecasts: ArchivedStructuralForecast[] }> & { program: "massachusetts-adu" })
  | (ForecastRegistration<{ protocol: InterventionForecastProtocol;
      predictions: { outcome: string; forecasts: (ArchivedStructuralForecast | ArchivedContinuationForecast)[] }[] }> & { program: "general" });

export async function saveForecastRegistration<Snapshot extends { protocol: InterventionForecastProtocol }>(
  client: PoolClient, input: { slug: string; domainId: string; program: Program; releaseIds: string[];
    supersedesId?: string | null; snapshot: Snapshot },
  provenance: Provenance,
) {
  const { protocol } = input.snapshot;
  const sources = [...new Set(protocol.outcomes.map(({ sourceUrl }) => sourceUrl))].sort();
  for (const source of sources) await lockForecastSource(client, source);
  const series = protocol.version === 2 ? [...new Set(protocol.outcomes.map(({ feed }) => feed.series))].sort() : null;
  for (const feed of series ?? []) await lockForecastSource(client, feed);
  const { rows: [record] } = await client.query<ForecastRegistration<Snapshot>>(`
    insert into ${forecastRegistrationTable}
      (domain_id, slug, first_release_id, second_release_id, supersedes_id, snapshot, author, source, rationale, program)
    select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
    where case when $13::text[] is null
      then $11::date >= (clock_timestamp() at time zone 'America/New_York')::date
      else $14::date > (clock_timestamp() at time zone $15::text)::date end
      and not exists (
        select 1 from scientific_knowledge.dataset_versions as version
        join scientific_knowledge.datasets as dataset on dataset.id = version.dataset_id
        where dataset.domain_id = $1 and (
          ($13::text[] is null and version.metadata ->> 'sourceUrl' = any($12::text[]))
          or ($13::text[] is not null
            and (version.metadata #>> '{rollingWindow,series}' = any($13::text[])
              or version.metadata ->> 'sourceUrl' = any($12::text[]))
            and coalesce(version.metadata #>> '{rollingWindow,period,start}', '') <= $11::text
            and coalesce(version.metadata #>> '{rollingWindow,period,end}', '9999-12-31') >= $14::text)
        )
      )
    returning ${forecastRegistrationFields}
  `, [input.domainId, input.slug, input.releaseIds[0], input.releaseIds[1] ?? null, input.supersedesId ?? null,
    JSON.stringify(input.snapshot), provenance.author, provenance.source, provenance.rationale, input.program,
    protocol.timeHorizon.end, sources, series, protocol.timeHorizon.start,
    protocol.version === 2 ? protocol.outcomes[0].feed.timeZone : "America/New_York"]);
  if (!record) throw new KnowledgeWriteError(422, "Register an open or future forecast horizon before importing any expected outcome source.");
  return record;
}

export async function readInterventionForecast(reader: Reader, registrationSlug: string) {
  const { rows: [record] } = await reader.query<StoredProtocol>(
    `select ${forecastRegistrationFields}, program from ${forecastRegistrationTable}
     where slug = $1 and snapshot ? 'protocol'`, [registrationSlug]);
  if (!record) throw new KnowledgeWriteError(404, "Intervention protocol registration was not found.");
  const predictions = record.program === "general" ? record.snapshot.predictions :
    [{ outcome: record.snapshot.protocol.outcomes[0].slug, forecasts: record.snapshot.forecasts }];
  const { snapshot: { protocol }, ...registration } = record;
  return { ...registration, protocol, predictions };
}

export async function listInterventionForecasts(reader: Reader, domain?: string) {
  const { rows } = await reader.query(
    `select id, slug, program, supersedes_id as "supersedesId", ${provenanceSql} as provenance
     from ${forecastRegistrationTable} where snapshot ? 'protocol'
       and ($1::text is null or domain_id = (select id from scientific_knowledge.domains where slug = $1))
     order by created_at desc, id desc`, [domain ?? null]);
  return { registrations: rows };
}

export function forecastDate(input: Record<string, unknown>, key: string) {
  const date = string(input, key, 10);
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) {
    throw new KnowledgeWriteError(400, `${key} must be a valid YYYY-MM-DD date.`);
  }
  return date;
}

export async function registerInterventionForecast(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["slug", "source", "rationale", "population", "geography", "intervention", "comparisonCondition",
    "timeHorizon", "scenario", "outcomes", "releases", "anchorEvidenceIds", "scoring", "supersedesSlug"], "Intervention forecast");
  const time = object(input.timeHorizon);
  checkFields(time, ["start", "end"], "Time horizon");
  const start = forecastDate(time, "start");
  const end = forecastDate(time, "end");
  if (start > end) throw new KnowledgeWriteError(400, "The forecast horizon must end on or after its start.");
  const context: Context = {
    population: string(input, "population"), geography: string(input, "geography"), intervention: string(input, "intervention"),
    comparisonCondition: string(input, "comparisonCondition"), timeHorizon: { start, end },
  };
  choice(input, "scoring", [forecastScoring.prospective]);
  const pins = list(input, "releases", (pin) => {
    checkFields(pin, ["id", "snapshotSha256"], "Forecast release");
    return readReleasePin(pin);
  });
  if (pins.length < 1 || pins.length > 2) throw new KnowledgeWriteError(400, "Supply one or two published forecast releases.");
  const evidenceIds = readForecastAnchorIds(input.anchorEvidenceIds);
  const outcomes = list(input, "outcomes", (outcome) => {
    checkFields(outcome, ["slug", "anchorEvidenceId", "measure", "collectionPeriod", "sourceUrl"], "Expected outcome");
    return {
      slug: slug(outcome), anchorEvidenceId: uuid(outcome, "anchorEvidenceId"), measure: string(outcome, "measure"),
      collectionPeriod: string(outcome, "collectionPeriod"), sourceUrl: sourceUrl(outcome, "sourceUrl"),
    };
  });
  if (outcomes.length < 1 || outcomes.length > 16 || new Set(outcomes.map(({ slug }) => slug)).size !== outcomes.length) {
    throw new KnowledgeWriteError(400, "Supply 1 to 16 uniquely named outcomes.");
  }
  const rawScenario = object(input.scenario);
  const releaseIds = pins.map(({ id }) => id);
  const inputs = await loadForecastInputs(client, releaseIds, evidenceIds, rawScenario.kind === "continuation");
  if (inputs.releases.some((release, index) => release.snapshotSha256 !== pins[index].snapshotSha256)) {
    throw new KnowledgeWriteError(422, "Use the exact fingerprint for each forecast release.");
  }
  const snapshot = rawScenario.kind === "continuation"
    ? await buildContinuationProtocol(client, context, readContinuationScenario(rawScenario), outcomes, inputs)
    : buildForecastProtocol(context, readStructuralScenario(rawScenario), outcomes, inputs);
  const previous = input.supersedesSlug === undefined ? null : await readInterventionForecast(client, slug(input, "supersedesSlug"));
  if (previous && (previous.program !== "general" || previous.domainId !== inputs.domainId ||
      previous.protocol.procedure !== snapshot.protocol.procedure ||
      previous.protocol.timeHorizon.start !== start || previous.protocol.timeHorizon.end !== end ||
      previous.protocol.outcomes.length !== outcomes.length ||
      previous.protocol.outcomes.some((prior) => !snapshot.protocol.outcomes.some((outcome) =>
        outcome.slug === prior.slug && outcome.sourceUrl === prior.sourceUrl && outcome.collectionPeriod === prior.collectionPeriod &&
        outcome.target.entityId === prior.target.entityId && outcome.target.definitionId === prior.target.definitionId &&
        outcome.target.revision === prior.target.revision && outcome.rowKey === prior.rowKey && outcome.unit === prior.unit &&
        outcome.transformation.slug === prior.transformation.slug && outcome.transformation.kind === prior.transformation.kind &&
        outcome.transformation.version === prior.transformation.version &&
        isDeepStrictEqual("feed" in outcome ? outcome.feed : undefined, "feed" in prior ? prior.feed : undefined))))) {
    throw new KnowledgeWriteError(422, "An amendment must retain the registration program, domain, horizon, and expected outcome identities.");
  }
  const record = await saveForecastRegistration(client, {
    slug: slug(input), domainId: inputs.domainId, program: "general", releaseIds, snapshot, supersedesId: previous?.id,
  }, provenance);
  const { snapshot: frozen, ...registration } = record;
  return { ...registration, program: "general", ...frozen };
}

function readContinuationScenario(input: Record<string, unknown>): ContinuationScenario {
  checkFields(input, ["kind", "assumptions", "sourceUrl"], "Continuation scenario");
  return { kind: "continuation", assumptions: string(input, "assumptions"), sourceUrl: sourceUrl(input, "sourceUrl") };
}
