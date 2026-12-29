import type { Metadata } from "next";
import Link from "next/link";
import { knowledgeReader } from "@/src/knowledge/graph";
import { evaluationSlug, readMassachusettsAduCase } from "@/src/knowledge/massachusetts-adu-case";
import { hasResearchStudy } from "@/src/knowledge/research";
import type { StructuralInterventionEvaluation } from "@/src/knowledge/structural-intervention-evaluation";
import { domainPath, housingDomain, massachusettsAduRecordsPath, massachusettsAduWorkspacePath, massachusettsAduResearchPath, massachusettsAduResearchSlug,
  massachusettsAduResearchStudy, nycCongestionPricingPath } from "../../knowledge/locations";
import { SiteHeader } from "../../site-navigation";
import { ForecastScoreDetails } from "../../knowledge/comparison-report-details";
import site from "../../site.module.css";
import { percent, pointChange } from "./format";
import { PolicyDiagnostics } from "./policy-diagnostics";
import { ProspectiveForecastSection } from "./prospective-forecast-section";
import { ScenarioExplorer } from "./scenario-explorer";
import styles from "./policy-lab.module.css";

export const metadata: Metadata = {
  title: "Massachusetts ADU reform · Civic policy laboratory",
  description: "Trace the Massachusetts ADU rollout, observed rent burden, pinned forecasts, and synthetic-control placebo tests.",
};

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
const counts = new Intl.NumberFormat("en-US");
const measurementStatus = {
  supported: "Supported for the stated use",
  unsupported: "Unsupported for the stated use",
  "insufficient-evidence": "Insufficient evidence",
};
const reportDates: Record<string, { label: string; date: string }> = {
  "Certificates of occupancy in the early survey": { label: "July 2025", date: "2025-07" },
  "ADUs permitted or approved": { label: "February 5, 2026", date: "2026-02-05" },
};

type Snapshot = StructuralInterventionEvaluation["snapshot"];

function Implementation({ policy }: { policy: Snapshot["policy"] }) {
  const reports = [...policy.reportedResults].sort((a, b) =>
    (reportDates[a.label]?.date ?? "").localeCompare(reportDates[b.label]?.date ?? ""));
  return <section className={styles.panel} id="implementation" aria-labelledby="implementation-title">
    <h2 id="implementation-title">Implementation</h2>
    <ol className={styles.timeline}>
      <li>
        <time dateTime={policy.effectiveDate}>{dateFormat.format(new Date(policy.effectiveDate))}</time>
        <h3>By-right permitting took effect</h3>
        <p>Owners could apply directly to municipal building officials for one qualifying accessory dwelling unit in a single-family zoning district.</p>
        <p>{policy.jurisdiction}.</p>
        <a href={policy.implementationSourceUrl}>Read the law <span aria-hidden="true">↗</span></a>
      </li>
      {reports.map((report) => {
        const date = reportDates[report.label];
        return <li key={report.label}>
          {date && <time dateTime={date.date}>{date.label}</time>}
          <h3><span>{report.unit.includes("approximate") ? "About " : ""}{counts.format(report.value)}</span> {report.label[0].toLowerCase() + report.label.slice(1)}</h3>
          <p>{report.scope}</p>
          <a href={report.sourceUrl}>State reporting <span aria-hidden="true">↗</span></a>
        </li>;
      })}
    </ol>
    <details className={styles.details}>
      <summary>Implementation rules and reporting</summary>
      <p>{policy.implementation}</p>
    </details>
  </section>;
}

