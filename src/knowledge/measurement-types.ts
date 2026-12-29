import type { Provenance } from "./graph-types";
import type { ConstructReference, EntityDefinitionReference } from "./ontology-types";

export type BinaryOperationalization = {
  id: string;
  domainId: string;
  label: string;
  procedure: string;
  provenance: Provenance;
};

export type BinaryMeasurementObservation = {
  id: string;
  operationalizationId: string;
  observedValue: "positive" | "negative";
  provenance: Provenance;
};

export type BinaryProbabilities = { active: number; inactive: number };

export type ReleasedBinaryMeasurement = {
  operationalization: BinaryOperationalization;
  model: {
    kind: "binary";
    priorActive?: number;
    positiveLikelihood: BinaryProbabilities;
  };
} & (
  | { constructRef: ConstructReference; construct?: never }
  | { construct: EntityDefinitionReference; constructRef?: never }
);

export type ReleasedBinaryStructure = {
  kind: "directed-binary";
  parent: EntityDefinitionReference;
  child: EntityDefinitionReference;
  parentPriorActive: number;
  childActiveGivenParent: BinaryProbabilities;
};
