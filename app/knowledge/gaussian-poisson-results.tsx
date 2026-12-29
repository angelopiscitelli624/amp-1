import { useState } from "react";
import type { compileGaussianPoisson } from "@/src/knowledge/gaussian-poisson-composition";
import type { PoissonPriorAlternative } from "@/src/knowledge/poisson-types";
import { replayGaussianPoissonOmissionTrace, replayGaussianPoissonPriorSensitivityTrace, replayGaussianPoissonTrace,
  replayGaussianPoissonTrainingOmissionTrace, runGaussianPoissonRelease } from "./graph-model";
import { PriorSensitivityForm, PriorSensitivityTrace } from "./poisson-prior-sensitivity";
import styles from "./workspace.module.css";

type Model = Awaited<ReturnType<typeof compileGaussianPoisson>>["model"];
type Execution = Awaited<ReturnType<typeof runGaussianPoissonRelease>>;
type Replay = Awaited<ReturnType<typeof replayGaussianPoissonTrace>>;
type OmissionReplay = Awaited<ReturnType<typeof replayGaussianPoissonOmissionTrace>>;
type TrainingOmissionReplay = Awaited<ReturnType<typeof replayGaussianPoissonTrainingOmissionTrace>>;
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });
const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5, signDisplay: "exceptZero" });
const releaseHref = (id: string) => `/api/knowledge/releases/${id}`;
const evidenceHref = (id: string) => `/api/knowledge/dataset-evidence/${id}`;

