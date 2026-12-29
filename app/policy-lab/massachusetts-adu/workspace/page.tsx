import type { Metadata } from "next";
import Link from "next/link";
import type { DatasetEvidence } from "@/src/knowledge/dataset-evidence-types";
import { domainPath, housingDomain, massachusettsAduCasePath, massachusettsAduRecordsPath, massachusettsAduReportPath, massachusettsAduResearchPath,
  massachusettsAduResearchSlug, researchQuestionPath } from "../../../knowledge/locations";
import { AttributionName } from "../../../research/attribution-name";
import { ForecastScoreDetails } from "../../../knowledge/comparison-report-details";
import { SiteHeader } from "../../../site-navigation";
import site from "../../../site.module.css";
import { percent, pointChange } from "../format";
import { ConditioningSensitivity } from "./conditioning-sensitivity";
import { Deliberation } from "./deliberation/deliberation";
import { loadDeliberation } from "./deliberation/load-deliberation";
import { EvidenceVisualization } from "./evidence-visualization";
import { ExplanationNavigation, ExplanationPaths, hypothesisAnchor } from "./explanations";
import { LaborExplorer } from "./labor-exploration";
import { loadAduWorkspace } from "./load-workspace";
import { ScenarioComparison } from "./scenario-comparison";
import { VersionedScenarios } from "./versioned-scenarios";
import styles from "./workspace.module.css";

export const metadata: Metadata = {
  title: "Massachusetts ADU research workspace · Civic policy laboratory",
  description: "Investigate rent burden after Massachusetts ADU reform using competing models, pinned evidence, and comparable policy scenarios.",
};

type Workspace = Awaited<ReturnType<typeof loadAduWorkspace>>;
type ReadyCase = Extract<Workspace["data"], { status: "ready" }>;
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

const evidenceNames: Record<string, string> = {
  "rent-burden-30-plus": "Rent burden",
  "recent-housing-stock-share": "Recent housing stock",
  "annual-30-year-rate": "Mortgage rates",
};

function evidenceName({ observation, transformation }: DatasetEvidence) {
  return evidenceNames[observation.transformationSlug] ?? transformation.label;
}

function evidencePath(id: string) {
  return `/api/knowledge/dataset-evidence/${id}`;
}

