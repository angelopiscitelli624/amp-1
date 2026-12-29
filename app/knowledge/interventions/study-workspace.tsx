"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useSyncExternalStore } from "react";
import type { readInterventionStudy } from "@/src/knowledge/binary-intervention-study";
import type { BinaryOperationalization } from "@/src/knowledge/measurement-types";
import { ComparisonReportDetails } from "../comparison-report-details";
import { ApiError, writeRecord } from "../graph-model";
import { frameworkPath, interventionStudyPath } from "../locations";
import styles from "../workspace.module.css";
import { StudyResearchReview } from "./study-research-review";
import { StudyComparisonDecision } from "./study-comparison-decision";

type StudyResult = Awaited<ReturnType<typeof readInterventionStudy>>;
type RecordAction = { action: "implement" | "score"; participantCode: string } | { action: "assign" };
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const points = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
const brierNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const subscribe = () => () => {};
const ready = () => true;
const waiting = () => false;
const armLabels = { comparison: "Comparison", intervention: "Intervention", none: "Neither arm" };

function TextProvenance({ rationaleLabel }: { rationaleLabel: string }) {
  return <>
    <label>Source<input name="source" maxLength={2000} required /></label>
    <label>{rationaleLabel}<textarea name="rationale" maxLength={8000} rows={2} required /></label>
  </>;
}

export function FreezeStudy({ releaseId, releaseTitle, version, outcomes, comparison, requested }: {
  releaseId: string; releaseTitle: string; version: number; outcomes: BinaryOperationalization[];
  comparison?: { sourceStudyId: string; parentVersion: number; parentTitle: string };
  requested?: { studyId: string; previousCount: number; limit: number };
}) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribe, ready, waiting);
  const token = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function freeze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hydrated || pending) return;
    const fields = new FormData(event.currentTarget);
    if (!String(fields.get("brierPairSamplingRationale") ?? "").trim()) fields.delete("brierPairSamplingRationale");
    setPending(true);
    setError("");
    try {
      const result = await writeRecord<StudyResult>("intervention-studies", token.current?.value.trim() ?? "", {
        ...Object.fromEntries(fields), participantCount: Number(fields.get("participantCount")),
        ...(requested ? { requestedByStudyId: requested.studyId } : comparison ? { comparisonSourceStudyId: comparison.sourceStudyId } : { releaseId }),
      });
      router.push(interventionStudyPath({ studyId: result.study.id }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The study could not be frozen.");
      setPending(false);
      if (requested && cause instanceof ApiError && cause.status === 409) router.refresh();
    }
  }

  return <section className={styles.graphPanel} aria-labelledby="freeze-study-heading">
    <div className={styles.panelHeading}><h2 id="freeze-study-heading">{requested ? "Freeze the requested study" : comparison ? "Freeze a comparison study" : "Freeze a simulated study"}</h2></div>
    <div className={styles.inferenceBody}>
      <p>Release {version} · {releaseTitle}</p>
      {comparison && <>
        <p>Pinned parent · Release {comparison.parentVersion} · {comparison.parentTitle}</p>
        <p>Both models use {outcomes[0].label}. The arm protocols and scoring plan carry forward from the source study.</p>
      </>}
      {requested && <p>Enroll a larger, fresh cohort. The previous study enrolled {requested.previousCount} participants.</p>}
      <p>Assignment uses randomized balanced pairs. Outcomes are analyzed by assigned arm.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <form method="post" onSubmit={freeze} className={styles.editForm}>
        <fieldset className={styles.reviewFields} disabled={!hydrated || pending}>
          <legend className={styles.visuallyHidden}>Study protocol</legend>
          <label>Study title<input name="title" maxLength={250} required /></label>
          <label>Planned simulated participants<input name="participantCount" type="number"
            min={requested ? requested.previousCount + 2 : 2} max={requested?.limit ?? 32} step={2}
            defaultValue={requested ? Math.min(requested.previousCount * 2, requested.limit) : 4} required /></label>
          {comparison && <label>Paired Brier sampling rationale (optional)
            <textarea name="brierPairSamplingRationale" maxLength={2000} rows={2} aria-describedby="brier-pair-design" />
            <small id="brier-pair-design">Explain why assignment pairs in this cohort can be treated as independent and exchangeable.</small>
          </label>}
          {!comparison && <>
          <label>Intervention protocol<textarea name="intervention" maxLength={8000} rows={2} required /></label>
          <label>Comparison protocol<textarea name="comparison" maxLength={8000} rows={2} required /></label>
          <label>Outcome procedure
            <select name="operationalizationId" defaultValue="" required>
              <option value="" disabled>Select a released procedure</option>
              {outcomes.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}
            </select>
          </label>
          <label>Assessment plan<textarea name="assessmentPlan" maxLength={8000} rows={2} required /></label>
          <label>Causal assumptions<textarea name="causalAssumptions" maxLength={8000} rows={2} required /></label>
          </>}
          <TextProvenance rationaleLabel="Protocol rationale" />
          <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
          <div><button className={styles.primaryButton} type="submit">{pending ? "Freezing…" : "Freeze protocol and forecasts"}</button></div>
        </fieldset>
      </form>
    </div>
  </section>;
}

