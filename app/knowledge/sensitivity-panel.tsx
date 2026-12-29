import { type FormEvent, useEffect, useState } from "react";
import type { ModelSensitivity, ScientificModelSensitivity, SensitivityInputs } from "@/src/knowledge/sensitivity-types";
import { ComparisonReportDetails } from "./comparison-report-details";
import { getModelSensitivity } from "./graph-model";
import styles from "./workspace.module.css";

const fields = [
  ["supplyPrior", "Prior support for supply model"],
  ["supplyActive", "Supply signal if constraints are present"],
  ["supplyInactive", "Supply signal if constraints are absent"],
  ["financingActive", "Financing signal if pressure is elevated"],
  ["financingInactive", "Financing signal if pressure is not elevated"],
] as const;
const name = { supply: "Supply constraints", demand: "Demand and financing", tie: "neither framework" };
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 3 });
const ratio = new Intl.NumberFormat("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 6 });

function runQuery(result: ModelSensitivity, inputs: SensitivityInputs) {
  return new URLSearchParams({
    supplyReleaseId: result.comparison.supply.release.id, demandReleaseId: result.comparison.demand.release.id,
    supplyEvidenceId: result.evidence.supply.id, financingEvidenceId: result.evidence.financing.id,
    ...Object.fromEntries(fields.map(([key]) => [key, String(inputs[key])])),
  });
}

function initialValues(result: ModelSensitivity): SensitivityInputs {
  return {
    supplyPrior: 0.5, supplyActive: result.evidence.supply.likelihood.active, supplyInactive: result.evidence.supply.likelihood.inactive,
    financingActive: result.evidence.financing.likelihood.active, financingInactive: result.evidence.financing.likelihood.inactive,
  };
}

export function SensitivityPanel() {
  const [query, setQuery] = useState(new URLSearchParams());
  const [result, setResult] = useState<ScientificModelSensitivity>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [formRevision, setFormRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getModelSensitivity(query, controller.signal).then(
      (response) => {
        if (!controller.signal.aborted) {
          setResult(response);
          setFormRevision((revision) => revision + 1);
          setBusy(false);
        }
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "Sensitivity analysis could not be loaded.");
          setBusy(false);
        }
      },
    );
    return () => controller.abort();
  }, [query]);

  function run(next: URLSearchParams) {
    setError("");
    setBusy(true);
    setQuery(new URLSearchParams(next));
  }

  function submit(event: FormEvent<HTMLFormElement>, previous: ModelSensitivity) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const inputs = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key)) / 100])) as SensitivityInputs;
    run(runQuery(previous, inputs));
  }

  return (
    <section className={styles.modelComparison} aria-labelledby="sensitivity-heading">
      <h3 id="sensitivity-heading">Joint-evidence sensitivity analysis</h3>
      <p>Test how model priors and signal likelihoods change support. Each run uses temporary assumptions.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {!result && (busy ? <p role="status">Calculating sensitivity…</p> : <div>
        <button type="button" className={styles.secondaryButton} onClick={() => run(query)}>Retry sensitivity analysis</button>
      </div>)}
      {result && <>
        <form key={formRevision} onSubmit={(event) => submit(event, result)} className={styles.editForm}>
          <fieldset disabled={busy}>
            <legend className={styles.visuallyHidden}>Prior and likelihood assumptions</legend>
            <div className={styles.sensitivityInputs}>{fields.map(([key, label]) => (
              <label key={key}>{label} (%)
                <input name={key} type="number" min="0" max="100" step="any" required
                  defaultValue={Number((result.inputs[key] * 100).toPrecision(12))} />
              </label>
            ))}</div>
            <div className={styles.formActions}>
              <button type="submit" className={styles.primaryButton}>{busy ? "Recalculating…" : "Apply assumptions"}</button>
              <button type="button" className={styles.secondaryButton}
                onClick={() => run(runQuery(result, initialValues(result)))}>Stored assumptions</button>
              <button type="button" className={styles.secondaryButton}
                onClick={() => run(runQuery(result, { ...initialValues(result), supplyActive: 0.5, supplyInactive: 0.5 }))}>Neutral supply signal</button>
              <button type="button" className={styles.secondaryButton}
                onClick={() => run(runQuery(result, { ...initialValues(result), financingActive: 0.5, financingInactive: 0.5 }))}>Neutral financing signal</button>
            </div>
          </fieldset>
        </form>
        {!busy && !error && <div className={styles.sensitivityResult} role="status">
          <p>Joint evidence favors <strong>{name[result.evidenceFavors]}</strong> at equal priors.
            {" "}Bayes factor (supply ÷ demand) <strong>{ratio.format(result.comparison.bayesFactorSupplyOverDemand)}</strong>.</p>
          <p>Posterior favors <strong>{name[result.posteriorFavors]}</strong> at the selected prior.
            {" "}Supply {percent.format(result.comparison.supply.posterior)} · Demand {percent.format(result.comparison.demand.posterior)}.</p>
          <p>Break-even supply prior <strong>{percent.format(result.breakEvenSupplyPrior)}</strong>.
            {" "}Below it, demand leads. Above it, supply leads.</p>
          <div className={styles.sensitivityBar} aria-hidden="true">
            <span style={{ width: `${result.breakEvenSupplyPrior * 100}%` }} />
            <i style={{ left: `${result.inputs.supplyPrior * 100}%` }} />
          </div>
          <div className={styles.sensitivityScale} aria-hidden="true"><span>0% · Demand leads</span><span>100% · Supply leads</span></div>
          <p><a href={`/api/knowledge/inference/sensitivity?${runQuery(result, result.inputs)}`}>Pinned sensitivity JSON</a>
            {" · "}<a href={`/api/knowledge/releases/${result.comparison.supply.release.id}`}>Supply release</a>
            {" · "}<a href={`/api/knowledge/releases/${result.comparison.demand.release.id}`}>Demand release</a>
            {" · "}<a href={`/api/knowledge/evidence/${result.evidence.supply.id}`}>Stored supply evidence</a>
            {" · "}<a href={`/api/knowledge/evidence/${result.evidence.financing.id}`}>Stored financing evidence</a>
          </p>
        </div>}
        {!busy && !error && <ComparisonReportDetails context={result.metricContext} />}
      </>}
    </section>
  );
}
