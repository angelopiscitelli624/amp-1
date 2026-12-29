import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { readCalibrationAttemptRevision, recordCalibrationAttempt, type EvidencePairPin,
  type FitEvidenceReason } from "./calibration-attempt-store";
import { readReleasePin } from "./comparison-inputs";
import { comparisonMetric, comparisonMetricContext, datasetMetricScope } from "./comparison-metrics";
import { comparisonUncertainty, varianceComponent } from "./comparison-uncertainty";
import { getEvidenceRecords } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { getMappingCalibration, publishMappingCalibration, type CalibrationEndpoint, type CalibrationPair } from "./mapping-calibration-store";
import { getRelease } from "./releases";
import type { ScientificRelease } from "./release-types";
import { observationCoverageIssue, type ReferencePeriod } from "./variable-contract";
import type { Provenance } from "./write-handler";
import { checkFields, KnowledgeWriteError, list, object, revision, uuid } from "./write-input";

const method = { kind: "ordinary-least-squares-affine", version: 2 } as const;
export const affineCalibrationReplayKind = "affine-calibration";
type Reader = Pick<PoolClient, "query">;

export function affineCalibrationReplayInputs({ id, version }: { id: string; version: number }) {
  return { kind: affineCalibrationReplayKind, version: 1 as const, calibration: { id, version } };
}

export function mappingCalibrationMetadata(
  source: CalibrationEndpoint, target: CalibrationEndpoint, training: CalibrationPair[], validation: CalibrationPair[], noiseVariance: number,
) {
  const scope = (pairs: CalibrationPair[]) => pairs.map(({ source, target }) => ({
    source: datasetMetricScope(source), target: datasetMetricScope(target),
  }));
  const unit = validation[0].target.observation.unit;
  const metricContext = comparisonMetricContext({ source, target, unit, training: scope(training), validation: scope(validation) }, {
    procedure: "affine-training-and-matched-held-out-validation-v1",
    estimator: method,
    split: "nonoverlapping-periods-and-disjoint-dataset-versions-and-source-excerpts",
    assumptions: ["fixed-source-values", "independent-homoskedastic-normal-errors"],
  }, {
    trainingRmse: comparisonMetric("Root mean squared target residual across the training pairs.", "in-sample-rmse"),
    validationRmse: comparisonMetric("Root mean squared target prediction error across held-out pairs.", "held-out-rmse"),
    validationMeanError: comparisonMetric("Mean observed target minus its prediction across held-out pairs.", "held-out-mean-signed-error"),
    validationPrediction95: comparisonMetric("Nominal 95% interval for each held-out target at its fixed source value.",
      "ols-student-t-new-observation-prediction-interval"),
    coveredCount: comparisonMetric("Number of held-out target values inside their own nominal prediction interval.", "inclusive-interval-coverage-count"),
  });
  const uncertaintyReport = comparisonUncertainty("affine-calibration", {
    parameter: { status: "quantified", basis: "exact-under-model",
      rationale: "The conditional OLS coefficient estimates have separate standard errors and a joint covariance.",
      quantities: [
        { kind: "record-reference", pointer: "/estimates/standardErrors", representation: "offset-and-scale-standard-errors" },
        { kind: "record-reference", pointer: "/estimates/offsetScaleCovariance", representation: "offset-scale-covariance" },
      ] },
    process: varianceComponent(noiseVariance, unit, "exact-under-model", "Residual variance estimated on training pairs with n minus two degrees of freedom."),
    predictive: { status: "quantified", basis: "exact-under-model",
      rationale: "Intervals combine residual variation and fitted-mean uncertainty at each fixed source observation.",
      quantities: [{ kind: "record-reference", pointer: "/diagnostics/validationPrediction95/observations", representation: "student-t-prediction-intervals" }] },
    evaluationSampling: { status: "unavailable", reason: "Sampling variability of RMSE, mean error, and interval membership across validation panels is unestimated." },
  });
  return { metricContext, uncertaintyReport };
}

class CalibrationEvidenceError extends KnowledgeWriteError {
  constructor(public readonly code: FitEvidenceReason, message: string) {
    super(422, message);
  }
}

function readEndpoint(value: unknown): CalibrationEndpoint {
  const input = object(value);
  checkFields(input, ["release", "entityId"], "Calibration endpoint");
  const release = object(input.release);
  checkFields(release, ["id", "snapshotSha256"], "Calibration release pin");
  return { release: readReleasePin(release), entityId: uuid(input, "entityId") };
}

function readPairs(input: Record<string, unknown>, key: "training" | "validation") {
  return list(input, key, (pair) => {
    checkFields(pair, ["sourceEvidenceId", "targetEvidenceId"], "Calibration pair");
    return { sourceEvidenceId: uuid(pair, "sourceEvidenceId"), targetEvidenceId: uuid(pair, "targetEvidenceId") };
  });
}

