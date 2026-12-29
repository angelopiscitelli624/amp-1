import type { ComparisonUncertainty } from "@/src/knowledge/comparison-uncertainty";
import type { recordForecastScoreInputs } from "@/src/knowledge/forecast-score-comparison";
import type { HoldoutRegistration } from "@/src/knowledge/holdout-registration";
import type { ObservationCoverage } from "@/src/knowledge/variable-contract";
import { ForecastScoreReplay } from "./forecast-score-replay";
import styles from "./comparison-report-details.module.css";

type Evidence = {
  id: string;
  label?: string;
  kind?: string;
  rowKey?: string;
  unit?: string;
  coverage?: ObservationCoverage | null;
  target?: { revision: number };
  dataset?: { version: number; collectionPeriod?: string };
  operationalizationId?: string;
  outcome?: unknown;
  role?: string;
  split?: string;
  channel?: string;
};
type Pair = { source: Evidence; target: Evidence };
type Scope = {
  unit?: string;
  outcome?: Evidence;
  evidence?: readonly Evidence[];
  training?: readonly Pair[];
  validation?: readonly Pair[];
  trainingYears?: readonly number[];
  evaluationYear?: number;
  annualPanel?: readonly { year: number; treated: Evidence; controls: readonly Evidence[] }[];
  forecastCutoff?: string;
  cohort?: { studyId: string; operationalizationId: string; participantCount: number;
    arms: readonly { arm: string; assigned: number; scored: number }[] };
  prePolicyYears?: readonly number[];
};
type Metric = { target: string; method: { id: string; version: number } };
type Context = { scope: Scope; validation: object; metrics: Record<string, Metric> };
type UncertaintyEntry = { label?: string; report?: ComparisonUncertainty; href?: string };

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
const percent = new Intl.NumberFormat("en-US", { style: "percent" });
const componentLabels: Record<keyof ComparisonUncertainty["components"], string> = {
  measurement: "Measurement", posterior: "Posterior", parameter: "Parameter", process: "Process",
  structural: "Structural", modelSelection: "Model selection", construct: "Construct",
  dataSource: "Data and source", predictive: "Predictive", evaluationSampling: "Evaluation sampling",
};

function label(value: string) {
  return value.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replaceAll("-", " ").toLowerCase()
    .replace(/\b(?:rmse|rmspe|ols|acs)\b/giu, (match) => match.toUpperCase())
    .replace(/^./u, (first) => first.toUpperCase());
}

function validationValue(value: unknown): string {
  if (typeof value === "string") {
    return value.includes(" ") ? value : label(value.replace(/-v(\d+)$/u, " (v$1)"));
  }
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(validationValue).filter(Boolean).join(" · ");
  if (value && typeof value === "object" && "kind" in value && "version" in value) {
    return `${validationValue(value.kind)} (v${String(value.version)})`;
  }
  return "";
}

function observationScopeDetails(coverage: ObservationCoverage | null | undefined) {
  return [
    coverage?.geography && `${coverage.geography.namespace} ${coverage.geography.code}`,
    coverage?.temporalResolution,
    coverage?.population && `Population definition ${coverage.population.definitionId} r${coverage.population.revision}`,
    coverage?.referencePeriod && `${coverage.referencePeriod.start} to ${coverage.referencePeriod.end}`,
  ].filter(Boolean);
}

function EvidenceLink({ entry }: { entry: Evidence }) {
  const { coverage, dataset } = entry;
  const binary = entry.kind === "binary-measurement-observation";
  const simulated = entry.kind === "simulated-binary-observation";
  const href = binary ? `/api/knowledge/measurement/observations/${entry.id}` : simulated
    ? `/api/knowledge/evidence/${entry.id}` : `/api/knowledge/dataset-evidence/${entry.id}`;
  const details = [
    entry.role && label(entry.role), entry.split && label(entry.split), entry.channel && label(entry.channel), entry.unit,
    dataset && `Dataset v${dataset.version}`,
    entry.target && `Definition r${entry.target.revision}`,
    ...observationScopeDetails(coverage),
    !coverage?.referencePeriod && dataset?.collectionPeriod,
    binary && entry.operationalizationId && `Operationalization ${entry.operationalizationId}`,
    (binary || simulated) && entry.outcome !== undefined && `Observed response ${String(entry.outcome)}`,
  ].filter(Boolean);
  return <><a href={href}>{entry.rowKey ?? entry.label ?? entry.id}</a>{details.length > 0 && <> · {details.join(" · ")}</>}</>;
}

