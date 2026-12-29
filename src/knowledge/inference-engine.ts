import { isDeepStrictEqual } from "node:util";
import { binaryEvidencePin, bindBinaryEvidence, evaluateBoundBinaryFactorGraph } from "./binary-factor-inference";
import type {
  ArtifactLocation, CompiledBinaryConditioning, CompiledExecution, CompiledFactorGraph, CompiledLinearGaussian, GaussianJoint,
} from "./compiler-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError, type ExecutionDiagnostic } from "./execution-diagnostics";
import { selectGaussianMeasurements } from "./gaussian-observations";
import { structuralVariableKey } from "./linear-gaussian";
import type { BinaryMeasurementObservation } from "./measurement-types";
import type { CompiledPoisson } from "./poisson-types";
import { releasePin } from "./release-types";
import type { FixedInterventionAssignment, GaussianMeasurement } from "./structural-model-types";
import type { ReferencePeriod } from "./variable-contract";
import { KnowledgeWriteError, object } from "./write-input";

export type EvidenceScore =
  | { kind: "log-gaussian-density-poisson-mass"; value: number; gaussianLogDensity: number; poissonLogTrainingMass: number }
  | { kind: "log-probability"; value: number | null }
  | { kind: "log-density"; value: number }
  | { kind: "log-mixed-density"; value: number; gaussianLogDensity: number; ordinalLogProbabilityGivenGaussian: number };

type Model = {
  compiler: CompiledFactorGraph["compiler"] | CompiledLinearGaussian["compiler"] | CompiledPoisson["model"]["compiler"] |
    { version: 1; mode: "composed-linear-gaussian" | "gaussian-poisson-prediction" };
  release: CompiledFactorGraph["release"];
};
type Method = { kind: string; version: number };
type ConditioningResult<Posterior> = { posterior: Posterior; evidenceScore: EvidenceScore };

export type ScientificInferenceResult<Evidence, Posterior> = Model & ConditioningResult<Posterior> & {
  method: Method;
  evidence: Evidence;
};

export type InferenceBackend<Model, Evidence, Result> = {
  method: Method;
  condition(model: Model, evidence: Evidence): Result;
};

type Accuracy = "exact" | "approximate";
type EvidenceBinding = { pin: unknown } & ({ measurement: ArtifactLocation } | { source: ArtifactLocation });
type ExecutionOutput<Binding extends EvidenceBinding, Output> = {
  bindings: Binding[];
  output: Output;
  diagnostics?: ExecutionDiagnostic[];
};
type ConditioningOperation = { operation: "condition" };
export type RecordedExecution = Record<string, unknown>;

function requireRecordedValue(recorded: unknown, selected: unknown, field: string) {
  const wireValue = selected === undefined ? undefined : JSON.parse(JSON.stringify(selected));
  if (!isDeepStrictEqual(recorded, wireValue)) {
    throw new KnowledgeWriteError(422, `The recorded execution ${field} does not match the supported implementation or pinned input.`);
  }
}

function verifyExecutionEvidence(replay: RecordedExecution | undefined, evidence: readonly unknown[]) {
  if (replay) requireRecordedValue(replay.evidence, evidence, "evidence");
}
export type InterventionOperation = {
  operation: "intervene";
  configuration: { assignments: FixedInterventionAssignment[] };
};

export type PredictionOperation = {
  operation: "predict";
  configuration: { measurementSource: ArtifactLocation; anchorEvidenceId: string };
};

type CounterfactualAssumption = { affirmed: true; rationale: string };

export type CounterfactualOperation = {
  operation: "counterfactual";
  configuration: {
    case: { rowKey: string; episode: ReferencePeriod };
    outcomeVariableId: string;
    measurement: ArtifactLocation;
    assignment: { entityId: string; factual: number; alternative: number };
    assumptions: {
      factualAssignment: { source: string; rationale: string };
      nonTargetInvariance: CounterfactualAssumption;
      sharedDisturbances: CounterfactualAssumption;
    };
  };
};

