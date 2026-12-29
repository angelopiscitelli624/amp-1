import "server-only";

import type { PoolClient } from "pg";
import { readEntityDefinitionReference } from "./definition-reference";
import { frameworkMembership } from "./framework-membership";
import { queryKnowledgeGraph } from "./graph";
import { claimParticipantKinds } from "./ontology-types";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, checkFields, choice, list, object, revision, slug, string, uuid } from "./write-input";
import { updateMembership } from "./write-membership";
import { writeClaim, writeDefinition } from "./write-records";

function recordAttribution(record: Record<string, unknown>, provenance: Provenance) {
  return { ...provenance, source: string(record, "source", 2_000), rationale: string(record, "rationale") };
}

function readDefinitionChange(entry: Record<string, unknown>, provenance: Provenance) {
  const operation = choice(entry, "operation", ["add", "edit", "remove"]);
  const record = "definition";
  if (operation === "remove") return { record, operation, target: readEntityDefinitionReference(entry.target) } as const;
  const definition = object(entry.definition);
  checkFields(definition, ["label", "description", "source", "rationale", "scientificStatus", "evidenceRecord", "evidenceDetails", "hypothesis"], "Draft definition");
  const attribution = recordAttribution(definition, provenance);
  return operation === "add" ? { record, operation, definition, attribution, entityKind: entry.entityKind,
    draftId: "draftId" in entry ? uuid(entry, "draftId") : undefined } as const
    : { record, operation, definition, attribution, target: readEntityDefinitionReference(entry.target) } as const;
}

function readClaimTarget(value: unknown) {
  const target = object(value);
  return { claimId: uuid(target, "claimId"), revision: revision(target, "revision") };
}

function readClaimChange(entry: Record<string, unknown>, provenance: Provenance) {
  const operation = choice(entry, "operation", ["add", "edit", "remove"]);
  const record = "claim";
  if (operation === "remove") return { record, operation, target: readClaimTarget(entry.target) } as const;
  const claim = object(entry.claim);
  checkFields(claim, ["proposition", "scope", "status", "participants", "source", "rationale"], "Draft claim");
  const attribution = recordAttribution(claim, provenance);
  const participants = list(claim, "participants", (participant) => {
    checkFields(participant, ["entityId", "draftDefinitionId", "role"], "Draft claim participant");
    if (("entityId" in participant) === ("draftDefinitionId" in participant)) {
      throw new KnowledgeWriteError(400, "Select one existing or staged definition for each claim participant.");
    }
    const role = choice(participant, "role", claimParticipantKinds);
    return "draftDefinitionId" in participant ? { draftDefinitionId: uuid(participant, "draftDefinitionId"), role }
      : { entityId: uuid(participant, "entityId"), role };
  });
  const content = { claim, attribution, participants };
  return operation === "add" ? { record, operation, ...content } as const
    : { record, operation, ...content, target: readClaimTarget(entry.target) } as const;
}

export async function applyDefinitionDraft(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const changes = list(input, "changes", (entry) => ({ ...entry, record: "definition" }));
  return applyFrameworkDraft(client, { ...input, changes }, provenance);
}

