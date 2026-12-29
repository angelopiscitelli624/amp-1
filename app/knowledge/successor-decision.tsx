"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { readCompletedSuccessorTest } from "@/src/knowledge/binary-successor-decision";
import type { BinarySuccessorDecision } from "@/src/knowledge/binary-successor-decision";
import { ApiError, writeRecord } from "./graph-model";
import { successorPath } from "./locations";
import styles from "./workspace.module.css";

const labels = {
  "adopt-successor": "Adopt successor",
  "retain-parent": "Retain parent",
  "request-more-evidence": "Request more evidence",
} satisfies Record<BinarySuccessorDecision["decision"], string>;
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

type SuccessorTest = NonNullable<Awaited<ReturnType<typeof readCompletedSuccessorTest>>>;

export function SuccessorDecision({ test, finalEvidenceId, releases, previousDecisionPath }: {
  test: SuccessorTest; finalEvidenceId: string; releases: { id: string; title: string; version: number }[];
  previousDecisionPath?: string;
}) {
  const router = useRouter();
  const [saved, setSaved] = useState<BinarySuccessorDecision | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const token = useRef<HTMLInputElement>(null);
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const result = saved ?? test.decision;
  const successor = releases.find(({ id }) => id === test.successorReleaseId);
  const parent = releases.find(({ id }) => id === test.parentReleaseId);

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending || result) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const decision = await writeRecord<BinarySuccessorDecision>("inference/binary-information-gain/follow-up/decision",
        token.current?.value.trim() ?? "", {
          finalEvidenceId, decision: fields.get("decision"), source: fields.get("source"), rationale: fields.get("rationale"),
        });
      setSaved(decision);
      if (decision.decision === "request-more-evidence") router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The successor decision could not be saved.");
      if (cause instanceof ApiError && cause.status === 409) router.refresh();
    } finally {
      setPending(false);
    }
  }

  return <section className={styles.graphPanel} aria-labelledby="successor-decision-heading">
    <div className={styles.panelHeading}>
      <h2 id="successor-decision-heading">{previousDecisionPath ? "Revisit successor decision" : "Successor decision"}</h2>
      <Link className={styles.secondaryButton} href={successorPath(test.reviewEvidenceId)}>Open tested successor</Link>
    </div>
    <div className={styles.inferenceBody}>
      {successor && <p>Successor · {successor.title} · Release {successor.version}</p>}
      {parent && <p>Parent · {parent.title} · Release {parent.version}</p>}
      {previousDecisionPath && <div><Link className={styles.acquisitionLink} href={previousDecisionPath}>Open previous decision</Link></div>}
      {result ? <>
        <p role="status">Successor decision recorded.</p>
        <h3>{labels[result.decision]}</h3>
        <p className={styles.reviewText}>{result.provenance.rationale}</p>
        {result.decision !== "request-more-evidence" && <div><Link className={styles.primaryButton}
          href={successorPath(test.reviewEvidenceId, finalEvidenceId)}>Apply in Scientific releases</Link></div>}
        <details className={styles.reviewProvenance}>
          <summary>Decision provenance</summary>
          <p>Recorded by {result.provenance.author} from {result.provenance.source}</p>
          <time dateTime={result.provenance.createdAt}>{result.provenance.createdAt}</time>
        </details>
      </> : <>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <form method="post" onSubmit={record} className={styles.editForm}>
          <fieldset disabled={!hydrated || pending} className={styles.reviewFields}>
            <legend className={styles.visuallyHidden}>Record successor decision</legend>
            <label>Decision
              <select name="decision" defaultValue="" required>
                <option value="" disabled>Select a decision</option>
                {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Decision rationale<textarea name="rationale" rows={3} maxLength={8000} required /></label>
            <label>Decision source<input name="source" maxLength={2000} required /></label>
            <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
            <div className={styles.formActions}>
              <button type="submit" className={styles.primaryButton}>{pending ? "Saving…" : "Save decision"}</button>
            </div>
          </fieldset>
        </form>
      </>}
    </div>
  </section>;
}