function TrainingOmission({ replay }: { replay: TrainingOmissionReplay }) {
  const { trace, request, output: { prediction } } = replay;
  const { predictor } = trace;
  const measures = [
    ["mean", `Predictive mean (${prediction.unit})`],
    ["variance", `Predictive variance (${prediction.unit})²`],
    ["conditionalCountVariance", "Conditional count variance"],
    ["coefficientVariance", "Coefficient variance"],
    ["predictorVariance", "Gaussian predictor variance contribution"],
    ["logPredictiveMass", "Log predictive mass"],
  ] as const;
  return <section aria-label="Poisson training-row omission">
    <h4>Poisson training-row omission</h4>
    <p><a href={releaseHref(request.release.id)} title={request.release.snapshotSha256}>Pinned composition</a>
      {" · "}<a href={evidenceHref(prediction.countEvidenceId)}>Held-out count</a>{" · "}Trace v{trace.version}</p>
    <p>Fixed Gaussian predictor mean {number.format(predictor.mean)} {predictor.unit}
      {" · "}Variance {number.format(predictor.variance)} ({predictor.unit})²</p>
    <p>Each refit keeps the released priors, mapping, exposure, and held-out count fixed.
      Parentheses show the full-fit value minus the refit value.</p>
    <div className={styles.inferenceTable}><table>
      <thead><tr><th scope="col">Omitted training row</th>
        {measures.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">Full fit</th>{measures.map(([key]) => <td key={key}>{number.format(trace.baseline[key])}</td>)}</tr>
        {trace.omissions.map(({ omitted, ...row }) => <tr key={omitted.bindings[0].pin.id}>
          <th scope="row">{omitted.rowKey}
            <ul>{omitted.bindings.map(({ role, pin }) => <li key={role}><a href={evidenceHref(pin.id)}>{role}</a></li>)}</ul>
            {row.status === "estimated" && row.diagnostics.map(({ message }) => <p key={message}>{message}</p>)}
          </th>
          {row.status === "estimated" ? measures.map(([key]) =>
            <td key={key}>{number.format(row.refit[key])} ({signed.format(row.change[key])})</td>)
            : <td colSpan={measures.length}>Unavailable. {row.reason.message}</td>}
        </tr>)}
      </tbody>
    </table></div>
  </section>;
}

function ObservationOmission({ replay, gaussianUnit }: { replay: OmissionReplay; gaussianUnit: string }) {
  const { trace, request, output: { prediction } } = replay;
  const measures = [
    ["gaussianMean", `Gaussian mean (${gaussianUnit})`],
    ["gaussianVariance", `Gaussian variance (${gaussianUnit})²`],
    ["mean", `Predictive mean (${prediction.unit})`],
    ["variance", `Predictive variance (${prediction.unit})²`],
    ["predictorVariance", `Gaussian predictor contribution (${prediction.unit})²`],
    ["logPredictiveMass", "Log predictive mass"],
  ] as const;
  return <section aria-label="Gaussian observation omission">
    <h4>Gaussian observation omission</h4>
    <p><a href={releaseHref(request.release.id)} title={request.release.snapshotSha256}>Pinned composition</a>
      {" · "}Trace v{trace.version}</p>
    <p>Each row shows sensitivity to one observation given the remaining evidence. The Poisson fit, mapping, exposure, and held-out count
      stay fixed. Parentheses show the full-selection value minus the value after omission.</p>
    <div className={styles.inferenceTable}><table>
      <thead><tr><th scope="col">Gaussian observation omitted</th>
        {measures.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">Full selection</th>{measures.map(([key]) => <td key={key}>{number.format(trace.baseline[key])}</td>)}</tr>
        {trace.omissions.map((row) => {
          const { pin } = row.omitted;
          return <tr key={pin.id}>
            <th scope="row"><a href={evidenceHref(pin.id)}>{pin.observation.rowKey} · {number.format(pin.observation.value)} {pin.observation.unit}</a>
              {row.status === "estimated" && row.diagnostics.map(({ message }) => <p key={message}>{message}</p>)}
            </th>
            {row.status === "estimated" ? measures.map(([key]) =>
              <td key={key}>{number.format(row.without[key])} ({signed.format(row.change[key])})</td>)
              : <td colSpan={measures.length}>Unavailable. {row.reason.message}</td>}
          </tr>;
        })}
      </tbody>
    </table></div>
  </section>;
}

function PredictionTrace({ replay }: { replay: Replay }) {
  const { trace: { version, source, mapping, target, unavailable }, request, output } = replay;
  const { prediction } = output;
  const measurement = target.measurement.source.measurementModel;
  const inputRoles = [
    { label: "Exposure (prediction)", input: target.exposure },
    { label: "Recorded covariate (compatibility)", input: target.compatibilityCovariate },
    { label: "Held-out count (scoring)", input: target.scoringOutcome },
  ];
  return <section aria-label="Gaussian-to-Poisson prediction trace">
    <h4>Gaussian-to-Poisson prediction trace</h4>
    <p><a href={releaseHref(request.release.id)} title={request.release.snapshotSha256}>Pinned composition</a>
      {" · "}Trace v{version} · {request.identity.method.kind} v{request.identity.method.version}</p>
    <h5>Gaussian source and conditioning</h5>
    <p><a href={releaseHref(source.release.id)} title={source.release.snapshotSha256}>Pinned Gaussian release</a>
      {" · "}<code>{source.equationPointer}</code> · {source.referencePeriod.start} to {source.referencePeriod.end}</p>
    <p>{source.assumptions}</p>
    <p>{source.conditioning.length ? "Conditioned Gaussian" : "Prior Gaussian"} mean {number.format(source.gaussian.mean)} {mapping.unit}
      {" · "}Variance {number.format(source.gaussian.variance)} ({mapping.unit})²</p>
    {source.conditioning.length > 0 && <ul>{source.conditioning.map(({ pin, measurement, transformation }) => <li key={pin.id}>
      <a href={evidenceHref(pin.id)}>{pin.observation.rowKey} · {number.format(pin.observation.value)} {pin.observation.unit}</a>
      {" · "}{transformation.label} v{transformation.version} · Dataset v{pin.dataset.version}
      {" · "}<a href={releaseHref(measurement.releaseId)}><code>{measurement.snapshotPointer}</code></a>
    </li>)}</ul>}
    <h5>Same-period identity mapping</h5>
    <p>{mapping.semanticCorrespondence}</p>
    <p>{mapping.assumptions}</p>
    <p>Standardize by subtracting {number.format(mapping.center)} and dividing by {number.format(mapping.scale)}.
      Standardized Gaussian mean {number.format(mapping.standardized.mean)} · Variance {number.format(mapping.standardized.variance)}.</p>
    <h5>Poisson forecast and score</h5>
    <p><a href={releaseHref(target.release.id)} title={target.release.snapshotSha256}>Pinned Poisson release</a>
      {" · "}<code>{target.modelSource.snapshotPointer}</code></p>
    <p>{target.assumptions} {target.measurement.assumptions} {measurement &&
      <a href={`/api/knowledge/measurement-models/${measurement.id}?revision=${measurement.revision}`}>
        Direct-count measurement revision {measurement.revision}
      </a>}</p>
    <ul>{inputRoles.map(({ label, input }) => <li key={input.pin.id}>
      <a href={evidenceHref(input.pin.id)}>{label}</a>
      {" · "}{number.format(input.pin.observation.value)} {input.pin.observation.unit}
      {" · "}{input.transformation.label} v{input.transformation.version} · Dataset v{input.pin.dataset.version}
      {" · "}<code>{input.snapshotPointer}</code>
    </li>)}</ul>
    <p><code>log(λ) = log(exposure) + intercept + slope × standardized covariate</code>
      {" · "}Log exposure offset {number.format(target.offset)}.</p>
    <details>
      <summary>Coefficient priors and training evidence</summary>
      <p>Intercept uniform [{target.priors.intercept.lower}, {target.priors.intercept.upper}]. {target.priors.intercept.rationale}</p>
      <p>Slope uniform [{target.priors.slope.lower}, {target.priors.slope.upper}]. {target.priors.slope.rationale}</p>
      <ul>{target.trainingEvidenceIds.map((id) => <li key={id}><a href={evidenceHref(id)}>{id}</a></li>)}</ul>
    </details>
    <p>The held-out count enters the score only. Quadrature averages over the training coefficient posterior and the full mapped Gaussian.</p>
    <p>Total predictive variance {number.format(prediction.variance)} ({prediction.unit})²
      {" · "}Conditional count variance {number.format(prediction.conditionalCountVariance)}
      {" · "}Coefficient variance {number.format(prediction.coefficientVariance)}
      {" · "}Gaussian predictor variance {prediction.predictorVariance === undefined ? "Unavailable" : number.format(prediction.predictorVariance)}
      {" · "}Measurement variance {number.format(target.measurement.variance)}</p>
    <p>{unavailable.attribution} {unavailable.structuralUncertainty}</p>
  </section>;
}

export function GaussianPoissonResults({ model }: { model: Model }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [execution, setExecution] = useState<Execution>();
  const [trace, setTrace] = useState<Replay>();
  const [omission, setOmission] = useState<OmissionReplay>();
  const [trainingOmission, setTrainingOmission] = useState<TrainingOmissionReplay>();
  const [priorOpen, setPriorOpen] = useState(false);
  const [sensitivity, setSensitivity] = useState<Awaited<ReturnType<typeof replayGaussianPoissonPriorSensitivityTrace>>>();
  const [pending, setPending] = useState<"prediction" | "replay" | "omission" | "training-omission" | "prior">();
  const [error, setError] = useState("");
  const prediction = execution?.output.prediction;

  async function predict() {
    setPending("prediction");
    setError("");
    setExecution(undefined);
    setTrace(undefined);
    setOmission(undefined);
    setTrainingOmission(undefined);
    setPriorOpen(false);
    setSensitivity(undefined);
    try {
      setExecution(await runGaussianPoissonRelease(model.release.id, selected));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The composed prediction could not be evaluated.");
    } finally {
      setPending(undefined);
    }
  }

  async function replay(diagnostic: "replay" | "omission" | "training-omission") {
    if (!execution) return;
    setPending(diagnostic);
    setError("");
    try {
      if (diagnostic === "omission") {
        setOmission(undefined);
        setOmission(await replayGaussianPoissonOmissionTrace(execution.request));
      } else if (diagnostic === "training-omission") {
        setTrainingOmission(undefined);
        setTrainingOmission(await replayGaussianPoissonTrainingOmissionTrace(execution.request));
      } else {
        setTrace(undefined);
        setTrace(await replayGaussianPoissonTrace(execution.request));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The diagnostic could not be replayed.");
    } finally {
      setPending(undefined);
    }
  }

  async function replaySensitivity(alternative: PoissonPriorAlternative) {
    if (!execution) return;
    setPending("prior");
    setError("");
    setSensitivity(undefined);
    try {
      setSensitivity(await replayGaussianPoissonPriorSensitivityTrace({
        version: 1, execution: execution.request, countEvidenceId: execution.output.prediction.countEvidenceId, ...alternative,
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Prior sensitivity could not be replayed.");
    } finally {
      setPending(undefined);
    }
  }

  return <section className={styles.inferenceBody} aria-label="Composed count prediction">
    <p>{model.predictionContract.mapping.semanticCorrespondence}</p>
    <p>{model.predictionContract.assumptions}</p>
    {model.evidence.length > 0 && <fieldset disabled={Boolean(pending)}>
      <legend>Gaussian conditioning evidence (optional)</legend>
      {model.evidence.map(({ id, observation }) => <label key={id}>
        <input type="checkbox" checked={selected.includes(id)} onChange={({ target }) => {
          setSelected(target.checked ? [...selected, id] : selected.filter((entry) => entry !== id));
          setExecution(undefined);
          setTrace(undefined);
          setOmission(undefined);
          setTrainingOmission(undefined);
          setPriorOpen(false);
          setSensitivity(undefined);
          setError("");
        }} />
        {observation.rowKey} · {number.format(observation.value)} {observation.unit}
      </label>)}
    </fieldset>}
    <button type="button" className={styles.secondaryButton} disabled={Boolean(pending)} onClick={() => void predict()}>
      {pending === "prediction" ? "Predicting…" : "Predict the held-out count"}
    </button>
    {" "}<a href={`${releaseHref(model.release.id)}/inference`}>Unconditioned prediction JSON</a>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {prediction && <>
      <p role="status">Predictive mean {number.format(prediction.mean)} {prediction.unit}
        {" · "}Observed count {number.format(prediction.observedCount)} · Log predictive mass {number.format(prediction.logPredictiveMass)}</p>
      <button type="button" className={styles.secondaryButton} disabled={Boolean(pending)} onClick={() => void replay("replay")}>
        {pending === "replay" ? "Replaying…" : "Replay composed prediction trace"}
      </button>
      {Boolean(execution?.request.evidence.length) && <>{" "}
        <button type="button" className={styles.secondaryButton} disabled={Boolean(pending)} onClick={() => void replay("omission")}>
          {pending === "omission" ? "Replaying omission…" : "Replay Gaussian observation omission"}
        </button>
      </>}
      <button type="button" className={styles.secondaryButton} disabled={Boolean(pending)} onClick={() => void replay("training-omission")}>
        {pending === "training-omission" ? "Refitting…" : "Replay Poisson training-row omission"}
      </button>
      <button type="button" className={styles.secondaryButton} disabled={Boolean(pending)} aria-expanded={priorOpen}
        onClick={() => {
          setPriorOpen(!priorOpen);
          setSensitivity(undefined);
          setError("");
        }}>
        Coefficient prior sensitivity
      </button>
      {priorOpen && <PriorSensitivityForm intercept={model.interceptPrior} slope={model.covariate.prior}
        disabled={Boolean(pending)} pending={pending === "prior"} onRun={(alternative) => void replaySensitivity(alternative)} />}
      {sensitivity && <PriorSensitivityTrace replay={sensitivity} />}
    </>}
    {trace && <PredictionTrace replay={trace} />}
    {omission && <ObservationOmission replay={omission} gaussianUnit={model.predictionContract.mapping.unit} />}
    {trainingOmission && <TrainingOmission replay={trainingOmission} />}
  </section>;
}
