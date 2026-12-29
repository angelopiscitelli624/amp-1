import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listCausalPanelEvaluations, readCausalPanelEvaluation } from "@/src/knowledge/causal-panel-assessment";
import { identificationDimensions, listCausalEvaluations, readCausalEvaluation } from "@/src/knowledge/causal-intervention-evaluation";
import { knowledgeReader } from "@/src/knowledge/graph";
import { KnowledgeWriteError, slug } from "@/src/knowledge/write-input";
import { ComparisonReportDetails } from "../../knowledge/comparison-report-details";
import { ArchivedComparisonReplay } from "../../knowledge/archived-comparison-replay";
import { massachusettsAduCasePath, nycCongestionPricingPath } from "../../knowledge/locations";
import { SiteHeader } from "../../site-navigation";
import site from "../../site.module.css";
import styles from "../evaluations/evaluations.module.css";
import { PanelCausalDetail } from "./panel-detail";

export const metadata: Metadata = { title: "Causal evaluations · Civic policy laboratory" };

type Evaluation = Awaited<ReturnType<typeof readCausalEvaluation>>;
const methodLabels = {
  "annual-rent-burden-difference-in-differences-v1": "Equal-weight difference-in-differences",
  "annual-rent-burden-synthetic-control-v1": "Standard synthetic control",
  "annual-rent-burden-augmented-synthetic-control-v1": "Ridge-augmented synthetic control",
};
const statuses = { supported: "Supported", limited: "Limited", unverified: "Unverified" };
const proportion = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = (value: number) => `${proportion.format(value)}%`;
const pp = (value: number) => `${signed.format(value)} pp`;
const dimensions = Object.keys(identificationDimensions) as (keyof typeof identificationDimensions)[];

async function loadPage(selected?: string, replay?: string) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;
  try {
    const reader = knowledgeReader(databaseUrl);
    const { evaluations } = await listCausalEvaluations(reader, replay === undefined ? undefined : slug({ replay }, "replay"));
    const selection = selected === undefined ? evaluations[0]?.slug : slug({ selected }, "selected");
    const record = selection === undefined ? null : await readCausalEvaluation(reader, selection);
    return { evaluations, record };
  } catch (error) {
    if (error instanceof KnowledgeWriteError && (error.status === 400 || error.status === 404)) notFound();
    console.error("Causal evaluation read failed.", error instanceof Error && "code" in error ? error.code : undefined);
    return null;
  }
}

function Prediction({ distribution }: {
  distribution: Evaluation["snapshot"]["predictions"][number]["underIntervention"];
}) {
  return <>
    <strong>{percent(distribution.mean)}</strong>
    <div>95% predictive interval {percent(distribution.predictiveInterval95.lower)} to {percent(distribution.predictiveInterval95.upper)}</div>
  </>;
}

