import { useState } from "react";
import type { CompiledLinearGaussian } from "@/src/knowledge/compiler-types";
import { resolveOrdinalMeasurement } from "@/src/knowledge/ordinal-measurement";
import { replayOrdinalTrace } from "./graph-model";
import styles from "./workspace.module.css";

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
type Replay = Awaited<ReturnType<typeof replayOrdinalTrace>>;

function OrdinalTraceDetails({ replay, labels }: { replay: Replay; labels: Map<string, string> }) {
  const { trace, request } = replay;
  const { outcome, score } = trace;
  const releaseHref = `/api/knowledge/releases/${request.release.id}`;
  const varianceUnit = outcome.unit ? ` (${outcome.unit})²` : "";
  return <section aria-label="Replayed ordinal response trace">
    <h4>{labels.get(outcome.variableId)}</h4>
    <p><a href={releaseHref} title={request.release.snapshotSha256}>Pinned release</a>
      {" · "}Trace v{trace.version} · {request.identity.method.kind} v{request.identity.method.version}
      {" · "}<a href={releaseHref}><code>{outcome.equation.snapshotPointer}</code></a></p>
    <p>{trace.assumptions}</p>
    <p>Prior mean {number.format(outcome.prior.mean)} {outcome.unit} · Variance {number.format(outcome.prior.variance)}{varianceUnit}</p>
    <p role="status">Posterior mean {number.format(outcome.posterior.mean)} {outcome.unit}
      {" · "}Variance {number.format(outcome.posterior.variance)}{varianceUnit}</p>
    <p>Joint response probability {score.probability === null ? "below the numerical range" : number.format(score.probability)}
      {" · "}Log probability {number.format(score.value)}</p>
    <p>The joint probability integrates the selected response intervals over the released structural prior.</p>
    <ul>{trace.responses.map(({ pin, category, lower, upper, measurement, channel, variableIds, transformation }) => {
      const model = measurement.measurementModel;
      const interval = `(${lower === null ? "−∞" : number.format(lower)}, ${upper === null ? "+∞)" : `${number.format(upper)}]`}`;
      return <li key={pin.id}>
        <p><a href={`/api/knowledge/dataset-evidence/${pin.id}`}>{pin.observation.rowKey} · {category.label} · Code {category.code}</a>
          {" · "}Dataset v{pin.dataset.version} · {transformation.label} v{transformation.version}</p>
        <p>Latent response interval {interval}
          {" · "}{model && <a href={`/api/knowledge/measurement-models/${model.id}?revision=${model.revision}`}>Ordinal measurement revision {model.revision}</a>}
          {" · "}<a href={releaseHref}><code>{measurement.snapshotPointer}</code></a></p>
        <p>{labels.get(variableIds[0])} · Intercept {number.format(channel.intercept)} · Loading {number.format(channel.loading)}
          {" · "}Response error variance {channel.errorVariance}. {channel.assumptions}</p>
      </li>;
    })}</ul>
    {replay.diagnostics.map((diagnostic, index) => <p key={index}>{diagnostic.message}</p>)}
  </section>;
}

export function OrdinalResponsePanel({ model, labels }: { model: CompiledLinearGaussian; labels: Map<string, string> }) {
  const [variableId, setVariableId] = useState(model.joint.entityIds[0] ?? "");
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<Replay>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const channels = model.ordinalMeasurements ?? (model.ordinalMeasurement ? [model.ordinalMeasurement] : []);
  const evidence = model.structuralEvidence?.flatMap((record) => {
    const { channel } = resolveOrdinalMeasurement(channels, record);
    return channel ? [{ record, category: channel.categories.find(({ code }) => code === record.observation.value)! }] : [];
  });

  function clearResult() {
    setResult(undefined);
    setError("");
  }

  async function replay() {
    setBusy(true);
    clearResult();
    try {
      setResult(await replayOrdinalTrace(model.release.id, selected, variableId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The ordinal response trace could not be replayed.");
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="Ordinal response trace">
    <h3>Ordinal response trace</h3>
    {evidence?.length ? <>
      <label>Outcome{" "}
        <select value={variableId} disabled={busy} onChange={(event) => { setVariableId(event.target.value); clearResult(); }}>
          {model.joint.entityIds.map((id) => <option key={id} value={id}>{labels.get(id)}</option>)}
        </select>
      </label>
      <fieldset disabled={busy}>
        <legend>Select ordinal responses</legend>
        {evidence.map(({ record: { id, observation, transformation }, category }) => <div key={id}><label>
          <input type="checkbox" checked={selected.includes(id)} onChange={({ target }) => {
            setSelected(target.checked ? [...selected, id] : selected.filter((entry) => entry !== id));
            clearResult();
          }} />
          {transformation.label} · {observation.rowKey} · {category.label} · Code {category.code}
        </label></div>)}
      </fieldset>
      <button type="button" className={styles.secondaryButton} disabled={busy || !variableId || !selected.length} onClick={() => void replay()}>
        {busy ? "Replaying…" : "Replay ordinal response trace"}
      </button>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {result && <OrdinalTraceDetails replay={result} labels={labels} />}
    </> : <p>This release has no pinned ordinal responses available for replay.</p>}
  </section>;
}
