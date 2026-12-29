import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { causalAssessmentReplayKind, readIdentification } from "./causal-intervention-evaluation";
import { causalFingerprint, causalSpeedMethod, evaluateSpeedPanel, legacyCausalSpeedMethod, readSegmentWeeks, readSpeedProtocol,
  speedWeeks, type CausalSpeedMethod, type SpeedProtocol } from "./causal-speed-panel";
import type { Provenance as RecordedProvenance } from "./graph-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, sha256Fingerprint, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
const protocols = "scientific_knowledge.causal_panel_protocols";
const evaluations = "scientific_knowledge.causal_intervention_evaluations";
const attribution = "jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance";
const protocolFields = `id, slug, case_slug as "caseSlug", evidence_kind as "evidenceKind", snapshot, ${attribution}`;
const evaluationFields = `id, slug, panel_protocol_id as "protocolId", supersedes_id as "supersedesId", snapshot, ${attribution}`;

type PanelProtocol = {
  id: string; slug: string; caseSlug: string; evidenceKind: "observed" | "fixture"; provenance: RecordedProvenance;
  snapshot: { method: CausalSpeedMethod; protocol: SpeedProtocol; protocolSha256: string };
};

async function loadProtocol(client: Reader, key: "id" | "slug", value: string) {
  const { rows: [record] } = await client.query<PanelProtocol>(`select ${protocolFields} from ${protocols} where ${key} = $1`, [value]);
  if (!record) throw new KnowledgeWriteError(404, "Causal panel protocol was not found.");
  if ((record.snapshot.method !== causalSpeedMethod && record.snapshot.method !== legacyCausalSpeedMethod) ||
      causalFingerprint({ method: record.snapshot.method, caseSlug: record.caseSlug,
        evidenceKind: record.evidenceKind, protocol: record.snapshot.protocol }) !== record.snapshot.protocolSha256) {
    throw new KnowledgeWriteError(422, "The causal panel protocol fingerprint or estimator version does not match.");
  }
  return record;
}

export function readCausalPanelProtocol(client: Reader, slug: string) {
  return loadProtocol(client, "slug", slug);
}

export function readCausalPanelDesign(input: Record<string, unknown>) {
  checkFields(input, ["action", "slug", "caseSlug", "evidenceKind", "protocol", "source", "rationale"], "Causal panel protocol");
  const caseSlug = slug(input, "caseSlug");
  const evidenceKind = choice(input, "evidenceKind", ["observed", "fixture"]);
  const protocol = readSpeedProtocol(input.protocol);
  speedWeeks(protocol);
  return { caseSlug, evidenceKind, protocol };
}

export async function registerCausalPanelProtocol(client: PoolClient, protocolSlug: string,
  { caseSlug, evidenceKind, protocol }: ReturnType<typeof readCausalPanelDesign>, provenance: Provenance) {
  const method = causalSpeedMethod;
  const snapshot = { method, protocol, protocolSha256: causalFingerprint({ method, caseSlug, evidenceKind, protocol }) };
  const { rows: [record] } = await client.query<PanelProtocol>(`
    insert into ${protocols} (slug, case_slug, evidence_kind, snapshot, author, source, rationale)
    values ($1,$2,$3,$4,$5,$6,$7) returning ${protocolFields}
  `, [protocolSlug, caseSlug, evidenceKind, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale]);
  return record;
}

const evidenceRoles = ["speed", "crosswalk", "implementation", "concurrent-events"] as const;

function readEvidence(input: unknown, protocol: PanelProtocol) {
  const evidence = object(input);
  checkFields(evidence, ["evidenceKind", "sources", "retentionApproval", "rows"], "Segment-week evidence");
  const evidenceKind = choice(evidence, "evidenceKind", ["observed", "fixture"]);
  if (evidenceKind !== protocol.evidenceKind) throw new KnowledgeWriteError(422, "Evidence kind must match its protocol.");
  const sources = list(evidence, "sources", (row) => {
    checkFields(row, ["role", "reference", "vintage", "sha256"], "Source evidence pin");
    return { role: choice(row, "role", evidenceRoles), reference: string(row, "reference", 1000),
      vintage: string(row, "vintage", 250), sha256: sha256Fingerprint(row, "sha256") };
  });
  if (sources.length !== evidenceRoles.length || new Set(sources.map(({ role }) => role)).size !== evidenceRoles.length) {
    throw new KnowledgeWriteError(422, "Pin one versioned source for speeds, the road crosswalk, implementation, and concurrent events.");
  }
  let retentionApproval: { reference: string; coverageReference: string } | null = null;
  if (evidenceKind === "observed") {
    if (evidence.retentionApproval === undefined) {
      throw new KnowledgeWriteError(422, "Observed panels require documented coverage and permission to retain and publish the submitted aggregates.");
    }
    const approval = object(evidence.retentionApproval);
    checkFields(approval, ["reference", "coverageReference"], "Aggregate retention and publication approval");
    retentionApproval = { reference: string(approval, "reference", 1000), coverageReference: string(approval, "coverageReference", 1000) };
  } else if (evidence.retentionApproval !== undefined && evidence.retentionApproval !== null) {
    throw new KnowledgeWriteError(422, "Synthetic fixtures cannot carry an observed-data approval.");
  }
  return { evidenceKind, sources, retentionApproval, rows: readSegmentWeeks(evidence.rows, protocol.snapshot.protocol) };
}

