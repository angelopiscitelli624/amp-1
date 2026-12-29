"use client";

import { useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { aduScenarioDefaults, aduScenarioLimits, projectAduScenario, type AduScenario } from "@/src/knowledge/adu-scenario-projection";
import { percent, pointChange } from "./format";
import styles from "./policy-lab.module.css";
import { SavedScenarioComparison } from "./saved-scenario-comparison";
import {
  emptySavedScenarioSnapshot, readSavedScenarios, removeScenario, saveScenario, savedScenarioSnapshot,
  scenarioNameLimit, subscribeToSavedScenarios, type SavedAduScenario,
} from "./saved-scenario-storage";

const count = new Intl.NumberFormat("en-US");
export function ScenarioExplorer({ scenario }: { scenario: AduScenario }) {
  const [inputs, setInputs] = useState(aduScenarioDefaults);
  const [name, setName] = useState("");
  const [saveStatus, setSaveStatus] = useState("");
  const uptakeInput = useRef<HTMLInputElement>(null);
  const storagePrefix = `policy-lab:massachusetts-adu:scenarios:v1:${scenario.models.map(({ releaseId }) => releaseId).sort().join(":")}:`;
  const savedSnapshot = useSyncExternalStore(subscribeToSavedScenarios, () => savedScenarioSnapshot(storagePrefix), emptySavedScenarioSnapshot);
  const saved = useMemo(() => readSavedScenarios(savedSnapshot), [savedSnapshot]);
  const { uptake, financingShift } = inputs;
  const projections = projectAduScenario(scenario, uptake, financingShift);
  const domain = [scenario.observed, ...projections.flatMap(({ lower, upper, pinnedMean }) => [lower, upper, pinnedMean])];
  const min = Math.floor(Math.min(...domain));
  const max = Math.ceil(Math.max(...domain));
  const position = (value: number) => 100 * (value - min) / Math.max(1, max - min);
  const isPinned = uptake === aduScenarioDefaults.uptake && financingShift === aduScenarioDefaults.financingShift;

  function saveCurrent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = name.trim() || `${count.format(uptake)} ADUs · ${pointChange(financingShift)}`;
    try {
      saveScenario(storagePrefix, label, inputs);
      setName("");
      setSaveStatus(`Saved ${label}.`);
    } catch {
      setSaveStatus("This browser could not save the scenario. Check that local site storage is available.");
    }
  }

  function loadSaved(entry: SavedAduScenario) {
    setInputs({ uptake: entry.uptake, financingShift: entry.financingShift });
    setSaveStatus(`Loaded ${entry.name} into the explorer.`);
    uptakeInput.current?.focus();
  }

  function removeSaved(entry: SavedAduScenario) {
    try {
      removeScenario(storagePrefix, entry.id);
      setSaveStatus(`Removed ${entry.name}.`);
      document.getElementById("saved-scenarios-title")?.focus({ preventScroll: true });
    } catch {
      setSaveStatus("This browser could not remove the saved scenario.");
    }
  }

  return <section className={`${styles.panel} ${styles.scenario}`} id="scenario" aria-labelledby="scenario-title">
    <h2 id="scenario-title">Scenario explorer</h2>
    <p className={styles.intro}>Vary ADU uptake and financing pressure to see how each pinned model projects 2025 rent burden.</p>
    <div className={styles.scenarioGrid}>
      <div className={styles.scenarioControls}>
        <div className={styles.scenarioInput}>
          <div><label htmlFor="adu-uptake">ADU uptake</label><strong aria-hidden="true">{count.format(uptake)}</strong></div>
          <p id="adu-uptake-help">Net additional occupied ADUs by the 2025 measurement period.</p>
          <input id="adu-uptake" ref={uptakeInput} type="range" {...aduScenarioLimits.uptake} value={uptake}
            aria-describedby="adu-uptake-help" aria-valuetext={`${count.format(uptake)} additional occupied ADUs`}
            onChange={(event) => setInputs({ ...inputs, uptake: event.currentTarget.valueAsNumber })} />
          <div className={styles.inputRange} aria-hidden="true"><span>0</span><span>{count.format(aduScenarioLimits.uptake.max)}</span></div>
        </div>
        <div className={styles.scenarioInput}>
          <div><label htmlFor="adu-financing">Financing pressure</label><strong aria-hidden="true">{pointChange(financingShift)}</strong></div>
          <p id="adu-financing-help">Change in the mortgage-rate proxy relative to each model’s pinned financing reference.</p>
          <input id="adu-financing" type="range" {...aduScenarioLimits.financingShift} value={financingShift}
            aria-describedby="adu-financing-help" aria-valuetext={`${financingShift} percentage points`}
            onChange={(event) => setInputs({ ...inputs, financingShift: event.currentTarget.valueAsNumber })} />
          <div className={styles.inputRange} aria-hidden="true">
            <span>−{Math.abs(aduScenarioLimits.financingShift.min)} pp</span><span>+{aduScenarioLimits.financingShift.max} pp</span>
          </div>
        </div>
        <button type="button" className={styles.scenarioReset} onClick={() => setInputs(aduScenarioDefaults)}>Reset to pinned scenario</button>
        <p className={styles.scenarioStatus}>{isPinned ? "Using the pinned scenario" : "Using adjusted inputs"}</p>
        <form className={styles.scenarioSave} onSubmit={saveCurrent}>
          <label htmlFor="scenario-name">Scenario name <span>(optional)</span></label>
          <div>
            <input id="scenario-name" type="text" maxLength={scenarioNameLimit} value={name}
              onChange={(event) => setName(event.currentTarget.value)} />
            <button type="submit">Save scenario</button>
          </div>
          <p>Scenarios are stored in this browser.</p>
          <p role="status">{saveStatus}</p>
          {saved.length > 0 && <a href="#saved-scenarios">Compare saved scenarios ({saved.length}) <span aria-hidden="true">↓</span></a>}
        </form>
      </div>
      <figure className={styles.scenarioFigure}>
        <figcaption>
          <strong>2025 rent burden</strong>
          <ul className={styles.scenarioLegend}>
            <li><i className={styles.legendScenario} aria-hidden="true" />Scenario</li>
            <li><i className={styles.legendPinned} aria-hidden="true" />Pinned</li>
            <li><i className={styles.legendObserved} aria-hidden="true" />Observed {percent(scenario.observed)}</li>
          </ul>
        </figcaption>
        {projections.map(({ label, releaseId, mean, pinnedMean, lower, upper, changeFromPinned, gapFromObserved }) => <div className={styles.scenarioModel} key={releaseId}>
          <div className={styles.forecastHead}><h3>{label}</h3><strong>{percent(mean)}</strong></div>
          <div className={`${styles.forecastMarks} ${styles.scenarioMarks}`} aria-hidden="true">
            <span className={styles.forecastRange} style={{ left: `${position(lower)}%`, width: `${position(upper) - position(lower)}%` }} />
            <span className={styles.observedMark} style={{ left: `${position(scenario.observed)}%` }} />
            <span className={styles.scenarioPinned} style={{ left: `${position(pinnedMean)}%` }} />
            <span className={styles.forecastPoint} style={{ left: `${position(mean)}%` }} />
          </div>
          <p className={styles.rangeText}>95% predictive interval {percent(lower)} to {percent(upper)}</p>
          <dl className={styles.forecastStats}>
            <div><dt>Pinned forecast</dt><dd>{percent(pinnedMean)}</dd></div>
            <div><dt>Scenario minus pinned</dt><dd>{pointChange(changeFromPinned)}</dd></div>
            <div><dt>Scenario minus observed</dt><dd>{pointChange(gapFromObserved)}</dd></div>
          </dl>
        </div>)}
        <p className={styles.scenarioFoot}>The 2025 observation is a benchmark. The projections use the original 2024 evidence and treat both inputs as fixed assumptions.</p>
      </figure>
    </div>
    <SavedScenarioComparison scenario={scenario} saved={saved} onLoad={loadSaved} onRemove={removeSaved} />
    <p className="sr-only" role="status">{projections.map(({ label, mean }) => `${label} scenario projects ${percent(mean)}`).join(". ")}.</p>
  </section>;
}