export function HoldoutRegistrationDetails({ registration }: { registration: HoldoutRegistration }) {
  const { forecastCutoff, timing: { cutoffRange, studyTimeZone, attestation }, outcomes } = registration;
  return <section className={styles.report} aria-labelledby="frozen-holdout-registration">
    <details open>
      <summary id="frozen-holdout-registration">Frozen holdout registration</summary>
      <dl className={styles.entries}>
        <div><dt>Registered cutoff</dt><dd>{forecastCutoff}</dd></div>
        <div><dt>Eligible cutoff range</dt><dd>{cutoffRange.startInclusive} inclusive to {cutoffRange.endExclusive} exclusive</dd></div>
        <div><dt>Study time zone</dt><dd>{studyTimeZone}</dd></div>
        <div><dt>Timing source</dt><dd>{attestation ? "Custodian attestation" : "Row-level timing projection"}</dd></div>
        {attestation && <>
          <div><dt>Custodian reference</dt><dd>{attestation.reference}</dd></div>
          <div><dt>Unresolved missing keys</dt><dd>{attestation.missingKeyCount}</dd></div>
          <div><dt>Unresolved duplicate keys</dt><dd>{attestation.duplicateKeyCount}</dd></div>
          <div><dt>Excluded for timing</dt><dd>{attestation.excludedForTimingCount}</dd></div>
        </>}
      </dl>
      <ol className={styles.registeredOutcomes} aria-label="Registered outcome scopes">
        {outcomes.map(({ rowKey, coverage }) => <li key={rowKey}>
          <strong>{rowKey}</strong> · {observationScopeDetails(coverage).join(" · ")}
        </li>)}
      </ol>
    </details>
  </section>;
}

function EvidenceScope({ scope }: { scope: Scope }) {
  const evidence = scope.outcome ? [scope.outcome] : scope.evidence;
  return <>
    {scope.unit && <p>Unit {scope.unit}</p>}
    {scope.forecastCutoff && <p>Forecast cutoff {scope.forecastCutoff}</p>}
    {scope.cohort && <>
      <p>Study <a href={`/api/knowledge/intervention-studies?studyId=${scope.cohort.studyId}`}>{scope.cohort.studyId}</a>
        {" · "}{scope.cohort.participantCount} participants · Operationalization {scope.cohort.operationalizationId}</p>
      <ul>{scope.cohort.arms.map(({ arm, assigned, scored }) => <li key={arm}>{label(arm)} arm · {scored} of {assigned} scored</li>)}</ul>
    </>}
    {scope.prePolicyYears && <p>Pre-policy years {scope.prePolicyYears.join(", ")} · Evaluation year {scope.evaluationYear}</p>}
    {evidence && <ul>{evidence.map((entry, index) => <li key={`${entry.id}-${index}`}><EvidenceLink entry={entry} /></li>)}</ul>}
    {([["Training pairs", scope.training], ["Validation pairs", scope.validation]] as const).map(([heading, pairs]) =>
      pairs && <details key={heading}><summary>{heading} ({pairs.length})</summary>
        <ul>{pairs.map(({ source, target }) => <li key={`${source.id}/${target.id}`}>
          Source <EvidenceLink entry={source} /> → Target <EvidenceLink entry={target} />
        </li>)}</ul>
      </details>)}
    {scope.annualPanel && <>
      <p>Training years {scope.trainingYears?.join(", ")} · Evaluation year {scope.evaluationYear}</p>
      <details><summary>Annual panel evidence</summary>
        <ul>{scope.annualPanel.map(({ year, treated, controls }) => <li key={year}>
          {year} · Treated <EvidenceLink entry={treated} />
          <ul>{controls.map((entry) => <li key={entry.id}>Control <EvidenceLink entry={entry} /></li>)}</ul>
        </li>)}</ul>
      </details>
    </>}
  </>;
}