function CausalDetail({ record }: { record: Evaluation }) {
  const { snapshot } = record;
  const { estimand, observedOutcome, predictions, treatmentEffects } = snapshot;
  const evidence = observedOutcome.evidence;
  return <section className={styles.detail} aria-labelledby="causal-evaluation-heading">
    <header className={styles.intro}>
      <h2 id="causal-evaluation-heading">Treatment effect assessment</h2>
      <p className={styles.status}><strong>{snapshot.identification === "uncertain"
        ? "Causal identification uncertain" : "Identification conditional on design assumptions"}</strong></p>
      <p>{snapshot.interpretation}</p>
      <dl className={styles.coverage}>
        <dt>Target population</dt><dd>{estimand.population}</dd>
        <dt>Policy exposure</dt><dd>{estimand.intervention}</dd>
        <dt>Causal comparison</dt><dd>{estimand.comparison}</dd>
        <dt>Outcome and period</dt><dd>{estimand.outcome} {estimand.collectionPeriod}.</dd>
      </dl>
      <p><a href={`/api/knowledge/causal-evaluations?slug=${record.slug}`}>Causal evaluation JSON</a></p>
      <ArchivedComparisonReplay key={record.id} inputs={record.comparisonInputs} />
      <ComparisonReportDetails context={snapshot.metricContext} />
    </header>
    <section className={styles.card} aria-labelledby="causal-observed">
      <h3 id="causal-observed">Observed outcome</h3>
      <p><strong>{percent(evidence.observation.value)}</strong> · {evidence.dataset.collectionPeriod} · {evidence.observation.rowKey}</p>
      <p>Approximate survey sampling standard error {proportion.format(observedOutcome.approximateSamplingStandardError)} percentage points,
        from the archived comparison panel.</p>
      <p>{evidence.dataset.limitations}</p>
      <a href={`/api/knowledge/dataset-evidence/${evidence.id}`}>{evidence.dataset.slug} · dataset v{evidence.dataset.version}</a>
      <ComparisonReportDetails context={observedOutcome.metricContext} />
    </section>
    <section className={styles.card} aria-labelledby="causal-predictions">
      <h3 id="causal-predictions">Model-based predictions</h3>
      <p>Retrospective scenario replay from the pinned releases. Predictive intervals account for modeled outcome and measurement variation at the fixed assignments.</p>
      <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Predictions under both modeled conditions">
        <table>
          <thead><tr><th scope="col">Model</th><th scope="col">Predicted under intervention</th>
            <th scope="col">Predicted under comparison</th></tr></thead>
          <tbody>{predictions.map(({ release, model, underIntervention, underComparison }) => <tr key={release.id}>
            <th scope="row"><a href={`/api/knowledge/releases/${release.id}`}>{model.label} · v{release.version}</a></th>
            <td><Prediction distribution={underIntervention} /></td>
            <td><Prediction distribution={underComparison} /></td>
          </tr>)}</tbody>
        </table>
      </div>
      <details>
        <summary>Model assumptions</summary>
        {predictions.map(({ release, model, assumptions, metricContext }) => <div key={release.id}>
          <h4>{model.label}</h4>
          <ul><li>{assumptions.causalDirection}</li><li>{assumptions.disturbanceIndependence}</li><li>{assumptions.nonTargetInvariance}</li></ul>
          <ComparisonReportDetails context={metricContext} />
        </div>)}
      </details>
      <p><a href={`/api/knowledge/structural-intervention-evaluations?slug=${snapshot.replaySlug}`}>Archived scenario replay</a></p>
    </section>
    {treatmentEffects.map((effect) => <section key={effect.comparisonId} className={styles.card}
      aria-labelledby={`effect-${effect.comparisonSlug}`}>
      <h3 id={`effect-${effect.comparisonSlug}`}>{methodLabels[effect.method]}</h3>
      <dl className={styles.coverage}>
        <dt>Estimated treatment contrast</dt><dd><strong>{pp(effect.estimate)}</strong></dd>
        <dt>Conditional 95% sampling interval</dt><dd>{pp(effect.uncertainty.interval.lower)} to {pp(effect.uncertainty.interval.upper)}</dd>
        <dt>Comparison-based counterfactual</dt><dd>{percent(effect.counterfactualMean)}</dd>
        <dt>Comparison states</dt><dd>{effect.controls.join(", ")}</dd>
      </dl>
      <h4>Identification assumptions</h4>
      <ul>{dimensions.map((key) => {
        const assumption = effect.identificationAssumptions[key];
        return <li key={key}><strong>{identificationDimensions[key]} · {statuses[assumption.status]}</strong>
          <p>{assumption.rationale}</p>
        </li>;
      })}</ul>
      <h4>Uncertainty beyond the sampling interval</h4>
      <ul>{effect.uncertainty.exclusions.map((exclusion) => <li key={exclusion}>{exclusion}</li>)}</ul>
      <details>
        <summary>Archived estimation and sampling assumptions</summary>
        <p>{effect.uncertainty.method}</p>
      </details>
      <p><a href={`/api/knowledge/structural-intervention-comparisons?slug=${effect.comparisonSlug}`}>Archived comparison and evidence panel</a></p>
      <ComparisonReportDetails context={effect.metricContext} />
    </section>)}
  </section>;
}

