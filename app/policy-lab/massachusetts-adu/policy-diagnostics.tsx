import Link from "next/link";
import type { AduComparison } from "@/src/knowledge/massachusetts-adu-case";
import type { StructuralInterventionEvaluation } from "@/src/knowledge/structural-intervention-evaluation";
import { massachusettsAduCasePath } from "../../knowledge/locations";
import { ComparisonReportDetails } from "../../knowledge/comparison-report-details";
import { decimals, displaySign, percent, pointChange } from "./format";
import styles from "./policy-lab.module.css";

function DonorWeights({ snapshot }: Pick<AduComparison, "snapshot">) {
  const rows = snapshot.controls.map(({ label, rowKey }, index) => ({ label, rowKey, weight: snapshot.weights[index] }));
  rows.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.label.localeCompare(b.label));
  const scale = Math.max(1, ...rows.map(({ weight }) => Math.abs(weight)));
  return <div className={styles.diagnosticPane}>
    <h3>Donor weights</h3>
    <p>{snapshot.ridge ? `${percent(snapshot.ridge.negativeWeightMass * 100)} total negative weight. Signed weights sum to 100%.` :
      "Donor weights are nonnegative and sum to 100%."}</p>
    <ul className={styles.weightList}>
      {rows.map(({ label, rowKey, weight }) => <li key={rowKey}>
        <span>{label}</span>
        <span className={styles.weightTrack} aria-hidden="true">
          <span className={weight < 0 ? styles.negative : styles.positive}
            style={{ width: `${Math.abs(weight) * 50 / scale}%` }} />
        </span>
        <span className={styles.weightNumber}>{displaySign(weight * 100)}%</span>
      </li>)}
    </ul>
  </div>;
}

