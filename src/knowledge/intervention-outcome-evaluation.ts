import "server-only";

import type { PoolClient } from "pg";
import { rollingQueryScope } from "./daily-count-window";
import { getDatasetEvidence } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { verifiedRollingEvidence } from "./datasets";
import { forecastScoring, recordForecastScoreInputs, scoreForecastBaseline, scoreForecasts } from "./forecast-score-comparison";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { forecastRegistrationTable, readInterventionForecast, type InterventionForecastProtocol } from "./intervention-forecast-protocol";
import { currentImplementationReports, latestImplementationReports, listImplementationReports, type ImplementationReport } from "./intervention-implementation";
import { releasePin } from "./release-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Forecast = Awaited<ReturnType<typeof readInterventionForecast>>["predictions"][number]["forecasts"][number];
type ExpectedOutcome = InterventionForecastProtocol["outcomes"][number];
type Gap = { dimension: "population" | "geography" | "time"; detail: string };
const missingReasons = ["not-yet-available", "not-collected", "ineligible"] as const;
type Missing = { status: "missing"; reason: typeof missingReasons[number]; detail: string };
type ObservedInput = { status: "observed"; evidenceId: string };
type EvidenceCoverage = { population: string; geography: string; missingness: string };
type ModelPrediction = Pick<Forecast, "model" | "forecastMean" | "predictiveInterval95" | "referenceMean"> &
  { release: ReturnType<typeof releasePin> };
type EvaluatedOutcome = { outcome: ExpectedOutcome; coverageGaps: Gap[]; predictions: ModelPrediction[] } &
  (Missing | { status: "scored"; evidence: DatasetEvidence; evidenceCoverage: EvidenceCoverage;
    comparisonInputs: ReturnType<typeof recordForecastScoreInputs<typeof forecastScoring.prospective>>;
    scores: ReturnType<typeof scoreForecasts>; baselineScore?: ReturnType<typeof scoreForecastBaseline> });

type Evaluation = {
  id: string; slug: string; forecastId: string; forecastSlug: string; supersedesId: string | null;
  provenance: RecordedProvenance;
  snapshot: {
    version: 1; scoring: InterventionForecastProtocol["scoring"]; limitations: string;
    population: string; geography: string; timeHorizon: InterventionForecastProtocol["timeHorizon"];
    outcomes: EvaluatedOutcome[]; implementationReports: ImplementationReport[];
  };
};
const table = "scientific_knowledge.intervention_outcome_evaluations";
const fields = `id, slug, forecast_id as "forecastId", supersedes_id as "supersedesId", snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance`;

export async function listInterventionEvaluations(client: Reader, filters: { forecastSlug?: string; domain?: string }) {
  const { rows } = await client.query<Pick<Evaluation, "slug" | "forecastSlug" | "provenance">>(
    `select result.slug, forecast.slug as "forecastSlug",
       jsonb_build_object('author', result.author, 'source', result.source, 'rationale', result.rationale, 'createdAt', result.created_at) as provenance
     from ${table} as result
     join ${forecastRegistrationTable} as forecast on forecast.id = result.forecast_id
     join scientific_knowledge.domains as domain on domain.id = forecast.domain_id
     where ($1::text is null or forecast.slug = $1) and ($2::text is null or domain.slug = $2)
     order by result.created_at desc, result.id desc`, [filters.forecastSlug ?? null, filters.domain ?? null]);
  return { evaluations: rows };
}

export async function readInterventionEvaluation(client: Reader, forecastSlug: string, evaluationSlug: string): Promise<Evaluation> {
  const { rows: [record] } = await client.query<Omit<Evaluation, "forecastSlug">>(
    `select ${fields} from ${table}
     where forecast_id = (select id from ${forecastRegistrationTable} where slug = $1) and slug = $2`,
    [forecastSlug, evaluationSlug]);
  if (!record) throw new KnowledgeWriteError(404, "Outcome evaluation was not found for this registration.");
  return { ...record, forecastSlug };
}

