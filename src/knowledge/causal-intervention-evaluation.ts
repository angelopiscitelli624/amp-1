import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { comparisonMetric, comparisonMetricContext, datasetMetricScope } from "./comparison-metrics";
import { getDatasetEvidence } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { projectInterventionObservation } from "./intervention-forecast";
import { releasePin } from "./release-types";
import { getPinnedRelease } from "./releases";
import { replayStructuralForecast } from "./structural-forecast";
import { readStructuralInterventionComparison, refitArchivedInterventionComparison } from "./structural-intervention-comparison";
import { readStructuralInterventionEvaluation } from "./structural-intervention-evaluation";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Replay = Awaited<ReturnType<typeof readStructuralInterventionEvaluation>>;
type Forecast = Replay["snapshot"]["forecasts"][number];
type Comparison = Awaited<ReturnType<typeof readStructuralInterventionComparison>>;
type Bounds = { lower: number; upper: number };

export const identificationDimensions = {
  comparability: "Comparison validity",
  exposure: "Exposure and measurement",
  interference: "Spillovers and anticipation",
  confounding: "Concurrent changes",
};
type Dimension = keyof typeof identificationDimensions;
type Assessment = { status: "supported" | "limited" | "unverified"; rationale: string };
export type Identification = Record<Dimension, Assessment>;
type Estimand = { population: string; intervention: string; comparison: string; outcome: string; collectionPeriod: string };
type TreatmentContrast = {
  comparisonId: string; comparisonSlug: string; method: Comparison["snapshot"]["method"];
  estimate: number; unit: "percentage-points"; counterfactualMean: number; controls: string[];
  uncertainty: { kind: "conditional-sampling"; level: 0.95; interval: Bounds; exclusions: string[]; method: string };
  identificationAssumptions: Identification;
  metricContext?: ReturnType<typeof contrastMetricContext>;
};
type ModelPrediction = {
  release: Forecast["release"]; model: Forecast["model"]; assumptions: Forecast["causalAssumptions"];
  underIntervention: { mean: number; predictiveInterval95: Bounds };
  underComparison: { mean: number; predictiveInterval95: Bounds };
  metricContext?: ReturnType<typeof predictionMetricContext>;
};
type CausalEvaluation = {
  id: string; slug: string; replayId: string; provenance: RecordedProvenance;
  snapshot: {
    version: 1; replaySlug: string; interpretation: string; identification: "conditional" | "uncertain";
    estimand: Estimand;
    observedOutcome: { evidence: DatasetEvidence; approximateSamplingStandardError: number;
      metricContext?: ReturnType<typeof observationMetricContext> };
    predictions: ModelPrediction[];
    treatmentEffects: TreatmentContrast[];
    metricContext?: ReturnType<typeof identificationMetricContext>;
  };
};
const table = "scientific_knowledge.causal_intervention_evaluations";
const provenanceSql = "jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at)";
const fields = `id, slug, replay_id as "replayId", snapshot, ${provenanceSql} as provenance`;
const dimensions = Object.keys(identificationDimensions) as Dimension[];
export const causalAssessmentReplayKind = "causal-assessment";

function causalAssessmentReplayInputs(artifactId: string) {
  return { kind: causalAssessmentReplayKind, version: 1 as const, artifactId };
}

function observationMetricContext(outcome: DatasetEvidence, comparisonIds: string[]) {
  return comparisonMetricContext({ outcome: datasetMetricScope(outcome), comparisonIds }, {
    procedure: "match-policy-year-treated-outcome-and-survey-error-across-archived-panels-v1",
    sampling: "Require agreement on the finite, nonnegative sampling error of the pinned outcome across the selected panels.",
  }, {
    observedValue: comparisonMetric("Observed rent-burden share for the pinned survey population, geography, and period.",
      "recorded-dataset-observation"),
    approximateSamplingStandardError: comparisonMetric("Approximate survey sampling standard error of the rent-burden share, in percentage points.",
      "acs-bracket-margins-delta-method"),
  });
}

function predictionMetricContext(replay: Replay, forecast: Forecast) {
  return comparisonMetricContext({
    outcome: datasetMetricScope(replay.snapshot.outcome), replayId: replay.id, release: releasePin(forecast.release),
  }, {
    procedure: "retrospective-fixed-scenario-prediction-check-v1",
    intervention: "Use the archived intervention projection from the verified release fingerprint.",
    comparison: "Recompute the reference projection with the archived assignments and measurement binding and check its mean.",
    identification: "Scenario predictions are conditional on model assumptions. Identification is assessed through the archived design reviews.",
  }, {
    interventionMean: comparisonMetric("Expected observed outcome at the fixed intervention assignments.", "fixed-assignment-gaussian-observation-mean"),
    comparisonMean: comparisonMetric("Expected observed outcome at the fixed reference assignments.", "fixed-assignment-gaussian-observation-mean"),
    interventionPredictiveInterval95: comparisonMetric("Nominal 95% predictive interval at the fixed intervention assignments.",
      "gaussian-observation-predictive-interval-95"),
    comparisonPredictiveInterval95: comparisonMetric("Nominal 95% predictive interval at the fixed reference assignments.",
      "gaussian-observation-predictive-interval-95"),
  });
}

