import type { Metadata } from "next";
import Link from "next/link";
import type { DatasetEvidence } from "@/src/knowledge/dataset-evidence-types";
import type { ReleasePin } from "@/src/knowledge/release-types";
import type { FixedInterventionAssignment, LinearGaussianSpecification } from "@/src/knowledge/structural-model-types";
import { samePopulation } from "@/src/knowledge/variable-contract";
import { massachusettsAduResearchSlug, massachusettsAduWorkspacePath, researchQuestionPath } from "../../../../knowledge/locations";
import { ComparisonReportDetails, ForecastScoreDetails } from "../../../../knowledge/comparison-report-details";
import { evidenceRecordPath } from "../../../../research/evidence-links";
import { SiteHeader } from "../../../../site-navigation";
import site from "../../../../site.module.css";
import { percent, periodLabel, pointChange, pointDirection } from "../../format";
import type { ScenarioSelection } from "../load-workspace";
import { loadAduReport, type AduReport } from "./load-report";
import { PrintReport } from "./print-report";
import styles from "./report.module.css";

export const metadata: Metadata = { title: "Massachusetts ADU scientific report" };

type Evaluation = AduReport["evaluation"];
type CausalAssumptions = NonNullable<LinearGaussianSpecification["causalAssumptions"]>;
const evaluationPath = (slug: string) => `/api/knowledge/structural-intervention-evaluations?slug=${encodeURIComponent(slug)}`;
const comparisonPath = (slug: string) => `/api/knowledge/structural-intervention-comparisons?slug=${encodeURIComponent(slug)}`;
const researchPath = (anchor: string) => researchQuestionPath(massachusettsAduResearchSlug, anchor);

function ModelPin({ release, title, version }: { release: ReleasePin; title?: string; version?: number }) {
  return <li><a href={`/api/knowledge/releases/${release.id}`}>{title ?? "Model release"}{version !== undefined && ` v${version}`}</a>
    <small>Release <code>{release.id}</code><br />Snapshot SHA-256 <code>{release.snapshotSha256}</code></small>
  </li>;
}

function EvidencePin({ record, label, index }: { record: DatasetEvidence; label?: string; index?: boolean }) {
  const { dataset, observation, target } = record;
  const period = observation.coverage?.referencePeriod;
  return <li id={index ? `panel-evidence-${record.id}` : undefined}>
    <a href={evidenceRecordPath(record)}>{label ?? `${dataset.sourceRelease} · ${observation.rowKey}`}</a>
    <small>Evidence <code>{record.id}</code><br />
      {dataset.slug} v{dataset.version} · {observation.transformationSlug} v{observation.transformationVersion} · Row {observation.rowKey}<br />
      Collection {observation.collectionPeriod ? periodLabel(observation.collectionPeriod) : dataset.collectionPeriod}
      {period && ` · Reference ${periodLabel(period)}`}<br />
      Definition <code>{target.definitionId}</code> rev. {target.revision}<br />
      Source SHA-256 <code>{dataset.sourceSha256}</code>
    </small>
  </li>;
}

function CausalNotes({ assumptions }: { assumptions: CausalAssumptions }) {
  return <ul>
    <li>{assumptions.causalDirection}</li>
    <li>{assumptions.nonTargetInvariance}</li>
    <li>{assumptions.disturbanceIndependence}</li>
    {assumptions.interventionTargets.map((target) => <li key={JSON.stringify(target)}>{target.rationale}</li>)}
  </ul>;
}

function Assignments({ assignments }: { assignments: FixedInterventionAssignment[] }) {
  if (!assignments.length) return <p>No fixed assignments for this condition.</p>;
  return <ul>{assignments.map(({ entityId, value, population, referencePeriod }) => <li
    key={`${entityId}/${population?.definitionId}/${referencePeriod?.start}/${referencePeriod?.end}`}>
    <code>{entityId}</code> = {value}
    {referencePeriod && <> · {periodLabel(referencePeriod)}</>}
    {population && <> · Population definition <code>{population.definitionId}</code> rev. {population.revision}</>}
  </li>)}</ul>;
}

