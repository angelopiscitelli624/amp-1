import { compileOrdinalExecution } from "./compiler";
import type { CompiledOrdinalExecution, CompiledOrdinalMeasurement } from "./compiler-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError, type ExecutionDiagnostic } from "./execution-diagnostics";
import { datasetEvidencePin, inferenceResult, runConditioning, type RecordedExecution } from "./inference-engine";
import { equationVariableKey, structuralVariableKey } from "./linear-gaussian";
import { jointOrdinalMoments, ordinalChannelMoments } from "./ordinal-joint-quadrature";
import { ordinalObservationIssue, ordinalResponseInterval, resolveOrdinalMeasurement } from "./ordinal-measurement";
import { integrateOrdinalResponses } from "./ordinal-response-integration";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

// Integrate the standard normal density and its first two centered moments on the selected interval.
function normalIntervalMoments(lower: number, upper: number) {
  const start = Math.max(-12, lower);
  const end = Math.min(12, upper);
  if (!(start < end)) return;
  const midpoint = (start + end) / 2;
  const panels = 4096;
  const step = (end - start) / panels;
  let weight = 0;
  let first = 0;
  let second = 0;
  for (let index = 0; index <= panels; index++) {
    const point = start + index * step;
    const coefficient = index === 0 || index === panels ? 1 : index % 2 === 0 ? 2 : 4;
    const weightedDensity = coefficient * Math.exp(-point * point / 2);
    const centered = point - midpoint;
    weight += weightedDensity;
    first += centered * weightedDensity;
    second += centered * centered * weightedDensity;
  }
  const mass = weight * step / (3 * Math.sqrt(2 * Math.PI));
  if (mass < 1e-12) return;
  const centeredMean = first / weight;
  return { mass: Math.min(mass, 1), mean: centeredMean + midpoint, variance: second / weight - centeredMean ** 2 };
}

type OrdinalModel = CompiledOrdinalExecution["model"];
type OrdinalJoint = Pick<OrdinalModel, "ordinalMeasurements" | "joint">;

function bindOrdinalResponse(model: OrdinalJoint, measurement: CompiledOrdinalMeasurement, record: DatasetEvidence) {
  const { target, targetReferencePeriod, targetPopulation, source } = measurement;
  const variableId = structuralVariableKey({
    entityId: target.entityId, referencePeriod: targetReferencePeriod, population: targetPopulation,
  });
  const issue = ordinalObservationIssue(measurement, record);
  if (issue) {
    throw new ExecutionError({ stage: "evidence", code: "incompatible-ordinal-observation", source,
      evidenceId: record.id, message: `The observation ${issue}` });
  }
  const diagnostics: ExecutionDiagnostic[] = [];
  if (!record.observation.coverage && measurement.coverage?.unverified?.evidenceIds.includes(record.id)) {
    diagnostics.push({ stage: "evidence", code: "unverified-ordinal-coverage", severity: "warning", source,
      evidenceId: record.id, message: "The release explicitly permits this observation with unverified coverage." });
  }
  const response = ordinalResponseInterval(measurement, record.observation.value);
  const index = model.joint.entityIds.indexOf(variableId);
  if (index < 0) {
    throw new ExecutionError({ stage: "compile", code: "missing-ordinal-measurement-target", source,
      message: "The ordinal measurement target must be used by the structural model." });
  }
  const binding = { pin: datasetEvidencePin(record), measurement: source, variableIds: [variableId] };
  return { binding, diagnostics, response, index, measurement };
}

function bindOrdinalResponses(model: OrdinalModel, records: DatasetEvidence[]) {
  const matched = records.map((record) => bindOrdinalResponse(model, model.ordinalMeasurements[0], record));
  return {
    bindings: matched.map(({ binding }) => binding),
    diagnostics: matched.flatMap(({ diagnostics }) => diagnostics),
    responses: matched.map(({ response }) => response),
    index: matched[0].index,
  };
}

function ordinalPosterior(
  model: OrdinalModel, index: number, standardization: number,
  interval: { mean: number; variance: number }, evidenceId?: string,
) {
  const { entityIds, mean, covariance } = model.joint;
  // Regress the structural variables on the standardized quantity being conditioned.
  const update = covariance.map((row) => row[index] * standardization);
  const posteriorMean = mean.map((value, row) => value + update[row] * interval.mean);
  const posteriorCovariance = covariance.map((values, row) => values.map((value, column) =>
    value + update[row] * update[column] * (interval.variance - 1)));
  if (interval.variance < 0 || !posteriorMean.every(Number.isFinite) ||
      posteriorCovariance.some((row, i) => row[i] < 0 || !row.every(Number.isFinite))) {
    throw new ExecutionError({ stage: "numerical", code: "non-finite-ordinal-moments", source: model.ordinalMeasurements[0].source,
      evidenceId, message: "The ordinal measurement must yield finite conditional moments." });
  }
  return { kind: "ordinal-conditioned-moments" as const, entityIds, mean: posteriorMean, covariance: posteriorCovariance };
}

