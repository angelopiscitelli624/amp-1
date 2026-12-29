"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, writeRecord } from "../../graph-model";
import styles from "../../workspace.module.css";

const subscribe = () => () => {};
const ready = () => true;
const waiting = () => false;

export function StudySuccessorEditor({ studyId, title, parentTitle, parentVersion, receiptLabel,
  receiptProbabilities, transferProbabilities }: {
  studyId: string; title: string; parentTitle: string; parentVersion: number; receiptLabel?: string;
  receiptProbabilities?: number[]; transferProbabilities: number[];
}) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribe, ready, waiting);
  const token = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      await writeRecord("intervention-studies/successor", token.current?.value.trim() ?? "", {
        ...Object.fromEntries(fields), studyId,
        comparisonReceipt: Number(fields.get("comparisonReceipt")),
        interventionReceipt: Number(fields.get("interventionReceipt")),
        transferWithoutReceipt: Number(fields.get("transferWithoutReceipt")),
        transferWithReceipt: Number(fields.get("transferWithReceipt")),
      });
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The successor could not be published.");
      setPending(false);
      if (cause instanceof ApiError && cause.status === 409) router.refresh();
    }
  }

  return <section className={styles.graphPanel} aria-labelledby="publish-study-successor-heading">
    <div className={styles.panelHeading}><h2 id="publish-study-successor-heading">Author study successor</h2></div>
    <div className={styles.inferenceBody}>
      <p>Pinned parent · Release {parentVersion} · {parentTitle}</p>
      <p>Model the effect of assignment on transfer through receipt. The released scoring procedure and likelihoods carry forward.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <form method="post" onSubmit={publish} className={styles.editForm}>
        <fieldset className={styles.reviewFields} disabled={!hydrated || pending}>
          <legend className={styles.visuallyHidden}>Study successor model</legend>
          <label>Release title<input name="title" defaultValue={title} required maxLength={250} /></label>
          <fieldset className={styles.factorDraft}>
            <legend>Receipt mechanism</legend>
            {receiptLabel ? <p>{receiptLabel}</p> : <>
              <label>Receipt variable name<input name="receiptLabel" required maxLength={250} /></label>
              <label>Receipt definition<textarea name="receiptDescription" required maxLength={8000} rows={2} /></label>
            </>}
            <label>Receipt probability in the comparison arm
              <input name="comparisonReceipt" type="number" min="0" max="1" step="any" defaultValue={receiptProbabilities?.[1]} required />
            </label>
            <label>Receipt probability in the intervention arm
              <input name="interventionReceipt" type="number" min="0" max="1" step="any" defaultValue={receiptProbabilities?.[3]} required />
            </label>
          </fieldset>
          <fieldset className={styles.factorDraft}>
            <legend>Latent outcome</legend>
            <label>Active outcome probability without receipt
              <input name="transferWithoutReceipt" type="number" min="0" max="1" step="any" defaultValue={transferProbabilities[1]} required />
            </label>
            <label>Active outcome probability with receipt
              <input name="transferWithReceipt" type="number" min="0" max="1" step="any" defaultValue={transferProbabilities[3]} required />
            </label>
          </fieldset>
          <label>Source<input name="source" maxLength={2000} required /></label>
          <label>Rationale<textarea name="rationale" maxLength={8000} rows={3} required /></label>
          <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
          <div><button className={styles.primaryButton} type="submit">{pending ? "Publishing…" : "Publish study successor"}</button></div>
        </fieldset>
      </form>
    </div>
  </section>;
}