export function ComparisonUncertaintyDetails({ report, href }: Omit<UncertaintyEntry, "label">) {
  if (!report) return <p>Shared uncertainty metadata is unavailable in this record.</p>;
  return <>
    <p>{label(report.target)} · Uncertainty schema v{report.version}</p>
    <dl className={styles.entries}>
      {(Object.keys(componentLabels) as (keyof typeof componentLabels)[]).map((key) => {
        const component = report.components[key];
        if (!component) return null;
        return <div key={key}>
          <dt>{componentLabels[key]} uncertainty</dt>
          <dd>{component.status === "unavailable" ? <><strong>Unavailable</strong> · {component.reason}</> : <>
            <strong>{label(component.basis)}</strong> · {component.rationale}
            <ul>{component.quantities.map((quantity, index) => <li key={index}>
              {"evidenceId" in quantity && quantity.evidenceId &&
                <><a href={`/api/knowledge/dataset-evidence/${quantity.evidenceId}`}>Outcome {quantity.evidenceId}</a> · </>}
              {quantity.kind === "variance" ? <>Variance {number.format(quantity.value)} {quantity.unit}</> :
                quantity.kind === "interval" ? <>{percent.format(quantity.level)} interval {number.format(quantity.lower)} to {number.format(quantity.upper)} {quantity.unit}</> :
                <>{label(quantity.representation)} · {href ? <a href={href}><code>{quantity.pointer}</code></a> : <code>{quantity.pointer}</code>}</>}
            </li>)}
            {component.unavailableFor?.map(({ side, reason }) => <li key={side}>
              <strong>{label(side)} unavailable</strong> · {reason}
            </li>)}</ul>
          </>}</dd>
        </div>;
      })}
    </dl>
  </>;
}

export function ComparisonReportDetails({ context, scope, validation, metrics, limit, uncertainty }: {
  context?: Context;
  scope?: Scope;
  validation?: object;
  metrics?: Record<string, Metric>;
  limit?: string;
  uncertainty?: readonly UncertaintyEntry[];
}) {
  const reportScope = context?.scope ?? scope;
  const definitions = context?.metrics ?? metrics;
  const procedure = context?.validation ?? validation;
  return <div className={styles.report}>
    {limit && <p>{limit}</p>}
    <details>
      <summary>{uncertainty ? "Metric scope, validation, and uncertainty" : "Metric scope and validation"}</summary>
      <p><strong>Metric scope and methods</strong></p>
      {reportScope && <EvidenceScope scope={reportScope} />}
      {definitions ? <dl className={styles.entries}>{Object.entries(definitions).map(([key, metric]) =>
        <div key={key}><dt>{label(key)}</dt><dd>{metric.target} <code>{metric.method.id}</code> · v{metric.method.version}</dd></div>
      )}</dl> : <p>Shared metric definitions are unavailable in this record.</p>}
      <p><strong>Validation procedure</strong></p>
      {procedure ? <dl className={styles.entries}>{Object.entries(procedure).map(([key, value]) => {
        const formatted = validationValue(value);
        return formatted && <div key={key}><dt>{label(key)}</dt><dd>{formatted}</dd></div>;
      })}</dl> : <p>Shared validation metadata is unavailable in this record.</p>}
      {uncertainty && <p><strong>Uncertainty components</strong></p>}
      {uncertainty?.map(({ label: name, report, href }, index) => uncertainty.length > 1 ?
        <details key={index}><summary>{name}</summary><ComparisonUncertaintyDetails report={report} href={href} /></details> :
        <ComparisonUncertaintyDetails key={index} report={report} href={href} />)}
    </details>
  </div>;
}

export function ForecastScoreDetails({ inputs, releases, href, archive }: {
  inputs?: ReturnType<typeof recordForecastScoreInputs>;
  releases: readonly { release: { id: string; version?: number }; model: { label: string } }[];
  href?: string;
  archive?: Record<string, string>;
}) {
  const byRelease = new Map(inputs?.forecasts.map((forecast) => [forecast.release.id, forecast.uncertaintyReport]));
  return <><ComparisonReportDetails context={inputs?.metricContext} scope={inputs && { outcome: inputs.outcome }}
    limit="Each score describes one observed outcome. Estimating interval coverage across outcomes requires repeated evaluations."
    uncertainty={releases.map(({ release, model }) => ({
      label: release.version === undefined ? model.label : `${model.label} · Release v${release.version}`,
      report: byRelease.get(release.id), href,
    }))} />
    {inputs && (archive || inputs.version === 2) && <ForecastScoreReplay
      key={JSON.stringify([archive, inputs.outcome, inputs.forecasts.map(({ release }) => release)])}
      inputs={inputs} archive={archive} />}
  </>;
}
