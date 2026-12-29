import "server-only";

import type { PoolClient } from "pg";
import { claimContextRoles } from "./ontology-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, list, string, uuid } from "./write-input";

export function readClaimContexts(input: Record<string, unknown>) {
  if (!("claimContexts" in input)) return undefined;
  return list(input, "claimContexts", (entry) => {
    checkFields(entry, ["claimId", "entityId", "role", "scope"], "Claim context");
    return { claimId: uuid(entry, "claimId"), entityId: uuid(entry, "entityId"),
      role: choice(entry, "role", claimContextRoles), scope: string(entry, "scope") };
  });
}

export async function writeClaimContexts(
  client: PoolClient, composition: [string, string, number],
  contexts: NonNullable<ReturnType<typeof readClaimContexts>>, provenance: Provenance,
) {
  await client.query(
    `insert into scientific_knowledge.framework_claim_contexts
       (domain_id, framework_id, framework_revision, claim_id, entity_id, role, scope, author, source, rationale)
     select $1, $2, $3, context."claimId", context."entityId", context.role, context.scope, $5, $6, $7
     from jsonb_to_recordset($4) as context("claimId" uuid, "entityId" uuid, role text, scope text)`,
    [...composition, JSON.stringify(contexts), provenance.author, provenance.source, provenance.rationale],
  );
}

export async function copyClaimContexts(client: PoolClient, composition: [string, string, number], previousRevision: number) {
  await client.query(
    `insert into scientific_knowledge.framework_claim_contexts
       (domain_id, framework_id, framework_revision, claim_id, entity_id, role, scope, author, source, rationale, created_at)
     select context.domain_id, context.framework_id, $3, context.claim_id, context.entity_id,
            context.role, context.scope, context.author, context.source, context.rationale, context.created_at
     from scientific_knowledge.framework_claim_contexts as context
     join scientific_knowledge.framework_claims as prior_claim
       using (domain_id, framework_id, framework_revision, claim_id)
     join scientific_knowledge.framework_definitions as prior_target
       using (domain_id, framework_id, framework_revision, entity_id)
     join scientific_knowledge.framework_claims as next_claim
       on (next_claim.domain_id, next_claim.framework_id, next_claim.framework_revision,
           next_claim.claim_id, next_claim.claim_revision) =
          (prior_claim.domain_id, prior_claim.framework_id, $3, prior_claim.claim_id, prior_claim.claim_revision)
       and (next_claim.source_domain_id, next_claim.source_framework_id, next_claim.source_framework_revision)
           is not distinct from (prior_claim.source_domain_id, prior_claim.source_framework_id, prior_claim.source_framework_revision)
     join scientific_knowledge.framework_definitions as next_target
       on (next_target.domain_id, next_target.framework_id, next_target.framework_revision,
           next_target.entity_id, next_target.definition_id, next_target.definition_revision) =
          (prior_target.domain_id, prior_target.framework_id, $3,
           prior_target.entity_id, prior_target.definition_id, prior_target.definition_revision)
       and (next_target.source_domain_id, next_target.source_framework_id, next_target.source_framework_revision)
           is not distinct from (prior_target.source_domain_id, prior_target.source_framework_id, prior_target.source_framework_revision)
     where (context.domain_id, context.framework_id, context.framework_revision) = ($1, $2, $4)`,
    [...composition, previousRevision],
  );
}
