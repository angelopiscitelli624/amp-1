import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const adu = "massachusetts-adu-rent-burden";

async function request(path, { body, status = 200, authorized = true, credential = token, writeProvenance = true } = {}) {
  const provenance = writeProvenance ? { source: "Research World integration test", rationale: "Verify exact scientific references." } : {};
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorized && { Authorization: `Bearer ${credential}` }) },
      body: JSON.stringify({ ...provenance, ...body }),
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text;
}

const research = "/api/knowledge/research";
const detail = (slug) => request(`${research}?question=${slug}`);
const write = (body, status = 201) => request(research, { body, status });

test("ADU publisher and reviewer credentials have separate scientific write permissions", async () => {
  const credentials = JSON.parse(process.env.KNOWLEDGE_TEST_CONTRIBUTORS ?? await readFile(".amp-dev/knowledge-contributors.json", "utf8"));
  const roleToken = (role) => credentials.find((credential) => credential.role === role).token;
  const { findings: [finding], revisions } = await detail(adu);
  const revision = revisions.find(({ slug }) => slug === "massachusetts-adu-attenuated-supply-response");
  const publication = {
    kind: "finding", studyId: finding.studyId, hypothesisId: finding.hypothesisId, slug: finding.slug,
    direction: finding.direction, result: finding.result, interpretation: finding.interpretation, evidence: finding.evidence,
    comparisonId: finding.comparison.id,
  };
  const approval = {
    kind: "decision", reviewId: revision.id, decision: revision.decision.decision,
    candidate: revision.candidate.release, evaluationId: revision.candidate.evaluationId,
  };
  const proposal = {
    kind: "review", slug: revision.slug, disagreementId: revision.disagreementId, hypothesisId: revision.hypothesisId,
    parent: revision.parent, basisEvaluation: revision.basis.slug, proposal: revision.proposal, evidenceNeeded: revision.evidenceNeeded,
  };
  const candidate = {
    kind: "candidate", reviewId: revision.id, decision: "publish-candidate", parent: revision.parent,
    basisEvaluationId: revision.basis.id, title: "Duplicate candidate", specification: {},
  };

  await request(`${research}/findings`, { body: publication, status: 401, authorized: false });
  await request(`${research}/revisions`, { body: approval, status: 401, authorized: false });
  await request(`${research}/findings`, { body: publication, status: 401, credential: randomUUID() });
  for (const role of ["contributor", "publisher", "reviewer"]) {
    const credential = roleToken(role);
    // The permitted role reaches duplicate-record checks without changing the published case.
    await request(`${research}/findings`, { body: publication, status: role === "publisher" ? 409 : 403, credential });
    await request(`${research}/revisions`, { body: approval, status: role === "reviewer" ? 409 : 403, credential });
    await request(`${research}/revisions`, { body: candidate, status: role === "publisher" ? 409 : 403, credential });
    await request(`${research}/revisions`, { body: proposal, status: role === "contributor" ? 409 : 403, credential });
    await request("/api/knowledge/releases/activate", { body: {}, status: 403, credential });
  }
  assert.deepEqual(await request(`${research}/revisions?reviewId=${revision.id}`, { authorized: false }), revision);
});

