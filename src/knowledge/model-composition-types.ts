import type { MappingCalibrationPin } from "./mapping-calibration-store";
import type { ReleasePin } from "./release-types";
import type { MappingContract, ReferencePeriod, ScopedMappingContract } from "./variable-contract";

export type CompositionComponent = {
  release: ReleasePin;
  variableIds: string[];
};

type PeriodVariable = { entityId: string; referencePeriod: ReferencePeriod };
type MappingEndpoint = { releaseId: string; entityId: string; referencePeriod?: ReferencePeriod };

type Mapping = {
  source: MappingEndpoint;
  target: MappingEndpoint;
  transformation: { scale: number; offset: number; noiseVariance: number };
  calibration?: MappingCalibrationPin;
  coefficientUncertainty?: "gaussian-quadrature-v1";
};

type MappingRationale = { semanticCorrespondence: string; interpretation: string };
export type CompositionMapping = Mapping & { compatibility: MappingRationale & MappingContract };
type ScopedMapping = Mapping & { compatibility: MappingRationale & ScopedMappingContract };
type LegacyMapping = Mapping & { compatibility: MappingRationale & {
  sourceUnit: string; targetUnit: string; population: string; geography: string; temporalResolution: string;
} };

type ManifestInputs = { components: CompositionComponent[]; assumptions: string };
type LegacyManifest = ManifestInputs & {
  version: 1;
  mappings: LegacyMapping[];
};
type IndexedManifest = {
  version: 4;
  assumptions: string;
  components: { release: ReleasePin; variables: PeriodVariable[] }[];
  mappings: (CompositionMapping & { source: MappingEndpoint & PeriodVariable; target: MappingEndpoint & PeriodVariable })[];
};
export type CheckedCompositionManifest =
  | (ManifestInputs & { version: 2; mappings: CompositionMapping[] })
  | (ManifestInputs & { version: 3; mappings: ScopedMapping[] })
  | IndexedManifest;
export type CompositionManifest = LegacyManifest | CheckedCompositionManifest;

export const compositionEvidenceCoverageVersion = 2;
export type CompositionEvidenceCoverageVersion = 1 | typeof compositionEvidenceCoverageVersion;

export type GaussianPoissonManifest = {
  version: 5;
  prediction: "full-gaussian-extrapolation-v1";
  dependence: "conditionally-independent";
  source: PeriodVariable & { release: ReleasePin };
  target: { release: ReleasePin; role: "covariate"; entityId: string; countEvidenceId: string };
  mapping: { kind: "identity"; unit: string; semanticCorrespondence: string };
  assumptions: string;
};

export type PublishedGaussianPoisson = GaussianPoissonManifest & {
  validation: { version: 5; sourceEquation: string; targetRow: string; exposureEvidenceId: string;
    covariateEvidenceId: string; trainingEvidenceIds: string[] };
};
export type PublishedGaussianComposition = CompositionManifest & {
  evidenceCoverageVersion?: CompositionEvidenceCoverageVersion;
  validation: { version: CompositionManifest["version"]; domainCount: number; variableCount: number; mappingCount: number; evidenceCount: number };
};
export type PublishedComposition = PublishedGaussianComposition | PublishedGaussianPoisson;
