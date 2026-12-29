"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { BinaryAcquisitionReview, ReviewEvidence } from "@/src/knowledge/binary-acquisition-review";
import { ApiError, writeRecord } from "./graph-model";
import { successorPath } from "./locations";
import styles from "./workspace.module.css";

const qualityLabels = { strong: "Strong", limited: "Limited", insufficient: "Insufficient" };
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

type Release = { id: string; title: string; version: number };

function evidenceTitle({ label, observedValue, round }: ReviewEvidence) {
  return `${round === null ? "Initial evidence" : `Round ${round}`} · ${label} · ${observedValue === "positive" ? "Positive" : "Negative"}`;
}

function EvidenceDetails({ evidence }: { evidence: ReviewEvidence }) {
  const { procedure, provenance } = evidence;
  return <details className={styles.reviewProvenance}>
    <summary>Procedure and provenance</summary>
    <p>{procedure}</p>
    <p>Recorded by {provenance.author} from {provenance.source}</p>
    <p>{provenance.rationale}</p>
    <time dateTime={provenance.createdAt}>{provenance.createdAt}</time>
  </details>;
}

export function ResearchReview({ evidence, finalEvidenceId, releases, review, successorId }: {
  evidence: ReviewEvidence[]; finalEvidenceId: string; releases: Release[]; review: BinaryAcquisitionReview | null; successorId?: string;
}) {
  const router = useRouter();
  const [saved, setSaved] = useState<BinaryAcquisitionReview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const token = useRef<HTMLInputElement>(null);
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const result = saved ?? review;

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending || result) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      setSaved(await writeRecord<BinaryAcquisitionReview>("inference/binary-information-gain/follow-up/review",
        token.current?.value.trim() ?? "", {
          finalEvidenceId,
          evidenceAssessments: evidence.map(({ id }) => ({
            evidenceId: id, quality: fields.get(`quality-${id}`), notes: fields.get(`notes-${id}`),
          })),
          findings: fields.get("findings"),
          parentReleaseId: fields.get("parentReleaseId"),
          proposalTitle: fields.get("proposalTitle"),
          proposalChange: fields.get("proposalChange"),
          source: fields.get("source"),
          rationale: fields.get("rationale"),
        }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The research review could not be saved.");
      if (cause instanceof ApiError && cause.status === 409) router.refresh();
    } finally {
      setPending(false);
    }
  }

  const parent = result && releases.find(({ id }) => id === result.proposal.parentReleaseId);
  const assessments = new Map(result?.evidenceAssessments.map((entry) => [entry.evidenceId, entry]));
  return <section className={styles.graphPanel} aria-labelledby="research-review-heading">
    <div className={styles.panelHeading}><h2 id="research-review-heading">Research review</h2></div>
    <div className={styles.inferenceBody}>
      {result ? <>
        <p role="status">Research review recorded.</p>
        <h3>Evidence quality</h3>
        {evidence.map((record) => {
          const assessment = assessments.get(record.id);
          return <div key={record.id} className={styles.factorDraft}>
            <h4>{evidenceTitle(record)}</h4>
            <EvidenceDetails evidence={record} />
            {assessment && <><strong>{qualityLabels[assessment.quality]}</strong><p className={styles.reviewText}>{assessment.notes}</p></>}
          </div>;
        })}
        <h3>What we learned</h3>
        <p className={styles.reviewText}>{result.findings}</p>
        <h3>Proposed successor model</h3>
        <p><strong>{result.proposal.title}</strong></p>
        {parent && <p>Builds on <a className={styles.acquisitionLink} href={`/api/knowledge/releases/${parent.id}`}>
          {parent.title} · Release {parent.version}
        </a></p>}
        <p className={styles.reviewText}>{result.proposal.change}</p>
        <div><Link className={styles.primaryButton} href={successorPath(finalEvidenceId)}>
          {successorId ? "Open successor release" : "Author successor release"}
        </Link></div>
        <details className={styles.reviewProvenance}>
          <summary>Review provenance</summary>
          <p>Recorded by {result.provenance.author} from {result.provenance.source}</p>
          <p>{result.provenance.rationale}</p>
          <time dateTime={result.provenance.createdAt}>{result.provenance.createdAt}</time>
        </details>
      </> : <>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <form method="post" onSubmit={record} className={styles.editForm}>
          <fieldset disabled={!hydrated || pending} className={styles.reviewFields}>
            <legend className={styles.visuallyHidden}>Record research review</legend>
            <h3>Evidence quality</h3>
            {evidence.map((record) => <fieldset className={styles.factorDraft} key={record.id}>
              <legend>{evidenceTitle(record)}</legend>
              <EvidenceDetails evidence={record} />
              <label>Quality
                <select name={`quality-${record.id}`} defaultValue="" required>
                  <option value="" disabled>Select a rating</option>
                  {Object.entries(qualityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>Assessment notes<textarea name={`notes-${record.id}`} rows={2} maxLength={8000} required /></label>
            </fieldset>)}
            <label>What we learned<textarea name="findings" rows={3} maxLength={8000} required /></label>
            <fieldset className={styles.factorDraft}>
              <legend>Proposed successor model</legend>
              <label>Parent release
                <select name="parentReleaseId" defaultValue="" required>
                  <option value="" disabled>Select a compared release</option>
                  {releases.map(({ id, title, version }) => <option key={id} value={id}>{title} · Release {version}</option>)}
                </select>
              </label>
              <label>Proposal title<input name="proposalTitle" maxLength={250} required /></label>
              <label>Proposed change<textarea name="proposalChange" rows={3} maxLength={8000} required /></label>
            </fieldset>
            <label>Review source<input name="source" maxLength={2000} required /></label>
            <label>Review rationale<textarea name="rationale" rows={2} maxLength={8000} required /></label>
            <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
            <div className={styles.formActions}>
              <button type="submit" className={styles.primaryButton}>{pending ? "Saving…" : "Save research review"}</button>
            </div>
          </fieldset>
        </form>
      </>}
    </div>
  </section>;
}
