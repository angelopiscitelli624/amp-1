import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { readReleasePin } from "./comparison-inputs";
import { comparisonMetric, comparisonMetricContext, datasetMetricScope } from "./comparison-metrics";
import { comparisonUncertainty, comparisonUncertaintyInput, hasRecordedUncertainty, varianceComponent } from "./comparison-uncertainty";
import { compileCompositionJoint } from "./composition-joint";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { getMappingCalibration, type CalibrationEndpoint, type CalibrationPair } from "./mapping-calibration-store";
import { compilePublishedComposition, getRelease } from "./releases";
import type { Provenance } from "./write-handler";
import { checkFields, KnowledgeWriteError, object, revision, slug, uuid } from "./write-input";

export const compositionComparisonKind = "composed-held-out-comparison";
const scoring = "fixed-predictor-gaussian-log-density-v1";
const normal95 = 1.959963984540054;
type Reader = Pick<PoolClient, "query">;
type Compiled = Awaited<ReturnType<typeof compilePublishedComposition>>["model"];

function readComparisonPins(input: Record<string, unknown>) {
  const calibration = object(input.validationCalibration);
  checkFields(calibration, ["id", "version"], "Validation calibration pin");
  return {
    baseline: readReleasePin(object(input.baseline)),
    successor: readReleasePin(object(input.successor)),
    validationCalibration: { id: uuid(calibration, "id"), version: revision(calibration, "version") },
  };
}

function evidencePin({ id, dataset, observation }: DatasetEvidence) {
  return { id, dataset: { id: dataset.id, version: dataset.version, sourceSha256: dataset.sourceSha256 }, value: observation.value };
}

function mappingForHoldout(model: Compiled, source: CalibrationEndpoint, target: CalibrationEndpoint) {
  const matchesEndpoint = (pin: CalibrationEndpoint, endpoint: { releaseId: string; entityId: string }) =>
    pin.entityId === endpoint.entityId && pin.release.id === endpoint.releaseId &&
    model.components.some(({ release }) => release.id === pin.release.id && release.snapshotSha256 === pin.release.snapshotSha256);
  const mapping = model.composition.mappings.find((mapping) =>
    matchesEndpoint(source, mapping.source) && matchesEndpoint(target, mapping.target));
  const root = model.factors.find(({ equation }) => equation.variable.entityId === source.entityId);
  if (!mapping?.calibration || !root || root.equation.parents.length ||
      model.composition.mappings.some((entry) => entry !== mapping && entry.coefficientUncertainty)) {
    throw new KnowledgeWriteError(422, "Use a shared calibrated affine mapping from an unmapped root. Coefficient uncertainty may only apply to that mapping.");
  }
  return mapping.calibration;
}

function requireHeldOut(training: CalibrationPair[], validation: CalibrationPair[]) {
  const trainingRows = training.flatMap(({ source, target }) => [source, target]);
  const validationRows = validation.flatMap(({ source, target }) => [source, target]);
  if (validationRows.some((row) => trainingRows.some((trained) => {
    const a = row.observation.coverage?.referencePeriod;
    const b = trained.observation.coverage?.referencePeriod;
    return row.id === trained.id || row.dataset.sourceSha256 === trained.dataset.sourceSha256 ||
      (row.dataset.id === trained.dataset.id && row.dataset.version === trained.dataset.version) ||
      (a && b && a.start <= b.end && b.start <= a.end);
  }))) {
    throw new KnowledgeWriteError(422, "The comparison data must be held out of both calibrations, including their dataset excerpts and reference periods.");
  }
}

