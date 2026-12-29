import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const endpoint = "/api/knowledge/causal-evaluations";
const slug = "massachusetts-adu-2025-causal-evaluation";
const replaySlug = "massachusetts-adu-2025-replay";
const evaluationPath = `${endpoint}?slug=${slug}`;

async function request(path, { body, status = 200, authorized = true, replay = false } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorized && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(replay ? body
        : { source: "Causal assessment integration test", rationale: "Verify frozen source records and distinct results.", ...body }),
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text;
}

test("ADU causal assessment keeps observations, model scenarios, and treatment contrasts distinct", async () => {
  const [review, replay, history, page, casePage] = await Promise.all([
    request(evaluationPath), request(`/api/knowledge/structural-intervention-evaluations?slug=${replaySlug}`),
    request(`${endpoint}?replaySlug=${replaySlug}`),
    request(`/policy-lab/causal-evaluations?slug=${slug}`), request("/policy-lab/massachusetts-adu"),
  ]);
  assert.equal(review.replayId, replay.id);
  assert.deepEqual(review.comparisonInputs, { kind: "causal-assessment", version: 1, artifactId: review.id });
  const assessmentReplay = await request("/api/knowledge/inference/comparison/replay", {
    body: review.comparisonInputs, replay: true,
  });
  assert.deepEqual(assessmentReplay, { inputs: review.comparisonInputs, snapshot: review.snapshot, matches: true });
  assert.ok(history.evaluations.some(({ id }) => id === review.id));
  const { observedOutcome, predictions, treatmentEffects, estimand, identification } = review.snapshot;
  assert.equal(estimand.collectionPeriod, replay.snapshot.outcome.dataset.collectionPeriod);
  assert.match(estimand.population, /including Boston/);
  assert.deepEqual(observedOutcome.evidence, replay.snapshot.outcome);
  assert.deepEqual(observedOutcome.evidence,
    await request(`/api/knowledge/dataset-evidence/${observedOutcome.evidence.id}`));
  assert.equal(identification, "uncertain");
  assert.equal(predictions.length, 2);

  for (const [index, prediction] of predictions.entries()) {
    const forecast = replay.snapshot.forecasts[index];
    assert.deepEqual(prediction.release, forecast.release);
    assert.deepEqual(prediction.assumptions, forecast.causalAssumptions);
    assert.deepEqual(prediction.underIntervention, { mean: forecast.forecastMean, predictiveInterval95: forecast.predictiveInterval95 });
    assert.equal(prediction.underComparison.mean, forecast.referenceMean);
    assert.notEqual(prediction.underComparison.mean, prediction.underIntervention.mean);
    for (const { mean, predictiveInterval95 } of [prediction.underComparison, prediction.underIntervention]) {
      assert.ok(predictiveInterval95.lower < mean && predictiveInterval95.upper > mean);
    }
    assert.ok(forecast.predictiveInterval95.lower < observedOutcome.evidence.observation.value &&
      forecast.predictiveInterval95.upper > observedOutcome.evidence.observation.value);
    assert.equal(prediction.estimate, undefined);
  }

  assert.deepEqual(treatmentEffects.map(({ estimate }) => Math.sign(estimate)), [1, -1]);
  for (const effect of treatmentEffects) {
    const archived = await request(`/api/knowledge/structural-intervention-comparisons?slug=${effect.comparisonSlug}`);
    const treated = archived.snapshot.panel.at(-1).treated;
    assert.equal(effect.comparisonId, archived.id);
    assert.equal(treated.evidence.id, observedOutcome.evidence.id);
    assert.equal(treated.standardError, observedOutcome.approximateSamplingStandardError);
    assert.equal(effect.estimate, archived.snapshot.estimate);
    assert.equal(effect.counterfactualMean, treated.value - effect.estimate);
    assert.equal(effect.uncertainty.kind, "conditional-sampling");
    assert.deepEqual(effect.uncertainty.interval, archived.snapshot.samplingInterval95);
    assert.ok(effect.uncertainty.interval.lower < 0 && effect.uncertainty.interval.upper > 0);
    assert.ok(effect.uncertainty.exclusions.some((item) => item.includes("Counterfactual validity")));
    assert.deepEqual(Object.keys(effect.identificationAssumptions).sort(), ["comparability", "confounding", "exposure", "interference"]);
    assert.match(effect.identificationAssumptions.exposure.rationale, /Boston/);
    assert.equal(effect.identificationAssumptions.exposure.status, "limited");
    const recalculated = await request("/api/knowledge/inference/comparison/replay", { body: archived.snapshot.comparisonInputs });
    assert.equal(recalculated.analysis.estimate, effect.estimate);
    assert.deepEqual(recalculated.analysis.samplingInterval95, effect.uncertainty.interval);
  }

  const text = page.replaceAll("<!-- -->", "");
  for (const label of ["Observed outcome", "Predicted under intervention", "Predicted under comparison",
    "Estimated treatment contrast", "95% predictive interval", "Conditional 95% sampling interval",
    "Identification assumptions", "Causal identification uncertain", "Boston"]) assert.ok(text.includes(label), label);
  assert.ok(casePage.includes(`href="/policy-lab/causal-evaluations?replay=${replaySlug}"`));
});