function ReplayFindings({ evaluation, anchor }: Pick<AduReport, "evaluation" | "anchor">) {
  const { outcome, anchorEvidence, forecasts, scenario, design, limitations, policy } = evaluation.snapshot;
  const observed = outcome.observation.value;
  const sorted = [...forecasts].sort((a, b) => Math.abs(a.observedMinusForecast) - Math.abs(b.observedMinusForecast));
  const [first, second] = sorted;
  return <section aria-labelledby="replay-heading">
    <h2 id="replay-heading">Observed rent burden and forecast fit</h2>
    <article id="observed-rent-burden">
      <h3>Statewide ACS rent burden</h3>
      <p>{outcome.dataset.sourceRelease} measured rent burden at <strong>{percent(observed)}</strong>
        {anchor && <>, a change of <strong>{pointChange(observed - anchor.observation.value)}</strong> from
          {" "}{percent(anchor.observation.value)} in {anchor.dataset.sourceRelease}</>}.</p>
      <p>The measure covers renter-occupied units with a computed gross-rent-to-income ratio. It counts units at or above 30% of household income.
        The change is descriptive and uses the same statewide measure.</p>
      <p>{outcome.dataset.limitations}</p>
      <ul className={styles.pins}>
        {anchor && <EvidencePin record={anchor} label="Baseline observation" />}
        <EvidencePin record={outcome} label="Outcome observation" />
      </ul>
    </article>
    <article id="retrospective-forecasts">
      <h3>Retrospective forecast fit</h3>
      {first && second && Math.abs(first.observedMinusForecast) < Math.abs(second.observedMinusForecast) &&
        <p><strong>{first.model.label}</strong> had the smallest absolute error in this replay.
          This compares fit for one outcome under the fixed replay inputs.</p>}
      <p>{design}</p>
      <p>{limitations}</p>
      <p><a href={evaluationPath(evaluation.slug)}>Archived retrospective evaluation</a> <code>{evaluation.id}</code></p>
      <h4>Shared replay assumptions and evidence</h4>
      <p>{policy.jurisdiction} · Effective <time dateTime={policy.effectiveDate}>{policy.effectiveDate}</time></p>
      <p>{scenario.assumptions}</p>
      <p><a href={scenario.sourceUrl}>Source for the replay policy assumption</a></p>
      <ul className={styles.pins}>
        {anchorEvidence.map((record) => <EvidencePin key={record.id} record={record} />)}
        <EvidencePin record={outcome} label="Held-out outcome used to score both forecasts" />
      </ul>
      {forecasts.map((forecast) => <div className={styles.inset} key={forecast.release.id} role="group" aria-labelledby={`forecast-${forecast.release.id}`}>
        <h4 id={`forecast-${forecast.release.id}`}>{forecast.model.label}</h4>
        <p>Forecast <strong>{percent(forecast.forecastMean)}</strong> (95% predictive interval {percent(forecast.predictiveInterval95.lower)}
          {" to "}{percent(forecast.predictiveInterval95.upper)}). Absolute error {pointChange(Math.abs(forecast.observedMinusForecast)).replace(/^\+/, "")}.</p>
        <ul className={styles.pins}><ModelPin release={forecast.release} version={forecast.release.version} title={forecast.model.label} /></ul>
        <h5>Released causal assumptions</h5>
        <CausalNotes assumptions={forecast.causalAssumptions} />
        <h5>Exact reference assignments</h5>
        <Assignments assignments={forecast.referenceAssignments} />
        <h5>Exact policy assignments</h5>
        <Assignments assignments={forecast.interventionAssignments} />
      </div>)}
      <ForecastScoreDetails inputs={evaluation.snapshot.comparisonInputs} releases={forecasts} archive={{ retrospective: evaluation.slug }} />
    </article>
  </section>;
}

