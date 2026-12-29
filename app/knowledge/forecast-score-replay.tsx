"use client";

import { useState } from "react";
import { replayForecastScoreTrace } from "./graph-model";
import styles from "./comparison-report-details.module.css";

type Replay = Awaited<ReturnType<typeof replayForecastScoreTrace>>;
type Evidence = Replay["trace"]["outcome"];
type Prediction = Replay["trace"]["predictions"][number];
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });

function TraceEvidence({ evidence }: { evidence: Evidence }) {
  const { dataset, observation, transformation, sourceCellCount } = evidence;
  const datasetQuery = new URLSearchParams({ domain: dataset.domain, slug: dataset.slug, version: String(dataset.version) });
  return <li>
    <a href={`/api/knowledge/dataset-evidence/${evidence.id}`}>{dataset.slug} · {observation.rowKey}</a>
    {" · "}{observation.value} {observation.unit} · {dataset.collectionPeriod}
    <br />
    {transformation.label} · Transformation v{transformation.version}
    {" · "}{sourceCellCount ? `${sourceCellCount} archived source cells` : "Source cells unavailable"}
    {" · "}<a href={`/api/knowledge/datasets?${datasetQuery}`}>Pinned dataset v{dataset.version}</a>
  </li>;
}

function EvidenceGroup({ label, evidence }: { label: string; evidence: Evidence[] }) {
  if (!evidence.length) return null;
  return <details>
    <summary>{label} ({evidence.length})</summary>
    <ul>{evidence.map((item) => <TraceEvidence key={item.id} evidence={item} />)}</ul>
  </details>;
}

function PredictiveVariance({ prediction, unit }: { prediction: Prediction; unit: string }) {
  const { varianceTrace, varianceComponents, predictiveInterval95, variableLabels } = prediction;
  if (!varianceTrace) return null;
  const varianceUnit = unit === "percent" ? "percentage points squared" : `(${unit})²`;
  const intervalUnit = unit === "percent" ? "%" : ` ${unit}`;
  const interval = varianceTrace.status === "available" ? varianceTrace.predictiveInterval95 : predictiveInterval95;
  return <details>
    <summary>Predictive variance</summary>
    <p>Nominal 95% predictive interval {number.format(interval.lower)}{intervalUnit} to {number.format(interval.upper)}{intervalUnit}</p>
    {varianceTrace.status === "unavailable" ? <>
      <p>{varianceTrace.reason}</p>
      {varianceComponents?.processVariance !== undefined &&
        <p>Recorded process variance {number.format(varianceComponents.processVariance)} {varianceUnit}</p>}
      {varianceComponents?.measurementVariance !== undefined &&
        <p>Recorded measurement error variance {number.format(varianceComponents.measurementVariance)} {varianceUnit}</p>}
    </> : <>
      <p>The interval is conditional on the released coefficients, independent Gaussian disturbances, and fixed scenario assignments.</p>
      <p>Unquantified uncertainty includes {varianceTrace.unquantified.join(", ")}.</p>
      <ul aria-label="Structural disturbance contributions">{varianceTrace.disturbances.map(({ variableId, source, variance, fixed }) =>
        <li key={variableId}>
          {variableLabels[variableId] ?? variableId} · {number.format(variance)} {varianceUnit}
          {fixed && " · Disturbance removed by fixed assignment"}
          {" · "}<a href={`/api/knowledge/releases/${source.releaseId}`}>Released equation <code>{source.snapshotPointer}</code></a>
        </li>,
      )}</ul>
      <p>Process variance {number.format(varianceTrace.processVariance)} {varianceUnit}</p>
      <p>Measurement error variance {number.format(varianceTrace.measurement.variance)} {varianceUnit}
        {" · "}<a href={varianceTrace.measurement.source.measurementModel
          ? `/api/knowledge/measurement-models/${varianceTrace.measurement.source.measurementModel.id}?revision=${varianceTrace.measurement.source.measurementModel.revision}`
          : `/api/knowledge/releases/${varianceTrace.measurement.source.releaseId}`}>
          Measurement binding <code>{varianceTrace.measurement.source.snapshotPointer}</code>
        </a></p>
      <p>Total predictive variance {number.format(varianceTrace.totalVariance)} {varianceUnit}</p>
    </>}
  </details>;
}

