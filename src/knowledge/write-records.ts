import "server-only";

import type { PoolClient } from "pg";
import { readEntityDefinitionReference } from "./definition-reference";
import {
  artifactRecordKinds, claimParticipantKinds, entityKinds, evidenceRecordKinds, hypothesisTargetKinds,
  type EvidenceDetails, type EvidenceRecordReference, type HypothesisProperties, type ScientificArtifactReference,
} from "./ontology-types";
import type { Provenance } from "./write-handler";
import {
  checkFields, choice, KnowledgeWriteError, list, object, revision, slug, string, uuid,
} from "./write-input";

type Input = Record<string, unknown>;

export function nextRevision(current: number | undefined, expected: number) {
  if (current === undefined) {
    throw new KnowledgeWriteError(404, "The requested record was not found.");
  }
  if (current !== expected || expected === 2_147_483_647) {
    throw new KnowledgeWriteError(409, "The expected revision is no longer a valid base.");
  }
  return expected + 1;
}

export async function createDomain(client: PoolClient, input: Input, provenance: Provenance) {
  const domain = await client.query(
    `insert into scientific_knowledge.domains (slug, name, author, source, rationale, created_at)
     values ($1, $2, $3, $4, $5, now())
     returning id, slug, name, created_at as "createdAt"`,
    [slug(input), string(input, "name", 250), provenance.author, provenance.source, provenance.rationale],
  );
  return { ...domain.rows[0], provenance };
}

export async function createFramework(client: PoolClient, input: Input, provenance: Provenance) {
  const domainId = uuid(input, "domainId");
  const frameworkSlug = slug(input);
  const name = string(input, "name", 250);
  const framework = await client.query<{ id: string }>(
    `insert into scientific_knowledge.frameworks (domain_id, slug)
     values ($1, $2) returning id`,
    [domainId, frameworkSlug],
  );
  const { id } = framework.rows[0];
  await insertFrameworkRevision(client, domainId, id, 1, name, provenance);
  const createdAt = await sealFramework(client, domainId, id, 1);
  return { id, domainId, slug: frameworkSlug, name, revision: 1, createdAt, provenance };
}