function contrastMetricContext(replay: Replay, comparison: Comparison, estimand: Estimand) {
  const { method, controls, panel, estimationAssumptions } = comparison.snapshot;
  return comparisonMetricContext({
    outcome: datasetMetricScope(replay.snapshot.outcome), estimand, comparisonId: comparison.id,
    controlRows: controls.map(({ rowKey }) => rowKey), prePolicyYears: panel.slice(0, -1).map(({ year }) => year),
    evaluationYear: panel.at(-1)!.year, unit: "percentage points",
  }, {
    procedure: "linked-archived-panel-and-design-review-v1",
    evidence: "Require the archived contrast to match the scenario replay, the treated outcome, and the benchmark release forecasts.",
    assumptionReview: dimensions,
    samplingAssumptions: estimationAssumptions,
  }, {
    estimate: comparisonMetric("Policy-period change attributed to the intervention under this comparison design and its identification assumptions.", method),
    counterfactualMean: comparisonMetric("Comparison-based estimate of the treated population’s policy-period rent-burden share without the intervention.",
      "observed-treated-value-minus-treatment-contrast"),
    samplingInterval95: comparisonMetric("Approximate 95% interval for the contrast from survey sampling variation, conditional on the design.",
      "normal-interval-propagated-acs-sampling-error"),
    identificationAssumptions: comparisonMetric("Recorded assessment of each design assumption relevant to identifying the treatment contrast.",
      "structured-identification-assumption-review"),
  });
}

function identificationMetricContext(outcome: DatasetEvidence, estimand: Estimand, comparisonIds: string[]) {
  return comparisonMetricContext({ outcome: datasetMetricScope(outcome), estimand, comparisonIds }, {
    procedure: "assumption-and-direction-agreement-review-v1",
    assumptionReview: dimensions,
    classification: "Mark identification uncertain when a reviewed assumption is limited or unverified, or archived contrasts have opposing signs.",
  }, {
    identification: comparisonMetric("Classification of causal identification across the selected designs, conditional on their reviewed assumptions.",
      "design-assumption-and-contrast-sign-check"),
  });
}

export async function listCausalEvaluations(client: Reader, replaySlug?: string) {
  const { rows } = await client.query<Pick<CausalEvaluation, "id" | "slug" | "provenance"> & { replaySlug: string }>(
    `select id, slug, snapshot ->> 'replaySlug' as "replaySlug", ${provenanceSql} as provenance from ${table}
     where replay_id is not null and
       ($1::text is null or replay_id = (select id from scientific_knowledge.structural_intervention_evaluations where slug = $1))
     order by created_at desc, id desc`, [replaySlug ?? null]);
  return { evaluations: rows };
}

export async function readCausalEvaluation(client: Reader, evaluationSlug: string) {
  const record = await getCausalEvaluation(client, "slug", evaluationSlug);
  return { ...record, comparisonInputs: causalAssessmentReplayInputs(record.id) };
}

async function getCausalEvaluation(client: Reader, key: "id" | "slug", value: string) {
  const { rows: [record] } = await client.query<CausalEvaluation>(
    `select ${fields} from ${table} where ${key} = $1 and replay_id is not null`, [value]);
  if (!record) throw new KnowledgeWriteError(404, "Causal evaluation was not found.");
  return record;
}

export function readIdentification(value: unknown): Identification {
  const input = object(value);
  checkFields(input, dimensions, "Identification assumptions");
  const entries = dimensions.map((dimension): [Dimension, Assessment] => {
    const assessment = object(input[dimension]);
    checkFields(assessment, ["status", "rationale"], identificationDimensions[dimension]);
    return [dimension, { status: choice(assessment, "status", ["supported", "limited", "unverified"]),
      rationale: string(assessment, "rationale") }];
  });
  return Object.fromEntries(entries) as Identification;
}

