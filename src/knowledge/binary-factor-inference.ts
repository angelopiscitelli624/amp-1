import type { CompiledExecutableBinaryGraph } from "./binary-factor-types";
import type { ArtifactLocation } from "./compiler-types";
import { ExecutionError } from "./execution-diagnostics";
import type { BinaryMeasurementObservation } from "./measurement-types";

type BinaryEvidencePin = Pick<BinaryMeasurementObservation, "id" | "operationalizationId" | "observedValue"> & {
  kind: "binary-measurement";
};

export function binaryEvidencePin({ id, operationalizationId, observedValue }: BinaryMeasurementObservation): BinaryEvidencePin {
  return { kind: "binary-measurement", id, operationalizationId, observedValue };
}

type BinaryBinding = {
  pin: BinaryEvidencePin;
  factorIndex: number;
  measurement: ArtifactLocation;
  variableIds: readonly string[];
};

export function bindBinaryEvidence(graph: CompiledExecutableBinaryGraph, evidence: BinaryMeasurementObservation[]): BinaryBinding[] {
  return evidence.map((record) => {
    const pin = binaryEvidencePin(record);
    const { id, operationalizationId } = pin;
    const factorIndex = graph.factors.findIndex((factor) =>
      factor.kind === "observation" && factor.operationalizationId === operationalizationId);
    if (factorIndex < 0) {
      throw new ExecutionError({
        stage: "evidence", code: "unmatched-operationalization", evidenceId: id,
        message: "Every observation must use an operationalization frozen in this release.",
      });
    }
    const { source, variableIds } = graph.factors[factorIndex];
    return { pin, factorIndex, measurement: source, variableIds };
  });
}

function tableIndex(assignment: number, shifts: number[]) {
  let index = 0;
  for (const shift of shifts) {
    index = (index << 1) | ((assignment >> shift) & 1);
  }
  return index;
}

export function evaluateBinaryFactorGraph(
  graph: CompiledExecutableBinaryGraph, evidence: BinaryMeasurementObservation[], scopes: string[][] = [],
) {
  return evaluateBoundBinaryFactorGraph(graph, bindBinaryEvidence(graph, evidence), scopes);
}

export function evaluateBoundBinaryFactorGraph(
  graph: CompiledExecutableBinaryGraph, bindings: BinaryBinding[], scopes: string[][] = [],
) {
  const shifts = new Map(graph.variableIds.map((id, index) => [id, graph.variableIds.length - index - 1]));
  const observationOutcomes = new Map<number, BinaryMeasurementObservation["observedValue"][]>();
  for (const { factorIndex, pin } of bindings) {
    const outcomes = observationOutcomes.get(factorIndex) ?? [];
    outcomes.push(pin.observedValue);
    observationOutcomes.set(factorIndex, outcomes);
  }

  const factors = graph.factors.flatMap((factor, index) => {
    const scopeShifts = factor.variableIds.map((id) => shifts.get(id)!);
    if (factor.kind === "potential") return [{ scopeShifts, logWeights: factor.weights.map(Math.log) }];
    const outcomes = observationOutcomes.get(index) ?? [];
    return outcomes.map((outcome) => ({ scopeShifts, logWeights: factor.weightsByOutcome[outcome].map(Math.log) }));
  });

  const logWeights = new Float64Array(2 ** graph.variableIds.length);
  let maxLogWeight = -Infinity;
  for (let assignment = logWeights.length - 1; assignment >= 0; assignment--) {
    let logWeight = 0;
    for (const factor of factors) {
      logWeight += factor.logWeights[tableIndex(assignment, factor.scopeShifts)];
    }
    logWeights[assignment] = logWeight;
    maxLogWeight = Math.max(maxLogWeight, logWeight);
  }
  if (maxLogWeight === -Infinity) {
    return { logPartition: -Infinity, posteriors: null, scopeProbabilities: [] };
  }

  const weights = logWeights.map((weight) => Math.exp(weight - maxLogWeight));
  let total = 0;
  const marginals = graph.variableIds.map(() => ({ active: 0, inactive: 0 }));
  const projections = scopes.map((scope) => ({
    shifts: scope.map((id) => shifts.get(id)!), weights: new Float64Array(2 ** scope.length),
  }));
  for (let assignment = weights.length - 1; assignment >= 0; assignment--) {
    const weight = weights[assignment];
    total += weight;
    marginals.forEach((marginal, index) => {
      const state = (assignment >> (marginals.length - index - 1)) & 1 ? "active" : "inactive";
      marginal[state] += weight;
    });
    for (const projection of projections) {
      projection.weights[tableIndex(assignment, projection.shifts)] += weight;
    }
  }
  return {
    logPartition: maxLogWeight + Math.log(total),
    posteriors: Object.fromEntries(graph.variableIds.map((id, index) => [id, {
      active: marginals[index].active / total, inactive: marginals[index].inactive / total,
    }])),
    scopeProbabilities: projections.map(({ weights }) => Array.from(weights, (weight) => weight / total)),
  };
}
