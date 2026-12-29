"use client";

import { useState } from "react";
import { percent, pointChange } from "../format";
import type { AduEvidenceVisualization, EvidenceMark } from "./load-evidence-visualization";
import styles from "./uncertainty.module.css";

const axisNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const intervalLabels = {
  observation: "Approximate 95% ACS sampling interval",
  forecast: "95% predictive interval",
  comparison: "Conditional 95% sampling interval",
};

function IntervalChart({ marks, reference, referenceLabel, unit, defaultId, id }: {
  marks: EvidenceMark[];
  reference: number;
  referenceLabel: string;
  unit: "percent" | "points";
  defaultId: string;
  id: string;
}) {
  const [selectedId, setSelected] = useState(defaultId);
  const selected = marks.find(({ id }) => id === selectedId) ?? marks[0];
  const values = [reference, ...marks.flatMap(({ value, interval }) => interval ? [value, interval.lower, interval.upper] : [value])];
  const radius = Math.max(1, Math.ceil(Math.max(...values.map(Math.abs))));
  const low = unit === "points" ? -radius : Math.floor(Math.min(...values));
  const high = unit === "points" ? radius : Math.max(low + 1, Math.ceil(Math.max(...values)));
  const ticks = Array.from({ length: 5 }, (_, index) => low + (high - low) * index / 4);
  const position = (value: number) => 100 * (value - low) / (high - low);
  const format = unit === "percent" ? percent : pointChange;
  const axisLabel = (value: number) => `${axisNumber.format(value).replace("-", "−")}${unit === "percent" ? "%" : ""}`;

  return <figure className={styles.chart} aria-labelledby={id}>
    <figcaption>
      <h3 id={id}>{unit === "percent" ? "Observed and forecast rent burden" : "Estimated policy gaps"}</h3>
      <span className={styles.referenceKey}><i aria-hidden="true" />{referenceLabel}</span>
    </figcaption>
    <ul className={styles.rows}>
      {marks.map(({ id, label, value, interval, kind }) => <li key={id}>
        <button type="button" className={styles.row} data-kind={kind} aria-pressed={selected.id === id} onClick={() => setSelected(id)}>
          <span className={styles.rowLabel}><strong>{label}</strong><span>{format(value)}</span></span>
          <span className={styles.rowPlot}>
            <span className={styles.track} aria-hidden="true">
              <span className={styles.guide} style={{ left: `${position(reference)}%` }} />
              {interval && <span className={styles.range} style={{
                left: `${position(interval.lower)}%`,
                width: `${position(interval.upper) - position(interval.lower)}%`,
              }} />}
              <span className={styles.point} style={{ left: `${position(value)}%` }} />
            </span>
            <span className={styles.bounds}>{interval
              ? `${intervalLabels[kind]} ${format(interval.lower)} to ${format(interval.upper)}`
              : "Sampling interval unavailable"}</span>
          </span>
        </button>
      </li>)}
    </ul>
    <div className={styles.axis} aria-hidden="true">
      <div>{ticks.map((value) => <span key={value}>{axisLabel(value)}</span>)}</div>
    </div>
    <div className={styles.detail} aria-live="polite">
      <strong>{selected.label}</strong>
      <p>{selected.description}</p>
      <ul>{selected.links.map(({ href, label }) => <li key={href}><a href={href}>{label}</a></li>)}</ul>
    </div>
  </figure>;
}

export function EvidenceVisualization({ evidence }: { evidence: AduEvidenceVisualization }) {
  const { observedId, observed, levels, estimates } = evidence;
  const includesZero = estimates.length > 0 && estimates.every(({ interval }) => interval &&
    interval.lower <= 0 && interval.upper >= 0);
  return <>
    <p>Compare the statewide observations with the archived forecasts, then inspect the estimated gaps against other states. Select a row to see its source and assumptions.</p>
    <IntervalChart id="adu-outcome-intervals" marks={levels} reference={observed} defaultId={observedId}
      referenceLabel={`2025 ACS observation · ${percent(observed)}`} unit="percent" />
    <p className={styles.chartNote}>ACS intervals show approximate survey sampling uncertainty. Forecast intervals show modeled outcome and measurement variation at the pinned scenario inputs.</p>
    {estimates.length > 0 && <>
      <IntervalChart id="adu-policy-intervals" marks={estimates} reference={0} defaultId={estimates[0].id}
        referenceLabel="Zero gap · percentage points" unit="points" />
      <p className={styles.chartNote}>
        {includesZero && <strong>Every displayed sampling interval includes zero. </strong>}
        The intervals hold each comparison design fixed. The policy interpretation also depends on counterfactual validity, exposure, and confounding.
      </p>
    </>}
  </>;
}