async function replayPredictions(client: Reader, replay: Replay) {
  return Promise.all(replay.snapshot.forecasts.map(async (forecast): Promise<ModelPrediction> => {
    const { forecastExecution } = forecast;
    const exact = await getPinnedRelease(client, forecast.release);
    const regenerated = forecastExecution && replayStructuralForecast(exact, replay.snapshot.outcome, forecastExecution);
    const { measurement, referenceAssignments, interventionAssignments } = regenerated ?? forecast;
    const reference = projectInterventionObservation(exact, referenceAssignments, measurement, forecastExecution?.reference);
    const intervention = regenerated ?? projectInterventionObservation(exact, interventionAssignments, measurement);
    const interventionMean = "forecastMean" in intervention ? intervention.forecastMean : intervention.observationMean;
    if (Math.abs(reference.observationMean - forecast.referenceMean) > 1e-10 ||
        Math.abs(interventionMean - forecast.forecastMean) > 1e-10 ||
        Math.abs(intervention.predictiveInterval95.lower - forecast.predictiveInterval95.lower) > 1e-10 ||
        Math.abs(intervention.predictiveInterval95.upper - forecast.predictiveInterval95.upper) > 1e-10) {
      throw new KnowledgeWriteError(422, "The regenerated causal predictions do not match the pinned scenario.");
    }
    return { release: reference.forecast.release, model: reference.forecast.model, assumptions: reference.forecast.causalAssumptions,
      underIntervention: { mean: interventionMean, predictiveInterval95: intervention.predictiveInterval95 },
      underComparison: { mean: reference.observationMean, predictiveInterval95: reference.predictiveInterval95 },
      metricContext: predictionMetricContext(replay, forecast) };
  }));
}

async function readContrast(client: Reader, replay: Replay, comparison: Comparison,
  identificationAssumptions: Identification, estimand: Estimand) {
  const { outcome, forecasts } = replay.snapshot;
  const { panel, method, controls, estimationAssumptions } = comparison.snapshot;
  const treated = panel.at(-1)?.treated;
  if (comparison.evaluationId !== replay.id || comparison.snapshot.caseSlug !== replay.slug ||
      treated?.evidence.id !== outcome.id || treated.value !== outcome.observation.value || outcome.observation.unit !== "percent" ||
      comparison.snapshot.forecasts.length !== forecasts.length ||
      !forecasts.every(({ release, forecastChange }) => comparison.snapshot.forecasts.some((candidate) =>
        candidate.release.id === release.id && candidate.release.snapshotSha256 === release.snapshotSha256 &&
        candidate.forecastChange === forecastChange))) {
    throw new KnowledgeWriteError(422, "Every treatment contrast must use an archived comparison of this replay and exact observed outcome.");
  }
  const refit = await refitArchivedInterventionComparison(client, comparison, outcome);
  const { estimate, samplingInterval95 } = refit.analysis;
  const recomputedTreated = refit.panel.at(-1)!.treated;
  const contrast: TreatmentContrast = {
    comparisonId: comparison.id, comparisonSlug: comparison.slug, method, estimate, unit: "percentage-points",
    counterfactualMean: recomputedTreated.value - estimate, controls: controls.map(({ label }) => label),
    uncertainty: {
      kind: "conditional-sampling", level: 0.95, interval: samplingInterval95, method: estimationAssumptions,
      exclusions: ["Counterfactual validity and sensitivity to the selected comparison group",
        "Policy exposure misclassification, confounding, and spillovers",
        ...("weights" in comparison.snapshot ? ["Uncertainty in estimated donor weights"] : [])],
    },
    identificationAssumptions,
    metricContext: contrastMetricContext(replay, comparison, estimand),
  };
  return { contrast, standardError: recomputedTreated.standardError };
}

export async function publishCausalEvaluation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["slug", "replaySlug", "estimand", "comparisons", "interpretation", "source", "rationale"], "Causal evaluation");
  const evaluationSlug = slug(input);
  const replaySlug = slug(input, "replaySlug");
  const interpretation = string(input, "interpretation");
  const scope = object(input.estimand);
  checkFields(scope, ["population", "intervention", "comparison", "outcome"], "Causal estimand");
  const estimandInput = {
    population: string(scope, "population"), intervention: string(scope, "intervention"),
    comparison: string(scope, "comparison"), outcome: string(scope, "outcome"),
  };
  const comparisons = list(input, "comparisons", (entry) => {
    checkFields(entry, ["slug", "identificationAssumptions"], "Causal comparison");
    return { slug: slug(entry), assumptions: readIdentification(entry.identificationAssumptions) };
  });
  if (comparisons.length === 0 || new Set(comparisons.map((entry) => entry.slug)).size !== comparisons.length) {
    throw new KnowledgeWriteError(400, "Supply at least one distinct archived comparison.");
  }

  const replay = await readStructuralInterventionEvaluation(client, replaySlug);
  const estimand = { ...estimandInput, collectionPeriod: replay.snapshot.outcome.dataset.collectionPeriod };
  const snapshot = await evaluateCausalAssessment(client, replay, estimand, interpretation, comparisons);
  const { rows: [record] } = await client.query<CausalEvaluation>(
    `insert into ${table} (slug, replay_id, snapshot, author, source, rationale)
     values ($1,$2,$3,$4,$5,$6) returning ${fields}`,
    [evaluationSlug, replay.id, snapshot, provenance.author, provenance.source, provenance.rationale]);
  return { ...record, comparisonInputs: causalAssessmentReplayInputs(record.id) };
}

