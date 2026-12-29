import type { Provenance } from "./graph-types";
import type { EntityDefinitionReference } from "./ontology-types";
import type { MeasurementCoverage, ReferencePeriod, VariableContract } from "./variable-contract";

export type StructuralVariableIndex = {
  entityId: string;
  referencePeriod?: ReferencePeriod;
  population?: EntityDefinitionReference;
};

export type SubgroupAggregation = {
  kind: "weighted-mean";
  weightBasis: string;
  source: string;
  rationale: string;
};

export type LinearGaussianEquation = {
  variable: EntityDefinitionReference;
  intercept: number;
  noiseVariance: number;
  parents: (StructuralVariableIndex & { coefficient: number })[];
  contract?: VariableContract;
  referencePeriod?: ReferencePeriod;
  aggregation?: SubgroupAggregation;
};

export type LinearGaussianCausalAssumptions = {
  causalDirection: string;
  disturbanceIndependence: string;
  nonTargetInvariance: string;
  interventionTargets: (StructuralVariableIndex & { rationale: string })[];
};

export type FixedInterventionAssignment = StructuralVariableIndex & { value: number };

export type MeasurementChannel = {
  target: EntityDefinitionReference;
  targetReferencePeriod?: ReferencePeriod;
  targetPopulation?: EntityDefinitionReference;
  observationTarget?: EntityDefinitionReference;
  contextRowKey?: string;
  coverage?: MeasurementCoverage;
  unit: string;
  assumptions: string;
};

export type GaussianMeasurement = MeasurementChannel & {
  intercept?: number;
  loading?: number;
  variance: number;
};

export type LinearGaussianSpecification = {
  kind: "linear-gaussian";
  timeIndexed?: true;
  populationIndexed?: true;
  dynamics?: "lagged";
  equations: LinearGaussianEquation[];
  assumptions: string;
  causalAssumptions?: LinearGaussianCausalAssumptions;
  population?: EntityDefinitionReference;
  context?: EntityDefinitionReference;
};

export type StructuralModelRevision = {
  id: string;
  domainId: string;
  revision: number;
  frameworkId: string;
  frameworkRevision: number;
  label: string;
  specification: LinearGaussianSpecification;
  provenance: Provenance;
};
