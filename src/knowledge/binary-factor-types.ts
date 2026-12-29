import type { BinaryMeasurementObservation, BinaryOperationalization } from "./measurement-types";
import type { EntityDefinitionReference } from "./ontology-types";

export const binaryGraphLimits = { variables: 12, factors: 64, observations: 16 } as const;

export function binaryAssignmentState(assignment: number, index: number, scopeSize: number) {
  return assignment & (1 << (scopeSize - 1 - index)) ? "Active" : "Inactive";
}

export type ReleasedBinaryFactor = { scope: EntityDefinitionReference[] } & (
  | { kind: "potential"; weights: number[] }
  | { kind: "observation"; operationalization: BinaryOperationalization; positiveLikelihood: number[] }
);

export type CompiledBinaryFactor = {
  variableIds: string[];
  source: { releaseId: string; snapshotPointer: string };
} & (
  | { kind: "potential"; weights: number[] }
  | { kind: "observation"; operationalizationId: string; label: string;
      weightsByOutcome: Record<BinaryMeasurementObservation["observedValue"], number[]> }
);

export type CompiledExecutableBinaryGraph = { variableIds: string[]; factors: CompiledBinaryFactor[] };
