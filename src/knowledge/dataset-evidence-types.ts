import type {
  DatasetSource, DatasetTransformation, DatasetVersion, DerivedObservation, RawObservation,
} from "./dataset-types";
import type { Provenance } from "./graph-types";
import type { EntityDefinitionReference } from "./ontology-types";

export type DatasetEvidence = {
  id: string;
  domainId: string;
  kind: "dataset-derived-observation";
  target: EntityDefinitionReference;
  dataset: Pick<DatasetVersion, "version" | "sourceSha256"> &
    Pick<DatasetSource, "sourceUrl" | "sourceRelease" | "collectionPeriod" | "limitations"> & {
      id: string;
      domain: string;
      slug: string;
    };
  observation: Extract<DerivedObservation, { value: number }>;
  transformation: DatasetTransformation;
  sourceCells: RawObservation[];
  provenance: Provenance;
};