export function StudyWorkspace({ initial }: { initial: StudyResult }) {
  const router = useRouter();
  const [updated, setUpdated] = useState<StudyResult>();
  const [selection, setSelection] = useState<RecordAction>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const token = useRef<HTMLInputElement>(null);
  const data = updated ?? initial;
  const { study, release, participants, outcome, evaluation, comparison } = data;
  const selected = selection && "participantCode" in selection ? selection.participantCode : undefined;
  const formTitle = selection?.action === "assign" ? "Simulated assignment"
    : selection?.action === "implement" ? `Implementation for ${selected}` : `Independent outcome for ${selected}`;
  const actionLabel = selection?.action === "assign" ? "Record assignment"
    : selection?.action === "implement" ? "Save implementation" : "Save independent outcome";

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || pending) return;
    const fields = new FormData(event.currentTarget);
    const receipt = fields.get("lessonReceived");
    setPending(true);
    setError("");
    try {
      const result = await writeRecord<StudyResult>("intervention-studies/records", token.current?.value.trim() ?? "", {
        ...Object.fromEntries(fields), ...selection, studyId: study.id, blindedToAssignment: fields.has("blindedToAssignment"),
        ...(selection.action === "implement" && comparison && { lessonReceived: receipt === "yes" ? true : receipt === "no" ? false : null }),
      });
      setUpdated(result);
      setSelection(undefined);
      setNotice(selection.action === "assign" ? "Simulated assignment recorded." : `Record saved for ${selected}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The study record could not be saved.");
      if (cause instanceof ApiError && cause.status === 409) {
        setUpdated(undefined);
        setSelection(undefined);
        router.refresh();
      }
    } finally {
      setPending(false);
    }
  }

  function select(action: RecordAction) {
    setSelection(action);
    setError("");
    setNotice("");
  }

  return <div className={styles.releaseWorkspace}>
    <div className={styles.formActions}>
      <Link className={styles.secondaryButton} href={frameworkPath(release.domain, release.framework, "releases")}>Scientific releases</Link>
      <a className={styles.secondaryButton} href={`/api/knowledge/intervention-studies?studyId=${study.id}`}>Replay JSON</a>
    </div>
    <section className={styles.graphPanel} aria-labelledby="frozen-protocol-heading">
      <div className={styles.panelHeading}><h2 id="frozen-protocol-heading">Frozen protocol</h2></div>
      <div className={styles.inferenceBody}>
        <p>Pinned release · <a className={styles.acquisitionLink} href={`/api/knowledge/releases/${release.id}`}>Release {release.version} · {release.title}</a></p>
        {comparison && <p>Pinned parent · <a className={styles.acquisitionLink} href={`/api/knowledge/releases/${comparison.parent.id}`}>
          Release {comparison.parent.version} · {comparison.parent.title}</a> · <Link className={styles.acquisitionLink}
          href={interventionStudyPath({ studyId: comparison.sourceStudyId })}>Source study</Link></p>}
        <p>{study.participantCount} simulated participants · Balanced assignment in pairs · Analysis by assigned arm</p>
        <h3>Intervention arm</h3><p className={styles.reviewText}>{study.protocol.intervention}</p>
        <h3>Comparison arm</h3><p className={styles.reviewText}>{study.protocol.comparison}</p>
        <h3>{outcome.label}</h3><p className={styles.reviewText}>{outcome.procedure}</p>
        <p className={styles.reviewText}>{study.protocol.assessmentPlan}</p>
        <h3>Causal assumptions</h3><p className={styles.reviewText}>{study.protocol.causalAssumptions}</p>
        <details className={styles.reviewProvenance}>
          <summary>Protocol provenance</summary>
          <p>{study.provenance.author} · {study.provenance.source}</p>
          <p>{study.provenance.rationale}</p>
          <p className={styles.hash}>Release SHA-256 <code>{study.forecast.releaseSha256}</code></p>
          {comparison && <p className={styles.hash}>Parent SHA-256 <code>{comparison.parentForecast.releaseSha256}</code></p>}
          <time dateTime={study.provenance.createdAt}>{study.provenance.createdAt}</time>
        </details>
      </div>
    </section>
    <section className={styles.graphPanel} aria-labelledby="study-evaluation-heading">
      <div className={styles.panelHeading}><h2 id="study-evaluation-heading">Forecast and evaluation</h2></div>
      <div className={styles.inferenceBody}>
        <p role={evaluation.matchesFrozenForecast ? "status" : "alert"}>
          {evaluation.matchesFrozenForecast
            ? comparison ? "Both pinned releases reproduce the frozen forecasts." : "Pinned release replay matches the frozen forecasts."
            : "Pinned release replay differs from the frozen forecasts."}
        </p>
        {comparison ? <ComparativeResults data={data} /> : <>
        <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Study arm results">
          <table>
            <thead><tr><th scope="col">Arm</th><th scope="col">Forecast positive</th><th scope="col">Assigned</th>
              <th scope="col">Delivered as assigned</th><th scope="col">Scored</th><th scope="col">Observed positive</th>
              <th scope="col">Observed minus forecast</th></tr></thead>
            <tbody>{evaluation.arms.map((arm) => <tr key={arm.arm}>
              <th scope="row">{armLabels[arm.arm]}</th>
              <td>{percent.format(study.forecast.positiveProbability[arm.arm])}</td>
              <td>{arm.assigned}</td><td>{arm.deliveredAsAssigned}</td><td>{arm.scored}</td>
              <td>{arm.observedPositiveRate === null ? "Pending" : `${arm.positive}/${arm.scored} (${percent.format(arm.observedPositiveRate)})`}</td>
              <td>{arm.observedMinusForecast === null ? "Pending" : `${points.format(arm.observedMinusForecast * 100)} pp`}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p>Forecast difference {points.format(study.forecast.riskDifference * 100)} percentage points</p>
        {evaluation.observedRiskDifference !== null && <p>
          Observed difference {points.format(evaluation.observedRiskDifference * 100)} percentage points
        </p>}
        </>}
      </div>
    </section>
    {comparison && evaluation.canDecide && <StudyComparisonDecision studyId={study.id} parent={comparison.parent}
      successor={release} decision={comparison.decision} previousDecision={comparison.previousDecision}
      requestedStudyId={comparison.requestedStudyId} canExpandCohort={comparison.canExpandCohort}
      activationPath={`${frameworkPath(release.domain, release.framework, "releases")}&interventionStudyId=${encodeURIComponent(study.id)}`}
      onConflict={() => { setUpdated(undefined); router.refresh(); }} />}
    {evaluation.complete && evaluation.matchesFrozenForecast && <StudyResearchReview data={data}
      onConflict={() => { setUpdated(undefined); router.refresh(); }} />}
    <section className={styles.graphPanel} aria-labelledby="study-records-heading">
      <div className={styles.panelHeading}><h2 id="study-records-heading">Study records</h2></div>
      <div className={styles.inferenceBody}>
        {notice && <p role="status">{notice}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {!participants.length && <div><button type="button" className={styles.primaryButton} disabled={pending}
          onClick={() => select({ action: "assign" })}>Generate simulated assignment</button></div>}
        {selection && <form method="post" onSubmit={record} className={styles.editForm} key={formTitle}>
          <fieldset disabled={pending} className={styles.factorDraft}>
            <legend>{formTitle}</legend>
            {selection.action === "implement" && <>
              <label>Delivered arm<select name="deliveredArm" defaultValue="" required>
                <option value="" disabled>Select delivery</option>
                {Object.entries(armLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select></label>
              {comparison && <label>Received the lesson<select name="lessonReceived" defaultValue="" required>
                <option value="" disabled>Select receipt</option>
                <option value="yes">Yes</option><option value="no">No</option>
              </select></label>}
              <label>Implementer<input name="implementer" maxLength={250} required /></label>
            </>}
            {selection.action === "score" && <>
              <label>Scored outcome<select name="observedValue" defaultValue="" required>
                <option value="" disabled>Select an outcome</option>
                <option value="positive">Positive</option><option value="negative">Negative</option>
              </select></label>
              <label>Independent scorer<input name="scorer" maxLength={250} required /></label>
              <label><input name="blindedToAssignment" type="checkbox" required /> Scorer was blinded to assignment</label>
            </>}
            <TextProvenance rationaleLabel="Record rationale" />
            <label>Editor token<input ref={token} type="password" autoComplete="off" required /></label>
            <div className={styles.formActions}>
              <button className={styles.primaryButton} type="submit">{pending ? "Saving…" : actionLabel}</button>
              <button className={styles.secondaryButton} type="button" onClick={() => setSelection(undefined)}>Cancel</button>
            </div>
          </fieldset>
        </form>}
        {participants.length > 0 && <div className={`${styles.inferenceTable} ${styles.historyTable}`}
          role="region" tabIndex={0} aria-label="Participant records">
          <table>
            <thead><tr><th scope="col">Participant</th><th scope="col">Assigned arm</th>
              <th scope="col">Implementation</th><th scope="col">Independent outcome</th></tr></thead>
            <tbody>{participants.map(({ code, assignedArm, implementation, outcome }) => <tr key={code}>
              <th scope="row">{code}</th>
              <td>{armLabels[assignedArm]}</td>
              <td>{implementation ? <>
                {armLabels[implementation.deliveredArm]}<small>{implementation.implementer}</small>
                {implementation.lessonReceived !== null && <small>{implementation.lessonReceived ? "Lesson received" : "Lesson not received"}</small>}
              </> : <button className={styles.secondaryButton} type="button" disabled={pending}
                onClick={() => select({ action: "implement", participantCode: code })}>Record implementation for {code}</button>}</td>
              <td>{outcome ? <>
                {outcome.observedValue === "positive" ? "Positive" : "Negative"}<small>{outcome.scorer}</small>
              </> : implementation ? <button className={styles.secondaryButton} type="button" disabled={pending}
                onClick={() => select({ action: "score", participantCode: code })}>Record outcome for {code}</button> : "Pending implementation"}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </div>
    </section>
  </div>;
}

function ComparativeResults({ data }: { data: StudyResult }) {
  const { study, comparison } = data;
  if (!comparison) return null;
  return <>
    <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Comparison study arm results">
      <table>
        <thead><tr><th scope="col">Assigned arm</th><th scope="col">Parent forecast</th><th scope="col">Successor forecast</th>
          <th scope="col">Observed positive</th><th scope="col">Successor receipt forecast</th><th scope="col">Observed receipt</th></tr></thead>
        <tbody>{comparison.arms.map((arm) => <tr key={arm.arm}>
          <th scope="row">{armLabels[arm.arm]}</th>
          <td>{percent.format(comparison.parentForecast.positiveProbability[arm.arm])}</td>
          <td>{percent.format(study.forecast.positiveProbability[arm.arm])}</td>
          <td>{arm.observedPositiveRate === null ? `Pending (${arm.scored}/${arm.assigned} scored)` : `${arm.positive}/${arm.scored} (${percent.format(arm.observedPositiveRate)})`}</td>
          <td>{percent.format(comparison.receiptForecast[arm.arm])}</td>
          <td>{arm.receiptRecorded ? `${arm.received}/${arm.receiptRecorded} recorded` : "Pending"}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {comparison.brier && <>
      <p>Mean Brier score across all scored outcomes · Parent {comparison.brier.parent.toFixed(3)} · Successor {comparison.brier.successor.toFixed(3)}. Lower is better.</p>
      {comparison.pairedBrier && <p>Paired Brier difference (parent minus successor) {brierNumber.format(comparison.pairedBrier.difference)}.
        {" "}{comparison.pairedBrier.standardError === undefined ? "Paired standard error unavailable." :
          `Paired standard error ${brierNumber.format(comparison.pairedBrier.standardError)} across ${comparison.pairedBrier.pairCount} assignment pairs.`}
      </p>}
      {study.protocol.brierPairSamplingRationale && <p>Paired sampling rationale · {study.protocol.brierPairSamplingRationale}</p>}
      <ComparisonReportDetails
        context={comparison.comparisonInputs?.metricContext}
        limit="Brier scores measure predictive accuracy on the recorded participants. Estimating a causal effect requires a separate analysis."
        uncertainty={[{ report: comparison.uncertaintyReport }]} />
    </>}
  </>;
}
