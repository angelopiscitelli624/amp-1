import Link from "next/link";
import { compileBinaryRelease } from "@/src/knowledge/binary-model-comparison";
import { loadReviewSuccessor } from "@/src/knowledge/binary-review-successor";
import { knowledgeReader } from "@/src/knowledge/graph";
import { readReleaseDecision } from "@/src/knowledge/release-activation";
import { KnowledgeWriteError, uuid } from "@/src/knowledge/write-input";
import { frameworkPath } from "../locations";
import styles from "../workspace.module.css";
import { SuccessorEditor } from "./successor-editor";

async function load(finalEvidenceId: string | string[] | undefined, decisionEvidenceId: string | string[] | undefined) {
  try {
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    if (!databaseUrl) throw new KnowledgeWriteError(503, "The knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    const data = await loadReviewSuccessor(client, uuid({ finalEvidenceId }, "finalEvidenceId"));
    const decision = decisionEvidenceId === undefined ? null
      : await readReleaseDecision(client, uuid({ decisionEvidenceId }, "decisionEvidenceId"));
    if (decisionEvidenceId !== undefined && decision?.reviewEvidenceId !== data.review.finalEvidenceId) {
      throw new KnowledgeWriteError(422, "This decision cannot be applied to the selected successor.");
    }
    const compiled = compileBinaryRelease(data.parent);
    const entities = new Map(compiled.variables.map(({ id, source }) => [id, source.entityId]));
    const initialFactors = compiled.binaryFactorGraph.factors.map((factor, index) => ({
      id: index + 1, kind: factor.kind, scope: factor.variableIds.map((id) => entities.get(id)!),
      values: (factor.kind === "potential" ? factor.weights : factor.weightsByOutcome.positive).map(String),
      operationalizationId: factor.kind === "observation" ? factor.operationalizationId : "",
    }));
    return { context: { ...data, initialFactors, decision } };
  } catch (error) {
    return { error: error instanceof KnowledgeWriteError ? error.message : "The successor workspace could not be loaded." };
  }
}

export default async function SuccessorPage({ searchParams }: {
  searchParams: Promise<{ finalEvidenceId?: string | string[]; decisionEvidenceId?: string | string[] }>;
}) {
  const query = await searchParams;
  const { context, error } = await load(query.finalEvidenceId, query.decisionEvidenceId);
  if (!context) return <main className={styles.main}>
    <h1>Successor release</h1>
    <p className={styles.error} role="alert">{error}</p>
    <Link href="/#domains" className={styles.secondaryButton}>Browse domains</Link>
  </main>;

  const { parent, review, successor, evidenceIds, initialFactors, decision } = context;
  const { domain, framework } = parent.snapshot;
  const historyPath = frameworkPath(domain.slug, framework.slug, "history");
  return <div className={styles.workspace}>
    <main className={styles.main}>
      <div className={styles.heading}>
        <p>Scientific releases</p>
        <h1>{review.proposal.title}</h1>
        <span>Builds on {parent.title} · Release {parent.version}</span>
      </div>
      <Link className={styles.secondaryButton} href={`${historyPath}&finalEvidenceId=${review.finalEvidenceId}`}>Back to research review</Link>
      <Link className={styles.secondaryButton} href={frameworkPath(domain.slug, framework.slug, "releases")}>All scientific releases</Link>
      <SuccessorEditor key={decision?.decisionEvidenceId ?? review.finalEvidenceId} graph={parent.snapshot} decision={decision ?? undefined} successor={{
        ...review.proposal, finalEvidenceId: review.finalEvidenceId, evidenceIds, initialFactors, published: successor,
      }} />
    </main>
  </div>;
}