function Placebos({ snapshot }: Pick<AduComparison, "snapshot">) {
  const { placeboRanks, timePlacebo, spacePlacebos } = snapshot;
  const ranked = [...spacePlacebos].sort((a, b) => Math.abs(b.estimate) - Math.abs(a.estimate));
  const names = new Map(snapshot.controls.map(({ rowKey, label }) => [rowKey, label]));
  const comparable = placeboRanks.comparableFitRmspeRatio;
  const absolute = placeboRanks.absoluteGap;
  const year = timePlacebo.series.at(-1)?.year;
  return <div className={styles.diagnosticPane}>
    <h3>Placebo tests</h3>
    <dl className={styles.placeboSummary}>
      <div><dt>{year} time placebo</dt><dd>{pointChange(timePlacebo.estimate)}</dd></div>
      <div><dt>States with an absolute gap at least as large</dt><dd>{absolute.asExtreme} of {absolute.placeboCount}</dd></div>
      <div><dt>Comparable-fit states with a post-to-pre error ratio at least as large</dt>
        <dd>{comparable.asExtreme === null || !comparable.placeboCount ? "Unavailable" : `${comparable.asExtreme} of ${comparable.placeboCount}`}</dd>
      </div>
    </dl>
    <p>The time test refits the control using data before {year}. Comparable-fit states have pre-policy error within {placeboRanks.placeboFitMultiple}× Massachusetts’s.</p>
    {Math.abs(timePlacebo.estimate) >= Math.abs(snapshot.estimate) &&
      <p className={styles.placeboNote}>The earlier placebo gap is at least as large as the 2025 gap.</p>}
    <details className={styles.details}>
      <summary>Placebo results by state</summary>
      <table className={styles.table}>
        <thead><tr><th scope="col">State</th><th scope="col">2025 gap</th><th scope="col">Pre-fit error</th><th scope="col">Error ratio</th></tr></thead>
        <tbody>{ranked.map(({ rowKey, estimate, preRmspe, postPreRmspeRatio }) => <tr key={rowKey}>
          <th scope="row">{names.get(rowKey)}</th><td>{pointChange(estimate)}</td><td>{decimals.format(preRmspe)} pp</td>
          <td>{postPreRmspeRatio === null ? "—" : decimals.format(postPreRmspeRatio)}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </div>;
}

export function PolicyDiagnostics({ comparisons, selected, forecasts }: {
  comparisons: AduComparison[];
  selected?: AduComparison;
  forecasts: StructuralInterventionEvaluation["snapshot"]["forecasts"];
}) {
  const snapshot = selected?.snapshot;
  const outcome = snapshot?.series.at(-1);
  const chosenTuning = snapshot?.ridge?.crossValidation.find(({ multiplier }) => multiplier === snapshot.ridge?.multiplier);
  return <section className={`${styles.panel} ${styles.diagnostics}`} id="diagnostics" aria-labelledby="diagnostics-title">
    <h2 id="diagnostics-title">How the comparison holds up</h2>
    {selected && snapshot && outcome ? <>
      <nav className={styles.analyses} aria-label="Comparison method">
        {comparisons.map(({ key, label }) =>
          <Link key={key} href={`${massachusettsAduCasePath}?analysis=${key}#diagnostics`} aria-current={selected.key === key ? "true" : undefined}>{label}</Link>)}
      </nav>
      <div className={styles.keyResults}>
        <div><span>2025 estimated gap</span><strong>{pointChange(snapshot.estimate)}</strong>
          <small>95% ACS sampling interval {pointChange(snapshot.samplingInterval95.lower)} to {pointChange(snapshot.samplingInterval95.upper)}</small>
        </div>
        <div><span>Pre-policy fit error</span><strong>{decimals.format(snapshot.preRmspe)} pp</strong>
          <small>{chosenTuning ? `${decimals.format(chosenTuning.rmspe)} pp held-out pre-year error` : "Root mean squared prediction error"}</small>
        </div>
        <div><span>2025 synthetic rent burden</span><strong>{percent(outcome.synthetic)}</strong>
          <small>{snapshot.controls.length} states in the donor pool</small>
        </div>
      </div>
      <div className={styles.comparisonNote}>
        <p>The sampling interval holds the fitted donor weights fixed. It covers ACS sampling error.</p>
        <ul>
          {forecasts.map(({ model, release }) => {
            const comparison = snapshot.forecasts.find((forecast) => forecast.release.id === release.id);
            return comparison && <li key={release.id}>{model.label.replace(/ ACS example$/u, "")} forecast change <strong>{pointChange(comparison.forecastChange)}</strong><span> · </span> gap minus forecast <strong>{pointChange(comparison.estimateMinusForecast)}</strong></li>;
          })}
        </ul>
      </div>
      <div className={styles.diagnosticGrid}>
        <DonorWeights snapshot={snapshot} />
        <Placebos snapshot={snapshot} />
      </div>
      <details className={`${styles.details} ${styles.fitDetails}`}>
        <summary>Annual fit and 2025 gap</summary>
        <table className={styles.table}>
          <thead><tr><th scope="col">ACS year</th><th scope="col">Observed</th><th scope="col">Synthetic</th><th scope="col">Gap</th></tr></thead>
          <tbody>{snapshot.series.map(({ year, treated, synthetic, gap }) => <tr key={year}>
            <th scope="row">{year}</th><td>{percent(treated)}</td><td>{percent(synthetic)}</td><td>{pointChange(gap)}</td>
          </tr>)}</tbody>
        </table>
      </details>
      <ComparisonReportDetails context={snapshot.metricContext}
        limit="Pre-policy fit, tuning, and placebo diagnostics describe the recorded panel. Causal interpretation requires separate design assumptions."
        uncertainty={[{ report: snapshot.uncertaintyReport, href: `/api/knowledge/structural-intervention-comparisons?slug=${selected.slug}` }]} />
      <a className={styles.recordLink} href={`/api/knowledge/structural-intervention-comparisons?slug=${selected.slug}`}>Full comparison record <span aria-hidden="true">↗</span></a>
    </> : <p>Donor weights and placebo results have yet to be published in this workspace.</p>}
  </section>;
}