test("forecast accuracy and unpinned numbers cannot create or replace a causal contrast", async () => {
  const review = await request(evaluationPath);
  const { estimand, interpretation, treatmentEffects } = review.snapshot;
  const { collectionPeriod, ...scope } = estimand;
  assert.equal(collectionPeriod, review.snapshot.observedOutcome.evidence.dataset.collectionPeriod);
  const comparisons = treatmentEffects.map(({ comparisonSlug, identificationAssumptions }) =>
    ({ slug: comparisonSlug, identificationAssumptions }));
  const body = { slug, replaySlug, estimand: scope, interpretation, comparisons };
  await request(endpoint, { body, authorized: false, status: 401 });
  await request(endpoint, { body: { ...body, comparisons: [] }, status: 400 });
  await request(endpoint, { body: { ...body, comparisons: [comparisons[0], comparisons[0]] }, status: 400 });
  await request(endpoint, { body: { ...body, comparisons: [{ ...comparisons[0], estimate: 10 }] }, status: 400 });
  await request(endpoint, { body: { ...body, comparisons: [{ ...comparisons[0], slug: replaySlug }] }, status: 404 });
  await request(endpoint, { body: { ...body, comparisons: [{
    ...comparisons[0], identificationAssumptions: { exposure: comparisons[0].identificationAssumptions.exposure },
  }] }, status: 400 });
  await request(endpoint, { body, status: 409 });
  assert.deepEqual(await request(evaluationPath), review);

  const published = await request(endpoint, { body: { ...body, slug: `causal-metric-context-${randomUUID()}` }, status: 201 });
  const { metricContext, observedOutcome, predictions, treatmentEffects: effects } = published.snapshot;
  assert.deepEqual(metricContext.scope.estimand, estimand);
  assert.equal(metricContext.metrics.identification.method.id, "design-assumption-and-contrast-sign-check");
  assert.equal(metricContext.validation.procedure, "assumption-and-direction-agreement-review-v1");
  assert.equal(observedOutcome.metricContext.scope.outcome.id, observedOutcome.evidence.id);
  assert.equal(observedOutcome.metricContext.metrics.approximateSamplingStandardError.method.id, "acs-bracket-margins-delta-method");
  assert.equal(observedOutcome.approximateSamplingStandardError, review.snapshot.observedOutcome.approximateSamplingStandardError);
  for (const [index, { metricContext: context, ...prediction }] of predictions.entries()) {
    const expected = review.snapshot.predictions[index];
    assert.deepEqual(prediction.underIntervention, expected.underIntervention);
    assert.deepEqual(prediction.underComparison, expected.underComparison);
    assert.equal(context.scope.replayId, published.replayId);
    assert.equal(context.scope.release.snapshotSha256, prediction.release.snapshotSha256);
    assert.equal(context.metrics.interventionPredictiveInterval95.method.id, "gaussian-observation-predictive-interval-95");
    assert.equal(context.validation.procedure, "retrospective-fixed-scenario-prediction-check-v1");
  }
  for (const [index, { metricContext: context, ...effect }] of effects.entries()) {
    assert.equal(context.scope.comparisonId, effect.comparisonId);
    assert.equal(context.metrics.estimate.method.id, effect.method);
    assert.match(context.metrics.samplingInterval95.target, /survey sampling/);
    assert.equal(context.validation.procedure, "linked-archived-panel-and-design-review-v1");
    assert.equal(effect.estimate, treatmentEffects[index].estimate);
    assert.deepEqual(effect.uncertainty, treatmentEffects[index].uncertainty);
  }
  assert.deepEqual(await request(`${endpoint}?slug=${published.slug}`), published);
  assert.deepEqual(await request("/api/knowledge/inference/comparison/replay", { body: published.comparisonInputs, replay: true }),
    { inputs: published.comparisonInputs, snapshot: published.snapshot, matches: true });
  const report = await request(`/policy-lab/causal-evaluations?slug=${published.slug}`);
  assert.match(report, /design-assumption-and-contrast-sign-check/);
  assert.match(report, /normal-interval-propagated-acs-sampling-error/);
  assert.match(report, /Replay archived result/);
  assert.deepEqual(await request(evaluationPath), review);
});

