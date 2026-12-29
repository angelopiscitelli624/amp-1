import type { CompiledExecutableBinaryGraph } from "./binary-factor-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { DirectCountMeasurement } from "./direct-count";
import type { EntityKind } from "./graph-types";
import type { OrdinalCategory, OrdinalMeasurement, ReleasedMeasurementModelPin } from "./measurement-model-types";
import type { BinaryProbabilities } from "./measurement-types";
import type { PublishedComposition } from "./model-composition-types";
import type { ReleasePin, ReleaseSummary } from "./release-types";
import type { GaussianMeasurement, MeasurementChannel, StructuralModelRevision, SubgroupAggregation } from "./structural-model-types";
import type { ReferencePeriod } from "./variable-contract";

export type ArtifactLocation = {
  releaseId: string;
  snapshotPointer: string;
  measurementModel?: ReleasedMeasurementModelPin;
};

export type FactorVariable = {
  id: string;
  label: string;
  entityKind: EntityKind;
  states: ["inactive", "active"];
  source: ArtifactLocation & {
    artifact: "definition";
    entityId: string;
    definitionId: string;
    revision: number;
  };
};

export type ClaimFactor = {
  id: string;
  label: string;
  scope: string;
  potential: { kind: "constant"; value: 1 };
  source: ArtifactLocation & {
    artifact: "claim";
    claimId: string;
    revision: number;
  };
  participants: {
    variableId: string;
    role: EntityKind;
    source: ArtifactLocation & {
      artifact: "claim-participation";
      claimId: string;
      claimRevision: number;
      entityId: string;
    };
  }[];
};

export type CompiledBinaryMeasurement = {
  variableId: string;
  operationalizationId: string;
  prior: BinaryProbabilities;
  likelihood: Record<"positive" | "negative", BinaryProbabilities>;
  source: ArtifactLocation;
};

export type CompiledBinaryStructure = {
  parentVariableId: string;
  childVariableId: string;
  parentPrior: BinaryProbabilities;
  childGivenParent: Record<keyof BinaryProbabilities, BinaryProbabilities>;
  source: ArtifactLocation;
};

export type CompiledFactorGraph = {
  compiler: {
    version: 1;
    mode: "structural-only" | "structural-and-measurement" | "directed-binary-and-measurement" | "binary-factor-graph";
  };
  release: ReleasePin & Pick<ReleaseSummary, "title" | "version" | "frameworkId" | "frameworkRevision" | "snapshotFormat">;
  variables: FactorVariable[];
  factors: ClaimFactor[];
  measurement?: CompiledBinaryMeasurement;
  structure?: CompiledBinaryStructure;
  binaryFactorGraph?: CompiledExecutableBinaryGraph;
};

export type CompiledExecution<Kind extends string, Model> = {
  irVersion: 1;
  kind: Kind;
  model: Model;
  composition?: { source: ArtifactLocation; manifest: PublishedComposition };
};

export type CompiledBinaryConditioning = CompiledExecution<"binary-factor-graph",
  CompiledFactorGraph & { binaryFactorGraph: CompiledExecutableBinaryGraph }>;

type StandaloneMeasurement = {
  source: { measurementModel: ReleasedMeasurementModelPin; specificationPointer: "/specification/channel" };
  domainId: string;
  channel: MeasurementChannel & Required<Pick<MeasurementChannel, "observationTarget">> & { intercept: number; loading: number };
  error: { kind: "normal"; variance: number };
};

export type CompiledStandaloneMeasurement = CompiledExecution<"direct-count", Pick<StandaloneMeasurement, "source" | "domainId"> & {
  channel: DirectCountMeasurement;
  error: { kind: "identity"; variance: 0 };
}> | CompiledExecution<"linear-gaussian", StandaloneMeasurement> |
  CompiledExecution<"ordinal-probit", StandaloneMeasurement & {
    categories: (OrdinalCategory & { lower: number | null; upper: number | null })[];
  }>;

export type CompiledOrdinalMeasurement = OrdinalMeasurement & { source: ArtifactLocation };

export type CompiledLinearGaussian = {
  compiler: { version: 1; mode: "linear-gaussian" };
  release: CompiledFactorGraph["release"];
  structuralModel: StructuralModelRevision;
  structuralEvidence?: DatasetEvidence[];
  gaussianMeasurement?: GaussianMeasurement & { source: ArtifactLocation };
  gaussianMeasurements?: (GaussianMeasurement & { source: ArtifactLocation })[];
  ordinalMeasurement?: CompiledOrdinalMeasurement;
  ordinalMeasurements?: CompiledOrdinalMeasurement[];
  source: ArtifactLocation;
  population?: { label: string; source: FactorVariable["source"] };
  aggregations?: GaussianAggregation[];
  variables: {
    label: string;
    source: FactorVariable["source"];
    variableId?: string;
    referencePeriod?: ReferencePeriod;
    population?: CompiledLinearGaussian["population"];
  }[];
  joint: GaussianJoint;
};

export type CompiledGaussianExecution = CompiledExecution<"linear-gaussian", CompiledLinearGaussian>;
export type CompiledOrdinalExecution = CompiledExecution<"ordinal-probit",
  CompiledLinearGaussian & { ordinalMeasurements: CompiledOrdinalMeasurement[] }>;
export type CompiledMixedExecution = CompiledExecution<"mixed-gaussian-ordinal", CompiledOrdinalExecution["model"] & {
  gaussianMeasurements: NonNullable<CompiledLinearGaussian["gaussianMeasurements"]>;
}>;

export type GaussianJoint = { entityIds: string[]; mean: number[]; covariance: number[][] };

export type GaussianAggregation = {
  variableId: string;
  definition: SubgroupAggregation;
  source: ArtifactLocation;
  mean: number;
  contributions: { variableId: string; weight: number; subgroupMean: number; weightedMean: number }[];
};