export async function eligibleProspectiveEvidence(client: Reader, forecastId: string, outcome: DatasetEvidence) {
  const { rows: [coverage] } = await client.query<EvidenceCoverage>(
    `select version.metadata ->> 'population' as population, version.metadata ->> 'geographicScope' as geography,
       version.metadata ->> 'missingness' as missingness
     from scientific_knowledge.dataset_versions as version
     join ${forecastRegistrationTable} as forecast on forecast.id = $1
     where (version.dataset_id, version.version) = ($2, $3) and version.created_at > forecast.created_at
       and not exists (
         select 1 from scientific_knowledge.dataset_versions as earlier
         join scientific_knowledge.datasets as dataset on dataset.id = earlier.dataset_id
         where dataset.domain_id = forecast.domain_id and earlier.created_at <= forecast.created_at
           and earlier.metadata ->> 'sourceUrl' = version.metadata ->> 'sourceUrl'
       )`, [forecastId, outcome.dataset.id, outcome.dataset.version]);
  if (!coverage) throw new KnowledgeWriteError(422, "The outcome source must have been imported after registration.");
  return coverage;
}

function sameTransformation(anchor: DatasetEvidence["transformation"], outcome: DatasetEvidence["transformation"]) {
  if (anchor.slug !== outcome.slug || anchor.kind !== outcome.kind || anchor.version !== outcome.version) return false;
  if (anchor.kind === "identity" && outcome.kind === "identity") return anchor.column === outcome.column;
  return anchor.kind === "percent-of-total" && outcome.kind === "percent-of-total" && anchor.total === outcome.total &&
    anchor.numerator.length === outcome.numerator.length && anchor.numerator.every((key) => outcome.numerator.includes(key)) &&
    anchor.exclusions.length === outcome.exclusions.length && anchor.exclusions.every((key) => outcome.exclusions.includes(key));
}

async function readMatchedEvidence(client: Reader, forecast: Awaited<ReturnType<typeof readInterventionForecast>>,
  expected: ExpectedOutcome, evidenceId: string) {
  const [evidence, anchor] = await Promise.all([
    getDatasetEvidence(client, evidenceId), getDatasetEvidence(client, expected.anchorEvidenceId),
  ]);
  const { dataset, target, observation, transformation } = evidence;
  if (evidence.domainId !== forecast.domainId || dataset.sourceUrl !== expected.sourceUrl ||
      dataset.collectionPeriod !== expected.collectionPeriod || observation.rowKey !== expected.rowKey ||
      observation.unit !== expected.unit || target.entityId !== expected.target.entityId ||
      target.definitionId !== expected.target.definitionId || target.revision !== expected.target.revision ||
      !sameTransformation(anchor.transformation, transformation)) {
    throw new KnowledgeWriteError(422, `Evidence for ${expected.slug} must match its registered source, period, geography, unit, and measure.`);
  }
  if ("feed" in expected) {
    const { window, version } = await verifiedRollingEvidence(client, evidence);
    const { start, end } = forecast.protocol.timeHorizon;
    const { rows: [timing] } = await client.query<{ eligible: boolean }>(`
      select version.created_at > forecast.created_at
        and ($4::boolean or (version.created_at at time zone $5::text)::date > $6::date) as eligible
      from scientific_knowledge.dataset_versions version
      cross join ${forecastRegistrationTable} forecast
      where (version.dataset_id, version.version, forecast.id) = ($1, $2, $3)
    `, [dataset.id, dataset.version, forecast.id, expected.feed.kind === "fixture", expected.feed.timeZone, end]);
    if (window.series !== expected.feed.series || window.timeZone !== expected.feed.timeZone ||
        window.kind !== expected.feed.kind || window.period.start !== start || window.period.end !== end ||
        !timing?.eligible) {
      throw new KnowledgeWriteError(422, "The rolling outcome must match the registered feed and complete window and be imported after registration and observation.");
    }
    if (window.kind === "observed") {
      const benchmark = await verifiedRollingEvidence(client, anchor);
      if (rollingQueryScope(window) !== rollingQueryScope(benchmark.window)) {
        throw new KnowledgeWriteError(422, "The observed count query must match the registered benchmark's selection.");
      }
    }
    const { population, geographicScope, missingness } = version.metadata;
    return { evidence, evidenceCoverage: { population, geography: geographicScope, missingness } };
  }
  const evidenceCoverage = await eligibleProspectiveEvidence(client, forecast.id, evidence);
  return { evidence, evidenceCoverage };
}

