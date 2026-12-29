import Link from "next/link";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { InterventionComparisonDecision } from "@/src/knowledge/binary-intervention-study";
import { ApiError, writeRecord } from "../graph-model";
import { interventionStudyPath } from "../locations";
import styles from "../workspace.module.css";

const labels = {
  "adopt-successor": "Adopt successor",
  "retain-parent": "Retain pinned parent",
  "request-more-evidence": "Request more evidence",
} satisfies Record<InterventionComparisonDecision["decision"], string>;
const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

type Release = { id: string; title: string; version: number };

export function StudyComparisonDecision({ studyId, parent, successor, decision, previousDecision, requestedStudyId,
  canExpandCohort, activationPath, onConflict }: {
  studyId: string; parent: Release; successor: Release; decision: InterventionComparisonDecision | null;
  previousDecision: InterventionComparisonDecision | null; requestedStudyId: string | null;
  canExpandCohort: boolean; activationPath: string; onConflict: () => void;
}) {
  const [saved, setSaved] = useState<InterventionComparisonDecision>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const token = useRef<HTMLInputElement>(null);
  const hydrated = useSyncExternalStore(subscribe, clientReady, serverReady);
  const result = saved ?? decision;

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending || result) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const response = await writeRecord<{ decision: InterventionComparisonDecision }>("intervention-studies/decision",
        token.current?.value.trim() ?? "", {
          studyId, decision: fields.get("decision"), source: fields.get("source"), rationale: fields.get("rationale"),
        });
      setSaved(response.decision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The study comparison decision could not be saved.");
      if (cause instanceof ApiError && cause.status === 409) onConflict();
    } finally {
      setPending(false);
    }
  }

  const selected = [parent, successor].find(({ id }) => id === result?.selectedReleaseId);
  return <section className={styles.graphPanel} aria-labelledby="study-comparison-decision-heading">
    <div className={styles.panelHeading}><h2 id="study-comparison-decision-heading">
      {previousDecision ? "Revisit study comparison decision" : "Study comparison decision"}
    </h2></div>
    <div className={styles.inferenceBody}>
      <p>Pinned parent · Release {parent.version} · {parent.title}</p>
      <p>Successor · Release {successor.version} · {successor.title}</p>
      {previousDecision && <div className={styles.factorDraft}>
        <h3>Previous decision · {labels[previousDecision.decision]}</h3>
        <p className={styles.reviewText}>{previousDecision.provenance.rationale}</p>
        <div><Link className={styles.acquisitionLink} href={interventionStudyPath({ studyId: previousDecision.studyId })}>Open previous decision</Link></div>
      </div>}
      {result ? <>
        <p role="status">Study comparison decision recorded.</p>
        <h3>{labels[result.decision]}</h3>
        {selected && <p>Selected release · <a className={styles.acquisitionLink} href={`/api/knowledge/releases/${selected.id}`}>
          Release {selected.version} · {selected.title}</a></p>}
        <p className={styles.reviewText}>{result.provenance.rationale}</p>
        {selected && <div><Link className={styles.primaryButton} href={activationPath}>Apply in Scientific releases</Link></div>}
        {result.decision === "request-more-evidence" && (requestedStudyId
          ? <div><Link className={styles.primaryButton} href={interventionStudyPath({ studyId: requestedStudyId })}>Open requested study</Link></div>
          : canExpandCohort
            ? <div><Link className={styles.primaryButton} href={interventionStudyPath({ requestedByStudyId: studyId })}>Start requested study</Link></div>
            : <p>This study is already at the simulated enrollment limit.</p>)}
        <details className={styles.reviewProvenance}>
          <summary>Decision provenance</summary>
          <p>{result.provenance.author} · {result.provenance.source}</p>
          <time dateTime={result.provenance.createdAt}>{result.provenance.createdAt}</time>
        </details>
      </> : <>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <form method="post" onSubmit={record} className={styles.editForm}>
          <fieldset disabled={!hydrated || pending} className={styles.reviewFields}>
            <legend className={styles.visuallyHidden}>Record study comparison decision</legend>
            <label>Decision<select name="decision" defaultValue="" required>
              <option value="" disabled>Select a decision</option>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Decision rationale<textarea name="rationale" rows={3} maxLength={8000} required /></label>
            <label>Decision source<input name="source" maxLength={2000} required /></label>
            <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
            <div><button type="submit" className={styles.primaryButton}>{pending ? "Saving…" : "Save study decision"}</button></div>
          </fieldset>
        </form>
      </>}
    </div>
  </section>;
}
