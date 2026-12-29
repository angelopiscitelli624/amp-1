import "server-only";

import type { PoolClient } from "pg";
import { getDatasetEvidence } from "./dataset-evidence";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { evidenceRecordKinds, type EvidenceRecordReference } from "./ontology-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, object, revision, string, uuid } from "./write-input";
import { nextRevision } from "./write-records";

export const evidenceQualityDimensions = {
  "sampling-quality": "Sampling quality",
  "measurement-validity": "Measurement validity",
  coverage: "Coverage",
  bias: "Bias",
  missingness: "Missingness",
  replicability: "Replicability",
  "source-reliability": "Source reliability",
  "methodological-limitations": "Methodological limitations",
};
export const evidenceQualityStatuses = {
  supported: "Supported",
  limited: "Limited",
  "insufficient-evidence": "Insufficient evidence",
  "not-applicable": "Not applicable",
};

type Dimension = keyof typeof evidenceQualityDimensions;
const dimensions = Object.keys(evidenceQualityDimensions) as Dimension[];
type Status = keyof typeof evidenceQualityStatuses;
const statuses = Object.keys(evidenceQualityStatuses) as Status[];
type Findings = Record<Dimension, { status: Status; finding: string }>;
type Reader = Pick<PoolClient, "query">;
type AssessmentPin = { studyId: string; evidence: EvidenceRecordReference };
type Summary = AssessmentPin & { version: number; previousVersion: number | null; provenance: RecordedProvenance };
type Assessment = Summary & { dimensions: Findings };
type StudyContext = {
  slug: string; title: string; questionSlug: string; label: string; role: string;
};

const table = "scientific_knowledge.evidence_quality_revisions";
const lineage = "study_id = $1 and evidence_kind = $2 and evidence_id = $3";
const fields = `study_id as "studyId", jsonb_build_object('kind', evidence_kind, 'id', evidence_id) as evidence,
  version, previous_version as "previousVersion",
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance`;

export function readEvidenceQualitySelector(params: URLSearchParams) {
  const studyId = uuid({ studyId: params.get("studyId") }, "studyId");
  const kind = choice({ kind: params.get("kind") }, "kind", evidenceRecordKinds);
  const id = uuid({ evidenceId: params.get("evidenceId") }, "evidenceId");
  const value = params.get("version");
  if (value !== null && !/^[1-9][0-9]*$/.test(value)) {
    throw new KnowledgeWriteError(400, "Specify a positive assessment version.");
  }
  return { studyId, evidence: { kind, id }, version: value === null ? undefined : revision({ version: Number(value) }, "version") };
}

export async function listEvidenceQuality(client: Reader, studyIds: string[]) {
  if (!studyIds.length) return [];
  const { rows } = await client.query<Summary>(
    `select distinct on (study_id, evidence_kind, evidence_id) ${fields}
     from ${table} where study_id = any($1::uuid[]) order by study_id, evidence_kind, evidence_id, version desc`, [studyIds]);
  return rows;
}

export async function readEvidenceQuality(client: Reader, pin: AssessmentPin, version?: number) {
  const values = [pin.studyId, pin.evidence.kind, pin.evidence.id];
  const { rows } = await client.query<Summary & { dimensions: Findings | null }>(
    `select ${fields}, case when version = coalesce($4::integer, max(version) over ()) then dimensions end as dimensions
     from ${table} where ${lineage} order by version desc`, [...values, version ?? null]);
  const selected = rows.find((entry): entry is Assessment => entry.dimensions !== null);
  if (!selected) throw new KnowledgeWriteError(404, "Evidence-quality assessment version was not found.");
  const history: Summary[] = rows.map(({ studyId, evidence, version, previousVersion, provenance }) =>
    ({ studyId, evidence, version, previousVersion, provenance }));

  const [context, datasetEvidence] = await Promise.all([
    client.query<StudyContext>(
      `select study.slug, study.title, question.slug as "questionSlug", entry ->> 'label' as label, entry ->> 'role' as role
       from scientific_knowledge.research_studies as study
       join scientific_knowledge.research_questions as question on question.id = study.question_id
       cross join lateral jsonb_array_elements(study.evidence) as entry
       where study.id = $1 and entry ->> 'kind' = $2 and entry ->> 'id' = $3`, values),
    pin.evidence.kind === "dataset-derived-observation" ? getDatasetEvidence(client, pin.evidence.id) : null,
  ]);
  const sourceVersion = datasetEvidence && {
    datasetId: datasetEvidence.dataset.id, datasetSlug: datasetEvidence.dataset.slug, datasetVersion: datasetEvidence.dataset.version,
    sourceSha256: datasetEvidence.dataset.sourceSha256, rowKey: datasetEvidence.observation.rowKey,
    transformationSlug: datasetEvidence.transformation.slug, transformationVersion: datasetEvidence.transformation.version,
    target: datasetEvidence.target,
  };
  return { assessment: selected, history, study: context.rows[0], sourceVersion };
}

export async function writeEvidenceQuality(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["studyId", "evidence", "dimensions", "expectedVersion", "source", "rationale"], "Evidence-quality assessment");
  const studyId = uuid(input, "studyId");
  const evidence = object(input.evidence);
  checkFields(evidence, ["kind", "id"], "Evidence pin");
  const kind = choice(evidence, "kind", evidenceRecordKinds);
  const id = uuid(evidence, "id");
  const findings = object(input.dimensions);
  checkFields(findings, dimensions, "Evidence-quality dimensions");
  const snapshot = Object.fromEntries(dimensions.map((key) => {
    if (!(key in findings)) throw new KnowledgeWriteError(400, `Supply the ${evidenceQualityDimensions[key].toLowerCase()} dimension.`);
    const entry = object(findings[key]);
    checkFields(entry, ["status", "finding"], evidenceQualityDimensions[key]);
    return [key, { status: choice(entry, "status", statuses), finding: string(entry, "finding") }];
  }));

  let version = 1;
  if (input.expectedVersion !== undefined) {
    const expected = revision(input, "expectedVersion");
    const { rows: [latest] } = await client.query<{ version: number }>(
      `select version from ${table} where ${lineage} order by version desc limit 1`, [studyId, kind, id]);
    version = nextRevision(latest?.version, expected);
  }
  const { rows: [record] } = await client.query<Assessment>(
    `insert into ${table} (study_id, evidence_kind, evidence_id, version, dimensions, author, source, rationale)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${fields}, dimensions`,
    [studyId, kind, id, version, snapshot, provenance.author, provenance.source, provenance.rationale]);
  return record;
}