function CompetingModels({ data, explanations, research }: {
  data: ReadyCase;
  explanations: Workspace["explanations"];
  research: Workspace["research"];
}) {
  const { evaluation, scenario } = data;
  const { forecasts, anchorEvidence } = evaluation.snapshot;

  return <section id="models" className={styles.section} aria-labelledby="models-heading">
    <h2 id="models-heading">Competing explanations</h2>
    <p>Both models use the same 2024 evidence. Their assumptions give housing supply and financing different influence on rent burden.</p>
    <ExplanationNavigation explanations={explanations} />
    <p className={styles.sectionFoot}><a href="#adu-outcome-intervals">Compare the forecasts with the ACS observations</a></p>
    <div className={styles.modelGrid}>
      {forecasts.map(({ release, model, causalAssumptions, forecastChange, referenceMean, observedMinusForecast }) => {
        const sensitivity = scenario?.models.find(({ releaseId }) => releaseId === release.id);
        const hypothesis = explanations.find(({ forecast }) => forecast.release.id === release.id);
        return <article id={`model-${release.id}`} className={styles.model} key={release.id}>
          <h3>{model.label.replace(/ ACS example$/u, "")}</h3>
          {hypothesis && <p>Published by <AttributionName provenance={hypothesis.publication.provenance} /></p>}
          <dl className={styles.facts}>
            <div><dt>Reference rent burden</dt><dd>{percent(referenceMean)}</dd></div>
            <div><dt>Modeled policy change</dt><dd>{pointChange(forecastChange)}</dd></div>
            <div><dt>Observed minus forecast</dt><dd>{pointChange(observedMinusForecast)}</dd></div>
          </dl>
          {sensitivity && <p>Per 1 pp increase in the proxy, the modeled response is <strong>{pointChange(sensitivity.recentStockResponse)}</strong> for recent housing stock
            and <strong>{pointChange(sensitivity.financingResponse)}</strong> for the mortgage rate.</p>}
          <details><summary>Model assumptions and evidence</summary>
            <ul className={styles.assumptions}>
              <li>{causalAssumptions.causalDirection}</li><li>{causalAssumptions.disturbanceIndependence}</li>
              <li>{causalAssumptions.nonTargetInvariance}</li>
            </ul>
            <ul className={styles.links}>{anchorEvidence.map((record) => <li key={record.id}>
              <a href={`#evidence-${record.id}`}>{evidenceName(record)} baseline</a>
            </li>)}</ul>
          </details>
          <a className={styles.recordLink} href={`/api/knowledge/releases/${release.id}`} title={release.snapshotSha256}>
            Release v{release.version} · model revision {model.revision} <span aria-hidden="true">↗</span>
          </a>
          {hypothesis && hypothesis.publication.claims.length > 0 && <details>
            <summary>Claims in this release and their authors</summary>
            <ul className={styles.assumptions}>{hypothesis.publication.claims.map((claim) => <li key={`${claim.id}/${claim.revision}`}>
              {claim.proposition} <span>Revision {claim.revision} · Authored by <AttributionName provenance={claim.provenance} /></span>
            </li>)}</ul>
          </details>}
          {hypothesis && <p><a href={`#${hypothesisAnchor(hypothesis.key)}`}>Follow the hypothesis evidence</a></p>}
        </article>;
      })}
    </div>
    <ConditioningSensitivity
      key={evaluation.id}
      models={forecasts.map(({ release, model }) => ({
        id: release.id, label: model.label.replace(/ ACS example$/u, ""),
        execution: explanations.find(({ forecast }) => forecast.release.id === release.id)?.conditioning,
      }))}
      variableId={evaluation.snapshot.outcome.target.entityId}
      evidence={Object.fromEntries(anchorEvidence.map((record) => [record.id, evidenceName(record)]))}
      legacy={forecasts.some(({ forecastExecution }) => !forecastExecution)}
    />
    <ForecastScoreDetails inputs={evaluation.snapshot.comparisonInputs} releases={forecasts} archive={{ retrospective: evaluation.slug }} />
    <ExplanationPaths data={data} explanations={explanations} research={research} />
  </section>;
}

function Evidence({ data, evidenceChart }: { data: ReadyCase; evidenceChart: Workspace["evidenceChart"] }) {
  const { outcome, anchorEvidence } = data.evaluation.snapshot;
  const records = [{ record: outcome, role: "2025 observed outcome" },
    ...anchorEvidence.map((record) => ({ record, role: "2024 model input" }))];
  return <section id="evidence" className={styles.section} aria-labelledby="evidence-heading">
    <h2 id="evidence-heading">Evidence and uncertainty</h2>
    {evidenceChart && <EvidenceVisualization evidence={evidenceChart} />}
    <div className={styles.evidenceGrid}>
      {records.map(({ record, role }) => <article key={record.id} id={`evidence-${record.id}`} className={styles.evidenceTile}>
        <p className={styles.eyebrow}>{role}</p>
        <h3><a href={evidencePath(record.id)}>{evidenceName(record)}</a></h3>
        <strong>{percent(record.observation.value)}</strong>
        <p>{record.dataset.collectionPeriod}</p>
        <details><summary>Coverage and limitations</summary>
          <p>{record.dataset.sourceRelease} · Dataset v{record.dataset.version}</p>
          <p>{record.transformation.label}.</p>
          <p>{record.dataset.limitations}</p>
          <a href={record.dataset.sourceUrl}>Original data source <span aria-hidden="true">↗</span></a>
        </details>
      </article>)}
    </div>
    {data.measurementValidations.map(({ id, version, snapshot }) => <div className={styles.note} key={id}>
      <strong>Can recent housing stock measure ADU uptake?</strong>
      <p>{snapshot.conclusion}</p>
      <a href={`/api/knowledge/measurement-validations/${id}?version=${version}`}>Measurement validation v{version}</a>
    </div>)}
    <p className={styles.sectionFoot}><Link href={`/policy-lab/causal-evaluations?replay=${data.evaluation.slug}`}>Inspect causal assumptions and comparison designs <span aria-hidden="true">↗</span></Link></p>
  </section>;
}