function prepareExecution<Kind extends string, CompiledModel extends Model,
  Operation extends ConditioningOperation | InterventionOperation | PredictionOperation | CounterfactualOperation,
  Implementation extends Method,
  Binding extends EvidenceBinding, Output>(
  backend: {
    method: Implementation;
    accuracy: Accuracy;
    execute(model: CompiledModel, input: NoInfer<Operation>): ExecutionOutput<Binding, Output>;
  },
  compiled: CompiledExecution<Kind, CompiledModel>, input: Operation, replay?: RecordedExecution,
) {
  const { model, irVersion, kind } = compiled;
  const request = {
    requestVersion: 1 as const,
    ...input,
    release: releasePin(model.release),
    snapshotFormat: model.release.snapshotFormat,
    ir: { version: irVersion, kind },
    ...(compiled.composition && { composition: compiled.composition }),
    identity: {
      runtime: { id: "scientific-inference", version: 1 },
      compiler: { id: "scientific-release", ...model.compiler },
      method: { ...backend.method, accuracy: backend.accuracy },
    },
  };
  if (replay) {
    const identity = object(replay.identity);
    for (const field of ["runtime", "compiler", "method"] as const) {
      const selected = request.identity[field];
      if (!isDeepStrictEqual(identity[field], selected)) {
        const implementation = "id" in selected ? selected.id : selected.kind;
        throw new KnowledgeWriteError(422, `The recorded ${field} identity is unavailable. This release selects ${implementation} version ${selected.version}.`);
      }
    }
    for (const field of ["requestVersion", "operation", "release", "snapshotFormat", "ir", "composition"] as const) {
      requireRecordedValue(replay[field], request[field], field);
    }
    requireRecordedValue(replay.configuration, input.operation === "condition" ? undefined : input.configuration, "configuration");
    if (input.operation === "intervene") verifyExecutionEvidence(replay, []);
  }
  return {
    request,
    run() {
      const { bindings, output, diagnostics = [] } = backend.execute(model, input);
      return {
        resultVersion: 1 as const,
        request: { ...request, evidence: bindings.map(({ pin }): Binding["pin"] => pin) },
        bindings, output, diagnostics,
      };
    },
  };
}

export function runExecution<Kind extends string, CompiledModel extends Model,
  Operation extends ConditioningOperation | InterventionOperation | PredictionOperation | CounterfactualOperation, Implementation extends Method,
  Binding extends EvidenceBinding, Output>(
  backend: {
    method: Implementation;
    accuracy: Accuracy;
    execute(model: CompiledModel, input: NoInfer<Operation>): ExecutionOutput<Binding, Output>;
  },
  compiled: CompiledExecution<Kind, CompiledModel>, input: Operation, replay?: RecordedExecution,
) {
  return prepareExecution(backend, compiled, input, replay).run();
}

export function prepareConditioning<Kind extends string, CompiledModel extends Model, Evidence, Binding extends EvidenceBinding,
  Output extends ConditioningResult<unknown>>(
  backend: InferenceBackend<CompiledModel, Evidence[], ExecutionOutput<Binding, Output>> &
    { accuracy: Accuracy; evidencePin(record: Evidence): Binding["pin"] },
  compiled: CompiledExecution<Kind, CompiledModel>, evidence: Evidence[], replay?: RecordedExecution,
) {
  const pins = evidence.map(backend.evidencePin);
  const prepared = prepareExecution({
    method: backend.method, accuracy: backend.accuracy,
    execute: (model) => backend.condition(model, evidence),
  }, compiled, { operation: "condition" }, replay);
  verifyExecutionEvidence(replay, pins);
  return { request: { ...prepared.request, evidence: pins }, run: prepared.run };
}

export function runConditioning<Kind extends string, CompiledModel extends Model, Evidence, Binding extends EvidenceBinding,
  Output extends ConditioningResult<unknown>>(
  backend: InferenceBackend<CompiledModel, Evidence[], ExecutionOutput<Binding, Output>> &
    { accuracy: Accuracy; evidencePin(record: Evidence): Binding["pin"] },
  compiled: CompiledExecution<Kind, CompiledModel>, evidence: Evidence[], replay?: RecordedExecution,
) {
  return prepareConditioning(backend, compiled, evidence, replay).run();
}

export function inferenceResult<Evidence, Result extends ConditioningResult<unknown>>(
  method: Method, model: Model, evidence: Evidence, result: Result,
): ScientificInferenceResult<Evidence, Result["posterior"]> & Result {
  return { method, compiler: model.compiler, release: model.release, evidence, ...result };
}

export function binaryEvidenceScore(
  prior: { logPartition: number }, conditioned: { logPartition: number },
) {
  const logProbability = Math.min(0, conditioned.logPartition - prior.logPartition);
  return { kind: "log-probability" as const, value: Number.isFinite(logProbability) ? logProbability : null };
}

export const exactBinaryBackend = {
  method: { kind: "exact-binary-factor-graph", version: 1 },
  accuracy: "exact" as const,
  evidencePin: binaryEvidencePin,
  condition(model: CompiledBinaryConditioning["model"], evidence: BinaryMeasurementObservation[]) {
    const graph = model.binaryFactorGraph;
    const baseline = evaluateBoundBinaryFactorGraph(graph, []);
    if (!baseline.posteriors) {
      throw new ExecutionError({
        stage: "numerical", code: "zero-prior-support", message: "The factor graph assigns zero prior weight to every state.",
      });
    }
    const bound = bindBinaryEvidence(graph, evidence);
    const conditioned = bound.length ? evaluateBoundBinaryFactorGraph(graph, bound) : baseline;
    if (!conditioned.posteriors) {
      throw new ExecutionError({
        stage: "numerical", code: "zero-conditional-support", message: "The factor graph assigns zero weight to every state for this evidence.",
      });
    }
    return {
      bindings: bound.map(({ pin, measurement, variableIds }) => ({ pin, measurement, variableIds })),
      output: {
        posterior: { kind: "binary-marginals" as const, marginals: conditioned.posteriors },
        evidenceScore: binaryEvidenceScore(baseline, conditioned),
      },
    };
  },
};