test("replays a full causal assessment with original forecast execution pins", async () => {
  const original = await request(`/api/knowledge/structural-intervention-evaluations?slug=${replaySlug}`);
  const review = await request(evaluationPath);
  const pinned = await request("/api/knowledge/structural-intervention-evaluations", { status: 201, body: {
    slug: `causal-replay-${randomUUID()}`,
    policy: original.snapshot.policy,
    scenario: original.snapshot.scenario,
    anchorEvidenceIds: original.snapshot.anchorEvidence.map(({ id }) => id),
    outcomeEvidenceId: original.snapshot.outcome.id,
    firstReleaseId: original.snapshot.forecasts[0].release.id,
    secondReleaseId: original.snapshot.forecasts[1].release.id,
    design: original.snapshot.design,
    limitations: original.snapshot.limitations,
  } });
  assert.equal(pinned.snapshot.comparisonInputs.version, 2);
  const comparisons = await Promise.all(review.snapshot.treatmentEffects.map(async (effect) => {
    const { snapshot } = await request(`/api/knowledge/structural-intervention-comparisons?slug=${effect.comparisonSlug}`);
    const copy = await request("/api/knowledge/structural-intervention-comparisons", { status: 201, body: {
      slug: `causal-panel-${randomUUID()}`, caseSlug: pinned.slug,
      method: snapshot.method, controls: snapshot.controls, controlRationale: snapshot.controlRationale,
      estimationAssumptions: snapshot.estimationAssumptions,
      periods: snapshot.panel.map(({ year, treated, controls }) => ({
        year, treatedId: treated.evidence.id, controlEvidence: controls.map(({ evidence }) => ({ id: evidence.id })),
      })),
    } });
    return { slug: copy.slug, identificationAssumptions: effect.identificationAssumptions };
  }));
  const { collectionPeriod, ...estimand } = review.snapshot.estimand;
  const assessment = await request(endpoint, { status: 201, body: {
    slug: `causal-assessment-${randomUUID()}`, replaySlug: pinned.slug,
    estimand, comparisons, interpretation: review.snapshot.interpretation,
  } });
  assert.equal(assessment.snapshot.estimand.collectionPeriod, collectionPeriod);
  assert.deepEqual(assessment.snapshot.treatmentEffects.map(({ estimate }) => estimate),
    review.snapshot.treatmentEffects.map(({ estimate }) => estimate));
  const replay = await request("/api/knowledge/inference/comparison/replay", { body: assessment.comparisonInputs, replay: true });
  assert.deepEqual(replay, { inputs: assessment.comparisonInputs, snapshot: assessment.snapshot, matches: true });
  await request("/api/knowledge/inference/comparison/replay", {
    body: { ...assessment.comparisonInputs, artifactId: pinned.id }, status: 404, replay: true,
  });
});
