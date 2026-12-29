import "server-only";

import type { PoolClient } from "pg";
import { getComparisonDecision } from "./binary-intervention-study";
import type { Contributor } from "./contributor-permissions";
import { getRelease, listReleases, type releaseScope } from "./releases";
import type { ReleaseSummary } from "./release-types";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;

type SupportingDecision = { decisionEvidenceId: string | null; interventionStudyId?: string; researchReviewId?: string };
export type ActiveRelease = SupportingDecision & { releaseId: string };
export type ReleaseDecision = {
  decisionEvidenceId: string;
  reviewEvidenceId: string;
  decision: "adopt-successor" | "retain-parent";
  releaseId: string;
  rationale: string;
  applied: boolean;
};

export type InterventionReleaseDecision = Pick<ReleaseDecision, "decision" | "releaseId" | "rationale" | "applied"> & {
  interventionStudyId: string;
  frameworkId: string;
};

export type ReleaseActivation = SupportingDecision & {
  id: string;
  releaseId: string;
  decision: ReleaseDecision["decision"];
  appliedBy: string;
  contributorId?: string;
  authorizationRole?: Contributor["role"];
  appliedAt: string;
  restoration: { fromActivationId: string; source: string; rationale: string } | null;
};

export type ReleaseListing = {
  releases: ReleaseSummary[];
  active: ActiveRelease | null;
  activations: ReleaseActivation[];
};

export async function readReleaseDecision(client: Reader, decisionEvidenceId: string) {
  const { rows } = await client.query<ReleaseDecision>(
    `select d.test_final_evidence_id as "decisionEvidenceId", d.review_final_evidence_id as "reviewEvidenceId",
       d.decision, case when d.decision = 'adopt-successor' then s.release_id else r.parent_release_id end as "releaseId",
       d.rationale, a.decision_evidence_id is not null as applied
     from scientific_knowledge.binary_successor_decisions d
     join scientific_knowledge.binary_review_successors s on s.final_evidence_id = d.review_final_evidence_id
     join scientific_knowledge.binary_acquisition_reviews r on r.final_evidence_id = s.final_evidence_id
     left join scientific_knowledge.release_activations a
       on a.decision_evidence_id = d.test_final_evidence_id and a.restored_from_id is null
     where d.test_final_evidence_id = $1 and d.decision in ('adopt-successor', 'retain-parent')`,
    [decisionEvidenceId],
  );
  return rows[0] ?? null;
}

export async function readInterventionReleaseDecision(client: Reader, studyId: string): Promise<InterventionReleaseDecision | null> {
  const saved = await getComparisonDecision(client, studyId);
  if (!saved || saved.decision === "request-more-evidence" || saved.selectedReleaseId === null) return null;
  const { rows } = await client.query<{ frameworkId: string; applied: boolean }>(
    `select r.framework_id as "frameworkId", exists (
       select 1 from scientific_knowledge.release_activations a
       where a.intervention_study_id = $1 and a.restored_from_id is null
     ) as applied from scientific_knowledge.releases r where r.id = $2`,
    [studyId, saved.selectedReleaseId],
  );
  return { interventionStudyId: studyId, releaseId: saved.selectedReleaseId, decision: saved.decision,
    rationale: saved.provenance.rationale, ...rows[0] };
}

export async function listReleasesWithActive(client: Reader, scope: ReturnType<typeof releaseScope>): Promise<ReleaseListing> {
  const releases = await listReleases(client, scope);
  if (!releases.length) return { releases, active: null, activations: [] };
  const { rows } = await client.query<(Omit<ReleaseActivation, "appliedAt" | "interventionStudyId" | "researchReviewId" | "contributorId" | "authorizationRole"> &
    { appliedAt: Date; interventionStudyId: string | null; researchReviewId: string | null;
      contributorId: string | null; authorizationRole: Contributor["role"] | null }) |
    { id: null; releaseId: string; decisionEvidenceId: null; interventionStudyId: null; researchReviewId: null }>(
    `select id, "releaseId", "decisionEvidenceId", "interventionStudyId", "researchReviewId", decision, "appliedBy", "appliedAt",
         restoration, "contributorId", "authorizationRole" from (
       select a.id, a.release_id as "releaseId", a.decision_evidence_id as "decisionEvidenceId",
         a.intervention_study_id as "interventionStudyId", a.research_review_id as "researchReviewId",
         coalesce(d.decision, i.decision, research.decision) as decision,
         a.author as "appliedBy", a.applied_at as "appliedAt", a.activation_number as priority,
         a.contributor_id as "contributorId", a.authorization_role as "authorizationRole",
         case when a.restored_from_id is not null then jsonb_build_object(
           'fromActivationId', a.restored_from_id, 'source', a.restore_source, 'rationale', a.restore_rationale
         ) end as restoration
       from scientific_knowledge.release_activations a
       left join scientific_knowledge.binary_successor_decisions d on d.test_final_evidence_id = a.decision_evidence_id
       left join scientific_knowledge.binary_intervention_decisions i on i.study_id = a.intervention_study_id
       left join scientific_knowledge.research_revision_decisions research on research.review_id = a.research_review_id
       where a.framework_id = $1 and a.release_id = any($2::uuid[])
       union all
       (select null, r.id, null, null, null, null, null, null, 0, null, null, null
        from scientific_knowledge.releases r
        where r.id = any($2::uuid[])
          and not exists (select 1 from scientific_knowledge.binary_review_successors s where s.release_id = r.id)
          and not exists (select 1 from scientific_knowledge.binary_intervention_successors s where s.release_id = r.id)
          and not exists (select 1 from scientific_knowledge.research_revision_candidates c where c.release_id = r.id)
        order by r.version desc limit 1)
     ) choices order by priority desc`,
    [releases[0].frameworkId, releases.map(({ id }) => id)],
  );
  const first = rows[0];
  return {
    releases,
    active: first ? { releaseId: first.releaseId, decisionEvidenceId: first.decisionEvidenceId,
      ...(first.interventionStudyId && { interventionStudyId: first.interventionStudyId }),
      ...(first.researchReviewId && { researchReviewId: first.researchReviewId }) } : null,
    activations: rows.flatMap((row) => {
      if (row.id === null) return [];
      const { interventionStudyId, researchReviewId, appliedAt, contributorId, authorizationRole, ...entry } = row;
      return [{ ...entry, ...(interventionStudyId && { interventionStudyId }),
        ...(researchReviewId && { researchReviewId }), ...(contributorId && { contributorId }),
        ...(authorizationRole && { authorizationRole }), appliedAt: appliedAt.toISOString() }];
    }),
  };
}

