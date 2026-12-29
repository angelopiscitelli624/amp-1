import "server-only";

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { readReleasePin } from "./comparison-inputs";
import { compileLinearGaussian } from "./compiler";
import type { CompiledLinearGaussian } from "./compiler-types";
import { getEvidenceRecords } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { measurementObservationIssue } from "./gaussian-observations";
import type { Provenance } from "./graph-types";
import { readMeasurementModelPin } from "./measurement-models";
import type { ReleasePin } from "./release-types";
import { getRelease } from "./releases";
import { readReferencePeriod } from "./variable-contract";
import type { Provenance as WriteProvenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, revision, slug, string, uuid } from "./write-input";
import { nextRevision } from "./write-records";

const dimensions = ["construct", "population", "geography", "temporal", "criterion"] as const;
const findingStatuses = ["supported", "mismatch", "insufficient-evidence"] as const;

function readIntendedUse(value: unknown) {
  const input = object(value);
  checkFields(input, ["slug", "quantity", "unit", "population", "geography", "referencePeriod"], "Intended measurement use");
  return { slug: slug(input), quantity: string(input, "quantity"), unit: string(input, "unit", 100),
    population: string(input, "population"), geography: string(input, "geography"),
    referencePeriod: readReferencePeriod(input.referencePeriod) };
}

function readFindings(input: Record<string, unknown>) {
  const findings = list(input, "findings", (finding) => {
    checkFields(finding, ["dimension", "status", "rationale", "sources"], "Measurement validation finding");
    const sources = list(finding, "sources", (entry) => {
      checkFields(entry, ["label", "url"], "Finding source");
      const url = string(entry, "url", 2_000);
      if (!URL.canParse(url) || !["https:", "http:"].includes(new URL(url).protocol)) {
        throw new KnowledgeWriteError(400, "A finding source must use an HTTP or HTTPS URL.");
      }
      return { label: string(entry, "label", 250), url };
    });
    if (!sources.length) throw new KnowledgeWriteError(400, "Cite at least one source for each measurement validation finding.");
    return { dimension: choice(finding, "dimension", dimensions), status: choice(finding, "status", findingStatuses),
      rationale: string(finding, "rationale"), sources };
  });
  const byDimension = new Map(findings.map((finding) => [finding.dimension, finding]));
  if (findings.length !== dimensions.length || byDimension.size !== dimensions.length) {
    throw new KnowledgeWriteError(400, "Assess each measurement validation dimension exactly once.");
  }
  return dimensions.map((dimension) => byDimension.get(dimension)!);
}

function evidenceIds(input: Record<string, unknown>, key: string, minimum: number) {
  const value = input[key] ?? [];
  if (!Array.isArray(value) || value.length < minimum || value.length > 100) {
    throw new KnowledgeWriteError(400, `Supply ${minimum} to 100 IDs for ${key}.`);
  }
  const ids = value.map((id) => uuid({ id }, "id"));
  if (new Set(ids).size !== ids.length) throw new KnowledgeWriteError(400, `IDs in ${key} must be distinct.`);
  return ids;
}

type MeasurementValidationSnapshot = {
  method: { kind: "structured-measurement-review"; version: 1 };
  release: ReleasePin;
  measurement: NonNullable<CompiledLinearGaussian["gaussianMeasurement"]>;
  intendedUse: ReturnType<typeof readIntendedUse>;
  proxyEvidence: DatasetEvidence[];
  referenceEvidence: DatasetEvidence[];
  findings: ReturnType<typeof readFindings>;
  status: "supported" | "unsupported" | "insufficient-evidence";
  conclusion: string;
};
export type MeasurementValidationPin = { id: string; version: number };

export function readMeasurementValidationPin(pin: Record<string, unknown>): MeasurementValidationPin {
  checkFields(pin, ["id", "version"], "Measurement validation pin");
  return { id: uuid(pin, "id"), version: revision(pin, "version") };
}

type MeasurementValidation = MeasurementValidationPin & {
  previousVersion: number | null;
  snapshot: MeasurementValidationSnapshot;
  provenance: Provenance;
};
type Reader = Pick<PoolClient, "query">;
const fields = `validation_id as id, version, previous_version as "previousVersion", snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', published_at) as provenance`;

export async function getMeasurementValidation(client: Reader, id: string, version: number) {
  const { rows: [record] } = await client.query<MeasurementValidation>(
    `select ${fields} from scientific_knowledge.measurement_validation_revisions
     where (validation_id, version) = ($1, $2)`, [id, version]);
  if (!record) throw new KnowledgeWriteError(404, "Measurement validation version was not found.");
  return record;
}

export async function listMeasurementValidations(client: Reader, releaseIds: string[], use?: string) {
  const { rows } = await client.query<MeasurementValidation>(
    `select distinct on (validation_id) ${fields} from scientific_knowledge.measurement_validation_revisions
     where release_id = any($1::uuid[]) and ($2::text is null or use_slug = $2)
     order by validation_id, version desc`, [releaseIds, use ?? null]);
  return rows;
}

