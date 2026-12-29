import { gaussianPredictiveInterval95 } from "@/src/knowledge/gaussian-observations";
import type { HeldOutComparison } from "@/src/knowledge/held-out-comparison";
import type { ReleasePin } from "@/src/knowledge/release-types";
import type { getSavedHeldOutComparison, SavedHeldOutComparison } from "@/src/knowledge/saved-held-out-comparison";
import { ComparisonReportDetails, ComparisonUncertaintyDetails, HoldoutRegistrationDetails } from "./comparison-report-details";
import { holdoutComparisonReportPath, researchQuestionPath } from "./locations";
import { ProvenanceDetails } from "./provenance-details";
import styles from "./workspace.module.css";

type Prediction = HeldOutComparison["rows"][number]["numerator"];
export type HoldoutResultDetails = { result: HeldOutComparison; first: string; second: string;
  saved?: SavedHeldOutComparison & Pick<Awaited<ReturnType<typeof getSavedHeldOutComparison>>, "findings" | "holdoutRegistration"> };

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6, signDisplay: "exceptZero" });
type RowVariance = "measurement" | "posterior" | "parameter" | "process";
const uncertaintyLabels: Record<RowVariance, string> = {
  measurement: "Measurement variance", posterior: "Propagated posterior variance",
  parameter: "Coefficient variance", process: "Conditional count variance",
};

function ReleasePinLink({ pin, label }: { pin: ReleasePin; label: string }) {
  return <>
    <a href={`/api/knowledge/releases/${pin.id}`}>{label}</a>
    <small><code>{pin.snapshotSha256}</code></small>
  </>;
}

function PredictionCell({ prediction, unit }: { prediction: Prediction; unit: string }) {
  if (prediction.status !== "scored") return <td className={styles.holdoutDiagnostic}>
    <strong>{prediction.status === "missing" ? "Missing prediction" : "Failed prediction"}</strong>
    <small>{prediction.diagnostic.message}</small>
  </td>;

  const { mean, variance, logScore, uncertainty, uncertaintyReport } = prediction;
  const interval = "propagatedVariance" in uncertainty ? gaussianPredictiveInterval95(mean, variance) : undefined;
  const components: { kind: RowVariance; value: number | null }[] = [
    "conditionalCountVariance" in uncertainty
      ? { kind: "process", value: uncertainty.conditionalCountVariance }
      : { kind: "posterior", value: uncertainty.propagatedVariance },
    { kind: "parameter", value: uncertainty.coefficientVariance },
    { kind: "measurement", value: uncertainty.measurementVariance },
  ];
  return <td>
    <strong>{number.format(logScore)}</strong>
    <small>Mean {number.format(mean)} {unit}</small>
    {interval && <small>95% predictive interval {number.format(interval.lower)} to {number.format(interval.upper)} {unit}</small>}
    <small>Predictive variance {number.format(variance)} ({unit})²</small>
    {components.map(({ kind, value }) => {
      const component = uncertaintyReport?.components[kind];
      const reportedValue = component?.status === "quantified" ? component.quantities.find((entry) => entry.kind === "variance")?.value : undefined;
      const estimate = component ? reportedValue : value;
      return <small key={kind} title={component?.status === "quantified" ? component.rationale : component?.reason}>
        {uncertaintyLabels[kind]} {estimate == null ? "not estimated" : number.format(estimate)}
      </small>;
    })}
    {"predictorVariance" in uncertainty && uncertainty.predictorVariance !== undefined &&
      <small>Predictor variance {number.format(uncertainty.predictorVariance)}</small>}
    {uncertaintyReport && <details className={styles.holdoutUncertainty}>
      <summary>Other uncertainty components</summary>
      <ComparisonUncertaintyDetails report={uncertaintyReport} />
    </details>}
  </td>;
}