export async function applyFrameworkDraft(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["domain", "framework", "expectedRevision", "changes", "source", "rationale"], "Framework draft");
  const expectedRevision = revision(input, "expectedRevision");
  const changes = list(input, "changes", (entry) => choice(entry, "record", ["definition", "claim"]) === "definition"
    ? readDefinitionChange(entry, provenance) : readClaimChange(entry, provenance));
  if (!changes.length) throw new KnowledgeWriteError(400, "Stage at least one framework change.");

  const graph = await queryKnowledgeGraph(client, slug(input, "domain"), slug(input, "framework"), null);
  if (!graph) throw new KnowledgeWriteError(404, "The framework was not found.");
  if (graph.framework.revision !== expectedRevision) {
    throw new KnowledgeWriteError(409, "The framework has a newer revision. Review your draft against the latest revision.");
  }
  const membership = frameworkMembership(graph);
  const definitions = new Map(membership.definitions.map((member) => [member.entityId, member]));
  const changedDefinitions = new Set<string>();
  const addedDefinitions = new Map<string, string>();

  for (const change of changes.filter((entry) => entry.record === "definition")) {
    let existing;
    if (change.operation !== "add") {
      const { entityId, definitionId, revision } = change.target;
      existing = definitions.get(entityId);
      if (changedDefinitions.has(entityId)) throw new KnowledgeWriteError(400, "Stage only one change per definition.");
      changedDefinitions.add(entityId);
      if (!existing || existing.definitionId !== definitionId || existing.revision !== revision) {
        throw new KnowledgeWriteError(409, "A definition in the draft changed or was removed from the framework.");
      }
      if (change.operation === "remove") {
        definitions.delete(entityId);
        continue;
      }
      if (existing.sourceFramework) throw new KnowledgeWriteError(422, "Edit this definition in its source framework.");
    }

    const saved = await writeDefinition(client, {
      ...change.definition, domainId: graph.domain.id,
      ...(change.operation === "add" ? { entityKind: change.entityKind }
        : { definitionId: change.target.definitionId, expectedRevision: change.target.revision }),
    }, change.attribution);
    definitions.set(saved.entityId, {
      entityId: saved.entityId, definitionId: saved.definitionId, revision: saved.revision,
      role: saved.scientificStatus === "retired" ? "references" : existing?.role ?? "adopts",
    });
    if (change.operation === "add" && change.draftId) {
      if (addedDefinitions.has(change.draftId)) throw new KnowledgeWriteError(400, "Each staged definition needs its own draft ID.");
      addedDefinitions.set(change.draftId, saved.entityId);
    }
  }

  const claims = new Map(membership.claims.map((member) => [member.claimId, member]));
  const changedClaims = new Set<string>();
  for (const change of changes.filter((entry) => entry.record === "claim")) {
    let existing;
    if (change.operation !== "add") {
      const { claimId, revision } = change.target;
      existing = claims.get(claimId);
      if (changedClaims.has(claimId)) throw new KnowledgeWriteError(400, "Stage only one change per claim.");
      changedClaims.add(claimId);
      if (!existing || existing.revision !== revision) {
        throw new KnowledgeWriteError(409, "A claim in the draft changed or was removed from the framework.");
      }
      if (change.operation === "remove") {
        claims.delete(claimId);
        continue;
      }
      if (existing.sourceFramework) throw new KnowledgeWriteError(422, "Edit this claim in its source framework.");
    }

    const participants = change.participants.map(({ entityId, draftDefinitionId, role }) => {
      const resolved = draftDefinitionId ? addedDefinitions.get(draftDefinitionId) : entityId;
      if (!resolved || !definitions.has(resolved)) {
        throw new KnowledgeWriteError(422, "Every staged claim participant must be a definition in the resulting framework.");
      }
      return { entityId: resolved, role };
    });
    const saved = await writeClaim(client, {
      ...change.claim, domainId: graph.domain.id, participants,
      ...(change.operation === "edit" && { claimId: change.target.claimId, expectedRevision: change.target.revision }),
    }, change.attribution);
    claims.set(saved.claimId, { claimId: saved.claimId, revision: saved.revision, role: existing?.role ?? "proposes" });
  }

  if (graph.claimEntities.some(({ claimId, entityId }) => !changedClaims.has(claimId) && !definitions.has(entityId))) {
    throw new KnowledgeWriteError(422, "Update or remove claims that still use a definition staged for removal.");
  }
  return updateMembership(client, {
    ...membership, definitions: [...definitions.values()], claims: [...claims.values()],
    claimLinks: membership.claimLinks.filter(({ fromClaimId, toClaimId }) => claims.has(fromClaimId) && claims.has(toClaimId)),
  }, provenance);
}
