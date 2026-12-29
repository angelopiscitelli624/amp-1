"use client";

import { useState } from "react";
import { BinaryFactorTable } from "./binary-factor-table";
import { replayBinaryEvidenceUpdates, type compareBinaryModels } from "./graph-model";
import styles from "./workspace.module.css";

type Model = Awaited<ReturnType<typeof compareBinaryModels>>["numerator"];
type Trace = Awaited<ReturnType<typeof replayBinaryEvidenceUpdates>>["trace"];
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });
const signed = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 4 });

export function BinaryEvidenceTrace({ model, evidenceIds }: { model: Model; evidenceIds: string[] }) {
  const variables = model.variables.filter(({ id }) => model.posteriors && Object.hasOwn(model.posteriors, id));
  const [selected, setSelected] = useState(variables[0]?.id ?? "");
  const [trace, setTrace] = useState<Trace>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const releaseHref = `/api/knowledge/releases/${model.release.id}`;
  const labels = new Map(model.variables.map(({ id, label }) => [id, label]));

  async function run() {
    setBusy(true);
    setTrace(undefined);
    setError("");
    try {
      setTrace((await replayBinaryEvidenceUpdates(model.release, evidenceIds, selected)).trace);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The binary evidence trace could not be replayed.");
    } finally {
      setBusy(false);
    }
  }

  return <section className={styles.modelComparison} aria-label={`Evidence updates for ${model.release.title}`}>
    <h4>Evidence updates for {model.release.title}</h4>
    <p>These probabilities describe a latent variable within this release. Each update depends on the preceding observations.</p>
    {model.posteriors === null ? <p>The selected observations have zero joint support in this release.</p> : <>
      <label>Latent variable{" "}
        <select value={selected} disabled={busy} onChange={(event) => {
          setSelected(event.target.value);
          setTrace(undefined);
          setError("");
        }}>
          {variables.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>{" "}
      <button type="button" className={styles.secondaryButton} disabled={busy || !selected} onClick={() => void run()}>
        {busy ? "Replaying…" : "Trace evidence updates"}
      </button>
    </>}
    {error && <p role="alert">{error}</p>}
    {trace && <>
      <p role="status"><strong>{trace.target.label}</strong> · Prior {percent.format(trace.prior.active)} · Posterior {percent.format(trace.posterior.active)}</p>
      <p><a href={releaseHref} title={model.release.snapshotSha256}>Pinned release</a> · Evidence trace v{trace.version}</p>
      <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Ordered latent probability updates">
        <table>
          <thead><tr><th scope="col">Observation</th><th scope="col">Active before</th><th scope="col">Active after</th>
            <th scope="col">Change (pp)</th><th scope="col">Log-odds change</th></tr></thead>
          <tbody>{trace.steps.map(({ observation, factor, before, after, percentagePointChange, logOddsChange, logOddsUnavailableReason }) =>
            <tr key={observation.id}>
              <th scope="row">
                <a href={`/api/knowledge/measurement/observations/${observation.id}`}>
                  {factor.kind === "observation" ? factor.label : observation.operationalizationId} · {observation.observedValue}
                </a>
                <p>Scope {factor.variableIds.map((id) => labels.get(id) ?? id).join(", ")}</p>
                <p><a href={releaseHref}>Released likelihood factor</a> <code>{factor.source.snapshotPointer}</code><br />
                  <a href={releaseHref}>Frozen operationalization</a> <code>{observation.operationalizationId}</code></p>
                <BinaryFactorTable factor={factor} labels={labels} />
              </th>
              <td>{percent.format(before.active)}</td>
              <td>{percent.format(after.active)}</td>
              <td>{signed.format(percentagePointChange)}</td>
              <td>{logOddsChange === null ? logOddsUnavailableReason : signed.format(logOddsChange)}</td>
            </tr>,
          )}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
