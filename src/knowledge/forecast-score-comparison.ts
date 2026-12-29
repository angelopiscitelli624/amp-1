import { comparisonMetric, comparisonMetricContext, datasetMetricScope, recordMetricContext } from "./comparison-metrics";
import {
  comparisonUncertainty, comparisonUncertaintyInput, hasRecordedUncertainty, varianceComponent, type ComparisonUncertainty,
} from "./comparison-uncertainty";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { gaussianPredictiveInterval95 } from "./gaussian-observations";
import { releasePin, type ReleasePin } from "./release-types";
import { readForecastExecutionPins, type ForecastExecutionPins } from "./structural-forecast";
import { KnowledgeWriteError, checkFields, choice, finiteNumber, object, revision, sha256Fingerprint, uuid } from "./write-input";

export const forecastScoring = {
  retrospective: "observed-minus-forecast-v1",
  prospective: "absolute-error-and-95-percent-coverage-v1",
  sensitivity: "retrospective-continuation-sensitivity-v1",
} as const;

type Scoring = typeof forecastScoring[keyof typeof forecastScoring];
type ScoreableForecast = {
  release: ReleasePin;
  forecastMean: number;
  predictiveInterval95: { lower: number; upper: number };
  varianceComponents?: { measurementVariance?: number; processVariance?: number };
  uncertaintyReport?: ComparisonUncertainty;
  forecastExecution?: ForecastExecutionPins;
};

type ForecastSummary = ScoreableForecast & { measurement?: { variance: number }; referenceMean?: number };

function recordedForecast(forecast: ForecastSummary, unit: string, report: boolean): ScoreableForecast {
  const { release, forecastMean, predictiveInterval95, forecastExecution } = forecast;
  const inputs = { release: releasePin(release), forecastMean, predictiveInterval95, ...(forecastExecution && { forecastExecution }) };
  if (!report) return inputs;
  const measurementVariance = forecast.varianceComponents?.measurementVariance ?? forecast.measurement?.variance;
  const processVariance = forecast.varianceComponents?.processVariance;
  const continued = forecastExecution?.version === 2;
  const varianceComponents = {
    ...(measurementVariance !== undefined && { measurementVariance }),
    ...(processVariance !== undefined && { processVariance }),
  };
  return { ...inputs, ...(Object.keys(varianceComponents).length > 0 && { varianceComponents }),
    uncertaintyReport: comparisonUncertainty("forecast-prediction", {
      predictive: { status: "quantified", basis: "recorded", rationale: "The archived forecast supplies a nominal predictive interval.",
        quantities: [{ kind: "interval", ...predictiveInterval95, level: 0.95, unit }] },
      ...(measurementVariance !== undefined && { measurement: varianceComponent(measurementVariance, unit, "assumed",
        "The archived forecast uses a released Gaussian measurement channel.") }),
      ...(processVariance !== undefined && { process: varianceComponent(processVariance, unit, "exact-under-model",
        continued ? "Variation in the released predictive model on the observation scale." :
          "Structural disturbance variance projected onto the observation scale under the recorded intervention.") }),
      posterior: { status: "unavailable", reason: continued ? "The release already incorporates fitted historical evidence." :
        "The forecast conditions on fixed intervention assignments." },
      parameter: { status: "unavailable", reason: "The forecast conditions on fixed model coefficients." },
    }),
  };
}

