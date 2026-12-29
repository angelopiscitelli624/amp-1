import Link from "next/link";
import type { EntityDefinitionReference } from "@/src/knowledge/ontology-types";
import { samePopulation } from "@/src/knowledge/variable-contract";
import { massachusettsAduWorkspacePath } from "../../../knowledge/locations";
import { percent, periodLabel, pointChange, pointDirection } from "../format";
import { scenarioKey, type ScenarioArchive } from "./load-workspace";
import { ScenarioDistributions } from "./scenario-distributions";
import styles from "./workspace.module.css";

type Comparison = NonNullable<ScenarioArchive["comparison"]>;
type Projection = Comparison["results"][number];

function PopulationProjections({ rows }: { rows: Projection[] }) {
  const populations = new Map<string, { label: string; periods: Projection[] }>();
  for (const row of rows) {
    const key = row.population?.source.entityId ?? "statewide";
    const population = populations.get(key) ?? { label: row.population?.label ?? "Statewide", periods: [] };
    population.periods.push(row);
    populations.set(key, population);
  }
  const largest = Math.max(0.01, ...rows.map(({ meanDifference }) => Math.abs(meanDifference)));
  return <div className={styles.populationGrid} role="region" aria-label="Versioned rent burden projections">
    {[...populations].map(([key, { label, periods }]) => <table key={key} className={styles.populationTable}>
      <caption>{label}</caption>
      <thead><tr><th scope="col">Period</th><th scope="col">Reference</th><th scope="col">Alternative</th><th scope="col">Change</th></tr></thead>
      <tbody>{periods.map(({ variableId, source, referencePeriod, referenceMean, alternativeMean, meanDifference }) => (
        <tr key={variableId ?? source.entityId}>
          <th scope="row">{periodLabel(referencePeriod)}</th>
          <td>{percent(referenceMean)}</td><td>{percent(alternativeMean)}</td>
          <td>
            <strong>{pointChange(meanDifference)}</strong>
            <span className={styles.changeTrack} aria-hidden="true">
              <span className={meanDifference < 0 ? styles.negativeChange : styles.positiveChange}
                style={{ width: `${50 * Math.abs(meanDifference) / largest}%` }} />
            </span>
          </td>
        </tr>
      ))}</tbody>
    </table>)}
  </div>;
}

function PolicyTradeoffs({ rows, comparison, statewidePopulation }: {
  rows: Projection[];
  comparison: Comparison;
  statewidePopulation?: EntityDefinitionReference;
}) {
  if (!statewidePopulation) return null;
  const outcomes = new Map(rows.map((row) => [row.variableId, row]));
  const populations = new Map<string, string>();
  const periods = (comparison.aggregateDifferences ?? []).flatMap(({ variableId, meanDifference, contributions }) => {
    const outcome = outcomes.get(variableId);
    const period = outcome?.referencePeriod;
    if (!outcome?.population || !samePopulation(outcome.population.source, statewidePopulation) || !period) return [];

    const subgroups = contributions.flatMap(({ variableId, subgroupMeanDifference }) => {
      const subgroup = outcomes.get(variableId);
      if (!subgroup?.population || subgroup.referencePeriod?.start !== period.start || subgroup.referencePeriod.end !== period.end) return [];
      const { source, label } = subgroup.population;
      return [{ id: source.entityId, label, change: subgroupMeanDifference }];
    });
    if (subgroups.length < 2 || subgroups.length !== contributions.length) return [];
    for (const { id, label } of subgroups) populations.set(id, label);
    const increases = pointDirection(meanDifference) < 0
      ? subgroups.filter(({ change }) => pointDirection(change) > 0).map(({ label }) => label)
      : [];
    return [{ period, meanDifference, increases, changes: new Map(subgroups.map(({ id, change }) => [id, change])) }];
  }).sort((a, b) => a.period.start.localeCompare(b.period.start));
  if (!periods.length) return null;
  const flagged = periods.filter(({ increases }) => increases.length > 0).length;

  return <section id="tradeoffs" className={styles.tradeoff} aria-labelledby="tradeoff-heading">
    <h4 id="tradeoff-heading">Policy tradeoffs</h4>
    <p>Compare projected rent-burden changes for the selected versions. A period is flagged when rent burden falls statewide and rises in a subgroup, at the precision shown.</p>
    <p className={styles.tradeoffCount}>{flagged} {flagged === 1 ? "period" : "periods"} with a masked increase</p>
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Policy tradeoffs by period">
      <table className={`${styles.table} ${styles.tradeoffTable}`}>
        <caption>Periods with a published statewide rollup</caption>
        <thead><tr>
          <th scope="col">Period</th><th scope="col">Statewide</th>
          {[...populations].map(([id, label]) => <th scope="col" key={id}>{label}</th>)}
          <th scope="col" className={styles.desktopTradeoffReading}>Reading</th>
        </tr></thead>
        {periods.map(({ period, meanDifference, increases, changes }) => {
          const direction = pointDirection(meanDifference);
          const reading = increases.length > 0 ? <strong>Masked increase in {increases.join(" and ")}</strong>
            : direction < 0 ? "Statewide improvement" : direction > 0 ? "Statewide increase" : "Statewide change rounds to zero";
          return <tbody key={`${period.start}/${period.end}`} className={increases.length ? styles.maskedIncrease : undefined}>
            <tr>
              <th scope="row">{periodLabel(period)}</th><td>{pointChange(meanDifference)}</td>
              {[...populations.keys()].map((id) => {
                const change = changes.get(id);
                return <td key={id}>{change === undefined ? "—" : pointChange(change)}</td>;
              })}
              <td className={styles.desktopTradeoffReading}>{reading}</td>
            </tr>
            <tr className={styles.mobileTradeoffReading}><td colSpan={populations.size + 2}>{reading}</td></tr>
          </tbody>;
        })}
      </table>
    </div>
    <a href="#statewide-weights">Inspect the statewide weights and subgroup contributions</a>
    <p><a href="#deliberation">Discuss these tradeoffs</a></p>
  </section>;
}

