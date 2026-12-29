import "server-only";

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { copyParentComposition } from "./binary-review-successor";
import { readReleasePin } from "./comparison-inputs";
import { requireContributorPermission, type Contributor } from "./contributor-permissions";
import { compareForecastScores, forecastScoring, recordForecastScoreInputs } from "./forecast-score-comparison";
import { readInterventionEvaluation } from "./intervention-outcome-evaluation";
import type { Provenance as RecordedProvenance } from "./graph-types";
import type { HoldoutFindingBasis } from "./holdout-finding-basis";
import { knowledgeWriter } from "./knowledge-writer";
import type { PredictiveFindingBasis } from "./policy-finding-basis";
import { listReleasesWithActive, lockReleaseActivations, recordReleaseActivation } from "./release-activation";
import type { ReleasePin, ScientificRelease } from "./release-types";
import { candidateGraph, getRelease, lockReleasePublications, publishRelease } from "./releases";
import { holdoutFindingReplayKind, readResearchFinding, replayHoldoutFinding, replayPolicyFinding } from "./research-findings";
import { projectStructuralContinuation, replayStructuralForecast } from "./structural-forecast";
import { readStructuralInterventionComparison } from "./structural-intervention-comparison";
import { readStructuralInterventionEvaluation, writeStructuralInterventionEvaluation } from "./structural-intervention-evaluation";
import { getStructuralModel, writeStructuralModel } from "./structural-models";
import type { GaussianMeasurement } from "./structural-model-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, object, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type ReviewRelease = ReleasePin & { title: string; version: number };
type PublicationRole = Extract<Contributor["role"], "publisher" | "administrator">;
type DecisionRole = Extract<Contributor["role"], "reviewer" | "administrator">;
type Review = {
  id: string; slug: string; disagreementId: string | null; findingId: string | null; hypothesisId: string; questionSlug: string;
  proposal: string; evidenceNeeded: string; provenance: RecordedProvenance; parent: ReviewRelease;
  basis: { id: string; holdout: HoldoutFindingBasis } |
    { id: string; slug: string; anchorEvidenceIds: string[]; outcomeEvidenceId: string; policy?: PredictiveFindingBasis; holdout?: never };
  candidate: {
    release: ReviewRelease; evaluationId: string; evaluationSlug: string;
    comparisonInputs: ReturnType<typeof recordForecastScoreInputs>; provenance: RecordedProvenance;
    comparisonMode?: "retrospective-continuation-sensitivity";
    scores?: ReturnType<typeof compareForecastScores>["scores"];
    baselineScore?: ReturnType<typeof compareForecastScores>["baselineScore"];
    authorizationRole: PublicationRole | null;
  } | null;
  decision: {
    decision: "adopt-successor" | "retain-parent" | "request-more-evidence";
    releaseId: string | null; activationId: string | null; provenance: RecordedProvenance; holdoutComparisonId?: string;
    authorizationRole: DecisionRole | null;
  } | null;
};