function requireEnoughPairs(training: EvidencePairPin[], validation: EvidencePairPin[]) {
  if (training.length < 3) throw new CalibrationEvidenceError("insufficient-pairs", "A calibration needs at least 3 training pair(s).");
  if (!validation.length) throw new CalibrationEvidenceError("insufficient-pairs", "A calibration needs at least 1 validation pair(s).");
}

function releasedEquation(release: ScientificRelease, endpoint: CalibrationEndpoint) {
  const specification = release.snapshot.structuralModel?.specification;
  if (specification?.timeIndexed || specification?.populationIndexed) {
    throw new KnowledgeWriteError(422, "Mapping calibration endpoints require releases with entity-only variable IDs.");
  }
  const equation = specification?.equations.find(({ variable }) => variable.entityId === endpoint.entityId);
  if (release.snapshotSha256 !== endpoint.release.snapshotSha256 || release.snapshotFormat !== 1 ||
      !release.validation.valid || !equation?.contract) {
    throw new KnowledgeWriteError(422, "Use an exact constituent release fingerprint and an equation with a variable contract.");
  }
  return { ...equation, contract: equation.contract, domainId: release.domainId };
}

function observedCoverage(record: DatasetEvidence, { domainId, variable, contract }: ReturnType<typeof releasedEquation>) {
  if (record.domainId !== domainId || record.target.entityId !== variable.entityId ||
      record.target.definitionId !== variable.definitionId || record.target.revision !== variable.revision ||
      record.observation.unit !== contract.unit) {
    throw new CalibrationEvidenceError("incompatible-evidence", "Each observation must match its endpoint definition revision, domain, and unit.");
  }
  const coverage = record.observation.coverage;
  if (!coverage) throw new CalibrationEvidenceError("incompatible-evidence", "Calibration observations require structured coverage.");
  const issue = observationCoverageIssue({ ...contract, referencePeriod: coverage.referencePeriod }, coverage);
  if (issue) throw new CalibrationEvidenceError("incompatible-evidence", `Calibration evidence ${record.id} ${issue}`);
  return coverage;
}

function studentTCritical95(degreesOfFreedom: number) {
  const rootDegrees = Math.sqrt(degreesOfFreedom);
  const oddDegrees = degreesOfFreedom % 2 === 1;
  let lower = 0;
  let upper = 16; // Even the heaviest-tailed case (one degree of freedom) has a critical value below 16.
  for (let iteration = 0; iteration < 48; iteration++) {
    const t = (lower + upper) / 2;
    const angle = Math.atan(t / rootDegrees);
    const sine = Math.sin(angle);
    const cosine = Math.cos(angle);
    // Substituting t = sqrt(df) * tan(angle) gives an integral of cos(angle)^(df - 1).
    // Integration by parts reduces that power by two. Normalize by the integral to pi/2.
    let partial = oddDegrees ? angle : sine;
    let full = oddDegrees ? Math.PI / 2 : 1;
    for (let power = oddDegrees ? 2 : 3; power < degreesOfFreedom; power += 2) {
      partial = ((power - 1) * partial + sine * cosine ** (power - 1)) / power;
      full *= (power - 1) / power;
    }
    if (partial / full < 0.95) lower = t;
    else upper = t;
  }
  return (lower + upper) / 2;
}