export async function insertFrameworkRevision(
  client: PoolClient, domainId: string, id: string, version: number, name: string, provenance: Provenance,
) {
  await client.query(
    `insert into scientific_knowledge.framework_revisions
       (domain_id, framework_id, revision, name, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [domainId, id, version, name, provenance.author, provenance.source, provenance.rationale],
  );
}

export async function sealFramework(client: PoolClient, domainId: string, id: string, version: number) {
  const sealed = await client.query<{ createdAt: Date }>(
    `update scientific_knowledge.framework_revisions set sealed_at = now()
     where (domain_id, framework_id, revision) = ($1, $2, $3)
     returning created_at as "createdAt"`,
    [domainId, id, version],
  );
  return sealed.rows[0].createdAt;
}

export async function writeDefinition(client: PoolClient, input: Input, provenance: Provenance) {
  const domainId = uuid(input, "domainId");
  const label = string(input, "label", 250);
  const description = string(input, "description");
  const scientificStatus = "scientificStatus" in input ? string(input, "scientificStatus", 40) : null;
  let evidenceRecord: EvidenceRecordReference | null = null;
  let evidenceDetails: EvidenceDetails | null = null;
  let hypothesis: HypothesisProperties | null = null;
  let artifactRecord: ScientificArtifactReference | null = null;
  let definitionId: string;
  let entityId: string;
  let version: number;

  if ("definitionId" in input) {
    if ("entityId" in input || "entityKind" in input) {
      throw new KnowledgeWriteError(400, "An existing definition supplies its own entity identity.");
    }
    definitionId = uuid(input, "definitionId");
    const expected = revision(input, "expectedRevision");
    const previous = await client.query<{
      entityId: string; revision: number; evidenceRecord: EvidenceRecordReference | null;
      evidenceDetails: EvidenceDetails | null; hypothesis: HypothesisProperties | null;
      artifactRecord: ScientificArtifactReference | null;
    }>(
      `select entity_id as "entityId", revision, hypothesis, evidence_details as "evidenceDetails",
              scientific_knowledge.definition_evidence_record(
                observation_evidence_id, measurement_observation_id, dataset_evidence_id
              ) as "evidenceRecord",
              scientific_knowledge.definition_artifact_record(
                structural_model_id, structural_model_revision, binary_model_release_id, scientific_release_id
              ) as "artifactRecord"
       from scientific_knowledge.definition_revisions
       where domain_id = $1 and definition_id = $2 order by revision desc limit 1`,
      [domainId, definitionId],
    );
    version = nextRevision(previous.rows[0]?.revision, expected);
    const base = previous.rows[0];
    entityId = base.entityId;
    artifactRecord = base.artifactRecord;
    evidenceRecord = base.evidenceRecord;
    evidenceDetails = base.evidenceDetails;
    hypothesis = base.hypothesis;
  } else {
    if ("expectedRevision" in input || ("entityId" in input) === ("entityKind" in input)) {
      throw new KnowledgeWriteError(400, "A new definition requires exactly one of entityId and entityKind.");
    }
    if ("entityId" in input) {
      entityId = uuid(input, "entityId");
    } else {
      const entity = await client.query<{ id: string }>(
        `insert into scientific_knowledge.entities (domain_id, kind) values ($1, $2) returning id`,
        [domainId, choice(input, "entityKind", entityKinds)],
      );
      entityId = entity.rows[0].id;
    }
    const definition = await client.query<{ id: string }>(
      `insert into scientific_knowledge.definitions (domain_id, entity_id) values ($1, $2) returning id`,
      [domainId, entityId],
    );
    definitionId = definition.rows[0].id;
    version = 1;
  }

  if ("evidenceRecord" in input) {
    const record = input.evidenceRecord === null ? null : object(input.evidenceRecord);
    if (record) checkFields(record, ["kind", "id"], "Evidence record");
    evidenceRecord = record ? { kind: choice(record, "kind", evidenceRecordKinds), id: uuid(record, "id") } : null;
  }
  if ("evidenceDetails" in input) {
    const details = input.evidenceDetails === null ? null : object(input.evidenceDetails);
    if (details) checkFields(details, ["scope", "limitations"], "Evidence details");
    evidenceDetails = details ? { scope: string(details, "scope"), limitations: string(details, "limitations") } : null;
  }
  if ("hypothesis" in input) {
    const properties = object(input.hypothesis);
    checkFields(properties, ["prediction", "target", "falsificationCriterion"], "Hypothesis");
    const target = object(properties.target);
    checkFields(target, ["kind", "entityId", "definitionId", "revision"], "Hypothesis target");
    hypothesis = {
      prediction: string(properties, "prediction"),
      target: { kind: choice(target, "kind", hypothesisTargetKinds), ...readEntityDefinitionReference(target) },
      falsificationCriterion: string(properties, "falsificationCriterion"),
    };
  }
  if ("artifactRecord" in input) {
    const record = object(input.artifactRecord);
    const kind = choice(record, "kind", artifactRecordKinds);
    const id = uuid(record, "id");
    checkFields(record, kind === "structural_model_revision" ? ["kind", "id", "revision"] : ["kind", "id"], "Artifact record");
    artifactRecord = kind === "structural_model_revision" ? { kind, id, revision: revision(record, "revision") } : { kind, id };
  }

  const saved = await client.query<{ createdAt: Date; scientificStatus: string }>(
    `insert into scientific_knowledge.definition_revisions
       (domain_id, entity_id, definition_id, revision, label, description, author, source, rationale,
        scientific_status, observation_evidence_id, measurement_observation_id,
        structural_model_id, structural_model_revision, binary_model_release_id, scientific_release_id,
        hypothesis, evidence_details, dataset_evidence_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     returning created_at as "createdAt", scientific_status as "scientificStatus"`,
    [domainId, entityId, definitionId, version, label, description,
      provenance.author, provenance.source, provenance.rationale, scientificStatus,
      evidenceRecord?.kind === "observation_evidence" ? evidenceRecord.id : null,
      evidenceRecord?.kind === "binary_measurement_observation" ? evidenceRecord.id : null,
      artifactRecord?.kind === "structural_model_revision" ? artifactRecord.id : null,
      artifactRecord?.kind === "structural_model_revision" ? artifactRecord.revision : null,
      artifactRecord?.kind === "released_binary_model" ? artifactRecord.id : null,
      artifactRecord?.kind === "scientific_release" ? artifactRecord.id : null, hypothesis, evidenceDetails,
      evidenceRecord?.kind === "dataset-derived-observation" ? evidenceRecord.id : null],
  );
  return { domainId, entityId, definitionId, revision: version, label, description,
    ...saved.rows[0], ...(evidenceRecord && { evidenceRecord }), ...(artifactRecord && { artifactRecord }),
    ...(hypothesis && { hypothesis }), ...(evidenceDetails && { evidenceDetails }), provenance };
}

export async function writeClaim(client: PoolClient, input: Input, provenance: Provenance) {
  const domainId = uuid(input, "domainId");
  const proposition = string(input, "proposition");
  const scope = string(input, "scope");
  const status = choice(input, "status", ["hypothesized", "withdrawn"]);
  const participants = list(input, "participants", (entry) => ({
    entityId: uuid(entry, "entityId"),
    role: choice(entry, "role", claimParticipantKinds),
  }));
  let claimId: string;
  let version: number;

  if ("claimId" in input) {
    claimId = uuid(input, "claimId");
    const expected = revision(input, "expectedRevision");
    const previous = await client.query<{ revision: number }>(
      `select revision from scientific_knowledge.claim_revisions
       where (domain_id, claim_id) = ($1, $2) and sealed_at is not null
       order by revision desc limit 1`,
      [domainId, claimId],
    );
    version = nextRevision(previous.rows[0]?.revision, expected);
  } else {
    if ("expectedRevision" in input) {
      throw new KnowledgeWriteError(400, "expectedRevision requires a claimId.");
    }
    const claim = await client.query<{ id: string }>(
      "insert into scientific_knowledge.claims (domain_id) values ($1) returning id",
      [domainId],
    );
    claimId = claim.rows[0].id;
    version = 1;
  }

  await client.query(
    `insert into scientific_knowledge.claim_revisions
       (domain_id, claim_id, revision, proposition, scope, status, author, source, rationale, contributor_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [domainId, claimId, version, proposition, scope, status,
      provenance.author, provenance.source, provenance.rationale, provenance.contributorId ?? null],
  );
  await client.query(
    `insert into scientific_knowledge.claim_entities (domain_id, claim_id, claim_revision, entity_id, role)
     select $1, $2, $3, "entityId", role
     from jsonb_to_recordset($4) as participants("entityId" uuid, role text)`,
    [domainId, claimId, version, JSON.stringify(participants)],
  );
  const sealed = await client.query<{ createdAt: Date }>(
    `update scientific_knowledge.claim_revisions set sealed_at = now()
     where (domain_id, claim_id, revision) = ($1, $2, $3) returning created_at as "createdAt"`,
    [domainId, claimId, version],
  );
  return { domainId, claimId, revision: version, proposition, scope, status, participants,
    createdAt: sealed.rows[0].createdAt, provenance };
}