export function recordForecastScoreInputs<Rule extends Scoring>(
  scoring: Rule, forecasts: ForecastSummary[], outcome: DatasetEvidence, reportUncertainty = true,
) {
  const { id, version, sourceSha256 } = outcome.dataset;
  const prospective = scoring === forecastScoring.prospective;
  const sensitivity = scoring === forecastScoring.sensitivity;
  const completeScores = prospective || sensitivity;
  const pinned = forecasts.some(({ forecastExecution }) => forecastExecution !== undefined);
  const continuation = forecasts[0]?.forecastExecution;
  const baseline = continuation?.version === 2 ? {
    evidenceId: continuation.anchorEvidenceId, forecastMean: forecasts[0].referenceMean!,
  } : undefined;
  if ((sensitivity && !baseline) ||
    (baseline && (!completeScores || !Number.isFinite(baseline.forecastMean) || forecasts.some(({ forecastExecution, referenceMean }) =>
    forecastExecution?.version !== 2 || forecastExecution.anchorEvidenceId !== baseline.evidenceId || referenceMean !== baseline.forecastMean)))) {
    throw new KnowledgeWriteError(422, "Continuation comparisons require the same pinned observed benchmark for every forecast.");
  }
  if (pinned && (!reportUncertainty || forecasts.some(({ forecastExecution }) => forecastExecution === undefined))) {
    throw new KnowledgeWriteError(422, "Execution-backed forecast scores require execution pins and uncertainty for every forecast.");
  }
  const metricContext = comparisonMetricContext({ outcome: datasetMetricScope(outcome) }, {
    procedure: sensitivity ? forecastScoring.sensitivity : prospective ?
      "registered-forecast-outcome-evaluation-v1" : "retrospective-scenario-outcome-evaluation-v1",
    evidenceRole: "observed-evaluation-outcome",
    evaluatedOutcomeCount: 1,
    evidenceEligibility: prospective ? "registered-outcome-identity-and-source-imported-after-registration" :
      "separate-outcome-matched-to-anchor-measure-unit-and-geographic-row",
    predictionInputs: pinned ? "pinned-forecast-executions" : "recorded-forecast-mean-and-95-percent-predictive-interval",
    replayChecks: ["release-fingerprints", "dataset-version-and-source-fingerprint", "outcome-identity-and-value",
      ...(pinned ? ["forecast-execution-identities-and-bindings", "regenerated-forecast-summaries"] : [])],
  }, {
    observedMinusForecast: comparisonMetric("Signed error of each forecast mean for the pinned outcome, in the observation's units.",
      "observed-minus-forecast-mean"),
    ...(completeScores && {
      absoluteError: comparisonMetric("Magnitude of each forecast mean's error for the pinned outcome, in the observation's units.",
        "absolute-observed-minus-forecast-mean"),
      withinPredictiveInterval: comparisonMetric("Whether the single pinned outcome falls within each forecast's recorded nominal 95% predictive interval.",
        "inclusive-95-percent-interval-membership"),
    }),
  });
  return recordMetricContext({
    kind: "forecast-score-comparison" as const,
    version: pinned ? 2 as const : 1 as const,
    scoring,
    forecasts: forecasts.map((forecast) => recordedForecast(forecast, outcome.observation.unit, reportUncertainty)),
    outcome: { id: outcome.id, value: outcome.observation.value, dataset: { id, version, sourceSha256 } },
    ...(baseline && { baseline }),
    ...(reportUncertainty && comparisonUncertaintyInput),
  }, metricContext);
}

type ScoreInputs = ReturnType<typeof recordForecastScoreInputs>;

export function scoreForecastBaseline(inputs: ScoreInputs) {
  const baseline = inputs.baseline;
  if (!baseline) return undefined;
  const observedMinusForecast = inputs.outcome.value - baseline.forecastMean;
  return { ...baseline, observedMinusForecast, absoluteError: Math.abs(observedMinusForecast) };
}

export function scoreForecasts(forecasts: ScoreableForecast[], observed: number) {
  return forecasts.map(({ release, forecastMean, predictiveInterval95: { lower, upper } }) => {
    const observedMinusForecast = observed - forecastMean;
    if (!Number.isFinite(observedMinusForecast)) {
      throw new KnowledgeWriteError(422, "The comparison requires finite errors.");
    }
    return { releaseId: release.id, observedMinusForecast, absoluteError: Math.abs(observedMinusForecast),
      withinPredictiveInterval: observed >= lower && observed <= upper };
  });
}