const ordinalProbitBackend = {
  method: { kind: "ordinal-probit-interval", version: 1 },
  accuracy: "approximate" as const,
  evidencePin: datasetEvidencePin,
  condition(model: OrdinalModel, records: DatasetEvidence[]) {
    const { bindings, diagnostics, responses: [response], index } = bindOrdinalResponses(model, records);
    const { lower, upper } = response;
    const [record] = records;
    const measurement = model.ordinalMeasurements[0];
    const { intercept, loading, source } = measurement;
    const { mean, covariance } = model.joint;
    const predictorMean = intercept + loading * mean[index];
    const predictorSd = Math.hypot(1, loading * Math.sqrt(covariance[index][index]));
    if (!Number.isFinite(predictorMean) || !Number.isFinite(predictorSd)) {
      throw new ExecutionError({ stage: "numerical", code: "non-finite-ordinal-predictor", source,
        evidenceId: record.id, message: "The ordinal measurement requires finite latent response moments." });
    }
    const interval = normalIntervalMoments(
      lower === null ? -Infinity : (lower - predictorMean) / predictorSd,
      upper === null ? Infinity : (upper - predictorMean) / predictorSd,
    );
    if (!interval) {
      throw new ExecutionError({ stage: "numerical", code: "ordinal-interval-out-of-range", source,
        evidenceId: record.id, message: "Ordinal conditioning v1 requires a category probability of at least 1e-12." });
    }
    return {
      bindings,
      diagnostics,
      output: {
        posterior: ordinalPosterior(model, index, loading / predictorSd, interval, record.id),
        evidenceScore: { kind: "log-probability" as const, value: Math.log(interval.mass) },
        response,
        measurement,
      },
    };
  },
};

const jointOrdinalProbitBackend = {
  method: { kind: "ordinal-probit-joint", version: 1 },
  accuracy: "approximate" as const,
  evidencePin: datasetEvidencePin,
  condition(model: OrdinalModel, records: DatasetEvidence[]) {
    const { bindings, diagnostics, responses, index } = bindOrdinalResponses(model, records);
    const measurement = model.ordinalMeasurements[0];
    const { intercept, loading, source } = measurement;
    const deviation = Math.sqrt(model.joint.covariance[index][index]);
    const mean = intercept + loading * model.joint.mean[index];
    const scale = loading * deviation;
    const interval = Number.isFinite(mean) && Number.isFinite(scale) ? jointOrdinalMoments(mean, scale, responses) : undefined;
    if (!interval) {
      throw new ExecutionError({ stage: "numerical", code: "ordinal-joint-out-of-range", source,
        message: "Joint ordinal conditioning did not converge within its supported integration range." });
    }
    return {
      bindings,
      diagnostics,
      output: {
        posterior: ordinalPosterior(model, index, deviation === 0 ? 0 : 1 / deviation, interval),
        evidenceScore: { kind: "log-probability" as const, value: interval.logMass },
        responses,
        measurement,
      },
    };
  },
};

// Factor only the measured part of the prior, retaining its covariance with every structural variable.
function ordinalPriorProjection(covariance: number[][], indices: number[]) {
  const projections: number[][] = covariance.map(() => []);
  for (const index of indices) {
    const prior = covariance[index][index];
    const direction = projections[index];
    const residual = prior - direction.reduce((sum, value) => sum + value * value, 0);
    const tolerance = 32 * Number.EPSILON * Math.abs(prior);
    if (residual < -tolerance || !Number.isFinite(residual)) {
      throw new ExecutionError({ stage: "numerical", code: "invalid-ordinal-prior", message: "Ordinal targets require a valid Gaussian prior covariance." });
    }
    if (residual <= tolerance) continue;
    const deviation = Math.sqrt(residual);
    const column = projections.map((row, position) => position === index ? deviation :
      (covariance[position][index] - row.reduce((sum, value, axis) => sum + value * direction[axis], 0)) / deviation);
    projections.forEach((row, position) => row.push(column[position]));
  }
  return projections;
}

