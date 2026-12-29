import type { Provenance } from "./graph-types";
import type { ObservationCoverage, ReferencePeriod } from "./variable-contract";

export type DatasetColumn = { key: string; label: string; unit: string; coding: string };

export type DatasetSource = {
  sourceUrl: string;
  sourceFormat: "pipe-delimited" | "survey-jsonl-v1" | "daily-count-window-v1";
  sourceRelease: string;
  sourceSelection: string;
  collectionPeriod: string;
  samplingMethod: string;
  population: string;
  geographicScope: string;
  limitations: string;
  missingness: string;
};

export type DatasetSourceColumns = {
  keyColumn: string;
  columns: DatasetColumn[];
  missingTokens: string[];
};

type ObservationScope = {
  coverage: ObservationCoverage;
  collectionPeriod?: ReferencePeriod;
};

type DerivedObservationKey = { rowKey: string; transformationSlug: string };

export type DatasetMetadata = DatasetSource & DatasetSourceColumns & {
  observationCoverage?: (DerivedObservationKey & ObservationScope)[];
  rollingWindow?: RollingDatasetWindow;
};

export type RollingDatasetWindow = {
  series: string;
  period: ReferencePeriod;
  timeZone: string;
  queryUrl: string;
  kind: "observed" | "fixture";
};

type RawObservationKey = { rowKey: string; columnKey: string };

export type RawObservation = RawObservationKey & {
  sourceLine: number;
  sourceColumn: number;
  rawValue: string;
  value: number | null;
  unit: string;
};

export type DatasetRows = Map<string, Map<string, RawObservation>>;

export type DerivedObservation = DerivedObservationKey & Partial<ObservationScope> & {
  transformationVersion: DatasetTransformation["version"];
  unit: string;
  inputs: RawObservationKey[];
} & (
  | { value: number; missingReason?: never }
  | { value: null; missingReason: "missing-input" | "zero-denominator" }
);

export type DatasetTransformation = {
  slug: string;
  version: 1;
  label: string;
  rationale: string;
} & (
  | { kind: "percent-of-total"; numerator: string[]; total: string; exclusions: string[] }
  | { kind: "identity"; column: string }
);

export type DatasetObservations = {
  sourceText: string;
  metadata: DatasetMetadata;
  transformations: DatasetTransformation[];
  rawObservations: RawObservation[];
  derivedObservations: DerivedObservation[];
};

export type DatasetVersion = DatasetObservations & {
  datasetId: string;
  version: number;
  previousVersion: number | null;
  label: string;
  sourceSha256: string;
  provenance: Provenance;
};
