import "server-only";

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { Provenance } from "./graph-types";
import type { mappingCalibrationMetadata } from "./mapping-calibration";
import type { ReleasePin } from "./release-types";
import type { Provenance as WriteProvenance } from "./write-handler";
import { nextRevision } from "./write-records";
import { KnowledgeWriteError } from "./write-input";

export type MappingCalibrationPin = { id: string; version: number };
export type CalibrationEndpoint = { release: ReleasePin; entityId: string };
export type CalibrationPair = { source: DatasetEvidence; target: DatasetEvidence };
type AffineEstimates = {
  offset: number;
  scale: number;
  noiseVariance: number;
  standardErrors: { offset: number; scale: number };
  residualDegreesOfFreedom: number;
};
type AffineDiagnostics = {
  trainingRmse: number;
  validationRmse: number;
  validationMeanError: number;
};
type ValidationPrediction95 = {
  criticalValue: number;
  coveredCount: number;
  totalCount: number;
  observations: {
    sourceEvidenceId: string;
    targetEvidenceId: string;
    predicted: number;
    observed: number;
    predictionInterval95: { lower: number; upper: number };
    covered: boolean;
  }[];
};
export type MappingCalibrationSnapshot = {
  source: CalibrationEndpoint;
  target: CalibrationEndpoint;
  training: CalibrationPair[];
  validation: CalibrationPair[];
} & Partial<ReturnType<typeof mappingCalibrationMetadata>> & (
  | { method: { kind: "ordinary-least-squares-affine"; version: 1 }; estimates: AffineEstimates; diagnostics: AffineDiagnostics }
  | { method: { kind: "ordinary-least-squares-affine"; version: 2 };
    estimates: AffineEstimates & { offsetScaleCovariance: number };
    diagnostics: AffineDiagnostics & { validationPrediction95: ValidationPrediction95 } }
);

type MappingCalibration = MappingCalibrationPin & {
  previousVersion: number | null;
  snapshot: MappingCalibrationSnapshot;
  provenance: Provenance;
};

const fields = `calibration_id as id, version, previous_version as "previousVersion", snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', published_at) as provenance`;
type Reader = Pick<PoolClient, "query">;

export async function getMappingCalibration(client: Reader, { id, version }: MappingCalibrationPin) {
  const { rows: [calibration] } = await client.query<MappingCalibration>(
    `select ${fields} from scientific_knowledge.mapping_calibration_revisions
     where (calibration_id, version) = ($1, $2)`, [id, version],
  );
  if (!calibration) throw new KnowledgeWriteError(404, "Mapping calibration version was not found.");
  return calibration;
}

export async function publishMappingCalibration(
  client: Reader, snapshot: MappingCalibrationSnapshot, provenance: WriteProvenance,
  previous?: { id: string; expectedVersion: number },
) {
  const id = previous?.id ?? randomUUID();
  let version = 1;
  if (previous) {
    const { rows: [latest] } = await client.query<{ version: number }>(
      `select version from scientific_knowledge.mapping_calibration_revisions
       where calibration_id = $1 order by version desc limit 1`, [id],
    );
    if (!latest) throw new KnowledgeWriteError(404, "Mapping calibration was not found.");
    version = nextRevision(latest.version, previous.expectedVersion);
  }
  const { rows: [calibration] } = await client.query<MappingCalibration>(
    `insert into scientific_knowledge.mapping_calibration_revisions (calibration_id, version, snapshot, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6) returning ${fields}`,
    [id, version, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale],
  );
  return calibration;
}