function fitAffine(training: CalibrationPair[], validation: CalibrationPair[], version: 1 | 2) {
  const size = training.length;
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value / values.length, 0);
  const xMean = mean(training.map(({ source }) => source.observation.value));
  const yMean = mean(training.map(({ target }) => target.observation.value));
  const xSquares = training.reduce((sum, { source }) => sum + (source.observation.value - xMean) ** 2, 0);
  const crossProducts = training.reduce((sum, { source, target }) =>
    sum + (source.observation.value - xMean) * (target.observation.value - yMean), 0);
  if (!Number.isFinite(xSquares) || xSquares <= 0) {
    throw new CalibrationEvidenceError(xSquares === 0 ? "no-predictor-variation" : "unusable-fit",
      "Training source observations need finite, nonzero variation.");
  }
  const scale = crossProducts / xSquares;
  const offset = yMean - scale * xMean;
  const predict = (source: DatasetEvidence) => offset + scale * source.observation.value;
  const residual = ({ source, target }: CalibrationPair) => target.observation.value - predict(source);
  const trainingMse = mean(training.map((pair) => residual(pair) ** 2));
  const residualDegreesOfFreedom = size - 2;
  const noiseVariance = trainingMse * (size / residualDegreesOfFreedom);
  const scaleError = Math.sqrt(noiseVariance / xSquares);
  const offsetError = Math.hypot(Math.sqrt(noiseVariance / size), xMean * scaleError);
  const offsetScaleCovariance = -xMean * (noiseVariance / xSquares);
  const validationErrors = validation.map(residual);
  const diagnostics = {
    trainingRmse: Math.sqrt(trainingMse),
    validationRmse: Math.sqrt(mean(validationErrors.map((error) => error ** 2))),
    validationMeanError: mean(validationErrors),
  };
  if (scale === 0 || ![scale, offset, noiseVariance, offsetError, scaleError,
    ...Object.values(diagnostics)].every(Number.isFinite)) {
    throw new CalibrationEvidenceError("unusable-fit", "The observations do not identify a usable affine mapping with finite diagnostics and a nonzero scale.");
  }
  const estimates = { offset, scale, noiseVariance, standardErrors: { offset: offsetError, scale: scaleError }, residualDegreesOfFreedom };
  if (version === 1) return { method: { kind: method.kind, version } as const, estimates, diagnostics };
  if (!Number.isFinite(offsetScaleCovariance)) {
    throw new CalibrationEvidenceError("unusable-fit", "The observations do not identify a usable affine mapping with finite diagnostics and a nonzero scale.");
  }
  const criticalValue = studentTCritical95(residualDegreesOfFreedom);
  const residualSd = Math.sqrt(noiseVariance);
  const rootXSquares = Math.sqrt(xSquares);
  const observations = validation.map(({ source, target }) => {
    const predicted = predict(source);
    const observed = target.observation.value;
    // The first term covers variation of a new observation. The other terms cover uncertainty in the fitted mean.
    const predictionSd = residualSd * Math.hypot(1, 1 / Math.sqrt(size), (source.observation.value - xMean) / rootXSquares);
    const margin = criticalValue * predictionSd;
    const predictionInterval95 = { lower: predicted - margin, upper: predicted + margin };
    if (!Object.values(predictionInterval95).every(Number.isFinite)) {
      throw new CalibrationEvidenceError("unusable-fit", "The calibration must yield finite held-out prediction intervals.");
    }
    return { sourceEvidenceId: source.id, targetEvidenceId: target.id, predicted, observed, predictionInterval95,
      covered: observed >= predictionInterval95.lower && observed <= predictionInterval95.upper };
  });
  return {
    method,
    estimates: { ...estimates, offsetScaleCovariance },
    diagnostics: { ...diagnostics, validationPrediction95: {
      criticalValue, coveredCount: observations.filter(({ covered }) => covered).length, totalCount: observations.length, observations,
    } },
  };
}

async function loadFitInputs(client: Reader, source: CalibrationEndpoint, target: CalibrationEndpoint,
  trainingPins: EvidencePairPin[], validationPins: EvidencePairPin[]) {
  const evidenceIds = [...trainingPins, ...validationPins].flatMap((pair) => [pair.sourceEvidenceId, pair.targetEvidenceId]);
  if (new Set(evidenceIds).size !== evidenceIds.length) {
    throw new KnowledgeWriteError(422, "Do not reuse evidence records across calibration pairs or data splits.");
  }
  const [sourceRelease, targetRelease, evidence] = await Promise.all([
    getRelease(client, source.release.id), getRelease(client, target.release.id), getEvidenceRecords(client, evidenceIds),
  ]);
  const sourceEquation = releasedEquation(sourceRelease, source);
  const targetEquation = releasedEquation(targetRelease, target);
  if (sourceRelease.domainId === targetRelease.domainId || targetEquation.parents.length) {
    throw new KnowledgeWriteError(422, "Calibration requires different constituent domains and a root target equation.");
  }
  return { evidence, sourceEquation, targetEquation };
}

export async function replayMappingCalibration(client: Reader, input: Record<string, unknown>) {
  checkFields(input, ["kind", "version", "calibration"], "Affine calibration replay inputs");
  const pin = object(input.calibration);
  checkFields(pin, ["id", "version"], "Calibration revision pin");
  const calibration = await getMappingCalibration(client, { id: uuid(pin, "id"), version: revision(pin, "version") });
  const archived = calibration.snapshot;
  if (archived.method.kind !== method.kind || (archived.method.version !== 1 && archived.method.version !== 2)) {
    throw new KnowledgeWriteError(422, "The archived affine calibration method is unavailable.");
  }
  const { source, target } = archived;
  const pins = (pairs: CalibrationPair[]) => pairs.map((pair) => ({ sourceEvidenceId: pair.source.id, targetEvidenceId: pair.target.id }));
  const trainingPins = pins(archived.training);
  const validationPins = pins(archived.validation);
  const { evidence, sourceEquation, targetEquation } = await loadFitInputs(client, source, target, trainingPins, validationPins);
  const { training, validation } = prepareFitPairs(evidence, trainingPins, validationPins, sourceEquation, targetEquation);
  const fit = fitAffine(training, validation, archived.method.version);
  const metadata = archived.metricContext || archived.uncertaintyReport
    ? mappingCalibrationMetadata(source, target, training, validation, fit.estimates.noiseVariance) : undefined;
  const snapshot = {
    source, target, training, validation, ...fit,
    ...(archived.metricContext && { metricContext: metadata!.metricContext }),
    ...(archived.uncertaintyReport && { uncertaintyReport: metadata!.uncertaintyReport }),
  };
  return { inputs: affineCalibrationReplayInputs(calibration), snapshot,
    matches: isDeepStrictEqual(JSON.parse(JSON.stringify(snapshot)), archived) };
}

