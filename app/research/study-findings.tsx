import type { readResearchQuestion } from "@/src/knowledge/research";
import { policyEvaluationPath } from "@/src/knowledge/policy-finding-basis";
import { ArchivedComparisonReplay } from "../knowledge/archived-comparison-replay";
import { holdoutComparisonReportPath } from "../knowledge/locations";
import { AttributionName } from "./attribution-name";
import { evidenceRecordPath } from "./evidence-links";
import styles from "./research.module.css";
import { RevisionReview } from "./revision-review";

type Detail = Awaited<ReturnType<typeof readResearchQuestion>>;
type Finding = Detail["findings"][number];
type Study = Detail["studies"][number];

const directions = {
  consistent: "Consistent with the prediction",
  inconsistent: "Runs against the prediction",
  inconclusive: "Inconclusive",
};
const measurementReviewStatuses = {
  supported: "Supported",
  unsupported: "Unsupported",
  "insufficient-evidence": "Insufficient evidence",
};
const estimateFormat = new Intl.NumberFormat("en-US", {
  signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function FindingCard({ finding, study }: { finding: Finding; study: Study }) {
  const { comparison, direction, interpretation, result, evidence, evaluationBasis } = finding;
  const evidenceLabels = new Map(study.evidence.map((pin) => [`${pin.kind}/${pin.id}`, pin.label]));
  return <article className={styles.card} id={`finding-${finding.id}`}>
    <h5><a href={`#study-${study.slug}`}>{study.title}</a></h5>
    <p className={styles.findingDirection}>{directions[direction]}</p>
    {comparison && <p>
      <strong>{estimateFormat.format(comparison.estimate)} pp</strong>
      {" · Approximate 95% ACS sampling interval "}
      {estimateFormat.format(comparison.samplingInterval95.lower)} to {estimateFormat.format(comparison.samplingInterval95.upper)} pp
    </p>}
    <p>{result} {interpretation}</p>
    {evaluationBasis?.kind === "held-out-comparison" && <>
      <p><a href={holdoutComparisonReportPath(evaluationBasis.id)}>{evaluationBasis.title}</a></p>
      {!!evaluationBasis.measurementValidations?.length && <details className={styles.evidenceDisclosure} open>
        <summary>Measurement reviews</summary>
        <ul>{evaluationBasis.measurementValidations.map(({ id, version, quantity, channelLabel, releaseTitle, status }) =>
          <li key={`${id}/${version}`}>
            <a href={`/api/knowledge/measurement-validations/${id}?version=${version}`}>
              {quantity}{channelLabel && ` · ${channelLabel}`} · {releaseTitle} · v{version}
            </a>
            {" · "}{measurementReviewStatuses[status]}
          </li>)}</ul>
      </details>}
    </>}
    {evaluationBasis && evaluationBasis.kind !== "held-out-comparison" && <p>
      <a href={policyEvaluationPath(evaluationBasis)}>{evaluationBasis.kind === "causal-panel" ? "Archived causal assessment" : "Archived predictive outcome evaluation"}</a>
      {evaluationBasis.fixture && " · Synthetic verification fixture"}
      {evaluationBasis.kind === "causal-panel" && (evaluationBasis.identification === "uncertain" ?
        " · Causal identification uncertain" : " · Identification conditional on design assumptions")}
    </p>}
    {finding.evidenceNeeded && <p>Evidence needed · {finding.evidenceNeeded}</p>}
    {finding.supersedesId && <p><a href={`#finding-${finding.supersedesId}`}>Previous finding</a></p>}
    {finding.replayInputs && <ArchivedComparisonReplay inputs={finding.replayInputs} />}
    <dl>
      <dt>Published by</dt><dd><AttributionName provenance={finding.provenance} /></dd>
      <dt>Method</dt><dd>{study.design}</dd>
      <dt>Population</dt><dd>{study.population.description}</dd>
      <dt>Geography and period</dt><dd>{study.population.geography} {study.population.period}</dd>
      <dt>Limitations</dt><dd>{study.limitations}</dd>
    </dl>
    {evidence.length > 0 && <details className={styles.evidenceDisclosure}>
      <summary>Evidence records ({evidence.length})</summary>
      <ul>{evidence.map((pin) => {
        const key = `${pin.kind}/${pin.id}`;
        return <li key={key}><a href={evidenceRecordPath(pin)}>{evidenceLabels.get(key)}</a></li>;
      })}</ul>
    </details>}
    {comparison && <p><a href={`/api/knowledge/structural-intervention-comparisons?slug=${comparison.slug}`}>
      Archived comparison
    </a></p>}
  </article>;
}

export function StudyFindings({ detail }: { detail: Detail }) {
  const { hypotheses, studies, findings, disagreements, disagreementExplanations, revisions } = detail;
  if (findings.length === 0) return null;
  const studiesById = new Map(studies.map((study) => [study.id, study]));
  const findingsById = new Map(findings.map((finding) => [finding.id, finding]));
  return <section className={styles.records} aria-labelledby="study-findings">
    <h3 id="study-findings">Findings and disagreements</h3>
    {hypotheses.map((hypothesis) => {
      const results = findings.filter(({ hypothesisId }) => hypothesisId === hypothesis.id);
      if (!results.length) return null;
      return <section key={hypothesis.id} className={styles.findingsGroup} aria-labelledby={`findings-${hypothesis.slug}`}>
        <h4 id={`findings-${hypothesis.slug}`}><a href={`#hypothesis-${hypothesis.slug}`}>{hypothesis.label}</a></h4>
        <div className={styles.findingGrid}>
          {results.map((finding) => <div key={finding.id}>
            <FindingCard finding={finding} study={studiesById.get(finding.studyId)!} />
            {revisions.filter(({ findingId }) => findingId === finding.id).map((review) =>
              <RevisionReview key={review.id} review={review} hypothesis={hypotheses.find(({ id }) => id === review.hypothesisId)!} />)}
          </div>)}
        </div>
        {disagreements.filter(({ hypothesisId }) => hypothesisId === hypothesis.id).map((disagreement) => {
          const explanations = disagreementExplanations.filter(({ disagreementId }) => disagreementId === disagreement.id);
          return <article key={disagreement.id} id={`disagreement-${disagreement.id}`} className={`${styles.card} ${styles.disagreement}`}>
            <h5>Recorded disagreement</h5>
            <p>{disagreement.summary}</p>
            <ul aria-label="Findings in disagreement">{[disagreement.firstFindingId, disagreement.secondFindingId].map((id) =>
              <li key={id}><a href={`#finding-${id}`}>{studiesById.get(findingsById.get(id)!.studyId)!.title}</a></li>
            )}</ul>
            <h6>Proposed explanations</h6>
            {explanations.length ? <ul>{explanations.map(({ id, explanation, provenance }) => <li key={id}>
              {explanation} <span className={styles.role}>· Proposed by {provenance.author}</span>
            </li>)}</ul> : <p>No explanations have been proposed.</p>}
            {revisions.filter(({ disagreementId }) => disagreementId === disagreement.id).map((review) =>
              <RevisionReview key={review.id} review={review} hypothesis={hypotheses.find(({ id }) => id === review.hypothesisId)!} />
            )}
          </article>;
        })}
      </section>;
    })}
  </section>;
}
