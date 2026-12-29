import { aduScenarioDefaults, projectAduScenario, type AduScenario } from "@/src/knowledge/adu-scenario-projection";
import { percent, pointChange } from "./format";
import styles from "./policy-lab.module.css";
import type { SavedAduScenario } from "./saved-scenario-storage";

const counts = new Intl.NumberFormat("en-US");

function Projection({ mean, lower, upper }: { mean: number; lower: number; upper: number }) {
  return <><strong>{percent(mean)}</strong><small>{percent(lower)} to {percent(upper)}</small></>;
}

export function SavedScenarioComparison({ scenario, saved, onLoad, onRemove }: {
  scenario: AduScenario;
  saved: SavedAduScenario[];
  onLoad: (entry: SavedAduScenario) => void;
  onRemove: (entry: SavedAduScenario) => void;
}) {
  const columns = saved.map((entry) => ({ entry, projections: projectAduScenario(scenario, entry.uptake, entry.financingShift) }));
  return <section className={styles.savedScenarios} id="saved-scenarios" aria-labelledby="saved-scenarios-title">
    <h3 id="saved-scenarios-title" tabIndex={-1}>Saved scenarios</h3>
    {saved.length === 0 ? <p>Save a scenario above to compare it with the pinned forecasts and the 2025 observation.</p> : <>
      <p id="saved-scenarios-caption">Each model shows projected rent burden and its 95% predictive interval.
        <span className={styles.savedScrollHint}> Scroll across to compare scenarios.</span>
      </p>
      <div className={styles.savedTableScroll} role="region" tabIndex={0} aria-labelledby="saved-scenarios-title">
        <table className={styles.savedTable} aria-describedby="saved-scenarios-caption">
          <thead><tr>
            <th scope="col">Measure</th>
            <th scope="col">Observed 2025 ACS</th>
            <th scope="col">Pinned forecasts</th>
            {saved.map((entry) => <th scope="col" key={entry.id}>
              <span className={styles.savedName}>{entry.name}</span>
              <div className={styles.savedActions}>
                <button type="button" onClick={() => onLoad(entry)} aria-label={`Load ${entry.name}`}>Load</button>
                <button type="button" onClick={() => onRemove(entry)} aria-label={`Remove ${entry.name}`}>Remove</button>
              </div>
            </th>)}
          </tr></thead>
          <tbody>
            <tr>
              <th scope="row">ADU uptake</th>
              <td>—</td>
              <td>{counts.format(aduScenarioDefaults.uptake)}</td>
              {saved.map(({ id, uptake }) => <td key={id}>{counts.format(uptake)}</td>)}
            </tr>
            <tr>
              <th scope="row">Financing shift</th>
              <td>—</td>
              <td>{pointChange(aduScenarioDefaults.financingShift)}</td>
              {saved.map(({ id, financingShift }) => <td key={id}>{pointChange(financingShift)}</td>)}
            </tr>
            {scenario.models.map(({ releaseId, label, pinnedMean, predictionRadius }, index) => <tr key={releaseId}>
              <th scope="row">{label}</th>
              {index === 0 && <td rowSpan={scenario.models.length} className={styles.savedObserved}>
                <strong>{percent(scenario.observed)}</strong><small>Statewide observation</small>
              </td>}
              <td><Projection mean={pinnedMean} lower={pinnedMean - predictionRadius} upper={pinnedMean + predictionRadius} /></td>
              {columns.map(({ entry, projections }) => <td key={entry.id}><Projection {...projections[index]} /></td>)}
            </tr>)}
          </tbody>
        </table>
      </div>
    </>}
  </section>;
}
