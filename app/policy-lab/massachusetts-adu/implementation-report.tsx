import type { ImplementationReport } from "@/src/knowledge/intervention-implementation";
import styles from "./policy-lab.module.css";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const recordedDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });
const deviationLabels = { confirmed: "Confirmed", "none-detected": "None detected", undetermined: "Undetermined" };
const coverageLabels = { population: "Population", geography: "Geography", time: "Time" };

export function ImplementationReportView({ report, forecastSlug, previous, correction, outsideReview }: {
  report: ImplementationReport; forecastSlug: string; previous?: string; correction?: string; outsideReview: boolean;
}) {
  const { slug, snapshot } = report;
  const link = `/api/knowledge/intervention-forecasts/implementation?${new URLSearchParams({ forecastSlug, reportSlug: slug })}`;
  return <article className={styles.prospectiveReport} id={`implementation-${slug}`}>
    <h5>{slug}</h5>
    <p>{snapshot.version && snapshot.kind === "historical-context" ? "Historical context" : "Implementation"} ·{" "}
      {snapshot.periodStart} to {snapshot.periodEnd} · <a href={snapshot.sourceUrl}>Report source</a> ·{" "}
      <a href={link}>Report JSON</a></p>
    {previous && <p>Corrects <a href={`#implementation-${previous}`}>{previous}</a>.</p>}
    {correction && <p>Corrected by <a href={`#implementation-${correction}`}>{correction}</a>.</p>}
    <p>Recorded by {report.provenance.author} · <time dateTime={report.provenance.createdAt}>
      {recordedDate.format(new Date(report.provenance.createdAt))}
    </time></p>
    {previous && <p>{report.provenance.rationale}</p>}
    {snapshot.version ? <dl className={styles.implementationDetails}>
      <dt>Planned</dt>
      <dd>
        {snapshot.planned.intervention && <p>{snapshot.planned.intervention}</p>}
        <p>{snapshot.planned.scenario.assumptions}</p>
        {snapshot.planned.timeHorizon && <p>Forecast horizon {snapshot.planned.timeHorizon.start} to {snapshot.planned.timeHorizon.end}.</p>}
        <p><a href={snapshot.planned.scenario.sourceUrl}>Scenario source</a></p>
      </dd>
      <dt>Implemented</dt><dd>{snapshot.implementation}</dd>
      <dt>Measured</dt>
      <dd>{snapshot.measurements.length ? <ul>
        {snapshot.measurements.map(({ measure, value, unit, precision, coverage, sourceUrl }, index) => <li key={index}>
          <strong>{measure}</strong> · {precision === "approximate" && "About "}{number.format(value)} {unit}.
          <p>{coverage} <a href={sourceUrl}>Measurement source</a></p>
        </li>)}
      </ul> : "No measurements were reported."}</dd>
      <dt>Still unknown</dt>
      <dd>{snapshot.unknowns.length ? <ul>{snapshot.unknowns.map(({ item, reason }, index) =>
        <li key={index}><strong>{item}</strong><p>{reason}</p></li>)}</ul> : "No unknowns were recorded."}</dd>
      <dt>Deviations</dt>
      <dd>{snapshot.deviations.length ? <ul>{snapshot.deviations.map(({ assumption, status, explanation }, index) =>
        <li key={index}><strong>{assumption}</strong> · {deviationLabels[status]}<p>{explanation}</p></li>)}</ul> : "No deviations were recorded."}</dd>
      <dt>Coverage gaps</dt>
      <dd>{snapshot.coverageGaps.length ? <ul>{snapshot.coverageGaps.map(({ dimension, excluded, implication }, index) =>
        <li key={index}><strong>{coverageLabels[dimension]}</strong> · {excluded}<p>{implication}</p></li>)}</ul> : "No coverage gaps were recorded."}</dd>
    </dl> : <>
      <p>{snapshot.implementation}</p>
      <p><strong>Deviations</strong> {snapshot.deviations}</p>
    </>}
    {outsideReview && <p>Recorded separately from the published review.</p>}
  </article>;
}