function scoreComposition(model: Compiled, sourceId: string, targetId: string, validation: CalibrationPair[], reportDiagnostics: boolean) {
  const index = model.joint.entityIds.indexOf(targetId);
  const predictions = validation.map(({ source, target }) => {
    const { joint } = compileCompositionJoint(model.factors, { fixedInputs: new Map([[sourceId, source.observation.value]]) });
    const predicted = joint.mean[index];
    const variance = joint.covariance[index][index];
    const observed = target.observation.value;
    const error = observed - predicted;
    const sd = Math.sqrt(variance);
    const lower = predicted - normal95 * sd;
    const upper = predicted + normal95 * sd;
    // At a fixed affine predictor, the scored target is Gaussian even when both coefficients are uncertain.
    const logPredictiveDensity = -0.5 * (Math.log(2 * Math.PI) + Math.log(variance) + (error / sd) ** 2);
    if (![error, lower, upper, logPredictiveDensity].every(Number.isFinite)) {
      throw new KnowledgeWriteError(422, "The composition must yield a finite predictive density for each held-out outcome.");
    }
    return { sourceEvidenceId: source.id, targetEvidenceId: target.id, referencePeriod: target.observation.coverage?.referencePeriod,
      predictor: source.observation.value, observed, predicted, variance, observedMinusPredicted: error,
      predictionInterval95: { lower, upper }, covered: observed >= lower && observed <= upper, logPredictiveDensity };
  });
  const meanLogPredictiveDensity = predictions.reduce((sum, row) => sum + row.logPredictiveDensity / predictions.length, 0);
  const rmse = Math.hypot(...predictions.map((row) => row.observedMinusPredicted)) / Math.sqrt(predictions.length);
  if (!Number.isFinite(rmse)) throw new KnowledgeWriteError(422, "The comparison requires finite predictive errors.");
  const scores = { releaseId: model.release.id, predictions, meanLogPredictiveDensity, rmse,
    coveredCount: predictions.filter(({ covered }) => covered).length, totalCount: predictions.length };
  if (!reportDiagnostics) return scores;
  const unit = validation[0].target.observation.unit;
  const factor = model.factors.find(({ equation }) => equation.variable.entityId === targetId)!;
  const coefficients = factor.coefficientUncertainty;
  const parameterVariances = coefficients && predictions.map(({ predictor }) =>
    coefficients.centeredOffsetVariance + ((predictor - coefficients.trainingSourceMean) * coefficients.slopeSd) ** 2);
  return { ...scores, uncertaintyReport: comparisonUncertainty("composed-predictive-validation", {
    process: varianceComponent(factor.equation.noiseVariance, unit, "recorded", "Fitted affine residual variance from the pinned calibration."),
    parameter: parameterVariances?.every(Number.isFinite) ? {
      status: "quantified", basis: "approximate-under-model",
      rationale: "Affine coefficient variance at each fixed predictor under the fitted Gaussian coefficient approximation.",
      quantities: predictions.map(({ targetEvidenceId }, index) => ({
        kind: "variance", evidenceId: targetEvidenceId, unit: `(${unit})²`,
        value: parameterVariances[index],
      })),
    } : { status: "unavailable", reason: coefficients ? "The coefficient variance is outside the supported numeric range." :
      "This release uses point estimates for the affine coefficients." },
    predictive: {
      status: "quantified", basis: coefficients ? "approximate-under-model" : "exact-under-model",
      rationale: "Each interval is conditional on its fixed source observation and includes the within-release predictive variance.",
      quantities: predictions.map(({ targetEvidenceId, predictionInterval95 }) =>
        ({ kind: "interval", evidenceId: targetEvidenceId, ...predictionInterval95, level: 0.95, unit })),
    },
    evaluationSampling: { status: "unavailable", reason: "Sampling variability of RMSE, log score, and interval membership across holdout panels is unestimated." },
  }) };
}