function prepareFitPairs(
  evidence: DatasetEvidence[], trainingPins: EvidencePairPin[], validationPins: EvidencePairPin[],
  sourceEquation: ReturnType<typeof releasedEquation>, targetEquation: ReturnType<typeof releasedEquation>,
) {
  requireEnoughPairs(trainingPins, validationPins);
  const byId = new Map(evidence.map((record) => [record.id, record]));
  const periods: ReferencePeriod[] = [];
  function resolvePair({ sourceEvidenceId, targetEvidenceId }: EvidencePairPin): CalibrationPair {
    const source = byId.get(sourceEvidenceId)!;
    const target = byId.get(targetEvidenceId)!;
    const sourceCoverage = observedCoverage(source, sourceEquation);
    const targetCoverage = observedCoverage(target, targetEquation);
    const issue = observationCoverageIssue(sourceCoverage, targetCoverage);
    if (issue) {
      throw new CalibrationEvidenceError("incompatible-evidence",
        `Each pair must cover the same population, geography, resolution, and dates. The pair ${issue}`);
    }
    periods.push(sourceCoverage.referencePeriod);
    return { source, target };
  }
  const training = trainingPins.map(resolvePair);
  const validation = validationPins.map(resolvePair);
  periods.sort((left, right) => left.start.localeCompare(right.start));
  if (periods.some(({ start }, index) => index > 0 && start <= periods[index - 1].end)) {
    throw new CalibrationEvidenceError("incompatible-evidence", "Calibration pairs must have nonoverlapping reference periods.");
  }
  const datasetKeys = (pairs: CalibrationPair[]) => pairs.flatMap(({ source, target }) =>
    [source.dataset, target.dataset].flatMap(({ id, version, sourceSha256 }) => [`${id}/${version}`, sourceSha256]));
  const trainingDatasets = new Set(datasetKeys(training));
  if (datasetKeys(validation).some((key) => trainingDatasets.has(key))) {
    throw new CalibrationEvidenceError("incompatible-evidence", "Validation must use dataset versions and source excerpts held out of training.");
  }
  return { training, validation };
}

export async function fitMappingCalibration(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["sourceEndpoint", "targetEndpoint", "training", "validation", "calibrationId", "expectedVersion",
    "attempt", "source", "rationale"], "Mapping calibration");
  const source = readEndpoint(input.sourceEndpoint);
  const target = readEndpoint(input.targetEndpoint);
  const trainingPins = readPairs(input, "training");
  const validationPins = readPairs(input, "validation");
  const attempt = input.attempt === undefined ? undefined : readCalibrationAttemptRevision(input.attempt);
  if (!attempt) requireEnoughPairs(trainingPins, validationPins);
  const { evidence, sourceEquation, targetEquation } = await loadFitInputs(client, source, target, trainingPins, validationPins);
  const previous = input.calibrationId !== undefined || input.expectedVersion !== undefined ?
    { id: uuid(input, "calibrationId"), expectedVersion: revision(input, "expectedVersion") } : undefined;
  try {
    const { training, validation } = prepareFitPairs(evidence, trainingPins, validationPins, sourceEquation, targetEquation);
    const fit = fitAffine(training, validation, method.version);
    const calibration = await publishMappingCalibration(client, {
      source, target, training, validation, ...fit,
      ...mappingCalibrationMetadata(source, target, training, validation, fit.estimates.noiseVariance),
    }, provenance, previous);
    return { ...calibration, comparisonInputs: affineCalibrationReplayInputs(calibration) };
  } catch (error) {
    if (!attempt || !(error instanceof CalibrationEvidenceError)) throw error;
    const predecessor = previous && { id: previous.id, version: previous.expectedVersion };
    if (predecessor) await getMappingCalibration(client, predecessor);
    const record = await recordCalibrationAttempt(client, attempt, {
      status: "insufficient-evidence", kind: "affine-fit", releases: [source.release, target.release], evidence,
      fit: { method, sourceEndpoint: source, targetEndpoint: target, training: trainingPins, validation: validationPins,
        ...(predecessor && { predecessor }) },
      reason: { code: error.code, detail: error.message },
    }, provenance);
    return { status: record.snapshot.status, attempt: record };
  }
}