export function compareForecastScores(inputs: ScoreInputs) {
  const scores = scoreForecasts(inputs.forecasts, inputs.outcome.value);
  const baselineScore = scoreForecastBaseline(inputs);
  return { inputs, scores: inputs.scoring !== forecastScoring.retrospective ? scores :
    scores.map(({ releaseId, observedMinusForecast }) => ({ releaseId, observedMinusForecast })),
    ...(baselineScore && { baselineScore }) };
}

export function readForecastScoreInputs(input: Record<string, unknown>): ScoreInputs {
  const version = input.version;
  if (version !== 1 && version !== 2) throw new KnowledgeWriteError(400, "Forecast replay requires version 1 or 2 inputs.");
  const scoring = choice(input, "scoring", Object.values(forecastScoring));
  const reportUncertainty = hasRecordedUncertainty(input);
  if (version === 2 && !reportUncertainty) throw new KnowledgeWriteError(422, "Version 2 forecast replay requires recorded uncertainty.");
  if (!Array.isArray(input.forecasts) || input.forecasts.length > 2 ||
      input.forecasts.length < (scoring === forecastScoring.prospective ? 1 : 2)) {
    throw new KnowledgeWriteError(400, scoring === forecastScoring.prospective
      ? "Supply one or two ordered forecasts." : "Supply the two ordered forecasts.");
  }
  const forecasts = input.forecasts.map((value) => {
    const forecast = object(value);
    const release = object(forecast.release);
    const interval = object(forecast.predictiveInterval95);
    const forecastMean = finiteNumber(forecast, "forecastMean");
    const lower = finiteNumber(interval, "lower");
    const upper = finiteNumber(interval, "upper");
    if (lower > forecastMean || upper < forecastMean) {
      throw new KnowledgeWriteError(400, "Each predictive interval must contain its forecast mean.");
    }
    const summary: ScoreableForecast = { release: { id: uuid(release, "id"), snapshotSha256: sha256Fingerprint(release, "snapshotSha256") },
      forecastMean, predictiveInterval95: { lower, upper } };
    if (version === 2) summary.forecastExecution = readForecastExecutionPins(forecast.forecastExecution);
    else if (forecast.forecastExecution !== undefined) throw new KnowledgeWriteError(422, "Execution pins require version 2 forecast inputs.");
    if (reportUncertainty && forecast.varianceComponents !== undefined) {
      const variances = object(forecast.varianceComponents);
      checkFields(variances, ["measurementVariance", "processVariance"], "Forecast variance components");
      const measurementVariance = variances.measurementVariance === undefined ? undefined : finiteNumber(variances, "measurementVariance");
      const processVariance = variances.processVariance === undefined ? undefined : finiteNumber(variances, "processVariance");
      if ((measurementVariance ?? 0) < 0 || (processVariance ?? 0) < 0) {
        throw new KnowledgeWriteError(422, "Recorded forecast variance components must be nonnegative.");
      }
      if (measurementVariance !== undefined && processVariance !== undefined) {
        const expected = gaussianPredictiveInterval95(forecastMean, measurementVariance + processVariance);
        if (expected.lower !== lower || expected.upper !== upper) {
          throw new KnowledgeWriteError(422, "Forecast variance components must reproduce the recorded interval.");
        }
      }
      summary.varianceComponents = { measurementVariance, processVariance };
    }
    return summary;
  });
  if (forecasts[0].release.id === forecasts[1]?.release.id) {
    throw new KnowledgeWriteError(400, "Supply two distinct forecast releases.");
  }
  const outcome = object(input.outcome);
  const dataset = object(outcome.dataset);
  return { kind: "forecast-score-comparison", version, scoring, forecasts, outcome: {
    id: uuid(outcome, "id"), value: finiteNumber(outcome, "value"),
    dataset: { id: uuid(dataset, "id"), version: revision(dataset, "version"),
      sourceSha256: sha256Fingerprint(dataset, "sourceSha256") },
  }, ...(reportUncertainty && comparisonUncertaintyInput) };
}
