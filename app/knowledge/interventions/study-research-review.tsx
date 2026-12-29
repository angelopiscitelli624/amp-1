import Link from "next/link";
import { type FormEvent, useRef, useState } from "react";
import type { InterventionStudyReview, readInterventionStudy } from "@/src/knowledge/binary-intervention-study";
import { ApiError, writeRecord } from "../graph-model";
import { interventionSuccessorPath } from "../locations";
import styles from "../workspace.module.css";

type StudyResult = Awaited<ReturnType<typeof readInterventionStudy>>;
const labels = { comparison: "Comparison", intervention: "Intervention", none: "Neither arm" };
const qualityLabels = { strong: "Strong", limited: "Limited", insufficient: "Insufficient" };

function ScoringRecords({ participants, arm }: {
  participants: StudyResult["participants"]; arm: "comparison" | "intervention";
}) {
  return <details className={styles.reviewProvenance}>
    <summary>Scoring records</summary>
    <ul>
      {participants.filter(({ assignedArm }) => assignedArm === arm).map(({ code, outcome }) => outcome && <li key={code}>
        <strong>{code} · {outcome.observedValue === "positive" ? "Positive" : "Negative"}</strong>
        <p>{outcome.scorer} · Blinded to assignment · {outcome.source}</p>
        <p className={styles.reviewText}>{outcome.rationale}</p>
      </li>)}
    </ul>
  </details>;
}

function DeviationDetails({ assignedArm, implementation }: StudyResult["evaluation"]["deviations"][number]) {
  return <>
    <p>Assigned {labels[assignedArm]} · Delivered {labels[implementation.deliveredArm]}</p>
    <p className={styles.reviewText}>{implementation.rationale}</p>
    <small>{implementation.implementer} · {implementation.source}</small>
  </>;
}

export function StudyResearchReview({ data, onConflict }: { data: StudyResult; onConflict: () => void }) {
  const [saved, setSaved] = useState<InterventionStudyReview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const token = useRef<HTMLInputElement>(null);
  const { study, release, evaluation, participants } = data;
  const result = saved ?? data.review;

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || result) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const { review } = await writeRecord<{ review: InterventionStudyReview }>("intervention-studies/review",
        token.current?.value.trim() ?? "", {
          studyId: study.id,
          armAssessments: evaluation.arms.map(({ arm }) => ({
            arm, quality: fields.get(`quality-${arm}`), notes: fields.get(`notes-${arm}`),
          })),
          deviationAssessments: evaluation.deviations.map(({ code }) => ({
            participantCode: code, notes: fields.get(`deviation-${code}`),
          })),
          findings: fields.get("findings"), proposalTitle: fields.get("proposalTitle"), proposalChange: fields.get("proposalChange"),
          source: fields.get("source"), rationale: fields.get("rationale"),
        });
      setSaved(review);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The research review could not be saved.");
      if (cause instanceof ApiError && cause.status === 409) onConflict();
    } finally {
      setPending(false);
    }
  }

  const parentLink = <a className={styles.acquisitionLink} href={`/api/knowledge/releases/${release.id}`}>
    Release {release.version} · {release.title}
  </a>;
  return <section className={styles.graphPanel} aria-labelledby="study-review-heading">
    <div className={styles.panelHeading}><h2 id="study-review-heading">Study research review</h2></div>
    <div className={styles.inferenceBody}>
      {result ? <>
        <p role="status">Study research review recorded.</p>
        <h3>Evidence quality by assigned arm</h3>
        {result.armAssessments.map(({ arm, quality, notes }) => <div key={arm} className={styles.factorDraft}>
          <h4>{labels[arm]} · {qualityLabels[quality]}</h4>
          <ScoringRecords participants={participants} arm={arm} />
          <p className={styles.reviewText}>{notes}</p>
        </div>)}
        <h3>Implementation deviations</h3>
        {evaluation.deviations.length ? evaluation.deviations.map((deviation) => <div key={deviation.code} className={styles.factorDraft}>
          <h4>Deviation for {deviation.code}</h4>
          <DeviationDetails {...deviation} />
          <p className={styles.reviewText}>{result.deviationAssessments.find(({ participantCode }) => participantCode === deviation.code)?.notes}</p>
        </div>) : <p>All participants received their assigned arm.</p>}
        <h3>Findings from the arm forecasts</h3>
        <p className={styles.reviewText}>{result.findings}</p>
        <h3>Proposed successor model</h3>
        <p>Parent {parentLink}</p>
        <p><strong>{result.proposal.title}</strong></p>
        <p className={styles.reviewText}>{result.proposal.change}</p>
        <div><Link className={styles.primaryButton} href={interventionSuccessorPath(study.id)}>Open successor workspace</Link></div>
        <details className={styles.reviewProvenance}>
          <summary>Review provenance</summary>
          <p>{result.provenance.author} · {result.provenance.source}</p>
          <p>{result.provenance.rationale}</p>
          <time dateTime={result.provenance.createdAt}>{result.provenance.createdAt}</time>
        </details>
      </> : <>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <form method="post" onSubmit={record} className={styles.editForm}>
          <fieldset disabled={pending} className={styles.reviewFields}>
            <legend className={styles.visuallyHidden}>Record study research review</legend>
            <h3>Evidence quality by assigned arm</h3>
            {evaluation.arms.map(({ arm }) => <fieldset className={styles.factorDraft} key={arm}>
              <legend>{labels[arm]} evidence</legend>
              <ScoringRecords participants={participants} arm={arm} />
              <label>Evidence quality
                <select name={`quality-${arm}`} defaultValue="" required>
                  <option value="" disabled>Select a rating</option>
                  {Object.entries(qualityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>Evidence assessment<textarea name={`notes-${arm}`} maxLength={8000} rows={2} required /></label>
            </fieldset>)}
            <h3>Implementation deviations</h3>
            {evaluation.deviations.length ? evaluation.deviations.map((deviation) => <fieldset key={deviation.code} className={styles.factorDraft}>
              <legend>Deviation for {deviation.code}</legend>
              <DeviationDetails {...deviation} />
              <label>Deviation assessment<textarea name={`deviation-${deviation.code}`} maxLength={8000} rows={2} required /></label>
            </fieldset>) : <p>All participants received their assigned arm.</p>}
            <label>Findings from the arm forecasts<textarea name="findings" maxLength={8000} rows={3} required /></label>
            <fieldset className={styles.factorDraft}>
              <legend>Proposed successor model</legend>
              <p>Parent {parentLink}</p>
              <label>Proposal title<input name="proposalTitle" maxLength={250} required /></label>
              <label>Proposed model change<textarea name="proposalChange" maxLength={8000} rows={3} required /></label>
            </fieldset>
            <label>Review source<input name="source" maxLength={2000} required /></label>
            <label>Review rationale<textarea name="rationale" maxLength={8000} rows={2} required /></label>
            <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
            <div><button className={styles.primaryButton} type="submit">{pending ? "Saving…" : "Save study research review"}</button></div>
          </fieldset>
        </form>
      </>}
    </div>
  </section>;
}
