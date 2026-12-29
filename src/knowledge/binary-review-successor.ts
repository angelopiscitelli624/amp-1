import "server-only";

import type { PoolClient } from "pg";
import { getBinaryAcquisitionReview } from "./binary-acquisition-review";
import { compareCompiledBinaryReleases, compileBinaryRelease } from "./binary-model-comparison";
import { getMeasurementObservation } from "./measurement-records";
import type { EntityDefinitionReference } from "./ontology-types";
import { getRelease, publishRelease } from "./releases";
import type { ScientificRelease } from "./release-types";
import { copyClaimContexts } from "./write-claim-contexts";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, object, uuid } from "./write-input";
import { copyEntityRelationships } from "./write-ontology";
import { insertFrameworkRevision, nextRevision, sealFramework } from "./write-records";

type Reader = Pick<PoolClient, "query">;

export async function getReviewSuccessorId(client: Reader, finalEvidenceId: string) {
  const { rows } = await client.query<{ releaseId: string }>(
    `select release_id as "releaseId" from scientific_knowledge.binary_review_successors where final_evidence_id = $1`,
    [finalEvidenceId],
  );
  return rows[0]?.releaseId;
}

export async function loadReviewSuccessor(client: Reader, finalEvidenceId: string) {
  const review = await getBinaryAcquisitionReview(client, finalEvidenceId);
  if (!review) throw new KnowledgeWriteError(404, "A saved research review is required.");
  const [parent, successorId] = await Promise.all([
    getRelease(client, review.proposal.parentReleaseId),
    getReviewSuccessorId(client, finalEvidenceId),
  ]);
  return {
    review,
    parent,
    successor: successorId ? await getRelease(client, successorId) : undefined,
    evidenceIds: review.evidenceAssessments.map(({ evidenceId }) => evidenceId),
  };
}

export async function copyParentComposition(
  client: PoolClient, parent: ScientificRelease, provenance: Provenance, addedDefinition?: EntityDefinitionReference,
) {
  const { domainId, frameworkId, frameworkRevision } = parent;
  const { rows } = await client.query<{ revision: number }>(
    `select revision from scientific_knowledge.framework_revisions
     where (domain_id, framework_id) = ($1, $2) and sealed_at is not null order by revision desc limit 1`,
    [domainId, frameworkId],
  );
  const latest = rows[0].revision;
  const version = nextRevision(latest, latest);
  await insertFrameworkRevision(client, domainId, frameworkId, version, parent.snapshot.framework.name, provenance);
  const pins = [domainId, frameworkId, frameworkRevision, version];
  await client.query(
    `insert into scientific_knowledge.framework_definitions
       (domain_id, framework_id, framework_revision, entity_id, definition_id, definition_revision, role,
        source_domain_id, source_framework_id, source_framework_revision)
     select domain_id, framework_id, $4, entity_id, definition_id, definition_revision, role,
            source_domain_id, source_framework_id, source_framework_revision
     from scientific_knowledge.framework_definitions where (domain_id, framework_id, framework_revision) = ($1, $2, $3)`,
    pins,
  );
  if (addedDefinition) {
    await client.query(
      `insert into scientific_knowledge.framework_definitions
         (domain_id, framework_id, framework_revision, entity_id, definition_id, definition_revision, role)
       values ($1, $2, $3, $4, $5, $6, 'adopts')`,
      [domainId, frameworkId, version, addedDefinition.entityId, addedDefinition.definitionId, addedDefinition.revision],
    );
  }
  await client.query(
    `insert into scientific_knowledge.framework_claims
       (domain_id, framework_id, framework_revision, claim_id, claim_revision, role,
        source_domain_id, source_framework_id, source_framework_revision)
     select domain_id, framework_id, $4, claim_id, claim_revision, role,
            source_domain_id, source_framework_id, source_framework_revision
     from scientific_knowledge.framework_claims where (domain_id, framework_id, framework_revision) = ($1, $2, $3)`,
    pins,
  );
  await client.query(
    `insert into scientific_knowledge.framework_claim_links
       (domain_id, framework_id, framework_revision, from_claim_id, to_claim_id, kind, author, source, rationale, created_at)
     select domain_id, framework_id, $4, from_claim_id, to_claim_id, kind, author, source, rationale, created_at
     from scientific_knowledge.framework_claim_links where (domain_id, framework_id, framework_revision) = ($1, $2, $3)`,
    pins,
  );
  await copyEntityRelationships(client, [domainId, frameworkId, version], frameworkRevision);
  await copyClaimContexts(client, [domainId, frameworkId, version], frameworkRevision);
  await sealFramework(client, domainId, frameworkId, version);
  return version;
}

export async function publishReviewSuccessor(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const finalEvidenceId = uuid(input, "finalEvidenceId");
  const binaryFactorGraph = object(input.binaryFactorGraph);
  const { parent, successor, evidenceIds } = await loadReviewSuccessor(client, finalEvidenceId);
  if (successor) throw new KnowledgeWriteError(409, "A successor release has already been published for this review.");

  const revision = await copyParentComposition(client, parent, provenance);
  const release = await publishRelease(client, {
    domain: parent.snapshot.domain.slug, framework: parent.snapshot.framework.slug, revision, title: input.title, binaryFactorGraph,
  }, provenance);
  const evidence = await Promise.all(evidenceIds.map((id) => getMeasurementObservation(client, id)));
  // Publication and its review link commit only if the exact pinned comparison can run.
  compareCompiledBinaryReleases(compileBinaryRelease(release), compileBinaryRelease(parent), evidence);
  await client.query(
    `insert into scientific_knowledge.binary_review_successors (final_evidence_id, release_id) values ($1, $2)`,
    [finalEvidenceId, release.id],
  );
  return release;
}
