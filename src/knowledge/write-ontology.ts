import "server-only";

import type { PoolClient } from "pg";
import {
  correspondenceKinds, entityRelationshipKinds, entityRelationshipRoles, entityRelationshipStatuses,
} from "./ontology-types";
import type { Provenance } from "./write-handler";
import { choice, list, object, revision, string, uuid } from "./write-input";

export function readEntityRelationships(input: Record<string, unknown>) {
  if (!("entityRelationships" in input)) return undefined;
  return list(input, "entityRelationships", (entry) => {
    const target = "targetFramework" in entry ? object(entry.targetFramework) : undefined;
    return {
      fromEntityId: uuid(entry, "fromEntityId"),
      toEntityId: uuid(entry, "toEntityId"),
      toDomainId: target ? uuid(target, "domainId") : null,
      toFrameworkId: target ? uuid(target, "frameworkId") : null,
      toFrameworkRevision: target ? revision(target, "revision") : null,
      kind: choice(entry, "kind", entityRelationshipKinds),
      scientificRole: choice(entry, "scientificRole", entityRelationshipRoles),
      status: choice(entry, "status", entityRelationshipStatuses),
      scope: string(entry, "scope"),
      correspondence: "correspondence" in entry ? choice(entry, "correspondence", correspondenceKinds) : null,
    };
  });
}

const relationshipColumns = `
  domain_id, framework_id, framework_revision, from_entity_id,
  to_domain_id, to_framework_id, to_framework_revision, to_entity_id,
  kind, scientific_role, status, scope, correspondence, author, source, rationale
`;

export async function writeEntityRelationships(
  client: PoolClient, composition: [string, string, number],
  relationships: NonNullable<ReturnType<typeof readEntityRelationships>>, provenance: Provenance,
) {
  await client.query(
    `insert into scientific_knowledge.framework_entity_relationships (${relationshipColumns})
     select $1, $2, $3, link."fromEntityId", coalesce(link."toDomainId", $1::uuid),
            coalesce(link."toFrameworkId", $2::uuid), coalesce(link."toFrameworkRevision", $3::integer),
            link."toEntityId", link.kind, link."scientificRole", link.status, link.scope, link.correspondence,
            $5, $6, $7
     from jsonb_to_recordset($4) as link(
       "fromEntityId" uuid, "toEntityId" uuid, "toDomainId" uuid, "toFrameworkId" uuid, "toFrameworkRevision" integer,
       kind text, "scientificRole" text, status text, scope text, correspondence text
     )`,
    [...composition, JSON.stringify(relationships), provenance.author, provenance.source, provenance.rationale],
  );
}

export async function copyEntityRelationships(
  client: PoolClient, composition: [string, string, number], previousRevision: number,
) {
  await client.query(
    `insert into scientific_knowledge.framework_entity_relationships (${relationshipColumns}, created_at)
     select domain_id, framework_id, $3, from_entity_id, to_domain_id, to_framework_id,
            case when to_framework_id = framework_id then $3 else to_framework_revision end,
            to_entity_id, kind, scientific_role, status, scope, correspondence, author, source, rationale, created_at
     from scientific_knowledge.framework_entity_relationships
     where (domain_id, framework_id, framework_revision) = ($1, $2, $4)
       and from_entity_id in (
         select entity_id from scientific_knowledge.framework_definitions
         where (domain_id, framework_id, framework_revision) = ($1, $2, $3)
       )
       and (to_framework_id <> framework_id or to_entity_id in (
         select entity_id from scientific_knowledge.framework_definitions
         where (domain_id, framework_id, framework_revision) = ($1, $2, $3)
       ))`,
    [...composition, previousRevision],
  );
}