function submissions(input: Record<string, unknown>) {
  return list(input, "outcomes", (entry) => {
    const outcome = slug(entry, "outcome");
    const status = choice(entry, "status", ["observed", "missing"]);
    const coverageGaps = list(entry, "coverageGaps", (gap) => {
      checkFields(gap, ["dimension", "detail"], "Outcome coverage gap");
      return { dimension: choice(gap, "dimension", ["population", "geography", "time"]), detail: string(gap, "detail") };
    });
    const common = ["outcome", "status", "coverageGaps"];
    let observation: ObservedInput | Missing;
    if (status === "observed") {
      checkFields(entry, [...common, "evidenceId"], "Observed outcome");
      observation = { status, evidenceId: uuid(entry, "evidenceId") };
    } else {
      checkFields(entry, [...common, "reason", "detail"], "Missing outcome");
      observation = { status, reason: choice(entry, "reason", missingReasons), detail: string(entry, "detail") };
    }
    return { outcome, coverageGaps, observation };
  });
}

export async function publishInterventionEvaluation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["forecastSlug", "slug", "supersedesSlug", "outcomes", "limitations", "source", "rationale"], "Outcome evaluation");
  const forecastSlug = slug(input, "forecastSlug");
  const evaluationSlug = slug(input);
  const limitations = string(input, "limitations");
  const forecast = await readInterventionForecast(client, forecastSlug);
  const { protocol, predictions, id: forecastId } = forecast;
  const previous = input.supersedesSlug === undefined ? null : await readInterventionEvaluation(client, forecastSlug, slug(input, "supersedesSlug"));
  const supplied = submissions(input);
  const byOutcome = new Map(supplied.map((entry) => [entry.outcome, entry]));
  if (supplied.length !== protocol.outcomes.length || protocol.outcomes.some((outcome) => !byOutcome.has(outcome.slug))) {
    throw new KnowledgeWriteError(422, "Record each registered outcome exactly once, with evidence or an explicit missing reason.");
  }
  const reports = await listImplementationReports(client, forecastId);
  if (protocol.version === 2 && supplied.some(({ observation }) => observation.status === "observed")) {
    const { start, end } = protocol.timeHorizon;
    const { timeZone, kind } = protocol.outcomes[0].feed;
    const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" });
    const current = currentImplementationReports(reports).filter(({ snapshot }) =>
      snapshot.version === 1 && snapshot.periodStart <= end && snapshot.periodEnd >= start);
    if (!current.some(({ snapshot, provenance }) => snapshot.periodStart <= start && snapshot.periodEnd >= end &&
        (kind === "fixture" || localDate.format(new Date(provenance.createdAt)) > end) &&
        snapshot.version === 1 && snapshot.deviations.length > 0) ||
        current.some(({ snapshot }) => snapshot.version === 1 && (snapshot.deviations.length === 0 ||
          snapshot.deviations.some(({ status }) => status !== "none-detected")))) {
      throw new KnowledgeWriteError(422, "Scoring a continuation requires a full-window implementation report confirming no detected deviations. Record an ineligible outcome if the regime changed.");
    }
  }
  const outcomes = await Promise.all(protocol.outcomes.map(async (outcome): Promise<EvaluatedOutcome> => {
      const { coverageGaps, observation } = byOutcome.get(outcome.slug)!;
      const { forecasts } = predictions.find((prediction) => prediction.outcome === outcome.slug)!;
      const common = { outcome, coverageGaps, predictions: forecasts.map(({ release, model, forecastMean, referenceMean, predictiveInterval95 }) =>
        ({ release: releasePin(release), model, forecastMean, referenceMean, predictiveInterval95 })) };
      if (observation.status === "missing") return { ...common, ...observation };
      const { evidence, evidenceCoverage } = await readMatchedEvidence(client, forecast, outcome, observation.evidenceId);
      const comparisonInputs = recordForecastScoreInputs(protocol.scoring, forecasts, evidence);
      const scores = scoreForecasts(comparisonInputs.forecasts, comparisonInputs.outcome.value);
      const baselineScore = scoreForecastBaseline(comparisonInputs);
      return { ...common, status: "scored", evidence, evidenceCoverage, comparisonInputs, scores, ...(baselineScore && { baselineScore }) };
    }));
  const snapshot: Evaluation["snapshot"] = {
    version: 1, scoring: protocol.scoring, limitations, population: protocol.population, geography: protocol.geography,
    timeHorizon: protocol.timeHorizon, outcomes, implementationReports: latestImplementationReports(reports),
  };
  const { rows: [record] } = await client.query<Omit<Evaluation, "forecastSlug">>(
    `insert into ${table} (forecast_id, slug, supersedes_id, snapshot, author, source, rationale)
     values ($1,$2,$3,$4,$5,$6,$7) returning ${fields}`,
    [forecastId, evaluationSlug, previous?.id ?? null, snapshot, provenance.author, provenance.source, provenance.rationale]);
  return { ...record, forecastSlug };
}