export default async function CausalEvaluationPage({ searchParams }: {
  searchParams: Promise<{ slug?: string | string[]; replay?: string | string[]; caseSlug?: string | string[] }>;
}) {
  const { slug: selected, replay, caseSlug } = await searchParams;
  if (Array.isArray(selected) || Array.isArray(replay) || Array.isArray(caseSlug)) notFound();
  if (caseSlug !== undefined) return <PanelCase caseSlug={caseSlug} selected={selected} />;
  const data = await loadPage(selected, replay);
  return <div className={site.site}>
    <SiteHeader policyLab="location" />
    <main className={`${site.container} ${styles.page}`}>
      <header className={styles.intro}>
        <Link href={massachusettsAduCasePath}>Massachusetts ADU policy case</Link>
        <h1>Causal evaluations</h1>
      </header>
      {!data ? <p>Causal evaluations are temporarily unavailable.</p> :
        data.record ? <div className={styles.layout}>
          <nav className={styles.card} aria-label="Published causal evaluations">
            <h2>Published evaluations</h2>
            <ul>{data.evaluations.map((entry) => <li key={entry.id}>
              <Link href={{ query: { slug: entry.slug, ...(replay && { replay }) } }}
                aria-current={entry.slug === data.record?.slug ? "page" : undefined}>{entry.slug}</Link>
            </li>)}</ul>
            {replay && <Link href="/policy-lab/causal-evaluations">All causal evaluations</Link>}
          </nav>
          <CausalDetail record={data.record} />
        </div> : <p>No causal evaluations have been published for this selection.</p>}
    </main>
  </div>;
}

async function PanelCase({ caseSlug, selected }: { caseSlug: string; selected?: string }) {
  const url = process.env.KNOWLEDGE_DATABASE_URL;
  let data;
  if (url) {
    try {
      const reader = knowledgeReader(url);
      const normalized = slug({ caseSlug }, "caseSlug");
      const { evaluations } = await listCausalPanelEvaluations(reader, normalized);
      const selection = selected === undefined ? evaluations[0]?.slug : slug({ selected }, "selected");
      data = { evaluations, record: selection ? await readCausalPanelEvaluation(reader, selection, normalized) : null };
    } catch (error) {
      if (error instanceof KnowledgeWriteError && (error.status === 400 || error.status === 404)) notFound();
      console.error("Causal panel assessment read failed.");
    }
  }
  return <div className={site.site}>
    <SiteHeader policyLab="location" />
    <main className={`${site.container} ${styles.page}`}>
      <header className={styles.intro}>
        {caseSlug === "nyc-congestion-pricing" && <Link href={nycCongestionPricingPath}>NYC congestion pricing</Link>}
        <h1>Causal evaluations</h1>
      </header>
      {!data ? <p>Causal panel assessments are temporarily unavailable.</p> : data.record ?
        <div className={styles.layout}>
          <nav className={styles.card} aria-label="Published causal evaluations">
            <h2>Published evaluations</h2>
            <ul>{data.evaluations.map((entry) => <li key={entry.id}>
              <Link href={{ query: { caseSlug, slug: entry.slug } }}
                aria-current={entry.slug === data.record?.slug ? "page" : undefined}>{entry.slug}</Link>
            </li>)}</ul>
          </nav>
          <PanelCausalDetail record={data.record} />
        </div> : <p>{caseSlug === "nyc-congestion-pricing"
          ? "Pending an authorized, retainable NYC and donor-metro speed panel with verified in-zone coverage."
          : "No observed panel assessments have been published for this case."}</p>}
    </main>
  </div>;
}