function Forecasts({ outcome, forecasts, scenario, comparisonInputs, slug }: Pick<Snapshot, "outcome" | "forecasts" | "scenario" | "comparisonInputs"> & { slug: string }) {
  const observed = outcome.observation.value;
  const lower = Math.floor(Math.min(observed, ...forecasts.map(({ predictiveInterval95 }) => predictiveInterval95.lower)));
  const upper = Math.ceil(Math.max(observed, ...forecasts.map(({ predictiveInterval95 }) => predictiveInterval95.upper)));
  const position = (value: number) => 100 * (value - lower) / Math.max(1, upper - lower);
  return <section className={styles.panel} id="forecasts" aria-labelledby="forecasts-title">
    <h2 id="forecasts-title">Pinned forecasts</h2>
    <p className={styles.intro}>Both models replay a scenario with 1,600 additional occupied ADUs and financing pressure held fixed.</p>
    <figure className={styles.forecastFigure}>
      <figcaption>
        <strong>2025 rent burden</strong>
        <span><i aria-hidden="true" /> Observed {percent(observed)}</span>
      </figcaption>
      {forecasts.map((forecast) => {
        const { model, release, forecastMean, predictiveInterval95, forecastChange, referenceMean, observedMinusForecast } = forecast;
        return <div className={styles.forecast} key={release.id}>
          <div className={styles.forecastHead}>
            <h3>{model.label.replace(/ ACS example$/u, "")}</h3>
            <strong>{percent(forecastMean)}</strong>
          </div>
          <div className={styles.forecastMarks} aria-hidden="true">
            <span className={styles.forecastRange} style={{
              left: `${position(predictiveInterval95.lower)}%`,
              width: `${position(predictiveInterval95.upper) - position(predictiveInterval95.lower)}%`,
            }} />
            <span className={styles.forecastPoint} style={{ left: `${position(forecastMean)}%` }} />
            <span className={styles.observedMark} style={{ left: `${position(observed)}%` }} />
          </div>
          <p className={styles.rangeText}>95% predictive interval {percent(predictiveInterval95.lower)} to {percent(predictiveInterval95.upper)}</p>
          <dl className={styles.forecastStats}>
            <div><dt>Reference</dt><dd>{percent(referenceMean)}</dd></div>
            <div><dt>Forecast change</dt><dd>{pointChange(forecastChange)}</dd></div>
            <div><dt>Observed minus forecast</dt><dd>{pointChange(observedMinusForecast)}</dd></div>
          </dl>
          <a className={styles.recordLink} href={`/api/knowledge/releases/${release.id}`} title={release.snapshotSha256}>
            Pinned release v{release.version} · Model revision {model.revision} <span aria-hidden="true">↗</span>
          </a>
        </div>;
      })}
    </figure>
    <ForecastScoreDetails inputs={comparisonInputs} releases={forecasts} archive={{ retrospective: slug }} />
    <details className={styles.details}>
      <summary>Scenario assumptions</summary>
      <p>{scenario.assumptions}</p>
      <a href={scenario.sourceUrl}>State projection <span aria-hidden="true">↗</span></a>
    </details>
  </section>;
}