test("the ADU registration resolves the replay's exact releases, evidence, and measurement pins", async () => {
  const { question, studies, hypotheses } = await detail(adu);
  const study = studies.find(({ slug }) => slug === "2025-retrospective-replay");
  assert.equal(study.timing, "retrospective");
  assert.deepEqual(hypotheses.filter(({ id }) => study.hypothesisIds.includes(id)).map(({ slug }) => slug).sort(),
    ["statewide-decline", "supply-led-forecast-error"]);
  const evaluation = await request(`/api/knowledge/structural-intervention-evaluations?slug=${study.evaluationSlug}`);
  assert.equal(evaluation.id, study.evaluationId);
  assert.deepEqual(study.releases.map(({ id }) => id), evaluation.snapshot.forecasts.map(({ release }) => release.id));
  const releases = await Promise.all(study.releases.map(async (pin) => {
    const release = await request(`/api/knowledge/releases/${pin.id}`);
    assert.equal(release.snapshotSha256, pin.snapshotSha256);
    return release;
  }));
  assert.ok(study.operationalizations.length > 0);
  for (const { releaseId, index } of study.operationalizations) {
    const { snapshot } = releases.find(({ id }) => id === releaseId);
    assert.ok(snapshot.gaussianMeasurements[index - 1]);
  }
  const evidence = await Promise.all(study.evidence.map(({ id }) => request(`/api/knowledge/dataset-evidence/${id}`)));
  assert.deepEqual(evidence.map(({ id, dataset }) => [id, dataset.version]),
    [...evaluation.snapshot.anchorEvidence, evaluation.snapshot.outcome].map(({ id, dataset }) => [id, dataset.version]));
  assert.equal(study.evidence.find(({ role }) => role === "outcome").id, evaluation.snapshot.outcome.id);

  const page = await request(`/research?question=${adu}`);
  assert.ok(page.includes(study.title));
  for (const { id } of study.releases) assert.ok(page.includes(`href="/api/knowledge/releases/${id}"`));
  for (const { id } of study.evidence) assert.ok(page.includes(`href="/api/knowledge/dataset-evidence/${id}"`));
  assert.ok((await request("/policy-lab/massachusetts-adu")).includes(`/research?question=${adu}#study-${study.slug}`));
  assert.ok((await request(research)).questions.some(({ id }) => id === question.id));
});

test("the research API rejects inconsistent pins and preserves the recorded study", async () => {
  const aduDetail = await detail(adu);
  const basis = aduDetail.studies.find(({ slug }) => slug === "2025-retrospective-replay");
  const newSlug = `research-test-${randomUUID()}`;
  const input = { kind: "question", domainId: aduDetail.question.domainId, slug: newSlug, question: "What can the replay explain?", scope: "Integration test." };
  await request(research, { body: input, status: 401, authorized: false });
  await request(`${research}?question=${newSlug}`, { status: 404 });
  const { question, hypotheses } = aduDetail;

  const study = {
    kind: "study", questionId: question.id, slug: "secondary-replay", title: "Secondary replay", timing: basis.timing,
    design: basis.design, population: basis.population, evidenceCollection: basis.evidenceCollection,
    analysisPlan: basis.analysisPlan, limitations: basis.limitations, hypotheses: hypotheses.map(({ id }) => ({ id })),
    releases: basis.releases, evidence: basis.evidence, operationalizations: basis.operationalizations, evaluationId: basis.evaluationId,
  };
  const [release] = basis.releases;
  await write({ ...study, releases: [{ ...release, snapshotSha256: "0".repeat(64) }] }, 422);
  await write({ ...study, evidence: basis.evidence.map((pin, index) => index === 0 ? { ...pin, id: randomUUID() } : pin) }, 422);
  await write({ ...study, evidence: basis.evidence.filter(({ role }) => role !== "outcome") }, 422);
  await write({ ...study, hypotheses: [{ id: randomUUID() }] }, 422);
  await write({ ...study, operationalizations: [{ kind: "released-gaussian", releaseId: release.id, index: 999 }] }, 422);
  await write({ ...study, slug: basis.slug, title: "Attempted replacement" }, 409);
  assert.deepEqual((await detail(adu)).studies, aduDetail.studies);

  const testQuestion = await write(input);
  const hypothesis = await write({
    kind: "hypothesis", questionId: testQuestion.id, slug: hypotheses[0].slug, definition: hypotheses[0].definition,
  });
  const registration = { ...study, questionId: testQuestion.id, title: "ADU integration-test registration",
    hypotheses: [{ id: hypothesis.id }] };
  await write({ ...registration, contributorId: "different-contributor" }, 400);
  const registered = await write(registration);
  assert.equal(registered.provenance.author, testQuestion.provenance.author);
  assert.ok(registered.provenance.contributorId);
  assert.deepEqual((await detail(newSlug)).studies[0].provenance, registered.provenance);
});