const reviewSql = `
  select review.id, review.slug, review.disagreement_id as "disagreementId", review.finding_id as "findingId", review.hypothesis_id as "hypothesisId",
    question.slug as "questionSlug", review.proposal, review.evidence_needed as "evidenceNeeded",
    jsonb_build_object('author', review.author, 'source', review.source, 'rationale', review.rationale,
      'createdAt', review.recorded_at, 'contributorId', review.contributor_id) as provenance,
    jsonb_build_object('id', parent.id, 'snapshotSha256', parent.snapshot_sha256, 'title', parent.title, 'version', parent.version) as parent,
    case when basis.id is not null then jsonb_build_object('id', basis.id, 'slug', basis.slug,
      'outcomeEvidenceId', basis.outcome_evidence_id, 'anchorEvidenceIds', jsonb_path_query_array(basis.snapshot, '$.anchorEvidence[*].id'))
    when finding.holdout_comparison_id is not null then
      jsonb_build_object('id', finding.holdout_comparison_id, 'holdout', finding.evaluation_basis)
    else jsonb_build_object('id', finding.evaluation_basis -> 'id', 'slug', finding.evaluation_basis -> 'slug',
      'outcomeEvidenceId', finding.evaluation_basis -> 'studyOutcomeId',
      'anchorEvidenceIds', jsonb_build_array(finding.evaluation_basis -> 'benchmarkId'),
      'policy', finding.evaluation_basis) end as basis,
    case when candidate.review_id is not null then jsonb_build_object(
      'release', jsonb_build_object('id', release.id, 'snapshotSha256', release.snapshot_sha256, 'title', release.title, 'version', release.version),
      'evaluationId', coalesce(evaluation.id, candidate.policy_evaluation_id),
      'evaluationSlug', coalesce(evaluation.slug, 'research-revision-' || review.id),
      'comparisonInputs', coalesce(evaluation.snapshot -> 'comparisonInputs', candidate.policy_evaluation -> 'inputs'),
      'authorizationRole', candidate.authorization_role,
      'provenance', jsonb_build_object('author', release.author, 'source', release.source, 'rationale', release.rationale,
        'createdAt', release.published_at, 'contributorId', candidate.contributor_id)
    ) || case when candidate.policy_evaluation_id is not null
      then jsonb_build_object('comparisonMode', 'retrospective-continuation-sensitivity', 'scores', candidate.policy_evaluation -> 'scores',
        'baselineScore', candidate.policy_evaluation -> 'baselineScore')
      else '{}'::jsonb end end as candidate,
    case when decision.review_id is not null then jsonb_build_object(
      'decision', decision.decision, 'releaseId', case when decision.holdout_comparison_id is null then decision.selected_release_id end,
      'activationId', activation.id,
      'authorizationRole', decision.authorization_role,
      'provenance', jsonb_build_object('author', decision.author, 'source', decision.source, 'rationale', decision.rationale,
        'createdAt', decision.recorded_at, 'contributorId', decision.contributor_id)
    ) || case when decision.holdout_comparison_id is not null
      then jsonb_build_object('holdoutComparisonId', decision.holdout_comparison_id) else '{}'::jsonb end end as decision
  from scientific_knowledge.research_revision_reviews review
  join scientific_knowledge.research_hypotheses hypothesis on hypothesis.id = review.hypothesis_id
  join scientific_knowledge.research_questions question on question.id = hypothesis.question_id
  join scientific_knowledge.releases parent on parent.id = review.parent_release_id
  left join scientific_knowledge.structural_intervention_evaluations basis on basis.id = review.basis_evaluation_id
  left join scientific_knowledge.research_findings finding on finding.id = review.finding_id
  left join scientific_knowledge.research_revision_candidates candidate on candidate.review_id = review.id
  left join scientific_knowledge.releases release on release.id = candidate.release_id
  left join scientific_knowledge.structural_intervention_evaluations evaluation on evaluation.id = candidate.evaluation_id
  left join scientific_knowledge.research_revision_decisions decision on decision.review_id = review.id
  left join scientific_knowledge.release_activations activation on activation.research_review_id = decision.review_id
    and activation.restored_from_id is null`;

export async function listResearchRevisions(client: Reader, disagreementIds: string[], findingIds: string[] = []) {
  if (!disagreementIds.length && !findingIds.length) return [];
  const { rows } = await client.query<Review>(
    `${reviewSql} where (review.disagreement_id = any($1::uuid[]) or review.finding_id = any($2::uuid[]))
      order by review.recorded_at, review.slug`, [disagreementIds, findingIds]);
  return rows;
}

export async function readResearchRevision(client: Reader, id: string, forWrite = false) {
  const { rows: [review] } = await client.query<Review>(`${reviewSql} where review.id = $1
    and (not $2::boolean or exists (
      select 1 from scientific_knowledge.research_revision_actor(review.hypothesis_id) actor
      where review.tenant_id is not distinct from actor.tenant_id
    ))`, [id, forWrite]);
  if (!review) throw new KnowledgeWriteError(404, "Scientific revision review was not found.");
  return review;
}