function CaseContent({ data, analysis, forecast }: {
  data: Extract<Awaited<ReturnType<typeof readMassachusettsAduCase>>, { status: "ready" }>;
  analysis?: string | string[];
  forecast?: string;
}) {
  const { evaluation, comparisons } = data;
  const { policy, outcome, anchorEvidence, forecasts, scenario } = evaluation.snapshot;
  const anchor = anchorEvidence.find(({ target, observation }) =>
    target.definitionId === outcome.target.definitionId && target.revision === outcome.target.revision &&
    target.entityId === outcome.target.entityId && observation.rowKey === outcome.observation.rowKey);
  const observed = outcome.observation.value;
  const selected = comparisons.find(({ key }) => key === analysis) ?? comparisons[0];
  const withinForecasts = forecasts.every(({ predictiveInterval95 }) =>
    observed >= predictiveInterval95.lower && observed <= predictiveInterval95.upper);
  return <>
    <section className={styles.hero} aria-labelledby="case-title">
      <div className={styles.heroText}>
        <p className={styles.kicker}>Civic policy laboratory</p>
        <h1 id="case-title">Massachusetts ADU reform</h1>
        <p>Massachusetts made it easier to build accessory dwelling units. Did rent burden change in the first year?</p>
        {withinForecasts && <p className={styles.takeaway}>The statewide observation fell within both forecast intervals.
          {selected && " The comparison results leave the policy effect uncertain."}</p>}
      </div>
      <div className={styles.outcome}>
        <span className={styles.kicker}>2025 observed rent burden</span>
        <strong>{percent(observed)}</strong>
        <p>Share of Massachusetts renter-occupied units paying at least 30% of household income in gross rent, among units with a computed ratio.</p>
        {anchor && <p className={styles.previous}><b>{percent(anchor.observation.value)}</b> in 2024 <span>{pointChange(observed - anchor.observation.value)} year over year</span></p>}
        <a href={`/api/knowledge/dataset-evidence/${outcome.id}`}>Pinned ACS evidence <span aria-hidden="true">↗</span></a>
      </div>
    </section>
    <nav className={styles.caseNav} aria-label="Case sections">
      <a href="#implementation">Implementation</a>
      <a href="#forecasts">Forecasts</a>
      <Link href={massachusettsAduWorkspacePath}>Research workspace</Link>
      <Link href={massachusettsAduRecordsPath}>Published records</Link>
      <a href="#scenario">Scenario explorer</a>
      <a href="#prospective-forecasts">Prospective forecasts</a>
      <a href="#diagnostics">Donor weights and placebos</a>
      <Link href={`/policy-lab/causal-evaluations?replay=${evaluation.slug}`}>Causal evaluation</Link>
      <a href="#evidence">Evidence</a>
      <Link href={nycCongestionPricingPath}>NYC congestion pricing</Link>
    </nav>
    <div className={styles.findings}>
      <Implementation policy={policy} />
      <Forecasts outcome={outcome} forecasts={forecasts} scenario={scenario}
        comparisonInputs={evaluation.snapshot.comparisonInputs} slug={evaluation.slug} />
    </div>
    {data.scenario ? <ScenarioExplorer scenario={data.scenario} /> : <section className={`${styles.panel} ${styles.scenario}`} id="scenario">
      <h2>Scenario explorer</h2>
      <p>The pinned scenario inputs are temporarily unavailable.</p>
    </section>}
    <ProspectiveForecastSection selected={forecast} replay={evaluation.snapshot} />
    <PolicyDiagnostics comparisons={comparisons} selected={selected} forecasts={forecasts} />
    <section className={`${styles.panel} ${styles.evidence}`} id="evidence" aria-labelledby="evidence-title">
      <div>
        <h2 id="evidence-title">Evidence and limitations</h2>
        <p>The statewide survey includes Boston and January before implementation. The state’s permit counts, occupancy reports, and modeled net additions cover different stages.</p>
        {data.measurementValidations.map(({ id, version, snapshot }) => <div key={id}>
          <h3>ACS recent-stock proxy</h3>
          <p><strong>{measurementStatus[snapshot.status]}.</strong> {snapshot.conclusion}</p>
          <a href={`/api/knowledge/measurement-validations/${id}?version=${version}`}>Measurement validation · v{version}</a>
        </div>)}
      </div>
      <ul>
        <li><a href={outcome.dataset.sourceUrl}>2025 ACS table B25070 <span aria-hidden="true">↗</span></a></li>
        {anchor && <li><a href={`/api/knowledge/dataset-evidence/${anchor.id}`}>Pinned 2024 rent-burden evidence <span aria-hidden="true">↗</span></a></li>}
        <li><a href={`/api/knowledge/structural-intervention-evaluations?slug=${evaluationSlug}`}>Full evaluation record <span aria-hidden="true">↗</span></a></li>
      </ul>
    </section>
  </>;
}

export default async function MassachusettsAduCase({ searchParams }: {
  searchParams: Promise<{ analysis?: string | string[]; forecast?: string | string[] }>;
}) {
  const [data, { analysis, forecast }] = await Promise.all([readMassachusettsAduCase(), searchParams]);
  const selected = typeof forecast === "string" ? forecast : undefined;
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  const researchRegistered = data.status === "ready" && databaseUrl &&
    await hasResearchStudy(knowledgeReader(databaseUrl), massachusettsAduResearchSlug, massachusettsAduResearchStudy)
      .catch((error: unknown) => {
        console.error("Massachusetts ADU research link read failed.", error instanceof Error && "code" in error ? error.code : undefined);
        return false;
      });
  return <div className={site.site}>
    <SiteHeader policyLab="location" />
    <main className={`${site.container} ${styles.page}`}>
      <div className={styles.breadcrumb}><Link href={domainPath(housingDomain)}>Housing affordability</Link><span aria-hidden="true">/</span> Policy lab
        {researchRegistered && <><span aria-hidden="true">/</span>
          <Link href={`${massachusettsAduResearchPath}#study-${massachusettsAduResearchStudy}`}>Research study</Link></>}
      </div>
      {data.status === "ready" ? <CaseContent data={data} analysis={analysis} forecast={selected} /> : <>
        <section className={styles.panel}>
          <h1>Massachusetts ADU reform</h1>
          <p>{data.status === "unpublished" ? "The case evaluation has yet to be published in this workspace." : "The case records are temporarily unavailable."}</p>
          <p><Link href={nycCongestionPricingPath}>NYC congestion pricing published records</Link></p>
        </section>
        <ProspectiveForecastSection selected={selected} />
      </>}
    </main>
  </div>;
}