test("ADU evidence-quality dimensions and revision history resolve to the exact recorded outcome", async () => {
  const { studies, evidenceQuality } = await detail(adu);
  const study = studies.find(({ slug }) => slug === "2025-retrospective-replay");
  const { id, kind } = study.evidence.find(({ role }) => role === "outcome");
  const evidence = { id, kind };
  const params = new URLSearchParams({ studyId: study.id, kind, evidenceId: id });
  const route = `${research}/evidence-quality`;
  const exact = (version) => request(`${route}?${params}&version=${version}`);
  const [first, second, latest, outcome, evaluation] = await Promise.all([
    exact(1), exact(2), request(`${route}?${params}`), request(`/api/knowledge/dataset-evidence/${id}`),
    request(`/api/knowledge/structural-intervention-evaluations?slug=${study.evaluationSlug}`),
  ]);
  assert.equal(evaluation.snapshot.outcome.id, id);
  assert.deepEqual(first.assessment.evidence, evidence);
  assert.deepEqual(second.assessment.evidence, evidence);
  assert.equal(first.assessment.previousVersion, null);
  assert.equal(second.assessment.previousVersion, 1);
  assert.deepEqual(first.sourceVersion, second.sourceVersion);
  assert.deepEqual(second.sourceVersion, {
    datasetId: outcome.dataset.id, datasetSlug: outcome.dataset.slug, datasetVersion: outcome.dataset.version,
    sourceSha256: outcome.dataset.sourceSha256, rowKey: outcome.observation.rowKey,
    transformationSlug: outcome.transformation.slug, transformationVersion: outcome.transformation.version,
    target: outcome.target,
  });
  assert.deepEqual(latest.history.slice(-2).map(({ version }) => version), [2, 1]);
  assert.equal(evidenceQuality.find(({ studyId, evidence }) => studyId === study.id && evidence.id === id).version,
    latest.assessment.version);

  const dimensions = ["sampling-quality", "measurement-validity", "coverage", "bias", "missingness",
    "replicability", "source-reliability", "methodological-limitations"];
  const labels = ["Sampling quality", "Measurement validity", "Coverage", "Bias", "Missingness",
    "Replicability", "Source reliability", "Methodological limitations"];
  assert.deepEqual(Object.keys(first.assessment.dimensions).sort(), [...dimensions].sort());
  assert.deepEqual(Object.keys(second.assessment.dimensions).sort(), [...dimensions].sort());
  const assessmentPage = `/research/evidence-quality?${params}`;
  const pages = await Promise.all([
    request(`${assessmentPage}&version=2`), request(`${assessmentPage}&version=1`), request(`/research?question=${adu}`),
  ]);
  const [page, firstPage, researchPage] = pages.map((html) => html.replaceAll("<!-- -->", ""));
  assert.ok(page.includes(`href="/api/knowledge/dataset-evidence/${id}"`));
  assert.ok(page.includes(`${outcome.dataset.slug} · v${outcome.dataset.version}`));
  assert.ok(page.includes("Assessment v2"));
  assert.ok(firstPage.includes("Assessment v1"));
  assert.ok(researchPage.includes(`${assessmentPage.replaceAll("&", "&amp;")}&amp;version=${latest.assessment.version}`));
  for (const [index, key] of dimensions.entries()) {
    const finding = second.assessment.dimensions[key];
    assert.ok(finding.status && finding.finding);
    assert.ok(page.includes(`id="${key}"`));
    assert.ok(page.includes(`href="#${key}">${labels[index]}</a>`));
    if (key === "missingness") {
      assert.notEqual(finding.finding, first.assessment.dimensions[key].finding);
      assert.ok(page.includes("52,726"));
      assert.ok(!firstPage.includes("52,726"));
    } else {
      assert.deepEqual(finding, first.assessment.dimensions[key]);
    }
  }

  const body = { studyId: study.id, evidence, dimensions: second.assessment.dimensions };
  const { coverage, ...incomplete } = body.dimensions;
  await request(route, { body, status: 401, authorized: false });
  await request(route, { body, status: 409 });
  await request(route, { body: { ...body, expectedVersion: 1 }, status: 409 });
  await request(route, { body: { ...body, dimensions: incomplete }, status: 400 });
  await request(route, { body: { ...body, dimensions: { ...body.dimensions, overall: coverage } }, status: 400 });
  await request(route, { body: { ...body, evidence: { id, kind: "observation_evidence" } }, status: 422 });
  await request(`${route}?${params}&version=1.0`, { status: 400 });
  await request(`${route}?${params}&version=2147483647`, { status: 404 });
  assert.deepEqual((await exact(1)).assessment, first.assessment);
});