function ScoreTrace({ result }: { result: Replay }) {
  const { trace, scores, baselineScore } = result;
  return <div role="group" aria-label="Archived forecast score trace">
    <p role="status">{trace.verification === "regenerated-predictions"
      ? "Replay reproduced the archived predictions and scores."
      : "Replay recomputed the scores from the archived predictions."}</p>
    <p>Archived forecast score trace v{trace.version}</p>
    {trace.limitations.map((note) => <p key={note}>{note}</p>)}
    {trace.archive && <details>
      <summary>Recorded assumptions and limitations</summary>
      {trace.archive.timeHorizon && <p>{trace.archive.timeHorizon.start} to {trace.archive.timeHorizon.end}</p>}
      <p>{trace.archive.scenario.assumptions}</p>
      {trace.archive.design && <p>{trace.archive.design}</p>}
      <p>{trace.archive.limitations}</p>
      <p><a href={trace.archive.href}>Archived evaluation or registration</a>
        {" · "}<a href={trace.archive.scenario.sourceUrl}>Scenario source</a></p>
    </details>}
    <EvidenceGroup label="Observed outcome used only for scoring" evidence={[trace.outcome]} />
    {trace.predictions.map((prediction, index) => {
      const { release, model, variableLabels, measurement, scenario, training, conditioning, benchmark } = prediction;
      const score = scores[index];
      const name = (id: string) => variableLabels[id] ?? id;
      return <details key={release.id}>
        <summary>{model.label} · Release v{release.version}</summary>
        <p><a href={`/api/knowledge/releases/${release.id}`}>Pinned release and model revision {model.revision}</a>
          {" · "}<code>{release.snapshotSha256}</code></p>
        <p>Replayed observed minus forecast {score.observedMinusForecast}</p>
        {score.absoluteError !== undefined && <p>Absolute error {score.absoluteError}
          {" · "}{score.withinPredictiveInterval ? "Inside" : "Outside"} the 95% predictive interval</p>}
        {prediction.limitations.map((note) => <p key={note}>{note}</p>)}
        <PredictiveVariance prediction={prediction} unit={trace.outcome.observation.unit} />
        <details>
          <summary>Released equations and assumptions</summary>
          <p>{model.specification.assumptions}</p>
          {model.specification.causalAssumptions && <ul>
            <li>{model.specification.causalAssumptions.causalDirection}</li>
            <li>{model.specification.causalAssumptions.disturbanceIndependence}</li>
            <li>{model.specification.causalAssumptions.nonTargetInvariance}</li>
          </ul>}
          <ul>{model.specification.equations.map(({ variable, referencePeriod, intercept, parents, noiseVariance }, equationIndex) =>
            <li key={equationIndex}>{name(variable.entityId)}{referencePeriod && ` (${referencePeriod.start} to ${referencePeriod.end})`}
              {" = "}{intercept}{parents.map(({ entityId, coefficient }) => ` + (${coefficient} × ${name(entityId)})`).join("")}
              {" · "}Disturbance variance {noiseVariance}
            </li>)}</ul>
        </details>
        {measurement && <details>
          <summary>Selected measurement definition</summary>
          <p>{name(measurement.target.entityId)} · Definition revision {measurement.target.revision} · {measurement.unit}</p>
          <p>Intercept {measurement.intercept ?? 0} · Loading {measurement.loading ?? 1} · Variance {measurement.variance}</p>
          <p>{measurement.assumptions}</p>
          <p><code>{measurement.source.snapshotPointer}</code></p>
        </details>}
        {scenario && <details>
          <summary>Fixed scenario inputs</summary>
          <ul>{scenario.interventionAssignments.map(({ entityId, value }, assignmentIndex) => <li key={entityId}>
            {name(entityId)} · Reference {scenario.referenceAssignments[assignmentIndex].value} · Scenario {value}
          </li>)}</ul>
        </details>}
        <EvidenceGroup label="Conditioning observations" evidence={conditioning} />
        <EvidenceGroup label="Released training evidence" evidence={training} />
        {benchmark && <details>
          <summary>Prior-year observed benchmark</summary>
          <p>The prior-year observation supplies the fixed seasonal offset and is scored as the seasonal benchmark.</p>
          {baselineScore && <p>Observed minus benchmark {baselineScore.observedMinusForecast}
            {" · "}Absolute error {baselineScore.absoluteError}</p>}
          <ul><TraceEvidence evidence={benchmark} /></ul>
        </details>}
      </details>;
    })}
  </div>;
}

export function ForecastScoreReplay({ inputs, archive }: { inputs: object; archive?: Record<string, string> }) {
  const [result, setResult] = useState<Replay>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function replay() {
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      setResult(await replayForecastScoreTrace(inputs, archive));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The archived forecast score could not be replayed.");
    } finally {
      setBusy(false);
    }
  }

  return <div className={styles.report}>
    <button type="button" disabled={busy} onClick={() => void replay()}>
      {busy ? "Replaying…" : "Replay score and show trace"}
    </button>
    {error && <p role="alert">{error}</p>}
    {result && <ScoreTrace result={result} />}
  </div>;
}