function prepareOrdinalChannels(model: OrdinalJoint, records: DatasetEvidence[]) {
  const seenRows = new Set<string>();
  const seenCells = new Set<string>();
  const matched = records.map((record) => {
    const { channel, issue } = resolveOrdinalMeasurement(model.ordinalMeasurements, record);
    if (!channel) {
      throw new ExecutionError({ stage: "evidence", code: "incompatible-ordinal-observation",
        evidenceId: record.id, message: `The observation ${issue}` });
    }
    const row = JSON.stringify([channel.source.snapshotPointer, record.dataset.id, record.observation.rowKey]);
    const cell = JSON.stringify([record.dataset.id, record.observation.rowKey, record.transformation.kind === "identity" && record.transformation.column]);
    if (seenRows.has(row) || seenCells.has(cell)) {
      throw new KnowledgeWriteError(400, "Select each survey item response once per execution.");
    }
    seenRows.add(row);
    seenCells.add(cell);
    return bindOrdinalResponse(model, channel, record);
  });
  const { mean, covariance } = model.joint;
  const indices = [...new Set(matched.map(({ index }) => index))].sort((a, b) => a - b);
  const projection = ordinalPriorProjection(covariance, indices);
  const rank = projection[0].length;
  const predictors = model.ordinalMeasurements.flatMap((channel) => {
    const entries = matched.filter(({ measurement }) => measurement === channel);
    if (!entries.length) return [];
    const { index } = entries[0];
    return [{ mean: channel.intercept + channel.loading * mean[index],
      coefficients: projection[index].map((value) => channel.loading * value), intervals: entries.map(({ response }) => response) }];
  });
  return { matched, projection, rank, predictors };
}

function conditionOrdinalChannels(model: OrdinalJoint, prepared: ReturnType<typeof prepareOrdinalChannels>) {
  const { matched, projection, rank, predictors } = prepared;
  const { entityIds, mean, covariance } = model.joint;
  const valid = predictors.every(({ mean, coefficients }) => Number.isFinite(mean) && coefficients.every(Number.isFinite));
  const useResponseIntegration = rank > 2;
  const orderedResponses = useResponseIntegration ? predictors.flatMap(({ mean, coefficients, intervals }) =>
    [...intervals].sort((left, right) => (left.lower ?? -Infinity) - (right.lower ?? -Infinity) ||
      (left.upper ?? Infinity) - (right.upper ?? Infinity))
      .map(({ lower, upper }) => ({ mean, coefficients, lower, upper }))) : [];
  const responses = valid && useResponseIntegration ? integrateOrdinalResponses(orderedResponses) : undefined;
  const integrated = useResponseIntegration ? responses : valid ? ordinalChannelMoments(rank, predictors) : undefined;
  if (!integrated) {
    throw new ExecutionError({ stage: "numerical",
      code: useResponseIntegration ? "ordinal-response-integration-uncertain" : "ordinal-channels-out-of-range",
      message: useResponseIntegration ? "Ordinal response integration did not converge within its sampling budget." :
        "Ordinal channel conditioning did not converge within its supported integration range." });
  }
  const regression = responses ? projection.map((row) => {
    // Solve for the covariance of the structural variable with each independent response direction.
    const coefficients: number[] = [];
    for (const [index, response] of orderedResponses.entries()) {
      const factor = responses.factor[index];
      const cross = row.reduce((sum, value, axis) => sum + value * response.coefficients[axis], 0);
      coefficients.push((cross - coefficients.reduce((sum, value, axis) => sum + value * factor[axis], 0)) / factor[index]);
    }
    return coefficients;
  }) : projection;
  const posteriorMean = mean.map((value, i) =>
    regression[i].reduce((result, coefficient, axis) => result + coefficient * integrated.mean[axis], value));
  const posteriorCovariance = covariance.map((row, i) => row.map((value, j) =>
    regression[i].reduce((result, coefficient, axis) => result + coefficient * regression[j].reduce(
      (change, other, column) => change + other * (integrated.covariance[axis][column] - Number(axis === column)), 0), value)));
  if (!posteriorMean.every(Number.isFinite) || posteriorCovariance.some((row, i) => row[i] < 0 || !row.every(Number.isFinite))) {
    throw new ExecutionError({ stage: "numerical", code: "non-finite-ordinal-moments",
      message: "The ordinal measurements must yield finite conditional moments." });
  }
  return {
    bindings: matched.map(({ binding }) => binding),
    diagnostics: matched.flatMap(({ diagnostics }) => diagnostics),
    output: {
      posterior: { kind: "ordinal-conditioned-moments" as const, entityIds, mean: posteriorMean, covariance: posteriorCovariance },
      evidenceScore: { kind: "log-probability" as const, value: integrated.logMass },
      responses: matched.map(({ response, measurement }) => ({ ...response, measurement: measurement.source })),
      measurements: model.ordinalMeasurements,
    },
  };
}

