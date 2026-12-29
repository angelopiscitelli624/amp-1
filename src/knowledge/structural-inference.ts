import { comparisonScoring, recordComparisonInputs } from "./comparison-inputs";
import { modelSupportUncertainty } from "./comparison-uncertainty";
import { compileGaussianExecution } from "./compiler";
import { ExecutionError } from "./execution-diagnostics";
import { measurementSignature } from "./gaussian-observations";
import { gaussianMeasurementVariableId, inferenceResult, linearGaussianBackend, prepareConditioning,
  type RecordedExecution } from "./inference-engine";
import { equationVariableKey, subgroupContributions } from "./linear-gaussian";
import { modelSupportFromLogBayesFactor, type ModelPrior } from "./model-prior";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError, uuid } from "./write-input";

export function selectedStructuralEvidenceIds(query: URLSearchParams, minimum = 1) {
  const ids = query.getAll("evidenceId");
  if (ids.length < minimum || ids.length > 64 || query.has("scenario")) {
    throw new KnowledgeWriteError(400, `Specify ${minimum} to 64 pinned dataset evidence IDs.`);
  }
  const evidenceIds = ids.map((id) => uuid({ id }, "id"));
  if (new Set(evidenceIds).size !== ids.length) throw new KnowledgeWriteError(400, "Evidence IDs must be distinct.");
  return evidenceIds;
}

export function prepareStructuralConditioning(release: ScientificRelease, evidenceIds: string[], replay?: RecordedExecution) {
  const ir = compileGaussianExecution(release);
  const compiled = ir.model;
  const pinned = new Map(compiled.structuralEvidence?.map((record) => [record.id, record]));
  const evidence = evidenceIds.map((id) => {
    const record = pinned.get(id);
    if (!record) {
      throw new ExecutionError({
        stage: "evidence", code: "unpinned-gaussian-evidence", evidenceId: id,
        message: "Each evidence record must be pinned in the release.",
      });
    }
    return record;
  });
  return { ir, compiled, evidence, execution: prepareConditioning(linearGaussianBackend, ir, evidence, replay) };
}

export function executeStructuralConditioning(release: ScientificRelease, evidenceIds: string[], replay?: RecordedExecution) {
  const { compiled, evidence, execution } = prepareStructuralConditioning(release, evidenceIds, replay);
  return { compiled, evidence, execution: execution.run() };
}

export function replayGaussianOmission(
  release: ScientificRelease, evidenceIds: string[], variableId: string, replay: RecordedExecution,
) {
  const { ir, compiled, evidence, execution } = prepareStructuralConditioning(release, evidenceIds, replay);
  if (evidence.length < 2) {
    throw new KnowledgeWriteError(422, "Observation omission requires at least two pinned conditioning observations.");
  }
  const baseline = execution.run();
  const { posterior } = baseline.output;
  const index = posterior.entityIds.indexOf(variableId);
  if (index < 0) throw new KnowledgeWriteError(422, "The selected variable is unavailable in the pinned Gaussian execution.");

  const { specification } = compiled.structuralModel;
  const equation = specification.equations.find((equation) => equationVariableKey(equation, specification) === variableId);
  // Older releases can declare the variable's scale through an identity measurement of the same definition.
  const { gaussianMeasurement, gaussianMeasurements } = compiled;
  const channels = gaussianMeasurements ?? (gaussianMeasurement ? [gaussianMeasurement] : []);
  const identityUnits = new Set(channels.filter((measurement) =>
    gaussianMeasurementVariableId(measurement) === variableId &&
    !measurement.observationTarget && (measurement.intercept ?? 0) === 0 && (measurement.loading ?? 1) === 1,
  ).map(({ unit }) => unit));
  const unit = equation?.contract?.unit ?? (identityUnits.size === 1 ? [...identityUnits][0] : null);
  const marginal = (joint: typeof posterior) =>
    ({ mean: joint.mean[index], standardDeviation: Math.sqrt(joint.covariance[index][index]) });
  const full = marginal(posterior);

  return {
    kind: "gaussian-observation-omission" as const,
    version: 1 as const,
    request: baseline.request,
    target: { ...compiled.variables[index], variableId, unit },
    full,
    diagnostics: baseline.diagnostics,
    omissions: baseline.bindings.map((omitted, omittedIndex) => {
      const retained = evidence.filter((_, index) => index !== omittedIndex);
      const reduced = prepareConditioning(linearGaussianBackend, ir, retained).run();
      const without = marginal(reduced.output.posterior);
      const meanChange = full.mean - without.mean;
      if (!Number.isFinite(meanChange)) {
        throw new KnowledgeWriteError(422, "Observation omission requires a finite change in posterior mean.");
      }
      return { omitted, retainedEvidenceIds: retained.map(({ id }) => id), without, meanChange };
    }),
  };
}

export function conditionStructuralRelease(release: ScientificRelease, evidenceIds: string[]) {
  const { compiled, evidence, execution: { request, output } } = executeStructuralConditioning(release, evidenceIds);
  const { kind, version } = request.identity.method;
  const result = inferenceResult({ kind, version }, compiled, evidence, output);
  return {
    ...result,
    model: { id: compiled.structuralModel.id, revision: compiled.structuralModel.revision, source: compiled.source },
    ...(compiled.population && { population: compiled.population }),
    ...(compiled.aggregations && { aggregations: subgroupContributions(compiled.aggregations, result.posterior) }),
    variables: compiled.variables,
    ...(compiled.gaussianMeasurement && { measurement: compiled.gaussianMeasurement }),
    prior: compiled.joint,
  };
}

export function compareStructuralReleases(
  numerator: ScientificRelease, denominator: ScientificRelease, evidenceIds: string[],
  modelPrior?: ModelPrior,
) {
  if (numerator.id === denominator.id) throw new KnowledgeWriteError(400, "Specify two distinct release IDs.");
  const left = conditionStructuralRelease(numerator, evidenceIds);
  const right = conditionStructuralRelease(denominator, evidenceIds);
  if (left.measurements.some((measurement, i) =>
    measurementSignature(measurement) !== measurementSignature(right.measurements[i]))) {
    throw new KnowledgeWriteError(422, "Compare structural models using the same measurement calibrations.");
  }
  const logBayesFactor = left.evidenceScore.value - right.evidenceScore.value;
  const bayesFactor = Math.exp(logBayesFactor);
  return {
    inputs: recordComparisonInputs(comparisonScoring.gaussian, left.release, right.release, left.evidence, modelPrior),
    ...modelSupportUncertainty("gaussian", { numerator: true, denominator: true }),
    ...(evidenceIds.length === 1 && { evidenceId: evidenceIds[0] }),
    evidenceIds,
    numerator: left,
    denominator: right,
    comparison: {
      logBayesFactor,
      bayesFactor: Number.isFinite(bayesFactor) ? bayesFactor : null,
      ...modelSupportFromLogBayesFactor(logBayesFactor, modelPrior),
    },
  };
}
