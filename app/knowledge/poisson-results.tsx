import { useState } from "react";
import type { CompiledPoisson, PoissonPriorAlternative } from "@/src/knowledge/poisson-types";
import { replayPoissonOmissionTrace, replayPoissonPredictionTrace, replayPoissonPriorSensitivityTrace, runPoissonRelease } from "./graph-model";
import { ComparisonReportDetails } from "./comparison-report-details";
import { PriorSensitivityForm, PriorSensitivityTrace } from "./poisson-prior-sensitivity";
import styles from "./workspace.module.css";

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });
const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5, signDisplay: "exceptZero" });

type ReplayedPrediction = Awaited<ReturnType<typeof replayPoissonPredictionTrace>>;
type ReplayedOmission = Awaited<ReturnType<typeof replayPoissonOmissionTrace>>;
type ReplayedPriorSensitivity = Awaited<ReturnType<typeof replayPoissonPriorSensitivityTrace>>;

function OmissionTrace({ replay }: { replay: ReplayedOmission }) {
  const { trace, request } = replay;
  const measures = ["mean", "variance", "logPredictiveMass"] as const;
  return <section aria-label={`Training-row omission for ${trace.holdout.rowKey}`}>
    <h4>Training-row omission for {trace.holdout.rowKey}</h4>
    <p><a href={`/api/knowledge/releases/${request.release.id}`} title={request.release.snapshotSha256}>Pinned release</a>
      {" · "}Trace v{trace.version}</p>
    <p>Each refit keeps the released priors and holdout fixed. Parentheses show the full-fit value minus the refit value.
      Each change depends on the remaining training rows.</p>
    <table>
      <thead><tr><th scope="col">Training row omitted</th><th scope="col">Predictive mean ({trace.unit})</th>
        <th scope="col">Predictive variance ({trace.unit})²</th><th scope="col">Log predictive mass</th></tr></thead>
      <tbody>
        <tr><th scope="row">Full fit</th>{measures.map((measure) =>
          <td key={measure}>{number.format(trace.baseline[measure])}</td>)}</tr>
        {trace.omissions.map((row) => <tr key={row.omitted.bindings[0].pin.id}>
          <th scope="row">{row.omitted.rowKey}
            <ul>{row.omitted.bindings.map(({ pin }) => <li key={pin.id}>
              <a href={`/api/knowledge/dataset-evidence/${pin.id}`}>{pin.role}</a>
            </li>)}</ul>
            {row.status === "estimated" && row.diagnostics.map(({ code, message }) => <p key={code}>{message}</p>)}
          </th>
          {row.status === "estimated" ? measures.map((measure) =>
            <td key={measure}>{number.format(row.refit[measure])} ({signed.format(row.change[measure])})</td>)
            : <td colSpan={3}>Unavailable. {row.reason.message}</td>}
        </tr>)}
      </tbody>
    </table>
  </section>;
}

