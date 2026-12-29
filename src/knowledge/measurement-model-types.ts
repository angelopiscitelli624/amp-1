import type { Provenance } from "./graph-types";
import type { DirectCountMeasurement } from "./direct-count";
import type { GaussianMeasurement, MeasurementChannel } from "./structural-model-types";

export type MeasurementModelPin = { id: string; revision: number };

type GaussianMeasurementSpecification = {
  kind: "linear-gaussian";
  version: 1;
  channel: GaussianMeasurement & { intercept: number; loading: number };
};

export type OrdinalCategory = { code: number; label: string };

type OrdinalMeasurementSpecification = {
  kind: "ordinal-probit";
  version: 1;
  channel: MeasurementChannel & {
    categories: OrdinalCategory[];
    thresholds: number[];
    intercept: number;
    loading: number;
  };
};

type DirectCountSpecification = { kind: "direct-count"; version: 1; channel: DirectCountMeasurement };
export type MeasurementModelSpecification = GaussianMeasurementSpecification | OrdinalMeasurementSpecification | DirectCountSpecification;
export type OrdinalMeasurement = OrdinalMeasurementSpecification["channel"];

export type MeasurementModelRevision = MeasurementModelPin & {
  domainId: string;
  frameworkId: string;
  frameworkRevision: number;
  label: string;
  specification: MeasurementModelSpecification;
  provenance: Provenance;
};

export type ReleasedMeasurementModelPin = MeasurementModelPin & { specificationVersion: MeasurementModelSpecification["version"] };
export type PinnedGaussianMeasurement = GaussianMeasurementSpecification["channel"] & { measurementModel: ReleasedMeasurementModelPin };
export type PinnedOrdinalMeasurement = OrdinalMeasurement & { measurementModel: ReleasedMeasurementModelPin };
export type PinnedDirectCountMeasurement = DirectCountMeasurement & { measurementModel: ReleasedMeasurementModelPin };