export function conditionOrdinalChannelEvidence(model: OrdinalJoint, records: DatasetEvidence[]) {
  return conditionOrdinalChannels(model, prepareOrdinalChannels(model, records));
}

function executeOrdinalConditioning(
  release: ScientificRelease, evidenceIds: string[], replay?: RecordedExecution,
) {
  if (!evidenceIds.length) throw new KnowledgeWriteError(400, "Select at least one pinned ordinal response.");
  const ir = compileOrdinalExecution(release);
  const pinned = new Map(ir.model.structuralEvidence?.map((record) => [record.id, record]));
  const records = evidenceIds.map((id) => {
    const record = pinned.get(id);
    if (!record) {
      throw new ExecutionError({ stage: "evidence", code: "unpinned-ordinal-evidence", evidenceId: id,
        message: "The ordinal response must be pinned in the release." });
    }
    return record;
  });
  if (release.snapshot.ordinalMeasurements) {
    const prepared = prepareOrdinalChannels(ir.model, records);
    const method = { kind: prepared.rank > 2 ? "ordinal-probit-response-integration" : "ordinal-probit-channels", version: 1 };
    const execution = runConditioning({
      method,
      accuracy: "approximate",
      evidencePin: datasetEvidencePin,
      condition: (model: OrdinalModel) => conditionOrdinalChannels(model, prepared),
    }, ir, records, replay);
    return { ir, records, execution, method };
  }
  if (new Set(records.map(({ dataset, observation }) => JSON.stringify([dataset.id, observation.rowKey]))).size !== records.length) {
    throw new KnowledgeWriteError(400, "Select each survey source row once per execution.");
  }
  if (records.length === 1) {
    const execution = runConditioning(ordinalProbitBackend, ir, records, replay);
    return { ir, records, execution, method: ordinalProbitBackend.method };
  }
  const execution = runConditioning(jointOrdinalProbitBackend, ir, records, replay);
  return { ir, records, execution, method: jointOrdinalProbitBackend.method };
}

export function conditionOrdinalRelease(
  release: ScientificRelease, evidenceIds: string[], recordExecution: boolean, replay?: RecordedExecution,
) {
  const { ir, records, execution, method } = executeOrdinalConditioning(release, evidenceIds, replay);
  return recordExecution ? execution : inferenceResult(method, ir.model, records, execution.output);
}

export function replayOrdinalResponseTrace(release: ScientificRelease, evidenceIds: string[], replay: RecordedExecution, variableId: string) {
  const { ir: { model }, records, execution } = executeOrdinalConditioning(release, evidenceIds, replay);
  const { output } = execution;
  const index = model.joint.entityIds.indexOf(variableId);
  if (index < 0) throw new KnowledgeWriteError(422, "Select an outcome from the ordinal execution.");
  const { specification } = model.structuralModel;
  const equationIndex = specification.equations.findIndex((equation) => equationVariableKey(equation, specification) === variableId);
  const moments = ({ mean, covariance }: typeof model.joint) => ({ mean: mean[index], variance: covariance[index][index] });
  const responses = "response" in output ? [output.response] : output.responses;
  const measurements = new Map(model.ordinalMeasurements.map((channel) => [channel.source.snapshotPointer, channel]));
  const probability = Math.exp(output.evidenceScore.value);
  return { ...execution, trace: {
    kind: "ordinal-response" as const, version: 1 as const,
    outcome: {
      ...model.variables[index], variableId, unit: specification.equations[equationIndex].contract?.unit ?? null,
      equation: { releaseId: release.id, snapshotPointer: `/structuralModel/specification/equations/${equationIndex}` },
      prior: moments(model.joint), posterior: moments(output.posterior),
    },
    assumptions: specification.assumptions,
    score: { ...output.evidenceScore, probability: probability > 0 ? probability : null },
    responses: execution.bindings.map(({ pin, measurement, variableIds }, row) => {
      const { category, lower, upper } = responses[row];
      const { intercept, loading, assumptions } = measurements.get(measurement.snapshotPointer)!;
      const { transformation, sourceCells } = records[row];
      return { pin, measurement, variableIds, category, lower, upper, transformation, sourceCells,
        channel: { intercept, loading, assumptions, errorVariance: 1 } };
    }),
  } };
}