function ComparativeFindings({ comparisons, research, evaluation }: Pick<AduReport, "comparisons" | "research" | "evaluation">) {
  const releases = new Map(research?.modelReleases.map((release) => [release.id, release]));
  const studies = new Map(research?.studies.map((study) => [study.id, study]));
  const hypotheses = new Map(research?.hypotheses.map((hypothesis) => [hypothesis.id, hypothesis]));
  const comparisonIds = new Set(comparisons.map(({ id }) => id));
  return <section aria-labelledby="comparisons-heading">
    <h2 id="comparisons-heading">Policy estimates and published findings</h2>
    {!comparisons.length && <p>No matching archived comparison panels are available.</p>}
    {comparisons.map(({ id, slug, label, snapshot }) => <article key={id} id={`comparison-${id}`}>
      <h3>{label}</h3>
      <p><strong>{pointChange(snapshot.estimate)}</strong> (95% sampling interval {pointChange(snapshot.samplingInterval95.lower)}
        {" to "}{pointChange(snapshot.samplingInterval95.upper)}).</p>
      <p>{snapshot.estimationAssumptions}</p>
      <p>{snapshot.controlRationale}</p>
      <ComparisonReportDetails context={snapshot.metricContext}
        limit="Pre-policy fit, tuning, and placebo diagnostics describe the recorded panel. Causal interpretation requires separate design assumptions."
        uncertainty={[{ report: snapshot.uncertaintyReport, href: comparisonPath(slug) }]} />
      <p><a href={comparisonPath(slug)}>Archived comparison</a> <code>{id}</code> · <code>{snapshot.method}</code></p>
      <h4>Model releases benchmarked against this estimate</h4>
      <ul className={styles.pins}>{snapshot.forecasts.map(({ release }) => {
        const model = evaluation.snapshot.forecasts.find((forecast) => forecast.release.id === release.id &&
          forecast.release.snapshotSha256 === release.snapshotSha256);
        return <ModelPin key={release.id} release={release} title={model?.model.label} version={model?.release.version} />;
      })}</ul>
      <p><a href="#retrospective-forecasts">Replay assumptions and inputs for the model benchmarks</a></p>
      <h4>ACS panel evidence by year</h4>
      <ul className={styles.panel}>{snapshot.panel.map(({ year, treated, controls }) => <li key={year}>
        <strong>{year}</strong>
        <ul>{[treated, ...controls].map(({ evidence: { id, observation } }) => <li key={id}>
          <a href={`#panel-evidence-${id}`}>{snapshot.controls.find(({ rowKey }) => observation.rowKey === rowKey)?.label ?? "Massachusetts"}</a>
          {" "}<code>{id}</code>
        </li>)}</ul>
      </li>)}</ul>
    </article>)}
    {!research && <p>The research registry is currently unavailable.</p>}
    {research?.findings.map((finding) => {
      const study = studies.get(finding.studyId);
      const hypothesis = hypotheses.get(finding.hypothesisId);
      if (!study || !hypothesis) return null;
      const evidence = new Map(study.evidence.map((record) => [`${record.kind}/${record.id}`, { ...record, cited: false }]));
      for (const record of finding.evidence) {
        const key = `${record.kind}/${record.id}`;
        evidence.set(key, { ...record, label: evidence.get(key)?.label ?? "Evidence cited in finding",
          role: evidence.get(key)?.role ?? "context", cited: true });
      }
      return <article key={finding.id} id={`finding-${finding.id}`}>
        <h3>{study.title} · {hypothesis.label}</h3>
        <p><strong>{finding.result}</strong> {finding.interpretation}</p>
        <p>The finding was classified as {finding.direction} for the registered hypothesis.</p>
        <p><a href={researchPath(`finding-${finding.id}`)}>Published finding</a> <code>{finding.id}</code></p>
        <p><a href={researchPath(`study-${study.slug}`)}>Registered study</a> <code>{study.id}</code></p>
        <p><a href={researchPath(`hypothesis-${hypothesis.slug}`)}>Registered hypothesis</a> · Definition
          {" "}<code>{hypothesis.definition.definitionId}</code> rev. {hypothesis.definition.revision}</p>
        <h4>Study design and assumptions</h4>
        <p>{study.design}</p><p>{study.analysisPlan}</p><p>{study.limitations}</p>
        {finding.comparison && <p><a href={comparisonIds.has(finding.comparison.id) ? `#comparison-${finding.comparison.id}` :
          comparisonPath(finding.comparison.slug)}>Underlying comparison and its assumptions</a> <code>{finding.comparison.id}</code></p>}
        {study.evaluationSlug && <p><a href={evaluationPath(study.evaluationSlug)}>Study evaluation and replay inputs</a>
          {" "}<code>{study.evaluationId}</code></p>}
        {study.releases.length > 0 && <ul className={styles.pins}>{study.releases.map((release) => <ModelPin key={release.id}
          release={release} title={releases.get(release.id)?.title} version={releases.get(release.id)?.version} />)}</ul>}
        {evidence.size > 0 && <ul className={styles.pins}>{[...evidence.values()].map((record) => <li key={`${record.kind}/${record.id}`}>
          <a href={evidenceRecordPath(record)}>{record.label}</a>
          <small>{record.cited ? "Cited by finding" : "Registered study input"} · {record.role} · <code>{record.id}</code></small>
        </li>)}</ul>}
      </article>;
    })}
    {research?.disagreements.map(({ id, summary, firstFindingId, secondFindingId }) => <article key={id}>
      <h3>Recorded disagreement</h3>
      <p>{summary}</p>
      <p><a href={`#finding-${firstFindingId}`}>First finding</a> · <a href={`#finding-${secondFindingId}`}>Second finding</a>
        {" · "}<a href={researchPath(`disagreement-${id}`)}>Disagreement record and subsequent review</a></p>
    </article>)}
  </section>;
}