function PredictionTrace({ replay }: { replay: ReplayedPrediction }) {
  const { trace, request, output } = replay;
  const { prediction, design, measurement, inputs, unavailable } = trace;
  const measurementPin = measurement.source.measurementModel;
  const releaseHref = `/api/knowledge/releases/${request.release.id}`;
  return <section aria-label={`Prediction trace for ${prediction.rowKey}`}>
    <h4>Prediction trace for {prediction.rowKey}</h4>
    <p><a href={releaseHref} title={request.release.snapshotSha256}>Pinned release</a>
      {" · "}Trace v{trace.version} · {request.identity.method.kind} v{request.identity.method.version}
      {" · "}<code>{trace.source.snapshotPointer}</code></p>
    <p>{trace.assumptions}</p>
    <p>{measurement.assumptions} {measurementPin &&
      <a href={`/api/knowledge/measurement-models/${measurementPin.id}?revision=${measurementPin.revision}`}>
        Direct-count measurement revision {measurementPin.revision}
      </a>}</p>
    <ul>{inputs.map(({ pin, transformation, snapshotPointer }) => <li key={pin.id}>
      <a href={`/api/knowledge/dataset-evidence/${pin.id}`}>{pin.role === "count" ? "Held-out count (scoring)" : pin.role}</a>
      {" · "}{number.format(pin.observation.value)} {pin.observation.unit}
      {" · "}{transformation.label} v{transformation.version} · Dataset v{pin.dataset.version} · <code>{snapshotPointer}</code>
    </li>)}</ul>
    <p><code>log(λ) = log(exposure) + intercept{design.covariate ? " + slope × standardized covariate" : ""}</code></p>
    <p>Log exposure offset {number.format(design.offset)}.
      {design.covariate && ` Standardized covariate (value − ${number.format(design.covariate.center)}) ÷ ${number.format(design.covariate.scale)} = ${number.format(design.covariate.standardized)}.`}</p>
    <p>The coefficient posterior uses {trace.trainingRowCount} training rows. Quadrature averages the Poisson rate and
      the probability of the observed count over that posterior. The held-out count enters the score only.</p>
    <ul>{output.posterior.coefficients.map(({ coefficient, mean, variance }) => <li key={coefficient}>
      {coefficient} posterior mean {number.format(mean)} · Variance {number.format(variance)}
    </li>)}</ul>
    <p>Predictive mean {number.format(prediction.mean)} {measurement.unit} · Observed {number.format(prediction.count)}
      {" · "}Log predictive mass {number.format(prediction.logPredictiveMass)}</p>
    <p>Predictive variance {number.format(prediction.variance)} ({measurement.unit})²
      {" · "}Conditional count {number.format(prediction.conditionalCountVariance)}
      {" · "}Coefficient {number.format(prediction.coefficientVariance)} · Measurement {number.format(measurement.variance)}</p>
    <p>{unavailable.inputAttribution} {unavailable.structuralUncertainty}</p>
  </section>;
}