async function evaluateCausalAssessment(client: Reader, replay: Replay, estimand: Estimand, interpretation: string,
  comparisons: { slug: string; assumptions: Identification; id?: string }[]): Promise<CausalEvaluation["snapshot"]> {
  const { outcome } = replay.snapshot;
  const [predictions, reviewed] = await Promise.all([
    replayPredictions(client, replay),
    Promise.all(comparisons.map(async ({ slug, assumptions, id }) => {
      const comparison = await readStructuralInterventionComparison(client, slug);
      if (id && comparison.id !== id) {
        throw new KnowledgeWriteError(422, "The treatment contrast does not match the pinned comparison.");
      }
      return readContrast(client, replay, comparison, assumptions, estimand);
    })),
  ]);
  const approximateSamplingStandardError = reviewed[0]?.standardError;
  if (approximateSamplingStandardError === undefined || !Number.isFinite(approximateSamplingStandardError) || approximateSamplingStandardError < 0 ||
      reviewed.some(({ standardError }) => standardError !== approximateSamplingStandardError)) {
    throw new KnowledgeWriteError(422, "The designs must agree on the observed outcome's sampling error.");
  }
  const treatmentEffects = reviewed.map(({ contrast }) => contrast);
  const comparisonIds = treatmentEffects.map(({ comparisonId }) => comparisonId);
  const directionDisagreement = treatmentEffects.some(({ estimate }) => estimate < 0) && treatmentEffects.some(({ estimate }) => estimate > 0);
  const limitedIdentification = treatmentEffects.some(({ identificationAssumptions }) =>
    dimensions.some((dimension) => identificationAssumptions[dimension].status !== "supported"));
  return {
    version: 1, replaySlug: replay.slug, interpretation, identification: directionDisagreement || limitedIdentification ? "uncertain" : "conditional",
    estimand,
    observedOutcome: { evidence: outcome, approximateSamplingStandardError,
      metricContext: observationMetricContext(outcome, comparisonIds) },
    predictions, treatmentEffects,
    metricContext: identificationMetricContext(outcome, estimand, comparisonIds),
  };
}

export async function replayCausalEvaluation(client: Reader, input: Record<string, unknown>) {
  checkFields(input, ["kind", "version", "artifactId"], "Causal assessment replay inputs");
  const { id, replayId, snapshot: archived } = await getCausalEvaluation(client, "id", uuid(input, "artifactId"));
  const replay = await readStructuralInterventionEvaluation(client, archived.replaySlug);
  const outcome = await getDatasetEvidence(client, replay.snapshot.outcome.id);
  if (replay.id !== replayId || !isDeepStrictEqual(outcome, replay.snapshot.outcome) ||
      !isDeepStrictEqual(outcome, archived.observedOutcome.evidence)) {
    throw new KnowledgeWriteError(422, "The archived causal assessment must match the pinned scenario and observed outcome.");
  }
  if (archived.version !== 1) throw new KnowledgeWriteError(422, "The archived causal assessment version is unavailable.");
  const snapshot = await evaluateCausalAssessment(client, replay,
    { ...archived.estimand, collectionPeriod: outcome.dataset.collectionPeriod }, archived.interpretation,
    archived.treatmentEffects.map(({ comparisonId, comparisonSlug, identificationAssumptions }) => ({
      id: comparisonId, slug: comparisonSlug, assumptions: identificationAssumptions,
    })));
  // Older assessments published these sections before metric metadata was recorded.
  const preserveShape = (recorded: { metricContext?: unknown }, regenerated: { metricContext?: unknown }) => {
    if (recorded.metricContext === undefined) delete regenerated.metricContext;
  };
  preserveShape(archived, snapshot);
  preserveShape(archived.observedOutcome, snapshot.observedOutcome);
  snapshot.predictions.forEach((prediction, index) => preserveShape(archived.predictions[index] ?? {}, prediction));
  snapshot.treatmentEffects.forEach((effect, index) => preserveShape(archived.treatmentEffects[index] ?? {}, effect));
  return { inputs: causalAssessmentReplayInputs(id), snapshot, matches: isDeepStrictEqual(JSON.parse(JSON.stringify(snapshot)), archived) };
}
