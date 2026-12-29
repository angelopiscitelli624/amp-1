"use client";

import { useState } from "react";
import { aduScenarioDefaults, projectAduScenario, type AduScenario } from "@/src/knowledge/adu-scenario-projection";
import { percent, pointChange } from "../format";
import styles from "./workspace.module.css";

const presets = [
  { id: "no-uptake", label: "No additional ADUs", uptake: 0, financingShift: 0 },
  { id: "pinned", label: "Pinned uptake", ...aduScenarioDefaults },
  { id: "higher-uptake", label: "Higher uptake", uptake: 3_200, financingShift: 0 },
  { id: "tighter-financing", label: "Tighter financing", uptake: aduScenarioDefaults.uptake, financingShift: 1 },
];
const number = new Intl.NumberFormat("en-US");

export function ScenarioComparison({ scenario }: { scenario: AduScenario }) {
  const [referenceId, setReference] = useState("no-uptake");
  const [alternativeId, setAlternative] = useState("pinned");
  const reference = presets.find(({ id }) => id === referenceId)!;
  const alternative = presets.find(({ id }) => id === alternativeId)!;
  const prior = projectAduScenario(scenario, reference.uptake, reference.financingShift);
  const after = projectAduScenario(scenario, alternative.uptake, alternative.financingShift);

  return <>
    <div className={styles.controls}>
      <label>Reference scenario
        <select value={referenceId} onChange={(event) => setReference(event.target.value)}>
          {presets.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        <span>{number.format(reference.uptake)} occupied ADUs · {pointChange(reference.financingShift)} mortgage proxy shift</span>
      </label>
      <label>Alternative scenario
        <select value={alternativeId} onChange={(event) => setAlternative(event.target.value)}>
          {presets.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        <span>{number.format(alternative.uptake)} occupied ADUs · {pointChange(alternative.financingShift)} mortgage proxy shift</span>
      </label>
    </div>
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Policy scenario projections">
      <table className={styles.table}>
        <caption>Projected 2025 statewide rent burden</caption>
        <thead><tr>
          <th scope="col">Model</th><th scope="col">Reference</th><th scope="col">Alternative</th><th scope="col">Difference</th>
        </tr></thead>
        <tbody>{after.map(({ releaseId, label, mean, lower, upper }, index) => <tr key={releaseId}>
          <th scope="row"><a href={`#model-${releaseId}`}>{label}</a></th>
          <td>{percent(prior[index].mean)}</td>
          <td>{percent(mean)}<small>95% predictive interval {percent(lower)} to {percent(upper)}</small></td>
          <td><strong>{pointChange(mean - prior[index].mean)}</strong></td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="sr-only" role="status">{alternative.label} versus {reference.label}. {after.map(({ label, mean }, index) =>
      `${label} ${pointChange(mean - prior[index].mean)}.`).join(" ")}</p>
  </>;
}
