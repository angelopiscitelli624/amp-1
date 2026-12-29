import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { prepareNycForecast } from "../scripts/register-nyc-congestion-forecast.mjs";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const tokens = Object.fromEntries((JSON.parse(process.env.KNOWLEDGE_TEST_CONTRIBUTORS ?? await readFile(".amp-dev/knowledge-contributors.json", "utf8")))
  .map(({ role, token }) => [role, token]));
tokens.administrator = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const research = "research";
const findings = "research/findings";
const revisions = "research/revisions";
const replay = "inference/comparison/replay";
const evaluations = "intervention-forecasts/evaluations";
const digest = (name) => createHash("sha256").update(name).digest("hex");

async function api(path, { query, body, role = "administrator", status = body ? 201 : 200 } = {}) {
  const url = new URL(`/api/knowledge/${path}`, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...(body && {
    method: "POST", headers: { "Content-Type": "application/json", ...(role && { Authorization: `Bearer ${tokens[role]}` }) },
    body: JSON.stringify(path === replay ? body : { source: "NYC research lineage verification fixture",
      rationale: "Exercise the existing research and scientific review lifecycle with synthetic evidence.", ...body }),
  }) });
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${JSON.stringify(result)}`);
  return result;
}

async function nycOutcomes(prepared) {
  const { registration, importWindow } = prepared;
  const forecastSlug = registration.slug;
  const [outcome] = registration.protocol.outcomes;
  const period = registration.protocol.timeHorizon;
  await api("intervention-forecasts/implementation", { body: {
    forecastSlug, slug: "fixture-continuation-observed", kind: "implementation", periodStart: period.start, periodEnd: period.end,
    sourceUrl: "https://example.org/amp-fixtures/nyc-crz/implementation", implementation: "Synthetic Phase 1 implementation history.",
    measurements: [], unknowns: [], coverageGaps: [],
    deviations: [{ assumption: "Continued Phase 1", status: "none-detected", explanation: "Synthetic verification window." }],
  } });
  const days = [];
  for (let date = Date.parse(period.start); date <= Date.parse(period.end); date += 86_400_000) {
    days.push({ day: new Date(date).toISOString().slice(0, -1), entries: String(420000 + days.length % 7 * 1000),
      observed_blocks: "144", source_rows: "10368", valid_rows: "10368" });
  }
  async function score(evidence, slug, supersedesSlug) {
    return api(evaluations, { body: { forecastSlug, slug, supersedesSlug, limitations: "Synthetic observed counts for replay tests.",
      outcomes: [{ outcome: outcome.slug, status: "observed", evidenceId: evidence.id, coverageGaps: [] }] } });
  }
  const initial = await score(await importWindow("fixture-outcome-research", period, days, outcome.target), "research-outcome");
  const correct = async () => score(await importWindow("fixture-outcome-research", period,
    days.map((row) => ({ ...row, entries: String(Number(row.entries) + 1000) })), outcome.target, 1), "research-outcome-reissued", initial.slug);
  return { initial, correct, outcome };
}

async function researchQuestion(domainId, slug, target, causal = false) {
  const question = await api(research, { body: { kind: "question", domainId, slug,
    question: causal ? "Did the toll launch increase monitored road speeds?" : "Which changes warrant a review of the NYC forecast?",
    scope: "Synthetic research workflow validation." } });
  const hypothesis = await api(research, { body: { kind: "hypothesis", questionId: question.id, slug: "continuation-test",
    newDefinition: { label: causal ? "Higher monitored speeds" : "Continuation sensitivity",
      description: causal ? "Synthetic road-speed effect hypothesis." : "Synthetic hypothesis for a change in the seasonal fit.",
      hypothesis: { target: { kind: "observed_variable", ...target },
        prediction: causal ? "Monitored speeds rise under the launch." : "A seasonal sensitivity changes the registered forecast mean.",
        falsificationCriterion: causal ? "An identified effect is nonpositive." : "The changed model gives the same forecast mean on the pinned measure." } } } });
  return { question, hypothesis };
}

async function researchStudy(question, hypothesis, slug, releases, evidence) {
  return api(research, { body: { kind: "study", questionId: question.id, slug, title: "NYC synthetic policy evaluation",
    timing: "retrospective", design: "Assess the archived comparison without changing its evidence.",
    population: { description: "Synthetic observations", geography: "NYC congestion zone", period: "Fixture horizon" },
    evidenceCollection: "Read the pinned evaluation", analysisPlan: "Replay the original comparison",
    limitations: "Synthetic evidence supports software verification.", hypotheses: [{ id: hypothesis.id }], releases, operationalizations: [], evidence } });
}

function predictiveSelector(record, outcome) {
  return { kind: "predictive-outcome", id: record.id, slug: record.slug, forecastSlug: record.forecastSlug, outcomeSlug: outcome.slug };
}

test("NYC findings initiate permissioned candidates and replay the same evidence after corrections and activation", { timeout: 120000 }, async () => {
  const key = randomUUID().slice(0, 8);
  const prepared = await prepareNycForecast({ fixture: true, fixtureKey: key });
  const { registration, scope } = prepared;
  const { initial, correct, outcome } = await nycOutcomes(prepared);
  const { release: parent } = registration.predictions[0].forecasts[0];
  const parentPin = { id: parent.id, snapshotSha256: parent.snapshotSha256 };
  const parentRelease = await api(`releases/${parent.id}`);
  const { question, hypothesis } = await researchQuestion(registration.domainId, `nyc-research-${key}`, outcome.target);
  const evidenceFor = (record) => [
    { kind: "dataset-derived-observation", id: record.snapshot.outcomes[0].evidence.id, role: "outcome", label: "Synthetic outcome" },
    { kind: "dataset-derived-observation", id: outcome.anchorEvidenceId, role: "baseline", label: "Historical benchmark" },
  ];
  async function publishFinding(record, slug, previous) {
    const evidence = evidenceFor(record);
    const study = await researchStudy(question, hypothesis, slug, [parentPin], evidence);
    const body = { kind: "finding", studyId: study.id, hypothesisId: hypothesis.id, slug, direction: "inconsistent",
      result: "The fixture scored the continuation forecast against the same observation as its seasonal-naive benchmark.",
      interpretation: "The original outcome is already known. Any candidate comparison is sensitivity analysis.",
      evidence: evidence.map(({ kind, id }) => ({ kind, id })), evaluation: predictiveSelector(record, outcome),
      ...(previous && { supersedesId: previous.id }),
    };
    await api(findings, { body, role: "contributor", status: 403 });
    await api(findings, { body: { ...body, evaluation: { ...body.evaluation, id: randomUUID() } }, role: "publisher", status: 422 });
    await api(findings, { body: { ...body, evidence: body.evidence.slice(0, 1) }, role: "publisher", status: 422 });
    return api(findings, { body, role: "publisher" });
  }
  const finding = await publishFinding(initial, "baseline-comparison");
  assert.equal(finding.evaluationBasis.id, initial.id);
  assert.equal(finding.evaluationBasis.benchmarkId, outcome.anchorEvidenceId);
  assert.equal(finding.evaluationBasis.implementationReportIds.length, 1);
  assert.deepEqual(finding.evaluationBasis.comparisonInputs, initial.snapshot.outcomes[0].comparisonInputs);
  const replayedFinding = await api(replay, { body: finding.replayInputs, status: 200 });
  assert.equal(replayedFinding.matches, true);
  await api(replay, { body: { ...finding.replayInputs, evaluationSha256: "0".repeat(64) }, status: 422 });
  const adu = await api(research, { query: { question: "massachusetts-adu-rent-burden" } });
  const aduStudy = adu.studies.find(({ hypothesisIds }) => hypothesisIds.length);
  await api(findings, { role: "publisher", status: 422, body: { kind: "finding", studyId: aduStudy.id, hypothesisId: aduStudy.hypothesisIds[0],
    slug: "foreign-nyc-score", direction: "inconclusive", result: "Foreign fixture.", interpretation: "Must be rejected.",
    evidence: [], evaluation: predictiveSelector(initial, outcome) } });

  async function propose(finding, slug) {
    const body = { kind: "review", findingId: finding.id, slug: `nyc-${key}-${slug}`, hypothesisId: hypothesis.id,
      parent: parentPin, proposal: "Change the seasonal adjustment in a sensitivity release.",
      evidenceNeeded: "A later independent monthly window, measured with the same feed and zone boundary." };
    await api(revisions, { body, role: "publisher", status: 403 });
    return api(revisions, { body, role: "contributor" });
  }
  async function publishCandidate(review, revision, offset) {
    const specification = structuredClone(parentRelease.snapshot.structuralModel.specification);
    specification.equations[0].intercept += offset;
    const body = { kind: "candidate", reviewId: review.id, decision: "publish-candidate", parent: parentPin,
      basisEvaluationId: revision.id, title: "Synthetic seasonal adjustment sensitivity", specification };
    await api(revisions, { body, role: "reviewer", status: 403 });
    await api(revisions, { body: { ...body, basisEvaluationId: randomUUID() }, role: "publisher", status: 409 });
    return api(revisions, { body, role: "publisher" });
  }
  async function decide(review, outcome, role = "reviewer", status = 201) {
    const { id, snapshotSha256 } = review.candidate.release;
    return api(revisions, { role, status, body: { kind: "decision", reviewId: review.id, decision: outcome,
      candidate: { id, snapshotSha256 }, evaluationId: review.candidate.evaluationId } });
  }
  const review = await propose(finding, "first");
  const published = await publishCandidate(review, initial, 1000);
  assert.equal(published.candidate.authorizationRole, "publisher");
  assert.equal(published.candidate.comparisonMode, "retrospective-continuation-sensitivity");
  assert.equal(published.candidate.comparisonInputs.outcome.id, initial.snapshot.outcomes[0].evidence.id);
  const candidate = await api(`releases/${published.candidate.release.id}`);
  assert.deepEqual(candidate.snapshot.trainingEvidence, parentRelease.snapshot.trainingEvidence);
  assert.deepEqual(candidate.snapshot.gaussianMeasurement, parentRelease.snapshot.gaussianMeasurement);
  let listing = await api("releases", { query: scope });
  assert.equal(listing.active.releaseId, parent.id);
  await decide(published, "retain-parent", "publisher", 403);
  await api(revisions, { role: "reviewer", status: 409, body: { kind: "decision", reviewId: published.id,
    decision: "retain-parent", candidate: parentPin, evaluationId: published.candidate.evaluationId } });
  const retained = await decide(published, "retain-parent");
  assert.equal(retained.decision.authorizationRole, "reviewer");
  assert.equal(retained.decision.releaseId, parent.id);
  assert.ok(retained.decision.activationId);
  const replayInput = { kind: "policy-research-review", version: 1, reviewId: retained.id, evaluationId: retained.candidate.evaluationId };
  const original = await api(replay, { body: replayInput, status: 200 });
  assert.equal(original.matches, true);
  assert.equal(original.decision.decision, "retain-parent");
  assert.deepEqual(original.comparison.scores, retained.candidate.scores);
  await api(replay, { body: { ...replayInput, evaluationId: randomUUID() }, status: 422 });

  const correction = await correct();
  const revisedFinding = await publishFinding(correction, "reissued-comparison", finding);
  assert.equal(revisedFinding.supersedesId, finding.id);
  assert.notEqual(revisedFinding.evaluationBasis.studyOutcomeId, finding.evaluationBasis.studyOutcomeId);
  const adopted = await publishCandidate(await propose(revisedFinding, "adoption"), correction, 1500);
  const stale = await publishCandidate(await propose(revisedFinding, "parallel"), correction, 2000);
  listing = await api("releases", { query: scope });
  assert.equal(listing.active.releaseId, parent.id);
  await decide(adopted, "adopt-successor");
  listing = await api("releases", { query: scope });
  assert.equal(listing.active.releaseId, adopted.candidate.release.id);
  const rejection = await decide(stale, "retain-parent", "reviewer", 409);
  assert.match(rejection.error, /active release has changed/i);
  assert.deepEqual(await api(replay, { body: replayInput, status: 200 }), original);
  const detail = await api(research, { query: { question: question.slug } });
  assert.ok(detail.revisions.some(({ id }) => id === retained.id));
  assert.ok(detail.findings.some(({ id, evaluationBasis }) => id === finding.id && evaluationBasis.id === initial.id));
});

test("NYC causal fixture findings preserve identification and cannot review an entry forecast", async () => {
  const key = randomUUID().slice(0, 8);
  const { registration } = await prepareNycForecast({ fixture: true });
  const { entityId, definitionId, revision } = await api("definitions", { body: {
    domainId: registration.domainId, entityKind: "observed_variable", label: "Synthetic monitored road speed",
    description: "The fixed-network morning speed outcome in mph.",
  } });
  const { question, hypothesis } = await researchQuestion(registration.domainId, `nyc-causal-${key}`, { entityId, definitionId, revision }, true);
  const donors = ["donor-a", "donor-b", "donor-c", "donor-d"];
  const metros = ["nyc", ...donors];
  const protocol = await api("causal-evaluations", { body: { action: "register-speed-protocol", slug: `nyc-causal-study-${key}`,
    caseSlug: "nyc-congestion-pricing", evidenceKind: "fixture", protocol: {
      treated: "nyc", donors: donors.map((metro) => ({ metro, eligibility: "included", rationale: "Synthetic comparison metro.", source: "Fixture" })),
      calendar: { trainingStart: "2024-06-03", holdoutStart: "2024-09-02", anticipationStart: "2024-11-11",
        postStart: "2025-01-06", endExclusive: "2025-04-28", excludedWeekdays: [] },
      inventoryReference: "Synthetic downtown inventory",
      segments: metros.map((metro) => ({ id: metro, metro, lengthMiles: 1, roadClass: "arterial", crosswalkRef: "Fixture map" })),
      gates: { minSlotCoverage: 0.9, maxHoldoutRmspe: 0.8, maxTimePlacebo: 0.7, maxDonorSensitivity: 0.4, unitRidge: 0.1, timeRidge: 0.1 },
      estimand: { population: "Synthetic in-zone roads", intervention: "Synthetic launch", comparison: "Simulated unexposed metros" },
    },
  } });
  const evaluation = await api("causal-evaluations", { body: {
    action: "evaluate-speed-panel", slug: `nyc-causal-assessment-${key}`, protocolSlug: protocol.slug,
    protocolSha256: protocol.snapshot.protocolSha256, interpretation: "Unresolved interference remains in the synthetic design.",
    identificationAssumptions: Object.fromEntries(["comparability", "exposure", "interference", "confounding"].map((key) =>
      [key, { status: key === "interference" ? "limited" : "supported", rationale: "Synthetic review." }])),
    evidence: { evidenceKind: "fixture", sources: ["speed", "crosswalk", "implementation", "concurrent-events"].map((role) =>
      ({ role, reference: `fixture/${role}`, vintage: "fixture-1", sha256: digest(role) })),
    rows: metros.map((metro, i) => ({ segmentId: metro,
      weekly: Array.from({ length: 47 }, (_, week) => ({ meanMph: 15 + i + week % 3, observedSlots: 120 })) })) },
  } });
  const study = await researchStudy(question, hypothesis, "causal-evidence", [], []);
  const body = { kind: "finding", studyId: study.id, hypothesisId: hypothesis.id, slug: "unresolved-spillovers",
    direction: "inconclusive", result: "The fixture withholds a causal effect.", interpretation: "Interference remains unresolved.",
    evidence: [], evaluation: { kind: "causal-panel", id: evaluation.id, slug: evaluation.slug },
    evidenceNeeded: "Repeat the comparison with screened donors and document whether diversion remains detectable.",
  };
  await api(findings, { body: { ...body, direction: "consistent" }, role: "publisher", status: 422 });
  const finding = await api(findings, { body, role: "publisher" });
  assert.equal(finding.evaluationBasis.identification, "uncertain");
  assert.equal(finding.evaluationBasis.effect, null);
  assert.equal((await api(replay, { body: finding.replayInputs, status: 200 })).matches, true);
  await api(revisions, { role: "contributor", status: 422, body: { kind: "review", slug: `incompatible-${key}`,
    findingId: finding.id, hypothesisId: hypothesis.id, parent: { id: registration.protocol.models[0].release.id,
      snapshotSha256: registration.protocol.models[0].release.snapshotSha256 },
    proposal: "Attempt to use a speed outcome to change the entry forecast.", evidenceNeeded: finding.evidenceNeeded } });
});
