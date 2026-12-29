import "server-only";

import type { PoolClient } from "pg";
import { readBinaryAcquisitionHistory } from "./binary-follow-up";
import type { BinaryMeasurementObservation } from "./measurement-types";
import type { Provenance } from "./graph-types";
import { choice, KnowledgeWriteError, list, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type History = Awaited<ReturnType<typeof readBinaryAcquisitionHistory>>;
type Assessment = {
  evidenceId: string;
  quality: "strong" | "limited" | "insufficient";
  notes: string;
};
export type ReviewEvidence = Omit<BinaryMeasurementObservation, "operationalizationId"> & {
  label: string;
  procedure: string;
  round: number | null;
};
export type BinaryAcquisitionReview = {
  finalEvidenceId: string;
  evidenceAssessments: Assessment[];
  findings: string;
  proposal: { parentReleaseId: string; title: string; change: string };
  provenance: Provenance;
};

const reviewFields = `final_evidence_id as "finalEvidenceId", evidence_assessments as "evidenceAssessments", findings,
  jsonb_build_object('parentReleaseId', parent_release_id, 'title', proposal_title, 'change', proposal_change) as proposal,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance`;

export async function getBinaryAcquisitionReview(client: Reader, finalEvidenceId: string) {
  const { rows } = await client.query<BinaryAcquisitionReview>(
    `select ${reviewFields} from scientific_knowledge.binary_acquisition_reviews where final_evidence_id = $1`,
    [finalEvidenceId],
  );
  return rows[0] ?? null;
}

export async function readBinaryAcquisitionReview(client: Reader, history: History) {
  const [evidence, review] = await Promise.all([
    client.query<Omit<ReviewEvidence, "round">>(
      `select o.id, o.observed_value as "observedValue", p.label, p.procedure,
         jsonb_build_object('author', o.author, 'source', o.source, 'rationale', o.rationale, 'createdAt', o.recorded_at) as provenance
       from scientific_knowledge.binary_measurement_observations o
       join scientific_knowledge.binary_operationalizations p on p.id = o.operationalization_id
       where o.id = any($1::uuid[]) order by o.recorded_at, o.id`,
      [history.finalEvidenceIds],
    ),
    getBinaryAcquisitionReview(client, history.finalEvidenceId),
  ]);
  const rounds = new Map(history.rounds.map(({ evidence, round }) => [evidence.id, round]));
  return {
    evidence: evidence.rows.map((record) => ({ ...record, round: rounds.get(record.id) ?? null }))
      .sort((a, b) => (a.round ?? 0) - (b.round ?? 0)),
    review,
  };
}

export async function recordBinaryAcquisitionReview(
  client: PoolClient, input: Record<string, unknown>, provenance: Omit<Provenance, "createdAt">,
) {
  const finalEvidenceId = uuid(input, "finalEvidenceId");
  const parentReleaseId = uuid(input, "parentReleaseId");
  const findings = string(input, "findings");
  const title = string(input, "proposalTitle", 250);
  const change = string(input, "proposalChange");
  const assessments: Assessment[] = list(input, "evidenceAssessments", (entry) => ({
    evidenceId: uuid(entry, "evidenceId"),
    quality: choice(entry, "quality", ["strong", "limited", "insufficient"]),
    notes: string(entry, "notes"),
  }));

  const history = await readBinaryAcquisitionHistory(client, finalEvidenceId);
  if (!history.stopping.stopped) {
    throw new KnowledgeWriteError(422, "Research review requires a completed acquisition run.");
  }
  if (parentReleaseId !== history.releases.numerator.id && parentReleaseId !== history.releases.denominator.id) {
    throw new KnowledgeWriteError(422, "The successor proposal must build on one of the compared releases.");
  }
  const unassessed = new Set(history.finalEvidenceIds);
  if (!assessments.every(({ evidenceId }) => unassessed.delete(evidenceId)) || unassessed.size) {
    throw new KnowledgeWriteError(422, "Assess each pinned observation exactly once.");
  }

  const { rows } = await client.query<BinaryAcquisitionReview>(
    `insert into scientific_knowledge.binary_acquisition_reviews
       (final_evidence_id, parent_release_id, evidence_assessments, findings, proposal_title, proposal_change, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (final_evidence_id) do nothing
     returning ${reviewFields}`,
    [finalEvidenceId, parentReleaseId, JSON.stringify(assessments), findings, title, change,
      provenance.author, provenance.source, provenance.rationale],
  );
  if (!rows[0]) throw new KnowledgeWriteError(409, "A research review is already recorded for this run.");
  return rows[0];
}
