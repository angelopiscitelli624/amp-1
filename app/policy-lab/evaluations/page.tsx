import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { knowledgeReader } from "@/src/knowledge/graph";
import { listInterventionEvaluations, readInterventionEvaluation } from "@/src/knowledge/intervention-outcome-evaluation";
import { KnowledgeWriteError, slug } from "@/src/knowledge/write-input";
import { massachusettsAduCasePath } from "../../knowledge/locations";
import { ForecastScoreDetails } from "../../knowledge/comparison-report-details";
import { SiteHeader } from "../../site-navigation";
import site from "../../site.module.css";
import styles from "./evaluations.module.css";

export const metadata: Metadata = { title: "Outcome evaluations · Civic policy laboratory" };

const missingLabels = { "not-yet-available": "Not yet available", "not-collected": "Not collected", ineligible: "Ineligible evidence" };
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const api = "/api/knowledge/intervention-forecasts";

async function loadPage(forecastParam?: string, evaluationParam?: string) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;
  try {
    const reader = knowledgeReader(databaseUrl);
    const forecastSlug = forecastParam === undefined ? undefined : slug({ forecast: forecastParam }, "forecast");
    const { evaluations } = await listInterventionEvaluations(reader, { forecastSlug });
    const entry = evaluationParam === undefined ? evaluations[0] :
      { slug: slug({ evaluation: evaluationParam }, "evaluation"), forecastSlug: slug({ forecastSlug }, "forecastSlug") };
    const record = entry ? await readInterventionEvaluation(reader, entry.forecastSlug, entry.slug) : null;
    return { evaluations, record };
  } catch (error) {
    if (error instanceof KnowledgeWriteError && (error.status === 400 || error.status === 404)) notFound();
    console.error("Outcome evaluation read failed.", error instanceof Error && "code" in error ? error.code : undefined);
    return null;
  }
}

type Evaluation = Awaited<ReturnType<typeof readInterventionEvaluation>>;

