import "server-only";

import type { PoolClient } from "pg";
import type { Provenance } from "./write-handler";
import { copyClaimContexts, readClaimContexts, writeClaimContexts } from "./write-claim-contexts";
import { checkFields, choice, list, object, revision, uuid } from "./write-input";
import { copyEntityRelationships, readEntityRelationships, writeEntityRelationships } from "./write-ontology";
import { insertFrameworkRevision, nextRevision, sealFramework } from "./write-records";

function sourceFrameworkPin(entry: Record<string, unknown>) {
  const source = "sourceFramework" in entry ? object(entry.sourceFramework) : undefined;
  if (!source) return {};
  checkFields(source, ["domainId", "frameworkId", "revision"], "Source framework");
  return {
    sourceDomainId: uuid(source, "domainId"),
    sourceFrameworkId: uuid(source, "frameworkId"),
    sourceFrameworkRevision: revision(source, "revision"),
  };
}

export async function updateMembership(
  client: PoolClient,
  input: Record<string, unknown>,
  provenance: Provenance,
) {
  const frameworkId = uuid(input, "frameworkId");
  const expected = revision(input, "expectedRevision");
  const entityRelationships = readEntityRelationships(input);
  const claimContexts = readClaimContexts(input);
  const definitions = list(input, "definitions", (entry) => ({
    entityId: uuid(entry, "entityId"),
    definitionId: uuid(entry, "definitionId"),
    revision: revision(entry, "revision"),
    role: choice(entry, "role", ["adopts", "references"]),
    ...sourceFrameworkPin(entry),
  }));
  const claims = list(input, "claims", (entry) => ({
    claimId: uuid(entry, "claimId"),
    revision: revision(entry, "revision"),
    role: choice(entry, "role", ["proposes", "adopts", "references", "alternative"]),
    ...sourceFrameworkPin(entry),
  }));
  const claimLinks = list(input, "claimLinks", (entry) => {
    const kind = choice(entry, "kind", ["supports", "challenges", "contradicts", "derives_from"]);
    const from = uuid(entry, "fromClaimId");
    const to = uuid(entry, "toClaimId");
    return kind === "contradicts" && from > to
      ? { kind, fromClaimId: to, toClaimId: from }
      : { kind, fromClaimId: from, toClaimId: to };
  });

  const previous = await client.query<{ domainId: string; name: string; revision: number }>(
    `select domain_id as "domainId", name, revision from scientific_knowledge.framework_revisions
     where framework_id = $1 and sealed_at is not null order by revision desc limit 1`,
    [frameworkId],
  );
  const base = previous.rows[0];
  const version = nextRevision(base?.revision, expected);
  const { domainId, name } = base;
  await insertFrameworkRevision(client, domainId, frameworkId, version, name, provenance);

  const composition: [string, string, number] = [domainId, frameworkId, version];
  await client.query(
    `insert into scientific_knowledge.framework_definitions
       (domain_id, framework_id, framework_revision, entity_id, definition_id, definition_revision, role,
        source_domain_id, source_framework_id, source_framework_revision)
     select $1, $2, $3, definition."entityId", definition."definitionId", definition.revision, definition.role,
            coalesce(definition."sourceDomainId", prior.source_domain_id),
            coalesce(definition."sourceFrameworkId", prior.source_framework_id),
            coalesce(definition."sourceFrameworkRevision", prior.source_framework_revision)
     from jsonb_to_recordset($4) as definition("entityId" uuid, "definitionId" uuid, revision integer, role text,
       "sourceDomainId" uuid, "sourceFrameworkId" uuid, "sourceFrameworkRevision" integer)
     left join scientific_knowledge.framework_definitions as prior
       on (prior.domain_id, prior.framework_id, prior.framework_revision, prior.entity_id, prior.definition_id, prior.definition_revision) =
          ($1, $2, $5, definition."entityId", definition."definitionId", definition.revision)`,
    [...composition, JSON.stringify(definitions), expected],
  );
  await client.query(
    `insert into scientific_knowledge.framework_claims
       (domain_id, framework_id, framework_revision, claim_id, claim_revision, role,
        source_domain_id, source_framework_id, source_framework_revision)
     select $1, $2, $3, claim."claimId", claim.revision, claim.role,
            coalesce(claim."sourceDomainId", prior.source_domain_id),
            coalesce(claim."sourceFrameworkId", prior.source_framework_id),
            coalesce(claim."sourceFrameworkRevision", prior.source_framework_revision)
     from jsonb_to_recordset($4) as claim("claimId" uuid, revision integer, role text,
       "sourceDomainId" uuid, "sourceFrameworkId" uuid, "sourceFrameworkRevision" integer)
     left join scientific_knowledge.framework_claims as prior
       on (prior.domain_id, prior.framework_id, prior.framework_revision, prior.claim_id, prior.claim_revision) =
          ($1, $2, $5, claim."claimId", claim.revision)`,
    [...composition, JSON.stringify(claims), expected],
  );
  await client.query(
    `insert into scientific_knowledge.framework_claim_links
       (domain_id, framework_id, framework_revision, from_claim_id, to_claim_id, kind,
        author, source, rationale, created_at)
     select $1, $2, $3, link."fromClaimId", link."toClaimId", link.kind,
            coalesce(prior.author, $6), coalesce(prior.source, $7),
            coalesce(prior.rationale, $8), coalesce(prior.created_at, now())
     from jsonb_to_recordset($4) as link("fromClaimId" uuid, "toClaimId" uuid, kind text)
     left join lateral (
       select existing.author, existing.source, existing.rationale, existing.created_at
       from scientific_knowledge.framework_claim_links as existing
       join scientific_knowledge.framework_claims as old_source
         on (old_source.domain_id, old_source.framework_id, old_source.framework_revision, old_source.claim_id) =
            (existing.domain_id, existing.framework_id, existing.framework_revision, existing.from_claim_id)
       join scientific_knowledge.framework_claims as old_target
         on (old_target.domain_id, old_target.framework_id, old_target.framework_revision, old_target.claim_id) =
            (existing.domain_id, existing.framework_id, existing.framework_revision, existing.to_claim_id)
       join scientific_knowledge.framework_claims as new_source
         on (new_source.domain_id, new_source.framework_id, new_source.framework_revision,
             new_source.claim_id, new_source.claim_revision) =
            (old_source.domain_id, old_source.framework_id, $3, old_source.claim_id, old_source.claim_revision)
       join scientific_knowledge.framework_claims as new_target
         on (new_target.domain_id, new_target.framework_id, new_target.framework_revision,
             new_target.claim_id, new_target.claim_revision) =
            (old_target.domain_id, old_target.framework_id, $3, old_target.claim_id, old_target.claim_revision)
       where (existing.domain_id, existing.framework_id, existing.framework_revision,
              existing.from_claim_id, existing.to_claim_id, existing.kind) =
             ($1, $2, $5, link."fromClaimId", link."toClaimId", link.kind)
     ) as prior on true`,
    [...composition, JSON.stringify(claimLinks), expected, provenance.author, provenance.source, provenance.rationale],
  );
  if (entityRelationships === undefined) {
    await copyEntityRelationships(client, composition, expected);
  } else {
    await writeEntityRelationships(client, composition, entityRelationships, provenance);
  }
  if (claimContexts === undefined) {
    await copyClaimContexts(client, composition, expected);
  } else {
    await writeClaimContexts(client, composition, claimContexts, provenance);
  }
  const createdAt = await sealFramework(client, domainId, frameworkId, version);
  return { domainId, frameworkId, revision: version, createdAt, provenance };
}
