"use client";

import { useState } from "react";
import { replayGaussianOmission } from "../../../knowledge/graph-model";
import styles from "./workspace.module.css";

type Omission = Awaited<ReturnType<typeof replayGaussianOmission>>;
type Model = { id: string; label: string; execution?: Omission["request"] };
type Result = { report: Omission } | { error: string };
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

function OmissionResult({ report, evidence }: { report: Omission; evidence: Record<string, string> }) {
  const { full, omissions, target, request, diagnostics } = report;
  const meanUnit = target.unit === "percent" ? "%" : ` ${target.unit ?? "model units"}`;
  const differenceUnit = target.unit === "percent" ? " pp" : meanUnit;
  return <>
    <p><strong>{target.label}</strong> · All observations<br />
      Posterior mean {number.format(full.mean)}{meanUnit} · Posterior SD {number.format(full.standardDeviation)}{differenceUnit}</p>
    {target.unit === null && <p>The release leaves the target unit unspecified.</p>}
    <p><a href={`/api/knowledge/releases/${request.release.id}`} title={request.release.snapshotSha256}>Pinned scientific release</a>
      {" · "}Diagnostic v{report.version}</p>
    {diagnostics.length > 0 && <ul>{diagnostics.map(({ message, evidenceId, code }) =>
      <li key={`${code}/${evidenceId}`}>{message}</li>)}</ul>}
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead><tr>
          <th scope="col">Omitted observation</th>
          <th scope="col">Mean without</th>
          <th scope="col">SD without</th>
          <th scope="col">Change in mean</th>
        </tr></thead>
        <tbody>{omissions.map(({ omitted, retainedEvidenceIds, without, meanChange }) => {
          const { pin, measurement } = omitted;
          const measurementHref = measurement.measurementModel
            ? `/api/knowledge/measurement-models/${measurement.measurementModel.id}?revision=${measurement.measurementModel.revision}`
            : `/api/knowledge/releases/${measurement.releaseId}`;
          return <tr key={pin.id}>
            <th scope="row">
              <a href={`/api/knowledge/dataset-evidence/${pin.id}`}>{evidence[pin.id] ?? pin.observation.transformationSlug}</a>
              <small><a href={measurementHref}>Measurement binding</a> <code>{measurement.snapshotPointer}</code></small>
              <details>
                <summary>Retained observations</summary>
                <ul>{retainedEvidenceIds.map((id) => <li key={id}>
                  <a href={`/api/knowledge/dataset-evidence/${id}`}>{evidence[id] ?? id}</a>
                </li>)}</ul>
              </details>
            </th>
            <td>{number.format(without.mean)}{meanUnit}</td>
            <td>{number.format(without.standardDeviation)}{differenceUnit}</td>
            <td>{meanChange > 0 ? "+" : ""}{number.format(meanChange === 0 ? 0 : meanChange)}{differenceUnit}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </>;
}

export function ConditioningSensitivity({ models, variableId, evidence, legacy }: {
  models: Model[]; variableId: string; evidence: Record<string, string>; legacy: boolean;
}) {
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState(false);

  async function compare() {
    setBusy(true);
    const next = await Promise.all(models.map(async ({ execution }): Promise<Result> => {
      if (!execution) return { error: "This model's pre-policy conditioning pins are unavailable." };
      try {
        return { report: await replayGaussianOmission(execution, variableId) };
      } catch (error) {
        return { error: error instanceof Error ? error.message : "The conditioning execution could not be replayed." };
      }
    }));
    setResults(next);
    setBusy(false);
  }

  const available = models.some(({ execution }) => execution);
  return <section aria-labelledby="conditioning-sensitivity-heading">
    <h3 id="conditioning-sensitivity-heading">Conditioning sensitivity</h3>
    <p>Each run omits one pre-policy observation. The signed change is the full-evidence posterior mean minus the mean without that observation. Each change depends on the remaining evidence, and the changes need not add up to the full posterior update.</p>
    {legacy && <p>The archived forecast predates execution pins. This diagnostic uses separately pinned runs on the pre-policy evidence.</p>}
    {available ? <button type="button" disabled={busy} onClick={() => void compare()}>
      {busy ? "Replaying conditioning…" : "Compare observation omissions"}
    </button> : <p>Conditioning sensitivity is unavailable because the pre-policy execution pins could not be prepared.</p>}
    {results.length > 0 && <div className={styles.modelGrid} aria-busy={busy}>
      {models.map(({ id, label }, index) => {
        const result = results[index];
        return <article className={styles.model} key={id}>
          <h4>{label}</h4>
          {"report" in result ? <OmissionResult report={result.report} evidence={evidence} /> : <p role="alert">{result.error}</p>}
        </article>;
      })}
    </div>}
  </section>;
}
