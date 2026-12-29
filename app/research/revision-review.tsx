import type { readResearchRevision } from "@/src/knowledge/research-revisions";
import { policyEvaluationPath } from "@/src/knowledge/policy-finding-basis";
import { ArchivedComparisonReplay } from "../knowledge/archived-comparison-replay";
import { ForecastScoreDetails } from "../knowledge/comparison-report-details";
import { holdoutComparisonReportPath } from "../knowledge/locations";
import { AttributionName } from "./attribution-name";
import { evidenceRecordPath } from "./evidence-links";
import styles from "./research.module.css";

type Review = Awaited<ReturnType<typeof readResearchRevision>>;
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });

function releaseLink({ id, title, version }: Review["parent"]) {
  return <a href={`/api/knowledge/releases/${id}`}>{title} · v{version}</a>;
}

export function RevisionReview({ review, hypothesis }: { review: Review; hypothesis: { label: string; slug: string } }) {
  const { parent, basis, candidate, decision } = review;
  if (basis.holdout) {
    return <section className={styles.revisionReview} id={`revision-${review.id}`} aria-labelledby={`revision-title-${review.id}`}>
      <h6 id={`revision-title-${review.id}`}>Scientific revision review</h6>
      <p>{review.proposal}</p>
      <dl>
        <dt>Evidence reviewed</dt><dd><a href={holdoutComparisonReportPath(basis.id)}>{basis.holdout.title}</a></dd>
        <dt>Baseline release</dt><dd>{releaseLink(parent)}</dd>
        <dt>Candidate release</dt><dd><a href={`/api/knowledge/releases/${basis.holdout.numerator.id}`}>Evaluated candidate</a></dd>
        <dt>Evidence needed</dt><dd>{review.evidenceNeeded}</dd>
        <dt>Proposed by</dt><dd><AttributionName provenance={review.provenance} /></dd>
        {decision && <>
          <dt>Final decision</dt><dd>Request more evidence</dd>
          <dt>Decision recorded by</dt><dd><AttributionName provenance={decision.provenance} /></dd>
          <dt>Decision rationale</dt><dd>{decision.provenance.rationale}</dd>
        </>}
      </dl>
      {decision ? <ArchivedComparisonReplay inputs={{ kind: "research-holdout-review", version: 1,
        reviewId: review.id, evaluationId: basis.id }} /> : <p>Awaiting an authorized review decision.</p>}
    </section>;
  }
  const evaluationPath = "/api/knowledge/structural-intervention-evaluations";
  const candidatePath = candidate?.comparisonMode ? `/api/knowledge/research/revisions?reviewId=${review.id}` :
    `${evaluationPath}?slug=${candidate?.evaluationSlug}`;
  const unit = basis.policy ? " entries/day" : "%";
  return <section className={styles.revisionReview} id={`revision-${review.id}`} aria-labelledby={`revision-title-${review.id}`}>
    <h6 id={`revision-title-${review.id}`}>Scientific revision review</h6>
    <p><a href={`#hypothesis-${hypothesis.slug}`}>{hypothesis.label}</a></p>
    <dl>
      <dt>Proposed change</dt><dd>{review.proposal}</dd>
      <dt>Proposed by</dt><dd><AttributionName provenance={review.provenance} /></dd>
      <dt>Review rationale</dt><dd>{review.provenance.rationale}</dd>
      <dt>Evidence needed</dt><dd>{review.evidenceNeeded}</dd>
      <dt>Parent release</dt><dd>{releaseLink(parent)}</dd>
      <dt>Evidence reviewed</dt>
      <dd>
        {basis.policy ? <a href={policyEvaluationPath(basis.policy)}>Original predictive evaluation and baseline</a> :
          <a href={`${evaluationPath}?slug=${basis.slug}`}>Original replay and baseline records</a>}
        {" · "}<a href={evidenceRecordPath({ kind: "dataset-derived-observation", id: basis.outcomeEvidenceId })}>Pinned outcome</a>
      </dd>
    </dl>
    {candidate ? <>
      <dl>
        <dt>Publication decision</dt>
        <dd>Publish candidate · {date.format(new Date(candidate.provenance.createdAt))}</dd>
        <dt>Published by</dt><dd><AttributionName provenance={candidate.provenance} /></dd>
        <dt>Publication authorization</dt>
        <dd>{candidate.authorizationRole ? `${candidate.authorizationRole} role` : "Archived publication with author attribution"}</dd>
        <dt>Candidate release</dt><dd>{releaseLink(candidate.release)}</dd>
        <dt>Candidate rationale</dt><dd>{candidate.provenance.rationale}</dd>
        <dt>Candidate evaluation</dt>
        <dd><a href={candidatePath}>{candidate.comparisonMode ? "Retrospective continuation sensitivity (JSON)" : "Retrospective candidate evaluation"}</a></dd>
      </dl>
      {candidate.comparisonMode && <p>Parent and candidate are compared on an outcome known before the candidate was proposed.
        Independent holdout evidence is needed to assess predictive improvement.</p>}
      <p>Observed outcome {percent.format(candidate.comparisonInputs.outcome.value)}{unit}. Forecast means</p>
      <ul>{candidate.comparisonInputs.forecasts.map(({ release, forecastMean, predictiveInterval95 }) => <li key={release.id}>
        {release.id === parent.id ? "Parent" : "Candidate"} {percent.format(forecastMean)}{unit}
        {" · 95% predictive interval "}{percent.format(predictiveInterval95.lower)} to {percent.format(predictiveInterval95.upper)}{unit}
      </li>)}</ul>
      <ArchivedComparisonReplay inputs={{ kind: "policy-research-review", version: 1,
        reviewId: review.id, evaluationId: candidate.evaluationId }} />
      <ForecastScoreDetails inputs={candidate.comparisonInputs}
        releases={[parent, candidate.release].map((release) => ({ release, model: { label: release.title } }))}
        href={candidatePath} />
    </> : <p>Awaiting publication authorization and a candidate evaluation.</p>}
    {decision ? <dl>
      <dt>Final decision</dt>
      <dd>{decision.decision === "retain-parent" ? "Retain parent" : "Adopt successor"} · {date.format(new Date(decision.provenance.createdAt))}</dd>
      <dt>Decision recorded by</dt><dd><AttributionName provenance={decision.provenance} /></dd>
      <dt>Decision authorization</dt>
      <dd>{decision.authorizationRole ? `${decision.authorizationRole} role` : "Archived decision with author attribution"}</dd>
      <dt>Decision rationale</dt><dd>{decision.provenance.rationale}</dd>
      <dt>Release selected</dt><dd>{releaseLink(decision.releaseId === parent.id ? parent : candidate!.release)}</dd>
      {decision.activationId && <><dt>Activation record</dt><dd><code>{decision.activationId}</code></dd></>}
    </dl> : candidate && <p>Awaiting an authorized adoption or retention decision.</p>}
  </section>;
}