async function bindRevisionActor(client: Reader, principal: Contributor) {
  await client.query(`select set_config('amp.revision_contributor', $1, true),
    set_config('amp.revision_credential_revision', $2, true), set_config('amp.revision_identity_required', $3, true),
    set_config('amp.revision_identity_binding', $4, true)`,
  [principal.id, String(principal.revision), principal.aduIdentity?.required ? "on" : "", principal.aduIdentity?.bindingId ?? ""]);
}

export async function readContributorResearchRevision(id: string, principal: Contributor) {
  const client = await knowledgeWriter().connect();
  let destroyClient = false;
  try {
    await client.query("begin read only");
    await bindRevisionActor(client, principal);
    return await readResearchRevision(client, id);
  } finally {
    try {
      await client.query("rollback");
    } catch {
      destroyClient = true;
    } finally {
      client.release(destroyClient);
    }
  }
}

async function createReview(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  if ("findingId" in input) return createFindingReview(client, input, provenance);
  const disagreementId = uuid(input, "disagreementId");
  const hypothesisId = uuid(input, "hypothesisId");
  const parent = readReleasePin(object(input.parent));
  const basis = await readStructuralInterventionEvaluation(client, slug(input, "basisEvaluation"));
  if (!basis.snapshot.forecasts.some(({ release }) => release.id === parent.id && release.snapshotSha256 === parent.snapshotSha256)) {
    throw new KnowledgeWriteError(422, "The basis evaluation must include the exact parent release.");
  }
  const { rows: [row] } = await client.query<{ id: string }>(
    `insert into scientific_knowledge.research_revision_reviews
       (disagreement_id, hypothesis_id, slug, basis_evaluation_id, parent_release_id, proposal, evidence_needed,
        author, source, rationale, contributor_id, tenant_id)
     select disagreement.id, hypothesis.id, $3, $4, $5, $6, $7, $8, $9, $10, $11,
       (select actor.tenant_id from scientific_knowledge.research_revision_actor(hypothesis.id) actor)
     from scientific_knowledge.research_disagreements disagreement
     join scientific_knowledge.research_hypotheses prior on prior.id = disagreement.hypothesis_id
     join scientific_knowledge.research_hypotheses hypothesis on hypothesis.question_id = prior.question_id and hypothesis.id = $2
     join scientific_knowledge.research_findings first on first.id = disagreement.first_finding_id
     join scientific_knowledge.research_findings second on second.id = disagreement.second_finding_id
     join scientific_knowledge.structural_intervention_comparisons first_comparison
       on first_comparison.id = first.comparison_id and first_comparison.evaluation_id = $4
     join scientific_knowledge.structural_intervention_comparisons second_comparison
       on second_comparison.id = second.comparison_id and second_comparison.evaluation_id = $4
     where disagreement.id = $1 returning id`,
    [disagreementId, hypothesisId, slug(input), basis.id, parent.id, string(input, "proposal"), string(input, "evidenceNeeded"),
      provenance.author, provenance.source, provenance.rationale, provenance.contributorId ?? null]);
  if (!row) throw new KnowledgeWriteError(422, "Both findings must trace to the basis evaluation, and the hypothesis must belong to their question.");
  return readResearchRevision(client, row.id);
}