export async function publishMeasurementValidation(client: PoolClient, input: Record<string, unknown>, provenance: WriteProvenance) {
  checkFields(input, ["release", "observationEntityId", "measurementModel", "intendedUse", "proxyEvidenceIds", "referenceEvidenceIds",
    "findings", "conclusion", "validationId", "expectedVersion", "source", "rationale"], "Measurement validation");
  const releasePin = object(input.release);
  checkFields(releasePin, ["id", "snapshotSha256"], "Measurement release pin");
  const release = readReleasePin(releasePin);
  const measurementPin = input.measurementModel === undefined ? undefined : readMeasurementModelPin(object(input.measurementModel));
  if (measurementPin && input.observationEntityId !== undefined) {
    throw new KnowledgeWriteError(400, "Choose either a measurement model pin or an observation entity.");
  }
  const observationSelector = measurementPin ? undefined : uuid(input, "observationEntityId");
  const intendedUse = readIntendedUse(input.intendedUse);
  const proxyIds = evidenceIds(input, "proxyEvidenceIds", 1);
  const referenceIds = evidenceIds(input, "referenceEvidenceIds", 0);
  const proxyIdSet = new Set(proxyIds);
  if (referenceIds.some((id) => proxyIdSet.has(id))) {
    throw new KnowledgeWriteError(422, "Reference evidence must be distinct from the proxy observations.");
  }
  const findings = readFindings(input);
  const conclusion = string(input, "conclusion");
  const publishedRelease = await getRelease(client, release.id);
  if (publishedRelease.snapshotSha256 !== release.snapshotSha256) {
    throw new KnowledgeWriteError(422, "Use the exact fingerprint of the released measurement.");
  }
  const compiled = compileLinearGaussian(publishedRelease);
  const measurements = compiled.gaussianMeasurements ?? (compiled.gaussianMeasurement ? [compiled.gaussianMeasurement] : []);
  const channels = measurementPin
    ? measurements.filter(({ source: { measurementModel } }) =>
      measurementModel?.id === measurementPin.id && measurementModel.revision === measurementPin.revision)
    : measurements.filter(({ observationTarget, target }) => (observationTarget ?? target).entityId === observationSelector);
  const [measurement] = channels;
  if (!measurement) throw new KnowledgeWriteError(422, measurementPin
    ? "Use an exact Gaussian measurement model revision from the pinned release."
    : "Use an observation channel from the pinned release.");
  if (channels.length > 1) throw new KnowledgeWriteError(422, measurementPin
    ? "Use a measurement model revision that identifies a single observation channel in the pinned release."
    : "Use an entity that identifies a single observation channel in the pinned release or supply a measurement model pin.");
  const observationEntityId = (measurement.observationTarget ?? measurement.target).entityId;
  const byId = new Map(compiled.structuralEvidence?.map((record) => [record.id, record]));
  const proxyEvidence = proxyIds.map((id) => {
    const record = byId.get(id);
    if (!record || measurementObservationIssue(measurement, record)) {
      throw new KnowledgeWriteError(422, "Proxy evidence must be pinned to the released measurement and match its observation channel.");
    }
    return record;
  });
  const referenceEvidence = referenceIds.length ? await getEvidenceRecords(client, referenceIds) : [];

  let id: string = randomUUID();
  let version = 1;
  if (input.validationId !== undefined || input.expectedVersion !== undefined) {
    id = uuid(input, "validationId");
    const expected = revision(input, "expectedVersion");
    const { rows: [latest] } = await client.query<MeasurementValidation>(
      `select ${fields} from scientific_knowledge.measurement_validation_revisions
       where validation_id = $1 order by version desc limit 1`, [id]);
    version = nextRevision(latest?.version, expected);
    if (latest.snapshot.release.id !== release.id ||
        latest.snapshot.measurement.source.snapshotPointer !== measurement.source.snapshotPointer ||
        latest.snapshot.intendedUse.slug !== intendedUse.slug) {
      throw new KnowledgeWriteError(422, "A successor must review the same released measurement and intended-use slug.");
    }
  }
  const status = findings.some((finding) => finding.status === "mismatch") ? "unsupported" :
    findings.some((finding) => finding.status === "insufficient-evidence") ? "insufficient-evidence" : "supported";
  const snapshot: MeasurementValidationSnapshot = { method: { kind: "structured-measurement-review", version: 1 },
    release, measurement, intendedUse, proxyEvidence, referenceEvidence, findings, status, conclusion };
  const { rows: [record] } = await client.query<MeasurementValidation>(
    `insert into scientific_knowledge.measurement_validation_revisions
       (validation_id, version, release_id, observation_entity_id, use_slug, snapshot, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ${fields}`,
    [id, version, release.id, observationEntityId, intendedUse.slug, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale]);
  return record;
}
