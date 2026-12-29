"use client";

import { ComparisonReportDetails } from "./comparison-report-details";

import Link from "next/link";
import { useEffect, useState } from "react";
import { binaryGraphLimits } from "@/src/knowledge/binary-factor-types";
import { readModelPrior } from "@/src/knowledge/model-prior";
import type { ScientificRelease } from "@/src/knowledge/release-types";
import { BinaryEvidenceRecorder, type NamedMeasurementObservation } from "./binary-evidence-recorder";
import { BinaryEvidenceTrace } from "./binary-evidence-trace";
import { BinaryFactorTable } from "./binary-factor-table";
import { binaryComparisonOptions, compareBinaryModels } from "./graph-model";
import { ModelPriorFields } from "./model-prior-fields";
import styles from "./workspace.module.css";

type Comparison = Awaited<ReturnType<typeof compareBinaryModels>>;
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const ratio = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export type ReviewComparisonPins = { parentReleaseId: string; evidenceIds: string[] };

export function BinaryRunPanel(props: { release: ScientificRelease; historyPath: string } & (
  { acquisition: true } | { acquisition?: false; editorToken: string; onTokenChange: (token: string) => void; reviewPins?: ReviewComparisonPins }
)) {
  const { release, historyPath, acquisition } = props;
  const reviewPins = acquisition ? undefined : props.reviewPins;
  const releaseId = release.id;
  const [options, setOptions] = useState<Awaited<ReturnType<typeof binaryComparisonOptions>>>();
  const [recordedEvidence, setRecordedEvidence] = useState<NamedMeasurementObservation[]>([]);
  const [denominatorId, setDenominatorId] = useState(reviewPins?.parentReleaseId ?? "");
  const [evidenceIds, setEvidenceIds] = useState<string[]>(reviewPins?.evidenceIds ?? []);
  const [completed, setCompleted] = useState<{ result: Comparison; query: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [priorProbability, setPriorProbability] = useState("");
  const [priorRationale, setPriorRationale] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    binaryComparisonOptions(releaseId, controller.signal).then(setOptions, (cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Comparison options could not be loaded.");
    });
    return () => controller.abort();
  }, [releaseId]);

  const { binaryFactorGraph, measurement } = release.snapshot;
  const procedures = binaryFactorGraph?.factors.flatMap((factor) => factor.kind === "observation" ? [factor.operationalization] : [])
    ?? (measurement ? [measurement.operationalization] : []);
  const partner = options?.releases.find(({ id }) => id === denominatorId);
  const recordedIds = new Set(recordedEvidence.map(({ id }) => id));
  const evidence = [...recordedEvidence, ...(options?.evidence.filter(({ id }) => !recordedIds.has(id)) ?? [])]
    .filter(({ operationalizationId, id }) => partner?.operationalizationIds.includes(operationalizationId) &&
      (!reviewPins || evidenceIds.includes(id)));
  const canCompare = Boolean(partner) && evidenceIds.length > 0 && (!reviewPins || evidenceIds.length === evidence.length);
  const query = new URLSearchParams({ numeratorReleaseId: releaseId, denominatorReleaseId: denominatorId });
  for (const id of evidenceIds) query.append("evidenceId", id);
  let priorValid = true;
  if (!reviewPins && (priorProbability || priorRationale.trim())) {
    query.set("numeratorModelPrior", priorProbability);
    query.set("modelPriorRationale", priorRationale.trim());
    try {
      readModelPrior(query);
    } catch {
      priorValid = false;
    }
  }
  const result = completed?.result;
  const historyQuery = acquisition || reviewPins ? query.toString() : completed?.query;
  const followUpPath = historyQuery && priorValid ? `${historyPath}&${historyQuery}` : undefined;

  function clearComparison() {
    setCompleted(undefined);
    setError("");
  }

  async function compare() {
    if (!canCompare || !priorValid || busy) return;
    setBusy(true);
    clearComparison();
    try {
      setCompleted({ result: await compareBinaryModels(query), query: query.toString() });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The model comparison failed.");
    } finally {
      setBusy(false);
    }
  }

  const headingId = acquisition ? "acquisition-inputs-heading" : "binary-run-heading";
  return (
    <section className={styles.compilerPanel} aria-labelledby={headingId}>
      <div className={styles.panelHeading}><h2 id={headingId}>{acquisition ? "Acquisition setup" : "Compare binary models"}</h2></div>
      <div className={styles.inferenceBody}>
        {acquisition && <p>Active starting release · Release {release.version} · {release.title}</p>}
        {reviewPins && <p>Compare with the parent release using the observations pinned in the research review.</p>}
        {!props.acquisition && !reviewPins && procedures.length > 0 && <BinaryEvidenceRecorder procedures={procedures}
          editorToken={props.editorToken} onTokenChange={props.onTokenChange}
          onRecord={(observation) => setRecordedEvidence((current) => [observation, ...current])} />}
        {!options && !error && <p role="status">Loading comparable releases…</p>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {options?.releases.length === 0 && <p>No other published model in this domain shares an observation procedure.</p>}
        {Boolean(options?.releases.length) && <fieldset disabled={busy} className={styles.editForm}>
          <legend className={styles.visuallyHidden}>{acquisition ? "Acquisition inputs" : "Comparison inputs"}</legend>
          <label>Second release
            <select value={denominatorId} disabled={Boolean(reviewPins)} onChange={(event) => {
              setDenominatorId(event.target.value); setEvidenceIds([]); clearComparison();
            }}>
              <option value="">Select a release</option>
              {options?.releases.map(({ id, frameworkName, title, version }) =>
                <option key={id} value={id}>{frameworkName} · Release {version} · {title}</option>)}
            </select>
          </label>
          {partner && <fieldset className={styles.binaryEvidence}>
            <legend>{reviewPins ? "Pinned review evidence" : "Compatible evidence"}</legend>
            {evidence.length === 0 && <p>No observations have been recorded for the shared procedures.</p>}
            {evidence.map(({ id, label, observedValue, provenance }) => <label key={id}>
              <input type="checkbox" checked={evidenceIds.includes(id)}
                disabled={Boolean(reviewPins) || (evidenceIds.length >= binaryGraphLimits.observations && !evidenceIds.includes(id))}
                onChange={(event) => {
                  setEvidenceIds(event.target.checked ? [...evidenceIds, id] : evidenceIds.filter((value) => value !== id));
                  clearComparison();
                }} />
              <span>{label} · {observedValue === "positive" ? "Positive" : "Negative"}
                <small>{provenance.source} · {date.format(new Date(provenance.createdAt))}</small>
              </span>
            </label>)}
          </fieldset>}
          {!reviewPins && <ModelPriorFields
            onProbabilityChange={(value) => { setPriorProbability(value); clearComparison(); }}
            onRationaleChange={(value) => { setPriorRationale(value); clearComparison(); }} />}
          <div className={styles.formActions}>
            {acquisition ? (canCompare && followUpPath
              ? <Link href={followUpPath} className={styles.primaryButton}>Load forecast</Link>
              : <button type="button" className={styles.primaryButton} disabled>Load forecast</button>)
              : <button type="button" className={styles.primaryButton} disabled={!canCompare || !priorValid || busy}
                onClick={() => void compare()}>{busy ? "Comparing…" : "Run comparison"}</button>}
            {reviewPins && canCompare && followUpPath && <Link href={followUpPath} className={styles.secondaryButton}>
              Test successor with follow-up evidence
            </Link>}
          </div>
        </fieldset>}
        {result && <section className={styles.modelComparison} aria-labelledby="binary-support-heading">
          <h3 id="binary-support-heading">Model support after evidence</h3>
          <p>Model priors · {result.numerator.release.title} {percent.format(result.numerator.modelPrior)} · {result.denominator.release.title} {percent.format(result.denominator.modelPrior)}</p>
          {result.modelPriorRationale && <p>Model prior rationale · {result.modelPriorRationale}</p>}
          <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Binary model support">
            <table>
              <thead><tr><th scope="col">Release</th><th scope="col">Evidence probability</th><th scope="col">Model support</th></tr></thead>
              <tbody>
                {[result.numerator, result.denominator].map((model) => <tr key={model.release.id}>
                  <th scope="row">{model.release.title}</th>
                  <td>{percent.format(model.evidenceProbability)}</td>
                  <td>{percent.format(model.modelPosterior)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          <p>Bayes factor for the opened release relative to the second release{" "}
            <strong>{result.bayesFactor.infinite ? "Infinite" : result.bayesFactor.value === null
              ? "Outside numeric range" : ratio.format(result.bayesFactor.value)}</strong>.
          </p>
          <ComparisonReportDetails context={result.inputs.metricContext}
            scope={{ evidence: result.evidence.map(({ id, operationalizationId, observedValue }) => ({
              id, operationalizationId, outcome: observedValue, kind: "binary-measurement-observation",
            })) }}
            limit="Model support is conditional on the selected evidence and recorded priors. Predictive validation requires separate observations."
            uncertainty={[{ report: result.uncertaintyReport }]} />
          <div className={styles.binaryAssumptions}>
            {[result.numerator, result.denominator].map((model) => <section key={model.release.id}>
              <h4>{model.release.title} evidence assumptions</h4>
              {model.observationFactors.map((factor) => <BinaryFactorTable key={factor.source.snapshotPointer}
                factor={factor} prior={factor.priorScopeProbabilities} labels={new Map(model.variables.map(({ id, label }) => [id, label]))} />)}
            </section>)}
          </div>
          {[result.numerator, result.denominator].map((model) => model.compiler.mode === "binary-factor-graph" &&
            <BinaryEvidenceTrace key={model.release.id} model={model} evidenceIds={result.inputs.evidenceIds} />)}
          {!reviewPins && followUpPath && <div><Link href={followUpPath} className={styles.secondaryButton}>Open acquisition run</Link></div>}
        </section>}
      </div>
    </section>
  );
}