export function lockReleaseActivations(client: Reader, frameworkId: string) {
  return client.query("select pg_advisory_xact_lock(hashtextextended('knowledge-release-activation:' || $1, 0))", [frameworkId]);
}

export async function recordReleaseActivation(
  client: Reader, release: ReleaseSummary, decision: SupportingDecision, author: string,
) {
  const { decisionEvidenceId, interventionStudyId, researchReviewId } = decision;
  const column = researchReviewId ? "research_review_id" : interventionStudyId ? "intervention_study_id" : "decision_evidence_id";
  await lockReleaseActivations(client, release.frameworkId);
  const { rows: [activation] } = await client.query<{ id: string }>(
    `insert into scientific_knowledge.release_activations
       (decision_evidence_id, domain_id, framework_id, release_id, release_version, activation_number, author, intervention_study_id, research_review_id)
     select $1, $2, $3, $4, $5, coalesce(max(activation_number), 0) + 1, $6, $7, $8
     from scientific_knowledge.release_activations where framework_id = $3
     on conflict (${column}) where restored_from_id is null do nothing returning id`,
    [decisionEvidenceId, release.domainId, release.frameworkId, release.id, release.version, author,
      interventionStudyId ?? null, researchReviewId ?? null],
  );
  return activation;
}

export async function applyReleaseDecision(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const intervention = "interventionStudyId" in input;
  if (intervention && "decisionEvidenceId" in input) throw new KnowledgeWriteError(400, "Specify one saved decision.");
  const id = uuid(input, intervention ? "interventionStudyId" : "decisionEvidenceId");
  const decision = intervention ? await readInterventionReleaseDecision(client, id) : await readReleaseDecision(client, id);
  if (!decision) throw new KnowledgeWriteError(422, "A saved adopt or retain decision is required.");
  const release = await getRelease(client, decision.releaseId);
  await recordReleaseActivation(client, release, intervention
    ? { decisionEvidenceId: null, interventionStudyId: id } : { decisionEvidenceId: id }, provenance.author);
  return listReleasesWithActive(client, { domain: release.snapshot.domain.slug, framework: release.snapshot.framework.slug });
}

export async function restoreActiveRelease(client: PoolClient, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
  const fromActivationId = uuid(input, "fromActivationId");
  const expectedActivationId = uuid(input, "expectedActivationId");
  const { rows } = await client.query<{ releaseId: string; decisionEvidenceId: string | null;
    interventionStudyId: string | null; researchReviewId: string | null }>(
    `select release_id as "releaseId", decision_evidence_id as "decisionEvidenceId", intervention_study_id as "interventionStudyId",
       research_review_id as "researchReviewId"
     from scientific_knowledge.release_activations where id = $1`, [fromActivationId],
  );
  const previous = rows[0];
  if (!previous) throw new KnowledgeWriteError(404, "The release history entry was not found.");
  const release = await getRelease(client, previous.releaseId);
  const scope = { domain: release.snapshot.domain.slug, framework: release.snapshot.framework.slug };
  await lockReleaseActivations(client, release.frameworkId);
  const current = await listReleasesWithActive(client, scope);
  if (current.activations[0]?.id !== expectedActivationId) {
    throw new KnowledgeWriteError(409, "The active release changed. Review the updated history before restoring a release.");
  }
  if (current.active?.releaseId === release.id) {
    throw new KnowledgeWriteError(422, "This release is already active.");
  }
  await client.query(
    `insert into scientific_knowledge.release_activations
       (decision_evidence_id, domain_id, framework_id, release_id, release_version, activation_number, author,
        restored_from_id, restore_source, restore_rationale, intervention_study_id, research_review_id, contributor_id, authorization_role)
     select $1, $2, $3, $4, $5, max(activation_number) + 1, $6, $7, $8, $9, $10, $11, $12, $13
     from scientific_knowledge.release_activations where framework_id = $3`,
    [previous.decisionEvidenceId, release.domainId, release.frameworkId, release.id, release.version, provenance.author,
      fromActivationId, provenance.source, provenance.rationale, previous.interventionStudyId, previous.researchReviewId,
      principal.id, principal.role],
  );
  return listReleasesWithActive(client, scope);
}
