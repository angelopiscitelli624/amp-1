import { type FormEvent, useState } from "react";
import type { CompiledLinearGaussian } from "@/src/knowledge/compiler-types";
import { structuralVariableKey } from "@/src/knowledge/linear-gaussian";
import type { LinearGaussianCausalAssumptions } from "@/src/knowledge/structural-model-types";
import { runInterventionForecast } from "./graph-model";
import styles from "./workspace.module.css";

type Forecast = Awaited<ReturnType<typeof runInterventionForecast>>;
const forecastNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });

export function InterventionForecastPanel({ release, variables, causalAssumptions }: {
  release: CompiledLinearGaussian["release"];
  variables: CompiledLinearGaussian["variables"];
  causalAssumptions: LinearGaussianCausalAssumptions;
}) {
  const [forecast, setForecast] = useState<Forecast>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { causalDirection, disturbanceIndependence, nonTargetInvariance, interventionTargets } = causalAssumptions;
  const labels = new Map(variables.map(({ label, source, variableId, population, referencePeriod }) => {
    const period = referencePeriod && `${referencePeriod.start} to ${referencePeriod.end}`;
    return [variableId ?? source.entityId, [label, population?.label, period].filter(Boolean).join(" · ")];
  }));
  const fixed = new Set(forecast?.assignments.map(structuralVariableKey));
  const forecastRows = forecast?.variables.map(({ source, variableId, referencePeriod }, index) => ({
    id: variableId ?? source.entityId, index, referencePeriod,
  })) ?? [];
  if (forecast?.laggedEffects) {
    forecastRows.sort((left, right) => (left.referencePeriod?.start ?? "").localeCompare(right.referencePeriod?.start ?? ""));
  }
  const laggedEffects = forecast?.laggedEffects?.filter(({ contribution }) => contribution !== 0) ?? [];

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const assignments = interventionTargets.flatMap(({ entityId, referencePeriod, population }) => {
      const target = { entityId, referencePeriod, population };
      const value = String(data.get(structuralVariableKey(target)) ?? "").trim();
      return value === "" ? [] : [{ ...target, value: Number(value) }];
    });
    if (assignments.length === 0 || assignments.some(({ value }) => !Number.isFinite(value))) {
      setError("Enter a finite value for at least one intervention target.");
      return;
    }
    setBusy(true);
    setError("");
    setForecast(undefined);
    try {
      setForecast(await runInterventionForecast(release.id, assignments));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The intervention forecast could not be computed.");
    } finally {
      setBusy(false);
    }
  }

  return <section className={styles.inferenceBody} aria-label="Causal assumptions and intervention forecast">
    <h3>Causal assumptions</h3>
    <ul>
      <li><strong>Causal direction</strong> {causalDirection}</li>
      <li><strong>Independent disturbances</strong> {disturbanceIndependence}</li>
      <li><strong>Non-target mechanisms</strong> {nonTargetInvariance}</li>
    </ul>
    {interventionTargets.length > 0 && <form className={styles.editForm} method="post" onSubmit={run}
      onChange={() => { setForecast(undefined); setError(""); }}>
      <fieldset disabled={busy}>
        <legend>Set intervention values</legend>
        <p>Enter a fixed value for each variable you want to intervene on. Leave the others blank.</p>
        {interventionTargets.map((target) => {
          const id = structuralVariableKey(target);
          return <label key={id}>
            {labels.get(id)}
            <small>{target.rationale}</small>
            <input type="number" step="any" name={id} />
          </label>;
        })}
        <div><button type="submit" className={styles.primaryButton}>{busy ? "Forecasting…" : "Forecast intervention"}</button></div>
      </fieldset>
    </form>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {forecast && <div className={styles.inferenceTable} tabIndex={0} role="region" aria-label="Intervention forecast results">
      <table>
        <caption>Forecast under fixed assignments compared with the model baseline</caption>
        <thead><tr>
          <th scope="col">Variable</th><th scope="col">Baseline mean</th><th scope="col">Forecast mean</th>
          <th scope="col">Mean change</th><th scope="col">Forecast variance</th>
        </tr></thead>
        <tbody>{forecastRows.map(({ id, index }) => <tr key={id}>
            <th scope="row">{labels.get(id)}{fixed.has(id) ? " (fixed)" : ""}</th>
            <td>{forecastNumber.format(forecast.baseline.mean[index])}</td>
            <td>{forecastNumber.format(forecast.intervened.mean[index])}</td>
            <td>{forecastNumber.format(forecast.meanChanges[index])}</td>
            <td>{forecastNumber.format(forecast.intervened.covariance[index][index])}</td>
          </tr>)}</tbody>
      </table>
    </div>}
    {forecast?.aggregateEffects && <>
      <h3>Weighted subgroup effects</h3>
      <ul className={styles.connections}>{forecast.aggregateEffects.map(({ variableId, meanChange, contributions }) => (
        <li key={variableId}>
          <strong>{labels.get(variableId)}</strong>
          <p>Aggregate mean change {forecastNumber.format(meanChange)}</p>
          <ul>{contributions.map(({ variableId, weight, subgroupMeanChange, weightedMeanChange }) => (
            <li key={variableId}>
              {labels.get(variableId)} · {forecastNumber.format(weight)} × {forecastNumber.format(subgroupMeanChange)} = {forecastNumber.format(weightedMeanChange)}
            </li>
          ))}</ul>
        </li>
      ))}</ul>
    </>}
    {laggedEffects.length > 0 && <>
      <h3>Effects carried across periods</h3>
      <ul className={styles.connections}>{laggedEffects
        .map(({ sourceVariableId, targetVariableId, coefficient, sourceMeanChange, contribution }) => (
          <li key={`${sourceVariableId}/${targetVariableId}`}>
            <strong>{labels.get(sourceVariableId)} → {labels.get(targetVariableId)}</strong>
            <p>{forecastNumber.format(coefficient)} × {forecastNumber.format(sourceMeanChange)} = {forecastNumber.format(contribution)}</p>
          </li>
        ))}</ul>
    </>}
  </section>;
}