export function HoldoutResults({ result, first, second, saved, heading: Heading = "h3" }: HoldoutResultDetails & { heading?: "h1" | "h3" }) {
  const { inputs: { protocol, plan }, rows, comparison, diagnostics, evaluatedRowCount, validation } = result;
  const { numerator, denominator } = plan;
  const evaluationSampling = result.uncertaintyReport?.components.evaluationSampling;
  const outcomes = new Map(protocol.holdout.map((pin) => [pin.id, pin.observation]));
  const score = protocol.scoring === "sum-pointwise-log-predictive-mass" ? "log predictive mass" : "log predictive density";
  const unit = protocol.holdout[0].observation.unit;
  const candidateDiagnostics = [
    ...diagnostics.numerator.map((diagnostic) => ({ label: first, diagnostic })),
    ...diagnostics.denominator.map((diagnostic) => ({ label: second, diagnostic })),
  ];
  return <section className={styles.modelComparison} aria-labelledby="holdout-results-heading">
    <Heading id="holdout-results-heading">{saved?.title ?? "Holdout results"}</Heading>
    {saved && <>
      {Heading === "h3" && <a href={holdoutComparisonReportPath(saved.id)}>Open comparison report</a>}
      <a href={`/api/knowledge/held-out-comparisons?${new URLSearchParams({ id: saved.id })}`}>Saved comparison JSON</a>
      {saved.findings?.map(({ id, questionSlug }) => <p key={id}>
        <a href={researchQuestionPath(questionSlug, `finding-${id}`)}>Research finding and review</a>
      </p>)}
      <details className={styles.frameworkDetails}>
        <summary>Save provenance</summary>
        <ProvenanceDetails provenance={saved.provenance} />
      </details>
    </>}
    <p role="status">{evaluatedRowCount} of {rows.length} outcomes scored by both releases · Forecast cutoff {plan.forecastCutoff}</p>
    {numerator.preOutcomeRelease && denominator.preOutcomeRelease &&
      <div className={`${styles.inferenceTable} ${styles.releaseProvenance}`} role="region" aria-labelledby="holdout-provenance" tabIndex={0}>
        <table>
          <caption id="holdout-provenance">Pre-outcome release provenance</caption>
          <thead><tr>
            <th scope="col">Model</th>
            <th scope="col">Frozen release</th>
            <th scope="col">Evaluation release</th>
          </tr></thead>
          <tbody>{[
            { title: first, frozen: numerator.preOutcomeRelease, evaluation: numerator.release },
            { title: second, frozen: denominator.preOutcomeRelease, evaluation: denominator.release },
          ].map(({ title, frozen, evaluation }) => <tr key={evaluation.id}>
            <th scope="row">{title}</th>
            <td><ReleasePinLink pin={frozen} label="Frozen release JSON" /></td>
            <td><ReleasePinLink pin={evaluation} label="Evaluation release JSON" /></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {saved?.holdoutRegistration && <HoldoutRegistrationDetails registration={saved.holdoutRegistration} />}
    <p>{protocol.matchedCount ? "The difference is the composed prediction’s log mass minus the baseline’s for this count."
      : `Totals sum equally weighted pointwise ${score}.`} Variance components are in ({unit})².</p>
    {protocol.scoring === "sum-pointwise-log-predictive-density" && <p>
      Each 95% predictive interval describes one observed outcome under the fixed model and training evidence.
      It includes propagated state variance and outcome measurement variance. Coefficient and evaluation-sample uncertainty are outside its scope.
    </p>}
    {protocol.matchedCount && <p>Shared exposure {number.format(protocol.matchedCount.exposure.observation.value)}
      {" "}{protocol.matchedCount.exposure.observation.unit}.
      {" "}Exposure collected by {protocol.matchedCount.exposureAvailability.end}. {protocol.matchedCount.sourceAssumptions}</p>}
    <ComparisonReportDetails
      scope={{ unit, forecastCutoff: plan.forecastCutoff, evidence: protocol.holdout.map(({ observation, ...pin }) => ({
        ...pin, rowKey: observation.rowKey, unit: observation.unit, coverage: observation.coverage,
      })) }}
      metrics={{
        totalLogScore: { target: `Sum of each release’s ${score} at the pinned outcomes.`, method: { id: protocol.scoring, version: protocol.implementationVersion } },
        pairedDifference: { target: "Difference between the two releases’ totals over the same outcomes.",
          method: { id: "first-total-minus-second-total", version: protocol.implementationVersion } },
      }}
      validation={{ procedure: validation ? "Matched holdout grouped by recorded geography" : "Matched holdout with the recorded forecast cutoff",
        evidenceRole: "Same held-out outcomes for both releases", eligibility: "Paired total requires two valid predictions for every row",
        ...(protocol.validation && { samplingMethod: protocol.validation.method }),
        ...(plan.validation?.samplingRationale && { samplingRationale: plan.validation.samplingRationale }) }}
      limit={validation
        ? "The paired total describes the recorded holdout. Sampling uncertainty conditions on the frozen fits and reporting periods."
        : "The paired difference describes the recorded holdout. Variation across evaluation samples requires a separate estimate."}
      uncertainty={[{ report: result.uncertaintyReport }]} />
    {comparison.difference === null && <p className={styles.feedback}>
      {evaluatedRowCount < rows.length
        ? "Paired total withheld because at least one outcome lacks a valid prediction from both releases."
        : "Paired total unavailable within the supported numeric range."}
    </p>}
    <div className={`${styles.inferenceTable} ${styles.holdoutTable}`} role="region" aria-label="Holdout scores and predictive uncertainty" tabIndex={0}>
      <table>
        <thead><tr>
          <th scope="col">Observed outcome</th>
          <th scope="col">{first}<small>First release · {score}</small></th>
          <th scope="col">{second}<small>Second release · {score}</small></th>
          <th scope="col">Paired difference<small>First minus second</small></th>
        </tr></thead>
        <tbody>{rows.map(({ evidenceId, numerator, denominator, difference }) => {
          const outcome = outcomes.get(evidenceId)!;
          const period = outcome.coverage?.referencePeriod;
          return <tr key={evidenceId}>
            <th scope="row"><a href={`/api/knowledge/dataset-evidence/${evidenceId}`}>{outcome.rowKey}</a>
              <small>{number.format(outcome.value)} {outcome.unit}</small>
              {period && <small>{period.start} to {period.end}</small>}
            </th>
            <PredictionCell prediction={numerator} unit={outcome.unit} />
            <PredictionCell prediction={denominator} unit={outcome.unit} />
            <td>{difference === null ? "Unavailable" : signed.format(difference)}</td>
          </tr>;
        })}</tbody>
        <tfoot><tr>
          <th scope="row">Totals</th>
          <td>{comparison.numeratorTotal === null ? "Unavailable" : number.format(comparison.numeratorTotal)}</td>
          <td>{comparison.denominatorTotal === null ? "Unavailable" : number.format(comparison.denominatorTotal)}</td>
          <td>{comparison.difference === null ? "Withheld" : signed.format(comparison.difference)}</td>
        </tr></tfoot>
      </table>
    </div>
    {validation && <section aria-labelledby="holdout-grouped-heading">
      <h4 id="holdout-grouped-heading">Grouped validation by geography</h4>
      {validation.standardError !== undefined
        ? <p>Paired total standard error <strong>{number.format(validation.standardError)}</strong> log-score units.
          {" "}This estimate assumes independent, exchangeable geographic groups.</p>
        : evaluationSampling?.status === "unavailable" && <p>Paired total standard error unavailable. {evaluationSampling.reason}</p>}
      <div className={styles.inferenceTable} role="region" aria-label="Paired differences by geography" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Geography</th><th scope="col">Paired outcomes</th><th scope="col">Paired difference</th></tr></thead>
          <tbody>{validation.groups.map(({ geography, evidenceIds, pairedRowCount, difference }) => <tr key={geography.code}>
            <th scope="row">{geography.namespace} · {geography.code}</th>
            <td>{pairedRowCount} of {evidenceIds.length}</td>
            <td>{difference === null ? "Unavailable" : signed.format(difference)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>}
    {protocol.scoring === "sum-pointwise-log-predictive-mass" && <p className={styles.reviewText}>
      Direct-count measurement assumes zero measurement variance. {protocol.measurements[0].assumptions}
    </p>}
    {candidateDiagnostics.length > 0 && <details className={styles.frameworkDetails}>
      <summary>Execution diagnostics</summary>
      <ul>{candidateDiagnostics.map(({ label, diagnostic }, index) => <li key={index}>
        <strong>{label}</strong> · {diagnostic.stage} · {diagnostic.message} <code>{diagnostic.code}</code>
      </li>)}</ul>
    </details>}
    <details className={styles.frameworkDetails}>
      <summary>Recorded comparison inputs</summary>
      <code className={styles.comparisonInputs}>{JSON.stringify(result.inputs, null, 2)}</code>
    </details>
  </section>;
}
