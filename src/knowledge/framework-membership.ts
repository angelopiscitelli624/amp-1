import type { Entity, Graph } from "./graph-types";

function sourceMembership(source: Entity["sourceFramework"]) {
  return source ? { sourceFramework: { domainId: source.domainId, frameworkId: source.frameworkId, revision: source.revision } } : {};
}

export function frameworkMembership(graph: Graph) {
  return {
    frameworkId: graph.framework.id,
    expectedRevision: graph.framework.revision,
    definitions: graph.entities.map(({ id, definition, membershipRole, sourceFramework }) => ({
      entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole, ...sourceMembership(sourceFramework),
    })),
    claims: graph.claims.map(({ id, revision, membershipRole, sourceFramework }) => ({
      claimId: id, revision, role: membershipRole, ...sourceMembership(sourceFramework),
    })),
    claimLinks: graph.claimLinks.map(({ fromClaimId, toClaimId, kind }) => ({ fromClaimId, toClaimId, kind })),
  };
}