async function evaluateComparison(client: Reader, pins: ReturnType<typeof readComparisonPins>, reportDiagnostics = true) {
  const [baseline, successor, heldOut] = await Promise.all([
    getRelease(client, pins.baseline.id), getRelease(client, pins.successor.id), getMappingCalibration(client, pins.validationCalibration),
  ]);
  if (baseline.snapshotSha256 !== pins.baseline.snapshotSha256 || successor.snapshotSha256 !== pins.successor.snapshotSha256) {
    throw new KnowledgeWriteError(422, "Use the exact composition release fingerprints.");
  }
  if (successor.previousReleaseId !== baseline.id) {
    throw new KnowledgeWriteError(422, "Select a published composed release and its direct successor.");
  }
  const { source, target, validation } = heldOut.snapshot;
  const [{ model: baselineModel }, { model: successorModel }] = await Promise.all([
    compilePublishedComposition(client, baseline), compilePublishedComposition(client, successor),
  ]);
  const baselineCalibration = mappingForHoldout(baselineModel, source, target);
  const successorCalibration = mappingForHoldout(successorModel, source, target);
  const fits = await Promise.all([baselineCalibration, successorCalibration].map((pin) => getMappingCalibration(client, pin)));
  requireHeldOut(fits.flatMap(({ snapshot }) => snapshot.training), validation);

  const baselineScores = scoreComposition(baselineModel, source.entityId, target.entityId, validation, reportDiagnostics);
  const successorScores = scoreComposition(successorModel, source.entityId, target.entityId, validation, reportDiagnostics);
  const diagnostics = reportDiagnostics && {
    ...comparisonUncertaintyInput,
    metricContext: comparisonMetricContext({
      source, target, unit: validation[0].target.observation.unit, validationCalibration: pins.validationCalibration,
      validation: validation.map(({ source, target }) => ({ source: datasetMetricScope(source), target: datasetMetricScope(target) })),
    }, {
      procedure: "shared-held-out-affine-prediction-v1",
      split: "observations-dataset-excerpts-and-periods-held-out-of-both-fits",
      predictor: "fixed-observed-source",
    }, {
      observedMinusPredicted: comparisonMetric("Observed held-out target minus its prediction.", "observed-minus-predicted-mean"),
      rmse: comparisonMetric("Root mean squared target prediction error across the common holdout.", "held-out-rmse"),
      logPredictiveDensity: comparisonMetric("Log Gaussian predictive density of each held-out target at its fixed predictor.", scoring),
      meanLogPredictiveDensity: comparisonMetric("Mean pointwise log predictive density across the common holdout.", "mean-pointwise-log-density"),
      coveredCount: comparisonMetric("Number of held-out targets inside their own nominal 95% prediction interval.", "inclusive-interval-coverage-count"),
    }),
  };
  return {
    inputs: { kind: compositionComparisonKind, version: 1 as const, scoring, ...pins,
      calibrations: { baseline: baselineCalibration, successor: successorCalibration },
      observations: validation.map(({ source, target }) => ({ source: evidencePin(source), target: evidencePin(target) })),
      ...diagnostics },
    baseline: baselineScores, successor: successorScores,
  };
}

type CompositionComparison = {
  id: string; slug: string; snapshot: Awaited<ReturnType<typeof evaluateComparison>>; provenance: RecordedProvenance;
};
const fields = `id, slug, snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance`;

export async function readCompositionComparison(client: Reader, comparisonSlug: string) {
  const { rows: [record] } = await client.query<CompositionComparison>(
    `select ${fields} from scientific_knowledge.composition_comparisons where slug = $1`, [comparisonSlug]);
  if (!record) throw new KnowledgeWriteError(404, "Composition comparison was not found.");
  return record;
}

export async function publishCompositionComparison(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["slug", "baseline", "successor", "validationCalibration", "source", "rationale"], "Composition comparison");
  const comparisonSlug = slug(input);
  const snapshot = await evaluateComparison(client, readComparisonPins(input));
  const { rows: [record] } = await client.query<CompositionComparison>(
    `insert into scientific_knowledge.composition_comparisons (slug, snapshot, author, source, rationale)
     values ($1, $2, $3, $4, $5) returning ${fields}`,
    [comparisonSlug, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale]);
  return record;
}

export async function replayCompositionComparison(client: Reader, input: Record<string, unknown>) {
  if (input.version !== 1 || input.scoring !== scoring) {
    throw new KnowledgeWriteError(400, "Use the recorded composed comparison version and scoring rule.");
  }
  const reportDiagnostics = hasRecordedUncertainty(input) || input.metricContext !== undefined;
  const result = await evaluateComparison(client, readComparisonPins(input), reportDiagnostics);
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(result.inputs)), input)) {
    throw new KnowledgeWriteError(422, "The calibration and evidence pins and diagnostic metadata must match the recorded comparison inputs.");
  }
  return result;
}