async function createFindingReview(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  if (input.disagreementId !== undefined || input.basisEvaluation !== undefined) {
    throw new KnowledgeWriteError(400, "A finding review uses the evaluation already pinned by its finding.");
  }
  const finding = await readResearchFinding(client, uuid(input, "findingId"));
  const hypothesisId = uuid(input, "hypothesisId");
  const parent = readReleasePin(object(input.parent));
  const evaluation = finding.evaluationBasis;
  if (evaluation?.kind === "causal-panel") {
    throw new KnowledgeWriteError(422, "This panel evaluates road speeds. Record the evidence needed on the finding; an entry-forecast release is outside its scope.");
  }
  let structuralId: string | null = null;
  let releases: ReleasePin[];
  if (evaluation?.kind === "held-out-comparison") {
    releases = [evaluation.denominator];
  } else if (evaluation) {
    if (!evaluation.comparisonInputs.baseline || evaluation.comparisonInputs.forecasts.some(({ forecastExecution }) => forecastExecution?.version !== 2)) {
      throw new KnowledgeWriteError(422, "A continuation candidate requires a replayable baseline and released continuation forecast.");
    }
    releases = evaluation.comparisonInputs.forecasts.map(({ release }) => release);
  } else if (finding.comparison) {
    const comparison = await readStructuralInterventionComparison(client, finding.comparison.slug);
    structuralId = comparison.evaluationId;
    releases = comparison.snapshot.forecasts.map(({ release }) => release);
  } else {
    throw new KnowledgeWriteError(422, "The finding needs an evaluation that pins a model release.");
  }
  if (!releases.some(({ id, snapshotSha256 }) => id === parent.id && snapshotSha256 === parent.snapshotSha256)) {
    throw new KnowledgeWriteError(422, "The finding's evaluation must pin the exact parent release.");
  }
  const { rows: [saved] } = await client.query<{ id: string }>(`
    insert into scientific_knowledge.research_revision_reviews
      (finding_id, hypothesis_id, slug, basis_evaluation_id, parent_release_id, proposal, evidence_needed,
        author, source, rationale, contributor_id, tenant_id)
    select finding.id, proposed.id, $3,$4,$5,$6,$7,$8,$9,$10,$11,
      (select actor.tenant_id from scientific_knowledge.research_revision_actor(proposed.id) actor)
      from scientific_knowledge.research_findings finding
      join scientific_knowledge.research_hypotheses prior on prior.id = finding.hypothesis_id
      join scientific_knowledge.research_hypotheses proposed on proposed.question_id = prior.question_id and proposed.id = $2
      join scientific_knowledge.research_questions question on question.id = prior.question_id
      join scientific_knowledge.releases parent on parent.id = $5 and parent.domain_id = question.domain_id
      where finding.id = $1 returning id
  `, [finding.id, hypothesisId, slug(input), structuralId, parent.id, string(input, "proposal"), string(input, "evidenceNeeded"),
    provenance.author, provenance.source, provenance.rationale, provenance.contributorId ?? null]);
  if (!saved) throw new KnowledgeWriteError(422, "The hypothesis and parent must belong to the finding's research question and domain.");
  return readResearchRevision(client, saved.id);
}

function measurementInput({ coverage, ...measurement }: GaussianMeasurement) {
  return { ...measurement, ...(coverage?.mapping && { coverageMapping: coverage.mapping }),
    ...(coverage?.unverified && { unverifiedCoverage: coverage.unverified }) };
}

async function lockActiveParent(client: PoolClient, parent: ScientificRelease) {
  await lockReleaseActivations(client, parent.frameworkId);
  await lockReleasePublications(client, parent.frameworkId);
  const scope = { domain: parent.snapshot.domain.slug, framework: parent.snapshot.framework.slug };
  const listing = await listReleasesWithActive(client, scope);
  if (listing.active?.releaseId !== parent.id) {
    throw new KnowledgeWriteError(409, "The active release has changed. Review the active model before proceeding.");
  }
  return scope;
}

function assertReleasePin(actual: ReleasePin, expected: ReleasePin, message: string) {
  if (actual.id !== expected.id || actual.snapshotSha256 !== expected.snapshotSha256) throw new KnowledgeWriteError(409, message);
}