function StatewideContributions({ rows, comparison }: { rows: Projection[]; comparison: Comparison }) {
  const stateIds = new Set(rows.map(({ variableId }) => variableId));
  const outcomes = new Map(rows.map((row) => [row.variableId, row]));
  const aggregates = comparison.aggregateDifferences?.filter(({ variableId }) => stateIds.has(variableId));
  if (!aggregates?.length) return null;
  return <details id="statewide-weights" className={styles.archiveDetails}>
    <summary>How subgroup changes add up statewide</summary>
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Weighted statewide contributions">
      <table className={styles.table}>
        <caption>Contributions to the statewide change</caption>
        <thead><tr><th scope="col">Period</th><th scope="col">Population</th><th scope="col">Weight</th>
          <th scope="col">Subgroup change</th><th scope="col">Weighted change</th></tr></thead>
        {aggregates.map(({ variableId, meanDifference, contributions }) => <tbody key={variableId}>
          {contributions.map(({ variableId: contributor, weight, subgroupMeanDifference, weightedMeanDifference }, index) =>
            <tr key={contributor}>
              {index === 0 && <th scope="rowgroup" rowSpan={contributions.length + 1}>
                {periodLabel(outcomes.get(variableId)?.referencePeriod)}
              </th>}
              <th scope="row">{outcomes.get(contributor)?.population?.label ?? "Subgroup"}</th>
              <td>{percent(weight * 100)}</td><td>{pointChange(subgroupMeanDifference)}</td>
              <td>{pointChange(weightedMeanDifference)}</td>
            </tr>)}
          <tr><th scope="row" colSpan={3}>Statewide change</th><td><strong>{pointChange(meanDifference)}</strong></td></tr>
        </tbody>)}
      </table>
    </div>
  </details>;
}

