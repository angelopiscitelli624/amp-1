import type { ReleasedBinaryFactor } from "./binary-factor-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { Graph, Provenance } from "./graph-types";
import type { HoldoutRegistration } from "./holdout-registration";
import type { PinnedGaussianMeasurement, PinnedOrdinalMeasurement } from "./measurement-model-types";
import type { ReleasedBinaryMeasurement, ReleasedBinaryStructure } from "./measurement-types";
import type { PublishedComposition } from "./model-composition-types";
import type { PoissonRelease } from "./poisson-types";
import type { GaussianMeasurement, StructuralModelRevision } from "./structural-model-types";

export type ReleaseValidation = {
  rulesVersion: number;
  valid: boolean;
  issues: string[];
  counts: { entities: number; claims: number; relationships: number };
};

export type ReleasePin = { id: string; snapshotSha256: string };

export function releasePin({ id, snapshotSha256 }: ReleasePin): ReleasePin {
  return { id, snapshotSha256 };
}

export type ReleaseSummary = ReleasePin & {
  domainId: string;
  frameworkId: string;
  frameworkRevision: number;
  version: number;
  previousReleaseId: string | null;
  title: string;
  publishedAt: string;
  provenance: Omit<Provenance, "createdAt">;
  snapshotFormat: number;
};

export type ScientificRelease = ReleaseSummary & {
  snapshot: Graph & {
    measurement?: ReleasedBinaryMeasurement;
    structure?: ReleasedBinaryStructure;
    binaryFactorGraph?: { factors: ReleasedBinaryFactor[] };
    structuralModel?: StructuralModelRevision;
    poissonModel?: PoissonRelease;
    composition?: PublishedComposition;
    structuralEvidence?: DatasetEvidence[];
    trainingEvidence?: DatasetEvidence[];
    gaussianMeasurement?: GaussianMeasurement;
    gaussianMeasurements?: (GaussianMeasurement | PinnedGaussianMeasurement)[];
    ordinalMeasurement?: PinnedOrdinalMeasurement;
    ordinalMeasurements?: PinnedOrdinalMeasurement[];
    holdoutRegistration?: HoldoutRegistration;
  };
  validation: ReleaseValidation;
};