function ScenarioFindings({ archive, evaluation, explicit }: { archive: AduReport["archive"]; evaluation: Evaluation; explicit: boolean }) {
  const comparison = archive?.comparison;
  const release = archive?.groups.find((group) => group.release.id === comparison?.release.id)?.release;
  const target = evaluation.snapshot.outcome.target;
  const rows = comparison?.results.filter(({ source }) => source.entityId === target.entityId &&
    source.definitionId === target.definitionId && source.revision === target.revision) ?? [];
  const indexed = new Map(rows.filter(({ variableId }) => variableId !== undefined).map((row) => [row.variableId, row]));
  const rollups = (comparison?.aggregateDifferences ?? []).flatMap((aggregate) => {
    const row = indexed.get(aggregate.variableId);
    if (!row?.population || !archive?.statewidePopulation || !samePopulation(row.population.source, archive.statewidePopulation)) return [];
    return [{ row, ...aggregate }];
  });
  const compareQuery = comparison && new URLSearchParams({
    referenceId: comparison.reference.id, referenceVersion: String(comparison.reference.version),
    alternativeId: comparison.alternative.id, alternativeVersion: String(comparison.alternative.version),
  });
  return <section aria-labelledby="scenarios-heading">
    <h2 id="scenarios-heading">Versioned scenario results</h2>
    {!comparison ? <p role={explicit ? "status" : undefined}>{archive?.error ?? (explicit
      ? "The selected scenario versions could not be loaded."
      : "An archived scenario pair is currently unavailable.")}</p> : <>
      <p>These are conditional model projections. This comparison uses the published scenarios’ parameters and
        fixed assignments. It applies no observation update.</p>
      {archive.illustrative && <p>The temporal release uses illustrative subgroup dynamics, feedback, and statewide weights.</p>}
      <p><a href={`/api/knowledge/structural-scenarios/compare?${compareQuery}`}>Exact comparison and output source pointers</a>
        {" · "}<code>{comparison.method.kind}</code> v{comparison.method.version}</p>
      <ul className={styles.pins}><ModelPin release={comparison.release} title={release?.title} version={release?.version} /></ul>
      {rows.length > 0 ? <div className={styles.tableWrap} role="region" tabIndex={0} aria-label="Scenario results by population and period">
        <table>
          <caption>Modeled rent burden with 95% predictive intervals</caption>
          <thead><tr><th scope="col">Period</th><th scope="col">Population</th><th scope="col">Reference</th>
            <th scope="col">Alternative</th><th scope="col">Change</th></tr></thead>
          <tbody>{rows.map(({ variableId, referencePeriod, population, referenceMean, alternativeMean, meanDifference,
            referenceVariance, alternativeVariance, source }) =>
            <tr key={variableId ?? source.snapshotPointer}><th scope="row">{periodLabel(referencePeriod)}</th>
              <td>{population?.label ?? "Statewide"}</td>
              <td><ScenarioForecast mean={referenceMean} variance={referenceVariance} /></td>
              <td><ScenarioForecast mean={alternativeMean} variance={alternativeVariance} /></td>
              <td>{pointChange(meanDifference)}</td>
            </tr>)}</tbody>
        </table>
      </div> : <p>These versions do not project the case’s exact rent-burden measure.</p>}
      {rollups.length > 0 && <div className={styles.inset}>
        <h3>Statewide rollups and subgroup tradeoffs</h3>
        <ul>{rollups.map(({ row, source, meanDifference, contributions }) => {
          const increases = pointDirection(meanDifference) < 0 ? contributions.filter(({ subgroupMeanDifference }) =>
            pointDirection(subgroupMeanDifference) > 0).map(({ variableId }) => indexed.get(variableId)?.population?.label ?? "Subgroup") : [];
          return <li key={row.variableId}><strong>{periodLabel(row.referencePeriod)} · {pointChange(meanDifference)} statewide</strong>
            {increases.length > 0 && <p>Statewide improvement masks higher rent burden in {increases.join(" and ")}.</p>}
            <ul>{contributions.map(({ variableId, weight, subgroupMeanDifference, weightedMeanDifference }) => <li key={variableId}>
              {indexed.get(variableId)?.population?.label ?? "Subgroup"} · {pointChange(subgroupMeanDifference)} at weight {percent(weight * 100)}
              {" · Contribution "}{pointChange(weightedMeanDifference)}
            </li>)}</ul>
            <small>Aggregation source in the pinned release <code>{source.snapshotPointer}</code></small>
          </li>;
        })}</ul>
      </div>}
      <h3>Scenario assumptions and exact assignments</h3>
      {(["reference", "alternative"] as const).map((side) => {
        const scenario = comparison[side];
        return <div className={styles.inset} key={side}>
          <h4>{side === "reference" ? "Reference" : "Alternative"} · {scenario.label} · v{scenario.version}</h4>
          <p><a href={`/api/knowledge/structural-scenarios/${scenario.id}?version=${scenario.version}`}>Scenario version record</a>
            {" "}<code>{scenario.id}</code></p>
          <h5>Policy</h5><p>{scenario.conditions.policy.assumptions}</p><Assignments assignments={scenario.conditions.policy.assignments} />
          <h5>Market</h5><p>{scenario.conditions.market.assumptions}</p><Assignments assignments={scenario.conditions.market.assignments} />
        </div>;
      })}
      {archive.causalAssumptions && <div className={styles.inset}><h4>Released causal assumptions</h4>
        <CausalNotes assumptions={archive.causalAssumptions} /></div>}
    </>}
  </section>;
}

