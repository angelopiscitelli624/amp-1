import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const question = "massachusetts-adu-rent-burden";
const reviewSlug = "massachusetts-adu-attenuated-supply-response";
const hypothesisSlug = "attenuated-supply-response";
const research = "/api/knowledge/research";
const revisions = `${research}/revisions`;
const source = "Massachusetts ADU comparison disagreement";

async function request(path, body) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source, ...body }),
    }),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const detail = await request(`${research}?question=${question}`);
const compared = detail.hypotheses.find(({ slug }) => slug === "lower-comparison-adjusted-rent-burden");
const disagreement = detail.disagreements.find(({ hypothesisId }) => hypothesisId === compared?.id);
const replay = detail.studies.find(({ slug }) => slug === "2025-retrospective-replay");
if (!disagreement || !replay) throw new Error("Record the Massachusetts ADU disagreement with scripts/record-massachusetts-adu-findings.mjs first.");
const basis = await request(`/api/knowledge/structural-intervention-evaluations?slug=${replay.evaluationSlug}`);
const candidates = await Promise.all(basis.snapshot.forecasts.map(async (forecast) => ({
  forecast, release: await request(`/api/knowledge/releases/${forecast.release.id}`),
})));
const { forecast, release: parent } = candidates.find(({ release }) => release.snapshot.framework.slug === "acs-supply-led");
const activePath = "/api/knowledge/releases?domain=housing-affordability&framework=acs-supply-led";

let review = detail.revisions.find(({ slug }) => slug === reviewSlug);
if (!review) {
  const hypothesis = detail.hypotheses.find(({ slug }) => slug === hypothesisSlug) ?? await request(research, {
    kind: "hypothesis", questionId: detail.question.id, slug: hypothesisSlug,
    newDefinition: {
      label: "A smaller rent-burden response to additional supply",
      description: "Sensitivity hypothesis for the supply-led ADU replay, motivated by the conflicting 2025 comparison estimates.",
      hypothesis: {
        target: { kind: "observed_variable", ...basis.snapshot.outcome.target },
        prediction: "Under the same ADU scenario and baseline, a smaller supply coefficient predicts a smaller decline in statewide rent burden.",
        falsificationCriterion: "The revised forecast fails to attenuate the predicted decline. Independent outcome and occupancy evidence can test whether the attenuated response better represents observed changes.",
      },
    },
    rationale: "Separate the proposed response change from the directional prediction evaluated by the two studies.",
  });
  review = await request(revisions, {
    kind: "review", slug: reviewSlug, disagreementId: disagreement.id, hypothesisId: hypothesis.id,
    parent: { id: parent.id, snapshotSha256: parent.snapshotSha256 }, basisEvaluation: basis.slug,
    proposal: "Halve the supply-to-rent-burden coefficient in the supply-led model as an illustrative sensitivity test. Replay the original intervention assumptions with the same baseline measurements and outcome.",
    evidenceNeeded: "Obtain geographically aligned occupied ADU additions and rent-burden outcomes for affected municipalities, plus an independent comparison period that can distinguish the parent and candidate responses.",
    rationale: "Opposite point-estimate directions and sampling intervals spanning zero motivate testing sensitivity to the supply response.",
  });
}

if (!review.candidate) {
  const specification = structuredClone(parent.snapshot.structuralModel.specification);
  const intervention = basis.snapshot.scenario.changes.find(({ change }) => change !== 0);
  const equation = specification.equations.find(({ variable }) => variable.entityId === forecast.measurement.target.entityId);
  const supply = equation?.parents.find(({ entityId }) => entityId === intervention?.entityId);
  if (!supply?.coefficient) throw new Error("The pinned model has no nonzero supply coefficient for the outcome.");
  supply.coefficient /= 2;
  review = await request(revisions, {
    kind: "candidate", reviewId: review.id, decision: "publish-candidate",
    parent: { id: review.parent.id, snapshotSha256: review.parent.snapshotSha256 }, basisEvaluationId: review.basis.id,
    title: "Supply-led ADU replay with an attenuated supply response",
    specification, rationale: "Implement the review's sensitivity change while preserving the replay's measurement definitions and evidence.",
  });
}

if (!review.decision) {
  const listing = await request(activePath);
  if (listing.active?.releaseId !== review.parent.id) throw new Error("The review's parent must still be active before deciding.");
  const { snapshot } = await request(`/api/knowledge/structural-intervention-evaluations?slug=${review.candidate.evaluationSlug}`);
  const [incumbent, revised] = snapshot.forecasts;
  if (snapshot.outcome.id !== review.basis.outcomeEvidenceId || incumbent.release.id !== review.parent.id ||
      revised.release.id !== review.candidate.release.id || !(incumbent.forecastChange < revised.forecastChange && revised.forecastChange < 0)) {
    throw new Error("The archived candidate evaluation does not match the sensitivity proposal.");
  }
  review = await request(revisions, {
    kind: "decision", reviewId: review.id, decision: "retain-parent",
    candidate: { id: review.candidate.release.id, snapshotSha256: review.candidate.release.snapshotSha256 },
    evaluationId: review.candidate.evaluationId,
    rationale: "Retain the parent. The candidate attenuates the modeled decline, but replaying the already-known statewide outcome cannot validate the revised coefficient. The conflicting comparisons and geographic coverage gap call for independent evidence.",
  });
}

console.log(new URL(`/research?question=${question}#revision-${review.id}`, base).href);
