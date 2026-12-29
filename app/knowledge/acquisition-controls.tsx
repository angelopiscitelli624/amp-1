"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { readBinaryAcquisitionHistory } from "@/src/knowledge/binary-follow-up";
import type { ModelPrior } from "@/src/knowledge/model-prior";
import { ApiError, writeBinaryFollowUp, writeRecord } from "./graph-model";
import styles from "./workspace.module.css";

type History = Awaited<ReturnType<typeof readBinaryAcquisitionHistory>>;
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const bits = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

export function AcquisitionControls({ candidate, releases, evidenceIds, historyPath, successorId, requestEvidenceId, explicitPrior }: {
  candidate: History["nextCandidate"]; releases: History["releases"]; evidenceIds: string[]; historyPath: string; successorId?: string;
  requestEvidenceId?: string; explicitPrior?: ModelPrior;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const editorToken = useRef<HTMLInputElement>(null);
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const disabled = !hydrated || !candidate || Boolean(successorId) || pending;
  const historyUrl = (id: string) => `${historyPath}&finalEvidenceId=${encodeURIComponent(id)}`;

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!candidate || disabled) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const token = editorToken.current?.value.trim() ?? "";
      const outcome = {
        observedValue: String(fields.get("observedValue") ?? ""),
        source: String(fields.get("source") ?? ""), rationale: String(fields.get("rationale") ?? ""),
      };
      const result = requestEvidenceId
        ? await writeRecord<{ completed: { evidence: { id: string } } }>("inference/binary-information-gain/follow-up/decision/evidence",
          token, { requestEvidenceId, scorer: fields.get("scorer"), ...outcome })
        : await writeBinaryFollowUp(token, {
          numeratorReleaseId: releases.numerator.id, denominatorReleaseId: releases.denominator.id, evidenceIds,
          operationalizationId: candidate.operationalizationId, ...outcome,
          ...(explicitPrior && { numeratorModelPrior: explicitPrior.numerator, modelPriorRationale: explicitPrior.rationale }),
        });
      router.push(historyUrl(result.completed.evidence.id));
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409 ? "A follow-up has already been recorded for this round." :
        cause instanceof Error ? cause.message : "The outcome could not be recorded.");
      setPending(false);
      if (cause instanceof ApiError && cause.status === 409) router.refresh();
    }
  }

  const headingId = requestEvidenceId ? "requested-follow-up-heading" : "acquisition-controls-heading";
  return (
    <section className={styles.graphPanel} aria-labelledby={headingId}>
      <div className={styles.panelHeading}>
        <div>
          <h2 id={headingId}>{requestEvidenceId ? "Requested follow-up evidence" : "Follow-up acquisition"}</h2>
          {candidate && <p>{candidate.label} · {bits.format(candidate.informationGainBits)} bits expected gain</p>}
        </div>
      </div>
      <div className={styles.inferenceBody}>
        {candidate && <p>{candidate.procedure}</p>}
        {candidate && <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Follow-up forecast">
          <table>
            <caption className={styles.visuallyHidden}>Forecast model support after each possible outcome</caption>
            <thead><tr>
              <th scope="col">Forecast outcome</th>
              <th scope="col">Probability</th>
              <th scope="col">{releases.numerator.title}</th>
              <th scope="col">{releases.denominator.title}</th>
            </tr></thead>
            <tbody>
              {candidate.outcomes.map(({ value, probability, modelPosterior }) => <tr key={value}>
                <th scope="row">{value === "positive" ? "Positive" : "Negative"}</th>
                <td>{percent.format(probability)}</td>
                <td>{modelPosterior ? percent.format(modelPosterior.numerator) : "Unavailable"}</td>
                <td>{modelPosterior ? percent.format(modelPosterior.denominator) : "Unavailable"}</td>
              </tr>)}
            </tbody>
          </table>
        </div>}
        {successorId && <p>A follow-up is already recorded. <a className={styles.acquisitionLink} href={historyUrl(successorId)}>
          {requestEvidenceId ? "Open updated test and decision" : "View the recorded outcome"}
        </a></p>}
        {requestEvidenceId && candidate && <p>Use a fresh attempt and have it scored independently of the earlier result. The forecast treats the attempts as independent given the model’s latent state.</p>}
        {requestEvidenceId && !candidate && !successorId && <p>No additional outcome is available for this request.</p>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <form method="post" onSubmit={record} className={styles.editForm}>
          <fieldset disabled={disabled} className={styles.acquisitionFields}>
            <legend className={styles.visuallyHidden}>Record follow-up outcome</legend>
            {candidate && !successorId && <>
              <label>Observed outcome
                <select name="observedValue" defaultValue="" required>
                  <option value="" disabled>Select an outcome</option>
                  {candidate.outcomes.map(({ value, probability }) => <option value={value} key={value} disabled={probability === 0}>
                    {value === "positive" ? "Positive" : "Negative"}
                  </option>)}
                </select>
              </label>
              {requestEvidenceId && <label>Independent scorer<input name="scorer" maxLength={250} required /></label>}
              <label>{requestEvidenceId ? "Fresh assessment source" : "Source"}<input name="source" maxLength={2000} required /></label>
              <label>{requestEvidenceId ? "Scoring rationale" : "Rationale"}<input name="rationale" maxLength={8000} required /></label>
              <label>Editor token<input ref={editorToken} type="password" autoComplete="off" required /></label>
            </>}
            {(!requestEvidenceId || candidate) && <button type="submit" className={styles.primaryButton} disabled={disabled}>
              {pending ? "Recording…" : requestEvidenceId ? "Record independent result" : "Record outcome"}
            </button>}
          </fieldset>
        </form>
      </div>
    </section>
  );
}
