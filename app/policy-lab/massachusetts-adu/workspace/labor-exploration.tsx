"use client";

import { useState, type FormEvent } from "react";
import { runCompositionDraft } from "../../../knowledge/graph-model";
import { percent, pointChange } from "../format";
import type { LaborExploration } from "./load-labor-exploration";
import styles from "./workspace.module.css";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const coefficientFormat = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const formatInput = (unit: string, value: number) => unit === "usd" ? currency.format(value) : percent(value);

export function LaborExplorer({ model }: { model: LaborExploration }) {
  const { initial, inputs, outcomes, labor, housing, release } = model;
  const [run, setRun] = useState({ scenario: initial.scenario, means: inputs.map(({ initialMean }) => initialMean) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const means = inputs.map(({ source }) => Number(data.get(source.entityId)));
    setBusy(true);
    setError("");
    try {
      const [scenario] = initial.inputs.scenarios;
      const result = await runCompositionDraft({
        ...initial.inputs, scenarios: [{ ...scenario, inputs: scenario.inputs.map((input, index) => ({ ...input, mean: means[index] })) }],
      });
      setRun({ scenario: result.scenarios[0], means });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The labor comparison could not run.");
    } finally {
      setBusy(false);
    }
  }

  const variableIndices = new Map(initial.baseline.posterior.entityIds.map((id, index) => [id, index]));
  const inputLabel = run.means.map((mean, index) => `${inputs[index].label} ${formatInput(inputs[index].unit, mean)}`).join(" · ");

  return <>
    <p className={styles.laborIntro}>The reference means reproduce the archived ADU forecasts. The employment and income distributions and their effects on rent burden are illustrative.</p>
    <form onSubmit={compare}>
      <fieldset disabled={busy} className={`${styles.controls} ${styles.laborControls}`}>
        <legend>Labor model assumptions</legend>
        {inputs.map(({ source, unit, label, mean, initialMean }) => <label key={source.entityId}>
          {label} {unit === "usd" ? "(USD)" : "(%)"}
          <input type="number" name={source.entityId} defaultValue={initialMean} required min={0}
            max={unit === "percent" ? 100 : undefined} step="any" />
          <span>Model reference {formatInput(unit, mean)}</span>
        </label>)}
        <button type="submit">{busy ? "Comparing…" : "Compare labor assumptions"}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className={styles.sectionFoot}>{error}</p>}
    <p className={styles.sectionFoot} role="status">{inputLabel}</p>
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Labor scenario housing forecasts">
      <table className={styles.table}>
        <caption>Projected 2025 statewide rent burden</caption>
        <thead><tr><th scope="col">Housing forecast</th><th scope="col">Reference</th>
          <th scope="col">With labor assumptions</th><th scope="col">Change</th></tr></thead>
        <tbody>{outcomes.map(({ label, originReleaseId }, index) => {
          const { mean, meanChange, predictiveInterval95 } = run.scenario.forecasts[index];
          return <tr key={originReleaseId}>
            <th scope="row"><a href={`#model-${originReleaseId}`}>{label}</a></th>
            <td>{percent(initial.baseline.forecasts[index].mean)}</td>
            <td>{percent(mean)}<small>95% predictive interval {percent(predictiveInterval95.lower)} to {percent(predictiveInterval95.upper)}</small></td>
            <td><strong>{pointChange(meanChange)}</strong></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Contributions from employment and income">
      <table className={styles.table}>
        <caption>How the labor inputs change each forecast</caption>
        <thead><tr><th scope="col">Mapped labor input</th>
          {outcomes.map(({ label, originReleaseId }) => <th key={originReleaseId} scope="col">{label}</th>)}
        </tr></thead>
        <tbody>{inputs.map(({ label, housingLabel, target, unit, mappingPointer }, inputIndex) => {
          const index = variableIndices.get(target.entityId)!;
          const reference = initial.baseline.posterior.mean[index];
          const alternative = run.scenario.posterior.mean[index];
          return <tr key={target.entityId}>
            <th scope="row">{label}
              <small>{formatInput(unit, reference)} → {formatInput(unit, alternative)} in {housingLabel.replace(/^Housing input · /u, "").toLowerCase()}</small>
              <small><a href={`/api/knowledge/releases/${release.id}`} title={mappingPointer}>Pinned mapping</a></small>
            </th>
            {outcomes.map(({ pathways, originReleaseId, sourcePointer }) => {
              const { coefficient } = pathways[inputIndex];
              return <td key={originReleaseId}>
                <strong>{pointChange((alternative - reference) * coefficient)}</strong>
                <small><a href={`/api/knowledge/releases/${housing.id}`} title={sourcePointer}>
                  {coefficientFormat.format(coefficient)} pp per {unit === "usd" ? "dollar of income" : "employment percentage point"}
                </a></small>
              </td>;
            })}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <details>
      <summary>Model provenance and mapping assumptions</summary>
      <p>{initial.inputs.composition.assumptions}</p>
      <ul className={styles.assumptions}>
        {inputs.map(({ label, source, sourcePointer, transformation, compatibility }) => <li key={source.entityId}>
          <a href={`/api/knowledge/releases/${labor.id}`} title={sourcePointer}>{label} equation</a>
          {" · "}{compatibility.interpretation}
          {" "}Mapping scale {transformation.scale}, offset {transformation.offset}, residual variance {transformation.noiseVariance}.
        </li>)}
      </ul>
      <ul className={styles.links}>
        {[labor, housing, release].map(({ id, title, version }) => <li key={id}>
          <a href={`/api/knowledge/releases/${id}`}>{title} · v{version}</a>
        </li>)}
      </ul>
    </details>
  </>;
}
