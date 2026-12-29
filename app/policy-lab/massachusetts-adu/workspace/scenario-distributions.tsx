"use client";

import { useState } from "react";
import { percent, periodLabel, pointDirection } from "../format";
import type { ScenarioArchive } from "./load-workspace";
import styles from "./scenario-distributions.module.css";

type Comparison = NonNullable<ScenarioArchive["comparison"]>;
type Projection = Comparison["results"][number];
type Scenario = Pick<Comparison["reference"], "label" | "version">;
type Distribution = { mean: number; sd: number };

const z95 = 1.959963984540054;
const axisNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

function pair(row: Projection) {
  return {
    reference: { mean: row.referenceMean, sd: Math.sqrt(row.referenceVariance) },
    alternative: { mean: row.alternativeMean, sd: Math.sqrt(row.alternativeVariance) },
  };
}

function densityPath({ mean, sd }: Distribution, position: (value: number) => number, minSd: number) {
  const segments = Array.from({ length: 81 }, (_, index) => {
    const z = -4 + index / 10;
    const height = 92 * (minSd / sd) * Math.exp(-(z ** 2) / 2);
    return `${position(mean + z * sd)}% ${100 - height}%`;
  });
  return `polygon(${position(mean - 4 * sd)}% 100%, ${segments.join(", ")}, ${position(mean + 4 * sd)}% 100%)`;
}

function PopulationDistribution({ row, low, high }: { row: Projection; low: number; high: number }) {
  const { reference, alternative } = pair(row);
  const distributions = [["Reference", reference], ["Alternative", alternative]] as const;
  const position = (value: number) => 100 * (value - low) / (high - low);
  const minSd = Math.min(...distributions.flatMap(([, { sd }]) => sd > 0 ? [sd] : []));
  const ticks = [low, (high + low) / 2, high];
  return <figure className={styles.population} aria-label={row.population?.label}>
    <figcaption>{row.population?.label}</figcaption>
    <div aria-hidden="true" className={styles.plot}>
      <div className={styles.densities}>
        {distributions.map(([side, distribution]) => <div key={side} data-side={side} className={styles.series}>
          {distribution.sd > 0 && <span className={styles.curve}
            style={{ clipPath: densityPath(distribution, position, minSd) }} />}
          <span className={styles.meanMark} style={{ left: `${position(distribution.mean)}%` }} />
        </div>)}
      </div>
      <div className={styles.intervals}>
        {distributions.map(([side, { mean, sd }]) => <div key={side} data-side={side} className={styles.intervalTrack}>
          <span className={styles.interval} style={{
            left: `${position(mean - z95 * sd)}%`, width: `${position(mean + z95 * sd) - position(mean - z95 * sd)}%`,
          }} />
          <span className={styles.center} style={{ left: `${position(mean)}%` }} />
        </div>)}
      </div>
      <div className={styles.axis}>{ticks.map((value) => <span key={value}>{axisNumber.format(value)}%</span>)}</div>
    </div>
    <dl className={styles.values}>
      {distributions.map(([side, { mean, sd }]) => <div key={side} data-side={side}>
        <dt>{side} mean</dt>
        <dd><strong>{percent(mean)}</strong>
          <small>{sd === 0 ? "Fixed value" : `95% predictive interval ${percent(mean - z95 * sd)} to ${percent(mean + z95 * sd)}`}</small>
        </dd>
      </div>)}
    </dl>
  </figure>;
}

export function ScenarioDistributions({ rows, reference, alternative }: {
  rows: Projection[];
  reference: Scenario;
  alternative: Scenario;
}) {
  const [selectedKey, setSelected] = useState<string>();
  const periods = new Map<string, { label: string; rows: Projection[] }>();
  for (const row of rows) {
    if (!row.referencePeriod || !row.population) continue;
    const { start, end } = row.referencePeriod;
    const key = `${start}/${end}`;
    const entry = periods.get(key) ?? { label: periodLabel(row.referencePeriod), rows: [] };
    entry.rows.push(row);
    periods.set(key, entry);
  }
  const options = [...periods].sort(([a], [b]) => a.localeCompare(b));
  if (!options.length) return null;
  const [key, period] = options.find(([value]) => value === selectedKey) ??
    options.find(([, entry]) => entry.rows.some((row) =>
      pointDirection(row.meanDifference) !== 0 || row.referenceVariance !== row.alternativeVariance)) ??
    options[0];
  const range = options.flatMap(([, entry]) => entry.rows.flatMap((row) =>
    Object.values(pair(row)).flatMap(({ mean, sd }) => [mean - 4 * sd, mean + 4 * sd])));
  const low = Math.floor(Math.min(...range));
  const high = Math.max(low + 1, Math.ceil(Math.max(...range)));

  return <section id="distributions" className={styles.section} aria-labelledby="distribution-heading">
    <h4 id="distribution-heading">Projected rent-burden distributions</h4>
    <p>The curves show uncertainty in each population’s projected share of rent-burdened households. The rent-burden scale stays fixed as you change years.</p>
    <fieldset className={styles.periods}>
      <legend>Projection period</legend>
      {options.map(([value, { label }]) => <button key={value} type="button" aria-pressed={key === value}
        onClick={() => setSelected(value)}>{label}</button>)}
    </fieldset>
    <ul className={styles.legend} aria-label="Scenario legend">
      {([["Reference", reference], ["Alternative", alternative]] as const).map(([side, scenario]) => <li key={side} data-side={side}>
        <i aria-hidden="true" /><span><strong>{side}</strong> {scenario.label} · v{scenario.version}</span>
      </li>)}
    </ul>
    <div className={styles.grid} role="region" aria-label={`Rent-burden distributions for ${period.label}`}>
      {period.rows.map((row) => <PopulationDistribution key={row.variableId ?? row.population!.source.entityId}
        row={row} low={low} high={high} />)}
    </div>
    <p className={styles.note}>The bars mark central 95% predictive intervals from the archived scenario means and variances.</p>
  </section>;
}