test("the two ADU comparison studies preserve opposite findings on the same hypothesis", async () => {
  const recorded = await detail(adu);
  const { hypotheses, studies, findings, disagreements, disagreementExplanations } = recorded;
  const hypothesis = hypotheses.find(({ slug }) => slug === "lower-comparison-adjusted-rent-burden");
  const disagreement = disagreements.find(({ hypothesisId }) => hypothesisId === hypothesis.id);
  const pair = [disagreement.firstFindingId, disagreement.secondFindingId].map((id) => findings.find((entry) => entry.id === id));
  assert.notEqual(pair[0].studyId, pair[1].studyId);
  assert.deepEqual(pair.map(({ direction }) => direction).sort(), ["consistent", "inconsistent"]);
  const explanations = disagreementExplanations.filter(({ disagreementId }) => disagreementId === disagreement.id);
  assert.deepEqual(explanations.map(({ slug }) => slug).sort(), ["comparison-construction", "sampling-imprecision"]);
  const replay = studies.find(({ slug }) => slug === "2025-retrospective-replay");
  const outcomeId = replay.evidence.find(({ role }) => role === "outcome").id;

  for (const finding of pair) {
    const study = studies.find(({ id }) => id === finding.studyId);
    assert.equal(finding.hypothesisId, hypothesis.id);
    assert.ok(study.hypothesisIds.includes(hypothesis.id));
    const comparison = await request(`/api/knowledge/structural-intervention-comparisons?slug=${finding.comparison.slug}`);
    const snapshot = comparison.snapshot;
    assert.equal(finding.comparison.id, comparison.id);
    assert.equal(finding.comparison.estimate, snapshot.estimate);
    assert.deepEqual(finding.comparison.samplingInterval95, snapshot.samplingInterval95);
    assert.ok(snapshot.samplingInterval95.lower < 0 && snapshot.samplingInterval95.upper > 0);
    assert.equal(finding.direction, snapshot.estimate < 0 ? "consistent" : "inconsistent");
    assert.equal(study.analysisPlan, snapshot.estimationAssumptions);
    assert.ok(study.design && study.limitations && study.population.description);
    assert.ok(snapshot.controls.every(({ label }) => study.population.geography.includes(label)));
    assert.ok(snapshot.panel.every(({ year }) => study.population.period.includes(String(year))));
    const panelIds = snapshot.panel.flatMap(({ treated, controls }) => [treated, ...controls].map(({ evidence }) => evidence.id));
    assert.deepEqual(finding.evidence.map(({ id }) => id), panelIds);
    assert.deepEqual(study.evidence.map(({ id }) => id), panelIds);
    assert.equal(study.evidence.find(({ role }) => role === "outcome").id, outcomeId);
  }
  assert.notDeepEqual(pair[0].evidence, pair[1].evidence);

  const page = (await request(`/research?question=${adu}`)).replaceAll("<!-- -->", "");
  assert.ok(page.includes(`id="disagreement-${disagreement.id}"`));
  assert.ok(page.includes(`href="/api/knowledge/dataset-evidence/${outcomeId}"`));
  for (const finding of pair) {
    assert.ok(page.includes(`id="finding-${finding.id}"`));
    assert.ok(page.includes(`href="#finding-${finding.id}"`));
    assert.ok(page.includes(`href="/api/knowledge/structural-intervention-comparisons?slug=${finding.comparison.slug}"`));
  }
  assert.ok(page.includes("Consistent with the prediction") && page.includes("Runs against the prediction"));
  assert.ok(page.includes("The methods build different benchmarks.") && page.includes("The sign difference may reflect sampling variation."));

  const endpoint = `${research}/findings`;
  const [first, second] = pair;
  const finding = {
    kind: "finding", studyId: first.studyId, hypothesisId: first.hypothesisId, slug: first.slug,
    direction: first.direction, result: first.result, interpretation: first.interpretation, evidence: first.evidence,
    comparisonId: first.comparison.id,
  };
  await request(endpoint, { body: finding, status: 401, authorized: false });
  await request(endpoint, { body: finding, status: 409 });
  await request(endpoint, { body: { ...finding, evidence: [{ kind: "dataset-derived-observation", id: outcomeId }] }, status: 422 });
  await request(endpoint, { body: { ...finding, evidence: [{ kind: "dataset-derived-observation", id: randomUUID() }] }, status: 422 });
  await request(endpoint, { body: { ...finding, hypothesisId: replay.hypothesisIds[0] }, status: 422 });
  const conflict = { kind: "disagreement", hypothesisId: hypothesis.id, firstFindingId: second.id,
    secondFindingId: first.id, summary: "Reversed duplicate" };
  await request(endpoint, { body: conflict, status: 409 });
  await request(endpoint, { body: { ...conflict, hypothesisId: replay.hypothesisIds[0], secondFindingId: randomUUID() }, status: 422 });
  await request(endpoint, { body: { ...conflict, secondFindingId: second.id }, status: 400 });
  await request(endpoint, { body: { kind: "explanation", disagreementId: randomUUID(), slug: "unlinked",
    explanation: "Unlinked proposal" }, status: 422 });
  const after = await detail(adu);
  assert.deepEqual(after.findings, findings);
  assert.deepEqual(after.disagreements, disagreements);
  assert.deepEqual(after.disagreementExplanations, disagreementExplanations);
});

