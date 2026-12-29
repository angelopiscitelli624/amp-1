import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertInterventionReference, interventionReference } from "./fixtures/assert-intervention-reference.mjs";
import { prepareGaussianHoldoutFixture } from "./fixtures/gaussian-holdout.mjs";
import { fractionCohorts, fractionMeasurementReviewInput, prepareFractionTransferFixture, prepareFractionTransferStudy } from "./fixtures/fraction-transfer.mjs";
import { preparePoissonFixture } from "./fixtures/poisson-release.mjs";
import { assertReferenceNumbers } from "./fixtures/assert-reference-numbers.mjs";
import { fractionMasteryFactors, higherMagnitudeFactors } from "./fixtures/fraction-mastery.mjs";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
  (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
const provenance = { source: "Scientific release integration test", rationale: "Verify immutable publication." };
const executionReference = JSON.parse(await readFile(new URL("./fixtures/execution-reference.json", import.meta.url), "utf8"));

function annualFixtureCoverage(population, code = "fixture-area") {
  return { population, geography: { namespace: "fixture", code }, temporalResolution: "annual",
    referencePeriod: { start: "2024-01-01", end: "2024-12-31" } };
}

function scopedEquation(equation, { referencePeriod, ...scope }, unit = "index") {
  return { ...equation, contract: { ...scope, unit }, referencePeriod };
}

function assertExecutionReference(run, reference) {
  assert.deepEqual(Object.keys(run), reference.fields);
  assert.deepEqual(run.method, reference.method);
  assert.deepEqual(run.compiler, reference.compiler);
  assert.equal(run.evidenceScore.kind, reference.score.kind);
  assertReferenceNumbers([run.evidenceScore.value], [reference.score.value]);
  if (reference.marginals) {
    assert.equal(run.posterior.kind, "binary-marginals");
    assertReferenceNumbers(Object.values(run.posterior.marginals).map(({ active, inactive }) => [active, inactive]), reference.marginals);
  } else {
    assert.equal(run.posterior.kind, "gaussian-joint");
    assertReferenceNumbers(run.posterior.mean, reference.mean);
    assertReferenceNumbers(run.posterior.covariance, reference.covariance);
    assert.deepEqual(run.measurements.map(({ source }) => source.snapshotPointer), reference.measurementPointers);
  }
}

async function read(path, query, status = 200) {
  const url = new URL(`/api/knowledge/${path}`, baseUrl);
  if (query) url.search = new URLSearchParams(query).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return { text, data: JSON.parse(text) };
}

async function send(path, fields, authorized = true) {
  const response = await fetch(new URL(`/api/knowledge/${path}`, baseUrl), {
    method: "POST",
    headers: authorized ? headers : { "Content-Type": "application/json" },
    body: JSON.stringify({ ...provenance, ...fields }),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, data: await response.json() };
}

async function write(path, fields, expected = 201) {
  const { status, data } = await send(path, fields);
  assert.equal(status, expected, JSON.stringify(data));
  return data;
}

async function postInference(path, inputs, status = 200) {
  const response = await fetch(new URL(`/api/knowledge/inference/${path}`, baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(inputs),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

function replay(inputs, status = 200, kind = "comparison") {
  return postInference(`${kind}/replay`, inputs, status);
}

async function recordedConditioning(path, observations, legacy, accuracy = "exact") {
  const { data: run } = await read(path, [["format", "execution-v1"], ...observations]);
  assert.equal(run.resultVersion, 1);
  assert.equal(run.request.requestVersion, 1);
  assert.equal(run.request.operation, "condition");
  assert.equal(run.request.snapshotFormat, 1);
  assert.deepEqual(run.request.release, { id: legacy.release.id, snapshotSha256: legacy.release.snapshotSha256 });
  assert.deepEqual(run.request.identity, {
    runtime: { id: "scientific-inference", version: 1 },
    compiler: { id: "scientific-release", ...legacy.compiler },
    method: { ...legacy.method, accuracy },
  });
  assert.deepEqual(run.request.evidence, run.bindings.map(({ pin }) => pin));
  assert.deepEqual(run.request.evidence.map(({ id }) => id), observations.map(([, id]) => id));
  assert.deepEqual(run.output.posterior, legacy.posterior);
  assert.deepEqual(run.output.evidenceScore, legacy.evidenceScore);
  assert.deepEqual(await replay(run.request, 200, "execution"), run);
  return run;
}

async function runCompositionDraft(inputs, status = 200) {
  const response = await fetch(new URL("/api/knowledge/inference/composition-draft", baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(inputs),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

test("reviews and historically replays a saved fraction transfer holdout", async () => {
  const fixture = await prepareFractionTransferStudy(write);
  const { candidate, frozenCandidate, question, plan, training } = fixture;
  const score = await postInference("comparison", plan);
  assert.deepEqual(score.inputs.plan, plan);
  const registration = frozenCandidate.snapshot.holdoutRegistration;
  assert.equal(registration.forecastCutoff, plan.forecastCutoff);
  assert.deepEqual(registration.outcomes.map(({ rowKey }) => rowKey), fractionCohorts.map(({ code }) => code));
  assert.equal("evaluation" in registration.timing, false);
  assert.equal("fitting" in registration.timing, false);
  const changedCutoff = "2025-10-13";
  assert.ok(changedCutoff >= registration.timing.cutoffRange.startInclusive &&
    changedCutoff < registration.timing.cutoffRange.endExclusive);
  assert.match((await postInference("comparison", { ...plan, forecastCutoff: changedCutoff }, 422)).error, /registered forecast cutoff/);
  assert.match((await replay({ ...score.inputs, plan: { ...score.inputs.plan, forecastCutoff: changedCutoff } }, 422)).error,
    /registered forecast cutoff/);
  assert.match((await postInference("comparison", { ...plan, holdoutEvidenceIds: [...plan.holdoutEvidenceIds].reverse() }, 422)).error,
    /registered holdout cohort/);
  assert.deepEqual(frozenCandidate.snapshot.structuralEvidence.map(({ id }) => id), plan.numerator.trainingEvidenceIds);
  assert.deepEqual(candidate.snapshot.structuralEvidence.map(({ id }) => id),
    [...plan.numerator.trainingEvidenceIds, ...plan.holdoutEvidenceIds]);
  const referenceScore = (x, mean, variance) => -0.5 * (Math.log(2 * Math.PI * variance) + (x - mean) ** 2 / variance);
  const differences = fractionCohorts.map(({ fluency, transfer }, index) => {
    const expectedMean = fluency / 3;
    const expectedVariance = 1.5 + 0.25 * (2 / 3) + 0.5;
    const candidateScore = referenceScore(transfer, expectedMean, expectedVariance);
    const baselineScore = referenceScore(transfer, 0, 2.5);
    const { numerator, denominator } = score.rows[index];
    assertReferenceNumbers([numerator.mean, numerator.variance, numerator.logScore, denominator.mean, denominator.variance, denominator.logScore],
      [expectedMean, expectedVariance, candidateScore, 0, 2.5, baselineScore]);
    return candidateScore - baselineScore;
  });
  assertReferenceNumbers([score.comparison.difference], [differences.reduce((sum, value) => sum + value, 0)]);
  assert.equal(score.evaluatedRowCount, 2);
  const changedConditioning = await postInference("comparison", {
    ...plan, numerator: { ...plan.numerator, trainingEvidenceIds: [...plan.numerator.trainingEvidenceIds].reverse() },
  }, 422);
  assert.match(changedConditioning.error, /ordered conditioning evidence must match the frozen release/);
  const incompletePair = await postInference("comparison", {
    ...plan, denominator: { ...plan.denominator, preOutcomeRelease: undefined },
  }, 422);
  assert.match(incompletePair.error, /pre-outcome release pin for both candidates/);
  const unselectedHoldout = await postInference("comparison", { ...plan, holdoutEvidenceIds: plan.holdoutEvidenceIds.slice(0, 1) }, 422);
  assert.match(unselectedHoldout.error, /add only the selected holdout evidence/);
  const changed = structuredClone(score.inputs);
  changed.plan.numerator.release.snapshotSha256 = "0".repeat(64);
  await replay(changed, 422);
  const changedFreeze = structuredClone(score.inputs);
  changedFreeze.plan.numerator.preOutcomeRelease.snapshotSha256 = "0".repeat(64);
  assert.match((await replay(changedFreeze, 422)).error, /release snapshot fingerprint/);
  const saved = await write("held-out-comparisons", { id: randomUUID(), title: "Synthetic fraction transfer holdout", inputs: score.inputs });
  const measurementRoute = "measurement-validations";
  const measurementInput = fractionMeasurementReviewInput(candidate, fixture.holdout[0]);
  const measurementReview = await write(measurementRoute, measurementInput);
  const baselineReview = await write(measurementRoute, fractionMeasurementReviewInput(fixture.baseline, fixture.holdout[1]));
  const wrongReleaseReview = await write(measurementRoute, fractionMeasurementReviewInput(frozenCandidate, training[0]));
  assert.match((await write("research/findings", fixture.findingInput(saved, [wrongReleaseReview]), 422)).error,
    /exact evaluated release/);
  const oneClassroom = await postInference("comparison", {
    ...plan, holdoutEvidenceIds: plan.holdoutEvidenceIds.slice(0, 1),
    numerator: { ...plan.numerator, preOutcomeRelease: undefined }, denominator: { ...plan.denominator, preOutcomeRelease: undefined },
  });
  const oneClassroomSaved = await write("held-out-comparisons", {
    id: randomUUID(), title: "Synthetic single-classroom holdout", inputs: oneClassroom.inputs,
  });
  const wrongClassroomFinding = fixture.findingInput(oneClassroomSaved, [baselineReview]);
  assert.match((await write("research/findings", { ...wrongClassroomFinding,
    evidence: wrongClassroomFinding.evidence.filter(({ id }) => id !== fixture.holdout[1].id) }, 422)).error,
    /channel used to score a held-out outcome/);
  const findingInput = fixture.findingInput(saved, [measurementReview, baselineReview]);
  await write("research/findings", fixture.findingInput(saved, [measurementReview, measurementReview]), 400);
  await write("research/findings", { ...findingInput, evidence: findingInput.evidence.slice(1) }, 422);
  const finding = await write("research/findings", findingInput);
  assert.equal(finding.evaluationBasis.id, saved.id);
  const citations = finding.evaluationBasis.measurementValidations;
  assert.deepEqual(citations.map(({ id, version, channelLabel, status }) => ({ id, version, channelLabel, status })),
    [measurementReview, baselineReview].map(({ id, version, snapshot }) => ({
      id, version, channelLabel: snapshot.measurement.contextRowKey, status: "insufficient-evidence",
    })));
  const newerReview = await write(measurementRoute, {
    ...measurementInput, validationId: measurementReview.id, expectedVersion: measurementReview.version,
    findings: measurementInput.findings.map((entry) => entry.dimension === "criterion" ? { ...entry, status: "mismatch" } : entry),
  });
  assert.equal(newerReview.version, 2);
  assert.equal(newerReview.snapshot.status, "unsupported");
  assert.equal((await replay(finding.replayInputs)).matches, true);
  const reviewInput = fixture.reviewInput(finding.id);
  await write("research/revisions", { ...reviewInput, parent: { id: candidate.id, snapshotSha256: candidate.snapshotSha256 } }, 422);
  const review = await write("research/revisions", reviewInput);
  const decisionInput = fixture.decisionInput(review.id, saved.id);
  await write("research/revisions", { ...decisionInput, evaluationId: randomUUID() }, 409);
  const decided = await write("research/revisions", decisionInput);
  assert.equal(decided.decision.decision, "request-more-evidence");
  assert.equal(decided.decision.holdoutComparisonId, saved.id);
  assert.equal(decided.decision.activationId, null);
  assert.equal(decided.decision.releaseId, null);
  await write("research/revisions", decisionInput, 409);

  await fixture.seal(5);
  const successor = await fixture.publish(6, 0.25, "Later fraction proficiency specification");
  assert.equal(successor.previousReleaseId, candidate.id);
  async function rejectChangedRelease(release, expectedError) {
    const { id, snapshotSha256 } = release;
    const result = await postInference("comparison", {
      ...plan, numerator: { ...plan.numerator, release: { id, snapshotSha256 } },
    }, 422);
    assert.match(result.error, expectedError);
  }
  await rejectChangedRelease(successor, /changed the frozen structural model/);

  await fixture.seal(6);
  const { measurementModel: originalMeasurement, coverage, ...channel } = frozenCandidate.snapshot.gaussianMeasurements[0];
  const measurement = await write("measurement-models", { ...fixture.scope, revision: 7, label: "Changed fluency measurement",
    modelId: originalMeasurement.id, expectedRevision: originalMeasurement.revision,
    specification: { kind: "linear-gaussian", version: originalMeasurement.specificationVersion,
      channel: { ...channel, targetCoverage: coverage.target, variance: channel.variance * 2 } } });
  const changedMeasurement = await fixture.publishEvaluation(7, fixture.candidateModel, "Changed fraction measurement", {
    measurementModels: [{ id: measurement.id, revision: measurement.revision }, ...fixture.measurementModels.slice(1)],
  });
  await rejectChangedRelease(changedMeasurement, /changed the frozen measurement models/);

  await fixture.seal(7);
  const changedReleaseEvidence = await fixture.publishEvaluation(8, fixture.candidateModel, "Changed conditioning evidence", {
    structuralEvidenceIds: [training[0].id, ...plan.holdoutEvidenceIds],
  });
  await rejectChangedRelease(changedReleaseEvidence, /preserve the frozen conditioning evidence/);

  const { data: archive } = await read("held-out-comparisons", { id: saved.id });
  assert.deepEqual(archive.findings, [{ id: finding.id, questionSlug: question.slug }]);
  const { data: detail } = await read("research", { question: question.slug });
  assert.equal(detail.findings[0].evaluationBasis.id, saved.id);
  assert.deepEqual(detail.findings[0].evaluationBasis.measurementValidations, citations);
  assert.deepEqual(detail.revisions[0], decided);
  const replayInputs = { kind: "research-holdout-review", version: 1, reviewId: review.id, evaluationId: saved.id };
  const replayed = await replay(replayInputs);
  assert.equal(replayed.matches, true);
  assert.deepEqual(replayed.comparison, saved.snapshot);
  assert.deepEqual(replayed.decision, decided.decision);
  await replay({ ...replayInputs, evaluationId: randomUUID() }, 422);
  await replay({ ...finding.replayInputs, evaluationSha256: "0".repeat(64) }, 422);
  const report = await fetch(new URL(`/research?question=${question.slug}`, baseUrl), { signal: AbortSignal.timeout(20_000) });
  assert.equal(report.status, 200);
  const html = await report.text();
  assert.ok(html.includes(`id="finding-${finding.id}"`));
  assert.ok(html.includes(`id="revision-${review.id}"`));
  assert.ok(html.includes("Request more evidence"));
  console.log(`Fraction transfer research report: ${new URL(`/research?question=${question.slug}#finding-${finding.id}`, baseUrl)}`);
});

test("validates custodian attestations and rejects substituting an otherwise eligible classroom", async () => {
  const timing = JSON.parse(await readFile(new URL("./fixtures/fraction-study-attestation.json", import.meta.url), "utf8"));
  timing.attestation.approvedOutcomeKeys = [fractionCohorts[0].code];
  const fixture = await prepareFractionTransferFixture(write, [fractionCohorts[0]], timing);
  const { plan, holdout, training, baselineModel, candidateModel, frozenCandidate, measurementModels } = fixture;
  const original = await postInference("comparison", plan);
  assert.deepEqual(original.rows.map(({ evidenceId }) => evidenceId), [holdout[0].id]);
  const registration = frozenCandidate.snapshot.holdoutRegistration;
  assert.equal(registration.timing.attestation.reference, timing.attestation.reference);
  assert.equal(registration.timing.attestation.excludedForTimingCount, timing.attestation.excludedForTimingCount);
  assert.deepEqual(await replay(original.inputs), original);

  const holdoutEvidenceIds = [holdout[1].id];
  const trainingIds = training.map(({ id }) => id);
  const evidence = { structuralEvidenceIds: [...trainingIds, ...holdoutEvidenceIds] };
  await fixture.seal(5);
  const draft = { ...fixture.scope, revision: 6, title: "Invalid attested holdout registration",
    structuralModel: candidateModel, structuralEvidenceIds: trainingIds, measurementModels };
  const registrationInput = { forecastCutoff: plan.forecastCutoff, timing, outcomes: registration.outcomes };
  for (const [changes, diagnostic] of [
    [{ latestInputDate: timing.attestation.earliestDelayedDate }, /on or after the earliest delayed outcome/],
    [{ missingKeyCount: 1 }, /Resolve missing or duplicate keys/],
    [{ duplicateKeyCount: 1 }, /Resolve missing or duplicate keys/],
  ]) {
    const invalidTiming = { ...timing, attestation: { ...timing.attestation, ...changes } };
    const result = await write("releases", { ...draft, holdoutRegistration: { ...registrationInput, timing: invalidTiming } }, 422);
    assert.match(result.error, diagnostic);
  }
  const { rowKey, coverage } = holdout[1].observation;
  const changedRegistration = await write("releases", { ...draft,
    holdoutRegistration: { ...registrationInput, outcomes: [{ rowKey, coverage }] } }, 422);
  assert.match(changedRegistration.error, /attested cohort in its approved order/);

  const baseline = await fixture.publishEvaluation(6, baselineModel, "Alternate evaluation baseline", evidence);
  await fixture.seal(6);
  const candidate = await fixture.publishEvaluation(7, candidateModel, "Alternate evaluation candidate", evidence);
  const pin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
  const substituted = { ...plan, holdoutEvidenceIds,
    numerator: { ...plan.numerator, release: pin(candidate) },
    denominator: { ...plan.denominator, release: pin(baseline) } };
  assert.match((await postInference("comparison", substituted, 422)).error, /registered holdout cohort/);
  const unregistered = await postInference("comparison", {
    ...substituted, numerator: { ...substituted.numerator, preOutcomeRelease: undefined },
    denominator: { ...substituted.denominator, preOutcomeRelease: undefined },
  });
  assert.equal(unregistered.evaluatedRowCount, 1);
});

test("validates exact released fraction measurement channels and keeps classroom reviews separate", async () => {
  const fixture = await prepareFractionTransferFixture(write);
  const { candidate, holdout, scope, transfer } = fixture;
  const [first, second] = holdout.map((record) => candidate.snapshot.gaussianMeasurements.find((channel) =>
    channel.observationTarget.entityId === transfer.entityId && channel.contextRowKey === record.observation.rowKey));
  const route = "measurement-validations";
  const firstInput = fractionMeasurementReviewInput(candidate, holdout[0]);
  const secondInput = fractionMeasurementReviewInput(candidate, holdout[1]);
  assert.match((await write(route, { ...firstInput, measurementModel: undefined, observationEntityId: transfer.entityId }, 422)).error,
    /single observation channel/);
  await write(route, { ...firstInput, observationEntityId: transfer.entityId }, 400);
  assert.match((await write(route, { ...firstInput, proxyEvidenceIds: holdout.map(({ id }) => id) }, 422)).error,
    /match its observation channel/);

  // An existing newer measurement revision is still unavailable to this immutable release.
  await fixture.seal(5);
  const { measurementModel, coverage, ...channel } = first;
  const newer = await write("measurement-models", { ...scope, revision: 6, label: "Later fraction transfer measurement",
    modelId: measurementModel.id, expectedRevision: measurementModel.revision,
    specification: { kind: "linear-gaussian", version: measurementModel.specificationVersion,
      channel: { ...channel, targetCoverage: coverage.target, variance: channel.variance * 2 } } });
  assert.match((await write(route, { ...firstInput, measurementModel: { id: newer.id, revision: newer.revision } }, 422)).error,
    /exact Gaussian measurement model revision from the pinned release/);

  const firstReview = await write(route, firstInput);
  const secondReview = await write(route, secondInput);
  assert.notEqual(firstReview.id, secondReview.id);
  assert.equal(firstReview.snapshot.status, "insufficient-evidence");
  for (const [index, validation] of [firstReview, secondReview].entries()) {
    const measurement = [first, second][index];
    assert.deepEqual(validation.snapshot.measurement.source.measurementModel, measurement.measurementModel);
    assert.deepEqual(validation.snapshot.proxyEvidence, [holdout[index]]);
  }
  await write(route, firstInput, 409);

  const successor = { validationId: firstReview.id, expectedVersion: firstReview.version };
  assert.match((await write(route, { ...secondInput, ...successor }, 422)).error, /same released measurement/);
  const revised = await write(route, { ...firstInput, ...successor, conclusion: "Retain the reviewed classroom binding." });
  assert.equal(revised.version, 2);
  assert.deepEqual((await read(`${route}/${firstReview.id}`, { version: 1 })).data, firstReview);
  const { data: { validations } } = await read(route, { releaseId: candidate.id, use: firstInput.intendedUse.slug });
  assert.deepEqual(validations.sort((left, right) => left.id.localeCompare(right.id)),
    [revised, secondReview].sort((left, right) => left.id.localeCompare(right.id)));
});

test("compiles and evaluates versioned education measurements independently and traces their scoped evidence", async () => {
  const domain = await write("domains", { slug: `fraction-strategy-${randomUUID()}`, name: "Fraction strategy assessment" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "strategy", name: "Fraction strategy" });
  async function define(entityKind, label) {
    const { entityId, definitionId, revision } = await write("definitions", { domainId: domain.id, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  }
  const problem = await define("problem", "Explain equivalent fractions");
  const target = await define("observed_variable", "Fraction strategy proficiency index");
  const strategy = await define("observed_variable", "Observed strategy rubric");
  const fluency = await define("observed_variable", "Observed fluency index");
  const population = await define("population", "Simulated fraction learners");
  const claim = await write("claims", { domainId: domain.id, status: "hypothesized",
    proposition: "Proficiency informs the strategy rubric and fluency index.", scope: "Synthetic assessment only.",
    participants: [{ entityId: problem.entityId, role: "problem" }] });
  await write("membership", { frameworkId: framework.id, expectedRevision: 1,
    definitions: [problem, target, strategy, fluency, population].map((reference) => ({ ...reference, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
  const scope = { domain: domain.slug, framework: framework.slug, revision: 2 };
  const coverage = { population, geography: { namespace: "fixture", code: "district" }, temporalResolution: "annual",
    referencePeriod: { start: "2025-01-01", end: "2025-12-31" } };
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-fraction-strategy-assessment.json", import.meta.url), "utf8"));
  const rowKey = "fixture-cohort";
  const datasetInput = { ...example, domain: domain.slug, metadata: { ...example.metadata,
    observationCoverage: example.transformations.map(({ slug }) => ({ rowKey, transformationSlug: slug, coverage })),
  } };
  const dataset = await write("datasets", datasetInput);
  async function promote(target, transformationSlug, datasetVersion = dataset.version) {
    const { records: [record] } = await write("dataset-evidence", {
      target, transformationSlug, datasetId: dataset.datasetId, datasetVersion, rowKeys: [rowKey],
    });
    return record;
  }
  const ordinalEvidence = await promote(strategy, "strategy");
  const gaussianEvidence = await promote(fluency, "fluency");
  const ordinalInput = { ...scope, label: "Ordinal strategy rubric", specification: { kind: "ordinal-probit", version: 1, channel: {
    target, observationTarget: strategy, unit: "rubric-code", targetCoverage: coverage, thresholds: [-1, 1],
    categories: [{ code: 30, label: "Unexplained" }, { code: 10, label: "Procedural" }, { code: 20, label: "Conceptual" }],
    assumptions: "Synthetic standard normal response error on the latent rubric scale.",
  } } };
  const gaussianInput = { ...scope, label: "Gaussian fluency index", specification: { kind: "linear-gaussian", version: 1, channel: {
    target, observationTarget: fluency, unit: "index", targetCoverage: coverage, intercept: 1, loading: 2,
    variance: 4, assumptions: "Synthetic independent measurement error in squared index units.",
  } } };
  const ordinal = await write("measurement-models", ordinalInput);
  const gaussian = await write("measurement-models", gaussianInput);
  const compilePath = (model) => `measurement-models/${model.id}/compile`;
  const pin = ({ id, revision }) => ({ id, revision });
  const { data: ordinalCompiled } = await read(compilePath(ordinal), { revision: ordinal.revision });
  const { data: gaussianCompiled } = await read(compilePath(gaussian), { revision: gaussian.revision });
  for (const [compiled, model, record] of [[ordinalCompiled, ordinal, ordinalEvidence], [gaussianCompiled, gaussian, gaussianEvidence]]) {
    assert.equal(compiled.irVersion, 1);
    assert.equal(compiled.kind, model.specification.kind);
    assert.equal(compiled.model.domainId, domain.id);
    assert.deepEqual(compiled.model.source, { measurementModel: { ...pin(model), specificationVersion: 1 },
      specificationPointer: "/specification/channel" });
    assert.deepEqual(compiled.model.channel.target, target);
    assert.deepEqual(compiled.model.channel.observationTarget, record.target);
    assert.deepEqual(compiled.model.channel.coverage.target, record.observation.coverage);
    assert.deepEqual((await read(`measurement-models/${model.id}`, { revision: model.revision })).data, model);
  }
  assert.deepEqual(ordinalCompiled.model.categories, [
    { code: 30, label: "Unexplained", lower: null, upper: -1 }, { code: 10, label: "Procedural", lower: -1, upper: 1 },
    { code: 20, label: "Conceptual", lower: 1, upper: null },
  ]);
  assert.deepEqual(ordinalCompiled.model.error, { kind: "normal", variance: 1 });
  assert.deepEqual(gaussianCompiled.model.error, { kind: "normal", variance: 4 });
  assert.deepEqual([gaussianCompiled.model.channel.intercept, gaussianCompiled.model.channel.loading], [1, 2]);
  await read(compilePath(ordinal), null, 400);
  await read(compilePath(ordinal), { revision: "1.5" }, 400);
  await read(compilePath(ordinal), { revision: 99 }, 404);
  async function evaluate(model, inputs, status = 200) {
    const url = new URL(`/api/knowledge/measurement-models/${model.id}/likelihood`, baseUrl);
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(inputs), signal: AbortSignal.timeout(20_000) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const ordinalInputs = { revision: ordinal.revision, evidenceId: ordinalEvidence.id, targetValue: 0, targetVariance: 3 };
  const ordinalRun = await evaluate(ordinal, ordinalInputs);
  assert.deepEqual(ordinalRun.measurementModel, ordinal);
  assert.deepEqual(ordinalRun.evidence, ordinalEvidence);
  assert.deepEqual(ordinalRun.evidence.target, strategy);
  assert.deepEqual(ordinalRun.evidence.observation.coverage, coverage);
  assert.equal(ordinalRun.coverageStatus, "matched");
  assert.deepEqual(ordinalRun.response, { category: { code: 20, label: "Conceptual" }, lower: 1, upper: null });
  const { propagatedTargetVariance, predictiveVariance, ...ordinalUncertainty } = ordinalRun.uncertainty;
  assert.deepEqual(ordinalUncertainty, { scale: { kind: "latent-ordinal-response" }, targetDistribution: "gaussian",
    targetVariance: 3, measurementVariance: 1 });
  assertReferenceNumbers([propagatedTargetVariance, predictiveVariance], [3, 4]);
  assert.equal(ordinalRun.likelihood.kind, "log-probability");
  assertReferenceNumbers([ordinalRun.likelihood.value, ordinalRun.predictiveScore.value],
    [Math.log(0.15865525393145707), Math.log(0.3085375387259869)]);
  const gaussianInputs = { revision: gaussian.revision, evidenceId: gaussianEvidence.id, targetValue: 2, targetVariance: 4 };
  const gaussianRun = await evaluate(gaussian, gaussianInputs);
  assert.deepEqual(gaussianRun.uncertainty, { scale: { kind: "observed-response", unit: "index" }, targetDistribution: "gaussian",
    targetVariance: 4, measurementVariance: 4, propagatedTargetVariance: 16, predictiveVariance: 20 });
  assert.equal(gaussianRun.likelihood.kind, "log-density");
  assertReferenceNumbers([gaussianRun.likelihood.value, gaussianRun.predictiveScore.value],
    [4, 20].map((variance) => -0.5 * (Math.log(2 * Math.PI * variance) + 1 / variance)));
  const fixed = await evaluate(gaussian, { ...gaussianInputs, targetVariance: undefined });
  assert.deepEqual(fixed.predictiveScore, fixed.likelihood);
  assert.equal(fixed.uncertainty.propagatedTargetVariance, 0);
  await evaluate(ordinal, { ...ordinalInputs, revision: undefined }, 400);
  await evaluate(ordinal, { ...ordinalInputs, evidenceId: gaussianEvidence.id }, 422);
  await evaluate(ordinal, { ...ordinalInputs, targetVariance: -1 }, 400);

  const changedCoverage = { ...coverage, geography: { ...coverage.geography, code: "other" } };
  const newerDataset = await write("datasets", { ...datasetInput, expectedVersion: 1, sourceText: '["fixture-cohort",10,6]\n',
    metadata: { ...datasetInput.metadata, observationCoverage: [{ rowKey, transformationSlug: "strategy", coverage: changedCoverage }] } });
  const wrongScope = await promote(strategy, "strategy", newerDataset.version);
  await evaluate(ordinal, { ...ordinalInputs, evidenceId: wrongScope.id }, 422);
  const revised = await write("measurement-models", { ...ordinalInput, modelId: ordinal.id, expectedRevision: ordinal.revision,
    specification: { ...ordinalInput.specification, channel: { ...ordinalInput.specification.channel, thresholds: [-1, 2] } } });
  const { data: revisedCompiled } = await read(compilePath(revised), { revision: revised.revision });
  assert.equal(revisedCompiled.model.source.measurementModel.revision, revised.revision);
  assert.equal(revisedCompiled.model.categories.at(-1).lower, 2);
  assert.deepEqual((await read(compilePath(ordinal), { revision: ordinal.revision })).data, ordinalCompiled);
  const updated = await evaluate(ordinal, { ...ordinalInputs, revision: revised.revision });
  assert.ok(updated.likelihood.value < ordinalRun.likelihood.value);
  assert.deepEqual(await evaluate(ordinal, ordinalRun.inputs), ordinalRun);

  const { data: archived } = await read("datasets", { domain: dataset.domain, slug: dataset.slug, version: dataset.version });
  const [cell] = ordinalRun.evidence.sourceCells;
  assert.deepEqual(ordinalRun.evidence.observation, archived.derivedObservations.find(({ transformationSlug }) => transformationSlug === "strategy"));
  assert.deepEqual(ordinalRun.evidence.transformation, archived.transformations[0]);
  assert.equal(ordinalRun.evidence.dataset.sourceSha256, archived.sourceSha256);
  assert.equal(ordinalRun.evidence.dataset.id, archived.datasetId);
  assert.equal(ordinalRun.evidence.dataset.version, archived.version);
  assert.deepEqual(cell, archived.rawObservations.find(({ columnKey }) => columnKey === "strategy"));
  assert.equal(JSON.parse(archived.sourceText.split("\n")[cell.sourceLine - 1])[cell.sourceColumn - 1], Number(cell.rawValue));

  const { referencePeriod, ...contractScope } = coverage;
  const structural = await write("structural-models", { ...scope, label: "Fixture proficiency prior", specification: {
    kind: "linear-gaussian", assumptions: "Separate Gaussian proficiency prior for release conditioning.",
    equations: [{ variable: target, intercept: 0, noiseVariance: 3, parents: [], contract: { ...contractScope, unit: "index" }, referencePeriod }],
  } });
  const candidate = { ...scope, title: "Versioned education measurements", structuralModel: pin(structural),
    measurementModels: [pin(ordinal), pin(gaussian)], structuralEvidenceIds: [ordinalEvidence.id, gaussianEvidence.id] };
  const unscopedDataset = await write("datasets", { ...datasetInput, slug: "unscoped-assessment",
    metadata: { ...datasetInput.metadata, observationCoverage: undefined } });
  const { records: [unscopedEvidence] } = await write("dataset-evidence", { target: strategy, transformationSlug: "strategy",
    datasetId: unscopedDataset.datasetId, datasetVersion: unscopedDataset.version, rowKeys: [rowKey] });
  assert.match((await evaluate(ordinal, { ...ordinalInputs, evidenceId: unscopedEvidence.id }, 422)).error, /complete observation coverage/);
  const unscopedModel = await write("measurement-models", { ...ordinalInput, specification: { ...ordinalInput.specification,
    channel: { ...ordinalInput.specification.channel, targetCoverage: undefined } } });
  assert.match((await evaluate(unscopedModel, ordinalInputs, 422)).error, /declared target coverage/);
  const exception = await write("measurement-models", { ...ordinalInput, specification: { ...ordinalInput.specification,
    channel: { ...ordinalInput.specification.channel, unverifiedCoverage: { evidenceIds: [unscopedEvidence.id],
      source: "Fixture", rationale: "Exercise a historical coverage exception." } } } });
  for (const path of ["releases/validate", "releases"]) {
    assert.match((await write(path, { ...candidate, measurementModels: [pin(exception), pin(gaussian)],
      structuralEvidenceIds: [unscopedEvidence.id] }, 422)).error, /complete observation coverage/);
    assert.match((await write(path, { ...candidate, measurementModels: undefined, structuralEvidenceIds: [gaussianEvidence.id],
      gaussianMeasurement: { ...gaussianInput.specification.channel, targetCoverage: undefined } }, 422)).error, /exact measurement model revision/);
    await write(path, { ...candidate, measurementModels: [{ id: ordinal.id }, pin(gaussian)] }, 400);
  }
  const released = await write("releases", candidate);
  const path = `releases/${released.id}/inference`;
  const { data: ordinalConditioned } = await read(path, { evidenceId: ordinalEvidence.id });
  assertReferenceNumbers([ordinalConditioned.evidenceScore.value], [ordinalRun.predictiveScore.value]);
  const selection = [["evidenceId", ordinalEvidence.id], ["evidenceId", gaussianEvidence.id]];
  const { data: mixed } = await read(path, selection);
  assert.equal(mixed.evidenceScore.kind, "log-mixed-density");
  const recorded = await recordedConditioning(path, selection, mixed, "approximate");
  assert.match((await postInference("execution/replay?diagnostic=gaussian-omission-v1&variableId=unused",
    recorded.request, 422)).error, /available for linear-Gaussian conditioning/);
  assert.deepEqual(recorded.bindings.map(({ measurement }) => measurement.measurementModel),
    [ordinalCompiled, gaussianCompiled].map(({ model }) => model.source.measurementModel));
  for (const [index, record] of [ordinalEvidence, gaussianEvidence].entries()) {
    const { pin } = recorded.bindings[index];
    assert.deepEqual(pin.target, record.target);
    assert.deepEqual(pin.observation.coverage, coverage);
    assert.equal(pin.observation.transformationSlug, record.transformation.slug);
    assert.equal(pin.observation.transformationVersion, record.transformation.version);
    assert.deepEqual(pin.dataset, { id: dataset.datasetId, version: dataset.version, sourceSha256: dataset.sourceSha256 });
  }
});

function ordinalTracePath(variableId) {
  return `execution/replay?diagnostic=ordinal-response-v1&variableId=${encodeURIComponent(variableId)}`;
}

async function verifyOrdinalResponseTrace(run, variableId, records, { mass, mean, variance, tolerance }) {
  const path = ordinalTracePath(variableId);
  const replayed = await postInference(path, run.request);
  const { trace, ...execution } = replayed;
  assert.deepEqual(execution, run);
  assert.equal(trace.kind, "ordinal-response");
  assert.equal(trace.version, 1);
  assert.equal(trace.outcome.variableId, variableId);
  closeTo(trace.outcome.prior.mean, 0);
  closeTo(trace.outcome.prior.variance, 3);
  closeTo(trace.outcome.posterior.mean, mean);
  closeTo(trace.outcome.posterior.variance, variance);
  closeTo(trace.score.probability, mass);
  closeTo(trace.score.value, Math.log(mass));
  const responses = run.output.responses ?? [run.output.response];
  assert.deepEqual(trace.responses.map(({ pin, measurement, variableIds, category, lower, upper, transformation, sourceCells }) =>
    ({ pin, measurement, variableIds, category, lower, upper, transformation, sourceCells })),
  records.map(({ transformation, sourceCells }, row) => {
    const { category, lower, upper } = responses[row];
    return { ...run.bindings[row], category, lower, upper, transformation, sourceCells };
  }));
  for (const change of [
    (input) => { input.release.snapshotSha256 = "0".repeat(64); },
    (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
    (input) => { input.evidence.at(-1).observation.value += 1; },
  ]) {
    const altered = structuredClone(run.request);
    change(altered);
    await postInference(path, altered, 422);
  }
  return replayed;

  function closeTo(actual, expected) {
    assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`);
  }
}

test("compiles and replays single and joint ordinal survey responses with pinned thresholds", async (t) => {
  const domain = await write("domains", { slug: `ordinal-${randomUUID()}`, name: "Housing confidence survey" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "survey", name: "Survey responses" });
  const define = async (entityKind, label, description = label) => {
    const { entityId, definitionId, revision } = await write("definitions", { domainId: domain.id, entityKind, label, description });
    return { entityId, definitionId, revision };
  };
  const problem = await define("problem", "Housing payment uncertainty");
  const target = await define("construct", "Latent confidence in paying rent");
  const observationTarget = await define("observed_variable", "Reported rent confidence",
    "How confident are you that you can pay next month's rent? 30 = Not confident; 10 = Somewhat confident; 20 = Very confident.");
  const population = await define("population", "Survey participants");
  const coverage = annualFixtureCoverage(population);
  const claim = await write("claims", {
    domainId: domain.id, status: "hypothesized", proposition: "Higher latent confidence makes higher survey categories more probable.",
    scope: "Synthetic survey examples.", participants: [{ entityId: problem.entityId, role: "problem" }],
  });
  const membership = {
    frameworkId: framework.id, expectedRevision: 1,
    definitions: [problem, target, observationTarget, population].map((reference) => ({ ...reference, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [],
  };
  await write("membership", membership);
  const scope = { domain: domain.slug, framework: framework.slug, revision: 2 };
  const categories = [
    { code: 30, label: "Not confident" }, { code: 10, label: "Somewhat confident" }, { code: 20, label: "Very confident" },
  ];
  const channel = { target, observationTarget, unit: "survey-response-code", categories, thresholds: [-2, 2],
    assumptions: "Responses threshold a latent confidence signal plus independent standard normal error." };
  const modelInput = { ...scope, label: "Confidence survey measurement", specification: { kind: "ordinal-probit", version: 1,
    channel: { ...channel, targetCoverage: coverage } } };
  await write("measurement-models", {
    ...modelInput, specification: { ...modelInput.specification, channel: { ...channel, thresholds: [2, -2] } },
  }, 400);
  const measurement = await write("measurement-models", modelInput);
  assert.deepEqual(measurement.specification.channel, { ...channel, coverage: { version: 1, target: coverage }, intercept: 0, loading: 1 });
  const structural = await write("structural-models", {
    ...scope, label: "Latent rent confidence", specification: {
      kind: "linear-gaussian", assumptions: "Illustrative Gaussian prior on a latent confidence scale.",
      equations: [scopedEquation({ variable: target, intercept: 0, noiseVariance: 3, parents: [] }, coverage)],
    },
  });
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-housing-confidence-ordinal-survey.json", import.meta.url), "utf8"));
  const sourceText = example.sourceText + '["unknown",99]\n["example-high-repeat",20]\n';
  const datasetInput = { ...example, domain: domain.slug, sourceText, metadata: { ...example.metadata,
    observationCoverage: sourceText.trim().split("\n").map((line) => ({ rowKey: JSON.parse(line)[0], transformationSlug: "confidence-item", coverage })),
  } };
  const dataset = await write("datasets", datasetInput);
  const evidenceInput = { datasetId: dataset.datasetId, datasetVersion: 1, target: observationTarget, transformationSlug: "confidence-item" };
  await write("dataset-evidence", { ...evidenceInput, rowKeys: ["example-missing"] }, 422);
  const { records } = await write("dataset-evidence", {
    ...evidenceInput, rowKeys: ["example-low", "example-middle", "example-high", "unknown", "example-high-repeat"],
  });
  const datasetRevision = await write("datasets", { ...datasetInput, expectedVersion: 1 });
  const { records: [revisedRow] } = await write("dataset-evidence", {
    ...evidenceInput, datasetVersion: datasetRevision.version, rowKeys: ["example-high"],
  });
  const pin = ({ id, revision }) => ({ id, revision });
  const candidate = { ...scope, title: "Ordered survey responses", structuralModel: pin(structural),
    measurementModels: [pin(measurement)], structuralEvidenceIds: [records[0], records[1], records[2], records[4], revisedRow]
      .map(({ id }) => id) };
  await write("releases/validate", { ...candidate, structuralEvidenceIds: [records[3].id] }, 422);
  await write("releases/validate", candidate, 200);
  const publication = await write("releases", candidate);
  const path = `releases/${publication.id}`;
  const { data: compiled } = await read(`${path}/compile`);
  const source = { releaseId: publication.id, snapshotPointer: "/ordinalMeasurement",
    measurementModel: { ...pin(measurement), specificationVersion: 1 } };
  assert.deepEqual(compiled.ordinalMeasurement, { ...measurement.specification.channel, source });
  await read(`${path}/inference`, { evidenceId: records[3].id }, 422);
  await read(`${path}/inference`, [["evidenceId", records[0].id], ["evidenceId", records[3].id]], 422);
  await read(`${path}/inference`, [["evidenceId", records[2].id], ["evidenceId", revisedRow.id]], 400);

  // A prior variance of 3 and a unit residual give standardized thresholds of -1 and 1.
  const tail = 0.15865525393145707;
  const central = 1 - 2 * tail;
  const density = Math.exp(-0.5) / Math.sqrt(2 * Math.PI);
  const tailShift = density / tail;
  const moments = [
    [-1.5 * tailShift, 3 + 2.25 * (tailShift - tailShift ** 2)],
    [0, 3 - 2.25 * (2 * density / central)],
    [1.5 * tailShift, 3 + 2.25 * (tailShift - tailShift ** 2)],
  ];
  const runs = [];
  for (const [index, record] of records.slice(0, 3).entries()) {
    const query = [["evidenceId", record.id]];
    const { data: result } = await read(`${path}/inference`, query);
    assert.equal(result.posterior.kind, "ordinal-conditioned-moments");
    assert.deepEqual(result.response.category, categories[index]);
    assert.equal(result.evidenceScore.kind, "log-probability");
    assert.ok(Math.abs(Math.exp(result.evidenceScore.value) - (index === 1 ? central : tail)) < 1e-10);
    const [mean, variance] = moments[index];
    assert.ok(Math.abs(result.posterior.mean[0] - mean) < 1e-10);
    assert.ok(Math.abs(result.posterior.covariance[0][0] - variance) < 1e-10);
    const run = await recordedConditioning(`${path}/inference`, query, result, "approximate");
    assert.equal(run.request.ir.kind, "ordinal-probit");
    assert.equal(run.request.identity.method.kind, "ordinal-probit-interval");
    assert.deepEqual(run.bindings[0].measurement, source);
    runs.push(run);
  }
  // Reference integrals use composite Simpson quadrature of the product of both category likelihoods.
  const jointCases = [
    { inputs: [records[0], records[2]], codes: [30, 20], mass: 0.00020645337297278322, mean: 0, variance: 0.4797047449376366 },
    { inputs: [records[1], records[2]], codes: [10, 20], mass: 0.06799184983820204, mean: 1.5723381546890203, variance: 0.6455907808884009 },
    { inputs: [records[2], records[4]], codes: [20, 20], mass: 0.09045695072006045, mean: 2.8306272213671213, variance: 0.9234386179898961 },
  ];
  const jointRuns = [];
  for (const { inputs, codes, mass, mean, variance } of jointCases) {
    const query = inputs.map(({ id }) => ["evidenceId", id]);
    const { data: result } = await read(`${path}/inference`, query);
    assert.deepEqual(result.responses.map(({ category }) => category.code), codes);
    assert.ok(Math.abs(Math.exp(result.evidenceScore.value) - mass) < 1e-9);
    assert.ok(Math.abs(result.posterior.mean[0] - mean) < 1e-8);
    assert.ok(Math.abs(result.posterior.covariance[0][0] - variance) < 1e-8);
    const run = await recordedConditioning(`${path}/inference`, query, result, "approximate");
    assert.equal(run.request.identity.method.kind, "ordinal-probit-joint");
    assert.deepEqual(run.bindings.map(({ measurement }) => measurement), [source, source]);
    const { data: reversed } = await read(`${path}/inference`, [...query].reverse());
    assert.deepEqual(reversed.posterior, result.posterior);
    assert.deepEqual(reversed.evidenceScore, result.evidenceScore);
    assert.deepEqual(reversed.responses, [...result.responses].reverse());
    jointRuns.push(run);
  }
  const singleTrace = await verifyOrdinalResponseTrace(runs[1], target.entityId, [records[1]], {
    mass: central, mean: moments[1][0], variance: moments[1][1], tolerance: 1e-10,
  });
  assert.deepEqual(singleTrace.trace.responses[0].channel, {
    intercept: 0, loading: 1, errorVariance: 1, assumptions: compiled.ordinalMeasurement.assumptions,
  });
  assert.deepEqual(singleTrace.trace.outcome.equation, {
    releaseId: publication.id, snapshotPointer: "/structuralModel/specification/equations/0",
  });
  assert.deepEqual(singleTrace.trace.responses.map(({ lower, upper }) => [lower, upper]), [[-2, 2]]);
  const { inputs: jointInputs, mass: jointMass, mean: jointMean, variance: jointVariance } = jointCases[1];
  const jointTrace = await verifyOrdinalResponseTrace(jointRuns[1], target.entityId, jointInputs, {
    mass: jointMass, mean: jointMean, variance: jointVariance, tolerance: 1e-8,
  });
  await postInference(ordinalTracePath(observationTarget.entityId), runs[1].request, 422);
  const revised = await write("measurement-models", { ...modelInput, modelId: measurement.id, expectedRevision: 1,
    specification: { ...modelInput.specification, channel: { ...modelInput.specification.channel, thresholds: [-1, 1] } } });
  assert.equal(revised.revision, 2);
  await write("membership", { ...membership, expectedRevision: 2 });
  const successor = await write("releases", { ...candidate, revision: 3, measurementModels: [pin(revised)] });
  const { data: updated } = await read(`releases/${successor.id}/inference`, { evidenceId: records[1].id });
  assert.notEqual(updated.evidenceScore.value, runs[1].output.evidenceScore.value);
  assert.deepEqual(await replay(runs[1].request, 200, "execution"), runs[1]);
  assert.deepEqual(await replay(jointRuns[1].request, 200, "execution"), jointRuns[1]);
  assert.equal(successor.previousReleaseId, publication.id);
  for (const trace of [singleTrace, jointTrace]) {
    assert.deepEqual(await postInference(ordinalTracePath(target.entityId), trace.request), trace);
  }
  assert.deepEqual((await read(`${path}/compile`)).data, compiled);
  t.diagnostic(`Standalone ordinal trace fixture ${JSON.stringify({ ...scope, releaseId: publication.id,
    version: publication.version, title: publication.title, outcome: target.entityId, evidence: [records[1].id] })}`);
});

test("conditions and replays multiple ordinal channels with correlated survey targets", async (t) => {
  const domain = await write("domains", { slug: `ordinal-channels-${randomUUID()}`, name: "Housing survey items" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "survey", name: "Survey responses" });
  const define = async (entityKind, label) => {
    const { entityId, definitionId, revision } = await write("definitions", { domainId: domain.id, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  };
  const problem = await define("problem", "Housing uncertainty");
  const rent = await define("construct", "Rent confidence");
  const repairs = await define("construct", "Repair confidence");
  const utilities = await define("construct", "Utility payment confidence");
  const rentItem = await define("observed_variable", "Reported rent confidence");
  const repairItem = await define("observed_variable", "Reported repair confidence");
  const utilityItem = await define("observed_variable", "Reported utility payment confidence");
  const population = await define("population", "Survey participants");
  const coverage = annualFixtureCoverage(population);
  const claim = await write("claims", { domainId: domain.id, status: "hypothesized",
    proposition: "Housing confidence is correlated across expenses.", scope: "Synthetic examples.",
    participants: [{ entityId: problem.entityId, role: "problem" }] });
  const membership = { frameworkId: framework.id, expectedRevision: 1,
    definitions: [problem, rent, repairs, utilities, rentItem, repairItem, utilityItem, population].map((reference) => ({ ...reference, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] };
  await write("membership", membership);
  const scope = { domain: domain.slug, framework: framework.slug, revision: 2 };
  const structural = await write("structural-models", { ...scope, label: "Housing confidence prior",
    specification: { kind: "linear-gaussian", assumptions: "Correlated latent confidence with equal marginal variances.",
      equations: [
        { variable: rent, intercept: 0, noiseVariance: 3, parents: [] },
        { variable: repairs, intercept: 0, noiseVariance: 2.25, parents: [{ entityId: rent.entityId, coefficient: 0.5 }] },
        { variable: utilities, intercept: 0, noiseVariance: 2, parents: [rent, repairs]
          .map(({ entityId }) => ({ entityId, coefficient: 1 / 3 })) },
      ].map((equation) => scopedEquation(equation, coverage)) } });
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-housing-confidence-ordinal-survey.json", import.meta.url), "utf8"));
  const [rentColumn] = example.metadata.columns;
  const [rentTransform] = example.transformations;
  const repairTransform = { ...rentTransform, slug: "repairs", column: "repairs" };
  const utilityTransform = { ...rentTransform, slug: "utilities", column: "utilities" };
  const dataset = await write("datasets", { ...example, domain: domain.slug, sourceText: '["one-row",20,7,9]\n',
    metadata: { ...example.metadata, columns: [rentColumn, { ...rentColumn, key: "repairs", label: "Repair confidence item",
      coding: "2 = Unconfident; 7 = Confident." }, { ...rentColumn, key: "utilities", label: "Utility confidence item",
      coding: "4 = Unconfident; 9 = Confident." }], observationCoverage: [rentTransform, repairTransform, utilityTransform]
      .map(({ slug }) => ({ rowKey: "one-row", transformationSlug: slug, coverage })) }, transformations: [rentTransform, repairTransform, utilityTransform] });
  const promote = async (target, transformationSlug) => (await write("dataset-evidence", {
    datasetId: dataset.datasetId, datasetVersion: 1, target, transformationSlug, rowKeys: ["one-row"],
  })).records[0];
  const rentEvidence = await promote(rentItem, rentTransform.slug);
  const repairEvidence = await promote(repairItem, repairTransform.slug);
  const utilityEvidence = await promote(utilityItem, utilityTransform.slug);
  const channel = (target, observationTarget, low, high, label) => ({
    ...scope, label, specification: { kind: "ordinal-probit", version: 1, channel: {
      target, observationTarget, targetCoverage: coverage, unit: rentColumn.unit, categories: [{ code: low, label: "Unconfident" }, { code: high, label: "Confident" }],
      thresholds: [0], assumptions: "Responses share the modeled latent variables and have independent standard normal errors.",
    } },
  });
  const rentInput = channel(rent, rentItem, 30, 20, "Rent item");
  const repairInput = channel(repairs, repairItem, 2, 7, "Repair item");
  const rentMeasurement = await write("measurement-models", rentInput);
  const repairMeasurement = await write("measurement-models", repairInput);
  const utilityMeasurement = await write("measurement-models", channel(utilities, utilityItem, 4, 9, "Utility item"));
  const ambiguous = await write("measurement-models", rentInput);
  const pin = ({ id, revision }) => ({ id, revision });
  const candidate = { ...scope, title: "Two survey items", structuralModel: pin(structural),
    measurementModels: [pin(rentMeasurement), pin(repairMeasurement)], structuralEvidenceIds: [rentEvidence.id, repairEvidence.id] };
  const error = await write("releases/validate", { ...candidate, measurementModels: [pin(rentMeasurement), pin(ambiguous)] }, 422);
  assert.match(error.error, /more than one ordinal measurement channel/);
  await write("releases/validate", candidate, 200);
  const release = await write("releases", candidate);
  const path = `releases/${release.id}`;
  const { data: compiled } = await read(`${path}/compile`);
  const sources = compiled.ordinalMeasurements.map(({ source }) => source);
  assert.deepEqual(sources.map(({ measurementModel, snapshotPointer }) => [measurementModel, snapshotPointer]),
    candidate.measurementModels.map((model, index) => [{ ...model, specificationVersion: 1 }, `/ordinalMeasurements/${index}`]));
  const query = [["evidenceId", repairEvidence.id], ["evidenceId", rentEvidence.id]];
  const { data: result } = await read(`${path}/inference`, query);
  // The unit observation errors give response variances of 4 and correlation 1.5 / 4.
  const correlation = 1.5 / 4;
  const mass = 0.25 + Math.asin(correlation) / (2 * Math.PI);
  const mean = 2.25 / (2 * Math.sqrt(2 * Math.PI) * mass);
  assert.ok(Math.abs(Math.exp(result.evidenceScore.value) - mass) < 1e-8);
  const indices = [rent, repairs].map(({ entityId }) => result.posterior.entityIds.indexOf(entityId));
  for (const index of indices) assert.ok(Math.abs(result.posterior.mean[index] - mean) < 1e-8);
  const marginalMean = (1 + correlation) / (2 * Math.sqrt(2 * Math.PI) * mass);
  const correction = Math.sqrt(1 - correlation ** 2) / (2 * Math.PI * mass);
  const diagonalChange = correlation * correction - marginalMean ** 2;
  const crossChange = correction - marginalMean ** 2;
  const own = (1.5 - 0.75 * correlation) / (1 - correlation ** 2);
  const other = (0.75 - 1.5 * correlation) / (1 - correlation ** 2);
  const variance = 3 + (own ** 2 + other ** 2) * diagonalChange + 2 * own * other * crossChange;
  const covariance = 1.5 + 2 * own * other * diagonalChange + (own ** 2 + other ** 2) * crossChange;
  for (const row of indices) {
    for (const column of indices) {
      assert.ok(Math.abs(result.posterior.covariance[row][column] - (row === column ? variance : covariance)) < 1e-8);
    }
  }
  assert.deepEqual(result.responses.map(({ category, measurement }) => [category.code, measurement]), [[7, sources[1]], [20, sources[0]]]);
  const run = await recordedConditioning(`${path}/inference`, query, result, "approximate");
  assert.equal(run.request.identity.method.kind, "ordinal-probit-channels");
  assert.deepEqual(run.bindings.map(({ measurement }) => measurement), [...sources].reverse());
  const correlatedTrace = await verifyOrdinalResponseTrace(run, repairs.entityId, [repairEvidence, rentEvidence], {
    mass, mean, variance, tolerance: 1e-8,
  });
  assert.deepEqual(correlatedTrace.trace.responses.map(({ lower, upper }) => [lower, upper]), [[0, null], [0, null]]);
  const { data: reversed } = await read(`${path}/inference`, [...query].reverse());
  assert.deepEqual(reversed.posterior, result.posterior);
  assert.deepEqual(reversed.evidenceScore, result.evidenceScore);

  const revised = await write("measurement-models", { ...repairInput, modelId: repairMeasurement.id, expectedRevision: 1,
    specification: { ...repairInput.specification, channel: { ...repairInput.specification.channel, target: rent } } });
  await write("membership", { ...membership, expectedRevision: 2 });
  const shared = await write("releases", { ...candidate, revision: 3, measurementModels: [pin(rentMeasurement), pin(revised)] });
  const { data: sharedResult } = await read(`releases/${shared.id}/inference`, query);
  const sharedMass = 0.25 + Math.asin(3 / 4) / (2 * Math.PI);
  assert.ok(Math.abs(Math.exp(sharedResult.evidenceScore.value) - sharedMass) < 1e-8);
  assert.deepEqual(await replay(run.request, 200, "execution"), run);
  assert.equal(shared.previousReleaseId, release.id);
  assert.deepEqual(await postInference(ordinalTracePath(repairs.entityId), run.request), correlatedTrace);
  t.diagnostic(`Standalone ordinal trace fixture ${JSON.stringify({ ...scope, releaseId: release.id,
    version: release.version, title: release.title, outcome: repairs.entityId, evidence: [repairEvidence.id, rentEvidence.id] })}`);

  await write("membership", { ...membership, expectedRevision: 3 });
  const threeChannels = await write("releases", { ...candidate, revision: 4,
    measurementModels: [...candidate.measurementModels, pin(utilityMeasurement)],
    structuralEvidenceIds: [...candidate.structuralEvidenceIds, utilityEvidence.id] });
  const threePath = `releases/${threeChannels.id}/inference`;
  const threeQuery = [...query, ["evidenceId", utilityEvidence.id]];
  const { data: three } = await read(threePath, threeQuery);
  // For a centered trivariate normal, the positive orthant mass follows from its three pairwise sign correlations.
  const threeMass = 1 / 8 + 3 * Math.asin(correlation) / (4 * Math.PI);
  const conditionalCorrelation = correlation / (1 + correlation);
  const boundaryMass = 0.25 + Math.asin(conditionalCorrelation) / (2 * Math.PI);
  const threeMean = 3 * boundaryMass / (Math.sqrt(2 * Math.PI) * threeMass);
  assert.ok(Math.abs(Math.exp(three.evidenceScore.value) - threeMass) < 0.001);
  for (const value of three.posterior.mean) assert.ok(Math.abs(value - threeMean) < 0.01);
  const mixedDerivative = 1 / (4 * Math.PI * Math.sqrt(1 - correlation ** 2));
  const diagonalDerivative = -2 * correlation * mixedDerivative;
  // Gaussian integration by parts gives the structural second moments from the orthant probability's Hessian.
  for (const [row, values] of three.posterior.covariance.entries()) {
    for (const [column, value] of values.entries()) {
      let correction = 0;
      for (let left = 0; left < 3; left++) {
        for (let right = 0; right < 3; right++) {
          correction += (left === row ? 1.5 : 0.75) * (right === column ? 1.5 : 0.75) *
            (left === right ? diagonalDerivative : mixedDerivative);
        }
      }
      const expected = (row === column ? 3 : 1.5) + correction / threeMass - threeMean ** 2;
      assert.ok(Math.abs(value - expected) < 0.02);
    }
  }
  assert.deepEqual(three.responses.map(({ category }) => category.code), [7, 20, 9]);
  const higherRankRun = await recordedConditioning(threePath, threeQuery, three, "approximate");
  assert.equal(higherRankRun.request.identity.method.kind, "ordinal-probit-response-integration");
  await replay({ ...higherRankRun.request, identity: {
    ...higherRankRun.request.identity, method: run.request.identity.method,
  } }, 422, "execution");
  const { data: reordered } = await read(threePath, [...threeQuery].reverse());
  assert.deepEqual(reordered.posterior, three.posterior);
  assert.deepEqual(reordered.evidenceScore, three.evidenceScore);
  assert.deepEqual(reordered.responses, [...three.responses].reverse());
  const { data: two } = await read(threePath, query);
  assert.equal(two.method.kind, "ordinal-probit-channels");
  assert.deepEqual(two.posterior, result.posterior);
});

test("conditions and replays mixed Gaussian and ordinal evidence under a shared prior", async () => {
  const domain = await write("domains", { slug: `mixed-measurement-${randomUUID()}`, name: "Mixed housing measures" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "mixed-measurements", name: "Housing measures" });
  const define = async (entityKind, label) => {
    const { entityId, definitionId, revision } = await write("definitions", { domainId: domain.id, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  };
  const problem = await define("problem", "Housing payment uncertainty");
  const preparedness = await define("construct", "Rent preparedness");
  const confidence = await define("construct", "Rent confidence");
  const scoreItem = await define("observed_variable", "Financial preparedness index");
  const surveyItem = await define("observed_variable", "Reported rent confidence");
  const population = await define("population", "Survey participants");
  const coverage = annualFixtureCoverage(population);
  const claim = await write("claims", { domainId: domain.id, status: "hypothesized",
    proposition: "Financial preparedness and reported confidence share a modeled prior.", scope: "Synthetic response row.",
    participants: [{ entityId: problem.entityId, role: "problem" }] });
  const membership = { frameworkId: framework.id, expectedRevision: 1,
    definitions: [problem, preparedness, confidence, scoreItem, surveyItem, population].map((reference) => ({ ...reference, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] };
  await write("membership", membership);
  const scope = { domain: domain.slug, framework: framework.slug, revision: 2 };
  const structural = await write("structural-models", { ...scope, label: "Correlated housing variables",
    specification: { kind: "linear-gaussian", assumptions: "Synthetic Gaussian prior with independent structural disturbances.",
      equations: [
        { variable: preparedness, intercept: 0, noiseVariance: 3, parents: [] },
        { variable: confidence, intercept: 0, noiseVariance: 2.25, parents: [{ entityId: preparedness.entityId, coefficient: 0.5 }] },
      ].map((equation) => scopedEquation(equation, coverage)) } });
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-housing-confidence-ordinal-survey.json", import.meta.url), "utf8"));
  const [surveyColumn] = example.metadata.columns;
  const [surveyTransform] = example.transformations;
  const scoreTransform = { ...surveyTransform, slug: "preparedness", column: "preparedness", label: "Preparedness score" };
  const dataset = await write("datasets", { ...example, domain: domain.slug, sourceText: '["same-row",20,1]\n',
    metadata: { ...example.metadata, columns: [surveyColumn, { key: "preparedness", label: "Preparedness score",
      unit: "index", coding: "Continuous preparedness index." }], observationCoverage: [surveyTransform, scoreTransform]
      .map(({ slug }) => ({ rowKey: "same-row", transformationSlug: slug, coverage })) }, transformations: [surveyTransform, scoreTransform] });
  const promote = async (target, transformationSlug) => (await write("dataset-evidence", {
    datasetId: dataset.datasetId, datasetVersion: 1, target, transformationSlug, rowKeys: ["same-row"],
  })).records[0];
  const ordinalEvidence = await promote(surveyItem, surveyTransform.slug);
  const gaussianEvidence = await promote(scoreItem, scoreTransform.slug);
  const ordinalInput = { ...scope, label: "Ordinal confidence item", specification: {
    kind: "ordinal-probit", version: 1, channel: { target: confidence, observationTarget: surveyItem, targetCoverage: coverage,
      unit: surveyColumn.unit, categories: [{ code: 30, label: "Unconfident" }, { code: 20, label: "Confident" }],
      thresholds: [0.375], assumptions: "Unit normal response error independent of the preparedness measurement error." },
  } };
  const ordinal = await write("measurement-models", ordinalInput);
  const gaussianInput = { ...scope, label: "Gaussian preparedness index", specification: {
    kind: "linear-gaussian", version: 1, channel: { target: preparedness, observationTarget: scoreItem, targetCoverage: coverage, unit: "index",
      variance: 1, assumptions: "Independent unit-variance measurement error." },
  } };
  const gaussian = await write("measurement-models", gaussianInput);
  const reusedScore = await promote(surveyItem, scoreTransform.slug);
  const scoreAsOrdinal = await write("measurement-models", { ...scope, label: "Ordinal coding of the preparedness score",
    specification: { ...ordinalInput.specification, channel: { ...ordinalInput.specification.channel, unit: "index",
      categories: [{ code: 0, label: "Low" }, { code: 1, label: "High" }] } } });
  const ambiguous = await write("measurement-models", { ...gaussianInput, specification: { ...gaussianInput.specification,
    channel: { ...gaussianInput.specification.channel, observationTarget: surveyItem, unit: surveyColumn.unit } } });
  const pin = ({ id, revision }) => ({ id, revision });
  const candidate = { ...scope, title: "Mixed confidence and preparedness", structuralModel: pin(structural),
    measurementModels: [pin(ordinal), pin(gaussian)], structuralEvidenceIds: [ordinalEvidence.id, gaussianEvidence.id] };
  const error = await write("releases/validate", { ...candidate, measurementModels: [pin(ordinal), pin(gaussian), pin(ambiguous)] }, 422);
  assert.match(error.error, /more than one released measurement channel/);
  await write("releases/validate", candidate, 200);
  const release = await write("releases", candidate);
  const compilePath = `releases/${release.id}/compile`;
  const path = `releases/${release.id}/inference`;
  const { data: compiled } = await read(compilePath);
  const source = (model, snapshotPointer) => ({ releaseId: release.id, snapshotPointer,
    measurementModel: { ...pin(model), specificationVersion: 1 } });
  const ordinalSource = source(ordinal, "/ordinalMeasurements/0");
  const gaussianSource = source(gaussian, "/gaussianMeasurements/0");
  assert.deepEqual(compiled.ordinalMeasurements[0].source, ordinalSource);
  assert.deepEqual(compiled.gaussianMeasurements[0].source, gaussianSource);
  const query = [["evidenceId", ordinalEvidence.id], ["evidenceId", gaussianEvidence.id]];
  const { data: result } = await read(path, query);
  const gaussianLogDensity = -0.5 * (Math.log(2 * Math.PI * 4) + 0.25);
  const ordinalLogProbabilityGivenGaussian = Math.log(0.5);
  assert.equal(result.evidenceScore.kind, "log-mixed-density");
  assertReferenceNumbers([result.evidenceScore.gaussianLogDensity, result.evidenceScore.ordinalLogProbabilityGivenGaussian,
    result.evidenceScore.value], [gaussianLogDensity, ordinalLogProbabilityGivenGaussian, gaussianLogDensity + ordinalLogProbabilityGivenGaussian]);
  const { entityIds, mean, covariance } = result.posterior;
  const indices = [preparedness, confidence].map(({ entityId }) => entityIds.indexOf(entityId));
  const gaussianMean = [0.75, 0.375];
  const gaussianCovariance = [[0.75, 0.375], [0.375, 2.4375]];
  const update = [0.375, 2.4375].map((value) => value / Math.sqrt(3.4375));
  for (const [row, i] of indices.entries()) {
    assert.ok(Math.abs(mean[i] - (gaussianMean[row] + update[row] * Math.sqrt(2 / Math.PI))) < 1e-10);
    for (const [column, j] of indices.entries()) {
      assert.ok(Math.abs(covariance[i][j] - (gaussianCovariance[row][column] - update[row] * update[column] * 2 / Math.PI)) < 1e-10);
    }
  }
  const run = await recordedConditioning(path, query, result, "approximate");
  assert.equal(run.request.ir.kind, "mixed-gaussian-ordinal");
  assert.deepEqual(run.bindings.map(({ measurement }) => measurement), [ordinalSource, gaussianSource]);
  const { data: reversed } = await read(path, [...query].reverse());
  assert.deepEqual(reversed.posterior, result.posterior);
  assert.deepEqual(reversed.evidenceScore, result.evidenceScore);
  const { data: continuous } = await read(path, { evidenceId: gaussianEvidence.id });
  assert.equal(continuous.evidenceScore.kind, "log-density");
  await recordedConditioning(path, [query[1]], continuous);
  const { data: categorical } = await read(path, { evidenceId: ordinalEvidence.id });
  assert.equal(categorical.evidenceScore.kind, "log-probability");
  assert.ok(categorical.evidenceScore.value < ordinalLogProbabilityGivenGaussian);
  const revised = await write("measurement-models", { ...gaussianInput, modelId: gaussian.id, expectedRevision: 1,
    specification: { ...gaussianInput.specification, channel: { ...gaussianInput.specification.channel, variance: 4 } } });
  await write("membership", { ...membership, expectedRevision: 2 });
  const successor = await write("releases", { ...candidate, revision: 3, measurementModels: [pin(ordinal), pin(revised)] });
  const { data: updated } = await read(`releases/${successor.id}/inference`, query);
  assert.notDeepEqual(updated.posterior, result.posterior);
  assert.deepEqual(await replay(run.request, 200, "execution"), run);
  await write("membership", { ...membership, expectedRevision: 3 });
  const reused = await write("releases", { ...candidate, revision: 4,
    measurementModels: [pin(scoreAsOrdinal), pin(gaussian)], structuralEvidenceIds: [reusedScore.id, gaussianEvidence.id] });
  await read(`releases/${reused.id}/inference`, [["evidenceId", reusedScore.id], ["evidenceId", gaussianEvidence.id]], 400);

  await write("membership", { ...membership, expectedRevision: 4 });
  const alternateStructural = await write("structural-models", { ...scope, revision: 5, label: "Alternative housing prior",
    specification: { ...structural.specification, equations: structural.specification.equations.map((equation) => ({
      ...equation, intercept: equation.variable.entityId === preparedness.entityId ? 1 : -0.125,
    })) } });
  const alternate = await write("releases", { ...candidate, revision: 5, structuralModel: pin(alternateStructural) });
  const comparisonPath = "inference/structural-model-comparison";
  const pair = [["numeratorReleaseId", alternate.id], ["denominatorReleaseId", release.id]];
  const prior = [["numeratorModelPrior", "0.7"], ["modelPriorRationale", "Synthetic prior odds for replay verification."]];
  const { data: compared } = await read(comparisonPath, [...pair, ...query, ...prior]);
  assert.equal(compared.inputs.scoring, "mixed-joint-log-density-shared-calibration-v1");
  assert.deepEqual(compared.inputs.evidenceIds, query.map(([, id]) => id));
  assert.deepEqual(compared.denominator, result);
  assert.equal(compared.numerator.evidenceScore.kind, "log-mixed-density");
  assertReferenceNumbers([compared.comparison.logBayesFactor, compared.comparison.bayesFactor], [0.125, Math.exp(0.125)]);
  assertReferenceNumbers([compared.comparison.modelPosteriors.numerator], [0.7 * Math.exp(0.125) / (0.3 + 0.7 * Math.exp(0.125))]);
  assert.deepEqual(await replay(compared.inputs), compared);
  const reverse = await replay({ ...compared.inputs,
    releases: { numerator: compared.inputs.releases.denominator, denominator: compared.inputs.releases.numerator } });
  assert.equal(reverse.comparison.logBayesFactor, -compared.comparison.logBayesFactor);
  assert.equal(reverse.comparison.modelPosteriors.denominator, compared.comparison.modelPosteriors.numerator);
  await replay({ ...compared.inputs, releases: {
    ...compared.inputs.releases, numerator: { ...compared.inputs.releases.numerator, snapshotSha256: "0".repeat(64) },
  } }, 422);

  await read(comparisonPath, [...pair, query[0]], 400);
  const mismatch = await read(comparisonPath, [["numeratorReleaseId", successor.id], pair[1], ...query], 422);
  assert.match(mismatch.data.error, /same measurement calibrations/);
  await read(comparisonPath, [["numeratorReleaseId", reused.id], pair[1], ...query], 422);
  const { data: options } = await read(`releases/${release.id}/comparison-options`, { family: "structural" });
  assert.deepEqual(options.releases.map(({ id }) => id), [alternate.id]);
  assert.deepEqual([...options.releases[0].evidenceIds].sort(), query.map(([, id]) => id).sort());
});

function reverseModels(inputs) {
  return { ...inputs, releases: { numerator: inputs.releases.denominator, denominator: inputs.releases.numerator } };
}

function sourceArtifact(release, source) {
  assert.equal(source.releaseId, release.id);
  assert.match(source.snapshotPointer, /^\//);
  return source.snapshotPointer.slice(1).split("/").reduce((value, component) => value[component], release.snapshot);
}

function assertCompiledSources(release, compiled) {
  assert.equal(compiled.release.id, release.id);
  assert.equal(compiled.release.snapshotSha256, release.snapshotSha256);
  assert.equal(compiled.release.frameworkRevision, release.frameworkRevision);
  assert.deepEqual(compiled.compiler, { version: 1, mode: "structural-only" });
  const variables = new Map(compiled.variables.map((variable) => [variable.id, variable]));
  assert.equal(variables.size, compiled.variables.length);
  for (const variable of variables.values()) {
    const definition = sourceArtifact(release, variable.source);
    assert.equal(definition.id, variable.source.definitionId);
    assert.equal(definition.revision, variable.source.revision);
    assert.deepEqual(variable.states, ["inactive", "active"]);
  }
  const active = release.snapshot.claims.filter((claim) => claim.status === "hypothesized" &&
    ["adopts", "proposes"].includes(claim.membershipRole));
  assert.deepEqual(compiled.factors.map(({ source }) => source.claimId), active.map(({ id }) => id));
  for (const factor of compiled.factors) {
    const claim = sourceArtifact(release, factor.source);
    assert.equal(claim.id, factor.source.claimId);
    assert.equal(claim.revision, factor.source.revision);
    assert.deepEqual(factor.potential, { kind: "constant", value: 1 });
    assert.equal(factor.participants.length, release.snapshot.claimEntities.filter((edge) => edge.claimId === claim.id).length);
    for (const participant of factor.participants) {
      const edge = sourceArtifact(release, participant.source);
      assert.equal(edge.claimId, claim.id);
      assert.equal(edge.claimRevision, claim.revision);
      assert.equal(edge.entityId, variables.get(participant.variableId).source.entityId);
      assert.equal(edge.role, participant.role);
    }
  }
}

test("validates, publishes versioned snapshots, and retrieves the first release byte for byte", async () => {
  const domainSlug = `release-test-${randomUUID()}`;
  const domain = await write("domains", { slug: domainSlug, name: "Release integration test" });
  const domainId = domain.id;
  const framework = await write("frameworks", { domainId, slug: "release-check", name: "Release check" });
  await read(`releases/${framework.id}/compile`, null, 404);
  const selectors = { domain: domainSlug, framework: framework.slug };
  const emptyCandidate = { ...selectors, revision: 1 };
  const invalid = (await read("releases/validate", emptyCandidate)).data.validation;
  assert.equal(invalid.valid, false);
  assert.equal(invalid.issues.length, 2);
  await write("releases", { ...emptyCandidate, title: "Empty framework" }, 422);
  assert.deepEqual((await read("releases", selectors)).data.releases, []);
  await read("releases/validate", { ...selectors, revision: "1.0" }, 400);
  await read("releases/validate", { ...selectors, revision: 999 }, 404);
  await read(`releases/${randomUUID()}`, null, 404);

  const problem = await write("definitions", {
    domainId, entityKind: "problem", label: "Rent burden", description: "Old definition.",
  });
  const claimInput = { domainId, status: "hypothesized", proposition: "Supply could reduce rent burden.",
    scope: "Original scope.", participants: [{ entityId: problem.entityId, role: "problem" }] };
  const claim = await write("claims", claimInput);
  assert.ok(claim.provenance.contributorId);
  await write("claims", { ...claimInput, contributorId: "different-contributor" }, 400);
  const secondClaim = await write("claims", { ...claimInput, proposition: "Financing could reduce rent burden." });
  const membership = {
    frameworkId: framework.id, expectedRevision: 1,
    definitions: [{ entityId: problem.entityId, definitionId: problem.definitionId, revision: 1, role: "adopts" }],
    claims: [{ claimId: claim.claimId, revision: 1, role: "proposes" },
      { claimId: secondClaim.claimId, revision: 1, role: "alternative" }],
    claimLinks: [{ fromClaimId: secondClaim.claimId, toClaimId: claim.claimId, kind: "challenges" }],
  };
  await write("membership", membership);
  const firstCandidate = { ...selectors, revision: 2 };
  const original = (await read("graph", firstCandidate)).data;
  const validated = (await read("releases/validate", firstCandidate)).data.validation;
  assert.equal(validated.valid, true);
  assert.deepEqual(validated.counts, { entities: 1, claims: 2, relationships: 3 });
  assert.equal((await send("releases", { ...firstCandidate, title: "Unauthorized" }, false)).status, 401);
  const first = await write("releases", { ...firstCandidate, title: "Original snapshot" });
  assert.equal(first.version, 1);
  assert.equal(first.previousReleaseId, null);
  assert.equal(first.frameworkRevision, 2);
  assert.equal(first.provenance.source, provenance.source);
  assert.equal(first.provenance.contributorId, claim.provenance.contributorId);
  const attributedClaim = first.snapshot.claims.find(({ id }) => id === claim.claimId);
  assert.equal(attributedClaim.provenance.author, claim.provenance.author);
  assert.equal(attributedClaim.provenance.contributorId, claim.provenance.contributorId);
  assert.match(first.snapshotSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(first.validation, validated);
  assert.deepEqual(first.snapshot, original);
  const firstPath = `releases/${first.id}`;
  const retrieved = await read(firstPath);
  assert.deepEqual(retrieved.data, first);
  const firstCompiled = await read(`${firstPath}/compile`);
  await read(`${firstPath}/inference`, null, 422);
  assertCompiledSources(first, firstCompiled.data);
  assert.equal(firstCompiled.data.variables.length, 1);
  assert.equal(firstCompiled.data.factors.length, 1);
  await write("releases", { ...firstCandidate, title: "Duplicate" }, 409);

  await write("definitions", { domainId, definitionId: problem.definitionId, expectedRevision: 1,
    label: problem.label, description: "New definition." });
  await write("claims", { ...claimInput, claimId: claim.claimId, expectedRevision: 1, scope: "Revised scope." });
  await write("membership", { ...membership, expectedRevision: 2,
    definitions: [{ ...membership.definitions[0], revision: 2 }],
    claims: [{ ...membership.claims[0], revision: 2 }, membership.claims[1]] });
  assert.equal((await read(firstPath)).text, retrieved.text);

  const secondCandidate = { ...selectors, revision: 3, title: "Updated snapshot" };
  const attempts = await Promise.all([send("releases", secondCandidate), send("releases", secondCandidate)]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
  const second = attempts.find(({ status }) => status === 201).data;
  assert.equal(second.version, 2);
  assert.equal(second.previousReleaseId, first.id);
  assert.equal(second.frameworkRevision, 3);
  assert.notEqual(second.snapshotSha256, first.snapshotSha256);
  assert.deepEqual(second.snapshot, (await read("graph", { ...selectors, revision: 3 })).data);
  assert.equal(second.snapshot.entities[0].definition.description, "New definition.");
  assert.equal(second.snapshot.claims.find(({ id }) => id === claim.claimId).scope, "Revised scope.");
  assert.equal(second.snapshot.claimLinks[0].toClaimRevision, 2);
  assert.equal((await read(firstPath)).text, retrieved.text);
  assert.equal((await read(`${firstPath}/compile`)).text, firstCompiled.text);
  const secondCompiled = (await read(`releases/${second.id}/compile`)).data;
  assertCompiledSources(second, secondCompiled);
  assert.equal(secondCompiled.variables[0].source.revision, 2);
  assert.equal(secondCompiled.factors[0].source.revision, 2);
  assert.deepEqual((await read("releases", selectors)).data.releases.map(({ id }) => id), [second.id, first.id]);
});

test("matched linear-Gaussian releases score future observations from a training-only posterior", async () => {
  const { scope, coverages, outcome, publish, measurementModels, seal, training, holdout, baseline, alternate } =
    await prepareGaussianHoldoutFixture(write);
  const candidate = ({ id, snapshotSha256 }) => ({ release: { id, snapshotSha256 }, trainingEvidenceIds: [training.id],
    availabilityRationale: "Synthetic prior-year measurements and fixed coefficients are available at the cutoff." });
  const plan = { forecastCutoff: "2024-12-31", holdoutEvidenceIds: holdout.map(({ id }) => id),
    numerator: candidate(alternate), denominator: candidate(baseline) };
  const matched = await postInference("comparison", plan);
  assert.equal(matched.inputs.protocol.scoring, "sum-pointwise-log-predictive-density");
  assert.equal(matched.evaluatedRowCount, 2);
  assert.deepEqual(matched.rows.map(({ evidenceId }) => evidenceId), plan.holdoutEvidenceIds);
  for (const [side, release, intercept] of [["numerator", alternate, 0.5], ["denominator", baseline, 0]]) {
    const recorded = matched.inputs.executions[side];
    assert.deepEqual(recorded.evidence.map(({ id }) => id), [training.id]);
    const { data: conditioned } = await read(`releases/${release.id}/inference`, { evidenceId: training.id, format: "execution-v1" });
    assert.deepEqual(recorded, conditioned.request);
    assert.deepEqual(await replay(recorded, 200, "execution"), conditioned);
    // Scalar Gaussian update for the 2024 state, followed by the two marginal forecasts.
    const mean = 0.5 + 2 * (intercept + 0.5 * (2 * 2 * (2.5 - 0.5) / 9));
    const propagatedVariance = 4 * (1 + 0.25 * (2 / 9));
    const variance = propagatedVariance + 1;
    const scores = holdout.map(({ observation }) => -0.5 * (Math.log(2 * Math.PI * variance) + (observation.value - mean) ** 2 / variance));
    matched.rows.forEach((row, i) => {
      assertReferenceNumbers([row[side].mean, row[side].variance, row[side].logScore,
        row[side].uncertainty.propagatedVariance], [mean, variance, scores[i], propagatedVariance]);
      assert.equal(row[side].uncertainty.measurementVariance, 1);
      assert.equal(row[side].uncertainty.coefficientVariance, null);
      const { components } = row[side].uncertaintyReport;
      assert.equal(components.parameter.status, "unavailable");
      assert.equal("quantities" in components.parameter, false);
      assertReferenceNumbers([components.posterior.quantities[0].value, components.measurement.quantities[0].value],
        [propagatedVariance, 1]);
      assert.equal(components.process.status, "unavailable");
    });
    assertReferenceNumbers([matched.comparison[`${side}Total`]], [scores[0] + scores[1]]);
  }
  assert.ok(matched.rows[0].difference * matched.rows[1].difference < 0);
  const grouped = await postInference("comparison", { ...plan, validation: { kind: "grouped-geography",
    samplingRationale: "Consider whether the pinned periods supply independent geographic replicates." } });
  assert.equal(grouped.inputs.version, 2);
  assert.deepEqual(grouped.comparison, matched.comparison);
  assert.equal(grouped.validation.groups.length, 1);
  assert.deepEqual(grouped.validation.groups[0].evidenceIds, plan.holdoutEvidenceIds);
  assert.equal(grouped.validation.groups[0].pairedRowCount, 2);
  assert.equal(grouped.validation.standardError, undefined);
  assert.match(grouped.uncertaintyReport.components.evaluationSampling.reason, /At least two geographic groups/);
  await postInference("comparison", { ...plan, numerator: { ...plan.numerator, trainingEvidenceIds: [holdout[0].id] } }, 422);
  const changedPin = structuredClone(matched.inputs);
  changedPin.protocol.holdout[0].observation.value++;
  await replay(changedPin, 422);
  const saveFields = { id: randomUUID(), title: "Annual index holdout", inputs: matched.inputs };
  assert.equal((await send("held-out-comparisons", saveFields, false)).status, 401);
  await write("held-out-comparisons", { ...saveFields, inputs: changedPin }, 422);
  await write("held-out-comparisons", { ...saveFields, snapshot: matched }, 400);
  const [saved, retry] = await Promise.all([
    write("held-out-comparisons", saveFields), write("held-out-comparisons", saveFields),
  ]);
  assert.deepEqual(saved.snapshot, matched);
  assert.equal(saved.provenance.source, provenance.source);
  assert.deepEqual(retry, saved);
  await write("held-out-comparisons", { ...saveFields, title: "Overwrite attempt" }, 409);
  for (const releaseId of [baseline.id, alternate.id]) {
    const { data } = await read("held-out-comparisons", { releaseId });
    assert.deepEqual(data.comparisons, [{ id: saved.id, title: saved.title, createdAt: saved.createdAt }]);
  }
  await seal(3);
  const revisedMeasurement = await write("measurement-models", { ...scope, revision: 4, label: "Revised measurement error",
    specification: { kind: "linear-gaussian", version: 1, channel: { target: outcome,
      targetReferencePeriod: coverages[1].referencePeriod, targetCoverage: coverages[1], unit: "index",
      variance: 2, intercept: 0.5, loading: 2, assumptions: "Independent Gaussian measurement errors." } } });
  const successor = await publish(4, 0.5, "Gaussian successor", [measurementModels[0],
    { id: revisedMeasurement.id, revision: revisedMeasurement.revision }, measurementModels[2]]);
  await postInference("comparison", { ...plan, numerator: candidate(successor) }, 422);
  assert.deepEqual(await replay(matched.inputs, 200), matched);
  assert.deepEqual(await replay(grouped.inputs, 200), grouped);
  const { data: reopened } = await read("held-out-comparisons", { id: saved.id });
  assert.deepEqual(reopened, { ...saved, releaseTitles: { numerator: alternate.title, denominator: baseline.title } });
  const { data: savedReplay } = await read("held-out-comparisons", { id: saved.id, replay: "true" });
  assert.deepEqual(savedReplay, { result: matched, matches: true });
});

test("gates and replays an analytic same-case Gaussian counterfactual", async () => {
  const domain = await write("domains", { slug: `counterfactual-${randomUUID()}`, name: "Synthetic same-case counterfactual" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "case", name: "Single-case Gaussian model" });
  const scope = { domain: domain.slug, framework: framework.slug };
  const define = async (entityKind, label) => {
    const { entityId, definitionId, revision } = await write("definitions", { domainId: domain.id, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  };
  const [problem, population, assignment, outcome] = await Promise.all([
    define("problem", "Same-case response"), define("population", "Synthetic case population"),
    define("construct", "Assignment A"), define("observed_variable", "Outcome Y"),
  ]);
  const claim = await write("claims", {
    domainId: domain.id, proposition: "The assignment changes the mean of Y.", scope: "Synthetic case only.", status: "hypothesized",
    participants: [{ entityId: problem.entityId, role: "problem" }],
  });
  const seal = (expectedRevision) => write("membership", { frameworkId: framework.id, expectedRevision,
    definitions: [problem, population, assignment, outcome].map((definition) => ({ ...definition, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
  await seal(1);
  const rowKey = "case-1";
  const coverage = annualFixtureCoverage(population, rowKey);
  const sourceUrl = "https://example.org/synthetic-case-1";
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));
  const dataset = await write("datasets", { ...example, domain: domain.slug, slug: "factual-case",
    sourceText: "row|assignment|index\ncase-1|1|5\n",
    metadata: { ...example.metadata, sourceUrl, sourceSelection: "One synthetic case with a known assignment and noisy outcome.",
      columns: [{ key: "assignment", label: "Factual assignment", unit: "index", coding: "Fixed value" },
        { key: "index", label: "Observed outcome", unit: "index", coding: "Continuous" }],
      observationCoverage: [{ rowKey, transformationSlug: "index", coverage }] },
    transformations: [{ kind: "identity", version: 1, slug: "index", label: "Factual outcome", rationale: "Preserve the index scale.", column: "index" }],
  });
  const { records: [evidence] } = await write("dataset-evidence", { datasetId: dataset.datasetId, datasetVersion: dataset.version,
    target: outcome, rowKeys: [rowKey], transformationSlug: "index" });
  const measurement = await write("measurement-models", { ...scope, revision: 2, label: "Noisy factual outcome",
    specification: { kind: "linear-gaussian", version: 1, channel: { target: outcome, contextRowKey: rowKey, targetCoverage: coverage,
      unit: "index", variance: 1, assumptions: "Independent Gaussian observation error with variance one." } } });
  const publish = async (revision, coefficient) => {
    const specification = { kind: "linear-gaussian", assumptions: "Fixed coefficients and independent Gaussian structural disturbances.",
      causalAssumptions: { causalDirection: "The synthetic assignment determines the structural mean of Y.",
        disturbanceIndependence: "Independent standard disturbances generate the synthetic case.",
        nonTargetInvariance: "The outcome equation is stable when the assignment is fixed.",
        interventionTargets: [{ entityId: assignment.entityId, rationale: "The fixture explicitly sets this input." }] },
      equations: [
        scopedEquation({ variable: assignment, intercept: 0, noiseVariance: 1, parents: [] }, coverage),
        scopedEquation({ variable: outcome, intercept: 0, noiseVariance: 4, parents: [{ entityId: assignment.entityId, coefficient }] }, coverage),
      ] };
    const model = await write("structural-models", { ...scope, revision, label: "Fixed assignment model", specification });
    return write("releases", { ...scope, revision, title: "Fixed assignment model", structuralModel: { id: model.id, revision: model.revision },
      structuralEvidenceIds: [evidence.id], measurementModels: [{ id: measurement.id, revision: measurement.revision }] });
  };
  const original = await publish(2, 2);
  const { data: pinned } = await read(`releases/${original.id}/inference`, { format: "execution-v1", evidenceId: evidence.id });
  const inputs = { requestVersion: 1, operation: "counterfactual", release: pinned.request.release, evidence: pinned.request.evidence,
    configuration: { case: { rowKey, episode: coverage.referencePeriod }, outcomeVariableId: outcome.entityId,
      measurement: pinned.bindings[0].measurement,
      assignment: { entityId: assignment.entityId, factual: 1, alternative: 0 },
      assumptions: { factualAssignment: { source: sourceUrl, rationale: "The sealed synthetic row records assignment A = 1." },
        nonTargetInvariance: { affirmed: true, rationale: "Y uses the same equation throughout the synthetic episode." },
        sharedDisturbances: { affirmed: true, rationale: "Use the same realized outcome disturbance for this synthetic row under both assignments." } } } };
  const run = (body, status = 200) => postInference("execution/replay?format=counterfactual-v1", body, status);
  const result = await run(inputs);
  assert.deepEqual(result.request.configuration, inputs.configuration);
  assert.deepEqual(result.bindings, pinned.bindings);
  assert.equal(result.output.target.unit, "index");
  assertReferenceNumbers([result.output.factual.mean, result.output.alternative.mean], [4.4, 2.4]);
  assertReferenceNumbers([result.output.factual.standardDeviation ** 2, result.output.alternative.standardDeviation ** 2], [0.8, 0.8]);
  assert.deepEqual(result.output.pairedDifference, { mean: -2, standardDeviation: 0 });
  assert.deepEqual(await replay(result.request, 200, "execution"), result);
  const same = await run({ ...inputs, configuration: { ...inputs.configuration,
    assignment: { ...inputs.configuration.assignment, alternative: 1 } } });
  assert.deepEqual(same.output.factual, same.output.alternative);
  assert.deepEqual(same.output.pairedDifference, { mean: 0, standardDeviation: 0 });
  for (const [mutate, status, message] of [
    [(query) => { query.release.snapshotSha256 = "0".repeat(64); }, 422, /fingerprint/],
    [(query) => { query.evidence[0].observation.value++; }, 422, /factual observation pin/],
    [(query) => { query.evidence = []; }, 422, /exactly one factual observation/],
    [(query) => { query.configuration.case.rowKey = "another-case"; }, 422, /declared case row and episode/],
    [(query) => { query.configuration.case.episode.start = "2024-01-02"; }, 422, /declared case row and episode/],
    [(query) => { query.configuration.measurement.snapshotPointer = "/unrelated"; }, 422, /pinned Gaussian measurement/],
    [(query) => { delete query.configuration.assumptions; }, 422, /Declare the factual assignment/],
    [(query) => { query.configuration.assumptions.sharedDisturbances.affirmed = false; }, 422, /same realized disturbances are shared/],
    [(query) => { query.configuration.assignment.entityId = outcome.entityId; }, 422, /declared in the released causal assumptions/],
    [(query) => { query.identity.method.version++; }, 422, /recorded method identity/],
  ]) {
    const altered = structuredClone(result.request);
    mutate(altered);
    assert.match((await replay(altered, status, "execution")).error, message);
  }
  await seal(2);
  const successor = await publish(3, 3);
  assert.equal(successor.previousReleaseId, original.id);
  assert.notEqual(successor.snapshotSha256, original.snapshotSha256);
  assert.deepEqual(await replay(result.request, 200, "execution"), result);
});

test("grouped linear-Gaussian holdouts quantify paired score uncertainty and replay after a successor", async () => {
  const geographies = [
    { code: "ridge", values: [2.5, 3.25, 1.75] },
    { code: "valley", values: [1, 2.5, 4] },
    { code: "shore", values: [3, 5, 3.25] },
  ];
  const { scope, publish, seal, trainingRows, holdout, baseline, alternate, measurementModels } =
    await prepareGaussianHoldoutFixture(write, geographies);
  const trainingEvidenceIds = trainingRows.map(({ id }) => id);
  const holdoutEvidenceIds = holdout.map(({ id }) => id);
  const { data: recorded } = await read(`releases/${baseline.id}/inference`,
    [["format", "execution-v1"], ...trainingEvidenceIds.map((id) => ["evidenceId", id])]);
  assert.match((await postInference("execution/replay?format=counterfactual-v1", {
    requestVersion: 1, operation: "counterfactual", release: recorded.request.release, evidence: recorded.request.evidence.slice(0, 1),
  }, 422)).error, /entity-only linear-Gaussian release/);
  const [variableId] = recorded.bindings[0].variableIds;
  const omissionPath = `execution/replay?${new URLSearchParams({ diagnostic: "gaussian-omission-v1", variableId })}`;
  const diagnostic = await postInference(omissionPath, recorded.request);
  assert.equal(diagnostic.version, 1);
  assert.equal(diagnostic.target.unit, "index");
  // For the first geography, x ~ N(0, 2) and y = 0.5 + 2x + e with e ~ N(0, 1).
  // With y = 2.5, the posterior is N(8/9, 2/9). The other geographies are independent.
  const expectedMean = 8 / 9;
  const expectedSd = Math.sqrt(2 / 9);
  assertReferenceNumbers([diagnostic.full.mean, diagnostic.full.standardDeviation], [expectedMean, expectedSd]);
  assertReferenceNumbers(diagnostic.omissions.map(({ without }) => [without.mean, without.standardDeviation]),
    [[0, Math.sqrt(2)], [expectedMean, expectedSd], [expectedMean, expectedSd]]);
  assertReferenceNumbers(diagnostic.omissions.map(({ meanChange }) => meanChange), [expectedMean, 0, 0]);
  const candidate = ({ id, snapshotSha256 }) => ({ release: { id, snapshotSha256 }, trainingEvidenceIds,
    availabilityRationale: "Prior-year observations and fixed coefficients are available at the forecast cutoff." });
  const plan = { forecastCutoff: "2024-12-31", holdoutEvidenceIds,
    numerator: candidate(alternate), denominator: candidate(baseline),
    validation: { kind: "grouped-geography",
      samplingRationale: "Each synthetic geography uses an independent state and measurement process with the same conditional law. The two years within a geography share its prior-year state." } };
  const grouped = await postInference("comparison", plan);
  assert.equal(grouped.inputs.version, 2);
  assert.equal(grouped.inputs.protocol.scoring, "sum-pointwise-log-predictive-density");
  assert.equal(grouped.inputs.protocol.validation.method, "paired-group-total-standard-error-v1");
  assert.equal(grouped.evaluatedRowCount, holdoutEvidenceIds.length);
  for (const execution of Object.values(grouped.inputs.executions)) {
    assert.deepEqual(execution.evidence.map(({ id }) => id), trainingEvidenceIds);
  }

  // Closed-form scalar Gaussian conditioning in each geography, with two future
  // observations sharing its conditioned state. Compute scores without using replay output.
  const variance = 5 + 2 / 9;
  const logDensity = (value, mean) => -(Math.log(2 * Math.PI * variance) + (value - mean) ** 2 / variance) / 2;
  const totals = geographies.map(({ code, values: [training, ...outcomes] }, index) => {
    const baselineMean = 0.5 + 4 * (training - 0.5) / 9;
    const indices = outcomes.map((_, year) => year * geographies.length + index);
    const group = grouped.validation.groups[index];
    assert.deepEqual(group.geography, { namespace: "fixture", code });
    assert.deepEqual(group.evidenceIds, indices.map((i) => holdoutEvidenceIds[i]));
    assert.equal(group.pairedRowCount, outcomes.length);
    const scores = outcomes.map((outcome, year) => {
      const row = grouped.rows[indices[year]];
      const numerator = logDensity(outcome, baselineMean + 1);
      const denominator = logDensity(outcome, baselineMean);
      assert.equal(row.evidenceId, group.evidenceIds[year]);
      assertReferenceNumbers([row.numerator.logScore, row.denominator.logScore, row.difference],
        [numerator, denominator, numerator - denominator]);
      return numerator - denominator;
    });
    const total = scores.reduce((sum, score) => sum + score, 0);
    assertReferenceNumbers([group.difference], [total]);
    return total;
  });
  assert.deepEqual(grouped.inputs.protocol.validation.groups, grouped.validation.groups.map(({ geography, evidenceIds }) => ({ geography, evidenceIds })));
  const [ridge, valley, shore] = totals;
  // The sum of squared pairwise differences is n times the centered sum of squares.
  const pairedVariance = ((ridge - valley) ** 2 + (ridge - shore) ** 2 + (valley - shore) ** 2) / (geographies.length - 1);
  assert.ok(pairedVariance > 0);
  const sampling = grouped.uncertaintyReport.components.evaluationSampling;
  assert.equal(grouped.uncertaintyReport.target, "paired-log-score-difference");
  assert.equal(sampling.status, "quantified");
  assert.equal(sampling.basis, "approximate-under-model");
  assertReferenceNumbers([grouped.comparison.difference, grouped.validation.standardError, sampling.quantities[0].value],
    [ridge + valley + shore, Math.sqrt(pairedVariance), pairedVariance]);

  const changedGroups = structuredClone(grouped.inputs);
  changedGroups.protocol.validation.groups[0].evidenceIds[0] = holdoutEvidenceIds[1];
  await replay(changedGroups, 422);
  const { data: { specification } } = await read(`measurement-models/${measurementModels[0].id}`, {
    revision: measurementModels[0].revision,
  });
  const { coverage, ...channel } = specification.channel;
  const duplicate = await write("measurement-models", { ...scope, revision: 3, label: "Duplicate geographic binding",
    specification: { ...specification, channel: { ...channel, targetCoverage: coverage.target } } });
  const { id: modelId, revision: modelRevision } = alternate.snapshot.structuralModel;
  const rejected = await write("releases/validate", { ...scope, revision: 3, title: "Ambiguous geographic measurements",
    structuralModel: { id: modelId, revision: modelRevision }, structuralEvidenceIds: [...trainingEvidenceIds, ...holdoutEvidenceIds],
    measurementModels: [...measurementModels, { id: duplicate.id, revision: duplicate.revision }] }, 400);
  assert.match(rejected.error, /distinct Gaussian observation channels/);
  const saved = await write("held-out-comparisons", { id: randomUUID(), title: "Grouped continuous holdout", inputs: grouped.inputs });
  assert.deepEqual(saved.snapshot, grouped);
  await seal(3);
  const successor = await publish(4, -0.75, "Gaussian grouped successor");
  assert.deepEqual(await postInference(omissionPath, recorded.request), diagnostic);
  assert.equal(successor.previousReleaseId, alternate.id);
  const revised = await postInference("comparison", { ...plan, numerator: candidate(successor) });
  assert.notEqual(revised.comparison.difference, grouped.comparison.difference);
  assert.deepEqual(await replay(grouped.inputs), grouped);
  const { data: reopened } = await read("held-out-comparisons", { id: saved.id });
  assert.deepEqual(reopened.snapshot, grouped);
  const { data: savedReplay } = await read("held-out-comparisons", { id: saved.id, replay: "true" });
  assert.deepEqual(savedReplay, { result: grouped, matches: true });
});

test("competing linear-Gaussian models pin exact revisions and compile different joint distributions", async (t) => {
  const domain = await write("domains", { slug: `structural-${randomUUID()}`, name: "Housing structural models" });
  const domainId = domain.id;
  const left = await write("frameworks", { domainId, slug: "supply", name: "Supply and financing" });
  const right = await write("frameworks", { domainId, slug: "financing", name: "Financing only" });
  const ref = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision });
  const define = async (entityKind, label) =>
    ref(await write("definitions", { domainId, entityKind, label, description: label }));
  const [problem, supply, financing, burden, population, context] = await Promise.all([
    define("problem", "Housing affordability"), define("observed_variable", "Supply pressure"),
    define("observed_variable", "Financing pressure"), define("observed_variable", "Rent burden"),
    define("population", "Renting households"), define("context", "Illustrative metropolitan market"),
  ]);
  const claim = await write("claims", {
    domainId, status: "hypothesized", proposition: "Supply and financing pressures may predict rent burden.",
    scope: "Fixed parameters for illustrative model comparison.", participants: [{ entityId: problem.entityId, role: "problem" }],
  });
  const composition = {
    expectedRevision: 1,
    definitions: [problem, supply, financing, burden, population, context].map((value) => ({ ...value, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [],
  };
  await Promise.all([write("membership", { ...composition, frameworkId: left.id }),
    write("membership", { ...composition, frameworkId: right.id })]);
  const parent = (variable, coefficient) => ({ entityId: variable.entityId, coefficient });
  const coverage = { ...annualFixtureCoverage(population), geography: { namespace: "census-geoid", code: "0400000US25" } };
  const equation = (variable, intercept, noiseVariance, parents = []) => scopedEquation({ variable, intercept, noiseVariance, parents }, coverage, "percent");
  const specification = {
    kind: "linear-gaussian", assumptions: "Fixed coefficients and independent residuals within the selected population.",
    population, context, equations: [equation(burden, 1, 9, [parent(supply, 2), parent(financing, -1)]),
      equation(supply, 2, 4), equation(financing, 1, 1, [parent(supply, 0.5)])],
  };
  const base = { domain: domain.slug, framework: left.slug, revision: 2, label: "Supply and financing", specification };
  const saveEquations = (equations, expected) =>
    write("structural-models", { ...base, specification: { ...specification, equations } }, expected);
  const [outcome, root, mediator] = specification.equations;
  await saveEquations([{ ...outcome, noiseVariance: 0 }, root, mediator], 400);
  await saveEquations([outcome, { ...root, parents: [parent(burden, 1)] }, mediator], 422);
  await saveEquations([outcome, root], 422);
  await saveEquations([outcome, root, mediator, root], 422);
  await saveEquations([outcome, root, { ...mediator, parents: [parent(supply, 1e308)] }], 422);
  await saveEquations([equation(problem, 0, 1)], 422);
  await write("structural-models", { ...base, specification: { ...specification, residualCovariance: [] } }, 400);
  const causalAssumptions = {
    causalDirection: "Changes propagate from supply pressure through financing pressure and rent burden in the stated directions.",
    disturbanceIndependence: "The model assumes no common unmodeled causes of the equation disturbances.",
    nonTargetInvariance: "Fixing a target leaves every other equation and disturbance distribution unchanged.",
    interventionTargets: [
      { entityId: supply.entityId, rationale: "The illustrative supply scenario fixes supply pressure directly." },
      { entityId: financing.entityId, rationale: "The illustrative financing scenario fixes financing pressure directly." },
    ],
  };
  const causalModel = { ...base, specification: { ...specification, causalAssumptions } };
  for (const interventionTargets of [
    [causalAssumptions.interventionTargets[0], causalAssumptions.interventionTargets[0]],
    [{ entityId: problem.entityId, rationale: "The problem definition has no equation." }],
  ]) {
    await write("structural-models", {
      ...base, specification: { ...specification, causalAssumptions: { ...causalAssumptions, interventionTargets } },
    }, 422);
  }
  const first = await write("structural-models", causalModel);
  assert.equal(first.revision, 1);
  assert.equal(first.frameworkId, left.id);
  assert.deepEqual(first.specification, causalModel.specification);
  assert.deepEqual((await read(`structural-models/${first.id}`, { revision: 1 })).data, first);
  await read(`structural-models/${first.id}`, { revision: 2 }, 404);
  const alternate = await write("structural-models", {
    ...base, framework: right.slug, label: "Financing only",
    specification: { ...specification, equations: [equation(burden, 1, 9, [parent(financing, 3)]), root, mediator] },
  });
  const example = JSON.parse(await readFile(new URL("../examples/acs-2024-rent-burden.json", import.meta.url), "utf8"));
  const datasetInput = { ...example, domain: domain.slug, metadata: { ...example.metadata, observationCoverage: [
    { rowKey: "0400000US25", transformationSlug: "rent-burden-30-plus", coverage },
  ] } };
  const data = await write("datasets", datasetInput);
  const evidenceQuery = { datasetId: data.datasetId, datasetVersion: data.version };
  const promote = { ...evidenceQuery, target: burden, transformationSlug: "rent-burden-30-plus",
    rowKeys: ["0400000US25", "0100000US"] };
  await write("dataset-evidence", { ...promote, target: problem }, 422);
  await write("dataset-evidence", { ...promote, rowKeys: [...promote.rowKeys, "unknown-row"] }, 422);
  assert.deepEqual((await read("dataset-evidence", evidenceQuery)).data.records, []);
  const { records: evidence } = await write("dataset-evidence", promote);
  assert.deepEqual((await write("dataset-evidence", promote)).records, evidence);
  const [massachusetts] = evidence;
  assert.equal(massachusetts.observation.value, (525676 / 1003668) * 100);
  assert.equal(massachusetts.dataset.sourceSha256, data.sourceSha256);
  assert.equal(massachusetts.dataset.version, 1);
  assert.deepEqual(massachusetts.transformation, data.transformations[0]);
  assert.deepEqual(massachusetts.sourceCells, massachusetts.observation.inputs.map(({ rowKey, columnKey }) =>
    data.rawObservations.find((cell) => cell.rowKey === rowKey && cell.columnKey === columnKey)));
  assert.deepEqual((await read(`dataset-evidence/${massachusetts.id}`)).data, massachusetts);
  const { records: wrongVariable } = await write("dataset-evidence", { ...promote, target: await define("observed_variable", "Unrelated variable") });
  const indicatorInput = JSON.parse(await readFile(new URL("../examples/acs-2024-recent-housing-stock.json", import.meta.url), "utf8"));
  const indicator = await write("datasets", { ...indicatorInput, domain: domain.slug, metadata: { ...indicatorInput.metadata,
    observationCoverage: [{ rowKey: "0400000US25", transformationSlug: "recent-housing-stock-share", coverage }],
  } });
  const { records: supplyEvidence } = await write("dataset-evidence", {
    datasetId: indicator.datasetId, datasetVersion: 1, target: supply,
    transformationSlug: "recent-housing-stock-share", rowKeys: promote.rowKeys,
  });
  const burdenMeasurement = { target: burden, variance: 4, unit: "percent", assumptions: "Illustrative 2 percentage point standard deviation." };
  const supplyMeasurement = { target: supply, variance: 1, unit: "percent", intercept: 4, loading: -2, assumptions: "Illustrative stock-share proxy." };
  const modelInput = (framework, channel) => ({ domain: domain.slug, framework, revision: 2, label: "Gaussian observation channel",
    specification: { kind: "linear-gaussian", version: 1, channel: { ...channel, targetCoverage: coverage } } });
  const measurementModels = await Promise.all([burdenMeasurement, supplyMeasurement].map(async (channel) => {
    const { id, revision } = await write("measurement-models", modelInput(left.slug, channel));
    return { id, revision };
  }));
  const pinnedEvidence = [massachusetts, supplyEvidence[0]];
  const firstCandidate = { domain: domain.slug, framework: left.slug, revision: 2,
    title: "Supply and financing", structuralModel: { id: first.id, revision: 1 },
    structuralEvidenceIds: pinnedEvidence.map(({ id }) => id), measurementModels };
  assert.equal((await write("releases/validate", firstCandidate, 200)).equationCount, 3);
  assert.equal((await write("releases/validate", firstCandidate, 200)).evidenceCount, 2);
  await write("releases/validate", { ...firstCandidate, structuralEvidenceIds: [wrongVariable[0].id] }, 422);
  await write("releases", { ...firstCandidate, binaryFactorGraph: {} }, 400);
  const published = await write("releases", firstCandidate);
  const competing = await write("releases", { ...firstCandidate, framework: right.slug, title: "Financing only",
    structuralModel: { id: alternate.id, revision: 1 } });
  assert.deepEqual(published.snapshot.structuralModel, first);
  assert.deepEqual(competing.snapshot.structuralModel, alternate);
  assert.deepEqual(published.snapshot.structuralEvidence, pinnedEvidence);
  assert.deepEqual(competing.snapshot.structuralEvidence, pinnedEvidence);
  await t.test("compiles immutable measurement model revisions independently of the structural model", async () => {
    const framework = await write("frameworks", { domainId, slug: "measurement-models", name: "Versioned measurements" });
    await write("membership", { ...composition, frameworkId: framework.id });
    const modelInput = (channel) => ({
      domain: domain.slug, framework: framework.slug, revision: 2, label: "Gaussian observation channel",
      specification: { kind: "linear-gaussian", version: 1, channel: { targetCoverage: coverage, ...channel } },
    });
    await write("measurement-models", modelInput({ ...burdenMeasurement, variance: 0 }), 400);
    const burdenModel = await write("measurement-models", modelInput(burdenMeasurement));
    const supplyModel = await write("measurement-models", modelInput(supplyMeasurement));
    const pin = ({ id, revision }) => ({ id, revision });
    assert.equal(burdenModel.revision, 1);
    assert.deepEqual(burdenModel.specification.channel, { ...burdenMeasurement, coverage: { version: 1, target: coverage }, loading: 1, intercept: 0 });

    const candidate = { ...firstCandidate, framework: framework.slug, measurementModels: [pin(burdenModel), pin(supplyModel)] };
    await write("releases/validate", { ...candidate, gaussianMeasurements: [burdenMeasurement, supplyMeasurement] }, 400);
    await write("releases/validate", { ...candidate, measurementModels: [{ id: burdenModel.id }] }, 400);
    await write("releases/validate", { ...candidate, measurementModels: [{ ...pin(burdenModel), revision: 2 }] }, 404);
    const mismatched = await write("measurement-models", modelInput({ ...burdenMeasurement,
      targetCoverage: { population, geography: { namespace: "test", code: "MA" }, temporalResolution: "annual",
        referencePeriod: { start: "2024-01-01", end: "2024-12-31" } } }));
    await write("releases/validate", { ...candidate, measurementModels: [pin(mismatched)] }, 422);
    assert.equal((await write("releases/validate", candidate, 200)).equationCount, 3);
    const versioned = await write("releases", candidate);
    const path = `releases/${versioned.id}`;
    const compiled = (await read(`${path}/compile`)).data;
    assert.deepEqual(compiled.gaussianMeasurements.map(({ source }) => source.measurementModel),
      candidate.measurementModels.map((model) => ({ ...model, specificationVersion: 1 })));

    const query = [["evidenceId", massachusetts.id], ["evidenceId", supplyEvidence[0].id]];
    const { data: historical } = await read(`releases/${published.id}/inference`, query);
    const { data: actual } = await read(`${path}/inference`, query);
    assert.deepEqual(actual.posterior, historical.posterior);
    assert.deepEqual(actual.evidenceScore, historical.evidenceScore);
    const recorded = await recordedConditioning(`${path}/inference`, query, actual);
    assert.deepEqual(recorded.bindings.map(({ measurement }) => measurement.measurementModel),
      compiled.gaussianMeasurements.map(({ source }) => source.measurementModel));

    const update = { ...modelInput({ ...burdenMeasurement, variance: 16 }), modelId: burdenModel.id, expectedRevision: 1 };
    const revised = await write("measurement-models", update);
    await write("measurement-models", update, 409);
    assert.equal(revised.revision, 2);
    assert.deepEqual((await read(`measurement-models/${burdenModel.id}`, { revision: 1 })).data, burdenModel);
    assert.deepEqual((await read(`measurement-models/${burdenModel.id}`)).data, revised);
    assert.deepEqual((await read(`${path}/compile`)).data, compiled);
    assert.deepEqual(await replay(recorded.request, 200, "execution"), recorded);

    await write("membership", { ...composition, expectedRevision: 2, frameworkId: framework.id });
    const successor = await write("releases", { ...candidate, revision: 3, measurementModels: [pin(revised), pin(supplyModel)] });
    const { data: updated } = await read(`releases/${successor.id}/inference`, query);
    assert.deepEqual(updated.model, { ...actual.model, source: { ...actual.model.source, releaseId: successor.id } });
    assert.notDeepEqual(updated.posterior, actual.posterior);
  });
  await t.test("validates typed models, releases, hypotheses, and dataset-backed evidence in sealed graphs", async () => {
    const framework = await write("frameworks", { domainId, slug: "artifact-catalog", name: "Scientific artifacts" });
    const create = (entityKind, label, artifactRecord, status = 201) => write("definitions", {
      domainId, entityKind, label, description: label, artifactRecord,
    }, status);
    const edit = (definition, fields, status = 201) => write("definitions", {
      domainId, definitionId: definition.definitionId, expectedRevision: definition.revision,
      label: definition.label, description: definition.description, ...fields,
    }, status);
    const modelPin = { kind: "structural_model_revision", id: first.id, revision: first.revision };
    const releasePin = { kind: "scientific_release", id: published.id };
    await create("model", "Missing artifact", undefined, 422);
    await create("model", "Missing model revision", { kind: modelPin.kind, id: modelPin.id }, 400);
    await create("model", "Unknown model revision", { ...modelPin, revision: 200 }, 422);
    await create("model", "Release as model", releasePin, 422);
    await create("model", "Gaussian release as binary", { kind: "released_binary_model", id: published.id }, 422);
    await create("scientific_release", "Model as release", modelPin, 422);
    await create("construct", "Model as construct", modelPin, 422);
    const foreignDomain = await write("domains", { slug: `foreign-artifact-${randomUUID()}`, name: "Foreign artifact" });
    for (const [entityKind, artifactRecord] of [["scientific_release", releasePin], ["model", modelPin]]) {
      await write("definitions", { domainId: foreignDomain.id, entityKind, label: "Foreign reference",
        description: "The native artifact belongs to another domain.", artifactRecord }, 422);
    }

    const hypothesisFields = {
      domainId, entityKind: "hypothesis", label: "Higher supply pressure predicts rent burden",
      description: "A directional prediction for renter households.",
    };
    const prediction = {
      prediction: "Rent burden rises with supply pressure.",
      target: { kind: "observed_variable", ...burden },
      falsificationCriterion: "A nonpositive association in comparable observations would contradict the prediction.",
    };
    await write("definitions", hypothesisFields, 422);
    await write("definitions", { ...hypothesisFields, hypothesis: { ...prediction, falsificationCriterion: " " } }, 400);
    await write("definitions", { ...hypothesisFields, hypothesis: { ...prediction, target: { ...prediction.target, kind: "outcome" } } }, 422);
    await write("definitions", { ...hypothesisFields, hypothesis: { ...prediction, target: { ...prediction.target, revision: 2 } } }, 422);
    await write("definitions", { ...hypothesisFields, entityKind: "construct", hypothesis: prediction }, 422);
    await write("definitions", { ...hypothesisFields, domainId: foreignDomain.id, hypothesis: prediction }, 422);
    const evidenceFields = { domainId, entityKind: "evidence_artifact", label: "ACS rent-burden observation",
      description: "Dataset-derived evidence from the published ACS table." };
    const evidenceRecord = { kind: "dataset-derived-observation", id: massachusetts.id };
    const evidenceDetails = { scope: "Massachusetts renters with computed rent-to-income ratios.",
      limitations: "Households with uncomputed ratios are excluded." };
    await write("definitions", { ...evidenceFields, evidenceRecord: { ...evidenceRecord, id: data.datasetId } }, 422);
    await write("definitions", { ...evidenceFields, domainId: foreignDomain.id, evidenceRecord }, 422);
    await write("definitions", { ...evidenceFields, entityKind: "study", evidenceRecord }, 422);
    await write("definitions", { ...evidenceFields, entityKind: "study", evidenceDetails }, 422);
    await write("definitions", { ...evidenceFields, evidenceDetails: { scope: evidenceDetails.scope } }, 400);
    const [hypothesis, model, release, evidenceArtifact] = await Promise.all([
      write("definitions", { ...hypothesisFields, hypothesis: prediction }),
      create("model", "Supply model", modelPin),
      create("scientific_release", "Released supply analysis", releasePin),
      write("definitions", { ...evidenceFields, evidenceRecord, evidenceDetails }),
    ]);
    const reviewedEvidence = await edit(evidenceArtifact, { scientificStatus: "reviewed" });
    assert.deepEqual(reviewedEvidence.evidenceRecord, evidenceRecord);
    assert.deepEqual(reviewedEvidence.evidenceDetails, evidenceDetails);
    await edit(reviewedEvidence, { evidenceRecord: null }, 422);
    assert.equal((await read(`dataset-evidence/${reviewedEvidence.evidenceRecord.id}`)).data.dataset.version, 1);
    assert.equal(hypothesis.scientificStatus, "proposed");
    assert.equal(model.scientificStatus, "specified");
    assert.equal(release.scientificStatus, "published");
    assert.deepEqual(model.artifactRecord, modelPin);
    assert.deepEqual(release.artifactRecord, releasePin);
    assert.deepEqual((await read("definitions", { entityKind: "hypothesis" })).data.nextStatuses, ["proposed"]);
    const member = (definition) => ({ ...ref(definition), role: "references" });
    const definitions = [...composition.definitions, member(hypothesis), member(model), member(release), member(reviewedEvidence)];
    await write("membership", { ...composition, frameworkId: framework.id, definitions });
    const archived = await write("releases", { domain: domain.slug, framework: framework.slug,
      revision: 2, title: "Typed scientific artifacts" });

    const otherPin = { kind: "scientific_release", id: competing.id };
    await edit(release, { artifactRecord: otherPin }, 422);
    await edit(model, { artifactRecord: { ...modelPin, id: alternate.id } }, 422);
    const otherRelease = await create("scientific_release", "Released financing analysis", otherPin);
    const retained = await edit(model, { scientificStatus: "retired" });
    assert.deepEqual(retained.artifactRecord, modelPin);
    const revisedPrediction = { ...prediction, prediction: "Rent burden rises as the financing pressure indicator rises." };
    const revisedHypothesis = await edit(hypothesis, { hypothesis: revisedPrediction });
    const retargetedEvidence = await edit(reviewedEvidence, { evidenceRecord: { ...evidenceRecord, id: evidence[1].id } });
    await write("membership", { ...composition, frameworkId: framework.id, expectedRevision: 2,
      definitions: [...composition.definitions, member(revisedHypothesis), member(retained), member(otherRelease), member(retargetedEvidence)] });
    const graph = (await read("graph", { domain: domain.slug, framework: framework.slug })).data;
    const definitionOf = (snapshot, kind) => snapshot.entities.find((entity) => entity.kind === kind).definition;
    assert.deepEqual(definitionOf(graph, "scientific_release").artifactRecord, otherPin);
    assert.deepEqual(definitionOf(graph, "hypothesis").hypothesis, revisedPrediction);
    assert.deepEqual(definitionOf(graph, "evidence_artifact").evidenceRecord, retargetedEvidence.evidenceRecord);
    const saved = (await read(`releases/${archived.id}`)).data;
    assert.deepEqual(definitionOf(saved.snapshot, "model").artifactRecord, modelPin);
    assert.deepEqual(definitionOf(saved.snapshot, "scientific_release").artifactRecord, releasePin);
    assert.deepEqual(definitionOf(saved.snapshot, "hypothesis").hypothesis, prediction);
    assert.deepEqual(definitionOf(saved.snapshot, "evidence_artifact").evidenceRecord, evidenceRecord);
    assert.deepEqual(definitionOf(saved.snapshot, "evidence_artifact").evidenceDetails, evidenceDetails);
    assert.equal(saved.snapshotSha256, archived.snapshotSha256);
    assert.equal(saved.snapshot.claims[0].id, claim.claimId);
  });
  await t.test("validates and seals artifacts, then retires their definitions without rewriting archived releases", async () => {
    const framework = await write("frameworks", { domainId, slug: "artifact-lifecycle", name: "Artifact lifecycle" });
    const create = (entityKind, label, fields) => write("definitions", { domainId, entityKind, label, description: label, ...fields });
    const edit = (record, scientificStatus, fields, status = 201) => write("definitions", {
      domainId, definitionId: record.definitionId, expectedRevision: record.revision, label: record.label,
      description: record.description, scientificStatus, ...fields,
    }, status);
    const hypothesisProperties = {
      prediction: "Rent burden rises with supply pressure.",
      target: { kind: "observed_variable", ...burden },
      falsificationCriterion: "A nonpositive association in comparable observations contradicts the prediction.",
    };
    const [hypothesis, evidenceArtifact, model, releaseArtifact] = await Promise.all([
      create("hypothesis", "Supply prediction", { hypothesis: hypothesisProperties }),
      create("evidence_artifact", "ACS evidence", { evidenceRecord: { kind: "dataset-derived-observation", id: massachusetts.id } }),
      create("model", "Supply model", { artifactRecord: { kind: "structural_model_revision", id: first.id, revision: first.revision } }),
      create("scientific_release", "Initial supply release", { artifactRecord: { kind: "scientific_release", id: published.id } }),
    ]);
    await edit(hypothesis, "sealed", {}, 422);
    const validatedHypothesis = await edit(hypothesis, "validated");
    assert.deepEqual((await read("definitions", { entityKind: "hypothesis", scientificStatus: "validated" })).data.nextStatuses.sort(),
      ["in_revision", "retired", "sealed"]);
    const revisedPrediction = { ...hypothesisProperties, prediction: "A higher supply-pressure indicator predicts higher rent burden." };
    await edit(validatedHypothesis, "sealed", { hypothesis: revisedPrediction }, 422);
    const sealedHypothesis = await edit(validatedHypothesis, "sealed");
    await edit(sealedHypothesis, "sealed", { hypothesis: revisedPrediction }, 422);
    const inRevision = await edit(sealedHypothesis, "in_revision", { hypothesis: revisedPrediction });
    const resealedHypothesis = await edit(await edit(inRevision, "validated"), "sealed");
    assert.deepEqual(resealedHypothesis.hypothesis, revisedPrediction);

    const reviewed = await edit(evidenceArtifact, "reviewed");
    await edit(reviewed, "validated", {}, 422);
    const validatedEvidence = await edit(reviewed, "validated", {
      evidenceDetails: { scope: "Massachusetts renter households with a computed ratio.", limitations: "Uncomputed ratios are excluded." },
    });
    const sealedEvidence = await edit(validatedEvidence, "sealed");
    const sealedModel = await edit(await edit(model, "validated"), "sealed");
    const members = [sealedHypothesis, sealedEvidence, sealedModel, releaseArtifact];
    const definitions = [...composition.definitions, ...members.map((item) => ({ ...ref(item), role: "adopts" }))];
    const membership = { ...composition, frameworkId: framework.id, definitions };
    await write("membership", membership);
    const selector = { domain: domain.slug, framework: framework.slug };
    const archived = await write("releases", { ...selector, revision: 2, title: "Sealed artifacts" });
    assert.equal(archived.validation.rulesVersion, 2);
    const compiled = await read(`releases/${archived.id}/compile`);
    await write("membership", { ...membership, expectedRevision: 2 });
    await edit(resealedHypothesis, "retired", { hypothesis: hypothesisProperties }, 422);
    const retired = await edit(resealedHypothesis, "retired");
    await edit(retired, "in_revision", {}, 422);
    const retiredRelease = await edit(releaseArtifact, "retired");
    assert.equal(retiredRelease.scientificStatus, "retired");

    const preview = (await read("releases/validate", { ...selector, revision: 3 })).data.validation;
    assert.equal(preview.valid, false);
    assert.ok(preview.issues.some((issue) => issue.includes(hypothesis.label)));
    const rejected = await write("releases", { ...selector, revision: 3, title: "Retired adoptions" }, 422);
    assert.match(rejected.error, /only be included as a reference/);
    const rejectedSeal = await write("membership", { ...membership, expectedRevision: 3 }, 422);
    assert.match(rejectedSeal.error, /only be included as a reference/);
    await write("membership", { ...membership, expectedRevision: 3, definitions: [
      ...composition.definitions,
      ...[retired, sealedEvidence, sealedModel, retiredRelease].map((item) => ({
        ...ref(item), role: item.scientificStatus === "retired" ? "references" : "adopts",
      })),
    ] });
    const successor = await write("releases", { ...selector, revision: 4, title: "Retired artifacts referenced" });
    assert.equal(successor.previousReleaseId, archived.id);
    assert.equal(successor.snapshot.entities.find(({ id }) => id === hypothesis.entityId).membershipRole, "references");
    assert.deepEqual((await read(`releases/${archived.id}`)).data, archived);
    assert.equal((await read(`releases/${archived.id}/compile`)).text, compiled.text);
  });
  await write("datasets", { ...datasetInput, expectedVersion: 1, label: "Reissued example" });
  assert.deepEqual((await read(`releases/${published.id}`)).data.snapshot.structuralEvidence, pinnedEvidence);

  const compiledPath = `releases/${published.id}/compile`;
  const original = await read(compiledPath);
  const compiled = original.data;
  assert.equal(compiled.compiler.mode, "linear-gaussian");
  assert.deepEqual({ mean: compiled.joint.mean, covariance: compiled.joint.covariance }, executionReference.gaussian.prior);
  assert.equal(compiled.binaryFactorGraph, undefined);
  assert.deepEqual(compiled.structuralEvidence, pinnedEvidence);
  assert.deepEqual(compiled.joint, {
    entityIds: [supply.entityId, financing.entityId, burden.entityId],
    mean: [2, 2, 3], covariance: [[4, 2, 6], [2, 2, 2], [6, 2, 19]],
  });
  assert.deepEqual(sourceArtifact(published, compiled.source), first);
  assert.equal(sourceArtifact(published, compiled.variables[0].source).id, supply.definitionId);
  const alternateCompiled = (await read(`releases/${competing.id}/compile`)).data;
  assert.deepEqual(alternateCompiled.joint, {
    entityIds: compiled.joint.entityIds, mean: [2, 2, 7], covariance: [[4, 2, 6], [2, 2, 6], [6, 6, 27]],
  });
  const inferencePath = `releases/${published.id}/inference`;
  await read(inferencePath, null, 400);
  await read(inferencePath, { evidenceId: randomUUID() }, 422);
  await read(inferencePath, [["evidenceId", massachusetts.id], ["evidenceId", evidence[1].id]], 422);
  const conditioned = (await read(inferencePath, { evidenceId: massachusetts.id })).data;
  assertExecutionReference(conditioned, executionReference.gaussian.conditioned);
  const recorded = await recordedConditioning(inferencePath, [["evidenceId", massachusetts.id]], conditioned);
  const pin = recorded.request.evidence[0];
  assert.deepEqual(pin.dataset, { id: massachusetts.dataset.id, version: massachusetts.dataset.version,
    sourceSha256: massachusetts.dataset.sourceSha256 });
  assert.equal(pin.observation.transformationVersion, massachusetts.observation.transformationVersion);
  assert.deepEqual(recorded.bindings[0].measurement, conditioned.measurements[0].source);
  for (const field of ["runtime", "compiler", "method"]) {
    const identity = { ...recorded.request.identity, [field]: { ...recorded.request.identity[field], version: 999 } };
    assert.match((await replay({ ...recorded.request, identity }, 422, "execution")).error,
      new RegExp(`recorded ${field} identity is unavailable`));
  }
  assert.match((await replay({ ...recorded.request, evidence: [{ ...pin,
    dataset: { ...pin.dataset, sourceSha256: "0".repeat(64) } }] }, 422, "execution")).error, /evidence does not match/);
  assert.match((await replay({ ...recorded.request, release: { ...recorded.request.release,
    snapshotSha256: "0".repeat(64) } }, 422, "execution")).error, /snapshot fingerprint/);
  assert.deepEqual(conditioned.posterior.entityIds, compiled.joint.entityIds);
  assert.equal(conditioned.release.snapshotSha256, published.snapshotSha256);
  const difference = massachusetts.observation.value - 3;
  assert.equal(conditioned.posterior.kind, "gaussian-joint");
  assert.deepEqual(conditioned.evidence, [massachusetts]);
  assert.equal(conditioned.evidenceScore.kind, "log-density");
  assert.ok(Math.abs(conditioned.evidenceScore.value + 0.5 * (Math.log(2 * Math.PI * 23) + difference ** 2 / 23)) < 1e-12);
  assert.ok(Math.abs(conditioned.posterior.mean[0] - (2 + 6 * difference / 23)) < 1e-12);
  assert.ok(Math.abs(conditioned.posterior.covariance[2][2] - 19 * 4 / 23) < 1e-12);
  assert.deepEqual(sourceArtifact(published, conditioned.measurements[0].source), published.snapshot.gaussianMeasurements[0]);
  const comparisonPath = "inference/structural-model-comparison";
  const comparisonPins = { numeratorReleaseId: published.id, denominatorReleaseId: competing.id, evidenceId: massachusetts.id };
  const comparison = (await read(comparisonPath, comparisonPins)).data;
  assert.deepEqual(await replay(comparison.inputs), comparison);
  assertReferenceNumbers([comparison.comparison.logBayesFactor], [executionReference.gaussian.comparisonLogBayesFactor]);
  assert.deepEqual(comparison.numerator, conditioned);
  assert.deepEqual(comparison.denominator.evidence, conditioned.evidence);
  assert.notEqual(comparison.numerator.posterior.mean[1], comparison.denominator.posterior.mean[1]);
  assert.equal(comparison.comparison.logBayesFactor, comparison.numerator.evidenceScore.value - comparison.denominator.evidenceScore.value);
  await read(comparisonPath, { ...comparisonPins, denominatorReleaseId: published.id }, 400);
  await t.test("applies explicit model priors and preserves the evidence likelihoods", async () => {
    assert.deepEqual(comparison.comparison.modelPriors, { numerator: 0.5, denominator: 0.5 });
    const { metricContext, ...legacyInputs } = comparison.inputs;
    const { uncertaintyReport, ...legacyComparison } = comparison;
    delete legacyInputs.uncertaintyVersion;
    assert.equal(uncertaintyReport.components.posterior.status, "quantified");
    assert.equal(uncertaintyReport.components.modelSelection.quantities[0].pointer, "/comparison/modelPosteriors");
    assert.equal(uncertaintyReport.components.parameter.status, "unavailable");
    assert.equal(metricContext.version, 1);
    assert.equal(metricContext.validation.predictiveValidation, "not-performed");
    assert.equal(metricContext.metrics.logEvidence.method.id, comparison.inputs.scoring);
    assert.deepEqual(metricContext.scope.evidence.map(({ target, coverage, unit }) => ({ target, coverage, unit })),
      [{ target: massachusetts.target, coverage: massachusetts.observation.coverage, unit: massachusetts.observation.unit }]);
    assert.deepEqual(await replay(legacyInputs), { ...legacyComparison, inputs: legacyInputs });
    const tamperedMetric = structuredClone(comparison.inputs);
    tamperedMetric.metricContext.metrics.modelPosteriors.method.version++;
    await replay(tamperedMetric, 422);
    const prior = { numeratorModelPrior: "0.75", modelPriorRationale: "Preexisting studies favor the supply mechanism." };
    const weighted = (await read(comparisonPath, { ...comparisonPins, ...prior })).data;
    assert.deepEqual(await replay(weighted.inputs), weighted);
    assert.deepEqual(weighted.numerator, comparison.numerator);
    assert.deepEqual(weighted.denominator, comparison.denominator);
    assert.equal(weighted.comparison.logBayesFactor, comparison.comparison.logBayesFactor);
    assert.deepEqual(weighted.comparison.modelPriors, { numerator: 0.75, denominator: 0.25 });
    assert.equal(weighted.comparison.modelPriorRationale, prior.modelPriorRationale);
    const { numerator, denominator } = weighted.comparison.modelPosteriors;
    assert.ok(Math.abs(Math.log(numerator / denominator) - weighted.comparison.logBayesFactor - Math.log(3)) < 1e-12);
    const reverse = (await read(comparisonPath, {
      ...comparisonPins, ...prior, numeratorReleaseId: competing.id, denominatorReleaseId: published.id, numeratorModelPrior: "0.25",
    })).data;
    assert.ok(Math.abs(reverse.comparison.modelPosteriors.numerator - denominator) < 1e-12);
    assert.ok(Math.abs(reverse.comparison.modelPosteriors.denominator - numerator) < 1e-12);
    const reversedReplay = await replay(reverseModels(weighted.inputs));
    assert.deepEqual(reversedReplay.numerator, weighted.denominator);
    assert.deepEqual(reversedReplay.denominator, weighted.numerator);
    assert.deepEqual(reversedReplay.inputs.modelPrior, weighted.inputs.modelPrior);
    assert.equal(reversedReplay.comparison.logBayesFactor, -weighted.comparison.logBayesFactor);
    assert.deepEqual(reversedReplay.comparison.modelPosteriors, { numerator: denominator, denominator: numerator });
    for (const input of [
      { numeratorModelPrior: "0.75" },
      { modelPriorRationale: prior.modelPriorRationale },
      { ...prior, modelPriorRationale: " " },
      ...["", "0", "1", "1.01", "-0.1", "NaN"].map((numeratorModelPrior) => ({ ...prior, numeratorModelPrior })),
    ]) {
      await read(comparisonPath, { ...comparisonPins, ...input }, 400);
    }
    await read(comparisonPath, [...Object.entries({ ...comparisonPins, ...prior }), ["numeratorModelPrior", "0.5"]], 400);
  });
  const jointPins = [["evidenceId", massachusetts.id], ["evidenceId", supplyEvidence[0].id]];
  const jointInference = (await read(inferencePath, jointPins)).data;
  assertExecutionReference(jointInference, executionReference.gaussian.ordered);
  assert.deepEqual(jointInference.evidence.map(({ id }) => id), jointPins.map(([, id]) => id));
  assert.deepEqual(jointInference.posterior.entityIds, compiled.joint.entityIds);
  const supplyMean = conditioned.posterior.mean[0];
  const supplyVariance = conditioned.posterior.covariance[0][0];
  const indicatorVariance = 4 * supplyVariance + 1;
  const indicatorResidual = supplyEvidence[0].observation.value - (4 - 2 * supplyMean);
  assert.ok(Math.abs(jointInference.posterior.mean[0] - (supplyMean - 2 * supplyVariance * indicatorResidual / indicatorVariance)) < 1e-12);
  assert.ok(Math.abs(jointInference.evidenceScore.value - (conditioned.evidenceScore.value -
    0.5 * (Math.log(2 * Math.PI * indicatorVariance) + indicatorResidual ** 2 / indicatorVariance))) < 1e-12);
  const shuffled = (await read(inferencePath, [...jointPins].reverse())).data;
  assert.ok(Math.abs(shuffled.evidenceScore.value - jointInference.evidenceScore.value) < 1e-12);
  await read(inferencePath, [["evidenceId", massachusetts.id], ["evidenceId", supplyEvidence[1].id]], 422);
  const jointComparison = (await read(comparisonPath, [
    ["numeratorReleaseId", published.id], ["denominatorReleaseId", competing.id], ...jointPins,
  ])).data;
  assert.deepEqual(jointComparison.numerator, jointInference);
  assert.equal(jointComparison.evidenceIds.length, 2);
  assert.deepEqual(jointComparison.inputs.evidenceIds, [massachusetts.id, supplyEvidence[0].id]);

  async function forecast(body, status = 200, releaseId = published.id, search = "") {
    const url = new URL(`/api/knowledge/releases/${releaseId}/intervention-forecast${search}`, baseUrl);
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    assert.equal(response.status, status, text);
    return JSON.parse(text);
  }
  const fixFinancing = { assignments: [{ entityId: financing.entityId, value: 5 }] };
  const intervention = await forecast(fixFinancing);
  assertInterventionReference(intervention, "direct", interventionReference.direct.forecasts.intervention);
  assert.equal(intervention.method.kind, "linear-gaussian-hard-intervention");
  assert.equal(intervention.release.snapshotSha256, published.snapshotSha256);
  assert.equal(intervention.model.id, first.id);
  assert.equal(intervention.model.revision, 1);
  assert.deepEqual(intervention.causalAssumptions, causalAssumptions);
  assert.deepEqual(intervention.baseline, compiled.joint);
  assert.deepEqual(intervention.intervened, {
    entityIds: compiled.joint.entityIds, mean: [2, 5, 0], covariance: [[4, 0, 8], [0, 0, 0], [8, 0, 25]],
  });
  assert.deepEqual(intervention.meanChanges, [0, 3, -3]);
  // Conditioning on financing pressure would update its upstream cause as well.
  const conditionedSupplyMean = compiled.joint.mean[0] + compiled.joint.covariance[0][1] /
    compiled.joint.covariance[1][1] * (5 - compiled.joint.mean[1]);
  assert.equal(conditionedSupplyMean, 5);
  assert.notEqual(intervention.intervened.mean[0], conditionedSupplyMean);

  const simultaneous = await forecast({ assignments: [{ entityId: supply.entityId, value: 4 }, ...fixFinancing.assignments] });
  assertInterventionReference(simultaneous, "direct", interventionReference.direct.forecasts.simultaneous);
  assert.deepEqual(simultaneous.intervened.mean, [4, 5, 4]);
  assert.deepEqual(simultaneous.intervened.covariance, [[0, 0, 0], [0, 0, 0], [0, 0, 9]]);
  const zero = await forecast({ assignments: [{ entityId: financing.entityId, value: 0 }] });
  assertInterventionReference(zero, "direct", interventionReference.direct.forecasts.zero);
  assert.deepEqual(zero.intervened.mean, [2, 0, 5]);
  await forecast({}, 400);
  await forecast({ assignments: [] }, 400);
  await forecast({ assignments: [...fixFinancing.assignments, ...fixFinancing.assignments] }, 400);
  await forecast({ assignments: [{ entityId: financing.entityId, value: "5" }] }, 400);
  await forecast({ assignments: [{ entityId: supply.entityId, value: Number.MAX_VALUE }] }, 422);
  await forecast({ assignments: [{ entityId: burden.entityId, value: 5 }] }, 422);
  await forecast({ ...fixFinancing, evidenceIds: [randomUUID()] }, 400);
  await forecast(fixFinancing, 400, published.id, `?evidenceId=${randomUUID()}`);
  await forecast(fixFinancing, 422, competing.id);

  const edit = { ...base, modelId: first.id, expectedRevision: 1, label: "Revised assumptions" };
  const revised = await write("structural-models", edit);
  assert.equal(revised.id, first.id);
  assert.equal(revised.revision, 2);
  assert.equal(revised.specification.causalAssumptions, undefined);
  await write("structural-models", edit, 409);
  assert.deepEqual((await read(`structural-models/${first.id}`)).data, revised);
  assert.equal((await read(compiledPath)).text, original.text);
  assert.deepEqual(await forecast(fixFinancing), intervention);

  await write("definitions", { domainId, definitionId: burden.definitionId, expectedRevision: 1,
    label: "Revised rent burden", description: "Updated coding of the observed value." });
  await write("membership", { ...composition, frameworkId: left.id, expectedRevision: 2,
    definitions: composition.definitions.map((value) => value.entityId === burden.entityId ? { ...value, revision: 2 } : value) });
  await write("releases", { ...firstCandidate, revision: 3 }, 422);

  const successorComposition = await write("membership", { ...composition, frameworkId: right.id, expectedRevision: 2 });
  const causalAlternate = await write("structural-models", {
    ...base, framework: right.slug, revision: successorComposition.revision, modelId: alternate.id, expectedRevision: 1,
    specification: { ...alternate.specification, causalAssumptions },
  });
  const replayRelease = await write("releases", { ...firstCandidate, framework: right.slug,
    revision: successorComposition.revision, title: "Financing replay", structuralModel: { id: alternate.id, revision: causalAlternate.revision } });
  const laterInput = JSON.parse(await readFile(new URL("../examples/acs-2025-massachusetts-rent-burden.json", import.meta.url), "utf8"));
  const later = await write("datasets", { ...laterInput, domain: domain.slug });
  const { records: [laterOutcome] } = await write("dataset-evidence", {
    datasetId: later.datasetId, datasetVersion: 1, target: burden, rowKeys: ["0400000US25"],
    transformationSlug: "rent-burden-30-plus",
  });
  const evaluationPath = "structural-intervention-evaluations";
  const evaluationInput = {
    slug: `evaluation-${randomUUID()}`, firstReleaseId: published.id, secondReleaseId: replayRelease.id,
    outcomeEvidenceId: laterOutcome.id, anchorEvidenceIds: [massachusetts.id, supplyEvidence[0].id],
    policy: { label: "Test policy", jurisdiction: "Massachusetts", effectiveDate: "2025-02-02",
      implementation: "Illustrative operating scenario.", implementationSourceUrl: "https://example.org/policy", reportedResults: [] },
    scenario: { changes: [{ entityId: supply.entityId, change: -0.1 }, { entityId: financing.entityId, change: 0 }],
      assumptions: "Fix both pressures and lower supply pressure.", sourceUrl: "https://example.org/scenario" },
    design: "Retrospective test replay.", limitations: "No comparison population.",
  };
  await write(evaluationPath, { ...evaluationInput, outcomeEvidenceId: massachusetts.id }, 400);
  await write(evaluationPath, { ...evaluationInput, secondReleaseId: competing.id }, 422);
  const evaluation = await write(evaluationPath, evaluationInput);
  assert.equal(evaluation.snapshot.kind, "retrospective-replay");
  assert.deepEqual(evaluation.snapshot.outcome, laterOutcome);
  assert.deepEqual(evaluation.snapshot.anchorEvidence.map(({ id }) => id), evaluationInput.anchorEvidenceIds);
  const [leftForecast, rightForecast] = evaluation.snapshot.forecasts;
  assert.equal(leftForecast.release.snapshotSha256, published.snapshotSha256);
  assert.equal(rightForecast.release.snapshotSha256, replayRelease.snapshotSha256);
  assert.ok(Math.abs(leftForecast.forecastChange + 0.2) < 1e-12);
  assert.equal(rightForecast.forecastChange, 0);
  assert.equal(leftForecast.observedMinusForecast, laterOutcome.observation.value - leftForecast.forecastMean);
  assert.deepEqual((await read(evaluationPath, { slug: evaluationInput.slug })).data, evaluation);
  const retrospectiveInputs = evaluation.snapshot.comparisonInputs;
  assert.equal(retrospectiveInputs.version, 2);
  assert.equal(retrospectiveInputs.metricContext.validation.predictionInputs, "pinned-forecast-executions");
  for (const [index, { forecastExecution, release }] of retrospectiveInputs.forecasts.entries()) {
    const original = evaluation.snapshot.forecasts[index];
    assert.deepEqual(forecastExecution, original.forecastExecution);
    assert.deepEqual(forecastExecution.anchor.release, release);
    assert.deepEqual(forecastExecution.anchor.evidence.map(({ id }) => id), evaluationInput.anchorEvidenceIds);
    assert.deepEqual(forecastExecution.reference.configuration.assignments, original.referenceAssignments);
    assert.deepEqual(forecastExecution.intervention.configuration.assignments, original.interventionAssignments);
    assert.equal(forecastExecution.measurement.source.snapshotPointer, original.measurement.source.snapshotPointer);
  }
  assert.deepEqual(Object.keys(retrospectiveInputs.metricContext.metrics), ["observedMinusForecast"]);
  assert.equal(retrospectiveInputs.metricContext.validation.procedure, "retrospective-scenario-outcome-evaluation-v1");
  const retrospectiveReplay = await replay(retrospectiveInputs);
  assertReferenceNumbers(retrospectiveReplay.scores.map(({ observedMinusForecast }) => observedMinusForecast),
    interventionReference.replayScores.retrospective);
  assert.deepEqual(retrospectiveReplay.inputs, retrospectiveInputs);
  assert.deepEqual(retrospectiveReplay.scores, evaluation.snapshot.forecasts.map(({ release, observedMinusForecast }) =>
    ({ releaseId: release.id, observedMinusForecast })));
  const reversedRetrospective = await replay({ ...retrospectiveInputs, forecasts: [...retrospectiveInputs.forecasts].reverse() });
  assert.deepEqual(reversedRetrospective.scores, [...retrospectiveReplay.scores].reverse());
  const absentExecution = structuredClone(retrospectiveInputs);
  delete absentExecution.forecasts[0].forecastExecution;
  await replay(absentExecution, 400);
  const alteredAnchor = structuredClone(retrospectiveInputs);
  alteredAnchor.forecasts[0].forecastExecution.anchor.evidence[0].observation.value++;
  assert.match((await replay(alteredAnchor, 422)).error, /recorded execution evidence/);
  const alteredMeasurement = structuredClone(retrospectiveInputs);
  alteredMeasurement.forecasts[0].forecastExecution.measurement.source.snapshotPointer = "/different-measurement";
  assert.match((await replay(alteredMeasurement, 422)).error, /forecast measurement/);
  const alteredIntervention = structuredClone(retrospectiveInputs);
  alteredIntervention.forecasts[0].forecastExecution.intervention.configuration.assignments[0].value++;
  assert.match((await replay(alteredIntervention, 422)).error, /recorded execution configuration/);
  const alteredMethod = structuredClone(retrospectiveInputs);
  alteredMethod.forecasts[0].forecastExecution.intervention.identity.method.version++;
  assert.match((await replay(alteredMethod, 422)).error, /recorded method identity/);
  const alteredSummary = structuredClone(retrospectiveInputs);
  const forgedForecast = alteredSummary.forecasts[0];
  const { measurementVariance, processVariance } = forgedForecast.varianceComponents;
  const radius = 1.959963984540054 * Math.sqrt(measurementVariance + processVariance);
  forgedForecast.forecastMean += 1;
  forgedForecast.predictiveInterval95 = { lower: forgedForecast.forecastMean - radius, upper: forgedForecast.forecastMean + radius };
  Object.assign(forgedForecast.uncertaintyReport.components.predictive.quantities[0], forgedForecast.predictiveInterval95);
  assert.match((await replay(alteredSummary, 422)).error, /regenerated prediction/);

  await t.test("attributes shared Gaussian disturbance paths after a fixed assignment", async () => {
    const mediator = await define("construct", "Independent test mediator");
    const framework = await write("frameworks", { domainId, slug: "variance-trace", name: "Variance trace fixture" });
    await write("membership", { ...composition, frameworkId: framework.id,
      definitions: [...composition.definitions, { ...mediator, role: "adopts" }] });
    const model = await write("structural-models", { ...base, framework: framework.slug, label: "Shared disturbance paths",
      specification: { ...specification, causalAssumptions, equations: [
        equation(burden, 0, 9, [parent(supply, 2), parent(mediator, -1), parent(financing, -1)]),
        root, equation(mediator, 0, 1, [parent(supply, 0.5)]), equation(financing, 0, 1),
      ] } });
    const { id, revision } = await write("measurement-models", modelInput(framework.slug, { ...burdenMeasurement, loading: -2 }));
    const release = await write("releases", { ...firstCandidate, framework: framework.slug, title: "Shared paths variance fixture",
      structuralModel: { id: model.id, revision: model.revision }, measurementModels: [{ id, revision }, measurementModels[1]] });
    const slug = `variance-trace-${randomUUID()}`;
    const { snapshot } = await write(evaluationPath, { ...evaluationInput, slug, secondReleaseId: release.id,
      scenario: { ...evaluationInput.scenario, assumptions: "Fix just financing pressure and retain the shared supply paths.",
        changes: [{ entityId: financing.entityId, change: 1 }] } });
    const query = new URLSearchParams({ trace: "forecast-score", retrospective: slug });
    const { trace } = await postInference(`comparison/replay?${query}`, snapshot.comparisonInputs);
    const { varianceTrace } = trace.predictions[1];
    const expected = {
      [supply.entityId]: 36, [mediator.entityId]: 4, [financing.entityId]: 0, [burden.entityId]: 36,
    };
    // The two supply paths give 2 - 0.5 before applying a supply SD of 2 and a measurement loading of -2.
    assert.deepEqual(Object.fromEntries(varianceTrace.disturbances.map(({ variableId, variance }) => [variableId, variance])), expected);
    assert.deepEqual(varianceTrace.disturbances.filter(({ fixed }) => fixed).map(({ variableId }) => variableId), [financing.entityId]);
    assert.equal(varianceTrace.processVariance, 76);
    assert.equal(varianceTrace.measurement.variance, 4);
    assert.equal(varianceTrace.totalVariance, 80);
    const radius = 1.959963984540054 * Math.sqrt(80);
    const { forecastMean } = snapshot.forecasts[1];
    assert.deepEqual(varianceTrace.predictiveInterval95, { lower: forecastMean - radius, upper: forecastMean + radius });
    const { output } = await replay(snapshot.forecasts[1].forecastExecution.intervention, 200, "execution");
    const index = output.baseline.entityIds.indexOf(burden.entityId);
    assert.equal(output.baseline.covariance[index][index], 20);
    assert.equal(output.intervened.covariance[index][index], 19);
  });

  await t.test("registers and reviews a prospective ADU forecast without changing its scientific inputs", async () => {
    const path = "adu-forecasts";
    const year = Number(new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/New_York" }).format(new Date()));
    const forecastSlug = `prospective-${randomUUID()}`;
    const input = {
      action: "register", slug: forecastSlug, outcomeYear: year, firstReleaseId: published.id,
      secondReleaseId: replayRelease.id, anchorEvidenceIds: evaluationInput.anchorEvidenceIds, scenario: evaluationInput.scenario,
    };
    assert.equal((await send(path, input, false)).status, 401);
    await write(path, { ...input, outcomeYear: year - 1 }, 422);
    const record = await write(path, input);
    assert.equal(record.snapshot.outcome.year, year);
    assert.equal(record.snapshot.scoring, "absolute-error-and-95-percent-coverage-v1");
    assert.deepEqual(record.snapshot.anchorEvidence.map(({ id }) => id), input.anchorEvidenceIds);
    assert.deepEqual(record.snapshot.forecasts.map(({ release, forecastMean, predictiveInterval95 }) =>
      ({ release, forecastMean, predictiveInterval95 })), evaluation.snapshot.forecasts.map(({ release, forecastMean, predictiveInterval95 }) =>
      ({ release, forecastMean, predictiveInterval95 })));
    assert.deepEqual((await read(path, { slug: forecastSlug })).data, { ...record, reports: [], review: null });
    const [listed] = (await read(path, { domain: domain.slug })).data.forecasts;
    assert.equal(listed.slug, forecastSlug);
    assert.equal(listed.reviewed, false);
    const amendment = await write(path, { ...input, supersedesSlug: forecastSlug, slug: `${forecastSlug}-amended`,
      scenario: { ...input.scenario, assumptions: "Amended assumptions before importing outcomes." } });
    assert.equal(amendment.supersedesId, record.id);
    await write(path, { ...input, supersedesSlug: forecastSlug, slug: `${forecastSlug}-competing-amendment` }, 409);

    const reportInput = {
      action: "implementation", forecastSlug, slug: "first-report", sourceUrl: "https://example.org/implementation-report",
      periodStart: `${year}-01-01`, periodEnd: `${year}-06-30`, implementation: "Some permitted units were delivered.",
      deviations: "Occupancy lagged the scenario because several projects were still under construction.",
    };
    await write(path, { ...reportInput, periodStart: `${year}-02-30` }, 400);
    const report = await write(path, reportInput);
    await write(path, reportInput, 409);
    const structured = {
      ...reportInput, slug: "corrected-report", kind: "implementation", supersedesSlug: report.slug,
      measurements: [{ measure: "Reported permits", value: 3, unit: "units", precision: "reported",
        coverage: "Reporting municipalities", sourceUrl: reportInput.sourceUrl }],
      unknowns: [{ item: "Occupancy", reason: "Occupancy reports remain incomplete." }],
      deviations: [{ assumption: "Occupied units", status: "undetermined", explanation: "Permits do not establish occupancy." }],
      coverageGaps: [{ dimension: "geography", excluded: "Nonresponding municipalities", implication: "Unreported activity is unknown." }],
    };
    const corrected = await write(path, structured);
    assert.equal(corrected.supersedesId, report.id);
    assert.deepEqual(corrected.snapshot.planned.scenario, record.snapshot.protocol.scenario);
    const historical = await write(path, {
      ...structured, forecastSlug: amendment.slug, slug: "historical-context", kind: "historical-context", supersedesSlug: undefined,
      periodStart: `${year - 1}-01-01`, periodEnd: `${year - 1}-06-30`,
    });
    assert.equal(historical.snapshot.kind, "historical-context");

    const [header, maRow] = laterInput.sourceText.trimEnd().split("\n");
    const fixture = {
      ...laterInput, domain: domain.slug, slug: "prospective-test-outcomes", source: "Synthetic outcome for end-to-end testing",
      metadata: { ...laterInput.metadata, sourceUrl: record.snapshot.outcome.sourceUrl,
        collectionPeriod: record.snapshot.outcome.collectionPeriod },
      sourceText: [header, maRow, maRow.replace("0400000US25", "0400000US09"), ""].join("\n"),
    };
    const testOutcome = await write("datasets", fixture);
    const promoteOutcome = {
      datasetId: testOutcome.datasetId, datasetVersion: 1, target: burden, transformationSlug: "rent-burden-30-plus",
      rowKeys: ["0400000US25", "0400000US09"],
    };
    const { records: [eligibleOutcome, wrongGeography] } = await write("dataset-evidence", promoteOutcome);
    const wrongPeriodDataset = await write("datasets", {
      ...fixture, slug: "prospective-wrong-period", metadata: { ...fixture.metadata, collectionPeriod: `April through June ${year}` },
    });
    const { records: [wrongPeriod] } = await write("dataset-evidence", {
      ...promoteOutcome, datasetId: wrongPeriodDataset.datasetId, rowKeys: ["0400000US25"],
    });
    const reviewInput = { action: "review", forecastSlug, outcomeEvidenceId: eligibleOutcome.id,
      limitations: "The statewide sample includes Boston and outcome variation from other policies." };
    await write(path, { ...input, slug: `${forecastSlug}-too-late` }, 422);
    await write(path, { ...reviewInput, forecastSlug: amendment.slug }, 422);
    await write(path, { ...reviewInput, outcomeEvidenceId: wrongGeography.id }, 422);
    await write(path, { ...reviewInput, outcomeEvidenceId: wrongPeriod.id }, 422);
    const review = await write(path, reviewInput);
    assert.deepEqual(review.snapshot.reports, [corrected]);
    assert.deepEqual(review.snapshot.outcome, eligibleOutcome);
    const prospectiveInputs = review.snapshot.comparisonInputs;
    const { metricContext, ...legacyInputs } = prospectiveInputs;
    assert.equal(prospectiveInputs.version, 2);
    assert.deepEqual(prospectiveInputs.forecasts.map(({ forecastExecution }) => forecastExecution),
      record.snapshot.forecasts.map(({ forecastExecution }) => forecastExecution));
    legacyInputs.version = 1;
    delete legacyInputs.uncertaintyVersion;
    legacyInputs.forecasts = legacyInputs.forecasts.map(({ release, forecastMean, predictiveInterval95 }) => ({ release, forecastMean, predictiveInterval95 }));
    assert.equal(metricContext.validation.procedure, "registered-forecast-outcome-evaluation-v1");
    assert.equal(metricContext.validation.evaluatedOutcomeCount, 1);
    assert.deepEqual(metricContext.scope.outcome.target, eligibleOutcome.target);
    assert.equal(metricContext.scope.outcome.dataset.sourceSha256, eligibleOutcome.dataset.sourceSha256);
    assert.equal(metricContext.metrics.withinPredictiveInterval.method.id, "inclusive-95-percent-interval-membership");
    const [recorded] = prospectiveInputs.forecasts;
    const { components } = recorded.uncertaintyReport;
    assert.equal(components.measurement.quantities[0].value, recorded.varianceComponents.measurementVariance);
    assert.equal(components.process.quantities[0].value, recorded.varianceComponents.processVariance);
    assert.equal(components.parameter.status, "unavailable");
    assert.deepEqual(components.predictive.quantities, [{ kind: "interval", ...recorded.predictiveInterval95, level: 0.95,
      unit: eligibleOutcome.observation.unit }]);
    assert.deepEqual(prospectiveInputs.forecasts.map(({ release }) => release.id), [input.firstReleaseId, input.secondReleaseId]);
    assert.deepEqual(prospectiveInputs.outcome, {
      id: eligibleOutcome.id, value: eligibleOutcome.observation.value,
      dataset: { id: testOutcome.datasetId, version: 1, sourceSha256: testOutcome.sourceSha256 },
    });
    const scored = await replay(prospectiveInputs);
    assertReferenceNumbers(scored.scores.map(({ observedMinusForecast, absoluteError }) => [observedMinusForecast, absoluteError]),
      interventionReference.replayScores.prospective.map(([error, absoluteError]) => [error, absoluteError]));
    assert.deepEqual(scored.scores.map(({ withinPredictiveInterval }) => withinPredictiveInterval),
      interventionReference.replayScores.prospective.map(([, , within]) => within));
    assert.deepEqual(scored, { inputs: prospectiveInputs, scores: review.snapshot.scores });
    assert.deepEqual(await replay(legacyInputs), { inputs: legacyInputs, scores: review.snapshot.scores });
    const summaryInputs = {
      ...prospectiveInputs, version: 1,
      forecasts: prospectiveInputs.forecasts.map(({ forecastExecution, ...summary }) => {
        assert.equal(forecastExecution.version, 1);
        return summary;
      }),
      metricContext: { ...metricContext, validation: { ...metricContext.validation,
        predictionInputs: "recorded-forecast-mean-and-95-percent-predictive-interval",
        replayChecks: metricContext.validation.replayChecks.slice(0, 3),
      } },
    };
    assert.deepEqual(await replay(summaryInputs), { inputs: summaryInputs, scores: review.snapshot.scores });
    const single = { ...prospectiveInputs, forecasts: prospectiveInputs.forecasts.slice(0, 1) };
    assert.deepEqual(await replay(single), { inputs: single, scores: scored.scores.slice(0, 1) });
    const tamperedScope = structuredClone(prospectiveInputs);
    tamperedScope.metricContext.scope.outcome.unit = "index";
    await replay(tamperedScope, 422);
    const tamperedVariance = structuredClone(prospectiveInputs);
    tamperedVariance.forecasts[0].varianceComponents.processVariance += 1;
    await replay(tamperedVariance, 422);
    const tamperedUncertainty = structuredClone(prospectiveInputs);
    tamperedUncertainty.forecasts[0].uncertaintyReport.components.parameter.reason = "Unknown method";
    await replay(tamperedUncertainty, 422);
    const reversed = await replay({ ...prospectiveInputs, forecasts: [...prospectiveInputs.forecasts].reverse() });
    assert.deepEqual(reversed.scores, [...scored.scores].reverse());
    for (const [index, score] of review.snapshot.scores.entries()) {
      const forecast = record.snapshot.forecasts[index];
      const observed = eligibleOutcome.observation.value;
      assert.equal(score.releaseId, forecast.release.id);
      assert.equal(score.observedMinusForecast, observed - forecast.forecastMean);
      assert.equal(score.absoluteError, Math.abs(observed - forecast.forecastMean));
      assert.equal(score.withinPredictiveInterval, observed >= forecast.predictiveInterval95.lower &&
        observed <= forecast.predictiveInterval95.upper);
    }
    await write(path, reviewInput, 409);
    const afterReview = (await read(path, { slug: forecastSlug })).data;
    assert.deepEqual(afterReview, { ...record, reports: [report, corrected], review });
    const late = await write(path, { ...structured, slug: "late-occupancy-report", supersedesSlug: corrected.slug });
    const afterLateReport = { ...afterReview, reports: [report, corrected, late] };
    assert.deepEqual((await read(path, { slug: forecastSlug })).data, afterLateReport);

    const nextComposition = await write("membership", { ...composition, frameworkId: right.id, expectedRevision: 3 });
    const successorModel = await write("structural-models", {
      ...base, framework: right.slug, revision: nextComposition.revision, modelId: alternate.id, expectedRevision: causalAlternate.revision,
      specification: causalAlternate.specification,
    });
    const successorRelease = await write("releases", { ...firstCandidate, framework: right.slug,
      revision: nextComposition.revision, title: "Prospective successor", structuralModel: { id: successorModel.id, revision: successorModel.revision } });
    assert.equal(successorRelease.previousReleaseId, replayRelease.id);
    const outcomeRevision = await write("datasets", { ...fixture, expectedVersion: 1, label: "Reissued prospective fixture",
      sourceText: fixture.sourceText.replace("1053310", "1093310") });
    assert.equal(outcomeRevision.version, 2);
    assert.notEqual(outcomeRevision.sourceSha256, testOutcome.sourceSha256);
    assert.deepEqual((await read(path, { slug: forecastSlug })).data, afterLateReport);
    assert.deepEqual(await replay(jointComparison.inputs), jointComparison);
    assert.deepEqual(await replay(retrospectiveInputs), retrospectiveReplay);
    assert.deepEqual(await replay(prospectiveInputs), scored);
    await replay({ ...prospectiveInputs, outcome: { ...prospectiveInputs.outcome, dataset: {
      id: testOutcome.datasetId, version: outcomeRevision.version, sourceSha256: outcomeRevision.sourceSha256,
    } } }, 422);
  });

  const { header, years } = JSON.parse(await readFile(new URL("../examples/acs-adu-comparison-panel.json", import.meta.url), "utf8"));
  const controls = [
    { label: "New Jersey", rowKey: "0400000US34", policySourceUrl: "https://example.org/nj" },
    { label: "Pennsylvania", rowKey: "0400000US42", policySourceUrl: "https://example.org/pa" },
  ];
  const periods = await Promise.all(Object.entries(years).map(async ([yearText, rows]) => {
    const year = Number(yearText);
    const panel = await write("datasets", { ...datasetInput, slug: `control-panel-${year}`,
      metadata: { ...datasetInput.metadata, observationCoverage: undefined, collectionPeriod: `January through December ${year}` },
      sourceText: [header, ...rows, ""].join("\n") });
    const rowKeys = controls.map(({ rowKey }) => rowKey);
    const { records } = await write("dataset-evidence", {
      datasetId: panel.datasetId, datasetVersion: 1, target: burden, transformationSlug: "rent-burden-30-plus",
      rowKeys: year < 2024 ? [...rowKeys, "0400000US25"] : rowKeys,
    });
    return { year, treatedId: year === 2025 ? laterOutcome.id : year === 2024 ? massachusetts.id : records[2].id,
      controlEvidence: records.slice(0, 2).map(({ id }) => ({ id })) };
  }));
  const controlPath = "structural-intervention-comparisons";
  const comparisonInput = { slug: `control-check-${randomUUID()}`, caseSlug: evaluationInput.slug, periods, controls,
    controlRationale: "Equal weights.", estimationAssumptions: "Approximate annual ACS sampling intervals." };
  await write(controlPath, { ...comparisonInput, periods: periods.slice(1) }, 400);
  const savedComparison = await write(controlPath, comparisonInput);
  const analysis = savedComparison.snapshot;
  assert.equal(savedComparison.evaluationId, evaluation.id);
  assert.ok(Math.abs(analysis.estimate - 0.06906831537624925) < 1e-12);
  assert.ok(Math.abs(analysis.preTrend.slope + 0.1153548844904293) < 1e-12);
  assert.ok(Math.abs(analysis.trendAdjusted.estimate + 0.40707487669841314) < 1e-12);
  const { metricContext } = analysis;
  assert.deepEqual(metricContext.scope.trainingYears, [2021, 2022, 2023, 2024]);
  assert.equal(metricContext.scope.evaluationYear, 2025);
  assert.deepEqual(metricContext.scope.controlRows, controls.map(({ rowKey }) => rowKey));
  assert.equal(analysis.singleControlEstimates.length, metricContext.scope.controlRows.length);
  const diagnosticMethods = {
    trendAdjustedEstimate: "observed-gap-minus-extrapolated-ols-trend",
    predictionBasedInterval95: "student-t-pre-policy-gap-prediction-interval",
    singleControlEstimates: "single-control-last-pre-policy-to-policy-difference-in-differences",
  };
  for (const [diagnostic, id] of Object.entries(diagnosticMethods)) {
    assert.deepEqual(metricContext.metrics[diagnostic].method, { id, version: 1 });
    assert.ok(metricContext.metrics[diagnostic].target.length > 0);
    assert.ok(metricContext.validation[diagnostic].length > 0);
  }
  assert.match(metricContext.validation.predictionBasedInterval95, /two residual degrees of freedom/);
  assert.match(metricContext.validation.singleControlEstimates, /recorded control row order/);
  assert.ok(analysis.samplingInterval95.lower < 0 && analysis.samplingInterval95.upper > 0);
  assert.equal(analysis.panel[4].treated.evidence.id, laterOutcome.id);
  assert.equal(analysis.panel[4].treated.marginSources.length, 9);
  assert.deepEqual(analysis.forecasts.map(({ release }) => release.snapshotSha256),
    evaluation.snapshot.forecasts.map(({ release }) => release.snapshotSha256));
  assert.deepEqual((await read(controlPath, { slug: comparisonInput.slug })).data, savedComparison);

  const syntheticInput = { ...comparisonInput, slug: `synthetic-check-${randomUUID()}`,
    method: "annual-rent-burden-synthetic-control-v1" };
  await write(controlPath, { ...syntheticInput, controls: controls.slice(1) }, 400);
  const savedSynthetic = await write(controlPath, syntheticInput);
  const synthetic = savedSynthetic.snapshot;
  assert.equal(synthetic.metricContext.metrics.preRmspe.method.id, "in-sample-pre-policy-rmspe");
  for (const diagnostic of Object.keys(diagnosticMethods)) {
    assert.equal(synthetic.metricContext.metrics[diagnostic], undefined);
    assert.equal(synthetic.metricContext.validation[diagnostic], undefined);
  }
  assert.deepEqual(synthetic.metricContext.scope.trainingYears, periods.slice(0, -1).map(({ year }) => year));
  assert.equal(synthetic.uncertaintyReport.components.evaluationSampling.status, "unavailable");
  assert.equal(synthetic.uncertaintyReport.components.dataSource.quantities[0].pointer, "/series");
  const expectedFit = (training, holdout) => {
    let numerator = 0;
    let denominator = 0;
    for (const { treated, controls: [first, second] } of training) {
      const difference = first.value - second.value;
      numerator += difference * (treated.value - second.value);
      denominator += difference ** 2;
    }
    const weight = Math.min(1, Math.max(0, numerator / denominator));
    return {
      weight, gap: holdout.treated.value - (weight * holdout.controls[0].value + (1 - weight) * holdout.controls[1].value),
    };
  };
  const primaryFit = expectedFit(analysis.panel.slice(0, 4), analysis.panel[4]);
  const timeFit = expectedFit(analysis.panel.slice(0, 3), analysis.panel[3]);
  assert.ok(Math.abs(synthetic.weights[0] - primaryFit.weight) < 1e-12);
  assert.ok(Math.abs(synthetic.estimate - primaryFit.gap) < 1e-12);
  assert.ok(Math.abs(synthetic.timePlacebo.estimate - timeFit.gap) < 1e-12);
  assert.equal(synthetic.placeboRanks.absoluteGap.placeboCount, 2);
  assert.equal(synthetic.spacePlacebos[0].estimate, -synthetic.spacePlacebos[1].estimate);
  assert.deepEqual(synthetic.forecasts.map(({ release }) => release.snapshotSha256),
    evaluation.snapshot.forecasts.map(({ release }) => release.snapshotSha256));
  assert.deepEqual((await read(controlPath, { slug: syntheticInput.slug })).data, savedSynthetic);

  const augmentedInput = { ...syntheticInput, slug: `augmented-check-${randomUUID()}`,
    method: "annual-rent-burden-augmented-synthetic-control-v1" };
  const savedAugmented = await write(controlPath, augmentedInput);
  const augmented = savedAugmented.snapshot;
  assert.equal(augmented.metricContext.validation.tuning, "leave-one-pre-policy-year-out-for-penalty-selection");
  // With two donors the ridge correction reduces to one signed weight shift.
  const training = analysis.panel.slice(0, -1);
  const differences = training.map(({ controls: [first, second] }) => first.value - second.value);
  const imbalance = training.map(({ treated, controls: [first, second] }) =>
    treated.value - (primaryFit.weight * first.value + (1 - primaryFit.weight) * second.value));
  const expectedCorrection = differences.reduce((sum, difference, i) => sum + difference * imbalance[i], 0) /
    (differences.reduce((sum, difference) => sum + difference ** 2, 0) + 2 * augmented.ridge.penalty);
  assert.ok(Math.abs(augmented.weights[0] - primaryFit.weight - expectedCorrection) < 1e-12);
  assert.ok(Math.abs(augmented.weights.reduce((sum, weight) => sum + weight, 0) - 1) < 1e-12);
  const heldOut = augmented.ridge.crossValidation.find(({ multiplier }) => multiplier === augmented.ridge.multiplier);
  assert.deepEqual(heldOut.gaps.map(({ year }) => year), [2021, 2022, 2023, 2024]);
  assert.ok(augmented.ridge.crossValidation.filter(({ multiplier }) => multiplier !== null)
    .every(({ rmspe }) => rmspe >= heldOut.rmspe - 1e-9));
  assert.deepEqual(augmented.timePlacebo.ridge.crossValidation[0].gaps.map(({ year }) => year), [2021, 2022, 2023]);
  assert.equal(augmented.spacePlacebos.length, controls.length);
  assert.deepEqual(augmented.forecasts.map(({ release }) => release.snapshotSha256),
    evaluation.snapshot.forecasts.map(({ release }) => release.snapshotSha256));
  assert.deepEqual((await read(controlPath, { slug: augmentedInput.slug })).data, savedAugmented);

  const archived = [savedComparison, savedSynthetic, savedAugmented].map(({ id, snapshot }) => {
    const { caseSlug, controls, method, controlRationale, estimationAssumptions, panel, comparisonInputs, forecasts,
      ...diagnostics } = snapshot;
    assert.equal(comparisonInputs.artifactId, id);
    assert.equal(comparisonInputs.scoring, method);
    assert.equal(caseSlug, evaluationInput.slug);
    assert.equal(controlRationale, comparisonInput.controlRationale);
    assert.equal(estimationAssumptions, comparisonInput.estimationAssumptions);
    assert.equal(panel.length, periods.length);
    assert.deepEqual(controls, comparisonInput.controls);
    assert.deepEqual(diagnostics.metricContext.scope.forecastBenchmark, {
      evaluationId: evaluation.id,
      releases: evaluation.snapshot.forecasts.map(({ release: { id, snapshotSha256 } }) => ({ id, snapshotSha256 })),
    });
    assert.equal(diagnostics.metricContext.metrics.estimateMinusForecast.method.id, "treatment-estimate-minus-forecast-change");
    assert.match(diagnostics.metricContext.metrics.estimateMinusForecast.target, /percentage points/);
    assert.equal(diagnostics.metricContext.metrics.withinSamplingInterval.method.id, "inclusive-conditional-acs-sampling-interval-membership");
    assert.match(diagnostics.metricContext.validation.estimateMinusForecast, /same archived outcome panel/);
    assert.match(diagnostics.metricContext.validation.withinSamplingInterval, /inclusive bounds/);
    for (const { forecastChange, estimateMinusForecast, withinSamplingInterval } of forecasts) {
      assert.equal(estimateMinusForecast, diagnostics.estimate - forecastChange);
      assert.equal(withinSamplingInterval,
        forecastChange >= diagnostics.samplingInterval95.lower && forecastChange <= diagnostics.samplingInterval95.upper);
    }
    return { inputs: comparisonInputs, analysis: diagnostics, forecasts };
  });
  for (const expected of archived) assert.deepEqual(await replay(expected.inputs), expected);
  for (const legacyFit of [structuredClone(archived[0]), structuredClone(archived[2])]) {
    delete legacyFit.inputs.metricContext;
    delete legacyFit.inputs.uncertaintyVersion;
    delete legacyFit.analysis.metricContext;
    delete legacyFit.analysis.uncertaintyReport;
    assert.deepEqual(await replay(legacyFit.inputs), legacyFit);
  }
  const tamperedFit = structuredClone(archived[2].inputs);
  tamperedFit.metricContext.scope.trainingYears.pop();
  assert.match((await replay(tamperedFit, 422)).error, /fit diagnostic metadata/);
  const tamperedTrend = structuredClone(archived[0].inputs);
  delete tamperedTrend.metricContext.metrics.predictionBasedInterval95;
  assert.match((await replay(tamperedTrend, 422)).error, /fit diagnostic metadata/);
  const tamperedBenchmark = structuredClone(archived[0].inputs);
  delete tamperedBenchmark.metricContext.metrics.withinSamplingInterval;
  assert.match((await replay(tamperedBenchmark, 422)).error, /fit diagnostic metadata/);

  const revisedYear = periods[0].year;
  const [firstRow, ...otherRows] = years[revisedYear];
  const cells = firstRow.split("|");
  const marginColumn = header.split("|").indexOf("B25070_M007");
  cells[marginColumn] = String(Number(cells[marginColumn]) + 1);
  const revisedPanel = await write("datasets", { ...datasetInput, slug: `control-panel-${revisedYear}`, expectedVersion: 1,
    metadata: { ...datasetInput.metadata, collectionPeriod: `January through December ${revisedYear}` },
    sourceText: [header, cells.join("|"), ...otherRows, ""].join("\n") });
  assert.equal(revisedPanel.version, 2);
  assert.notEqual(revisedPanel.sourceSha256, analysis.panel[0].controls[0].evidence.dataset.sourceSha256);
  for (const expected of archived) {
    assert.deepEqual(await replay(expected.inputs), expected);
    const reversed = { ...expected.inputs, releases: [...expected.inputs.releases].reverse() };
    assert.deepEqual(await replay(reversed), { ...expected, inputs: reversed, forecasts: [...expected.forecasts].reverse() });
  }
  const [originalComparison] = archived;
  await replay({ ...originalComparison.inputs, scoring: syntheticInput.method }, 422);
  await replay({ ...originalComparison.inputs, releases: [
    { ...originalComparison.inputs.releases[0], snapshotSha256: "0".repeat(64) }, originalComparison.inputs.releases[1],
  ] }, 422);
});

test("composes pinned labor and housing releases and replays joint inference after successors", async (t) => {
  const reference = JSON.parse(await readFile(new URL("./fixtures/composed-execution-reference.json", import.meta.url), "utf8"));
  function assertComposedReference(run, expected, compiled, evidence) {
    assert.deepEqual(Object.keys(run), reference.fields);
    assert.deepEqual(run.compiler, reference.compiler);
    assert.deepEqual(run.method, expected.method);
    assert.deepEqual(run.release, compiled.release);
    assert.deepEqual(run.evidence, evidence);
    assert.deepEqual(run.prior, compiled.joint);
    assert.deepEqual(run.posterior.entityIds, compiled.joint.entityIds);
    assert.equal(run.posterior.kind, expected.kind);
    assert.equal(run.evidenceScore.kind, "log-density");
    assertReferenceNumbers([run.evidenceScore.value], [expected.score]);
    assertReferenceNumbers(run.posterior.mean, expected.mean);
    assertReferenceNumbers(run.posterior.covariance, expected.covariance);
    assert.deepEqual(run.measurements.map(({ source }) => source),
      expected.measurements.map(([component, snapshotPointer]) =>
        ({ releaseId: compiled.components[component].release.id, snapshotPointer: snapshotPointer + "s/0",
          measurementModel: compiled.components[component].gaussianMeasurements[0].source.measurementModel })));
  }

  const define = (domainId, entityKind, label) => write("definitions", { domainId, entityKind, label, description: label });
  const ref = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision });
  const equation = (variable, intercept, noiseVariance, parents = []) => ({ variable: ref(variable), intercept, noiseVariance, parents });
  async function framework(domain, slug, proposition) {
    const { id } = await write("frameworks", { domainId: domain.id, slug, name: proposition });
    const problem = await define(domain.id, "problem", proposition);
    const claim = await write("claims", { domainId: domain.id, proposition, status: "hypothesized", scope: "Synthetic annual market",
      participants: [{ entityId: problem.entityId, role: "problem" }] });
    return { candidate: { domain: domain.slug, framework: slug, revision: 2 }, membership: {
      frameworkId: id, expectedRevision: 1, claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }],
      claimLinks: [], definitions: [{ ...ref(problem), role: "adopts" }],
    } };
  }
  async function observedEvidence(domain, target, column, value, rowKey, coverage, status = 201, unit = "percent") {
    const dataset = await write("datasets", {
      domain: domain.slug, slug: `synthetic-market-data-${randomUUID()}`, label: "Synthetic market data",
      metadata: { sourceUrl: "https://example.org/synthetic-market-data", sourceRelease: "Synthetic v1",
        sourceSelection: "One synthetic market row.", samplingMethod: "Deterministic fixture.", collectionPeriod: "2025",
        population: "Synthetic market households", geographicScope: rowKey, limitations: "Illustrative values.",
        missingness: "Empty cells are missing.", keyColumn: "AREA", missingTokens: [""],
        columns: [{ key: column, label: column, unit, coding: unit === "percent" ? "Percentage points" : "Index points" }],
        ...(coverage && { observationCoverage: [{ rowKey, transformationSlug: "rate", coverage }] }) },
      transformations: [{ kind: "identity", version: 1, slug: "rate", label: "Published rate", rationale: "Keep the reported rate.", column }],
      sourceText: `AREA|${column}\n${rowKey}|${value}\n`,
    }, status);
    if (status !== 201) return dataset;
    const { records: [record] } = await write("dataset-evidence", {
      datasetId: dataset.datasetId, datasetVersion: dataset.version, target: ref(target), transformationSlug: "rate", rowKeys: [rowKey],
    });
    return record;
  }
  async function componentRequest(framework, equations, measured, evidence, title, revision = 2, measurement = {}) {
    const candidate = { ...framework.candidate, revision };
    const model = await write("structural-models", { ...candidate, label: title,
      specification: { kind: "linear-gaussian", assumptions: "Independent Gaussian residuals within the component.", equations } });
    const { contract: { unit, ...scope }, referencePeriod } = equations.find(({ variable }) => variable.entityId === measured.entityId);
    const channel = await write("measurement-models", { ...candidate, label: `${title} channel`, specification: {
      kind: "linear-gaussian", version: 1, channel: { target: ref(measured), unit, variance: 4,
        assumptions: "Independent observation noise.", targetCoverage: { ...scope, referencePeriod }, ...measurement },
    } });
    return { ...candidate, title, structuralModel: { id: model.id, revision: model.revision },
      measurementModels: [{ id: channel.id, revision: channel.revision }],
      structuralEvidenceIds: [evidence.id] };
  }
  async function publishComponent(...args) {
    return write("releases", await componentRequest(...args));
  }

  const [labor, housing] = await Promise.all([
    write("domains", { slug: `labor-composition-${randomUUID()}`, name: "Labor market" }),
    write("domains", { slug: `housing-composition-${randomUUID()}`, name: "Housing market" }),
  ]);
  const [laborFramework, housingFramework, combined, employment, unselected, proxy, burden, population] = await Promise.all([
    framework(labor, "labor", "Employment has a market-level distribution."),
    framework(housing, "housing", "Rent burden responds to labor conditions."),
    framework(housing, "combined", "Local housing outcomes depend on labor-market conditions."),
    define(labor.id, "observed_variable", "Employment rate"),
    define(labor.id, "observed_variable", "Excluded labor variable"),
    define(housing.id, "observed_variable", "Housing labor input"),
    define(housing.id, "observed_variable", "Rent burden"),
    define(labor.id, "population", "Shared market households"),
  ]);
  housingFramework.membership.definitions.push({ ...ref(population), role: "references",
    sourceFramework: { domainId: labor.id, frameworkId: laborFramework.membership.frameworkId, revision: 2 } });
  for (const [component, variables] of [[laborFramework, [employment, unselected, population]], [housingFramework, [proxy, burden]], [combined, []]]) {
    component.membership.definitions.push(...variables.map((variable) => ({ ...ref(variable), role: "adopts" })));
    await write("membership", component.membership);
  }
  const scope = { population: ref(population), geography: { namespace: "synthetic-market", code: "combined-area" }, temporalResolution: "annual" };
  const referencePeriod = { start: "2024-01-01", end: "2024-12-31" };
  const annualCoverage = { ...scope, referencePeriod };
  const quarterlyPeriod = { start: "2024-10-01", end: "2024-12-31" };
  const quarterlyCoverage = { ...annualCoverage, temporalResolution: "quarterly", referencePeriod: quarterlyPeriod };
  const otherPopulation = await define(labor.id, "population", "Different market households");
  const laborObservation = (coverage, status) => observedEvidence(labor, employment, "Employment", 54, "Labor area", coverage, status);
  const [employmentEvidence, rentEvidence, wrongPopulation, wrongPeriod, wrongGeography, wrongResolution, missingCoverage] = await Promise.all([
    laborObservation(annualCoverage),
    observedEvidence(housing, burden, "RentBurden", 45, "Housing area", annualCoverage),
    laborObservation({ ...annualCoverage, population: ref(otherPopulation) }),
    laborObservation({ ...annualCoverage, referencePeriod: { start: "2023-01-01", end: "2023-12-31" } }),
    laborObservation({ ...annualCoverage, geography: { ...scope.geography, code: "outside-market" } }),
    laborObservation(quarterlyCoverage),
    laborObservation(undefined),
  ]);
  assert.match((await laborObservation({ ...annualCoverage, population: ref(employment) }, 422)).error, /exact population/);
  assert.match((await laborObservation({ ...annualCoverage, referencePeriod: { ...referencePeriod, end: "2024-02-30" } }, 400)).error, /valid YYYY-MM-DD/);
  assert.deepEqual(employmentEvidence.observation.coverage, annualCoverage);
  assert.equal(employmentEvidence.dataset.collectionPeriod, "2025");
  const employmentEquation = { ...equation(employment, 50, 4), contract: { ...scope, unit: "percent" }, referencePeriod };
  const housingEquations = [{ ...equation(proxy, 10, 16), contract: { ...scope, unit: "index" } },
    { ...equation(burden, 5, 9, [{ entityId: proxy.entityId, coefficient: 2 }]), contract: { ...scope, unit: "percent" }, referencePeriod }];
  await write("structural-models", { ...laborFramework.candidate, label: "Stale population contract",
    specification: { kind: "linear-gaussian", assumptions: "Synthetic example.", equations: [{
      ...employmentEquation, contract: { ...employmentEquation.contract, population: { ...scope.population, revision: 2 } },
    }] } }, 422);
  const laborRequest = await componentRequest(laborFramework, [employmentEquation, equation(unselected, 0, 1)],
    employment, employmentEvidence, "Labor component");
  for (const [record, issue] of [[wrongPopulation, /population definition/], [wrongPeriod, /reference period/],
    [wrongGeography, /geographic scope/], [wrongResolution, /temporal resolution/], [missingCoverage, /unverified coverage/]]) {
    const request = { ...laborRequest, structuralEvidenceIds: [record.id] };
    assert.match((await write("releases/validate", request, 422)).error, issue);
    assert.match((await write("releases", request, 422)).error, issue);
  }
  await write("releases/validate", laborRequest, 200);
  const [laborRelease, housingRelease] = await Promise.all([
    write("releases", laborRequest),
    publishComponent(housingFramework, housingEquations, burden, rentEvidence, "Housing component"),
  ]);
  assert.deepEqual(laborRelease.snapshot.gaussianMeasurements[0].coverage, { version: 1, target: annualCoverage });
  const composition = {
    version: 2, assumptions: "Replace the local proxy prior with a mapped labor rate and independent mapping noise.",
    components: [
      { release: { id: laborRelease.id, snapshotSha256: laborRelease.snapshotSha256 }, variableIds: [employment.entityId] },
      { release: { id: housingRelease.id, snapshotSha256: housingRelease.snapshotSha256 }, variableIds: [proxy.entityId, burden.entityId] },
    ],
    mappings: [{
      source: { releaseId: laborRelease.id, entityId: employment.entityId },
      target: { releaseId: housingRelease.id, entityId: proxy.entityId },
      transformation: { offset: -1, scale: 0.4, noiseVariance: 1 },
      compatibility: { semanticCorrespondence: "Employment rate informs the housing labor index.", sourceUnit: "percent",
        targetUnit: "index", unitMapping: "affine", ...scope, interpretation: "Higher employment increases the modeled labor input." },
    }],
  };
  const request = { ...combined.candidate, title: "Labor and housing composition", composition };
  const [mapping] = composition.mappings;
  await t.test("composes and replays two independent years of labor and housing equations", async (t) => {
    const periods = [referencePeriod, { start: "2025-01-01", end: "2025-12-31" }];
    const [annualLabor, annualHousing, annualJoint] = await Promise.all([
      framework(labor, "annual-labor", "Employment varies by year."),
      framework(housing, "annual-housing", "Housing outcomes depend on same-year employment."),
      framework(housing, "annual-joint", "Labor and housing share annual market conditions."),
    ]);
    annualLabor.membership.definitions.push(...[employment, population].map((v) => ({ ...ref(v), role: "adopts" })));
    annualHousing.membership.definitions.push(...[proxy, burden].map((v) => ({ ...ref(v), role: "adopts" })),
      { ...ref(population), role: "references", sourceFramework: { domainId: labor.id,
        frameworkId: laborFramework.membership.frameworkId, revision: 2 } });
    for (const item of [annualLabor, annualHousing, annualJoint]) await write("membership", item.membership);
    const assumptions = "Independent Gaussian disturbances across variables and years; each mapping has fixed coefficients.";
    const laborSpec = { kind: "linear-gaussian", timeIndexed: true, assumptions,
      equations: periods.map((referencePeriod, i) => ({ ...employmentEquation, referencePeriod, intercept: 50 + 10 * i })) };
    const housingSpec = { ...laborSpec, equations: periods.flatMap((referencePeriod) => housingEquations.map((eq) => ({
      ...eq, referencePeriod, parents: eq.parents.map((parent) => ({ ...parent, referencePeriod })),
    }))) };
    async function publish(candidate, specification, observations = {}) {
      const model = await write("structural-models", { ...candidate, label: "Annual market equations", specification });
      return write("releases", { ...candidate, title: "Annual market model", structuralModel: { id: model.id, revision: model.revision },
        ...observations });
    }
    const channels = await Promise.all(periods.map((targetReferencePeriod) => write("measurement-models", {
      ...annualLabor.candidate, label: "Annual employment observation", specification: { kind: "linear-gaussian", version: 1,
        channel: { target: ref(employment), targetReferencePeriod, unit: "percent", variance: 4,
          targetCoverage: { ...scope, referencePeriod: targetReferencePeriod }, assumptions: "Independent observation noise." } },
    })));
    const secondRecord = await laborObservation({ ...scope, referencePeriod: periods[1] });
    const [sourceRelease, targetRelease] = await Promise.all([
      publish(annualLabor.candidate, laborSpec, { measurementModels: channels.map(({ id, revision }) => ({ id, revision })),
        structuralEvidenceIds: [employmentEvidence.id, secondRecord.id] }),
      publish(annualHousing.candidate, housingSpec),
    ]);
    const pin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
    const select = (entity, referencePeriod) => ({ entityId: entity.entityId, referencePeriod });
    const manifest = { version: 4, assumptions, components: [
      { release: pin(sourceRelease), variables: periods.map((p) => select(employment, p)) },
      { release: pin(targetRelease), variables: periods.flatMap((p) => [select(proxy, p), select(burden, p)]) },
    ], mappings: periods.map((p) => ({ ...mapping,
      source: { releaseId: sourceRelease.id, ...select(employment, p) },
      target: { releaseId: targetRelease.id, ...select(proxy, p) } })) };
    const candidate = { ...annualJoint.candidate, title: "Two-year labor and housing" };
    const validate = (composition, status) => write("releases/validate", { ...candidate, composition }, status);
    const [first, second] = manifest.mappings;
    const invalidMapping = (change) => ({ ...manifest, mappings: [{ ...first, ...change }, second] });
    assert.match((await validate(invalidMapping({ target: { ...first.target, referencePeriod: undefined } }), 400)).error,
      new RegExp(proxy.entityId));
    assert.match((await validate(invalidMapping({ source: { ...first.source, referencePeriod: quarterlyPeriod } }), 422)).error,
      new RegExp(employment.entityId + "@2024-10-01"));
    const periodMismatch = await validate(invalidMapping({ target: second.target }), 422);
    assert.match(periodMismatch.error, /same reference period/);
    assert.deepEqual(periodMismatch.compatibilityDiagnostic, { category: "scope", code: "period-mismatch", path: "/composition/mappings/0" });
    const [laborSelection, housingSelection] = manifest.components;
    assert.match((await validate({ ...manifest, components: [
      { ...laborSelection, variables: [select(employment, quarterlyPeriod)] }, housingSelection,
    ] }, 422)).error, /has no released equation/);
    assert.match((await validate({ ...manifest, components: [laborSelection,
      { ...housingSelection, variables: housingSelection.variables.slice(1) }] }, 422)).error, /parent variables/);
    assert.match((await validate(invalidMapping({ target: { ...first.target, entityId: burden.entityId },
      compatibility: { ...mapping.compatibility, targetUnit: "percent" } }), 422)).error, /root equation/);
    const reverse = { ...first, source: first.target, target: first.source,
      compatibility: { ...first.compatibility, sourceUnit: "index", targetUnit: "percent" } };
    assert.match((await validate({ ...manifest, mappings: [...manifest.mappings, reverse] }, 422)).error, /acyclic/);
    for (const [change, diagnostic] of [[{ sourceUnit: "count" }, /units/], [{ population: ref(otherPopulation) }, /population/],
      [{ geography: { ...scope.geography, code: "other" } }, /geography/]]) {
      assert.match((await validate(invalidMapping({ compatibility: { ...first.compatibility, ...change } }), 422)).error, diagnostic);
    }
    const preview = await validate(manifest, 200);
    assert.equal(preview.composition.validation.variableCount, 6);
    const secondYear = { ...manifest, mappings: [second],
      components: [{ ...laborSelection, variables: laborSelection.variables.slice(1) },
        { ...housingSelection, variables: housingSelection.variables.slice(2) }] };
    const subset = await runCompositionDraft({ composition: secondYear, evidenceIds: [secondRecord.id] });
    assert.deepEqual(subset.evidence.map(({ id }) => id), [secondRecord.id]);
    assert.match((await runCompositionDraft({ composition: secondYear, evidenceIds: [employmentEvidence.id] }, 422)).error,
      /pinned evidence/);
    const draft = await runCompositionDraft({ composition: manifest,
      outcomes: periods.map((p) => ({ variable: { releaseId: targetRelease.id, ...select(burden, p) } })),
      scenarios: [{ id: "employment-rise", label: "Higher first-year employment", assumptions,
        inputs: [{ variable: first.source, unit: "percent", mean: 55 }] }] });
    assertReferenceNumbers(draft.baseline.forecasts.map(({ mean }) => mean), [43, 51]);
    assertReferenceNumbers(draft.scenarios[0].forecasts.map(({ meanChange }) => meanChange), [4, 0]);
    const release = await write("releases", { ...candidate, composition: manifest });
    const path = `releases/${release.id}`;
    const compiled = (await read(`${path}/compile`)).data;
    const expectedIds = [employment, proxy, burden].flatMap((v) => periods.map((p) => `${v.entityId}@${p.start}/${p.end}`));
    assert.deepEqual(new Set(compiled.joint.entityIds), new Set(expectedIds));
    for (const factor of compiled.factors) {
      const origin = factor.source.releaseId === sourceRelease.id ? sourceRelease : targetRelease;
      const original = sourceArtifact(origin, factor.source);
      assert.deepEqual(factor.equation.referencePeriod, original.referencePeriod);
      assert.deepEqual(factor.equation.variable, original.variable);
      if (original.variable.entityId === proxy.entityId) {
        const link = sourceArtifact(release, factor.mappingSource);
        assert.deepEqual(link.target, { releaseId: targetRelease.id, ...select(proxy, original.referencePeriod) });
        assert.deepEqual(link.source, { releaseId: sourceRelease.id, ...select(employment, original.referencePeriod) });
      }
    }
    const observations = [["evidenceId", employmentEvidence.id]];
    const run = (await read(`${path}/inference`, observations)).data;
    // For each year H = -1 + 0.4 L + e, B = 5 + 2 H + u; Var(e)=1 and Var(u)=9.
    // Observing 54 with variance 4 updates the first L from N(50,4) to N(52,2).
    function checkMoments(joint, means, blocks) {
      const indices = expectedIds.map((id) => joint.entityIds.indexOf(id));
      assertReferenceNumbers(indices.map((i) => joint.mean[i]), means);
      for (const [i, row] of indices.entries()) {
        assertReferenceNumbers(indices.map((col) => joint.covariance[row][col]), indices.map((_, j) =>
          i % 2 === j % 2 ? blocks[i % 2][Math.floor(i / 2)][Math.floor(j / 2)] : 0));
      }
    }
    const priorBlock = [[4, 1.6, 3.2], [1.6, 1.64, 3.28], [3.2, 3.28, 15.56]];
    checkMoments(compiled.joint, [50, 60, 19, 23, 43, 51], [priorBlock, priorBlock]);
    checkMoments(run.posterior, [52, 60, 19.8, 23, 44.6, 51], [
      [[2, 0.8, 1.6], [0.8, 1.32, 2.64], [1.6, 2.64, 14.28]], priorBlock]);
    const recorded = await recordedConditioning(`${path}/inference`, observations, run);
    const tracePath = (id) => `execution/replay?diagnostic=indexed-affine-gaussian-v1&variableId=${encodeURIComponent(id)}`;
    const traceRuns = [];
    for (const [year, expected] of [[0, [43, 44.6, 15.56, 14.28, 1.6, -1.28]], [1, [51, 51, 15.56, 15.56, 0, 0]]]) {
      const outcomeId = expectedIds[4 + year];
      const replayed = await postInference(tracePath(outcomeId), recorded.request);
      const { trace, ...execution } = replayed;
      assert.deepEqual(execution, recorded);
      assert.equal(trace.kind, "indexed-affine-gaussian");
      assert.equal(trace.version, 1);
      assert.equal(trace.outcome.variableId, outcomeId);
      assert.deepEqual(trace.outcome.referencePeriod, periods[year]);
      assertReferenceNumbers([trace.outcome.prior.mean, trace.outcome.posterior.mean, trace.outcome.prior.variance,
        trace.outcome.posterior.variance, trace.outcome.change.mean, trace.outcome.change.variance], expected);
      assert.deepEqual(trace.constituents, [pin(sourceRelease), pin(targetRelease)]);
      assert.deepEqual(new Set(trace.equations.map(({ variableId }) => variableId)),
        new Set([expectedIds[year], expectedIds[2 + year], outcomeId]));
      for (const { equation, source, mapping: tracedMapping } of trace.equations) {
        assert.equal(sourceArtifact(source.releaseId === sourceRelease.id ? sourceRelease : targetRelease, source).variable.entityId,
          equation.variable.entityId);
        if (tracedMapping) {
          const { sourceLocation, priorVariance, ...mappingFields } = tracedMapping;
          assert.deepEqual(mappingFields, manifest.mappings[year]);
          assert.equal(sourceLocation.snapshotPointer, `/composition/mappings/${year}`);
          assert.equal(sourceLocation.releaseId, release.id);
          assertReferenceNumbers([priorVariance.propagated, priorVariance.residual, priorVariance.total], [0.64, 1, 1.64]);
        }
      }
      const employmentFactor = trace.equations.find(({ variableId }) => variableId === expectedIds[year]);
      assertReferenceNumbers([employmentFactor.covarianceWithOutcome.prior, employmentFactor.covarianceWithOutcome.posterior],
        [3.2, year === 0 ? 1.6 : 3.2]);
      assert.ok(trace.equations.find(({ variableId }) => variableId === expectedIds[2 + year]).mapping);
      assert.deepEqual(trace.conditioning, [{
        ...recorded.bindings[0], transformation: employmentEvidence.transformation, sourceCells: employmentEvidence.sourceCells,
      }]);
      traceRuns.push(replayed);
    }
    const priorExecution = (await read(`${path}/inference`, { format: "execution-v1" })).data;
    const priorTrace = await postInference(tracePath(expectedIds[4]), priorExecution.request);
    assert.deepEqual(priorTrace.trace.outcome.change, { mean: 0, variance: 0 });
    assert.deepEqual(priorTrace.trace.conditioning, []);
    await postInference(tracePath(burden.entityId), recorded.request, 422);
    for (const change of [
      (input) => { input.composition.manifest.components[0].release.snapshotSha256 = "0".repeat(64); },
      (input) => { input.composition.manifest.mappings[0].transformation.scale += 1; },
      (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
    ]) {
      const altered = structuredClone(recorded.request);
      change(altered);
      await postInference(tracePath(expectedIds[4]), altered, 422);
    }
    await write("membership", { ...annualLabor.membership, expectedRevision: 2 });
    const successor = await publish({ ...annualLabor.candidate, revision: 3 }, { ...laborSpec,
      populationIndexed: true, population: ref(population) });
    assert.equal(successor.previousReleaseId, sourceRelease.id);
    assert.match((await validate({ ...manifest, components: [{ ...laborSelection, release: pin(successor) }, housingSelection] },
      422)).error, /Scope mismatch.*population indexing/);
    assert.deepEqual(await replay(recorded.request, 200, "execution"), recorded);
    for (const replayed of traceRuns) {
      assert.deepEqual(await postInference(tracePath(replayed.trace.outcome.variableId), recorded.request), replayed);
    }
    t.diagnostic(`Affine trace fixture ${JSON.stringify({ domain: candidate.domain, framework: candidate.framework,
      title: release.title, version: release.version, releaseId: release.id, outcomes: expectedIds.slice(4), evidenceId: employmentEvidence.id })}`);
  });
  await t.test("validates all pins before reporting incompatible structural families", async () => {
    const permits = JSON.parse(await readFile(new URL("../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));
    const { scope, specification } = await preparePoissonFixture(
      (path, status, input) => input === undefined ? read(path).then(({ data }) => data) : write(path, input, status),
      permits, "Permit count composition component",
    );
    const poisson = await write("releases", { ...scope, title: "Pinned permit counts", poissonModel: specification });
    const source = { releaseId: poisson.id, entityId: specification.exposure.target.entityId };
    const components = [{ release: { id: poisson.id, snapshotSha256: poisson.snapshotSha256 },
      variableIds: [source.entityId] }, composition.components[1]];
    const candidate = { ...composition, components, mappings: [{ ...mapping, source }] };
    const { error, compatibilityDiagnostic } = await write("releases/validate", { ...request, composition: candidate }, 422);
    assert.match(error, /mathematical incompatibility/i);
    assert.deepEqual(compatibilityDiagnostic, { category: "mathematical", code: "unsupported-joint-family", path: "/composition/components" });
    assert.ok(error.includes(`${poisson.id} (poisson-log-linear)`));
    assert.ok(error.includes(`${housingRelease.id} (linear-gaussian)`));

    const staleTarget = { ...components[1], release: { ...components[1].release, snapshotSha256: "0".repeat(64) } };
    const stale = { ...candidate, components: [components[0], staleTarget] };
    assert.match((await write("releases/validate", { ...request, composition: stale }, 422)).error, /pinned fingerprint/);
  });
  await write("releases/validate", { ...request, composition: { ...composition, components: [
    { ...composition.components[0], release: { ...composition.components[0].release, snapshotSha256: "0".repeat(64) } },
    composition.components[1],
  ] } }, 422);
  await write("releases/validate", { ...request, composition: { ...composition,
    components: [composition.components[0], { ...composition.components[1], variableIds: [burden.entityId] }],
  } }, 422);
  await write("releases/validate", { ...request, composition: { ...composition, mappings: [
    { ...mapping, target: { ...mapping.target, entityId: burden.entityId } },
  ] } }, 422);
  await write("releases/validate", { ...request, composition: { ...composition, mappings: [
    mapping, { ...mapping, source: mapping.target, target: mapping.source },
  ] } }, 422);
  await write("releases/validate", { ...request, composition: { ...composition, mappings: [
    { ...mapping, compatibility: { ...mapping.compatibility, geography: { ...scope.geography, code: " " } } },
  ] } }, 400);
  for (const [changes, issue] of [
    [{ sourceUnit: "count" }, /units must match/],
    [{ targetUnit: "fraction" }, /units must match/],
    [{ population: { ...scope.population, revision: 2 } }, /exact population/],
    [{ geography: { ...scope.geography, code: "different-area" } }, /same geography/],
    [{ temporalResolution: "quarterly" }, /temporal resolution/],
    [{ unitMapping: "conversion" }, /exact unit conversion/],
  ]) {
    const invalid = { ...request, composition: { ...composition, mappings: [
      { ...mapping, compatibility: { ...mapping.compatibility, ...changes } },
    ] } };
    assert.match((await write("releases/validate", invalid, 422)).error, issue);
    assert.match((await write("releases", invalid, 422)).error, issue);
  }
  await write("releases", { ...request, composition: { ...composition, version: 1 } }, 400);
  const missingContract = { ...request, composition: { ...composition, components: [
    { ...composition.components[0], variableIds: [unselected.entityId] }, composition.components[1],
  ], mappings: [{ ...mapping, source: { ...mapping.source, entityId: unselected.entityId } }] } };
  assert.match((await write("releases/validate", missingContract, 422)).error, /requires a variable contract/);
  const preview = await write("releases/validate", request, 200);
  const missingCalibration = await write("releases/validate", { ...request, composition: { ...composition, mappings: [
    { ...mapping, coefficientUncertainty: "gaussian-quadrature-v1" },
  ] } }, 422);
  assert.deepEqual(missingCalibration.compatibilityDiagnostic,
    { category: "calibration", code: "missing-calibration", path: "/composition/mappings/0/calibration" });
  assert.equal(preview.composition.evidenceCoverageVersion, 2);
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≠ ${expected}`);
  const housingOutcome = { releaseId: housingRelease.id, entityId: burden.entityId };
  const strongerEmployment = { variable: mapping.source, unit: "percent", mean: 58, variance: 9 };
  const draftInputs = {
    composition, evidenceIds: [employmentEvidence.id],
    outcomes: [{ variable: housingOutcome, observationEntityId: burden.entityId }, { variable: housingOutcome }],
    scenarios: [
      { id: "stronger-employment", label: "Stronger employment", assumptions: "Higher average and wider variation.", inputs: [strongerEmployment] },
      { id: "weaker-employment", label: "Weaker employment", assumptions: "Lower average.",
        inputs: [{ variable: mapping.source, unit: "percent", mean: 46 }] },
    ],
  };
  const prior = await runCompositionDraft({ composition });
  assert.deepEqual(prior.baseline.posterior.mean, [50, 19, 43]);
  assert.deepEqual(prior.scenarios, []);
  const draft = await runCompositionDraft(draftInputs);
  assert.deepEqual(draft.validation, preview.composition.validation);
  assert.deepEqual(draft.evidence.map(({ id }) => id), [employmentEvidence.id]);
  assert.equal(draft.measurements[0].source.releaseId, laborRelease.id);
  const [baselineForecast, latentForecast] = draft.baseline.forecasts;
  const [stronger, weaker] = draft.scenarios;
  assert.equal(baselineForecast.unit, "percent");
  assert.equal(baselineForecast.measurementSource.releaseId, housingRelease.id);
  assert.deepEqual(sourceArtifact(housingRelease, baselineForecast.variableSource), housingEquations[1]);
  close(baselineForecast.mean, 44.6);
  close(baselineForecast.variance, 18.28);
  close(baselineForecast.predictiveInterval95.upper, 44.6 + 1.959963984540054 * Math.sqrt(18.28));
  close(latentForecast.mean, 44.6);
  close(latentForecast.variance, 14.28);
  const strongerMean = 3 + 0.8 * (58 - 36 / 13);
  const strongerVariance = 17 + 0.64 * 36 / 13;
  close(stronger.forecasts[0].mean, strongerMean);
  close(stronger.forecasts[0].meanChange, strongerMean - 44.6);
  close(stronger.forecasts[0].varianceChange, strongerVariance - 18.28);
  close(weaker.forecasts[0].mean, 43);
  close(weaker.forecasts[0].meanChange, -1.6);
  close(weaker.forecasts[0].varianceChange, 0);
  for (const override of [{ ...strongerEmployment, unit: "count" },
    { ...strongerEmployment, variable: mapping.target, unit: "index" }]) {
    const scenarios = [{ ...draftInputs.scenarios[0], inputs: [override] }];
    assert.match((await runCompositionDraft({ ...draftInputs, scenarios }, 422)).error, /unmapped root inputs/);
  }
  const zeroVariance = [{ ...draftInputs.scenarios[0], inputs: [{ ...strongerEmployment, variance: 0 }] }];
  assert.match((await runCompositionDraft({ ...draftInputs, scenarios: zeroVariance }, 400)).error, /variance must be positive/);
  await runCompositionDraft({ ...draftInputs, evidenceIds: [randomUUID()] }, 422);
  await runCompositionDraft({ ...draftInputs, outcomes: [{ variable: housingOutcome, observationEntityId: proxy.entityId }] }, 422);
  assert.deepEqual((await read("releases", { domain: combined.candidate.domain, framework: combined.candidate.framework })).data.releases, []);

  const published = await write("releases", request);
  assert.deepEqual(published.snapshot.composition, preview.composition);
  assert.deepEqual(published.snapshot.composition.validation,
    { version: 2, domainCount: 2, variableCount: 3, mappingCount: 1, evidenceCount: 2 });
  const path = `releases/${published.id}`;
  const compiled = (await read(`${path}/compile`)).data;
  assert.equal(compiled.compiler.mode, "composed-linear-gaussian");
  assert.deepEqual(compiled.joint.entityIds, [employment.entityId, proxy.entityId, burden.entityId]);
  assert.deepEqual(compiled.joint.mean, [50, 19, 43]);
  close(compiled.joint.covariance[2][2], 15.56);
  assert.deepEqual(compiled.factors[1].mappingSource, { releaseId: published.id, snapshotPointer: "/composition/mappings/0" });
  assert.deepEqual(sourceArtifact(housingRelease, compiled.factors[1].source), housingEquations[0]);
  assert.deepEqual(sourceArtifact(laborRelease, compiled.variables[0].source), laborRelease.snapshot.entities
    .find(({ id }) => id === employment.entityId).definition);
  const jointPrior = (await read(`${path}/inference`)).data;
  assert.deepEqual(jointPrior.posterior.mean, compiled.joint.mean);
  assertComposedReference(jointPrior, reference.joint.prior, compiled, []);
  const laborOnly = (await read(`${path}/inference`, { evidenceId: employmentEvidence.id })).data;
  close(laborOnly.posterior.mean[2], 44.6);
  close(laborOnly.posterior.covariance[2][2], 14.28);
  assert.equal(laborOnly.measurements[0].source.releaseId, laborRelease.id);
  const observations = [["evidenceId", employmentEvidence.id], ["evidenceId", rentEvidence.id]];
  const posterior = (await read(`${path}/inference`, observations)).data;
  assertComposedReference(posterior, reference.joint.conditioned, compiled, [employmentEvidence, rentEvidence]);
  const reversedPosterior = (await read(`${path}/inference`, observations.toReversed())).data;
  assertComposedReference(reversedPosterior, reference.joint.reversed, compiled, [rentEvidence, employmentEvidence]);
  const jointRecord = await recordedConditioning(`${path}/inference`, observations.toReversed(), reversedPosterior);
  assert.deepEqual(jointRecord.request.composition, {
    source: { releaseId: published.id, snapshotPointer: "/composition" }, manifest: compiled.composition,
  });
  assert.deepEqual(jointRecord.bindings.map(({ measurement }) => measurement), reversedPosterior.measurements.map(({ source }) => source));
  const affineTracePath = `execution/replay?diagnostic=affine-gaussian-v1&variableId=${burden.entityId}`;
  async function verifyEntityAffineTrace(run, compilation, evidence, expected) {
    const traced = await postInference(affineTracePath, run.request);
    const { trace, ...execution } = traced;
    assert.deepEqual(execution, run);
    assert.equal(trace.kind, "affine-gaussian");
    assert.equal(trace.version, 1);
    assert.equal(trace.outcome.variableId, burden.entityId);
    assertReferenceNumbers([trace.outcome.prior.mean, trace.outcome.posterior.mean,
      trace.outcome.prior.variance, trace.outcome.posterior.variance], expected);
    assertReferenceNumbers([trace.outcome.change.mean, trace.outcome.change.variance],
      [expected[1] - expected[0], expected[3] - expected[2]]);
    assert.deepEqual(trace.constituents, compilation.composition.components.map(({ release }) => release));
    assert.equal(trace.assumptions, compilation.composition.assumptions);
    assert.deepEqual(trace.equations.map(({ variableId, equation, source }) => ({ variableId, equation, source })),
      compilation.factors.map(({ equation, source }) => ({ variableId: equation.variable.entityId, equation, source })));
    const { sourceLocation, priorVariance, ...tracedMapping } = trace.equations.find(({ variableId }) => variableId === proxy.entityId).mapping;
    assert.deepEqual(tracedMapping, compilation.composition.mappings[0]);
    assert.deepEqual(sourceLocation, { releaseId: run.request.release.id, snapshotPointer: "/composition/mappings/0" });
    assert.deepEqual(trace.conditioning, evidence.map(({ transformation, sourceCells }, index) =>
      ({ ...run.bindings[index], transformation, sourceCells })));
    for (const change of [
      (input) => { input.release.snapshotSha256 = "0".repeat(64); },
      (input) => { input.composition.manifest.components[0].release.snapshotSha256 = "0".repeat(64); },
      (input) => { input.composition.manifest.mappings[0].transformation.scale += 1; },
      (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
    ]) {
      const altered = structuredClone(run.request);
      change(altered);
      await postInference(affineTracePath, altered, 422);
    }
    return { traced, priorVariance };
  }
  const v2Trace = await verifyEntityAffineTrace(jointRecord, compiled, [rentEvidence, employmentEvidence],
    [43, 44.6 + 14.28 * 0.4 / 18.28, 15.56, 14.28 - 14.28 ** 2 / 18.28]);
  assertReferenceNumbers([v2Trace.priorVariance.propagated, v2Trace.priorVariance.residual, v2Trace.priorVariance.total], [0.64, 1, 1.64]);
  await postInference(affineTracePath.replace(burden.entityId, unselected.entityId), jointRecord.request, 422);
  close(posterior.posterior.mean[0], 52 + 1.6 * 0.4 / 18.28);
  close(posterior.posterior.mean[2], 44.6 + 14.28 * 0.4 / 18.28);
  assert.deepEqual(posterior.measurements.map(({ source }) => source.releaseId), [laborRelease.id, housingRelease.id]);
  await read(`${path}/inference`, { evidenceId: randomUUID() }, 422);

  for (const component of [laborFramework, housingFramework]) {
    await write("membership", { ...component.membership, expectedRevision: 2 });
  }
  const newerLabor = await publishComponent(laborFramework, [{
    ...employmentEquation, intercept: 60, contract: { ...employmentEquation.contract, temporalResolution: "quarterly" },
    referencePeriod: quarterlyPeriod,
  }],
    employment, employmentEvidence, "Later labor release", 3, { coverageMapping: {
      sourceCoverage: annualCoverage, source: "Synthetic calibration v1", rationale: "Use the annual observation as a proxy for Q4.",
    } });
  const mappedObservation = (await read(`releases/${newerLabor.id}/inference`, { evidenceId: employmentEvidence.id })).data;
  assert.deepEqual(mappedObservation.measurements[0].coverage.mapping.sourceCoverage, annualCoverage);
  assert.deepEqual(mappedObservation.measurements[0].coverage.target, quarterlyCoverage);
  const newerHousing = await publishComponent(housingFramework, [
    { ...housingEquations[0], contract: { ...scope, unit: "fraction" } }, { ...housingEquations[1], intercept: 8 },
  ],
    burden, rentEvidence, "Later housing release", 3);
  assert.equal(newerLabor.previousReleaseId, laborRelease.id);
  assert.equal(newerHousing.previousReleaseId, housingRelease.id);
  await write("membership", { ...combined.membership, expectedRevision: 2 });
  const exactConversion = { ...request, revision: 3, composition: { ...composition, components: [
    composition.components[0],
    { ...composition.components[1], release: { id: newerHousing.id, snapshotSha256: newerHousing.snapshotSha256 } },
  ], mappings: [{ ...mapping, target: { ...mapping.target, releaseId: newerHousing.id },
    compatibility: { ...mapping.compatibility, targetUnit: "fraction", unitMapping: "conversion" },
    transformation: { scale: 0.01, offset: 0, noiseVariance: 0 },
  }] } };
  await write("releases/validate", exactConversion, 200);
  const [conversion] = exactConversion.composition.mappings;
  const badScale = { ...exactConversion, composition: { ...exactConversion.composition, mappings: [
    { ...conversion, transformation: { ...conversion.transformation, scale: 1 } },
  ] } };
  assert.match((await write("releases/validate", badScale, 422)).error, /canonical scale/);
  const differentTemporalResolution = { ...exactConversion, composition: { ...exactConversion.composition,
    components: [{ ...composition.components[0], release: { id: newerLabor.id, snapshotSha256: newerLabor.snapshotSha256 } },
      exactConversion.composition.components[1]],
    mappings: [{ ...conversion, source: { ...conversion.source, releaseId: newerLabor.id } }],
  } };
  assert.match((await write("releases", differentTemporalResolution, 422)).error, /temporal resolution/);
  assert.equal((await write("releases", exactConversion)).previousReleaseId, published.id);

  await write("membership", { ...laborFramework.membership, expectedRevision: 3 });
  await write("membership", { ...combined.membership, expectedRevision: 3 });
  const regionalScope = { geography: { ...scope.geography, code: "regional-market" }, temporalResolution: "quarterly" };
  const localScope = { geography: scope.geography, temporalResolution: scope.temporalResolution };
  const regionalEvidence = await laborObservation({ ...quarterlyCoverage, ...regionalScope });
  const regionalLabor = await publishComponent(laborFramework, [{
    ...employmentEquation, intercept: 52, contract: { ...employmentEquation.contract, ...regionalScope }, referencePeriod: quarterlyPeriod,
  }], employment, regionalEvidence, "Quarterly regional labor release", 4);
  const scopedMapping = {
    source: { ...mapping.source, releaseId: regionalLabor.id }, target: conversion.target,
    transformation: { offset: 0.02, scale: 0.004, noiseVariance: 0.0001 },
    compatibility: {
      semanticCorrespondence: mapping.compatibility.semanticCorrespondence, interpretation: mapping.compatibility.interpretation,
      sourceUnit: "percent", targetUnit: "fraction", unitMapping: "affine", population: scope.population,
      sourceScope: regionalScope, targetScope: localScope,
      geographyMapping: { source: "Synthetic regional and local market calibration v1", rationale: "Use the regional rate as a predictor for the local housing input." },
      temporalMapping: { source: "Synthetic quarterly and annual model calibration v1", rationale: "Model the annual input from the pinned quarterly rate distribution." },
    },
  };
  const scoped = {
    version: 3, assumptions: "Use a calibrated geographic and temporal transfer with independent residual noise.",
    components: [{ ...composition.components[0], release: { id: regionalLabor.id, snapshotSha256: regionalLabor.snapshotSha256 } },
      exactConversion.composition.components[1]], mappings: [scopedMapping],
  };
  const scopedRequest = { ...request, revision: 4, title: "Regional labor and local housing", composition: scoped };
  for (const [changes, issue] of [
    [{ sourceScope: localScope, targetScope: regionalScope }, /geography must match/],
    [{ sourceScope: { ...regionalScope, temporalResolution: "annual" } }, /temporal resolution must match/],
    [{ geographyMapping: undefined }, /requires geography mapping provenance/],
    [{ temporalMapping: undefined }, /requires temporal mapping provenance/],
    [{ unitMapping: "conversion" }, /requires an affine mapping/],
    [{ population: { ...scope.population, revision: 2 } }, /same exact population/],
  ]) {
    const invalid = { ...scoped, mappings: [{ ...scopedMapping, compatibility: { ...scopedMapping.compatibility, ...changes } }] };
    assert.match((await write("releases/validate", { ...scopedRequest, composition: invalid }, 422)).error, issue);
    assert.match((await write("releases", { ...scopedRequest, composition: invalid }, 422)).error, issue);
    await runCompositionDraft({ composition: invalid }, 422);
  }
  const blankProvenance = { ...scoped, mappings: [{ ...scopedMapping, compatibility: {
    ...scopedMapping.compatibility, geographyMapping: { ...scopedMapping.compatibility.geographyMapping, source: " " },
  } }] };
  await write("releases/validate", { ...scopedRequest, composition: blankProvenance }, 400);
  const temporalOnly = { ...scoped, components: differentTemporalResolution.composition.components, mappings: [{
    ...scopedMapping, source: differentTemporalResolution.composition.mappings[0].source,
    compatibility: { ...scopedMapping.compatibility, sourceScope: { ...localScope, temporalResolution: "quarterly" }, geographyMapping: undefined },
  }] };
  await write("releases/validate", { ...scopedRequest, composition: temporalOnly }, 200);
  const redundantGeography = { ...temporalOnly, mappings: [{ ...temporalOnly.mappings[0], compatibility: {
    ...temporalOnly.mappings[0].compatibility, geographyMapping: scopedMapping.compatibility.geographyMapping,
  } }] };
  await write("releases/validate", { ...scopedRequest, composition: redundantGeography }, 422);

  const scopedPreview = await write("releases/validate", scopedRequest, 200);
  await runCompositionDraft({ composition: scoped, evidenceIds: [employmentEvidence.id] }, 422);
  const scopedDraft = await runCompositionDraft({ composition: scoped, evidenceIds: [regionalEvidence.id],
    outcomes: [{ variable: { ...housingOutcome, releaseId: newerHousing.id } }] });
  const scopedRelease = await write("releases", scopedRequest);
  assert.deepEqual(scopedRelease.snapshot.composition, scopedPreview.composition);
  assert.deepEqual(scopedRelease.snapshot.composition.mappings[0], scopedMapping);
  const scopedPath = `releases/${scopedRelease.id}`;
  const scopedCompile = (await read(`${scopedPath}/compile`)).data;
  const mappedFactor = scopedCompile.factors.find(({ equation }) => equation.variable.entityId === proxy.entityId);
  assert.deepEqual(sourceArtifact(scopedRelease, mappedFactor.mappingSource), scopedMapping);
  assert.deepEqual(sourceArtifact(newerHousing, mappedFactor.source).contract.geography, localScope.geography);
  close(scopedCompile.joint.mean[2], 8 + 2 * (0.02 + 0.004 * 52));
  const scopedQuery = { evidenceId: regionalEvidence.id };
  const scopedInference = (await read(`${scopedPath}/inference`, scopedQuery)).data;
  assert.deepEqual(scopedInference.posterior, scopedDraft.baseline.posterior);
  close(scopedInference.posterior.mean[2], 8 + 2 * (0.02 + 0.004 * 53));
  const scopedRecord = await recordedConditioning(`${scopedPath}/inference`, [["evidenceId", regionalEvidence.id]], scopedInference);
  const v3Trace = await verifyEntityAffineTrace(scopedRecord, scopedCompile, [regionalEvidence], [
    8 + 2 * (0.02 + 0.004 * 52), 8 + 2 * (0.02 + 0.004 * 53),
    9 + 4 * (0.0001 + 4 * 0.004 ** 2), 9 + 4 * (0.0001 + 2 * 0.004 ** 2),
  ]);
  assertReferenceNumbers([v3Trace.priorVariance.propagated, v3Trace.priorVariance.residual, v3Trace.priorVariance.total],
    [0.000064, 0.0001, 0.000164]);
  const sourceTrace = v3Trace.traced.trace.equations.find(({ variableId }) => variableId === employment.entityId);
  assertReferenceNumbers([sourceTrace.covarianceWithOutcome.prior, sourceTrace.covarianceWithOutcome.posterior], [0.032, 0.016]);
  for (const scopeMapping of ["geographyMapping", "temporalMapping"]) {
    const altered = structuredClone(scopedRecord.request);
    altered.composition.manifest.mappings[0].compatibility[scopeMapping].source = "Altered provenance";
    await postInference(affineTracePath, altered, 422);
  }

  await write("membership", { ...laborFramework.membership, expectedRevision: 4 });
  const annualRegion = { ...regionalScope, temporalResolution: "annual" };
  const unverifiedCoverage = { evidenceIds: [missingCoverage.id], source: "Synthetic release notes",
    rationale: "Use this legacy observation under the assumption that it covers the annual regional market." };
  const annualLaborRequest = await componentRequest(laborFramework, [{
    ...employmentEquation, intercept: 80, contract: { ...employmentEquation.contract, ...annualRegion },
  }], employment, missingCoverage, "Annual regional successor", 5, { unverifiedCoverage });
  assert.match((await write("releases/validate", annualLaborRequest, 422)).error, /complete observation coverage/);
  const annualRegionalEvidence = await laborObservation({ ...annualCoverage, ...annualRegion });
  const annualLabor = await write("releases", { ...annualLaborRequest, structuralEvidenceIds: [annualRegionalEvidence.id] });
  assert.equal(annualLabor.previousReleaseId, regionalLabor.id);
  await read(`releases/${annualLabor.id}/inference`, { evidenceId: missingCoverage.id }, 422);
  await write("membership", { ...housingFramework.membership, expectedRevision: 3 });
  const latestHousing = await publishComponent(housingFramework, [
    { ...housingEquations[0], contract: { ...scope, unit: "fraction" } }, { ...housingEquations[1], intercept: 16 },
  ], burden, rentEvidence, "Later local housing forecast", 4);
  assert.equal(latestHousing.previousReleaseId, newerHousing.id);
  const geographyOnly = { ...scoped, components: [{ ...scoped.components[0],
    release: { id: annualLabor.id, snapshotSha256: annualLabor.snapshotSha256 },
  }, scoped.components[1]], mappings: [{ ...scopedMapping, source: { ...scopedMapping.source, releaseId: annualLabor.id },
    compatibility: { ...scopedMapping.compatibility, sourceScope: annualRegion, temporalMapping: undefined },
  }] };
  await runCompositionDraft({ composition: geographyOnly });
  assert.deepEqual((await read(scopedPath)).data, scopedRelease);
  assert.deepEqual((await read(`${scopedPath}/compile`)).data, scopedCompile);
  assert.deepEqual((await read(`${scopedPath}/inference`, scopedQuery)).data, scopedInference);
  assert.deepEqual(await runCompositionDraft(scopedDraft.inputs), scopedDraft);
  assert.deepEqual((await read(path)).data, published);
  assert.deepEqual((await read(`${path}/compile`)).data, compiled);
  assert.deepEqual((await read(`${path}/inference`, observations)).data, posterior);
  assert.deepEqual(await replay(jointRecord.request, 200, "execution"), jointRecord);
  assert.deepEqual(await postInference(affineTracePath, jointRecord.request), v2Trace.traced);
  assert.deepEqual(await postInference(affineTracePath, scopedRecord.request), v3Trace.traced);
  for (const [release, selection] of [[published, observations.toReversed()], [scopedRelease, [["evidenceId", regionalEvidence.id]]]]) {
    t.diagnostic(`Entity affine trace fixture ${JSON.stringify({ domain: request.domain, framework: request.framework,
      title: release.title, version: release.version, releaseId: release.id, outcome: burden.entityId,
      evidence: selection.map(([, id]) => id), scoped: release.id === scopedRelease.id })}`);
  }
  assert.deepEqual(await runCompositionDraft(draft.inputs), draft);

  await t.test("publishes independent measurement reviews and preserves earlier findings", async () => {
    const validationRoute = "measurement-validations";
    const findings = ["construct", "population", "geography", "temporal", "criterion"].map((dimension) => ({
      dimension, status: dimension === "criterion" ? "insufficient-evidence" : "supported",
      rationale: "Synthetic reviewer finding.", sources: [{ label: "Fixture protocol", url: "https://example.org/market-protocol" }],
    }));
    const review = { release: composition.components[0].release, observationEntityId: employment.entityId,
      intendedUse: { slug: "annual-labor-proxy", quantity: "Annual employment rate", unit: "percent",
        population: "Shared market households", geography: "Combined synthetic area", referencePeriod },
      proxyEvidenceIds: [employmentEvidence.id], findings, conclusion: "The reference comparison has yet to be verified." };
    assert.equal((await send(validationRoute, review, false)).status, 401);
    assert.match((await write(validationRoute, { ...review, findings: findings.slice(1) }, 400)).error, /each measurement validation dimension/);
    assert.match((await write(validationRoute, { ...review, proxyEvidenceIds: [wrongPeriod.id] }, 422)).error, /must be pinned/);
    assert.match((await write(validationRoute, { ...review, referenceEvidenceIds: [employmentEvidence.id] }, 422)).error, /distinct/);
    assert.match((await write(validationRoute, { ...review,
      release: { ...review.release, snapshotSha256: "0".repeat(64) } }, 422)).error, /exact fingerprint/);

    const published = await write(validationRoute, review);
    assert.equal(published.version, 1);
    assert.equal(published.snapshot.status, "insufficient-evidence");
    assert.deepEqual(sourceArtifact(laborRelease, published.snapshot.measurement.source), laborRelease.snapshot.gaussianMeasurements[0]);
    assert.deepEqual(published.snapshot.proxyEvidence, [employmentEvidence]);
    assert.deepEqual(published.snapshot.referenceEvidence, []);
    const revise = { ...review, validationId: published.id, expectedVersion: 1,
      referenceEvidenceIds: [wrongPeriod.id], conclusion: "The comparison reveals a temporal mismatch.",
      findings: findings.map((finding) => finding.dimension === "temporal" ? { ...finding, status: "mismatch" } : finding) };
    await write(validationRoute, { ...revise, intendedUse: { ...review.intendedUse, slug: "different-use" } }, 422);
    const revised = await write(validationRoute, revise);
    assert.equal(revised.version, 2);
    assert.equal(revised.previousVersion, 1);
    assert.equal(revised.snapshot.status, "unsupported");
    assert.deepEqual(revised.snapshot.referenceEvidence, [wrongPeriod]);
    await write(validationRoute, revise, 409);
    const supported = await write(validationRoute, { ...revise, expectedVersion: 2,
      findings: findings.map((finding) => ({ ...finding, status: "supported" })),
      conclusion: "The updated fixture checks support this use." });
    assert.equal(supported.snapshot.status, "supported");
    const { data: { validations } } = await read(validationRoute, { releaseId: laborRelease.id, use: review.intendedUse.slug });
    assert.deepEqual(validations, [supported]);
    assert.deepEqual((await read(`${validationRoute}/${published.id}`, { version: 1 })).data, published);
    assert.deepEqual((await read(`releases/${laborRelease.id}`)).data, laborRelease);

    const path = "calibration-attempts";
    const assessment = { slug: `labor-feasibility-${randomUUID()}`, releases: [review.release],
      evidenceIds: [employmentEvidence.id], measurementValidations: [{ id: published.id, version: 1 }],
      design: { parameter: "Employment response", predictor: "Labor-market input", outcome: "Employment change",
        population: "Shared market households", geography: "Combined synthetic area", referencePeriod,
        method: "Review availability of aligned input and outcome observations." },
      reason: { code: "missing-outcome-observations", detail: "Comparable outcome data are missing.", neededEvidence: "A paired outcome series." } };
    assert.equal((await send(path, assessment, false)).status, 401);
    assert.match((await write(path, { ...assessment,
      releases: [{ ...review.release, snapshotSha256: "0".repeat(64) }] }, 422)).error, /exact release fingerprints/);
    await write(path, { ...assessment, measurementValidations: [{ id: published.id, version: 999 }] }, 404);
    const attempt = await write(path, assessment);
    assert.equal(attempt.snapshot.kind, "feasibility-review");
    assert.equal(attempt.snapshot.status, "insufficient-evidence");
    assert.deepEqual(attempt.snapshot.evidence, [employmentEvidence]);
    assert.deepEqual(attempt.snapshot.measurementValidations, assessment.measurementValidations);
    assert.deepEqual(attempt.snapshot.design, assessment.design);
    const update = { ...assessment, expectedVersion: 1, reason: { ...assessment.reason, detail: "Coverage gaps remain after review." } };
    const successor = await write(path, update);
    assert.equal(successor.previousVersion, 1);
    assert.equal(successor.version, 2);
    await write(path, update, 409);
    assert.deepEqual((await read(path, { slug: assessment.slug })).data, successor);
    assert.deepEqual((await read(path, { slug: assessment.slug, version: 1 })).data, attempt);
  });

  await t.test("fits a versioned affine mapping and compiles it with held-out diagnostics", async (fitTest) => {
    const samples = await Promise.all([[1, 2], [2, 5], [3, 5], [4, 8], [5, 10], [6, 25]].map(async ([x, y], index) => {
      const year = 2018 + index;
      const coverage = { ...annualCoverage, referencePeriod: { start: `${year}-01-01`, end: `${year}-12-31` } };
      const [source, target] = await Promise.all([
        observedEvidence(labor, employment, "Employment", x, `Labor ${year}`, coverage),
        observedEvidence(housing, proxy, "LaborInput", y, `Housing ${year}`, coverage, 201, "index"),
      ]);
      return { sourceEvidenceId: source.id, targetEvidenceId: target.id };
    }));
    const fit = {
      sourceEndpoint: { release: composition.components[0].release, entityId: employment.entityId },
      targetEndpoint: { release: composition.components[1].release, entityId: proxy.entityId },
      training: samples.slice(0, 4), validation: samples.slice(4),
    };
    const calibrationRoute = "mapping-calibrations";
    assert.match((await write(calibrationRoute, { ...fit, training: samples.slice(0, 2) }, 422)).error, /at least 3/);
    assert.match((await write(calibrationRoute, { ...fit, validation: [samples[0]] }, 422)).error, /reuse evidence/);
    assert.match((await write(calibrationRoute, { ...fit, validation: [
      { sourceEvidenceId: wrongPeriod.id, targetEvidenceId: samples[4].targetEvidenceId },
    ] }, 422)).error, /same population, geography, resolution, and dates/);

    const attemptSlug = `labor-fit-attempt-${randomUUID()}`;
    const shortTraining = samples.slice(0, 2);
    const blocked = await write(calibrationRoute, { ...fit, training: shortTraining, attempt: { slug: attemptSlug } });
    assert.equal(blocked.status, "insufficient-evidence");
    assert.equal(blocked.attempt.version, 1);
    assert.equal(blocked.attempt.snapshot.kind, "affine-fit");
    assert.equal(blocked.attempt.snapshot.reason.code, "insufficient-pairs");
    assert.deepEqual(blocked.attempt.snapshot.fit, { ...fit, training: shortTraining,
      method: { kind: "ordinary-least-squares-affine", version: 2 } });
    assert.deepEqual(blocked.attempt.snapshot.evidence.map(({ id }) => id),
      [...shortTraining, ...fit.validation].flatMap(({ sourceEvidenceId, targetEvidenceId }) => [sourceEvidenceId, targetEvidenceId]));
    assert.equal(blocked.attempt.snapshot.evidence[0].dataset.sourceSha256.length, 64);
    const retry = { ...fit, validation: [{ sourceEvidenceId: wrongPeriod.id, targetEvidenceId: samples[4].targetEvidenceId }],
      attempt: { slug: attemptSlug, expectedVersion: 1 } };
    const blockedAgain = await write(calibrationRoute, retry);
    assert.equal(blockedAgain.attempt.previousVersion, 1);
    assert.equal(blockedAgain.attempt.snapshot.reason.code, "incompatible-evidence");
    assert.deepEqual(blockedAgain.attempt.snapshot.fit.validation, retry.validation);
    assert.match(blockedAgain.attempt.snapshot.reason.detail, /same population, geography, resolution, and dates/);
    await write(calibrationRoute, retry, 409);
    assert.deepEqual((await read("calibration-attempts", { slug: attemptSlug, version: 1 })).data, blocked.attempt);
    assert.deepEqual((await read("calibration-attempts", { slug: attemptSlug })).data, blockedAgain.attempt);
    const missingPinSlug = `invalid-fit-pin-${randomUUID()}`;
    await write(calibrationRoute, { ...fit, training: [{ ...samples[0], sourceEvidenceId: randomUUID() }],
      attempt: { slug: missingPinSlug } }, 404);
    await read("calibration-attempts", { slug: missingPinSlug }, 404);
    const calibration = await write(calibrationRoute, { ...fit, attempt: { slug: attemptSlug, expectedVersion: 2 } });
    assert.deepEqual((await read("calibration-attempts", { slug: attemptSlug })).data, blockedAgain.attempt);
    assert.equal(calibration.version, 1);
    assert.equal(calibration.previousVersion, null);
    assert.equal(calibration.snapshot.method.version, 2);
    const { offset, scale, noiseVariance, standardErrors, residualDegreesOfFreedom, offsetScaleCovariance } = calibration.snapshot.estimates;
    close(offset, 0.5);
    close(scale, 1.8);
    close(noiseVariance, 0.9);
    close(standardErrors.scale, Math.sqrt(0.9 / 5));
    close(standardErrors.offset, Math.sqrt(0.9 * (1 / 4 + 2.5 ** 2 / 5)));
    close(offsetScaleCovariance, -2.5 * 0.9 / 5);
    assert.equal(residualDegreesOfFreedom, 2);
    close(calibration.snapshot.diagnostics.trainingRmse, Math.sqrt(0.45));
    close(calibration.snapshot.diagnostics.validationRmse, Math.hypot(0.5, 13.7) / Math.sqrt(2));
    close(calibration.snapshot.diagnostics.validationMeanError, 7.1);
    const predictionCheck = calibration.snapshot.diagnostics.validationPrediction95;
    const { metricContext, uncertaintyReport } = calibration.snapshot;
    assert.equal(metricContext.metrics.trainingRmse.method.id, "in-sample-rmse");
    assert.equal(metricContext.metrics.validationRmse.method.id, "held-out-rmse");
    assert.deepEqual(metricContext.scope.training.map(({ source }) => source.id), samples.slice(0, 4).map(({ sourceEvidenceId }) => sourceEvidenceId));
    assert.deepEqual(metricContext.scope.validation.map(({ target }) => target.id), samples.slice(4).map(({ targetEvidenceId }) => targetEvidenceId));
    assert.equal(uncertaintyReport.components.parameter.quantities[1].pointer, "/estimates/offsetScaleCovariance");
    close(uncertaintyReport.components.process.quantities[0].value, noiseVariance);
    assert.equal(uncertaintyReport.components.evaluationSampling.status, "unavailable");
    // At two degrees of freedom, central probability p gives t = sqrt(2p² / (1 − p²)).
    const tCritical = Math.sqrt(2 * 0.95 ** 2 / (1 - 0.95 ** 2));
    close(predictionCheck.criticalValue, tCritical);
    assert.equal(predictionCheck.totalCount, 2);
    assert.equal(predictionCheck.coveredCount, 1);
    for (const [index, observation] of predictionCheck.observations.entries()) {
      const x = 5 + index;
      const predicted = 0.5 + 1.8 * x;
      const radius = tCritical * Math.sqrt(0.9 * (1 + 1 / 4 + (x - 2.5) ** 2 / 5));
      close(observation.predicted, predicted);
      close(observation.predictionInterval95.lower, predicted - radius);
      close(observation.predictionInterval95.upper, predicted + radius);
      assert.equal(observation.observed, index === 0 ? 10 : 25);
      assert.equal(observation.covered, index === 0);
      assert.equal(observation.sourceEvidenceId, samples[4 + index].sourceEvidenceId);
      assert.equal(observation.targetEvidenceId, samples[4 + index].targetEvidenceId);
    }
    assert.equal(calibration.snapshot.validation[0].source.id, samples[4].sourceEvidenceId);
    assert.equal(calibration.snapshot.validation[0].target.sourceCells[0].rawValue, "10");

    await write("membership", { ...combined.membership, expectedRevision: 4 });
    const fittedMapping = { ...mapping, transformation: { offset, scale, noiseVariance },
      calibration: { id: calibration.id, version: calibration.version } };
    const fitted = { ...request, revision: 5, title: "Fitted labor to housing mapping",
      composition: { ...composition, mappings: [fittedMapping] } };
    const tampered = { ...fitted, composition: { ...fitted.composition, mappings: [{
      ...fittedMapping, transformation: { ...fittedMapping.transformation, scale: 2 },
    }] } };
    assert.match((await write("releases/validate", tampered, 422)).error, /match the pinned calibration version/);
    await write("releases", tampered, 422);
    await runCompositionDraft({ composition: tampered.composition }, 422);
    const calibratedDraft = await runCompositionDraft({ composition: fitted.composition });
    assert.equal(calibratedDraft.factors.find(({ calibration }) => calibration).calibration.id, calibration.id);
    const calibrated = await write("releases", fitted);
    assert.equal(calibrated.previousReleaseId, scopedRelease.id);
    assert.deepEqual(await postInference(affineTracePath, scopedRecord.request), v3Trace.traced);
    const calibratedPath = `releases/${calibrated.id}`;
    const calibratedCompile = (await read(`${calibratedPath}/compile`)).data;
    const calibratedFactor = calibratedCompile.factors.find(({ calibration }) => calibration);
    assert.equal(calibratedFactor.calibration.id, calibration.id);
    assert.deepEqual(calibratedFactor.calibration.standardErrors, standardErrors);
    assert.deepEqual(calibratedFactor.calibration.diagnostics, calibration.snapshot.diagnostics);
    assert.deepEqual(sourceArtifact(calibrated, calibratedFactor.mappingSource), fittedMapping);
    const jointRun = (await read(`${calibratedPath}/inference`)).data;
    assert.deepEqual(jointRun.posterior, calibratedDraft.baseline.posterior);
    close(jointRun.posterior.mean[2], 186);
    close(jointRun.posterior.covariance[2][2], 64.44);

    const uncertainMapping = { ...fittedMapping, coefficientUncertainty: "gaussian-quadrature-v1" };
    const uncertain = { ...fitted.composition, mappings: [uncertainMapping] };
    const unpinned = { ...uncertainMapping, calibration: undefined };
    assert.match((await runCompositionDraft({ composition: { ...uncertain, mappings: [unpinned] } }, 422)).error,
      /requires a pinned method-version-2 affine fit/);
    assert.match((await runCompositionDraft({ composition: { ...uncertain, mappings: [uncertainMapping, uncertainMapping] } }, 422)).error,
      /at most one calibrated mapping/);
    const propagated = await runCompositionDraft({ composition: uncertain, outcomes: [{ variable: housingOutcome }] });
    assert.equal(propagated.method.kind, "gauss-hermite-coefficient-mixture");
    assert.equal(propagated.baseline.posterior.kind, "gaussian-mixture-moments");
    assert.equal(propagated.baseline.forecasts[0].intervalMethod, "moment-matched-normal");
    const addedVariance = (mean, variance) => 0.9 / 4 + 0.9 / 5 * ((mean - 2.5) ** 2 + variance);
    close(propagated.baseline.posterior.mean[2], 186);
    close(propagated.baseline.posterior.covariance[0][2], jointRun.posterior.covariance[0][2]);
    close(propagated.baseline.posterior.covariance[2][2], 64.44 + 4 * addedVariance(50, 4));

    await write("membership", { ...combined.membership, expectedRevision: 5 });
    const publishedUncertain = await write("releases", { ...fitted, revision: 6, composition: uncertain,
      title: "Fitted labor to housing mapping with coefficient uncertainty" });
    const uncertainPath = `releases/${publishedUncertain.id}`;
    const uncertainCompile = (await read(`${uncertainPath}/compile`)).data;
    close(uncertainCompile.joint.covariance[2][2], 64.44 + 4 * addedVariance(50, 4));
    const sourceEvidence = { evidenceId: employmentEvidence.id };
    const plugInConditioned = (await read(`${calibratedPath}/inference`, sourceEvidence)).data;
    const uncertainConditioned = (await read(`${uncertainPath}/inference`, sourceEvidence)).data;
    const mixturePrior = (await read(`${uncertainPath}/inference`)).data;
    assertComposedReference(mixturePrior, reference.mixture.prior, uncertainCompile, []);
    const mixturePaired = (await read(`${uncertainPath}/inference`, observations)).data;
    assertComposedReference(mixturePaired, reference.mixture.conditioned, uncertainCompile, [employmentEvidence, rentEvidence]);
    const mixtureReversed = (await read(`${uncertainPath}/inference`, observations.toReversed())).data;
    assertComposedReference(mixtureReversed, reference.mixture.reversed, uncertainCompile, [rentEvidence, employmentEvidence]);
    const mixtureRecord = await recordedConditioning(`${uncertainPath}/inference`, observations, mixturePaired, "approximate");
    assert.deepEqual(mixtureRecord.request.composition.manifest, uncertainCompile.composition);
    const mismatched = structuredClone(mixtureRecord.request);
    mismatched.composition.manifest.components.reverse();
    assert.match((await replay(mismatched, 422, "execution")).error, /composition does not match/);
    assert.equal(uncertainConditioned.method.kind, propagated.method.kind);
    close(uncertainConditioned.evidenceScore.value, plugInConditioned.evidenceScore.value);
    close(uncertainConditioned.posterior.mean[2], plugInConditioned.posterior.mean[2]);
    close(uncertainConditioned.posterior.covariance[2][2],
      plugInConditioned.posterior.covariance[2][2] + 4 * addedVariance(52, 2));

    const uncertaintyTracePath = `execution/replay?diagnostic=calibrated-affine-gaussian-v1&variableId=${burden.entityId}`;
    const uncertaintyTraces = [];
    for (const [query, mean, variance] of [[{}, 50, 4], [sourceEvidence, 52, 2]]) {
      const record = (await read(`${uncertainPath}/inference`, { format: "execution-v1", ...query })).data;
      const traced = await postInference(uncertaintyTracePath, record.request);
      const { trace, ...execution } = traced;
      assert.deepEqual(execution, record);
      assert.equal(trace.kind, "calibrated-affine-gaussian");
      assert.equal(trace.version, 1);
      const within = 9 + 4 * (0.9 + 0.9 / 4 + variance * (1.8 ** 2 + 0.9 / 5));
      const between = 4 * (mean - 2.5) ** 2 * (0.9 / 5);
      close(trace.variance.withinComponent, within);
      close(trace.variance.betweenComponent, between);
      close(trace.variance.total, within + between);
      close(trace.outcome.mean, 5 + 2 * (0.5 + 1.8 * mean));
      assert.equal(trace.components.length, 25);
      for (const part of trace.components) close(part.weight, part.priorWeight);
      uncertaintyTraces.push(traced);
    }
    const pairedTrace = await postInference(uncertaintyTracePath, mixtureRecord.request);
    const { trace: paired, ...pairedExecution } = pairedTrace;
    assert.deepEqual(pairedExecution, mixtureRecord);
    assert.equal(paired.calibration.id, calibration.id);
    assert.equal(paired.calibration.version, 1);
    assert.deepEqual(paired.calibration.estimates, calibration.snapshot.estimates);
    assert.deepEqual(paired.calibration.training.map(({ source, target }) => ({
      sourceEvidenceId: source.id, targetEvidenceId: target.id,
    })), fit.training);
    assert.deepEqual(paired.constituents, uncertain.components.map(({ release }) => release));
    assert.deepEqual(paired.mapping.source, uncertainCompile.factors.find(({ calibration }) => calibration).mappingSource);
    close(paired.mapping.fixedResidualVariance, 0.9);
    assert.deepEqual(paired.conditioning.map(({ pin }) => pin), mixtureRecord.request.evidence);
    assert.deepEqual(paired.conditioning[1].sourceCells, rentEvidence.sourceCells);
    const referenceNodes = paired.components.map(({ slope, priorWeight }) => {
      // Update the scalar housing outcome analytically at each slope after the source observation.
      const mean = 5 + 2 * (0.5 + 2.5 * 1.8 + slope * (52 - 2.5));
      const variance = 9 + 4 * (0.9 + 0.9 / 4 + 2 * slope ** 2);
      const observationVariance = variance + 4;
      return { weight: priorWeight * Math.exp(-0.5 * (45 - mean) ** 2 / observationVariance) / Math.sqrt(observationVariance),
        mean: mean + variance * (45 - mean) / observationVariance, variance: variance * 4 / observationVariance };
    });
    const normalizer = referenceNodes.reduce((sum, node) => sum + node.weight, 0);
    const referenceMean = referenceNodes.reduce((sum, node) => sum + node.weight * node.mean / normalizer, 0);
    const referenceWithin = referenceNodes.reduce((sum, node) => sum + node.weight * node.variance / normalizer, 0);
    const referenceBetween = referenceNodes.reduce((sum, node) => sum + node.weight * (node.mean - referenceMean) ** 2 / normalizer, 0);
    for (const [i, node] of referenceNodes.entries()) {
      close(paired.components[i].weight, node.weight / normalizer);
      close(paired.components[i].mean, node.mean);
      close(paired.components[i].variance, node.variance);
    }
    assert.ok(paired.components.some(({ priorWeight, weight }) => Math.abs(priorWeight - weight) > 0.01));
    close(paired.outcome.mean, referenceMean);
    close(paired.variance.withinComponent, referenceWithin);
    close(paired.variance.betweenComponent, referenceBetween);
    close(paired.variance.total, referenceWithin + referenceBetween);
    uncertaintyTraces.push(pairedTrace);
    for (const change of [
      (input) => { input.composition.manifest.mappings[0].calibration.version += 1; },
      (input) => { input.composition.manifest.components[0].release.snapshotSha256 = "0".repeat(64); },
      (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
    ]) {
      const tampered = structuredClone(mixtureRecord.request);
      change(tampered);
      await postInference(uncertaintyTracePath, tampered, 422);
    }

    await fitTest.test("conditions and replays mixed evidence across composed Gaussian priors and coefficient mixtures", async (t) => {
      const surveyItem = await define(housing.id, "observed_variable", "Reported rent burden severity");
      const surveyFramework = await framework(housing, "ordinal-housing", "Survey responses reflect modeled rent burden.");
      const mixedFramework = await framework(housing, "combined-mixed", "Labor evidence and survey answers inform the housing joint.");
      surveyFramework.membership.definitions.push(...[proxy, burden, surveyItem].map((variable) => ({ ...ref(variable), role: "adopts" })),
        { ...ref(population), role: "references",
          sourceFramework: { domainId: labor.id, frameworkId: laborFramework.membership.frameworkId, revision: 2 } });
      await write("membership", surveyFramework.membership);
      await write("membership", mixedFramework.membership);
      const example = JSON.parse(await readFile(new URL("../examples/synthetic-housing-confidence-ordinal-survey.json", import.meta.url), "utf8"));
      const [transformation] = example.transformations;
      const surveyRows = ["example-high", "example-low"];
      const surveyDataset = await write("datasets", { ...example, domain: housing.slug, sourceText: '["example-high",20]\n["example-low",30]\n',
        metadata: { ...example.metadata, observationCoverage: surveyRows.map((rowKey) => ({
          rowKey, transformationSlug: transformation.slug, coverage: annualCoverage,
        })) },
      });
      const { records: [surveyHigh, surveyLow] } = await write("dataset-evidence", { datasetId: surveyDataset.datasetId,
        datasetVersion: 1, target: ref(surveyItem), transformationSlug: transformation.slug, rowKeys: surveyRows });
      const { structuralModel } = await componentRequest(surveyFramework, housingEquations, burden, rentEvidence, "Mixed housing model");
      const scope = surveyFramework.candidate;
      const loading = 0.01;
      const ordinalInput = { ...scope, label: "Reported severity", specification: { kind: "ordinal-probit", version: 1, channel: {
        target: ref(burden), observationTarget: ref(surveyItem), unit: "survey-response-code", targetCoverage: annualCoverage,
        loading, thresholds: [44.6 * loading], categories: [{ code: 30, label: "Low" }, { code: 20, label: "High" }],
        assumptions: "Independent standard normal survey response errors.",
      } } };
      const ordinal = await write("measurement-models", ordinalInput);
      const gaussian = await write("measurement-models", { ...scope, label: "Reported rent burden", specification: {
        kind: "linear-gaussian", version: 1, channel: { target: ref(burden), unit: "percent", variance: 4,
          targetCoverage: annualCoverage, assumptions: "Independent Gaussian measurement errors." },
      } });
      const pin = ({ id, revision }) => ({ id, revision });
      const releasePin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
      const housingInput = { ...scope, title: "Gaussian and ordinal housing measurements", structuralModel,
        measurementModels: [pin(gaussian), pin(ordinal)], structuralEvidenceIds: [rentEvidence.id, surveyHigh.id, surveyLow.id] };
      const ordinalHousing = await write("releases", housingInput);
      const manifest = (housingRelease, selectedMapping = mapping) => ({
        ...composition,
        components: [composition.components[0], { ...composition.components[1], release: releasePin(housingRelease) }],
        mappings: [{ ...selectedMapping, target: { ...selectedMapping.target, releaseId: housingRelease.id } }],
      });
      const mixedInput = { ...mixedFramework.candidate, title: "Mixed labor and housing composition", composition: manifest(ordinalHousing) };
      const { composition: preview } = await write("releases/validate", mixedInput, 200);
      assert.equal(preview.validation.evidenceCount, 4);
      const skipped = await write("releases/validate", { ...mixedInput, composition: { ...mixedInput.composition,
        components: [composition.components[0], { ...mixedInput.composition.components[1], variableIds: [proxy.entityId] }],
      } }, 200);
      assert.equal(skipped.composition.validation.evidenceCount, 1);

      const mixed = await write("releases", mixedInput);
      const path = `releases/${mixed.id}`;
      const { data: compiled } = await read(`${path}/compile`);
      const [ordinalChannel] = compiled.components[1].ordinalMeasurements;
      assert.deepEqual(ordinalChannel.source, { releaseId: ordinalHousing.id, snapshotPointer: "/ordinalMeasurements/0",
        measurementModel: { ...pin(ordinal), specificationVersion: 1 } });
      const query = [["evidenceId", surveyHigh.id], ["evidenceId", employmentEvidence.id]];
      const { data: result } = await read(`${path}/inference`, query);
      assert.equal(result.method.kind, "composed-gaussian-then-ordinal");
      assert.equal(result.posterior.kind, "ordinal-conditioned-moments");
      assert.equal(result.evidenceScore.kind, "log-mixed-density");
      close(result.evidenceScore.gaussianLogDensity, laborOnly.evidenceScore.value);
      close(result.evidenceScore.ordinalLogProbabilityGivenGaussian, Math.log(0.5));
      close(result.evidenceScore.value, laborOnly.evidenceScore.value + Math.log(0.5));
      const conditional = laborOnly.posterior;
      const burdenIndex = conditional.entityIds.indexOf(burden.entityId);
      const update = conditional.covariance.map((row) => loading * row[burdenIndex] /
        Math.sqrt(1 + loading ** 2 * conditional.covariance[burdenIndex][burdenIndex]));
      result.posterior.mean.forEach((value, i) => close(value, conditional.mean[i] + update[i] * Math.sqrt(2 / Math.PI)));
      result.posterior.covariance.forEach((row, i) => row.forEach((value, j) =>
        close(value, conditional.covariance[i][j] - update[i] * update[j] * 2 / Math.PI)));
      const recorded = await recordedConditioning(`${path}/inference`, query, result, "approximate");
      assert.equal(recorded.request.ir.kind, "composed-gaussian-ordinal");
      assert.deepEqual(recorded.request.composition.manifest, mixed.snapshot.composition);
      assert.deepEqual(recorded.bindings.map(({ measurement }) => measurement),
        [ordinalChannel.source, laborOnly.measurements[0].source]);
      const tracePath = `execution/replay?diagnostic=mixed-composition-conditioning-v1&variableId=${burden.entityId}`;
      const traced = await postInference(tracePath, recorded.request);
      const { trace, ...execution } = traced;
      assert.deepEqual(execution, recorded);
      assert.equal(trace.kind, "mixed-composition-conditioning");
      assert.equal(trace.version, 1);
      assert.equal(trace.outcome.variableId, burden.entityId);
      assert.equal(trace.outcome.equation.releaseId, ordinalHousing.id);
      const gaussianMean = 44.6;
      const gaussianVariance = 14.28;
      const projected = loading * gaussianVariance / Math.sqrt(1 + loading ** 2 * gaussianVariance);
      const meanChange = projected * Math.sqrt(2 / Math.PI);
      const varianceChange = -(projected ** 2) * 2 / Math.PI;
      close(trace.outcome.afterGaussian.mean, gaussianMean);
      close(trace.outcome.afterGaussian.variance, gaussianVariance);
      close(trace.outcome.afterOrdinal.mean, gaussianMean + meanChange);
      close(trace.outcome.afterOrdinal.variance, gaussianVariance + varianceChange);
      close(trace.outcome.ordinalChange.mean, meanChange);
      close(trace.outcome.ordinalChange.variance, varianceChange);
      const logDensity = -0.5 * (Math.log(2 * Math.PI * 8) + 2);
      close(trace.score.gaussianLogDensity, logDensity);
      close(trace.score.ordinalLogProbabilityGivenGaussian, Math.log(0.5));
      close(trace.score.value, logDensity + Math.log(0.5));
      assert.deepEqual(trace.ordinalResponses, [{ evidenceId: surveyHigh.id, category: { code: 20, label: "High" },
        lower: gaussianMean * loading, upper: null, measurement: ordinalChannel.source }]);
      assert.deepEqual(trace.constituents, mixed.snapshot.composition.components.map(({ release }) => release));
      assert.deepEqual(trace.conditioning, [surveyHigh, employmentEvidence].map(({ transformation, sourceCells }, i) =>
        ({ ...recorded.bindings[i], transformation, sourceCells })));
      const omissionPath = `execution/replay?diagnostic=mixed-composition-observation-omission-v1&variableId=${burden.entityId}`;
      const omittedRun = await postInference(omissionPath, recorded.request);
      const { trace: omissionTrace, ...originalExecution } = omittedRun;
      assert.deepEqual(originalExecution, recorded);
      assert.equal(omissionTrace.kind, "mixed-composition-observation-omission");
      assert.equal(omissionTrace.version, 1);
      assert.equal(omissionTrace.outcome.variableId, burden.entityId);
      assert.deepEqual(omissionTrace.outcome.equation, trace.outcome.equation);
      assert.deepEqual(omissionTrace.baseline, trace.outcome.afterOrdinal);
      assert.deepEqual(omissionTrace.conditioning, trace.conditioning);
      assert.equal(omissionTrace.omissions.length, 2);
      for (const change of [
        (request) => { request.release.snapshotSha256 = "0".repeat(64); },
        (request) => { request.composition.manifest.components[1].release.snapshotSha256 = "0".repeat(64); },
        (request) => { request.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
        (request) => { request.evidence[1].observation.value += 1; },
      ]) {
        const altered = structuredClone(recorded.request);
        change(altered);
        await postInference(tracePath, altered, 422);
        await postInference(omissionPath, altered, 422);
      }
      await postInference(tracePath.replace(burden.entityId, surveyItem.entityId), recorded.request, 422);
      await postInference(omissionPath.replace(burden.entityId, surveyItem.entityId), recorded.request, 422);
      const { data: ordinalOnly } = await read(`${path}/inference`, { evidenceId: surveyHigh.id });
      assert.equal(ordinalOnly.evidenceScore.kind, "log-probability");
      assert.ok(ordinalOnly.evidenceScore.value < result.evidenceScore.ordinalLogProbabilityGivenGaussian);
      const { data: ordinalExecution } = await read(`${path}/inference`, { evidenceId: surveyHigh.id, format: "execution-v1" });
      await postInference(omissionPath, ordinalExecution.request, 422);
      const density = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
      function normalProbability(z) {
        // Composite Simpson integration of the lower standard normal tail.
        if (z > 0) return 1 - normalProbability(-z);
        const steps = 4096;
        const interval = (z + 12) / steps;
        let sum = density(-12) + density(z);
        for (let i = 1; i < steps; i++) sum += (i % 2 ? 4 : 2) * density(-12 + i * interval);
        return sum * interval / 3;
      }
      const closeTrace = (actual, expected) =>
        assert.ok(Math.abs(actual - expected) < 2e-8 * Math.max(1, Math.abs(expected)), `${actual} ≠ ${expected}`);
      const priorMean = 43;
      const priorVariance = 15.56;
      const responseSd = Math.sqrt(1 + loading ** 2 * priorVariance);
      const threshold = loading * (gaussianMean - priorMean) / responseSd;
      const tailRatio = density(threshold) / normalProbability(-threshold);
      const projection = loading * priorVariance / responseSd;
      for (const [i, kind, reduced, mean, variance] of [
        [0, "ordinal", laborOnly.posterior, gaussianMean, gaussianVariance],
        [1, "gaussian", ordinalOnly.posterior, priorMean + projection * tailRatio,
          priorVariance + projection ** 2 * (threshold * tailRatio - tailRatio ** 2)],
      ]) {
        const row = omissionTrace.omissions[i];
        assert.equal(row.status, "estimated");
        assert.equal(row.kind, kind);
        assert.deepEqual(row.omitted, trace.conditioning[i]);
        assert.deepEqual(row.retainedEvidenceIds, [recorded.request.evidence[1 - i].id]);
        close(row.without.mean, reduced.mean[burdenIndex]);
        close(row.without.variance, reduced.covariance[burdenIndex][burdenIndex]);
        closeTrace(row.without.mean, mean);
        closeTrace(row.without.variance, variance);
        closeTrace(row.change.mean, gaussianMean + meanChange - mean);
        closeTrace(row.change.variance, gaussianVariance + varianceChange - variance);
      }
      await read(`${path}/inference`, { evidenceId: wrongPopulation.id }, 422);
      await runCompositionDraft({ composition: mixedInput.composition, evidenceIds: [surveyHigh.id] }, 422);
      const { data: reversed } = await read(`${path}/inference`, query.toReversed());
      assert.deepEqual(reversed.posterior, result.posterior);
      assert.deepEqual(reversed.evidenceScore, result.evidenceScore);

      const mixedFit = await write(calibrationRoute, { ...fit, targetEndpoint: { ...fit.targetEndpoint, release: releasePin(ordinalHousing) } });
      await write("membership", { ...mixedFramework.membership, expectedRevision: 2 });
      const coefficients = mixedFit.snapshot.estimates;
      const mixtureMapping = { ...uncertainMapping, calibration: { id: mixedFit.id, version: mixedFit.version },
        transformation: { offset: coefficients.offset, scale: coefficients.scale, noiseVariance: coefficients.noiseVariance } };
      const mixedMixture = await write("releases", { ...mixedInput, revision: 3, composition: manifest(ordinalHousing, mixtureMapping) });
      const mixturePath = `releases/${mixedMixture.id}/inference`;
      const { data: high } = await read(mixturePath, query);
      const { data: low } = await read(mixturePath, [["evidenceId", surveyLow.id], query[1]]);
      const { data: gaussianOnly } = await read(mixturePath, { evidenceId: employmentEvidence.id });
      assert.equal(gaussianOnly.method.kind, "gauss-hermite-coefficient-mixture");
      assert.equal(high.method.kind, "composed-gauss-hermite-ordinal-mixture");
      close(high.evidenceScore.gaussianLogDensity, gaussianOnly.evidenceScore.value);
      close(low.evidenceScore.gaussianLogDensity, gaussianOnly.evidenceScore.value);
      const highMass = Math.exp(high.evidenceScore.ordinalLogProbabilityGivenGaussian);
      const lowMass = Math.exp(low.evidenceScore.ordinalLogProbabilityGivenGaussian);
      close(highMass + lowMass, 1);
      close(highMass * high.posterior.mean[burdenIndex] + lowMass * low.posterior.mean[burdenIndex],
        gaussianOnly.posterior.mean[burdenIndex]);
      const mixtureRun = await recordedConditioning(mixturePath, query, high, "approximate");
      assert.deepEqual(mixtureRun.request.composition.manifest, mixedMixture.snapshot.composition);
      assert.equal(mixedMixture.previousReleaseId, mixed.id);
      assert.deepEqual(await postInference(tracePath, recorded.request), traced);
      assert.deepEqual(await postInference(omissionPath, recorded.request), omittedRun);
      function referenceNode({ slope, priorWeight }, { employment = true, addRent = false, upper } = {}) {
        // Employment is N(50, 4) before measurement and N(52, 2) afterward. Integrate the centered offset within the node.
        const mean = 5 + 2 * (0.5 + 2.5 * 1.8 + slope * ((employment ? 52 : 50) - 2.5));
        const variance = 9 + 4 * (0.9 + 0.9 / 4 + (employment ? 2 : 4) * slope ** 2);
        const rentVariance = variance + 4;
        const gaussianMean = addRent ? mean + variance * (45 - mean) / rentVariance : mean;
        const gaussianVariance = addRent ? variance * 4 / rentVariance : variance;
        const gaussianMass = addRent ? density((45 - mean) / Math.sqrt(rentVariance)) / Math.sqrt(rentVariance) : 1;
        const gaussian = { weight: priorWeight * gaussianMass, mean: gaussianMean, variance: gaussianVariance };
        if (upper === undefined) return { gaussian };
        const latentSd = Math.sqrt(1 + loading ** 2 * gaussianVariance);
        const threshold = (44.6 * loading - loading * gaussianMean) / latentSd;
        const probability = normalProbability(upper ? -threshold : threshold);
        const ratio = density(threshold) / probability;
        const projection = loading * gaussianVariance / latentSd;
        return { gaussian, ordinal: { weight: gaussian.weight * probability,
          mean: gaussianMean + (upper ? 1 : -1) * projection * ratio,
          variance: gaussianVariance - projection ** 2 * ratio * (ratio + (upper ? -threshold : threshold)) } };
      }
      function checkMixtureStage(components, variance, mean, reference) {
        const mass = reference.reduce((sum, node) => sum + node.weight, 0);
        const expectedMean = reference.reduce((sum, node) => sum + node.weight * node.mean, 0) / mass;
        const within = reference.reduce((sum, node) => sum + node.weight * node.variance, 0) / mass;
        const between = reference.reduce((sum, node) => sum + node.weight * (node.mean - expectedMean) ** 2, 0) / mass;
        close(components.reduce((sum, node) => sum + node.weight, 0), 1);
        reference.forEach((node, i) => {
          closeTrace(components[i].weight, node.weight / mass);
          closeTrace(components[i].mean, node.mean);
          closeTrace(components[i].variance, node.variance);
        });
        closeTrace(mean, expectedMean);
        closeTrace(variance.withinComponent, within);
        closeTrace(variance.betweenComponent, between);
        closeTrace(variance.total, within + between);
        return mass;
      }
      const mixtureTraces = [];
      for (const [ordinalEvidence, addRent] of [[surveyHigh, false], [surveyLow, false], [surveyHigh, true]]) {
        const selection = [["evidenceId", ordinalEvidence.id], query[1], ...(addRent ? [["evidenceId", rentEvidence.id]] : [])];
        const { data: run } = await read(mixturePath, [["format", "execution-v1"], ...selection]);
        const replayed = await postInference(tracePath, run.request);
        const { trace, ...execution } = replayed;
        assert.deepEqual(execution, run);
        const mixture = trace.coefficientMixture;
        assert.deepEqual({ id: mixture.calibration.id, version: mixture.calibration.version }, mixtureMapping.calibration);
        assert.deepEqual(mixture.calibration.training.map(({ source, target }) => [source.id, target.id]),
          fit.training.map(({ sourceEvidenceId, targetEvidenceId }) => [sourceEvidenceId, targetEvidenceId]));
        close(mixture.mapping.fixedResidualVariance, coefficients.noiseVariance);
        assert.equal(trace.ordinalResponses[0].evidenceId, ordinalEvidence.id);
        assert.equal(mixture.components.length, 25);
        const upper = ordinalEvidence.id === surveyHigh.id;
        const reference = mixture.components.map((node) => referenceNode(node, { addRent, upper }));
        const masses = [];
        for (const [key, stage] of [["gaussian", "afterGaussian"], ["ordinal", "afterOrdinal"]]) {
          masses.push(checkMixtureStage(mixture.components.map((node) => node[stage]), mixture[stage], trace.outcome[stage].mean,
            reference.map((node) => node[key])));
        }
        closeTrace(trace.score.ordinalLogProbabilityGivenGaussian, Math.log(masses[1] / masses[0]));
        if (addRent) assert.ok(mixture.components.some((part) => Math.abs(part.afterGaussian.weight - part.priorWeight) > 0.01));
        mixtureTraces.push(replayed);
      }
      const mixtureOmission = await postInference(omissionPath, mixtureRun.request);
      const { trace: omission, ...omissionExecution } = mixtureOmission;
      assert.deepEqual(omissionExecution, mixtureRun);
      const { coefficientMixture: mixture } = omission;
      const originalMixture = mixtureTraces[0].trace.coefficientMixture;
      assert.deepEqual(mixture.calibration, originalMixture.calibration);
      assert.deepEqual(mixture.mapping, originalMixture.mapping);
      assert.deepEqual(mixture.nodes, originalMixture.components.map(({ slope, priorWeight }) => ({ slope, priorWeight })));
      assert.deepEqual(mixture.baseline.components, originalMixture.components.map(({ afterOrdinal }) => afterOrdinal));
      assert.deepEqual(mixture.baseline.variance, originalMixture.afterOrdinal);
      assert.equal(omission.omissions.length, 2);
      const { data: mixtureOrdinalOnly } = await read(mixturePath, { evidenceId: surveyHigh.id });
      for (const [index, retained, reduced, options, key] of [
        [0, employmentEvidence.id, gaussianOnly, {}, "gaussian"],
        [1, surveyHigh.id, mixtureOrdinalOnly, { employment: false, upper: true }, "ordinal"],
      ]) {
        const row = omission.omissions[index];
        assert.equal(row.status, "estimated");
        assert.deepEqual(row.retainedEvidenceIds, [retained]);
        assert.deepEqual(row.omitted, mixtureTraces[0].trace.conditioning[index]);
        close(row.without.mean, reduced.posterior.mean[burdenIndex]);
        close(row.without.variance, reduced.posterior.covariance[burdenIndex][burdenIndex]);
        const stage = row.coefficientMixture;
        checkMixtureStage(stage.components, stage.variance, row.without.mean, mixture.nodes.map((node) => referenceNode(node, options)[key]));
        close(row.change.mean, omission.baseline.mean - row.without.mean);
        close(row.change.variance, omission.baseline.variance - row.without.variance);
        for (const term of ["withinComponent", "betweenComponent"]) {
          close(stage.change[term], mixture.baseline.variance[term] - stage.variance[term]);
        }
        closeTrace(row.change.variance, stage.change.withinComponent + stage.change.betweenComponent);
      }
      for (const change of [
        (input) => { input.release.snapshotSha256 = "0".repeat(64); },
        (input) => { input.composition.manifest.mappings[0].calibration.version += 1; },
        (input) => { input.composition.manifest.components[0].release.snapshotSha256 = "0".repeat(64); },
        (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
        (input) => { input.evidence[1].observation.value += 1; },
      ]) {
        const altered = structuredClone(mixtureRun.request);
        change(altered);
        await postInference(tracePath, altered, 422);
        await postInference(omissionPath, altered, 422);
      }

      const comparisonPath = "inference/structural-model-comparison";
      const pair = [["numeratorReleaseId", mixedMixture.id], ["denominatorReleaseId", mixed.id]];
      const prior = [["numeratorModelPrior", "0.7"], ["modelPriorRationale", "Synthetic mapping prior for replay verification."]];
      const { data: comparison } = await read(comparisonPath, [...pair, ...query, ...prior]);
      assert.equal(comparison.inputs.scoring, "mixed-joint-log-density-shared-calibration-v1");
      assert.deepEqual(comparison.inputs.releases, { numerator: releasePin(mixedMixture), denominator: releasePin(mixed) });
      assert.deepEqual(comparison.inputs.evidenceIds, query.map(([, id]) => id));
      assert.deepEqual(comparison.numerator, high);
      assert.deepEqual(comparison.denominator, result);
      const logBayesFactor = high.evidenceScore.value - result.evidenceScore.value;
      assert.notEqual(logBayesFactor, 0);
      close(comparison.comparison.logBayesFactor, logBayesFactor);
      close(comparison.comparison.bayesFactor, Math.exp(logBayesFactor));
      close(comparison.comparison.modelPosteriors.numerator, 1 / (1 + (0.3 / 0.7) * Math.exp(-logBayesFactor)));
      const swapped = await replay(reverseModels(comparison.inputs));
      assert.deepEqual(swapped.numerator, comparison.denominator);
      assert.deepEqual(swapped.denominator, comparison.numerator);
      assert.equal(swapped.comparison.logBayesFactor, -comparison.comparison.logBayesFactor);
      assert.equal(swapped.comparison.modelPosteriors.denominator, comparison.comparison.modelPosteriors.numerator);
      await replay({ ...comparison.inputs, releases: {
        ...comparison.inputs.releases, numerator: { ...comparison.inputs.releases.numerator, snapshotSha256: "0".repeat(64) },
      } }, 422);
      await read(comparisonPath, [...pair, query[1]], 400);
      const unmatched = await read(comparisonPath, [pair[0], ["denominatorReleaseId", published.id], ...query], 422);
      assert.match(unmatched.data.error, /Use pinned evidence/);

      const revised = await write("measurement-models", { ...ordinalInput, modelId: ordinal.id, expectedRevision: 1,
        specification: { ...ordinalInput.specification, channel: { ...ordinalInput.specification.channel, thresholds: [0.5] } } });
      await write("membership", { ...surveyFramework.membership, expectedRevision: 2 });
      const successor = await write("releases", { ...housingInput, revision: 3, measurementModels: [pin(gaussian), pin(revised)] });
      await write("membership", { ...mixedFramework.membership, expectedRevision: 3 });
      const composedSuccessor = await write("releases", { ...mixedInput, revision: 4, composition: manifest(successor) });
      assert.equal(composedSuccessor.previousReleaseId, mixedMixture.id);
      for (const expected of mixtureTraces) {
        assert.deepEqual(await postInference(tracePath, expected.request), expected);
      }
      assert.deepEqual(await postInference(omissionPath, mixtureRun.request), mixtureOmission);
      t.diagnostic(`Mixed mixture trace fixture ${JSON.stringify({ domain: mixedInput.domain, framework: mixedInput.framework,
        releaseId: mixedMixture.id, title: mixedMixture.title, version: mixedMixture.version, outcome: burden.entityId,
        evidence: [employmentEvidence.id, surveyHigh.id], calibrationId: mixedFit.id })}`);
      const { data: updated } = await read(`releases/${composedSuccessor.id}/inference`, query);
      assert.notDeepEqual(updated.posterior, result.posterior);
      const incompatible = await read(comparisonPath, [["numeratorReleaseId", composedSuccessor.id], pair[1], ...query], 422);
      assert.match(incompatible.data.error, /same measurement calibrations/);
      const incompatibleReplay = await replay({ ...comparison.inputs,
        releases: { ...comparison.inputs.releases, numerator: releasePin(composedSuccessor) },
        modelPrior: { ...comparison.inputs.modelPrior, releaseId: composedSuccessor.id },
      }, 422);
      assert.match(incompatibleReplay.error, /same measurement calibrations/);
      assert.deepEqual(await replay(comparison.inputs), comparison);
      assert.deepEqual(await replay(recorded.request, 200, "execution"), recorded);
      assert.deepEqual(await replay(mixtureRun.request, 200, "execution"), mixtureRun);
    });

    const almostFixedSource = await runCompositionDraft({
      composition: uncertain, evidenceIds: [rentEvidence.id],
      scenarios: [{ id: "fixed-source-check", label: "Nearly fixed source",
        assumptions: "A nearly fixed source gives a Gaussian outcome with a known analytic posterior.",
        inputs: [{ variable: mapping.source, unit: "percent", mean: 5, variance: 1e-12 }] }],
    });
    const { posterior: conditionedOutcome, evidenceScore } = almostFixedSource.scenarios[0];
    const outcomeVariance = 9 + 4 * (0.9 + addedVariance(5, 0));
    const observedVariance = outcomeVariance + 4;
    const error = 45 - 24;
    assert.ok(Math.abs(conditionedOutcome.mean[2] - (24 + outcomeVariance / observedVariance * error)) < 1e-7);
    assert.ok(Math.abs(conditionedOutcome.covariance[2][2] - outcomeVariance * 4 / observedVariance) < 1e-7);
    assert.ok(Math.abs(evidenceScore.value + 0.5 * (Math.log(2 * Math.PI * observedVariance) + error ** 2 / observedVariance)) < 1e-7);

    const comparisonRoute = "composition-comparisons";
    const releasePin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
    const comparisonInput = { slug: `composition-holdout-${randomUUID()}`, baseline: releasePin(calibrated),
      successor: releasePin(publishedUncertain), validationCalibration: fittedMapping.calibration };
    assert.match((await write(comparisonRoute, { ...comparisonInput, baseline: releasePin(published) }, 422)).error, /direct successor/);
    assert.match((await write(comparisonRoute, { ...comparisonInput,
      successor: { ...comparisonInput.successor, snapshotSha256: "0".repeat(64) } }, 422)).error, /exact composition release fingerprints/);
    const comparison = await write(comparisonRoute, comparisonInput);
    const { inputs, baseline: baselineScores, successor: successorScores } = comparison.snapshot;
    assert.equal(inputs.metricContext.metrics.coveredCount.method.id, "inclusive-interval-coverage-count");
    assert.equal(baselineScores.uncertaintyReport.components.parameter.status, "unavailable");
    assert.equal(successorScores.uncertaintyReport.components.parameter.status, "quantified");
    assert.equal(successorScores.uncertaintyReport.components.evaluationSampling.status, "unavailable");
    assertReferenceNumbers([baselineScores, successorScores].map(({ predictions }) =>
      predictions.map(({ predicted, variance, logPredictiveDensity }) => [predicted, variance, logPredictiveDensity])), reference.replay);
    assert.deepEqual(baselineScores.predictions.map(({ targetEvidenceId }) => targetEvidenceId), samples.slice(4).map((row) => row.targetEvidenceId));
    assert.deepEqual(successorScores.predictions.map(({ sourceEvidenceId }) => sourceEvidenceId), samples.slice(4).map((row) => row.sourceEvidenceId));
    assert.equal(baselineScores.coveredCount, 1);
    assert.equal(successorScores.coveredCount, 1);
    close(baselineScores.rmse, successorScores.rmse);
    const [before] = baselineScores.predictions;
    const [after] = successorScores.predictions;
    close(before.predicted, 9.5);
    close(after.predicted, before.predicted);
    close(before.variance, 0.9);
    close(after.variance, 0.9 + addedVariance(5, 0));
    close(successorScores.uncertaintyReport.components.parameter.quantities[0].value, after.variance - before.variance);
    close(after.logPredictiveDensity, -0.5 * (Math.log(2 * Math.PI * after.variance) + 0.5 ** 2 / after.variance));
    close(after.predictionInterval95.upper, 9.5 + 1.959963984540054 * Math.sqrt(after.variance));
    assert.deepEqual((await read(comparisonRoute, { slug: comparison.slug })).data, comparison);
    const comparisonReport = await fetch(new URL(`/knowledge/comparison-reports?slug=${comparison.slug}`, baseUrl));
    assert.equal(comparisonReport.status, 200);
    const comparisonHtml = await comparisonReport.text();
    assert.match(comparisonHtml, /Metric scope, validation, and uncertainty/);
    assert.match(comparisonHtml, /Sampling variability of RMSE, log score, and interval membership/);
    assert.deepEqual(await replay(inputs), comparison.snapshot);
    const legacyComparison = structuredClone(comparison.snapshot);
    delete legacyComparison.inputs.metricContext;
    delete legacyComparison.inputs.uncertaintyVersion;
    delete legacyComparison.baseline.uncertaintyReport;
    delete legacyComparison.successor.uncertaintyReport;
    assert.deepEqual(await replay(legacyComparison.inputs), legacyComparison);
    const alteredInputs = structuredClone(inputs);
    alteredInputs.observations[0].target.dataset.sourceSha256 = "0".repeat(64);
    assert.match((await replay(alteredInputs, 422)).error, /evidence pins/);

    const nextFit = { ...fit, calibrationId: calibration.id, expectedVersion: 1,
      training: [samples[0], samples[1], samples[3], samples[4], samples[5]], validation: [samples[2]] };
    const successor = await write(calibrationRoute, nextFit);
    assert.equal(successor.version, 2);
    assert.equal(successor.previousVersion, 1);
    assert.notEqual(successor.snapshot.estimates.scale, scale);
    assert.equal(successor.snapshot.estimates.residualDegreesOfFreedom, 3);
    close(successor.snapshot.diagnostics.validationPrediction95.criticalValue, 3.182446305284263);
    await write(calibrationRoute, nextFit, 409);
    const archived = (await read(`${calibrationRoute}/${calibration.id}`, { version: 1 })).data;
    assert.deepEqual(archived, calibration);
    for (const [record, version] of [[archived, 1], [successor, 2]]) {
      assert.deepEqual(record.comparisonInputs, { kind: "affine-calibration", version: 1, calibration: { id: calibration.id, version } });
      assert.deepEqual(await replay(record.comparisonInputs), {
        inputs: record.comparisonInputs, snapshot: record.snapshot, matches: true,
      });
    }
    await replay({ ...archived.comparisonInputs, calibration: { id: calibration.id } }, 400);
    const calibrationReport = await fetch(new URL(`/knowledge/comparison-reports?calibrationId=${calibration.id}&version=1`, baseUrl));
    assert.equal(calibrationReport.status, 200);
    const calibrationHtml = await calibrationReport.text();
    assert.match(calibrationHtml, /Calibration v(?:<!-- -->)?1/);
    assert.match(calibrationHtml, /ols-student-t-new-observation-prediction-interval/);
    assert.match(calibrationHtml, /Replay archived result/);
    assert.deepEqual((await read(`${calibratedPath}/compile`)).data, calibratedCompile);
    assert.deepEqual((await read(`${calibratedPath}/inference`)).data, jointRun);
    assert.deepEqual((await read(`${uncertainPath}/compile`)).data, uncertainCompile);
    assert.deepEqual((await read(`${uncertainPath}/inference`, sourceEvidence)).data, uncertainConditioned);
    await write("membership", { ...combined.membership, expectedRevision: 6 });
    const refitted = successor.snapshot.estimates;
    const reusedHoldout = await write("releases", { ...fitted, revision: 7, title: "Fit trained on a former holdout",
      composition: { ...uncertain, mappings: [{ ...uncertainMapping, calibration: { id: successor.id, version: 2 },
        transformation: { offset: refitted.offset, scale: refitted.scale, noiseVariance: refitted.noiseVariance } }] } });
    assert.equal(reusedHoldout.previousReleaseId, publishedUncertain.id);
    for (const expected of uncertaintyTraces) {
      assert.deepEqual(await postInference(uncertaintyTracePath, expected.request), expected);
    }
    fitTest.diagnostic(`Calibrated trace fixture ${JSON.stringify({ domain: fitted.domain, framework: fitted.framework,
      title: publishedUncertain.title, version: publishedUncertain.version, releaseId: publishedUncertain.id,
      outcome: burden.entityId, evidenceId: employmentEvidence.id, calibrationId: calibration.id })}`);
    const leaked = { ...comparisonInput, slug: `overlapping-holdout-${randomUUID()}`,
      baseline: releasePin(publishedUncertain), successor: releasePin(reusedHoldout) };
    assert.match((await write(comparisonRoute, leaked, 422)).error, /held out of both calibrations/);
    assert.deepEqual(await replay(inputs), comparison.snapshot);
  });
});

test("acquires two fraction-mastery follow-ups, stops at zero gain, and replays both rounds", async (t) => {
  const domain = await write("domains", { slug: `education-test-${randomUUID()}`, name: "Education measurement fixture" });
  const domainId = domain.id;
  const framework = await write("frameworks", { domainId, slug: "fraction-mastery", name: "Fraction mastery" });
  const problem = await write("definitions", {
    domainId, entityKind: "problem", label: "Difficulty recognizing equivalent fractions",
    description: "Some learners do not recognize that differently written fractions can represent the same quantity.",
  });
  const definition = await write("definitions", {
    domainId, entityKind: "construct", label: "Fraction equivalence mastery",
    description: "The learner can recognize when two written fractions represent the same quantity.",
  });
  const construct = { entityId: definition.entityId, definitionId: definition.definitionId, revision: 1 };
  const claim = await write("claims", {
    domainId, status: "hypothesized", proposition: "A correct answer is more likely when the learner has mastered fraction equivalence.",
    scope: "One simulated assessment item.", participants: [{ entityId: problem.entityId, role: "problem" }],
  });
  const composition = {
    frameworkId: framework.id, definitions: [{ entityId: problem.entityId, definitionId: problem.definitionId,
      revision: problem.revision, role: "adopts" }, { ...construct, role: "adopts" }],
    claims: [{ claimId: claim.claimId, revision: 1, role: "proposes" }], claimLinks: [],
  };
  await write("membership", { ...composition, expectedRevision: 1 });
  const operationalization = await write("measurement/operationalizations", {
    domainId, label: "Fraction equivalence item",
    procedure: "Ask whether 2/3 equals 4/6. Record positive for a correct answer and negative otherwise.",
  });
  const constructRef = { kind: "construct", ...construct };
  const calibration = { operationalizationId: operationalization.id,
    priorActive: 0.2, positiveLikelihood: { active: 0.8, inactive: 0.1 } };
  const measurement = { constructRef, ...calibration };
  const candidate = { domain: domain.slug, framework: framework.slug, revision: 2, title: "Original calibration" };
  const problemRef = { kind: "construct", entityId: problem.entityId, definitionId: problem.definitionId, revision: problem.revision };
  for (const path of ["releases/validate", "releases"]) {
    await write(path, { ...candidate, measurement: { ...measurement, constructRef: problemRef } }, 422);
    await write(path, { ...candidate, measurement: { ...measurement, constructRef: { ...constructRef, revision: 2 } } }, 422);
    await write(path, { ...candidate, measurement: { ...measurement, constructRef: construct } }, 400);
    await write(path, { ...candidate, measurement: { ...measurement, constructRef: { ...constructRef, kind: "problem" } } }, 400);
    await write(path, { ...candidate, measurement: { ...measurement, construct } }, 400);
  }
  assert.deepEqual((await write("releases/validate", { ...candidate, measurement }, 200)).constructRef, constructRef);
  await write("releases", { ...candidate, measurement: { ...measurement, priorActive: 1.1 } }, 400);
  const release = await write("releases", { ...candidate, measurement });
  assert.deepEqual(release.snapshot.measurement.constructRef, constructRef);
  assert.equal(release.snapshot.measurement.construct, undefined);

  const releasePath = `releases/${release.id}`;
  const compiled = await read(`${releasePath}/compile`);
  assert.equal(compiled.data.variables.length, 2);
  const measuredVariable = compiled.data.variables.find(({ id }) => id === compiled.data.measurement.variableId);
  assert.equal(measuredVariable.entityKind, "construct");
  assert.deepEqual(sourceArtifact(release, measuredVariable.source), release.snapshot.entities.find(({ id }) => id === construct.entityId).definition);
  assert.equal(compiled.data.compiler.mode, "structural-and-measurement");
  assert.deepEqual(compiled.data.measurement.prior, { active: 0.2, inactive: 0.8 });
  assert.deepEqual(compiled.data.measurement.likelihood.positive, measurement.positiveLikelihood);
  assert.deepEqual(release.snapshot.measurement.operationalization, operationalization);
  assert.deepEqual(sourceArtifact(release, compiled.data.measurement.source), release.snapshot.measurement.model);

  const evidence = await write("measurement/observations", {
    operationalizationId: operationalization.id, observedValue: "positive",
  });
  await read(`${releasePath}/inference`, null, 400);
  await read(`${releasePath}/inference`, [["evidenceId", evidence.id], ["evidenceId", evidence.id]], 400);
  await read(`${releasePath}/inference`, { evidenceId: randomUUID() }, 404);
  const pins = { evidenceId: evidence.id };
  const first = await read(`${releasePath}/inference`, pins);
  assert.equal(first.data.release.id, release.id);
  assert.equal(first.data.release.snapshotSha256, release.snapshotSha256);
  assert.deepEqual(first.data.model, compiled.data.measurement.source);
  assert.deepEqual(first.data.evidence, evidence);
  // Active weight 0.2 × 0.8 = 0.16, inactive weight 0.8 × 0.1 = 0.08.
  assert.ok(Math.abs(first.data.posterior.active - 2 / 3) < 1e-12);
  assert.ok(Math.abs(first.data.posterior.inactive - 1 / 3) < 1e-12);

  await write("membership", { ...composition, expectedRevision: 2 });
  await write("releases", { ...candidate, revision: 3,
    measurement: { ...calibration, construct: problemRef } }, 422);
  const updated = await write("releases", { ...candidate, revision: 3, title: "Revised calibration",
    measurement: { ...calibration, construct, positiveLikelihood: { active: 0.4, inactive: 0.1 } } });
  assert.equal(updated.previousReleaseId, release.id);
  assert.deepEqual(updated.snapshot.measurement.constructRef, constructRef);
  assert.equal(updated.snapshot.measurement.construct, undefined);
  const second = await read(`releases/${updated.id}/inference`, pins);
  assert.ok(Math.abs(second.data.posterior.active - 0.5) < 1e-12);

  const magnitude = await write("definitions", {
    domainId, entityKind: "mechanism", label: "Fraction magnitude understanding",
    description: "The learner understands the relative size of values represented by fractions.",
  });
  const parent = { entityId: magnitude.entityId, definitionId: magnitude.definitionId, revision: 1 };
  await write("membership", { ...composition, expectedRevision: 3,
    definitions: [...composition.definitions, { ...parent, role: "adopts" }] });
  const directedCandidate = {
    ...candidate, revision: 4, title: "Fraction magnitude and equivalence mastery",
    measurement: { constructRef, operationalizationId: operationalization.id, positiveLikelihood: measurement.positiveLikelihood },
    structure: { parent, parentPriorActive: 0.25, childActiveGivenParent: { active: 0.5, inactive: 0.1 } },
  };
  await write("releases", { ...directedCandidate, structure: { ...directedCandidate.structure, parent: construct } }, 422);
  await write("releases", { ...directedCandidate, structure: { ...directedCandidate.structure,
    parent: { ...parent, revision: 2 } } }, 422);
  await write("releases", { ...directedCandidate, structure: { ...directedCandidate.structure,
    childActiveGivenParent: { active: 1.1, inactive: 0.1 } } }, 400);
  const directed = await write("releases", directedCandidate);
  assert.equal(directed.previousReleaseId, updated.id);
  const directedPath = `releases/${directed.id}`;
  const directedGraph = (await read(`${directedPath}/compile`)).data;
  assert.equal(directedGraph.compiler.mode, "directed-binary-and-measurement");
  assert.equal(directedGraph.variables.length, 3);
  const magnitudeId = directedGraph.variables.find(({ source }) => source.entityId === parent.entityId).id;
  const masteryId = compiled.data.measurement.variableId;
  const structuralFactor = directedGraph.structure;
  assert.equal(structuralFactor.parentVariableId, magnitudeId);
  assert.equal(structuralFactor.childVariableId, masteryId);
  assert.equal(directedGraph.measurement.variableId, masteryId);
  assert.deepEqual(sourceArtifact(directed, structuralFactor.source), { ...directedCandidate.structure,
    kind: "directed-binary", child: constructRef });
  assert.deepEqual(structuralFactor.parentPrior, { active: 0.25, inactive: 0.75 });
  assert.deepEqual(structuralFactor.childGivenParent, {
    active: { active: 0.5, inactive: 0.5 }, inactive: { active: 0.1, inactive: 0.9 },
  });

  const jointRun = await read(`${directedPath}/inference`, pins);
  const legacyReference = executionReference.binary.directedLegacy;
  assert.deepEqual(Object.keys(jointRun.data), legacyReference.fields);
  assert.deepEqual(jointRun.data.method, legacyReference.method);
  assert.deepEqual(jointRun.data.compiler, legacyReference.compiler);
  assert.deepEqual(jointRun.data.evidence, evidence);
  assert.equal(jointRun.data.release.snapshotSha256, directed.snapshotSha256);
  assert.deepEqual(jointRun.data.structure, structuralFactor);
  assert.ok(Math.abs(jointRun.data.prior.active - 0.2) < 1e-12);
  // Joint weights for both active, parent only, child only, and neither are 0.10, 0.0125, 0.06, and 0.0675.
  assert.ok(Math.abs(jointRun.data.posteriors[magnitudeId].active - 15 / 32) < 1e-12);
  assert.ok(Math.abs(jointRun.data.posteriors[magnitudeId].inactive - 17 / 32) < 1e-12);
  assert.ok(Math.abs(jointRun.data.posteriors[masteryId].active - 2 / 3) < 1e-12);
  assert.ok(Math.abs(jointRun.data.posteriors[masteryId].inactive - 1 / 3) < 1e-12);
  assert.deepEqual(jointRun.data.posterior, jointRun.data.posteriors[masteryId]);
  assert.equal((await read(`${directedPath}/inference`, pins)).text, jointRun.text);
  const scientificRun = (await read(`${directedPath}/inference`, { ...pins, format: "scientific-v1" })).data;
  assertExecutionReference(scientificRun, executionReference.binary.directedScientific);
  const directedExecution = await recordedConditioning(`${directedPath}/inference`, [["evidenceId", evidence.id]], scientificRun);
  assert.deepEqual(scientificRun.posterior, { kind: "binary-marginals", marginals: jointRun.data.posteriors });
  assert.ok(Math.abs(Math.exp(scientificRun.evidenceScore.value) - 0.24) < 1e-12);
  assert.deepEqual(scientificRun.evidence, [evidence]);

  const transferDefinition = await write("definitions", {
    domainId, entityKind: "mechanism", label: "Fraction transfer",
    description: "The learner applies fraction concepts to a new problem.",
  });
  const transfer = { entityId: transferDefinition.entityId, definitionId: transferDefinition.definitionId, revision: 1 };
  await write("membership", { ...composition, expectedRevision: 4, definitions: [
    ...composition.definitions, { ...parent, role: "adopts" }, { ...transfer, role: "adopts" },
  ] });
  const magnitudeCheck = await write("measurement/operationalizations", {
    domainId, label: "Fraction magnitude check",
    procedure: "Ask the learner to place a fraction on a number line and record whether the placement is correct.",
  });
  const control = await write("measurement/operationalizations", {
    domainId, label: "Always-positive control",
    procedure: "Record a positive result independently of the learner's answer.",
  });
  const factors = fractionMasteryFactors({
    parent, construct, transfer, assessmentId: operationalization.id, magnitudeCheckId: magnitudeCheck.id, controlId: control.id,
  });
  const tabularCandidate = { ...candidate, revision: 5, title: "Tabular fraction model" };
  await write("releases", { ...tabularCandidate, binaryFactorGraph: { factors: [{ ...factors[0], weights: [1] }] } }, 400);
  await write("releases", { ...tabularCandidate, binaryFactorGraph: { factors: [{ ...factors[1], scope: [parent, parent] }] } }, 422);
  await write("releases", { ...tabularCandidate, binaryFactorGraph: { factors: [{ ...factors[3], operationalizationId: randomUUID() }] } }, 422);
  const tabular = await write("releases", { ...tabularCandidate, binaryFactorGraph: { factors } });
  const binaryPin = { kind: "released_binary_model", id: tabular.id };
  const modelDefinition = await write("definitions", { domainId, entityKind: "model", label: "Fraction mastery model",
    description: "The exact tabular model in the published release.", artifactRecord: binaryPin });
  assert.deepEqual(modelDefinition.artifactRecord, binaryPin);
  const tabularPath = `releases/${tabular.id}`;
  const executable = (await read(`${tabularPath}/compile`)).data.binaryFactorGraph;
  assert.deepEqual(executable.factors.map(({ source }) => source.snapshotPointer), executionReference.binary.factorPointers);
  const transferId = `definition:${transfer.definitionId}:1`;
  assert.deepEqual(executable.variableIds, [magnitudeId, masteryId, transferId]);
  assert.deepEqual(executable.factors[2].variableIds, [masteryId, magnitudeId, transferId]);
  assert.deepEqual(executable.factors[2].weights, factors[2].weights);
  assert.deepEqual(sourceArtifact(tabular, executable.factors[3].source).operationalization, operationalization);

  const priorRun = await read(`${tabularPath}/inference`);
  assertExecutionReference(priorRun.data, executionReference.binary.prior);
  assert.ok(Math.abs(priorRun.data.posteriors[magnitudeId].active - 0.25) < 1e-12);
  assert.ok(Math.abs(priorRun.data.posteriors[masteryId].active - 0.2) < 1e-12);
  const tabularRun = await read(`${tabularPath}/inference`, pins);
  assertExecutionReference(tabularRun.data, executionReference.binary.conditioned);
  const binaryRecord = await recordedConditioning(`${tabularPath}/inference`, [["evidenceId", evidence.id]], tabularRun.data);
  const replayEvidenceTrace = (inputs, variableId = masteryId, status = 200) =>
    postInference(`execution/replay?${new URLSearchParams({ diagnostic: "binary-evidence-update-v1", variableId })}`, inputs, status);
  assert.match((await replayEvidenceTrace(directedExecution.request, masteryId, 422)).error, /released binary factor graph/);
  const { trace: firstTrace, ...firstExecution } = await replayEvidenceTrace(binaryRecord.request);
  assert.deepEqual(firstExecution, binaryRecord);
  assert.equal(firstTrace.version, 1);
  assert.equal(firstTrace.target.id, masteryId);
  assertReferenceNumbers([firstTrace.prior.active, firstTrace.posterior.active], [1 / 5, 2 / 3]);
  assertReferenceNumbers([firstTrace.steps[0].percentagePointChange, firstTrace.steps[0].logOddsChange],
    [100 * (2 / 3 - 1 / 5), Math.log(8)]);
  assert.deepEqual(firstTrace.steps[0].factor, executable.factors[3]);
  assert.deepEqual(firstTrace.steps[0].observation, binaryRecord.request.evidence[0]);
  assert.deepEqual(binaryRecord.request.evidence, [{ kind: "binary-measurement", id: evidence.id,
    operationalizationId: evidence.operationalizationId, observedValue: evidence.observedValue }]);
  assert.deepEqual(Object.keys(tabularRun.data.posterior.marginals), executable.variableIds);
  assert.deepEqual(tabularRun.data.method, { kind: "exact-binary-factor-graph", version: 1 });
  assert.equal(tabularRun.data.posterior.kind, "binary-marginals");
  assert.equal(tabularRun.data.evidenceScore.kind, "log-probability");
  assert.deepEqual(tabularRun.data.posteriors, tabularRun.data.posterior.marginals);
  assert.deepEqual(tabularRun.data.evidence, [evidence]);
  assert.equal(tabularRun.data.release.snapshotSha256, tabular.snapshotSha256);
  for (const id of [magnitudeId, masteryId]) {
    assert.ok(Math.abs(tabularRun.data.posteriors[id].active - jointRun.data.posteriors[id].active) < 1e-12);
    assert.ok(Math.abs(tabularRun.data.posteriors[id].inactive - jointRun.data.posteriors[id].inactive) < 1e-12);
  }
  // Transfer's active weight is 0.0675 × 0.2 + 0.06 × 0.4 + 0.0125 × 0.6 + 0.10 × 0.8 = 0.125.
  assert.ok(Math.abs(tabularRun.data.posteriors[transferId].active - 25 / 48) < 1e-12);
  assert.equal((await read(`${tabularPath}/inference`, pins)).text, tabularRun.text);

  const tabularComposition = { ...composition, definitions: [
    ...composition.definitions, { ...parent, role: "adopts" }, { ...transfer, role: "adopts" },
  ] };
  await write("membership", { ...tabularComposition, expectedRevision: 5 });
  const higherMagnitude = await write("releases", {
    ...tabularCandidate, revision: 6, title: "Higher fraction magnitude prior",
    binaryFactorGraph: { factors: higherMagnitudeFactors(factors) },
  });
  assert.equal(higherMagnitude.previousReleaseId, tabular.id);
  assert.deepEqual(await replayEvidenceTrace(binaryRecord.request), { ...binaryRecord, trace: firstTrace });
  const comparisonPath = "inference/binary-model-comparison";
  const comparisonPins = { numeratorReleaseId: higherMagnitude.id, denominatorReleaseId: tabular.id, evidenceId: evidence.id };
  await read(comparisonPath, { ...comparisonPins, denominatorReleaseId: higherMagnitude.id }, 400);
  await read(comparisonPath, { numeratorReleaseId: higherMagnitude.id, denominatorReleaseId: tabular.id }, 400);
  const comparison = await read(comparisonPath, comparisonPins);
  const { numerator, denominator, bayesFactor } = comparison.data;
  const { metricContext } = comparison.data.inputs;
  assert.equal(metricContext.validation.eligibility, "shared-operationalizations-bound-in-both-releases");
  assert.deepEqual(metricContext.scope.evidence, [{ kind: "binary-measurement-observation", id: evidence.id,
    operationalizationId: evidence.operationalizationId, outcome: evidence.observedValue, coverage: null }]);
  assert.deepEqual(await replay(comparison.data.inputs), comparison.data);
  assertReferenceNumbers([bayesFactor.logValue], [executionReference.binary.comparisonLogBayesFactor]);
  assert.deepEqual(denominator.posterior, tabularRun.data.posterior);
  assert.deepEqual(denominator.evidenceScore, tabularRun.data.evidenceScore);
  await replay({ ...comparison.data.inputs, scoring: "unsupported" }, 400);
  await replay({ ...comparison.data.inputs, releases: {
    ...comparison.data.inputs.releases, numerator: { id: higherMagnitude.id, snapshotSha256: "0".repeat(64) },
  } }, 422);
  assert.deepEqual(comparison.data.evidence, [evidence]);
  assert.equal(numerator.release.snapshotSha256, higherMagnitude.snapshotSha256);
  assert.equal(denominator.release.snapshotSha256, tabular.snapshotSha256);
  // The prior weight [2.5, 7.5] normalizes to a magnitude prior of 0.75, giving a mastery prior of 0.4.
  // The two releases predict a correct answer with 0.4 × 0.8 + 0.6 × 0.1 and 0.2 × 0.8 + 0.8 × 0.1.
  assert.ok(Math.abs(numerator.evidenceProbability - 0.38) < 1e-12);
  assert.ok(Math.abs(denominator.evidenceProbability - 0.24) < 1e-12);
  assert.ok(Math.abs(bayesFactor.value - 19 / 12) < 1e-12);
  assert.ok(Math.abs(bayesFactor.logValue - Math.log(19 / 12)) < 1e-12);
  assert.equal(numerator.modelPrior, 0.5);
  assert.equal(denominator.modelPrior, 0.5);
  assert.equal(comparison.data.modelPriorRationale, undefined);
  assert.ok(Math.abs(numerator.modelPosterior - 19 / 31) < 1e-12);
  assert.ok(Math.abs(denominator.modelPosterior - 12 / 31) < 1e-12);
  assert.ok(Math.abs(numerator.posteriors[masteryId].active - 16 / 19) < 1e-12);
  assert.ok(Math.abs(denominator.posteriors[masteryId].active - 2 / 3) < 1e-12);
  const [numeratorFactor] = numerator.observationFactors;
  const [denominatorFactor] = denominator.observationFactors;
  assert.deepEqual(numeratorFactor.variableIds, [masteryId]);
  assert.deepEqual(numeratorFactor.weightsByOutcome.positive, [0.1, 0.8]);
  assert.deepEqual(numeratorFactor.weightsByOutcome, denominatorFactor.weightsByOutcome);
  assert.ok(Math.abs(numeratorFactor.priorScopeProbabilities[1] - 0.4) < 1e-12);
  assert.ok(Math.abs(denominatorFactor.priorScopeProbabilities[1] - 0.2) < 1e-12);
  assert.deepEqual(sourceArtifact(higherMagnitude, numeratorFactor.source).operationalization, operationalization);
  assert.equal((await read(comparisonPath, comparisonPins)).text, comparison.text);
  const reversed = await read(comparisonPath, { ...comparisonPins,
    numeratorReleaseId: tabular.id, denominatorReleaseId: higherMagnitude.id });
  assert.ok(Math.abs(reversed.data.bayesFactor.value - 12 / 19) < 1e-12);

  const rankingPath = "inference/binary-information-gain";
  const ranking = await read(rankingPath, comparisonPins);
  assert.deepEqual(ranking.data.baseline, comparison.data);
  assert.equal(ranking.data.canAcquire, true);
  assert.deepEqual(ranking.data.candidates.map(({ operationalizationId }) => operationalizationId),
    [magnitudeCheck.id, operationalization.id, control.id]);
  const [check, repeat, uninformative] = ranking.data.candidates;
  assert.deepEqual(check.factors.numerator.variableIds, [masteryId, magnitudeId]);
  assert.deepEqual(sourceArtifact(higherMagnitude, check.factors.numerator.source).operationalization, magnitudeCheck);
  // After the pinned answer, model weights are 19/31 and 12/31. The magnitude check predicts
  // positive at 77/95 and 19/40, while the repeat predicts positive at 131/190 and 17/30.
  assert.ok(Math.abs(check.outcomes[0].probabilityByModel.numerator - 77 / 95) < 1e-12);
  assert.ok(Math.abs(check.outcomes[0].probabilityByModel.denominator - 19 / 40) < 1e-12);
  assert.ok(Math.abs(check.outcomes[0].probability - 211 / 310) < 1e-12);
  assert.ok(Math.abs(check.outcomes[1].modelPosterior.numerator - 4 / 11) < 1e-12);
  assert.ok(Math.abs(repeat.outcomes[0].probabilityByModel.numerator - 131 / 190) < 1e-12);
  assert.ok(Math.abs(repeat.outcomes[0].probabilityByModel.denominator - 17 / 30) < 1e-12);
  assert.ok(Math.abs(check.informationGainBits - 0.088021573164) < 1e-12);
  assert.ok(Math.abs(repeat.informationGainBits - 0.011146321252) < 1e-12);
  assert.equal(uninformative.informationGainBits, 0);
  assert.equal(uninformative.outcomes[1].probability, 0);
  assert.equal(uninformative.outcomes[1].modelPosterior, null);

  const explicitPrior = { numeratorModelPrior: "0.75", modelPriorRationale: "Preexisting studies favor magnitude understanding." };
  const weightedPins = { ...comparisonPins, ...explicitPrior };
  const { data: weightedComparison } = await read(comparisonPath, weightedPins);
  assert.deepEqual(weightedComparison.bayesFactor, bayesFactor);
  assert.equal(weightedComparison.numerator.evidenceProbability, numerator.evidenceProbability);
  assert.deepEqual(weightedComparison.numerator.posteriors, numerator.posteriors);
  assert.deepEqual(weightedComparison.denominator.posteriors, denominator.posteriors);
  assert.equal(weightedComparison.numerator.modelPrior, 0.75);
  assert.equal(weightedComparison.denominator.modelPrior, 0.25);
  assert.equal(weightedComparison.modelPriorRationale, explicitPrior.modelPriorRationale);
  assert.ok(Math.abs(weightedComparison.numerator.modelPosterior - 19 / 23) < 1e-12);
  assert.ok(Math.abs(weightedComparison.denominator.modelPosterior - 4 / 23) < 1e-12);

  const { data: weightedRanking } = await read(rankingPath, weightedPins);
  assert.deepEqual(weightedRanking.baseline, weightedComparison);
  const weightedCheck = weightedRanking.candidates.find(({ operationalizationId }) => operationalizationId === magnitudeCheck.id);
  assert.deepEqual(weightedCheck.outcomes[0].probabilityByModel, check.outcomes[0].probabilityByModel);
  assert.ok(Math.abs(weightedCheck.outcomes[0].probability - 173 / 230) < 1e-12);
  assert.ok(Math.abs(weightedCheck.outcomes[0].modelPosterior.numerator - 154 / 173) < 1e-12);
  assert.ok(Math.abs(weightedCheck.outcomes[1].modelPosterior.numerator - 12 / 19) < 1e-12);
  const binaryEntropy = (p) => -p * Math.log2(p) - (1 - p) * Math.log2(1 - p);
  const expectedGain = binaryEntropy(19 / 23) - 173 / 230 * binaryEntropy(154 / 173) - 57 / 230 * binaryEntropy(12 / 19);
  assert.ok(Math.abs(weightedCheck.informationGainBits - expectedGain) < 1e-12);
  assert.notEqual(weightedCheck.informationGainBits, check.informationGainBits);
  assert.equal(weightedRanking.candidates.find(({ operationalizationId }) => operationalizationId === control.id).informationGainBits, 0);

  for (const path of [comparisonPath, rankingPath]) {
    await read(path, { ...comparisonPins, numeratorModelPrior: "0.75" }, 400);
    await read(path, { ...comparisonPins, modelPriorRationale: explicitPrior.modelPriorRationale }, 400);
    await read(path, { ...weightedPins, numeratorModelPrior: "1" }, 400);
    await read(path, { ...weightedPins, modelPriorRationale: " " }, 400);
    await read(path, [...Object.entries(weightedPins), ["numeratorModelPrior", "0.5"]], 400);
  }

  const acquisitionPath = `${rankingPath}/follow-up`;
  const { numeratorReleaseId, denominatorReleaseId } = comparisonPins;
  const acquisition = { numeratorReleaseId, denominatorReleaseId, evidenceIds: [evidence.id],
    operationalizationId: magnitudeCheck.id, observedValue: "positive" };
  await write(acquisitionPath, { ...acquisition, operationalizationId: operationalization.id }, 422);
  assert.equal((await send(acquisitionPath, acquisition, false)).status, 401);
  const attempts = await Promise.all([send(acquisitionPath, acquisition), send(acquisitionPath, acquisition)]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
  const round = attempts.find(({ status }) => status === 201).data;
  const actualFollowUp = round.completed.evidence;
  assert.equal(actualFollowUp.operationalizationId, magnitudeCheck.id);
  assert.equal(actualFollowUp.observedValue, "positive");
  assert.deepEqual(round.before, ranking.data);
  assert.deepEqual(round.completed.candidate, check);
  assert.deepEqual(round.completed.forecast, check.outcomes[0]);

  const updatedWeights = await read(comparisonPath, [...Object.entries(comparisonPins), ["evidenceId", actualFollowUp.id]]);
  assert.ok(Math.abs(updatedWeights.data.numerator.modelPosterior - 154 / 211) < 1e-12);
  assert.ok(Math.abs(round.after.baseline.numerator.modelPosterior - round.completed.forecast.modelPosterior.numerator) < 1e-12);
  assert.ok(Math.abs(round.after.baseline.denominator.modelPosterior - round.completed.forecast.modelPosterior.denominator) < 1e-12);
  assert.deepEqual(round.after.baseline.evidence.map(({ id }) => id).sort(), [evidence.id, actualFollowUp.id].sort());
  assert.deepEqual(round.after.candidates.map(({ operationalizationId }) => operationalizationId), [operationalization.id, control.id]);
  // Conditioning on both positive readings gives mastery probabilities 68/77 and 16/19.
  const [updatedRepeat, updatedControl] = round.after.candidates;
  assert.ok(Math.abs(updatedRepeat.outcomes[0].probabilityByModel.numerator - (0.1 + 0.7 * 68 / 77)) < 1e-12);
  assert.ok(Math.abs(updatedRepeat.outcomes[0].probabilityByModel.denominator - (0.1 + 0.7 * 16 / 19)) < 1e-12);
  assert.ok(Math.abs(updatedRepeat.informationGainBits - 0.000564931245) < 1e-12);
  assert.equal(updatedControl.informationGainBits, 0);
  assert.equal(round.after.canAcquire, true);
  const updatedRanking = await read(rankingPath, [...Object.entries(comparisonPins), ["evidenceId", actualFollowUp.id]]);
  assert.deepEqual(updatedRanking.data, round.after);
  await read(acquisitionPath, { followUpEvidenceId: evidence.id }, 404);
  assert.deepEqual((await read(acquisitionPath, { followUpEvidenceId: actualFollowUp.id })).data, round);
  assert.equal((await read(rankingPath, comparisonPins)).text, ranking.text);

  const secondRound = await write(acquisitionPath, { ...acquisition, evidenceIds: [evidence.id, actualFollowUp.id],
    operationalizationId: operationalization.id });
  assert.deepEqual(secondRound.before, round.after);
  assert.deepEqual(secondRound.completed.forecast, updatedRepeat.outcomes[0]);
  assert.ok(Math.abs(secondRound.after.baseline.numerator.modelPosterior - 1106 / 1499) < 1e-12);
  assert.ok(Math.abs(secondRound.after.baseline.numerator.modelPosterior - secondRound.completed.forecast.modelPosterior.numerator) < 1e-12);
  assert.equal(secondRound.after.canAcquire, false);
  assert.deepEqual(secondRound.after.candidates.map(({ operationalizationId, informationGainBits }) => [operationalizationId, informationGainBits]),
    [[control.id, 0]]);

  const finalEvidence = [evidence.id, actualFollowUp.id, secondRound.completed.evidence.id];
  const reversedEvidence = [...finalEvidence].reverse();
  const orderedRun = await read(`${tabularPath}/inference`, reversedEvidence.map((id) => ["evidenceId", id]));
  assert.deepEqual(orderedRun.data.evidence.map(({ id }) => id), reversedEvidence);
  assert.deepEqual(orderedRun.data.posteriors, secondRound.after.baseline.denominator.posteriors);

  const unbound = await write("measurement/operationalizations", {
    domainId, label: "Unreleased check", procedure: "Record an observation for a procedure absent from this release.",
  });
  const unmatched = await write("measurement/observations", { operationalizationId: unbound.id, observedValue: "positive" });
  assert.deepEqual((await read(`${tabularPath}/inference`, { evidenceId: unmatched.id }, 422)).data, {
    error: "Every observation must use an operationalization frozen in this release.",
  });
  assert.deepEqual((await read(`${tabularPath}/inference`, Array.from({ length: 17 }, () => ["evidenceId", evidence.id]), 400)).data, {
    error: "Specify up to 16 pinned measurement evidence IDs.",
  });

  const stopped = await write(acquisitionPath, { ...acquisition, evidenceIds: finalEvidence, operationalizationId: control.id }, 422);
  assert.equal(stopped.error, "No remaining candidate has positive expected information gain.");
  const finalPins = [["numeratorReleaseId", numeratorReleaseId], ["denominatorReleaseId", denominatorReleaseId],
    ...finalEvidence.map((id) => ["evidenceId", id])];
  assert.deepEqual((await read(rankingPath, finalPins)).data, secondRound.after);
  const legacyReplay = (await read(acquisitionPath, { followUpEvidenceId: actualFollowUp.id })).data;
  assert.deepEqual(legacyReplay, round);
  for (const { baseline } of [legacyReplay.before, legacyReplay.after]) {
    assert.equal(baseline.numerator.modelPrior, 0.5);
    assert.equal(baseline.denominator.modelPrior, 0.5);
    assert.equal(baseline.modelPriorRationale, undefined);
  }
  assert.deepEqual((await read(acquisitionPath, { followUpEvidenceId: secondRound.completed.evidence.id })).data, secondRound);

  const historyPath = `${acquisitionPath}/history`;
  await read(historyPath, { finalEvidenceId: evidence.id }, 404);
  const firstHistory = (await read(historyPath, { finalEvidenceId: actualFollowUp.id })).data;
  assert.equal(firstHistory.rounds.length, 1);
  assert.equal(firstHistory.stopping.stopped, false);
  assert.equal(firstHistory.stopping.reason, null);
  assert.equal(firstHistory.nextCandidate.operationalizationId, operationalization.id);
  assert.deepEqual(firstHistory.nextCandidate.outcomes, updatedRepeat.outcomes);
  const historyPins = { finalEvidenceId: secondRound.completed.evidence.id };
  const history = await read(historyPath, historyPins);
  assert.equal(history.data.finalEvidenceId, historyPins.finalEvidenceId);
  assert.deepEqual(history.data.releases, { numerator: secondRound.after.baseline.numerator.release,
    denominator: secondRound.after.baseline.denominator.release });
  assert.deepEqual(history.data.rounds.map(({ round, evidence }) => [round, evidence.id]),
    [[1, actualFollowUp.id], [2, secondRound.completed.evidence.id]]);
  assert.deepEqual(history.data.rounds.map(({ candidate }) => candidate.operationalizationId), [magnitudeCheck.id, operationalization.id]);
  assert.deepEqual(history.data.rounds[0].conditioningEvidenceIds, [evidence.id]);
  assert.deepEqual(history.data.rounds[1].conditioningEvidenceIds, [evidence.id, actualFollowUp.id].sort());
  assert.deepEqual(history.data.rounds[0].modelSupportAfter, history.data.rounds[1].modelSupportBefore);
  for (const [entry, expected] of history.data.rounds.map((entry, index) => [entry, [154 / 211, 1106 / 1499][index]])) {
    assert.ok(Math.abs(entry.modelSupportAfter.numerator - expected) < 1e-12);
    assert.ok(Math.abs(entry.modelSupportAfter.denominator - (1 - expected)) < 1e-12);
    assert.ok(Math.abs(entry.forecastModelSupport.numerator - entry.modelSupportAfter.numerator) < 1e-12);
  }
  assert.deepEqual(history.data.finalEvidenceIds, finalEvidence.sort());
  assert.deepEqual(history.data.stopping, { stopped: true, reason: "no-positive-information-gain",
    remainingCandidates: [{ operationalizationId: control.id, label: control.label, informationGainBits: 0 }] });
  assert.equal(history.data.nextCandidate, null);
  assert.equal((await read(historyPath, historyPins)).text, history.text);

  await t.test("records weighted follow-ups and replays inherited priors in either release order", async () => {
    const seed = await write("measurement/observations", { operationalizationId: operationalization.id, observedValue: "positive" });
    const input = { ...acquisition, evidenceIds: [seed.id] };
    for (const prior of [
      { numeratorModelPrior: 0.75 },
      { modelPriorRationale: explicitPrior.modelPriorRationale },
      { ...explicitPrior },
      { ...explicitPrior, numeratorModelPrior: 1 },
      { ...explicitPrior, numeratorModelPrior: 0.75, modelPriorRationale: " " },
    ]) await write(acquisitionPath, { ...input, ...prior }, 400);

    const recorded = await write(acquisitionPath, { ...input, ...explicitPrior, numeratorModelPrior: 0.75 });
    const firstId = recorded.completed.evidence.id;
    const samePair = { ...comparisonPins, evidenceId: seed.id };
    assert.deepEqual(recorded.before, (await read(rankingPath, { ...samePair, ...explicitPrior })).data);
    assert.equal(recorded.completed.forecast.modelPosterior.numerator, recorded.completed.candidate.outcomes[0].modelPosterior.numerator);
    assert.ok(Math.abs(recorded.after.baseline.numerator.modelPosterior - recorded.completed.forecast.modelPosterior.numerator) < 1e-12);
    const forward = [...Object.entries(samePair), ["evidenceId", firstId]];
    assert.deepEqual((await read(rankingPath, forward)).data, recorded.after);
    const standalone = (await read(comparisonPath, forward)).data;
    assert.equal(standalone.numerator.modelPrior, 0.75);
    assert.equal(standalone.modelPriorRationale, explicitPrior.modelPriorRationale);
    assert.deepEqual(standalone.inputs.evidenceIds, [seed.id, firstId]);
    assert.deepEqual(await replay(standalone.inputs), standalone);
    const reversedReplay = await replay(reverseModels(standalone.inputs));
    assert.deepEqual(reversedReplay.inputs.modelPrior, standalone.inputs.modelPrior);
    assert.equal(reversedReplay.bayesFactor.logValue, -standalone.bayesFactor.logValue);
    assert.equal(reversedReplay.numerator.modelPosterior, standalone.denominator.modelPosterior);
    await read(rankingPath, [...forward, ["numeratorModelPrior", "0.6"],
      ["modelPriorRationale", explicitPrior.modelPriorRationale]], 422);

    const reverse = [["numeratorReleaseId", denominatorReleaseId], ["denominatorReleaseId", numeratorReleaseId],
      ["evidenceId", seed.id], ["evidenceId", firstId]];
    const reversedRanking = (await read(rankingPath, reverse)).data;
    assert.equal(reversedRanking.baseline.numerator.modelPrior, 0.25);
    assert.equal(reversedRanking.baseline.denominator.modelPrior, 0.75);
    assert.equal(reversedRanking.baseline.modelPriorRationale, explicitPrior.modelPriorRationale);
    assert.deepEqual((await read(rankingPath, [...reverse, ...Object.entries({ ...explicitPrior, numeratorModelPrior: "0.25" })])).data,
      reversedRanking);
    const reverseRound = {
      ...input, numeratorReleaseId: denominatorReleaseId, denominatorReleaseId: numeratorReleaseId,
      evidenceIds: [seed.id, firstId], operationalizationId: operationalization.id,
    };
    await write(acquisitionPath, { ...reverseRound, numeratorModelPrior: 0.25, modelPriorRationale: "A different rationale." }, 422);
    const continued = await write(acquisitionPath, reverseRound);
    const secondId = continued.completed.evidence.id;
    assert.deepEqual(continued.before, reversedRanking);
    assert.equal(continued.after.baseline.modelPriorRationale, explicitPrior.modelPriorRationale);
    assert.deepEqual((await read(rankingPath, [...reverse, ["evidenceId", secondId]])).data, continued.after);
    assert.deepEqual((await read(acquisitionPath, { followUpEvidenceId: firstId })).data, recorded);
    assert.deepEqual((await read(acquisitionPath, { followUpEvidenceId: secondId })).data, continued);
    const weightedHistory = (await read(historyPath, { finalEvidenceId: secondId })).data;
    assert.equal(weightedHistory.rounds.length, 2);
    for (const entry of weightedHistory.rounds) {
      assert.deepEqual(entry.modelPriors, { numerator: 0.25, denominator: 0.75 });
      assert.equal(entry.modelPriorRationale, explicitPrior.modelPriorRationale);
    }
    assert.ok(Math.abs(weightedHistory.rounds[0].modelSupportAfter.numerator -
      weightedHistory.rounds[1].modelSupportBefore.numerator) < 1e-12);
  });

  await write("membership", { ...tabularComposition, expectedRevision: 6 });
  const impossible = await write("releases", {
    ...tabularCandidate, revision: 7, title: "Zero likelihood of a correct answer",
    binaryFactorGraph: { factors: [...factors.slice(0, 3), { ...factors[3], positiveLikelihood: [0, 0] }, ...factors.slice(4)] },
  });
  assert.deepEqual((await read(`releases/${impossible.id}/inference`, pins, 422)).data, {
    error: "The factor graph assigns zero weight to every state for this evidence.",
  });
  const infinite = await read(comparisonPath, { ...comparisonPins, denominatorReleaseId: impossible.id });
  assert.deepEqual(infinite.data.bayesFactor, { value: null, logValue: null, infinite: true });
  assert.equal(infinite.data.denominator.evidenceProbability, 0);
  assert.deepEqual(infinite.data.denominator.evidenceScore, { kind: "log-probability", value: null });
  assert.equal(infinite.data.denominator.posteriors, null);
  assert.equal(infinite.data.numerator.modelPosterior, 1);
  assert.deepEqual(await replay(weightedComparison.inputs), weightedComparison);
  const certainRanking = await read(rankingPath, { ...comparisonPins, denominatorReleaseId: impossible.id });
  assert.equal(certainRanking.data.canAcquire, false);
  assert.ok(certainRanking.data.candidates.every(({ informationGainBits }) => informationGainBits === 0));

  await t.test("traces ordered fraction-mastery evidence against independent enumeration", async () => {
    const check = await write("measurement/observations", { operationalizationId: magnitudeCheck.id, observedValue: "positive" });
    const neutral = await write("measurement/observations", { operationalizationId: control.id, observedValue: "positive" });
    const record = async (ids, path = tabularPath) => (await read(`${path}/inference`,
      [["format", "execution-v1"], ...ids.map((id) => ["evidenceId", id])])).data;
    const run = await record([evidence.id, check.id, neutral.id]);
    const forward = (await replayEvidenceTrace(run.request)).trace;
    const reverse = (await replayEvidenceTrace((await record([check.id, evidence.id, neutral.id])).request)).trace;
    const targetStates = [0, 1].flatMap((magnitude) => [0, 1].flatMap((mastery) => [0, 1].map((transfer) => {
      const masteryChance = magnitude ? 0.5 : 0.1;
      const transferChance = 0.2 + 0.4 * magnitude + 0.2 * mastery;
      return { magnitude, mastery, transfer,
        weight: (magnitude ? 0.25 : 0.75) * (mastery ? masteryChance : 1 - masteryChance) *
          (transfer ? transferChance : 1 - transferChance) };
    })));
    const correct = ({ mastery }) => mastery ? 0.8 : 0.1;
    const magnitudeCorrect = ({ magnitude }) => magnitude ? 0.9 : 0.1;
    const always = () => 1;
    function reference(target, likelihoods) {
      const probability = (state) => state.weight * likelihoods.reduce((weight, likelihood) => weight * likelihood(state), 1);
      return targetStates.reduce((sum, state) => sum + state[target] * probability(state), 0) /
        targetStates.reduce((sum, state) => sum + probability(state), 0);
    }
    for (const [trace, order] of [[forward, [correct, magnitudeCorrect, always]], [reverse, [magnitudeCorrect, correct, always]]]) {
      trace.steps.forEach(({ before, after }, index) => {
        assertReferenceNumbers([before.active, after.active],
          [reference("mastery", order.slice(0, index)), reference("mastery", order.slice(0, index + 1))]);
      });
      assert.equal(trace.steps[2].percentagePointChange, 0);
      assert.equal(trace.steps[2].logOddsChange, 0);
      assertReferenceNumbers([trace.steps.reduce((sum, step) => sum + step.logOddsChange, 0)], [trace.totalChange.logOddsChange]);
    }
    assert.deepEqual(forward.posterior, run.output.posterior.marginals[masteryId]);
    assert.notEqual(forward.steps[0].after.active, reverse.steps[0].after.active);
    assertReferenceNumbers([forward.posterior.active], [reverse.posterior.active]);
    assert.deepEqual(forward.steps.map(({ observation }) => observation.id), [evidence.id, check.id, neutral.id]);
    const { trace: indirect } = await replayEvidenceTrace(run.request, transferId);
    assert.ok(!indirect.steps[0].factor.variableIds.includes(transferId));
    assertReferenceNumbers([indirect.steps[0].after.active, indirect.posterior.active],
      [reference("transfer", [correct]), reference("transfer", [correct, magnitudeCorrect, always])]);
    assert.match((await replayEvidenceTrace(run.request, randomUUID(), 422)).error, /outside the released binary factor graph/);
    assert.match((await replayEvidenceTrace((await record([])).request, masteryId, 400)).error, /pinned measurement evidence IDs/);
    for (const [mutate, message] of [
      [(input) => { input.release.snapshotSha256 = "0".repeat(64); }, /fingerprint/],
      [(input) => { input.evidence[0].observedValue = "negative"; }, /execution evidence/],
      [(input) => { input.evidence[0].operationalizationId = control.id; }, /execution evidence/],
    ]) {
      const changed = structuredClone(run.request);
      mutate(changed);
      assert.match((await replayEvidenceTrace(changed, masteryId, 422)).error, message);
    }
    const impossiblePrior = await record([], `releases/${impossible.id}`);
    assert.equal((await replayEvidenceTrace({ ...impossiblePrior.request, evidence: binaryRecord.request.evidence }, masteryId, 422)).error,
      "The factor graph assigns zero weight to every state for this evidence.");
    await write("membership", { ...tabularComposition, expectedRevision: 7 });
    const boundary = await write("releases", { ...tabularCandidate, revision: 8, title: "Deterministic assessment boundary",
      binaryFactorGraph: { factors: [...factors.slice(0, 3), { ...factors[3], positiveLikelihood: [0, 1] }, ...factors.slice(4)] } });
    const negative = await write("measurement/observations", { operationalizationId: operationalization.id, observedValue: "negative" });
    for (const [id, expected] of [[evidence.id, 1], [negative.id, 0]]) {
      const pinned = await record([id], `releases/${boundary.id}`);
      const { trace } = await replayEvidenceTrace(pinned.request);
      assert.equal(trace.posterior.active, expected);
      assert.equal(trace.steps[0].logOddsChange, null);
      assert.match(trace.steps[0].logOddsUnavailableReason, /zero probability/);
    }
  });

  assert.equal((await read(`${releasePath}/inference`, pins)).text, first.text);
  assert.equal((await read(`${releasePath}/compile`)).text, compiled.text);
});
