import { useState } from "react";
import type { ToyInference } from "@/src/knowledge/inference-types";
import { EvidenceDetails } from "./evidence-details";
import { runReleaseInference, type RecordRef } from "./graph-model";
import styles from "./workspace.module.css";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const points = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 1 });

export function InferencePanel({ releaseId, onInspect }: { releaseId: string; onInspect: (record: RecordRef) => void }) {
  const [result, setResult] = useState<ToyInference>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    setBusy(true);
    setError("");
    try {
      setResult(await runReleaseInference(releaseId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The toy inference run failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.compilerPanel} aria-labelledby="inference-heading">
      <div className={styles.panelHeading}>
        <div>
          <h2 id="inference-heading">Toy inference</h2>
          <p>Compare the effect of one simulated signal using illustrative model parameters.</p>
        </div>
        {result ? <a className={styles.secondaryButton} href={`/api/knowledge/releases/${releaseId}/inference?evidenceId=${result.observation.evidence.id}`}
          target="_blank" rel="noreferrer">Inference JSON ↗</a>
          : <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void run()}>
            {busy ? "Running…" : "Run toy inference"}
          </button>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {result && <div className={styles.inferenceBody}>
        <p role="status"><strong>{result.observation.label}.</strong> The signal has likelihood{" "}
          {percent.format(result.observation.likelihood.active)} if supply constraints are active and{" "}
          {percent.format(result.observation.likelihood.inactive)} if inactive.</p>
        <EvidenceDetails evidence={result.observation.evidence} />
        <div className={styles.inferenceTable}>
          <table>
            <caption className={styles.visuallyHidden}>Probability of each variable being active</caption>
            <thead><tr><th scope="col">Variable</th><th scope="col">Input prior</th><th scope="col">Before signal</th>
              <th scope="col">After signal</th><th scope="col">Change</th></tr></thead>
            <tbody>{result.marginals.map((row) => (
              <tr key={row.id} data-observed={row.id === result.observation.variableId}>
                <th scope="row"><button type="button" onClick={() => onInspect({ type: "entity", id: row.source.entityId })}>
                  {row.label}
                </button><small>{row.activeMeaning}</small></th>
                <td>{percent.format(row.priorActive)}</td>
                <td>{percent.format(row.baselineActive)}</td>
                <td>{percent.format(row.posteriorActive)}</td>
                <td>{points.format((row.posteriorActive - row.baselineActive) * 100)} pp</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <details className={styles.frameworkDetails}>
          <summary>Factor weights and release provenance</summary>
          <p>Exact enumeration of {result.model.assignments} assignments · Toy model v{result.model.version} · Compiler v{result.compiler.version}</p>
          <a href={`/api/knowledge/releases/${result.release.id}`}>Release {result.release.version} · Framework revision {result.release.frameworkRevision}</a>
          <p className={styles.hash}>Snapshot SHA-256 <code>{result.release.snapshotSha256}</code></p>
          <ul className={styles.connections}>
            {result.factors.map((factor) => (
              <li key={factor.id}><button type="button" onClick={() => onInspect({ type: "claim", id: factor.source.claimId })}>
                <strong>{factor.label}</strong>
                <span>Weight {factor.weight.whenAllActive} when all participants are active, {factor.weight.otherwise} otherwise.</span>
                <code>{factor.source.snapshotPointer}</code>
              </button></li>
            ))}
          </ul>
        </details>
      </div>}
    </section>
  );
}
