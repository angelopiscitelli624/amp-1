import { comparisonMetric, comparisonMetricContext, datasetMetricScope } from "./comparison-metrics";
import { comparisonUncertainty, varianceComponent } from "./comparison-uncertainty";
import { compilePoissonExecution } from "./compiler";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError } from "./execution-diagnostics";
import { datasetEvidencePin, inferenceResult, prepareConditioning, type RecordedExecution } from "./inference-engine";
import { integratePoisson, poissonQuadratureLimits } from "./poisson-quadrature";
import { alternativePoissonPriors, poissonTrainingDesignIssue, readPoissonPrior } from "./poisson-release";
import type { CompiledPoisson, PoissonPriorAlternative } from "./poisson-types";
import type { ScientificRelease } from "./release-types";
import { checkFields, choice, KnowledgeWriteError, object, uuid } from "./write-input";

type Input = { record: DatasetEvidence; split: "training" | "holdout"; role: "count" | "exposure" | "covariate"; row: number };

function evidencePin({ record, split, role, row }: Input) {
  return { ...datasetEvidencePin(record), split, role, row };
}

const poissonBackend = {
  method: { kind: "poisson-log-linear-quadrature", version: 1, ...poissonQuadratureLimits },
  accuracy: "approximate" as const,
  evidencePin,
  condition(model: CompiledPoisson["model"], inputs: Input[], reportDiagnostics: boolean) {
    const { specification, design, source, measurementSource } = model;
    const { rows, interceptPrior, covariate, assumptions, measurement } = specification;
    const training = design.filter(({ role }) => role === "training");
    const holdoutIndices = inputs.filter(({ split, role }) => split === "holdout" && role === "count").map(({ row }) => row);
    const holdout = holdoutIndices.map((index) => design[index]);
    const result = integratePoisson(interceptPrior, covariate?.prior, training, holdout);
    const predictions = holdoutIndices.map((row, index) => {
      const { count, exposure } = rows[row];
      return { countEvidenceId: count.id, rowKey: count.observation.rowKey, coverage: count.observation.coverage,
        count: count.observation.value, exposure: exposure.observation.value, ...result.predictions[index] };
    });
    const bindings = inputs.map((input) => ({ pin: evidencePin(input), ...(input.role === "count" ? { measurement: measurementSource } :
      { source: { ...source, snapshotPointer: `/poissonModel/rows/${input.row}/${input.role}` } }) }));
    const diagnostics = reportDiagnostics ? {
      metricContext: comparisonMetricContext({
        unit: measurement.unit, evidence: inputs.map(({ role, split, record }) => ({ role, split, ...datasetMetricScope(record) })),
      }, {
        procedure: "released-temporal-poisson-holdout-v1", fit: "training-only", evaluation: "frozen-later-holdout",
      }, {
        observedZeros: comparisonMetric("Number of zero counts in the holdout.", "observed-zero-count"),
        expectedZeros: comparisonMetric("Expected number of zero counts under the training-conditioned forecasts.", "sum-predictive-zero-probabilities"),
        meanSquaredStandardizedResidual: comparisonMetric("Mean of the squared deviations from each predictive mean, each scaled by its predictive variance.",
          "mean-squared-predictive-standardized-residual-v1"),
      }),
      uncertaintyReport: comparisonUncertainty("predictive-fit", {
        measurement: varianceComponent(0, measurement.unit, "assumed", "The released direct-count channel assumes exact reporting."),
        process: { status: "quantified", basis: "approximate-under-model", rationale: "Expected conditional count variance under the coefficient posterior.",
          quantities: predictions.map(({ countEvidenceId, conditionalCountVariance }) =>
            ({ kind: "variance", evidenceId: countEvidenceId, value: conditionalCountVariance, unit: `(${measurement.unit})²` })) },
        parameter: { status: "quantified", basis: "approximate-under-model", rationale: "Variation in the conditional count mean over the coefficient posterior.",
          quantities: predictions.map(({ countEvidenceId, coefficientVariance }) =>
            ({ kind: "variance", evidenceId: countEvidenceId, value: coefficientVariance, unit: `(${measurement.unit})²` })) },
        evaluationSampling: { status: "unavailable", reason: "The dispersion and zero-count diagnostics describe the frozen holdout. Their variability across evaluation samples is unestimated." },
      }),
    } : {};
    return { bindings, diagnostics: result.diagnostics.map((diagnostic) => ({ ...diagnostic, source })), output: {
      posterior: { kind: "poisson-coefficient-moments" as const, coefficients: result.coefficients },
      evidenceScore: { kind: "log-probability" as const, value: result.logTrainingEvidence },
      assumptionSource: source, assumptions, measurementAssumptions: measurement.assumptions,
      uncertainty: { unit: measurement.unit, measurementVariance: 0 },
      integration: result.integration,
      heldOut: {
        scoringRule: "sum-pointwise-log-predictive-mass" as const,
        score: predictions.reduce((sum, row) => sum + row.logPredictiveMass, 0),
        observedZeros: predictions.filter(({ count }) => count === 0).length,
        expectedZeros: predictions.reduce((sum, row) => sum + row.zeroProbability, 0),
        meanSquaredStandardizedResidual: predictions.reduce((sum, row) => sum + (row.count - row.mean) ** 2 / row.variance, 0) /
          predictions.length,
        predictions,
        ...diagnostics,
      },
    } };
  },
};

