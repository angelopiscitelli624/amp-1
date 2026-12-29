import { type FormEvent, useState } from "react";
import { structuralVariableKey } from "@/src/knowledge/linear-gaussian";
import type { CompositionDiagnostic } from "@/src/knowledge/composition-diagnostics";
import { CompositionDiagnosticAlert } from "./composition-diagnostic";
import { ApiError, runCompositionDraft } from "./graph-model";
import styles from "./workspace.module.css";

type DraftResult = Awaited<ReturnType<typeof runCompositionDraft>>;
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const change = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6, signDisplay: "exceptZero" });

export function CompositionDraftPanel() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; diagnostic?: CompositionDiagnostic }>();
  const [result, setResult] = useState<DraftResult>();

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(undefined);
    setResult(undefined);
    let input: unknown;
    try {
      input = JSON.parse(String(new FormData(event.currentTarget).get("draft")));
    } catch {
      setError({ message: "Enter a valid JSON draft request." });
      return;
    }
    setBusy(true);
    try {
      setResult(await runCompositionDraft(input));
    } catch (cause) {
      setError({ message: cause instanceof Error ? cause.message : "The draft could not be run.",
        diagnostic: cause instanceof ApiError ? cause.compatibilityDiagnostic : undefined });
    } finally {
      setBusy(false);
    }
  }

  return <details className={`${styles.graphPanel} ${styles.frameworkDetails}`}>
    <summary>Draft composition scenarios</summary>
    <div className={styles.inferenceBody}>
      <form className={styles.editForm} method="post" onSubmit={run}>
        <fieldset disabled={busy}>
          <label>Draft request (JSON)
            <small>Provide a version 2, 3, or 4 composition and add outcomes, pinned evidence, and scenarios for the comparison.</small>
            <textarea name="draft" rows={8} spellCheck={false} required onChange={() => { setError(undefined); setResult(undefined); }} />
          </label>
          <div><button type="submit" className={styles.primaryButton}>{busy ? "Running…" : "Run draft"}</button></div>
        </fieldset>
      </form>
      {error && <CompositionDiagnosticAlert {...error} />}
      {result && <>
        <p role="status">Draft run complete. {result.evidence.length} pinned evidence {result.evidence.length === 1 ? "record" : "records"} used for each run.
          {!result.baseline.forecasts.length && " Add outcomes to compare forecasts here."}</p>
        {result.baseline.forecasts.map((baseline, index) => {
          const id = structuralVariableKey(baseline.variable);
          const variable = result.variables.find(({ variableId, source }) => (variableId ?? source.entityId) === id);
          const period = variable?.referencePeriod;
          const label = period ? `${variable.label} · ${period.start} – ${period.end}` : variable?.label ?? id;
          const observation = baseline.observationEntityId;
          const forecastLabel = observation ? `${label} (predicted observation)` : label;
          return <div key={`${id}/${observation ?? ""}`} className={styles.inferenceTable}
            role="region" aria-label={forecastLabel} tabIndex={0}>
            <table>
              <caption>{forecastLabel}{baseline.unit && ` · ${baseline.unit}`}</caption>
              <thead><tr>
                <th scope="col">Scenario</th><th scope="col">Mean</th><th scope="col">Variance</th>
                <th scope="col">{baseline.intervalMethod ? "Approx. 95% predictive interval" : "95% predictive interval"}</th>
                <th scope="col">Mean change</th><th scope="col">Variance change</th>
              </tr></thead>
              <tbody>
                <tr><th scope="row">Baseline</th><td>{number.format(baseline.mean)}</td><td>{number.format(baseline.variance)}</td>
                  <td>{number.format(baseline.predictiveInterval95.lower)} to {number.format(baseline.predictiveInterval95.upper)}</td>
                  <td>—</td><td>—</td></tr>
                {result.scenarios.map(({ id, forecasts }, scenarioIndex) => {
                  const { label, assumptions } = result.inputs.scenarios[scenarioIndex];
                  const forecast = forecasts[index];
                  return <tr key={id}>
                    <th scope="row">{label}<small>{assumptions}</small></th>
                    <td>{number.format(forecast.mean)}</td><td>{number.format(forecast.variance)}</td>
                    <td>{number.format(forecast.predictiveInterval95.lower)} to {number.format(forecast.predictiveInterval95.upper)}</td>
                    <td>{change.format(forecast.meanChange)}</td><td>{change.format(forecast.varianceChange)}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>;
        })}
      </>}
    </div>
  </details>;
}
