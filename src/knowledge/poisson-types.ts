import type { ArtifactLocation, CompiledExecution, CompiledFactorGraph, FactorVariable } from "./compiler-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { PinnedDirectCountMeasurement } from "./measurement-model-types";
import type { EntityDefinitionReference } from "./ontology-types";

export type UniformCoefficientPrior = { lower: number; upper: number; rationale: string };
export type PoissonPriorAlternative = { coefficient: "intercept" | "slope"; prior: UniformCoefficientPrior };
type Predictor = { target: EntityDefinitionReference; unit: string };

export type PoissonRelease = {
  kind: "poisson-log-linear";
  version: 1;
  assumptions: string;
  measurement: PinnedDirectCountMeasurement;
  exposure: Predictor;
  interceptPrior: UniformCoefficientPrior;
  covariate?: Predictor & { center: number; scale: number; prior: UniformCoefficientPrior };
  rows: {
    role: "training" | "holdout";
    count: DatasetEvidence;
    exposure: DatasetEvidence;
    covariate?: DatasetEvidence;
  }[];
};

export type CompiledPoisson = CompiledExecution<"poisson-log-linear", {
  release: CompiledFactorGraph["release"];
  compiler: { version: 1; mode: "poisson-log-linear" };
  specification: PoissonRelease;
  variables: { role: "count" | "exposure" | "covariate"; label: string; unit: string; source: FactorVariable["source"] }[];
  design: { role: "training" | "holdout"; count: number; offset: number; x: number }[];
  source: ArtifactLocation;
  measurementSource: ArtifactLocation;
}>;