function buildSnapshot(protocol: PanelProtocol, evidence: ReturnType<typeof readEvidence>,
  identificationAssumptions: ReturnType<typeof readIdentification>, interpretation: string,
) {
  const { method, protocolSha256 } = protocol.snapshot;
  const result = evaluateSpeedPanel(protocol.snapshot.protocol, evidence.rows, identificationAssumptions, method);
  return { version: 2 as const, method, protocolSha256, panelSha256: causalFingerprint(evidence),
    evidence, identificationAssumptions, interpretation, result };
}

type PanelEvaluation = {
  id: string; slug: string; protocolId: string; supersedesId: string | null; provenance: RecordedProvenance;
  snapshot: ReturnType<typeof buildSnapshot>;
};

export async function listCausalPanelEvaluations(client: Reader, caseSlug: string) {
  const { rows } = await client.query<{ id: string; slug: string; identification: "conditional" | "uncertain" }>(`
    select eval.id, eval.slug, eval.snapshot #>> '{result,identification}' as identification
    from ${evaluations} eval join ${protocols} protocol on eval.panel_protocol_id = protocol.id
    where protocol.case_slug = $1 and protocol.evidence_kind = 'observed'
      and not exists (select 1 from ${evaluations} newer where newer.supersedes_id = eval.id)
    order by eval.created_at desc, eval.id desc
  `, [caseSlug]);
  return { evaluations: rows };
}

async function loadEvaluation(client: Reader, key: "id" | "slug", value: string) {
  const { rows: [record] } = await client.query<PanelEvaluation>(
    `select ${evaluationFields} from ${evaluations} where ${key} = $1 and panel_protocol_id is not null`, [value]);
  if (!record) throw new KnowledgeWriteError(404, "Causal panel assessment was not found.");
  return record;
}

function replayInputs(record: PanelEvaluation) {
  return { kind: causalAssessmentReplayKind, version: 2 as const, artifactId: record.id,
    protocolSha256: record.snapshot.protocolSha256, panelSha256: record.snapshot.panelSha256 };
}

export async function readCausalPanelEvaluation(client: Reader, slug: string, caseSlug?: string) {
  const record = await loadEvaluation(client, "slug", slug);
  const protocol = await loadProtocol(client, "id", record.protocolId);
  if (caseSlug && protocol.caseSlug !== caseSlug) throw new KnowledgeWriteError(404, "Causal assessment was not found for this case.");
  return { ...record, protocol, comparisonInputs: replayInputs(record) };
}

export async function publishCausalPanelEvaluation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["action", "slug", "protocolSlug", "protocolSha256", "evidence", "identificationAssumptions", "interpretation",
    "supersedesSlug", "source", "rationale"], "Causal panel assessment");
  const protocol = await readCausalPanelProtocol(client, slug(input, "protocolSlug"));
  if (sha256Fingerprint(input, "protocolSha256") !== protocol.snapshot.protocolSha256) {
    throw new KnowledgeWriteError(422, "The assessment must pin the registered protocol fingerprint.");
  }
  const previous = input.supersedesSlug === undefined ? null : await loadEvaluation(client, "slug", slug(input, "supersedesSlug"));
  if (previous && previous.protocolId !== protocol.id) {
    throw new KnowledgeWriteError(422, "A corrected panel must retain its registered design. Register a new protocol to revise the design.");
  }
  if (!previous) {
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`knowledge-causal-panel:${protocol.id}`]);
    const { rowCount } = await client.query(`select 1 from ${evaluations} where panel_protocol_id = $1 limit 1`, [protocol.id]);
    if (rowCount) throw new KnowledgeWriteError(409, "This protocol already has an assessment. Publish a linked correction.");
  }
  const snapshot = buildSnapshot(protocol, readEvidence(input.evidence, protocol), readIdentification(input.identificationAssumptions),
    string(input, "interpretation"));
  const { rows: [record] } = await client.query<PanelEvaluation>(`
    insert into ${evaluations} (slug, panel_protocol_id, supersedes_id, snapshot, author, source, rationale)
    values ($1,$2,$3,$4,$5,$6,$7) returning ${evaluationFields}
  `, [slug(input), protocol.id, previous?.id ?? null, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale]);
  return { ...record, protocol, comparisonInputs: replayInputs(record) };
}

export async function replayCausalPanelEvaluation(client: Reader, input: Record<string, unknown>) {
  checkFields(input, ["kind", "version", "artifactId", "protocolSha256", "panelSha256"], "Panel causal replay");
  const record = await loadEvaluation(client, "id", uuid(input, "artifactId"));
  const protocol = await loadProtocol(client, "id", record.protocolId);
  const { snapshot } = record;
  if (protocol.snapshot.protocolSha256 !== sha256Fingerprint(input, "protocolSha256") ||
      snapshot.panelSha256 !== sha256Fingerprint(input, "panelSha256") ||
      snapshot.panelSha256 !== causalFingerprint(snapshot.evidence)) {
    throw new KnowledgeWriteError(422, "The pinned causal protocol or panel fingerprint does not match.");
  }
  const regenerated = buildSnapshot(protocol, readEvidence(snapshot.evidence, protocol),
    readIdentification(snapshot.identificationAssumptions), snapshot.interpretation);
  return { inputs: replayInputs(record), snapshot: regenerated, matches: isDeepStrictEqual(regenerated, snapshot) };
}