function ScenarioForecast({ mean, variance }: { mean: number; variance: number }) {
  const radius = 1.959963984540054 * Math.sqrt(variance);
  return <>{percent(mean)}<small>{radius === 0 ? "Fixed value" : `${percent(mean - radius)} to ${percent(mean + radius)}`}</small></>;
}

function PanelEvidence({ comparisons }: Pick<AduReport, "comparisons">) {
  const records = new Map(comparisons.flatMap(({ snapshot }) => snapshot.panel.flatMap(({ treated, controls }) =>
    [treated, ...controls].map(({ evidence }) => [evidence.id, evidence] as const))));
  if (!records.size) return null;
  return <section aria-labelledby="panel-heading">
    <h2 id="panel-heading">ACS comparison evidence index</h2>
    <ul className={styles.pins}>{[...records.values()].map((record) => <EvidencePin key={record.id} record={record} index />)}</ul>
  </section>;
}

export default async function MassachusettsAduScientificReport({ searchParams }: { searchParams: Promise<ScenarioSelection> }) {
  const selection = await searchParams;
  const report = await loadAduReport(selection);
  const explicit = selection.reference !== undefined || selection.alternative !== undefined;
  const query = new URLSearchParams();
  for (const side of ["reference", "alternative"] as const) {
    const pin = report?.archive?.pair[side] ?? selection[side];
    if (pin !== undefined) for (const value of [pin].flat()) query.append(side, value);
  }
  const workspace = `${massachusettsAduWorkspacePath}${query.size ? `?${query}` : ""}`;

  return <div className={site.site}>
    <div className={styles.screenOnly}><SiteHeader policyLab="location" /></div>
    <main className={`${site.container} ${styles.report}`}>
      <nav className={styles.actions} aria-label="Report actions">
        <Link href={workspace}>Back to research workspace</Link>
        {report && <PrintReport className={styles.print} />}
      </nav>
      <header className={styles.header}>
        <p className={styles.kicker}>Scientific report</p>
        <h1>Massachusetts ADU reform and rent burden</h1>
        {report && <p>Statewide observations, retrospective model forecasts, comparison estimates, and the selected published policy and market scenarios.</p>}
      </header>
      {report ? <>
        <nav className={styles.contents} aria-label="Report contents">
          <a href="#replay-heading">Observations and forecasts</a>
          <a href="#comparisons-heading">Policy estimates and research</a>
          <a href="#scenarios-heading">Versioned scenarios</a>
        </nav>
        <ReplayFindings evaluation={report.evaluation} anchor={report.anchor} />
        <ComparativeFindings comparisons={report.comparisons} research={report.research} evaluation={report.evaluation} />
        <ScenarioFindings archive={report.archive} evaluation={report.evaluation} explicit={explicit} />
        <PanelEvidence comparisons={report.comparisons} />
      </> : <p>The case records needed to generate the report are currently unavailable.</p>}
    </main>
  </div>;
}
