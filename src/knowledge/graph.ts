import "server-only";

import { Pool, type PoolClient } from "pg";
import type { Graph } from "./graph-types";

let pool: Pool | undefined;

export function knowledgeReader(databaseUrl: string) {
  if (!pool) {
    pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 3_000,
      statement_timeout: 5_000,
      max: 5,
      onConnect: async (client) => {
        await client.query("set default_transaction_read_only = on");
      },
    });
    pool.on("error", () => {
      console.error("An idle knowledge database connection was lost.");
    });
  }
  return pool;
}

export function readKnowledgeGraph(databaseUrl: string, domain: string, framework: string, revision: number | null) {
  return queryKnowledgeGraph(knowledgeReader(databaseUrl), domain, framework, revision);
}

export async function queryKnowledgeGraph(
  client: Pick<PoolClient, "query">,
  domain: string,
  framework: string,
  revision: number | null,
) {
  const result = await client.query<{ graph: Graph }>(
      `
      with selected as (
        select revisions.*, domains.slug as domain_slug, domains.name as domain_name,
               frameworks.slug as framework_slug,
               case when domains.created_at is not null then jsonb_build_object(
                 'author', domains.author, 'source', domains.source,
                 'rationale', domains.rationale, 'createdAt', domains.created_at
               ) end as domain_provenance
        from scientific_knowledge.domains
        join scientific_knowledge.frameworks on frameworks.domain_id = domains.id
        join scientific_knowledge.framework_revisions as revisions
          on (revisions.domain_id, revisions.framework_id) = (domains.id, frameworks.id)
        where domains.slug = $1
          and frameworks.slug = $2
          and revisions.sealed_at is not null
          and ($3::integer is null or revisions.revision = $3)
        order by revisions.revision desc
        limit 1
      ), entity_nodes as (
        select membership.entity_id, entities.kind, membership.role, revisions.definition_id,
               revisions.revision, revisions.label, revisions.description, revisions.author,
               revisions.source, revisions.rationale, revisions.created_at, revisions.scientific_status,
               revisions.hypothesis, revisions.evidence_details,
               scientific_knowledge.framework_source_reference(
                 membership.source_domain_id, membership.source_framework_id, membership.source_framework_revision
               ) as source_framework,
               scientific_knowledge.definition_evidence_record(
                 revisions.observation_evidence_id, revisions.measurement_observation_id, revisions.dataset_evidence_id
               ) as evidence_record,
               scientific_knowledge.definition_artifact_record(
                 revisions.structural_model_id, revisions.structural_model_revision,
                 revisions.binary_model_release_id, revisions.scientific_release_id
               ) as artifact_record
        from selected
        join scientific_knowledge.framework_definitions as membership
          on (membership.domain_id, membership.framework_id, membership.framework_revision) =
             (selected.domain_id, selected.framework_id, selected.revision)
        join scientific_knowledge.entities
          on (entities.domain_id, entities.id) = (membership.entity_domain_id, membership.entity_id)
        join scientific_knowledge.definition_revisions as revisions
          on (revisions.domain_id, revisions.entity_id, revisions.definition_id, revisions.revision) =
                (membership.entity_domain_id, membership.entity_id, membership.definition_id, membership.definition_revision)
      ), claim_nodes as (
        select claims.*, membership.role, membership.source_framework_id,
               scientific_knowledge.framework_source_reference(
                 membership.source_domain_id, membership.source_framework_id, membership.source_framework_revision
               ) as source_framework
        from selected
        join scientific_knowledge.framework_claims as membership
          on (membership.domain_id, membership.framework_id, membership.framework_revision) =
             (selected.domain_id, selected.framework_id, selected.revision)
        join scientific_knowledge.claim_revisions as claims
          on (claims.domain_id, claims.claim_id, claims.revision) =
             (membership.claim_domain_id, membership.claim_id, membership.claim_revision)
      ), claim_contexts as (
        select jsonb_agg(jsonb_build_object(
          'claimId', context.claim_id, 'claimRevision', claim.revision,
          'target', jsonb_build_object('entityId', target.entity_id, 'definitionId', target.definition_id,
            'revision', target.revision, 'kind', target.kind),
          'role', context.role, 'scope', context.scope,
          'provenance', jsonb_build_object(
            'author', context.author, 'source', context.source, 'rationale', context.rationale, 'createdAt', context.created_at
          )
        ) order by context.claim_id, context.entity_id, context.role) as contexts
        from selected
        join scientific_knowledge.framework_claim_contexts as context
          on (context.domain_id, context.framework_id, context.framework_revision) =
             (selected.domain_id, selected.framework_id, selected.revision)
        join claim_nodes as claim on claim.claim_id = context.claim_id
        join entity_nodes as target on target.entity_id = context.entity_id
      ), entity_relationships as (
        select jsonb_agg(jsonb_build_object(
          'fromEntityId', link.from_entity_id,
          'target', jsonb_build_object(
            'entityId', target.entity_id, 'kind', entity.kind, 'label', definition.label,
            'definitionId', target.definition_id, 'definitionRevision', target.definition_revision,
            'domainId', target.domain_id, 'domainSlug', domain.slug, 'frameworkId', target.framework_id,
            'frameworkSlug', framework.slug, 'frameworkRevision', target.framework_revision
          ) || jsonb_strip_nulls(jsonb_build_object('sourceFramework', scientific_knowledge.framework_source_reference(
            target.source_domain_id, target.source_framework_id, target.source_framework_revision
          ))),
          'kind', link.kind, 'scientificRole', link.scientific_role, 'status', link.status,
          'scope', link.scope, 'correspondence', link.correspondence, 'directed', link.kind <> 'associated_with',
          'provenance', jsonb_build_object(
            'author', link.author, 'source', link.source, 'rationale', link.rationale, 'createdAt', link.created_at
          )
        ) order by link.from_entity_id, target.domain_id, target.framework_id, target.framework_revision,
                   target.entity_id, link.kind) as links
        from selected
        join scientific_knowledge.framework_entity_relationships as link
          on (link.domain_id, link.framework_id, link.framework_revision) =
             (selected.domain_id, selected.framework_id, selected.revision)
        join scientific_knowledge.framework_definitions as target
          on (target.domain_id, target.framework_id, target.framework_revision, target.entity_id) =
             (link.to_domain_id, link.to_framework_id, link.to_framework_revision, link.to_entity_id)
        join scientific_knowledge.entities as entity on entity.id = target.entity_id
        join scientific_knowledge.definition_revisions as definition
          on (definition.domain_id, definition.entity_id, definition.definition_id, definition.revision) =
             (target.entity_domain_id, target.entity_id, target.definition_id, target.definition_revision)
        join scientific_knowledge.domains as domain on domain.id = target.domain_id
        join scientific_knowledge.frameworks as framework on framework.id = target.framework_id
      )
      select jsonb_build_object(
        'domain', jsonb_build_object(
          'id', domain_id, 'slug', domain_slug, 'name', domain_name, 'provenance', domain_provenance
        ),
        'framework', jsonb_build_object(
          'id', framework_id, 'slug', framework_slug, 'revision', revision, 'name', name,
          'provenance', jsonb_build_object(
            'author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at
          )
        ),
        'entities', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', entity_id, 'kind', kind, 'membershipRole', role,
            'definition', jsonb_build_object(
              'id', definition_id, 'revision', revision, 'label', label, 'description', description,
              'provenance', jsonb_build_object(
                'author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at
              )
            ) || jsonb_strip_nulls(jsonb_build_object(
              'scientificStatus', scientific_status,
              'artifactRecord', artifact_record,
              'evidenceRecord', evidence_record,
              'hypothesis', hypothesis,
              'evidenceDetails', evidence_details
            ))
          ) || jsonb_strip_nulls(jsonb_build_object('sourceFramework', source_framework)) order by label, entity_id)
          from entity_nodes
        ), '[]'::jsonb),
        'claims', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', claim_id, 'revision', revision, 'proposition', proposition, 'scope', scope,
            'status', status, 'membershipRole', role,
            'provenance', jsonb_build_object(
              'author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at
            ) || jsonb_strip_nulls(jsonb_build_object('contributorId', contributor_id))
          ) || jsonb_strip_nulls(jsonb_build_object('sourceFramework', source_framework)) order by proposition, claim_id)
          from claim_nodes
        ), '[]'::jsonb),
        'claimEntities', coalesce((
          select jsonb_agg(jsonb_build_object(
            'claimId', participation.claim_id, 'claimRevision', participation.claim_revision,
            'entityId', participation.entity_id, 'role', participation.role
          ) order by participation.claim_id, participation.entity_id)
          from claim_nodes
          join scientific_knowledge.claim_entities as participation
            on (participation.domain_id, participation.claim_id, participation.claim_revision) =
               (claim_nodes.domain_id, claim_nodes.claim_id, claim_nodes.revision)
          where claim_nodes.source_framework_id is null
        ), '[]'::jsonb),
        'claimLinks', coalesce((
          select jsonb_agg(jsonb_build_object(
            'fromClaimId', from_claim_id, 'fromClaimRevision', source_claim.revision,
            'toClaimId', to_claim_id, 'toClaimRevision', target_claim.revision,
            'kind', links.kind, 'directed', links.kind <> 'contradicts',
            'provenance', jsonb_build_object(
              'author', links.author, 'source', links.source,
              'rationale', links.rationale, 'createdAt', links.created_at
            )
          ) order by from_claim_id, to_claim_id, links.kind)
          from scientific_knowledge.framework_claim_links as links
          join claim_nodes as source_claim on source_claim.claim_id = links.from_claim_id
          join claim_nodes as target_claim on target_claim.claim_id = links.to_claim_id
          where (links.domain_id, links.framework_id, links.framework_revision) =
                (selected.domain_id, selected.framework_id, selected.revision)
        ), '[]'::jsonb)
      ) || case when links is null then '{}'::jsonb else jsonb_build_object('entityRelationships', links) end
        || case when contexts is null then '{}'::jsonb else jsonb_build_object('claimContexts', contexts) end as graph
      from selected cross join entity_relationships cross join claim_contexts
      `,
      [domain, framework, revision],
  );
  return result.rows[0]?.graph ?? null;
}
