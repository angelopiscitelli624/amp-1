import { identificationDimensions } from "@/src/knowledge/causal-intervention-evaluation";
import type { readCausalPanelEvaluation } from "@/src/knowledge/causal-panel-assessment";
import { ArchivedComparisonReplay } from "../../knowledge/archived-comparison-replay";
import styles from "../evaluations/evaluations.module.css";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const format = (value: number | null) => value === null ? "Unavailable" : number.format(value);

export function PanelCausalDetail({ record }: { record: Awaited<ReturnType<typeof readCausalPanelEvaluation>> }) {
  const { protocol, snapshot } = record;
  const { result, identificationAssumptions } = snapshot;
  const { uncertainty } = result;
  const { calendar, estimand, gates } = protocol.snapshot.protocol;
  const diagnostics = result.diagnostics;
  return <section className={styles.detail} aria-labelledby="causal-panel-heading">
    <header className={styles.intro}>
      <h2 id="causal-panel-heading">Road-speed treatment effect assessment</h2>
      <p className={styles.status}><strong>{result.identification === "uncertain" ?
        "Causal identification uncertain" : "Identification conditional on design assumptions"}</strong></p>
      {protocol.evidenceKind === "fixture" && <p><strong>Synthetic verification fixture</strong></p>}
      <p>{snapshot.interpretation}</p>
      <dl className={styles.coverage}>
        <dt>Population</dt><dd>{estimand.population}</dd>
        <dt>Exposure and comparison</dt><dd>{estimand.intervention} · {estimand.comparison}</dd>
        <dt>Outcome</dt><dd>{estimand.outcome}</dd>
        <dt>Post-launch window</dt><dd>{calendar.postStart} through the week starting {
          new Date(Date.parse(calendar.endExclusive) - 7 * 86_400_000).toISOString().slice(0, 10)}</dd>
      </dl>
      <p><a href={`/api/knowledge/causal-evaluations?protocolSlug=${protocol.slug}`}>Registered design and road inventory</a>
        {" · "}<a href={`/api/knowledge/causal-evaluations?slug=${record.slug}`}>Archived assessment and evidence</a></p>
      <ArchivedComparisonReplay key={record.id} inputs={record.comparisonInputs} />
    </header>
    <section className={styles.card} aria-labelledby="panel-estimate">
      <h3 id="panel-estimate">Synthetic difference-in-differences</h3>
      <p><strong>{result.effect ? `${format(result.effect.estimate)} mph` : "Treatment effect withheld"}</strong></p>
      {result.failures.length > 0 && <ul>{result.failures.map((failure) => <li key={failure}>{failure}</li>)}</ul>}
      {result.missing.length > 0 && <p>{result.missing.length} required metro-weeks failed the fixed-inventory coverage check.</p>}
      {diagnostics && <dl className={styles.coverage}>
        <dt>Held-out pre-period fit (RMSPE)</dt><dd>{format(diagnostics.holdoutRmspe)} mph · limit {gates.maxHoldoutRmspe} mph</dd>
        <dt>Pre-policy placebo contrasts</dt><dd>{"timePlacebos" in diagnostics ?
          diagnostics.timePlacebos?.map(({ week, estimate }) => `${week}: ${format(estimate)} mph`).join(" · ") :
          `${format(diagnostics.timePlacebo ?? null)} mph`} · magnitude limit {gates.maxTimePlacebo} mph</dd>
        <dt>Comparable donor placebos</dt><dd>{diagnostics.comparablePlacebos} of {diagnostics.placebos.length}</dd>
        <dt>Descriptive placebo rank</dt><dd>{format(diagnostics.placeboRank)} · resolution {format(diagnostics.placeboResolution)}</dd>
        {uncertainty.sensitivityRange && <>
          <dt>Leave-one-donor-out sensitivity</dt>
          <dd>{format(uncertainty.sensitivityRange.lower)} to {format(uncertainty.sensitivityRange.upper)} mph</dd>
        </>}
      </dl>}
      <p>{uncertainty.reason}</p>
      {diagnostics && <details><summary>Donor weights and leave-one-out contrasts</summary>
        <ul>{diagnostics.donors.map(({ metro, weight }, index) => <li key={metro}>
          {metro} · weight {format(weight)} · contrast without this donor {format(diagnostics.leaveOneOut[index].estimate)} mph
        </li>)}</ul>
      </details>}
    </section>
    <section className={styles.card} aria-labelledby="panel-identification">
      <h3 id="panel-identification">Identification review</h3>
      <ul>{(Object.keys(identificationDimensions) as (keyof typeof identificationDimensions)[]).map((key) => <li key={key}>
        <strong>{identificationDimensions[key]} · {identificationAssumptions[key].status}</strong>
        <p>{identificationAssumptions[key].rationale}</p>
      </li>)}</ul>
    </section>
  </section>;
}