export default async function MassachusettsAduWorkspace({ searchParams }: {
  searchParams: Promise<{ reference?: string | string[]; alternative?: string | string[] }>;
}) {
  const selection = await searchParams;
  const { data, research, archive, explanations, labor, evidenceChart } = await loadAduWorkspace(selection);
  const discussion = data.status === "ready" ? await loadDeliberation(data, research, archive) : null;
  const selectedScenarioKeys = archive?.comparison
    ? [archive.comparison.reference, archive.comparison.alternative].map(({ id, version }) => `scenario:${id}:${version}`)
    : [];
  const reportQuery = new URLSearchParams();
  for (const side of ["reference", "alternative"] as const) {
    const pin = archive?.pair[side] ?? selection[side];
    if (pin !== undefined) for (const value of [pin].flat()) reportQuery.append(side, value);
  }
  const reportUrl = `${massachusettsAduReportPath}${reportQuery.size ? `?${reportQuery}` : ""}`;
  const snapshot = data.status === "ready" ? data.evaluation.snapshot : null;
  const study = data.status === "ready" ? research?.studies.find(({ evaluationId }) => evaluationId === data.evaluation.id) : undefined;
  const anchor = snapshot?.anchorEvidence.find(({ target, observation }) => target.definitionId === snapshot.outcome.target.definitionId &&
    target.revision === snapshot.outcome.target.revision && observation.rowKey === snapshot.outcome.observation.rowKey);

  return <div className={site.site}>
    <SiteHeader policyLab="location" />
    <main className={`${site.container} ${styles.page}`}>
      <nav className={styles.breadcrumb} aria-label="Breadcrumb">
        <Link href={domainPath(housingDomain)}>Housing affordability</Link><span aria-hidden="true">/</span>
        <Link href={massachusettsAduCasePath}>Massachusetts ADU case</Link><span aria-hidden="true">/</span>
        <span aria-current="page">Research workspace</span>
      </nav>
      <header className={styles.hero}>
        <div className={styles.question}>
          <p className={styles.eyebrow}>Massachusetts ADU reform</p>
          <h1>Can more homes ease rent burden?</h1>
          <p>How much could the by-right accessory dwelling unit reform change rent burden, and how sensitive are the forecasts to housing supply and mortgage rates?</p>
          {snapshot && <ul className={styles.scope}>
            <li><strong>Policy coverage</strong> {snapshot.policy.jurisdiction}</li>
            <li><strong>Effective</strong> <time dateTime={snapshot.policy.effectiveDate}>{date.format(new Date(snapshot.policy.effectiveDate))}</time></li>
          </ul>}
          {snapshot && <div className={styles.heroActions}>
            <Link className={styles.reportLink} href={reportUrl}>Generate scientific report</Link>
            <Link className={styles.reportLink} href={massachusettsAduRecordsPath}>Published records</Link>
          </div>}
        </div>
        {snapshot && <aside className={styles.observation} aria-label="Observed outcome">
          <p className={styles.eyebrow}>2025 ACS · Statewide</p>
          <strong>{percent(snapshot.outcome.observation.value)}</strong>
          <p>Share of renter-occupied units paying at least 30% of household income in gross rent, among units with a computed ratio.</p>
          {anchor && <p className={styles.prior}><b>{pointChange(snapshot.outcome.observation.value - anchor.observation.value)}</b> from {percent(anchor.observation.value)} in 2024</p>}
          <a href={`#evidence-${snapshot.outcome.id}`}>Inspect the observation <span aria-hidden="true">↓</span></a>
        </aside>}
      </header>
      {data.status === "ready" ? <div className={styles.layout}>
        <nav className={styles.navigator} aria-label="Investigation sections">
          <a href="#models">Competing explanations</a>
          <a href="#labor">Labor and housing models</a>
          <a href="#evidence">Evidence and uncertainty</a>
          <a href="#scenarios">Policy and market scenarios</a>
          <a href="#research">Study and review</a>
          <a href="#deliberation">Public deliberation</a>
        </nav>
        <div className={styles.content}>
          <CompetingModels data={data} explanations={explanations} research={research} />
          <section id="labor" className={styles.section} aria-labelledby="labor-heading">
            <h2 id="labor-heading">Labor and housing models</h2>
            <p>Trace employment and household income from the labor model into the supply-led and financing-led housing forecasts.</p>
            {labor ? <LaborExplorer model={labor} /> : <p>The illustrative labor composition is currently unavailable.</p>}
          </section>
          <Evidence data={data} evidenceChart={evidenceChart} />
          <section id="scenarios" className={styles.section} aria-labelledby="scenarios-heading">
            <h2 id="scenarios-heading">Policy and market scenarios</h2>
            <p>Compare archived policy and financing assumptions over time using the same model release.</p>
            <VersionedScenarios archive={archive} target={data.evaluation.snapshot.outcome.target} />
            <h3 className={styles.scenarioProjectionHeading}>Explore the 2025 replay</h3>
            <p>Compare assumptions about occupied ADUs and mortgage rates across the two statewide forecasts.</p>
            {data.scenario ? <ScenarioComparison scenario={data.scenario} /> : <p>The pinned scenario inputs are currently unavailable.</p>}
            <p className={styles.sectionFoot}><Link href={`${massachusettsAduCasePath}#scenario`}>Adjust uptake and financing in the scenario explorer <span aria-hidden="true">↗</span></Link></p>
            <section aria-labelledby="counterfactual-support-heading">
              <h3 id="counterfactual-support-heading" className={styles.scenarioProjectionHeading}>Same-case counterfactual support</h3>
              <p>The pre-policy observations describe the baseline. The held-out outcome is used to score the forecasts. These records leave the factual ADU assignment for the same case and episode unestablished.</p>
              <ul>
                {data.evaluation.snapshot.forecasts.map(({ model, release }) => <li key={release.id}>
                  <a href={`/api/knowledge/releases/${release.id}`}>{model.label}</a>
                  {" · Unavailable. This case lacks a pinned factual assignment and a justification for sharing disturbances across assignments."}
                </li>)}
              </ul>
            </section>
          </section>
          <section id="research" className={styles.section} aria-labelledby="research-heading">
            <h2 id="research-heading">Study and review</h2>
            <p>{data.evaluation.snapshot.design}</p>
            {study && <p><Link href={researchQuestionPath(massachusettsAduResearchSlug, `study-${study.slug}`)}>{study.title}</Link>
              {" · Registered by "}<AttributionName provenance={study.provenance} /></p>}
            <ul className={styles.links}>
              <li><a href={`/api/knowledge/structural-intervention-evaluations?slug=${data.evaluation.slug}`}>Archived retrospective evaluation</a></li>
              <li><Link href={`${massachusettsAduCasePath}#implementation`}>Policy rollout and occupancy reporting</Link></li>
              <li><Link href={`${massachusettsAduCasePath}#prospective-forecasts`}>Prospective forecasts and outcome reviews</Link></li>
              {research && <li><Link href={massachusettsAduResearchPath}>Research question, findings, and revisions</Link></li>}
              {research?.revisions.map((review) => <li key={review.id}>
                <Link href={researchQuestionPath(massachusettsAduResearchSlug, `revision-${review.id}`)}>Scientific revision review</Link>
                {" · Proposed by "}<AttributionName provenance={review.provenance} />
                {review.decision && <> · Decision recorded by <AttributionName provenance={review.decision.provenance} /></>}
              </li>)}
            </ul>
          </section>
          <section id="deliberation" className={styles.section} aria-labelledby="deliberation-heading">
            <h2 id="deliberation-heading">Public deliberation</h2>
            <p>Anyone can read the discussion. Posting requires a contributor token. Cite the evidence records or scenario versions your comment relies on.</p>
            {discussion ? <Deliberation {...discussion} selectedScenarioKeys={selectedScenarioKeys} /> :
              <p>The discussion is temporarily unavailable.</p>}
          </section>
        </div>
      </div> : <section className={styles.section}>
        <h2>Case records</h2>
        <p>{data.status === "unpublished" ? "The retrospective evaluation has yet to be published." : "The case records are temporarily unavailable."}</p>
        <Link href={massachusettsAduCasePath}>Visit the policy case</Link>
      </section>}
    </main>
  </div>;
}