async function publishCandidate(client: PoolClient, review: Review, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
  if (review.basis.holdout) throw new KnowledgeWriteError(422, "The saved holdout already pins both evaluated releases.");
  if (review.candidate) throw new KnowledgeWriteError(409, "This review already has a candidate.");
  choice(input, "decision", ["publish-candidate"]);
  assertReleasePin(readReleasePin(object(input.parent)), review.parent, "Publication must authorize the exact parent release in this review.");
  if (uuid(input, "basisEvaluationId") !== review.basis.id) {
    throw new KnowledgeWriteError(409, "Publication must authorize the exact basis evaluation in this review.");
  }
  const parent = await getRelease(client, review.parent.id);
  const model = parent.snapshot.structuralModel;
  if (!model) throw new KnowledgeWriteError(422, "A linear-Gaussian parent release is required.");
  const scope = await lockActiveParent(client, parent);
  const revision = await copyParentComposition(client, parent, provenance);
  const latestModel = await getStructuralModel(client, model.id, null);
  const revisedModel = await writeStructuralModel(client, await candidateGraph(client, { ...scope, revision }), {
    modelId: model.id, expectedRevision: latestModel.revision, label: model.label, specification: input.specification,
  }, provenance);
  const gaussianMeasurements = parent.snapshot.gaussianMeasurements ??
    (parent.snapshot.gaussianMeasurement ? [parent.snapshot.gaussianMeasurement] : []);
  const releasedMeasurements = [...gaussianMeasurements, ...(parent.snapshot.ordinalMeasurements ??
    (parent.snapshot.ordinalMeasurement ? [parent.snapshot.ordinalMeasurement] : []))];
  const measurementModels = releasedMeasurements.flatMap((measurement) => {
    if (!("measurementModel" in measurement)) return [];
    const { id, revision } = measurement.measurementModel;
    return [{ id, revision }];
  });
  const measurementPins = measurementModels.length ? { measurementModels } :
    parent.snapshot.gaussianMeasurement && !parent.snapshot.gaussianMeasurements
      ? { gaussianMeasurement: measurementInput(parent.snapshot.gaussianMeasurement) }
      : { gaussianMeasurements: gaussianMeasurements.map(measurementInput) };
  const release = await publishRelease(client, {
    ...scope, revision, title: input.title, structuralModel: { id: revisedModel.id, revision: revisedModel.revision },
    structuralEvidenceIds: parent.snapshot.structuralEvidence?.map(({ id }) => id),
    trainingEvidenceIds: parent.snapshot.trainingEvidence?.map(({ id }) => id),
    ...measurementPins,
  }, provenance);
  if (review.basis.policy) {
    const basis = review.basis.policy;
    const evaluation = await readInterventionEvaluation(client, basis.forecastSlug, basis.slug);
    const outcome = evaluation.snapshot.outcomes.find(({ outcome }) => outcome.slug === basis.outcomeSlug);
    const archived = basis.comparisonInputs.forecasts.find(({ release }) => release.id === parent.id);
    if (evaluation.id !== basis.id || outcome?.status !== "scored" || outcome.evidence.id !== basis.studyOutcomeId ||
        !archived || archived.forecastExecution?.version !== 2 || !isDeepStrictEqual(outcome.comparisonInputs, basis.comparisonInputs)) {
      throw new KnowledgeWriteError(422, "The continuation sensitivity analysis must match the finding's exact outcome and execution.");
    }
    const regenerated = replayStructuralForecast(parent, outcome.evidence, archived.forecastExecution);
    const revised = projectStructuralContinuation(release, basis.benchmarkId);
    if (!isDeepStrictEqual(archived.predictiveInterval95, regenerated.predictiveInterval95) ||
        archived.forecastMean !== regenerated.forecastMean || archived.varianceComponents?.processVariance !== regenerated.varianceComponents?.processVariance) {
      throw new KnowledgeWriteError(422, "The regenerated parent continuation does not match the archived forecast.");
    }
    const comparison = compareForecastScores(recordForecastScoreInputs(forecastScoring.sensitivity, [regenerated, revised], outcome.evidence));
    await client.query(`
      insert into scientific_knowledge.research_revision_candidates
        (review_id, release_id, policy_evaluation_id, policy_evaluation, contributor_id, authorization_role)
      values ($1,$2,$3,$4,$5,$6)
    `, [review.id, release.id, randomUUID(), JSON.stringify(comparison), principal.id, principal.role]);
    return readResearchRevision(client, review.id);
  }
  const { snapshot } = await readStructuralInterventionEvaluation(client, review.basis.slug);
  const comparison = await writeStructuralInterventionEvaluation(client, {
    slug: `research-revision-${review.id}`, firstReleaseId: parent.id, secondReleaseId: release.id,
    anchorEvidenceIds: review.basis.anchorEvidenceIds, outcomeEvidenceId: review.basis.outcomeEvidenceId,
    policy: snapshot.policy, scenario: snapshot.scenario,
    design: "Replay the same retrospective scenario against the pinned outcome using the parent and the proposed revision.",
    limitations: `The candidate was proposed after the outcome was known. ${snapshot.limitations}`,
  }, provenance);
  await client.query(
    `insert into scientific_knowledge.research_revision_candidates
       (review_id, release_id, evaluation_id, contributor_id, authorization_role) values ($1,$2,$3,$4,$5)`,
    [review.id, release.id, comparison.id, principal.id, principal.role]);
  return readResearchRevision(client, review.id);
}