export function preparePoissonConditioning(release: ScientificRelease, query: URLSearchParams, replay?: RecordedExecution,
  selectedHoldout?: string) {
  const compiled = compilePoissonExecution(release);
  const recordedMethod = replay && object(object(replay.identity).method);
  const evidence = compiled.model.specification.rows.flatMap(({ role: split, count, exposure, covariate }, row): Input[] =>
    split === "holdout" && selectedHoldout && count.id !== selectedHoldout ? [] : [
    { record: count, split, role: "count", row }, { record: exposure, split, role: "exposure", row },
    ...(covariate ? [{ record: covariate, split, role: "covariate" as const, row }] : []),
  ]);
  if (selectedHoldout && !evidence.some(({ split }) => split === "holdout")) {
    throw new KnowledgeWriteError(422, "The selected count must be a released Poisson holdout outcome.");
  }
  const selected = query.getAll("evidenceId");
  if (Array.from(query.keys()).some((key) => key !== "evidenceId" && key !== "format") ||
      (selected.length > 0 && (selected.length !== evidence.length || selected.some((id, index) => id !== evidence[index].record.id)))) {
    throw new KnowledgeWriteError(422, "Poisson execution uses the release's frozen training and holdout evidence order.");
  }
  const reportDiagnostics = Boolean(selectedHoldout) || !replay || recordedMethod?.fitDiagnosticsVersion !== undefined;
  const method = { ...poissonBackend.method, ...(reportDiagnostics && { fitDiagnosticsVersion: 1 }),
    ...(selectedHoldout && { holdoutCountEvidenceId: selectedHoldout }) };
  return { compiled, execution: prepareConditioning({
    ...poissonBackend, method, condition: (model, inputs) => poissonBackend.condition(model, inputs, reportDiagnostics),
  }, compiled, evidence, replay) };
}

export function executePoissonRelease(release: ScientificRelease, query: URLSearchParams, replay?: RecordedExecution) {
  const method = replay && object(object(replay.identity).method);
  const selectedHoldout = method?.holdoutCountEvidenceId === undefined ? undefined : uuid(method, "holdoutCountEvidenceId");
  const { compiled, execution } = preparePoissonConditioning(release, query, replay, selectedHoldout);
  const run = execution.run();
  return { compiled, run, result: { ...inferenceResult(poissonBackend.method, compiled.model, run.request.evidence, run.output),
    diagnostics: run.diagnostics } };
}

export type PoissonInferenceResult = ReturnType<typeof executePoissonRelease>["result"];

function replayPoissonHoldout(
  release: ScientificRelease, query: URLSearchParams, replay: RecordedExecution, countEvidenceId: string,
) {
  const { compiled: { model }, run } = executePoissonRelease(release, query, replay);
  const prediction = run.output.heldOut.predictions.find((row) => row.countEvidenceId === countEvidenceId);
  const outcome = run.request.evidence.find((pin) => pin.id === countEvidenceId && pin.split === "holdout" && pin.role === "count");
  if (!prediction || !outcome) {
    throw new KnowledgeWriteError(422, "Select a held-out count scored by the recorded Poisson execution.");
  }
  return { model, run, prediction, outcome };
}

export function replayPoissonPrediction(
  release: ScientificRelease, query: URLSearchParams, replay: RecordedExecution, countEvidenceId: string,
) {
  const { model, run, prediction, outcome } = replayPoissonHoldout(release, query, replay, countEvidenceId);
  const { specification, design, source, measurementSource } = model;
  const row = specification.rows[outcome.row];
  const { offset, x } = design[outcome.row];
  const { covariate, interceptPrior, measurement, assumptions } = specification;
  const inputs = run.request.evidence.filter((pin) => pin.row === outcome.row).map((pin) => {
    const record = row[pin.role]!;
    return { pin, snapshotPointer: `/poissonModel/rows/${outcome.row}/${pin.role}`,
      transformation: record.transformation, sourceCells: record.sourceCells };
  });
  return { ...run, trace: {
    kind: "poisson-prediction" as const, version: 1 as const,
    source, assumptions, inputs, prediction,
    measurement: { source: measurementSource, assumptions: measurement.assumptions, unit: measurement.unit,
      variance: run.output.uncertainty.measurementVariance },
    design: { offset, ...(covariate && { covariate: { center: covariate.center, scale: covariate.scale, standardized: x } }) },
    priors: { intercept: interceptPrior, ...(covariate && { slope: covariate.prior }) },
    trainingRowCount: design.filter(({ role }) => role === "training").length,
    unavailable: {
      inputAttribution: "This trace follows the fixed prediction inputs through posterior integration. Separate fitted contributions or effects of changing individual inputs are unestimated.",
      structuralUncertainty: "Predictive uncertainty is conditional on this released likelihood, predictor specification, and priors.",
    },
  } };
}