export function gaussianMeasurementVariableId({ target, targetReferencePeriod, targetPopulation }: Pick<GaussianMeasurement, "target" | "targetReferencePeriod" | "targetPopulation">) {
  return structuralVariableKey({ entityId: target.entityId, referencePeriod: targetReferencePeriod, population: targetPopulation });
}

type ReleasedGaussianMeasurement = GaussianMeasurement & { source: ArtifactLocation };

export function datasetEvidencePin({ id, kind, target, dataset, observation }: DatasetEvidence) {
  const { rowKey, transformationSlug, transformationVersion, value, unit, coverage } = observation;
  return { kind, id, target, dataset: { id: dataset.id, version: dataset.version, sourceSha256: dataset.sourceSha256 },
    observation: { rowKey, transformationSlug, transformationVersion, value, unit, coverage } };
}

export function recordGaussianBindings(evidence: DatasetEvidence[], measurements: ReleasedGaussianMeasurement[]) {
  const diagnostics: ExecutionDiagnostic[] = [];
  const bindings = measurements.map((measurement, index) => {
    const pin = datasetEvidencePin(evidence[index]);
    if (!pin.observation.coverage && measurement.coverage?.unverified?.evidenceIds.includes(pin.id)) {
      diagnostics.push({
        stage: "evidence", code: "unverified-gaussian-coverage", severity: "warning", evidenceId: pin.id,
        source: measurement.source, message: "The release explicitly permits this observation with unverified coverage.",
      });
    }
    return {
      pin,
      measurement: measurement.source,
      variableIds: [gaussianMeasurementVariableId(measurement)],
    };
  });
  return { bindings, diagnostics };
}

export const linearGaussianBackend = {
  method: { kind: "exact-linear-gaussian", version: 1 },
  accuracy: "exact" as const,
  evidencePin: datasetEvidencePin,
  condition(model: CompiledLinearGaussian, evidence: DatasetEvidence[]) {
    const measurements = selectGaussianMeasurements(model, evidence);
    return { ...recordGaussianBindings(evidence, measurements), output: conditionGaussianJoint(model.joint, evidence, measurements) };
  },
};

export function gaussianLogDensity(standardizedResidual: number, variance: number) {
  return -0.5 * (Math.log(2 * Math.PI) + Math.log(variance) + standardizedResidual ** 2);
}

export function conditionGaussianJoint(
  joint: GaussianJoint, evidence: DatasetEvidence[], measurements: ReleasedGaussianMeasurement[],
) {
  const { entityIds } = joint;
  let { mean, covariance } = joint;
  let logDensity = 0;
  for (const [i, measurement] of measurements.entries()) {
    const { variance, loading = 1, intercept = 0, source } = measurement;
    const index = entityIds.indexOf(gaussianMeasurementVariableId(measurement));
    if (index < 0) {
      throw new ExecutionError({
        stage: "compile", code: "missing-gaussian-measurement-target", source,
        message: "The released measurement target must be used by the structural model.",
      });
    }
    const predictiveVariance = (loading * Math.sqrt(covariance[index][index])) ** 2 + variance;
    const deviation = Math.sqrt(predictiveVariance);
    const standardized = (evidence[i].observation.value - intercept - loading * mean[index]) / deviation;
    const update = covariance.map((row) => row[index] * (loading / deviation));
    mean = mean.map((value, row) => value + update[row] * standardized);
    covariance = covariance.map((values, row) => values.map((value, column) => {
      if (row === index || column === index) return value * (variance / predictiveVariance);
      return value - update[row] * update[column];
    }));
    // Score each observation using the distribution conditioned on the preceding observations.
    logDensity += gaussianLogDensity(standardized, predictiveVariance);
    if (!Number.isFinite(logDensity) || !mean.every(Number.isFinite) ||
        covariance.some((row, j) => row[j] < 0 || !row.every(Number.isFinite))) {
      throw new ExecutionError({
        stage: "numerical", code: "non-finite-gaussian-moments", source, evidenceId: evidence[i].id,
        message: "The measurements and model must yield finite conditional moments.",
      });
    }
  }
  return {
    posterior: { kind: "gaussian-joint" as const, entityIds, mean, covariance },
    evidenceScore: { kind: "log-density" as const, value: logDensity },
    measurements,
  };
}