async function recordDecision(client: PoolClient, review: Review, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
  if (review.basis.holdout) {
    const { holdout } = review.basis;
    choice(input, "decision", ["request-more-evidence"]);
    assertReleasePin(readReleasePin(object(input.candidate)), holdout.numerator, "The decision must cite the exact evaluated candidate.");
    if (uuid(input, "evaluationId") !== holdout.id) {
      throw new KnowledgeWriteError(409, "The decision must cite the exact saved holdout.");
    }
    const { rowCount } = await client.query(`
      insert into scientific_knowledge.research_revision_decisions
        (review_id, parent_release_id, candidate_release_id, holdout_comparison_id, decision, author, source, rationale,
          contributor_id, authorization_role)
      values ($1,$2,$3,$4,'request-more-evidence',$5,$6,$7,$8,$9) on conflict (review_id) do nothing`,
    [review.id, review.parent.id, holdout.numerator.id, holdout.id, provenance.author, provenance.source,
      provenance.rationale, principal.id, principal.role]);
    if (!rowCount) throw new KnowledgeWriteError(409, "This review already has a final decision.");
    return readResearchRevision(client, review.id);
  }
  const decision = choice(input, "decision", ["adopt-successor", "retain-parent"]);
  if (!review.candidate) throw new KnowledgeWriteError(422, "Evaluate a candidate before recording a final decision.");
  if (review.decision) throw new KnowledgeWriteError(409, "This review already has a final decision.");
  assertReleasePin(readReleasePin(object(input.candidate)), review.candidate.release, "The decision must cite the exact published candidate release.");
  if (uuid(input, "evaluationId") !== review.candidate.evaluationId) {
    throw new KnowledgeWriteError(409, "The decision must cite the exact candidate evaluation.");
  }
  const parent = await getRelease(client, review.parent.id);
  await lockActiveParent(client, parent);
  const selected = decision === "adopt-successor" ? await getRelease(client, review.candidate.release.id) : parent;
  await client.query(
    `insert into scientific_knowledge.research_revision_decisions
       (review_id, parent_release_id, candidate_release_id, evaluation_id, policy_evaluation_id, decision, author, source, rationale, contributor_id, authorization_role)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [review.id, parent.id, review.candidate.release.id, review.basis.policy ? null : review.candidate.evaluationId,
      review.basis.policy ? review.candidate.evaluationId : null, decision,
      provenance.author, provenance.source, provenance.rationale, principal.id, principal.role]);
  await recordReleaseActivation(client, selected, { decisionEvidenceId: null, researchReviewId: review.id }, provenance.author);
  return readResearchRevision(client, review.id);
}

const revisionPermissions = { review: "propose", candidate: "publish", decision: "review" } as const;

export async function writeResearchRevision(client: PoolClient, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
  await bindRevisionActor(client, principal);
  try {
    return await recordResearchRevision(client, input, provenance, principal);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "42501") {
      throw new KnowledgeWriteError(403, "This contributor is not authorized to write this scientific revision.");
    }
    throw error;
  }
}

async function recordResearchRevision(client: PoolClient, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
  const kind = choice(input, "kind", ["review", "candidate", "decision"]);
  requireContributorPermission(principal, revisionPermissions[kind]);
  const common = ["kind", "source", "rationale"];
  if (kind === "review") {
    checkFields(input, [...common, "slug", "disagreementId", "findingId", "hypothesisId", "parent", "basisEvaluation", "proposal", "evidenceNeeded"],
      "Scientific revision review");
    return createReview(client, input, provenance);
  }
  const review = await readResearchRevision(client, uuid(input, "reviewId"), true);
  if (kind === "candidate") {
    checkFields(input, [...common, "reviewId", "decision", "parent", "basisEvaluationId", "title", "specification"], "Scientific revision candidate");
    return publishCandidate(client, review, input, provenance, principal);
  }
  checkFields(input, [...common, "reviewId", "decision", "candidate", "evaluationId"], "Scientific revision decision");
  return recordDecision(client, review, input, provenance, principal);
}

export function researchRevisionPermission(input: Record<string, unknown>) {
  return revisionPermissions[choice(input, "kind", ["review", "candidate", "decision"])];
}

export const researchReviewReplayKind = "policy-research-review";
export const holdoutReviewReplayKind = "research-holdout-review";

export async function replayResearchReview(client: Reader, input: Record<string, unknown>,
  replay: (client: Reader, value: unknown) => Promise<unknown>,
) {
  checkFields(input, ["kind", "version", "reviewId", "evaluationId"], "Research review replay");
  const review = await readResearchRevision(client, uuid(input, "reviewId"));
  const { candidate, basis } = review;
  if (input.kind === holdoutReviewReplayKind) {
    if (!basis.holdout || uuid(input, "evaluationId") !== basis.id || review.decision?.holdoutComparisonId !== basis.id) {
      throw new KnowledgeWriteError(422, "Replay must cite the exact saved holdout in the recorded review decision.");
    }
    const comparison = await replayHoldoutFinding(client, { kind: holdoutFindingReplayKind, version: 1,
      findingId: review.findingId, evaluationSha256: basis.holdout.snapshotSha256 });
    return { matches: comparison.matches, inputs: input, comparison: comparison.evaluation, decision: review.decision };
  }
  if (basis.holdout) throw new KnowledgeWriteError(422, "Use the recorded holdout review replay kind.");
  if (!candidate || candidate.evaluationId !== uuid(input, "evaluationId")) {
    throw new KnowledgeWriteError(422, "Replay must cite the exact candidate evaluation in the review.");
  }
  const comparison = object(JSON.parse(JSON.stringify(await replay(client, candidate.comparisonInputs))));
  const original = basis.policy ? await replayPolicyFinding(client, {
    kind: "policy-research-finding", version: 1, findingId: review.findingId!, evaluationSha256: basis.policy.snapshotSha256,
  }, replay) : await replay(client, (await readStructuralInterventionEvaluation(client, basis.slug)).snapshot.comparisonInputs);
  const matches = isDeepStrictEqual(comparison.inputs, candidate.comparisonInputs) &&
    (basis.policy ? object(original).matches === true && isDeepStrictEqual(comparison.scores, candidate.scores) &&
      isDeepStrictEqual(comparison.baselineScore, candidate.baselineScore) : true);
  return { matches, inputs: input, original, comparison, decision: review.decision };
}
