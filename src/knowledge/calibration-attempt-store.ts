import "server-only";

import type { PoolClient } from "pg";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { Provenance as RecordedProvenance } from "./graph-types";
import type { CalibrationEndpoint, MappingCalibrationPin } from "./mapping-calibration-store";
import type { MeasurementValidationPin } from "./measurement-validations";
import type { ReleasePin } from "./release-types";
import type { ReferencePeriod } from "./variable-contract";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, checkFields, object, revision, slug } from "./write-input";
import { nextRevision } from "./write-records";

type Reader = Pick<PoolClient, "query">;
export type CalibrationAttemptRevision = { slug: string; expectedVersion?: number };
export type EvidencePairPin = { sourceEvidenceId: string; targetEvidenceId: string };

export const feasibilityReasons = ["missing-predictor-observations", "missing-outcome-observations", "incompatible-evidence",
  "insufficient-pairs", "unidentified-response"] as const;
export type FitEvidenceReason = "insufficient-pairs" | "incompatible-evidence" | "no-predictor-variation" | "unusable-fit";
type AttemptSnapshot = {
  status: "insufficient-evidence";
  releases: ReleasePin[];
  evidence: DatasetEvidence[];
} & (
  | {
      kind: "feasibility-review";
      design: { parameter: string; predictor: string; outcome: string; population: string; geography: string;
        referencePeriod: ReferencePeriod; method: string };
      measurementValidations: MeasurementValidationPin[];
      reason: { code: typeof feasibilityReasons[number]; detail: string; neededEvidence: string };
    }
  | {
      kind: "affine-fit";
      fit: { method: { kind: "ordinary-least-squares-affine"; version: 2 };
        sourceEndpoint: CalibrationEndpoint; targetEndpoint: CalibrationEndpoint;
        training: EvidencePairPin[]; validation: EvidencePairPin[]; predecessor?: MappingCalibrationPin };
      reason: { code: FitEvidenceReason; detail: string };
    }
);

type CalibrationAttempt = {
  slug: string;
  version: number;
  previousVersion: number | null;
  snapshot: AttemptSnapshot;
  provenance: RecordedProvenance;
};

const fields = `slug, version, previous_version as "previousVersion", snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance`;

export function readCalibrationAttemptRevision(value: unknown): CalibrationAttemptRevision {
  const input = object(value);
  checkFields(input, ["slug", "expectedVersion"], "Calibration attempt revision");
  return { slug: slug(input),
    ...(input.expectedVersion !== undefined && { expectedVersion: revision(input, "expectedVersion") }) };
}

export async function getCalibrationAttempt(client: Reader, attemptSlug: string, version?: number) {
  const { rows: [record] } = await client.query<CalibrationAttempt>(
    `select ${fields} from scientific_knowledge.calibration_attempt_revisions
     where slug = $1 and ($2::integer is null or version = $2) order by version desc limit 1`,
    [attemptSlug, version ?? null]);
  if (!record) throw new KnowledgeWriteError(404, "Calibration attempt version was not found.");
  return record;
}

export async function recordCalibrationAttempt(
  client: Reader, attempt: CalibrationAttemptRevision, snapshot: AttemptSnapshot, provenance: Provenance,
) {
  let version = 1;
  if (attempt.expectedVersion !== undefined) {
    const latest = await getCalibrationAttempt(client, attempt.slug);
    version = nextRevision(latest.version, attempt.expectedVersion);
  }
  const { rows: [record] } = await client.query<CalibrationAttempt>(
    `insert into scientific_knowledge.calibration_attempt_revisions (slug, version, snapshot, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6) returning ${fields}`,
    [attempt.slug, version, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale]);
  return record;
}
