import { knowledgeReader } from "@/src/knowledge/graph";
import { listAduProspectiveForecasts, readAduProspectiveForecast } from "@/src/knowledge/adu-prospective-forecast";
import { currentImplementationReports } from "@/src/knowledge/intervention-implementation";
import type { StructuralInterventionEvaluation } from "@/src/knowledge/structural-intervention-evaluation";
import Link from "next/link";
import { ForecastScoreDetails } from "../../knowledge/comparison-report-details";
import { percent, pointChange } from "./format";
import { ImplementationReportView } from "./implementation-report";
import { ProspectiveForecastEditor } from "./prospective-forecast-editor";
import styles from "./policy-lab.module.css";

const registeredDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York",
});
const yearFormat = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/New_York" });

async function readForecasts(selected: string | undefined) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;
  try {
    const reader = knowledgeReader(databaseUrl);
    const { forecasts } = await listAduProspectiveForecasts(reader, "housing-affordability");
    const choice = forecasts.find(({ slug }) => slug === selected) ?? forecasts[0];
    return { forecasts, record: choice ? await readAduProspectiveForecast(reader, choice.slug) : null };
  } catch (error) {
    console.error("Massachusetts ADU forecast history could not be read.", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function ProspectiveForecastSection({ selected, replay }: {
  selected?: string;
  replay?: StructuralInterventionEvaluation["snapshot"];
}) {
  const data = await readForecasts(selected);
  const record = data?.record;
  const protocol = record?.snapshot.protocol;
  const review = record?.review?.snapshot;
  const previous = data?.forecasts.find(({ id }) => id === record?.supersedesId);
  const successor = record && data?.forecasts.find(({ supersedesId }) => supersedesId === record.id);
  const caseLink = (slug: string) => `?forecast=${encodeURIComponent(slug)}#prospective-forecasts`;
  const defaults = record?.snapshot ?? replay;
  const reports = record?.reports ?? [];
  const corrections = new Map(reports.filter(({ supersedesId }) => supersedesId)
    .map(({ supersedesId, slug }) => [supersedesId, slug]));

  return <section className={styles.panel} id="prospective-forecasts" aria-labelledby="prospective-title">
    <h2 id="prospective-title">Prospective forecasts</h2>
    <p>Register both model forecasts before importing the annual statewide ACS B25070 outcome.
      The statewide rent-burden measure includes Boston.</p>
    <p><Link href="/policy-lab/evaluations">Browse outcome evaluations</Link></p>
    {!data && <p>Forecast records are temporarily unavailable.</p>}
    {data?.forecasts.length === 0 && <p>No forecasts have been registered.</p>}
    {data && data.forecasts.length > 0 && <nav aria-label="Forecast registrations" className={styles.caseNav}>
      {data.forecasts.map(({ slug, year, reviewed }) => <Link href={caseLink(slug)} key={slug}
        aria-current={slug === record?.slug ? "page" : undefined}>
        {year} · {slug} · {reviewed ? "Reviewed" : "Awaiting outcome"}
      </Link>)}
    </nav>}
    {record && <article className={styles.prospectiveRecord}>
      <h3>{record.snapshot.outcome.year} ACS rent burden</h3>
      <p>{review ? "Outcome review published" : "Awaiting outcome"} · Registered{" "}
        <time dateTime={record.provenance.createdAt}>{registeredDate.format(new Date(record.provenance.createdAt))} ET</time>
      </p>
      {previous && <p>Amends <Link href={caseLink(previous.slug)}>{previous.slug}</Link>.</p>}
      {successor && <p>Amended by <Link href={caseLink(successor.slug)}>{successor.slug}</Link>.</p>}
      <p>{record.snapshot.outcome.measure} {record.snapshot.outcome.collectionPeriod}.</p>
      <p>{record.snapshot.scenario.assumptions}</p>
      <p><a href={record.snapshot.scenario.sourceUrl}>Scenario source</a> ·{" "}
        <a href={record.snapshot.outcome.sourceUrl}>Expected Census source</a> ·{" "}
        <a href={`/api/knowledge/adu-forecasts?slug=${record.slug}`}>Registration and evidence JSON</a></p>
      <p>Scoring uses absolute forecast error and coverage by the registered 95% predictive intervals.</p>
      {protocol && <details className={styles.details}>
        <summary>Frozen intervention protocol · v{protocol.version}</summary>
        <dl>
          <dt>Target population</dt><dd>{protocol.population}</dd>
          <dt>Geographic scope</dt><dd>{protocol.geography}</dd>
          <dt>Intervention</dt><dd>{protocol.intervention}</dd>
          <dt>Comparison condition</dt><dd>{protocol.comparisonCondition}</dd>
          <dt>Time horizon</dt><dd>{protocol.timeHorizon.start} to {protocol.timeHorizon.end}</dd>
          <dt>Forecasting procedure</dt><dd>Condition each linear-Gaussian model on the pinned anchors, then forecast from its fixed scenario assignments.</dd>
          <dt>Scoring rule</dt><dd><code>{protocol.scoring}</code></dd>
        </dl>
        <h4>Expected outcomes</h4>
        <ul>{protocol.outcomes.map(({ slug, measure, transformation, rowKey, anchorEvidenceId }) => <li key={slug}>
          {measure} <a href={`/api/knowledge/dataset-evidence/${anchorEvidenceId}`}>
            Anchor measure · {rowKey} · {transformation.slug} v{transformation.version}
          </a>
        </li>)}</ul>
        <h4>Model assumptions</h4>
        {protocol.models.map(({ release, causalAssumptions }, index) => <div className={styles.prospectiveReport} key={release.id}>
          <a href={`/api/knowledge/releases/${release.id}`}>{record.snapshot.forecasts[index].model.label}</a>
          <p>{causalAssumptions.causalDirection}</p>
          <p>{causalAssumptions.disturbanceIndependence}</p>
          <p>{causalAssumptions.nonTargetInvariance}</p>
        </div>)}
        <p><a href={`/api/knowledge/intervention-forecasts?slug=${record.slug}`}>Frozen protocol and predictions JSON</a></p>
      </details>}
      {review && <p>Observed <strong>{percent(review.outcome.observation.value)}</strong> ·{" "}
        <a href={`/api/knowledge/dataset-evidence/${review.outcome.id}`}>Pinned outcome evidence</a></p>}
      <div className={styles.prospectiveGrid}>
        {record.snapshot.forecasts.map(({ release, model, forecastMean, predictiveInterval95 }) => {
          const score = review?.scores.find(({ releaseId }) => releaseId === release.id);
          return <div className={styles.prospectiveModel} key={release.id}>
            <h4>{model.label}</h4>
            <p><strong>{percent(forecastMean)}</strong> · 95% interval {percent(predictiveInterval95.lower)} to {percent(predictiveInterval95.upper)}</p>
            <a href={`/api/knowledge/releases/${release.id}`} title={release.snapshotSha256}>Release v{release.version} · Model revision {model.revision}</a>
            {score && <p>Absolute error {score.absoluteError.toFixed(2)} pp · Observed minus forecast {pointChange(score.observedMinusForecast)} ·{" "}
              {score.withinPredictiveInterval ? "Inside interval" : "Outside interval"}</p>}
          </div>;
        })}
      </div>
      <h4>Implementation reports</h4>
      {record.reports.length === 0 && <p>No implementation reports have been recorded.</p>}
      {reports.map((report) => <ImplementationReportView key={report.id} report={report} forecastSlug={record.slug}
        previous={reports.find(({ id }) => id === report.supersedesId)?.slug} correction={corrections.get(report.id)}
        outsideReview={Boolean(review && !review.reports.some(({ id }) => id === report.id))} />)}
      {review && <>
        <ForecastScoreDetails inputs={review.comparisonInputs} releases={record.snapshot.forecasts} />
        <h4>Review limitations</h4>
        <p>{review.limitations}</p>
        <p>{review.outcome.dataset.limitations}</p>
        <p>These scores measure predictive performance. Estimating a causal effect requires a separate comparison design.</p>
      </>}
    </article>}
    {data && <ProspectiveForecastEditor key={record?.slug ?? "new"} currentYear={Number(yearFormat.format(new Date()))}
      record={record && { slug: record.slug, year: record.snapshot.outcome.year, reviewed: Boolean(review),
        hasReports: currentImplementationReports(reports).length > 0, amended: Boolean(successor),
        correctable: reports.filter(({ id }) => !corrections.has(id)).map(({ slug }) => slug) }}
      defaults={defaults && {
        firstReleaseId: defaults.forecasts[0]?.release.id, secondReleaseId: defaults.forecasts[1]?.release.id,
        anchorEvidenceIds: defaults.anchorEvidence.map(({ id }) => id).join(", "),
        changes: defaults.scenario.changes, assumptions: record?.snapshot.scenario.assumptions ?? "", sourceUrl: defaults.scenario.sourceUrl,
      }} />}
  </section>;
}