test("the ADU scientific review preserves candidate publication, replay evidence, and the retention decision", async () => {
  const recorded = await detail(adu);
  const review = recorded.revisions.find(({ slug }) => slug === "massachusetts-adu-attenuated-supply-response");
  const { candidate, decision } = review;
  assert.ok(recorded.disagreements.some(({ id }) => id === review.disagreementId));
  assert.ok(recorded.hypotheses.some(({ id, slug }) => id === review.hypothesisId && slug === "attenuated-supply-response"));
  assert.match(review.proposal, /Halve the supply-to-rent-burden coefficient/);
  assert.match(review.evidenceNeeded, /occupied ADU additions/);
  assert.ok(review.provenance.rationale && candidate.provenance.rationale);
  const endpoint = `${research}/revisions`;
  const evaluationPath = "/api/knowledge/structural-intervention-evaluations";
  const releasePath = "/api/knowledge/releases";
  const [saved, basis, evaluation, parent, successor, listing] = await Promise.all([
    request(`${endpoint}?reviewId=${review.id}`),
    request(`${evaluationPath}?slug=${review.basis.slug}`),
    request(`${evaluationPath}?slug=${candidate.evaluationSlug}`),
    request(`${releasePath}/${review.parent.id}`),
    request(`${releasePath}/${candidate.release.id}`),
    request(`${releasePath}?domain=housing-affordability&framework=acs-supply-led`),
  ]);
  assert.deepEqual(saved, review);
  assert.equal(basis.id, review.basis.id);
  assert.equal(evaluation.id, candidate.evaluationId);
  assert.equal(parent.snapshotSha256, review.parent.snapshotSha256);
  assert.equal(successor.snapshotSha256, candidate.release.snapshotSha256);
  assert.equal(successor.previousReleaseId, parent.id);
  assert.equal(successor.snapshot.structuralModel.id, parent.snapshot.structuralModel.id);
  assert.ok(successor.snapshot.structuralModel.revision > parent.snapshot.structuralModel.revision);
  assert.deepEqual(successor.snapshot.gaussianMeasurements, parent.snapshot.gaussianMeasurements);
  assert.deepEqual(successor.snapshot.structuralEvidence, parent.snapshot.structuralEvidence);
  assert.deepEqual(evaluation.snapshot.anchorEvidence, basis.snapshot.anchorEvidence);
  assert.deepEqual(evaluation.snapshot.anchorEvidence.map(({ id }) => id), review.basis.anchorEvidenceIds);
  assert.deepEqual(evaluation.snapshot.outcome, basis.snapshot.outcome);
  assert.equal(evaluation.snapshot.outcome.id, review.basis.outcomeEvidenceId);
  assert.deepEqual(evaluation.snapshot.scenario, basis.snapshot.scenario);
  assert.deepEqual(evaluation.snapshot.comparisonInputs, candidate.comparisonInputs);
  const [parentForecast, successorForecast] = evaluation.snapshot.forecasts;
  const replayed = await request("/api/knowledge/inference/comparison/replay", { body: candidate.comparisonInputs });
  assert.deepEqual(replayed.inputs, candidate.comparisonInputs);
  assert.deepEqual(replayed.scores, [parentForecast, successorForecast].map(({ release, observedMinusForecast }) =>
    ({ releaseId: release.id, observedMinusForecast })));
  const reviewReplay = await request("/api/knowledge/inference/comparison/replay", { writeProvenance: false, body: {
    kind: "policy-research-review", version: 1, reviewId: review.id, evaluationId: candidate.evaluationId,
  } });
  assert.equal(reviewReplay.matches, true);
  assert.deepEqual(reviewReplay.original.inputs, basis.snapshot.comparisonInputs);
  assert.deepEqual(reviewReplay.comparison, replayed);
  assert.deepEqual(reviewReplay.decision, decision);
  assert.ok(parentForecast.forecastChange < successorForecast.forecastChange && successorForecast.forecastChange < 0);
  assert.equal(parentForecast.forecastChange, basis.snapshot.forecasts.find(({ release }) => release.id === parent.id).forecastChange);
  assert.equal(decision.decision, "retain-parent");
  assert.equal(decision.releaseId, parent.id);
  assert.match(decision.provenance.rationale, /already-known statewide outcome/);
  assert.ok(candidate.authorizationRole === null || ["publisher", "administrator"].includes(candidate.authorizationRole));
  assert.ok(decision.authorizationRole === null || ["reviewer", "administrator"].includes(decision.authorizationRole));
  assert.ok(listing.releases.some(({ id }) => id === successor.id));
  assert.equal(listing.active.releaseId, parent.id);
  const activation = listing.activations.find(({ id }) => id === decision.activationId);
  assert.equal(activation.researchReviewId, review.id);
  assert.equal(activation.releaseId, parent.id);
  assert.equal(activation.decision, "retain-parent");

  const page = (await request(`/research?question=${adu}`)).replaceAll("<!-- -->", "");
  assert.ok(page.includes(`id="revision-${review.id}"`));
  assert.ok(page.includes(`href="${releasePath}/${candidate.release.id}"`));
  assert.ok(page.includes(`href="${evaluationPath}?slug=${candidate.evaluationSlug}"`));
  assert.ok(page.includes("Retain parent") && page.includes("already-known statewide outcome"));
  assert.ok(page.includes("Publication decision") && page.includes("Decision authorization"));
  await request(`/research?review=${review.id}`);
  await request(endpoint, {
    body: { kind: "decision", reviewId: review.id, decision: "adopt-successor" }, status: 409,
  });
  await request(endpoint, {
    body: { kind: "candidate", reviewId: review.id, title: "Replacement", specification: successor.snapshot.structuralModel.specification },
    status: 409,
  });
  await request(endpoint, {
    body: { kind: "review", slug: review.slug, disagreementId: review.disagreementId, hypothesisId: review.hypothesisId,
      parent: candidate.release, basisEvaluation: basis.slug, proposal: review.proposal, evidenceNeeded: review.evidenceNeeded },
    status: 422,
  });
  assert.deepEqual(await request(`${endpoint}?reviewId=${review.id}`), review);
});