export function VersionedScenarios({ archive, target }: { archive: ScenarioArchive | null; target: EntityDefinitionReference }) {
  const groups = archive?.groups.filter(({ scenarios }) => scenarios.length >= 2) ?? [];
  const comparison = archive?.comparison;
  const release = archive?.groups.find((group) => group.release.id === comparison?.release.id)?.release;
  const rows = comparison?.results.filter(({ source }) => source.entityId === target.entityId &&
    source.definitionId === target.definitionId && source.revision === target.revision) ?? [];
  const comparisonQuery = comparison && new URLSearchParams({
    referenceId: comparison.reference.id, referenceVersion: String(comparison.reference.version),
    alternativeId: comparison.alternative.id, alternativeVersion: String(comparison.alternative.version),
  });

  return <section id="archive" className={styles.archive} aria-labelledby="versioned-scenario-heading">
    <h3 id="versioned-scenario-heading">Versioned scenario comparison</h3>
    {!archive ? <p>The versioned scenario archive is currently unavailable.</p> :
      archive.groups.length === 0 ? <p>No scenario versions have been published for the model releases linked to this case.</p> : <>
        {archive.shortcuts.length > 0 && <nav className={styles.hypothesisNav} aria-label="Example scenario comparisons">
          {archive.shortcuts.map(({ label, reference, alternative }) => <Link key={label}
            href={`${massachusettsAduWorkspacePath}?${new URLSearchParams({ reference, alternative })}#archive`}
            aria-current={archive.pair.reference === reference && archive.pair.alternative === alternative ? "true" : undefined}>
            {label}
          </Link>)}
        </nav>}
        {groups.length > 0 ? <form key={`${archive.pair.reference}/${archive.pair.alternative}`}
          action={`${massachusettsAduWorkspacePath}#archive`} method="get" className={styles.controls}>
          {(["reference", "alternative"] as const).map((side) => <label key={side}>{side === "reference" ? "Reference version" : "Alternative version"}
            <select name={side} required defaultValue={archive.pair[side] ?? ""}>
              <option value="" disabled>Choose a scenario version</option>
              {groups.map(({ release, scenarios }) => <optgroup label={release.title} key={release.id}>
                {scenarios.map((scenario) => <option value={scenarioKey(scenario)} key={scenarioKey(scenario)}>
                  {scenario.label} · v{scenario.version}
                </option>)}
              </optgroup>)}
            </select>
          </label>)}
          <button type="submit">Compare versions</button>
        </form> : <p>Choose two scenario versions on the same release once both are available.</p>}
        {archive.error && <p role="alert">{archive.error}</p>}
        {comparison && <>
          {release && <p className={styles.sectionFoot}>
            <a href={`/api/knowledge/releases/${release.id}`}>{release.title} · model release v{release.version}</a>
          </p>}
          {archive.illustrative && <p>The reference levels, subgroup responses, and statewide weights are illustrative model assumptions.</p>}
          <div className={styles.modelGrid}>
            {([["Reference", comparison.reference], ["Alternative", comparison.alternative]] as const)
              .map(([side, { id, version, label, conditions }]) => <article key={side} className={styles.model}>
                <p className={styles.eyebrow}>{side}</p>
                <h4>{label} · v{version}</h4>
                <dl className={styles.scenarioAssumptions}>
                  <dt>Policy</dt><dd>{conditions.policy.assumptions}</dd>
                  <dt>Market</dt><dd>{conditions.market.assumptions}</dd>
                </dl>
                <a href={`/api/knowledge/structural-scenarios/${id}?version=${version}`}>Archived record</a>
                {" · "}<a href={`/api/knowledge/structural-scenarios/${id}?version=${version}&replay=true`}>Verify replay</a>
              </article>)}
          </div>
          {rows.length > 0 ? <>
            {rows.some(({ population, referencePeriod }) => population && referencePeriod) &&
              <p><a href="#distributions">Compare the forecast distributions</a></p>}
            <PolicyTradeoffs rows={rows} comparison={comparison} statewidePopulation={archive.statewidePopulation} />
            <ScenarioDistributions rows={rows} reference={comparison.reference} alternative={comparison.alternative} />
            <h4 className={styles.scenarioProjectionHeading}>Projected rent burden by population and period</h4>
            <p>Change is alternative minus reference in percentage points.</p>
            <PopulationProjections rows={rows} />
            <StatewideContributions rows={rows} comparison={comparison} />
          </> : <p>The selected release uses a different outcome definition. Its full comparison is available in the record.</p>}
          <p><a href={`/api/knowledge/structural-scenarios/compare?${comparisonQuery}`}>Full versioned comparison and weighted contributions</a></p>
        </>}
        <details className={styles.archiveDetails}>
          <summary>Scenario records by model release</summary>
          <ul className={styles.links}>{archive.groups.map(({ release, scenarios }) => <li key={release.id}>
            <a href={`/api/knowledge/structural-scenarios?releaseId=${release.id}`}>
              {release.title} · {scenarios.length} {scenarios.length === 1 ? "version" : "versions"}
            </a>
          </li>)}</ul>
        </details>
      </>}
  </section>;
}