function OutcomeCard({ entry, archive }: {
  entry: Evaluation["snapshot"]["outcomes"][number]; archive: { forecast: string; evaluation: string };
}) {
  const { outcome, coverageGaps, predictions } = entry;
  const scoreUnit = outcome.unit === "percent" ? "percentage points" : outcome.unit;
  return <article className={styles.card} aria-labelledby={`outcome-${outcome.slug}`}>
    <h3 id={`outcome-${outcome.slug}`}>{outcome.measure}</h3>
    <p>{outcome.collectionPeriod} · {outcome.rowKey} · {outcome.unit}</p>
    {entry.status === "missing" ? <p className={styles.status}>
      <strong>Missing outcome · {missingLabels[entry.reason]}</strong> {entry.detail}
    </p> : <>
      <p className={styles.status}><strong>Observed {number.format(entry.evidence.observation.value)} {outcome.unit}</strong>
        {" · "}<a href={`/api/knowledge/dataset-evidence/${entry.evidence.id}`}>
          {entry.evidence.dataset.slug} · dataset v{entry.evidence.dataset.version}
        </a>
      </p>
      <dl className={styles.coverage}>
        <dt>Evidence population</dt><dd>{entry.evidenceCoverage.population}</dd>
        <dt>Evidence geography</dt><dd>{entry.evidenceCoverage.geography}</dd>
        <dt>Evidence limitations</dt><dd>{entry.evidence.dataset.limitations} {entry.evidenceCoverage.missingness}</dd>
      </dl>
    </>}
    <div className={styles.tableWrap} tabIndex={0} role="region" aria-label={`Forecasts and scores for ${outcome.measure}`}>
      <table>
        <caption>Predictions and scores</caption>
        <thead><tr>
          <th scope="col">Model release</th><th scope="col">Forecast mean</th><th scope="col">95% interval</th>
          <th scope="col">Observed minus forecast ({scoreUnit})</th>
          <th scope="col">Absolute error ({scoreUnit})</th><th scope="col">Interval coverage</th>
        </tr></thead>
        <tbody>{predictions.map(({ model, release, forecastMean, predictiveInterval95 }) => {
          const score = entry.status === "scored" ? entry.scores.find(({ releaseId }) => releaseId === release.id) : undefined;
          return <tr key={release.id}>
            <th scope="row"><a href={`/api/knowledge/releases/${release.id}`}>{model.label}</a></th>
            <td>{number.format(forecastMean)}</td>
            <td>{number.format(predictiveInterval95.lower)} to {number.format(predictiveInterval95.upper)}</td>
            <td>{score ? number.format(score.observedMinusForecast) : "Unscored"}</td>
            <td>{score ? number.format(score.absoluteError) : "Unscored"}</td>
            <td>{score ? (score.withinPredictiveInterval ? "Inside interval" : "Outside interval") : "Unscored"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {entry.status === "scored" && entry.baselineScore && <p>
      <a href={`/api/knowledge/dataset-evidence/${entry.baselineScore.evidenceId}`}>Prior-year observed benchmark</a>
      {" · "}{number.format(entry.baselineScore.forecastMean)} {scoreUnit}
      {" · "}Observed minus benchmark {number.format(entry.baselineScore.observedMinusForecast)} {scoreUnit}
      {" · "}Absolute error {number.format(entry.baselineScore.absoluteError)} {scoreUnit}
    </p>}
    {entry.status === "scored" && <ForecastScoreDetails inputs={entry.comparisonInputs} releases={predictions} archive={archive} />}
    {coverageGaps.length > 0 && <><h4>Coverage gaps</h4>
      <ul>{coverageGaps.map(({ dimension, detail }, index) => <li key={index}><strong>{dimension}</strong> · {detail}</li>)}</ul>
    </>}
  </article>;
}

function EvaluationDetail({ record }: { record: Evaluation }) {
  const { snapshot, forecastSlug } = record;
  const observed = snapshot.outcomes.filter(({ status }) => status === "scored").length;
  const query = new URLSearchParams({ forecastSlug, slug: record.slug });
  return <section className={styles.detail} aria-labelledby="evaluation-heading">
    <header className={styles.intro}>
      <h2 id="evaluation-heading">{record.slug}</h2>
      <p>{observed} scored · {snapshot.outcomes.length - observed} missing</p>
      <p>{snapshot.limitations}</p>
      <dl className={styles.coverage}>
        <dt>Registered population</dt><dd>{snapshot.population}</dd>
        <dt>Geographic scope</dt><dd>{snapshot.geography}</dd>
        <dt>Forecast horizon</dt><dd>{snapshot.timeHorizon.start} to {snapshot.timeHorizon.end}</dd>
        <dt>Scoring rule</dt><dd><code>{snapshot.scoring}</code></dd>
      </dl>
      <p><a href={`${api}?slug=${encodeURIComponent(forecastSlug)}`}>Frozen forecast protocol</a>
        {" · "}<a href={`${api}/evaluations?${query}`}>Evaluation JSON</a></p>
    </header>
    {snapshot.outcomes.map((entry) => <OutcomeCard key={entry.outcome.slug} entry={entry}
      archive={{ forecast: forecastSlug, evaluation: record.slug }} />)}
    {snapshot.implementationReports.length > 0 && <section className={styles.card} aria-labelledby="evaluation-implementation">
      <h3 id="evaluation-implementation">Implementation and historical context</h3>
      {snapshot.implementationReports.map(({ id, slug, snapshot }) => <article key={id}>
        <h4><a href={`${api}/implementation?${new URLSearchParams({ forecastSlug, reportSlug: slug })}`}>{slug}</a></h4>
        <p>{snapshot.version && snapshot.kind === "historical-context" ? "Historical context" : "Implementation"}
          {" · "}{snapshot.periodStart} to {snapshot.periodEnd}</p>
        {snapshot.version && snapshot.coverageGaps.length > 0 && <ul>
          {snapshot.coverageGaps.map(({ dimension, excluded, implication }, index) =>
            <li key={index}><strong>{dimension}</strong> · {excluded} {implication}</li>)}
        </ul>}
      </article>)}
    </section>}
  </section>;
}

export default async function EvaluationPage({ searchParams }: {
  searchParams: Promise<{ forecast?: string | string[]; evaluation?: string | string[] }>;
}) {
  const { forecast, evaluation } = await searchParams;
  if (Array.isArray(forecast) || Array.isArray(evaluation)) notFound();
  const data = await loadPage(forecast, evaluation);
  return <div className={site.site}>
    <SiteHeader policyLab="location" />
    <main className={`${site.container} ${styles.page}`}>
      <header className={styles.intro}>
        <Link href={massachusettsAduCasePath}>Massachusetts ADU policy case</Link>
        <h1>Outcome evaluations</h1>
      </header>
      {!data ? <p>Outcome evaluations are temporarily unavailable.</p> :
        data.record ? <div className={styles.layout}>
          <nav className={styles.card} aria-label="Published outcome evaluations">
            <h2>Published evaluations</h2>
            <ul>{data.evaluations.map((entry) => <li key={`${entry.forecastSlug}/${entry.slug}`}>
              <Link href={{ query: { forecast: entry.forecastSlug, evaluation: entry.slug } }}
                aria-current={entry.slug === data.record?.slug && entry.forecastSlug === data.record.forecastSlug ? "page" : undefined}>
                {entry.slug}
              </Link>
            </li>)}</ul>
            {forecast && <Link href="/policy-lab/evaluations">All evaluations</Link>}
          </nav>
          <EvaluationDetail record={data.record} />
        </div> : <p>No outcome evaluations have been published for this selection.</p>}
    </main>
  </div>;
}