export function replayPoissonTrainingOmission(
  release: ScientificRelease, query: URLSearchParams, replay: RecordedExecution, countEvidenceId: string,
) {
  const { model, run, prediction, outcome } = replayPoissonHoldout(release, query, replay, countEvidenceId);
  const { specification: { rows, interceptPrior, covariate, measurement }, design, source } = model;
  const training = run.bindings.filter(({ pin }) => pin.split === "training" && pin.role === "count");
  const estimates = ({ mean, variance, logPredictiveMass }: Pick<typeof prediction, "mean" | "variance" | "logPredictiveMass">) =>
    ({ mean, variance, logPredictiveMass });
  const baseline = estimates(prediction);
  const omissions = training.map(({ pin: { row } }) => {
    const omitted = { rowKey: rows[row].count.observation.rowKey, bindings: run.bindings.filter(({ pin }) => pin.row === row) };
    const retained = training.filter(({ pin }) => pin.row !== row).map(({ pin }) => design[pin.row]);
    const issue = poissonTrainingDesignIssue(Boolean(covariate), retained.map(({ x }) => x));
    if (issue) return { omitted, status: "unavailable" as const, reason: issue };
    try {
      const fit = integratePoisson(interceptPrior, covariate?.prior, retained, [design[outcome.row]]);
      const refit = estimates(fit.predictions[0]);
      const change = { mean: baseline.mean - refit.mean, variance: baseline.variance - refit.variance,
        logPredictiveMass: baseline.logPredictiveMass - refit.logPredictiveMass };
      return { omitted, status: "estimated" as const, refit, change, diagnostics: fit.diagnostics };
    } catch (error) {
      if (!(error instanceof ExecutionError) || error.diagnostic.stage !== "numerical") throw error;
      return { omitted, status: "unavailable" as const, reason: { code: error.diagnostic.code, message: error.message } };
    }
  });
  return { ...run, trace: {
    kind: "poisson-training-row-omission" as const, version: 1 as const, source, unit: measurement.unit,
    holdout: { countEvidenceId, rowKey: prediction.rowKey, bindings: run.bindings.filter(({ pin }) => pin.row === outcome.row) },
    priors: { intercept: interceptPrior, ...(covariate && { slope: covariate.prior }) },
    baseline, omissions,
  } };
}

export function readPoissonPriorSensitivityRequest(value: unknown) {
  const input = object(value);
  checkFields(input, ["version", "execution", "countEvidenceId", "coefficient", "prior"], "Poisson prior sensitivity request");
  if (input.version !== 1) throw new KnowledgeWriteError(422, "Use Poisson prior sensitivity request version 1.");
  return { execution: input.execution, countEvidenceId: uuid(input, "countEvidenceId"),
    coefficient: choice(input, "coefficient", ["intercept", "slope"]), prior: readPoissonPrior(input.prior) };
}

export function replayPoissonPriorSensitivity(
  release: ScientificRelease, query: URLSearchParams, replay: RecordedExecution, countEvidenceId: string,
  { coefficient, prior }: PoissonPriorAlternative,
) {
  const { model, run, prediction, outcome } = replayPoissonHoldout(release, query, replay, countEvidenceId);
  const { design, source, specification: { interceptPrior, covariate, measurement } } = model;
  const { intercept, slope } = alternativePoissonPriors(model, { coefficient, prior });
  const scoredRows = run.bindings.filter(({ pin }) => pin.split === "holdout" && pin.role === "count").map(({ pin }) => pin.row);
  const fit = integratePoisson(intercept, slope, design.filter(({ role }) => role === "training"), scoredRows.map((row) => design[row]));
  const { mean, variance, logPredictiveMass } = fit.predictions[scoredRows.indexOf(outcome.row)];
  return { ...run, trace: {
    kind: "poisson-coefficient-prior-sensitivity" as const, version: 1 as const,
    inputs: { version: 1 as const, execution: run.request, countEvidenceId, coefficient, prior },
    source, unit: measurement.unit,
    holdout: { rowKey: prediction.rowKey, bindings: run.bindings.filter(({ pin }) => pin.row === outcome.row) },
    releasedPriors: { intercept: interceptPrior, ...(covariate && { slope: covariate.prior }) },
    baseline: { mean: prediction.mean, variance: prediction.variance, logPredictiveMass: prediction.logPredictiveMass },
    alternative: { mean, variance, logPredictiveMass },
    change: { mean: mean - prediction.mean, variance: variance - prediction.variance,
      logPredictiveMass: logPredictiveMass - prediction.logPredictiveMass },
    diagnostics: fit.diagnostics, integration: fit.integration,
  } };
}