export function PoissonResults({ model }: { model: CompiledPoisson["model"] }) {
  const [execution, setExecution] = useState<Awaited<ReturnType<typeof runPoissonRelease>>>();
  const [trace, setTrace] = useState<ReplayedPrediction>();
  const [omission, setOmission] = useState<ReplayedOmission>();
  const [sensitivityTarget, setSensitivityTarget] = useState<string>();
  const [sensitivity, setSensitivity] = useState<ReplayedPriorSensitivity>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string>();
  const { specification, release } = model;
  const { interceptPrior, covariate, measurement } = specification;
  const result = execution?.output;

  async function evaluate() {
    setPending("evaluation");
    setError("");
    setTrace(undefined);
    setOmission(undefined);
    setSensitivityTarget(undefined);
    setSensitivity(undefined);
    try {
      setExecution(await runPoissonRelease(release.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The prediction could not be evaluated.");
    } finally {
      setPending(undefined);
    }
  }

  async function replay(countEvidenceId: string, mode: "prediction" | "omission") {
    if (!execution) return;
    setPending(`${mode}:${countEvidenceId}`);
    setTrace(undefined);
    setOmission(undefined);
    setError("");
    try {
      if (mode === "prediction") setTrace(await replayPoissonPredictionTrace(execution.request, countEvidenceId));
      else setOmission(await replayPoissonOmissionTrace(execution.request, countEvidenceId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The Poisson diagnostic could not be replayed.");
    } finally {
      setPending(undefined);
    }
  }

  async function replaySensitivity(countEvidenceId: string, alternative: PoissonPriorAlternative) {
    if (!execution) return;
    setPending(`prior:${countEvidenceId}`);
    setSensitivity(undefined);
    setError("");
    try {
      setSensitivity(await replayPoissonPriorSensitivityTrace({ version: 1, execution: execution.request, countEvidenceId, ...alternative }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Prior sensitivity could not be replayed.");
    } finally {
      setPending(undefined);
    }
  }

  return <div className={styles.inferenceBody}>
    <p>{specification.assumptions}</p>
    <details>
      <summary>Coefficient priors and count measurement</summary>
      <p>Intercept · Uniform [{interceptPrior.lower}, {interceptPrior.upper}]. {interceptPrior.rationale}</p>
      {covariate && <p>Slope · Uniform [{covariate.prior.lower}, {covariate.prior.upper}]. {covariate.prior.rationale}</p>}
      <p>{measurement.assumptions} {" "}
        <a href={`/api/knowledge/measurement-models/${measurement.measurementModel.id}?revision=${measurement.measurementModel.revision}`}>
          Measurement revision {measurement.measurementModel.revision}
        </a>
      </p>
    </details>
    <button className={styles.secondaryButton} type="button" onClick={() => void evaluate()} disabled={Boolean(pending)}>
      {pending === "evaluation" ? "Evaluating…" : "Evaluate held-out counts"}
    </button>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {result && <section aria-label="Held-out count predictions">
      <h3>Held-out count predictions</h3>
      <p>Sum of pointwise log predictive masses {number.format(result.heldOut.score)}.</p>
      <p>Approximate quadrature · {number.format(result.integration.evaluations)} evaluations · Conditional count and coefficient variances in squared {measurement.unit}.</p>
      {result.heldOut.metricContext && <details>
        <summary>Holdout fit diagnostics</summary>
        <p>{result.heldOut.observedZeros} observed zeros · {number.format(result.heldOut.expectedZeros)} expected zeros</p>
        <p>Mean squared standardized residual {number.format(result.heldOut.meanSquaredStandardizedResidual)}</p>
      </details>}
      <ComparisonReportDetails context={result.heldOut.metricContext}
        limit="The diagnostics summarize the recorded holdout. Generalizing the fit requires evaluation on other samples."
        uncertainty={[{ report: result.heldOut.uncertaintyReport }]} />
      {execution?.diagnostics.map(({ message }) => <p key={message}>{message}</p>)}
      <ul>{result.heldOut.predictions.map((row) => <li key={row.countEvidenceId}>
        <a href={`/api/knowledge/dataset-evidence/${row.countEvidenceId}`}>{row.rowKey}</a>
        {` · Observed ${row.count} · Mean ${number.format(row.mean)} · Count variance ${number.format(row.conditionalCountVariance)}`}
        {` · Coefficient variance ${number.format(row.coefficientVariance)} · Log score ${number.format(row.logPredictiveMass)}`}
        {" "}<button className={styles.secondaryButton} type="button" disabled={Boolean(pending)}
          onClick={() => void replay(row.countEvidenceId, "prediction")}>
          {pending === `prediction:${row.countEvidenceId}` ? `Replaying ${row.rowKey}…` : `Replay prediction trace for ${row.rowKey}`}
        </button>
        {" "}<button className={styles.secondaryButton} type="button" disabled={Boolean(pending)}
          onClick={() => void replay(row.countEvidenceId, "omission")}>
          {pending === `omission:${row.countEvidenceId}` ? `Refitting for ${row.rowKey}…` : `Replay training-row omission for ${row.rowKey}`}
        </button>
        {" "}<button className={styles.secondaryButton} type="button" disabled={Boolean(pending)}
          aria-expanded={sensitivityTarget === row.countEvidenceId} onClick={() => {
            setSensitivityTarget(sensitivityTarget === row.countEvidenceId ? undefined : row.countEvidenceId);
            setSensitivity(undefined);
            setError("");
          }}>
          Coefficient prior sensitivity for {row.rowKey}
        </button>
        {sensitivityTarget === row.countEvidenceId && <PriorSensitivityForm intercept={interceptPrior} slope={covariate?.prior}
          disabled={Boolean(pending)} pending={pending === `prior:${row.countEvidenceId}`}
          onRun={(alternative) => void replaySensitivity(row.countEvidenceId, alternative)} />}
        {sensitivity?.trace.inputs.countEvidenceId === row.countEvidenceId && <PriorSensitivityTrace replay={sensitivity} />}
        {trace?.trace.prediction.countEvidenceId === row.countEvidenceId && <PredictionTrace replay={trace} />}
        {omission?.trace.holdout.countEvidenceId === row.countEvidenceId && <OmissionTrace replay={omission} />}
      </li>)}</ul>
      <a href={`/api/knowledge/releases/${release.id}/inference?format=execution-v1`}>Replay request JSON</a>
    </section>}
  </div>;
}
