import "server-only";

import type { PoolClient } from "pg";
import { readBinaryAcquisitionHistory } from "./binary-follow-up";
import type { Provenance } from "./graph-types";
import { choice, KnowledgeWriteError, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type History = Awaited<ReturnType<typeof readBinaryAcquisitionHistory>>;
const decisions = ["adopt-successor", "retain-parent", "request-more-evidence"] as const;

export type BinarySuccessorDecision = {
  finalEvidenceId: string;
  reviewEvidenceId: string;
  decision: typeof decisions[number];
  provenance: Provenance;
};

const decisionFields = `test_final_evidence_id as "finalEvidenceId", review_final_evidence_id as "reviewEvidenceId",
  decision, jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance`;

export async function readCompletedSuccessorTest(client: Reader, history: History) {
  if (!history.stopping.stopped) return null;
  const { numerator, denominator } = history.releases;
  const { rows } = await client.query<{
    reviewEvidenceId: string; parentReleaseId: string; successorReleaseId: string; baselineEvidenceIds: string[];
  }>(
    `select r.final_evidence_id as "reviewEvidenceId", r.parent_release_id as "parentReleaseId",
       s.release_id as "successorReleaseId",
       array(select assessment->>'evidenceId' from jsonb_array_elements(r.evidence_assessments) as assessment) as "baselineEvidenceIds"
     from scientific_knowledge.binary_review_successors s
     join scientific_knowledge.binary_acquisition_reviews r on r.final_evidence_id = s.final_evidence_id
     where s.release_id = any($1::uuid[]) and r.parent_release_id = any($1::uuid[])`,
    [[numerator.id, denominator.id]],
  );
  const origin = rows[0];
  if (!origin) return null;

  const pinned = new Set(origin.baselineEvidenceIds);
  // A decision refers to the review's test, whose only new pins come from recorded rounds for this pair.
  for (const round of history.rounds) {
    if (round.conditioningEvidenceIds.length !== pinned.size ||
        !round.conditioningEvidenceIds.every((id) => pinned.has(id))) return null;
    pinned.add(round.evidence.id);
  }
  const saved = await client.query<BinarySuccessorDecision>(
    `select ${decisionFields} from scientific_knowledge.binary_successor_decisions where test_final_evidence_id = $1`,
    [history.finalEvidenceId],
  );
  return {
    reviewEvidenceId: origin.reviewEvidenceId, parentReleaseId: origin.parentReleaseId,
    successorReleaseId: origin.successorReleaseId, decision: saved.rows[0] ?? null,
  };
}

export async function recordBinarySuccessorDecision(
  client: PoolClient, input: Record<string, unknown>, provenance: Omit<Provenance, "createdAt">,
) {
  const finalEvidenceId = uuid(input, "finalEvidenceId");
  const decision = choice(input, "decision", decisions);
  const test = await readCompletedSuccessorTest(client, await readBinaryAcquisitionHistory(client, finalEvidenceId));
  if (!test) throw new KnowledgeWriteError(422, "A decision requires a completed successor test using the research review’s pinned evidence.");
  const { rows } = await client.query<BinarySuccessorDecision>(
    `insert into scientific_knowledge.binary_successor_decisions
       (test_final_evidence_id, review_final_evidence_id, decision, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (test_final_evidence_id) do nothing
     returning ${decisionFields}`,
    [finalEvidenceId, test.reviewEvidenceId, decision, provenance.author, provenance.source, provenance.rationale],
  );
  if (!rows[0]) throw new KnowledgeWriteError(409, "A decision is already recorded for this successor test.");
  return rows[0];
}
