import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { closeNycFebruaryForecast } from "../scripts/close-nyc-february-forecast.mjs";
import { prepareNycForecast } from "../scripts/register-nyc-congestion-forecast.mjs";

const liveForecastSlug = "nyc-crz-february-2027-phase-one";

test("a released NYC continuation scores and replays only its pinned, eligible outcome", { timeout: 120_000 }, async () => {
  const { registration, request, importWindow, scope } = await prepareNycForecast({ fixture: true });
  const { protocol, predictions, slug: forecastSlug } = registration;
  const period = protocol.timeHorizon;
  const [expected] = protocol.outcomes;
  const [{ forecasts: [forecast] }] = predictions;
  assert.equal(protocol.procedure, "linear-gaussian-continuation-v1");
  assert.equal(expected.feed.kind, "fixture");
  assert.equal(forecast.forecastExecution.prediction.operation, "predict");
  assert.equal(forecast.referenceMean, 431151.89285714284);
  assert.ok(forecast.predictiveInterval95.lower < forecast.forecastMean);
  assert.ok(forecast.forecastMean < forecast.predictiveInterval95.upper);
  const release = await request(`releases/${forecast.release.id}`);
  assert.equal(release.snapshotSha256, forecast.release.snapshotSha256);
  assert.equal(release.snapshot.trainingEvidence.length, 22);
  assert.ok(release.snapshot.trainingEvidence.every(({ dataset }) => dataset.collectionPeriod.slice(-10) < period.start));
  const rows = [];
  for (let value = Date.parse(period.start); value <= Date.parse(period.end); value += 86_400_000) {
    rows.push({ day: new Date(value).toISOString().slice(0, -1), entries: String(420_000 + 1000 * (rows.length % 7)),
      observed_blocks: "144", source_rows: "10368", valid_rows: "10368" });
  }
  await assert.rejects(importWindow("fixture-outcome-incomplete", period, rows.slice(1), expected.target), /requires all dates/);
  const evidence = await importWindow("fixture-outcome", period, rows, expected.target);
  const endpoint = "intervention-forecasts/evaluations";
  const implementation = "intervention-forecasts/implementation";
  const scoreSlug = "synthetic-february-predictive-evaluation";
  const evaluationBody = {
    forecastSlug, slug: scoreSlug, limitations: "Synthetic follow-up verifies forecast scoring and replay. It supplies no real traffic outcome.",
    outcomes: [{ outcome: expected.slug, status: "observed", evidenceId: evidence.id, coverageGaps: [] }],
  };
  const previous = await request(endpoint, { query: { forecastSlug, slug: scoreSlug }, missing: true });
  const setting = { forecastSlug, kind: "implementation", periodStart: period.start, periodEnd: period.end,
    sourceUrl: "https://example.org/amp-fixtures/nyc-crz/implementation", implementation: "Synthetic continuation check.",
    measurements: [], unknowns: [], coverageGaps: [] };
  const deviations = (status) => [{ assumption: "Continued Phase 1", status, explanation: "Synthetic implementation observation." }];
  if (!previous) {
    const initialSlug = "fixture-phase-one-deviation";
    const noDeviation = { ...setting, slug: "fixture-phase-one-confirmed", supersedesSlug: initialSlug, deviations: deviations("none-detected") };
    const corrected = await request(implementation, { query: { forecastSlug, reportSlug: noDeviation.slug }, missing: true });
    if (!corrected) {
      const rejected = await request(implementation, { query: { forecastSlug, reportSlug: initialSlug }, missing: true });
      if (!rejected) await request(implementation, { body: { ...setting, slug: initialSlug, deviations: deviations("confirmed") } });
      await assert.rejects(request(endpoint, { body: evaluationBody }), /full-window implementation report/);
      await request(implementation, { body: noDeviation });
    }
  }
  const evaluation = previous ?? await request(endpoint, { body: evaluationBody });
  const [result] = evaluation.snapshot.outcomes;
  const mean = rows.reduce((sum, { entries }) => sum + Number(entries), 0) / rows.length;
  assert.equal(result.status, "scored");
  assert.equal(result.evidence.observation.value, mean);
  assert.equal(result.scores[0].observedMinusForecast, mean - forecast.forecastMean);
  assert.equal(result.scores[0].absoluteError, Math.abs(mean - forecast.forecastMean));
  assert.equal(result.scores[0].withinPredictiveInterval,
    mean >= forecast.predictiveInterval95.lower && mean <= forecast.predictiveInterval95.upper);
  assert.deepEqual(result.baselineScore, { evidenceId: expected.anchorEvidenceId, forecastMean: forecast.referenceMean,
    observedMinusForecast: mean - forecast.referenceMean, absoluteError: Math.abs(mean - forecast.referenceMean) });

  const registrationBody = Object.fromEntries(["population", "geography", "intervention", "comparisonCondition", "timeHorizon",
    "scenario", "anchorEvidenceIds", "scoring"].map((key) => [key, protocol[key]]));
  await assert.rejects(request("intervention-forecasts", { body: { ...registrationBody, slug: "fixture-same-window-after-import",
    releases: protocol.models.map(({ release }) => release),
    outcomes: [{ slug: expected.slug, anchorEvidenceId: expected.anchorEvidenceId, measure: expected.measure,
      collectionPeriod: expected.collectionPeriod, sourceUrl: expected.sourceUrl }],
  } }), /before importing/);

  const replayPath = "inference/comparison/replay";
  const archived = { inputs: result.comparisonInputs, scores: result.scores, baselineScore: result.baselineScore };
  assert.deepEqual(await request(replayPath, { body: archived.inputs }), archived);
  const traceQuery = { trace: "forecast-score", forecast: forecastSlug, evaluation: scoreSlug };
  const { trace, ...replayed } = await request(replayPath, { query: traceQuery, body: archived.inputs });
  assert.deepEqual(replayed, archived);
  assert.equal(trace.version, 1);
  assert.equal(trace.verification, "regenerated-predictions");
  assert.deepEqual(trace.archive.scenario, protocol.scenario);
  assert.equal(trace.archive.limitations, evaluation.snapshot.limitations);
  assert.deepEqual(trace.outcome.dataset, evidence.dataset);
  assert.deepEqual(trace.outcome.transformation, evidence.transformation);
  const [prediction] = trace.predictions;
  assert.deepEqual(prediction.release, { ...archived.inputs.forecasts[0].release, version: release.version });
  assert.deepEqual(prediction.model.specification, release.snapshot.structuralModel.specification);
  assert.deepEqual(prediction.measurement, forecast.measurement);
  assert.deepEqual(prediction.uncertaintyReport, archived.inputs.forecasts[0].uncertaintyReport);
  assert.equal(prediction.varianceTrace, undefined);
  assert.deepEqual(prediction.conditioning, []);
  assert.equal(prediction.benchmark.id, expected.anchorEvidenceId);
  assert.deepEqual(prediction.training.map(({ id }) => id),
    release.snapshot.trainingEvidence.filter(({ id }) => id !== expected.anchorEvidenceId).map(({ id }) => id));
  for (const mutate of [
    (input) => { input.forecasts[0].release.snapshotSha256 = "0".repeat(64); },
    (input) => { input.forecasts[0].forecastExecution.prediction.configuration.anchorEvidenceId = "11111111-1111-4111-8111-111111111111"; },
    (input) => { input.baseline.forecastMean += 1; },
    (input) => { input.outcome.dataset.sourceSha256 = "0".repeat(64); },
  ]) {
    const tampered = structuredClone(archived.inputs);
    mutate(tampered);
    await assert.rejects(request(replayPath, { body: tampered }), /422/);
    await assert.rejects(request(replayPath, { query: traceQuery, body: tampered }), /422/);
  }

  const correction = await importWindow("fixture-outcome", period,
    rows.map((row) => ({ ...row, entries: String(Number(row.entries) + 1000) })), expected.target, 1);
  const revisionSlug = `${scoreSlug}-reissued`;
  const revised = await request(endpoint, { query: { forecastSlug, slug: revisionSlug }, missing: true }) ?? await request(endpoint, { body: {
    ...evaluationBody, slug: revisionSlug, supersedesSlug: scoreSlug,
    outcomes: [{ ...evaluationBody.outcomes[0], evidenceId: correction.id }],
  } });
  assert.equal(revised.supersedesId, evaluation.id);
  const [updated] = revised.snapshot.outcomes;
  assert.equal(updated.evidence.dataset.version, 2);
  assert.equal(updated.scores[0].observedMinusForecast - result.scores[0].observedMinusForecast, 1000);
  const updatedQuery = { ...traceQuery, evaluation: revisionSlug };
  const { trace: revisedTrace, ...revisedReplay } = await request(replayPath, { query: updatedQuery, body: updated.comparisonInputs });
  assert.deepEqual(revisedReplay, { inputs: updated.comparisonInputs, scores: updated.scores, baselineScore: updated.baselineScore });
  assert.equal(revisedTrace.outcome.id, correction.id);
  assert.equal(revisedTrace.outcome.dataset.sourceSha256, correction.dataset.sourceSha256);
  assert.deepEqual(revisedTrace.predictions, trace.predictions);
  await assert.rejects(request(replayPath, { query: updatedQuery, body: archived.inputs }), /422/);

  const { releases } = await request("releases", { query: scope });
  let successor = releases.find(({ previousReleaseId }) => previousReleaseId === release.id);
  if (!successor) {
    const graph = await request("graph", { query: scope });
    const revision = graph.framework.revision > release.frameworkRevision ? graph.framework.revision :
      (await request("membership", { body: {
        frameworkId: graph.framework.id, expectedRevision: graph.framework.revision,
        definitions: graph.entities.map(({ id, definition, membershipRole }) =>
          ({ entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole })),
        claims: graph.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })), claimLinks: [],
      } })).revision;
    const model = await request("structural-models", { body: { ...scope, revision,
      label: "Synthetic successor model", specification: release.snapshot.structuralModel.specification,
    } });
    successor = await request("releases", { body: {
      ...scope, revision, title: "Synthetic successor release", structuralModel: { id: model.id, revision: model.revision },
      gaussianMeasurement: release.snapshot.gaussianMeasurement,
      trainingEvidenceIds: release.snapshot.trainingEvidence.map(({ id }) => id),
    } });
  }
  assert.equal(successor.previousReleaseId, release.id);
  assert.notEqual(successor.snapshotSha256, release.snapshotSha256);
  assert.deepEqual(await request(endpoint, { query: { forecastSlug, slug: scoreSlug } }), evaluation);
  assert.deepEqual(await request(replayPath, { body: archived.inputs }), archived);
  assert.deepEqual(await request(replayPath, { query: traceQuery, body: archived.inputs }), { ...archived, trace });
});

test("February closeout reports a missing live registration before intake", async (t) => {
  const fetchRegistration = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.pathname, "/api/knowledge/intervention-forecasts");
    assert.equal(url.searchParams.get("slug"), liveForecastSlug);
    assert.equal(options.method ?? "GET", "GET");
    return Response.json({ error: "Intervention protocol registration was not found." }, { status: 404 });
  });

  await assert.rejects(closeNycFebruaryForecast({ publish: true }),
    /intervention-forecasts: 404 .*Intervention protocol registration was not found/);
  assert.equal(fetchRegistration.mock.callCount(), 1);
});

test("February closeout rejects a fixture extract for the live registration", async () => {
  const request = async (path, options) => {
    assert.equal(path, "intervention-forecasts");
    assert.deepEqual(options, { query: { slug: liveForecastSlug } });
    return {
      provenance: { createdAt: "2026-12-25T12:00:00Z" },
      protocol: {
        procedure: "linear-gaussian-continuation-v1",
        timeHorizon: { start: "2027-02-01", end: "2027-02-28" },
        outcomes: [{
          slug: "crz-daily-mean",
          feed: { kind: "observed", series: "t6yz-b64h", timeZone: "America/New_York" },
        }],
      },
    };
  };

  await assert.rejects(closeNycFebruaryForecast({
    request,
    publish: true,
    fixtureExtract: () => assert.fail("The live closeout must reject before intake."),
  }), /pinned pre-window NYC February registration/);
});

test("February closeout checks the bounded intake and Phase 1 before scoring and replaying a reissue", { timeout: 120_000 }, async () => {
  const fixtureKey = randomUUID().slice(0, 8);
  const { registration, request, scope } = await prepareNycForecast({ fixture: true, fixtureKey });
  const { slug: forecastSlug, protocol } = registration;
  const { start, end } = protocol.timeHorizon;
  const [expected] = protocol.outcomes;
  const [{ forecasts: [forecast] }] = registration.predictions;
  const reportSlug = "february-confirmed";
  const evaluationSlug = "february-observed";
  const endpoint = "intervention-forecasts/evaluations";
  const reportEndpoint = "intervention-forecasts/implementation";
  const rows = Array.from({ length: (Date.parse(end) - Date.parse(start)) / 86400000 + 1 }, (_, index) => ({
    day: new Date(Date.parse(start) + index * 86400000).toISOString().slice(0, -1),
    entries: String(410000 + index * 900), observed_blocks: "144", valid_rows: "10368", source_rows: "10368",
  }));
  const check = { status: "none-detected", detail: "Fixture check confirmed the registered scope for the full window.",
    references: ["https://example.org/nyc-review-fixture"] };
  const reviewedAt = `${end.slice(0, 4)}-03-02T14:00:00Z`;
  const review = { periodStart: start, periodEnd: end, reviewedAt, reportSlug, evaluationSlug,
    phase: Object.fromEntries(["rates-and-payment", "hours", "credits-discounts-exemptions", "zone-boundaries", "tolling-continuity"]
      .map((key) => [key, check])),
    feed: Object.fromEntries(["crossings-and-detectors", "vehicle-classes", "zone-and-excluded-roads"].map((key) => [key, check])),
  };
  const sourceText = `${JSON.stringify(rows, null, 2)}\n`;
  const provide = (data, changeQuery = false) => async (queryUrl) => ({
    sourceText: typeof data === "string" ? data : JSON.stringify(data),
    queryUrl: changeQuery ? `${queryUrl}&vehicle_class=1` : queryUrl, retrievedAt: reviewedAt,
  });
  const run = (overrides = {}) => closeNycFebruaryForecast({
    request, forecastSlug, review, publish: true, fixtureExtract: provide(sourceText), ...overrides,
  });
  assert.match((await run({ review: { ...review, periodStart: start.replace("-01", "-02") } })).detail, /entire observation window/);
  for (const status of ["confirmed", "undetermined"]) {
    const result = await run({ review: { ...review, phase: { ...review.phase,
      "tolling-continuity": { ...check, status } } } });
    assert.equal(result.status, "ineligible");
    assert.match(result.detail, new RegExp(`tolling-continuity \\(${status}\\)`));
    assert.equal(result.outcome.evidenceId, undefined);
  }
  const changedScope = await run({ review: { ...review, feed: { ...review.feed,
    "vehicle-classes": { ...check, status: "confirmed" } } } });
  assert.equal(changedScope.status, "ineligible");
  assert.match(changedScope.detail, /MTA feed/);
  const changedQuery = await run({ fixtureExtract: provide(rows, true) });
  assert.equal(changedQuery.status, "ineligible");
  assert.match(changedQuery.detail, /registered benchmark selection/);
  for (const input of [
    rows.slice(1),
    [rows[1], rows[0], ...rows.slice(2)],
    [{ ...rows[0], observed_blocks: "143" }, ...rows.slice(1)],
    [{ ...rows[0], valid_rows: "10367" }, ...rows.slice(1)],
  ]) {
    const result = await run({ fixtureExtract: provide(input) });
    assert.equal(result.status, "pending");
    assert.equal(result.reason, "not-yet-available");
  }
  const prepared = await run({ publish: false });
  assert.equal(prepared.status, "ready");
  const query = new URL(prepared.queryUrl);
  assert.equal(query.origin + query.pathname, "https://data.ny.gov/resource/t6yz-b64h.json");
  assert.equal(query.searchParams.get("$where"), `toll_date >= '${start}T00:00:00' AND toll_date < '${end.slice(0, 4)}-03-01T00:00:00'`);
  assert.match(query.searchParams.get("$select"), /sum\(crz_entries\)/);
  assert.equal(prepared.sourceSha256, createHash("sha256").update(sourceText).digest("hex"));
  assert.deepEqual((await request(endpoint, { query: { forecastSlug } })).evaluations, []);
  assert.deepEqual((await request(reportEndpoint, { query: { forecastSlug } })).reports, []);
  const datasetQuery = { domain: scope.domain, slug: `mta-crz-${start.slice(0, 7)}-outcome`, version: 1 };
  assert.equal(await request("datasets", { query: datasetQuery, missing: true }), null);

  const unscoredSlug = "fixture-feed-change";
  const unscored = await request(endpoint, { body: { forecastSlug, slug: unscoredSlug,
    limitations: "Synthetic ineligibility check.", outcomes: [changedScope.outcome] } });
  assert.equal(unscored.snapshot.outcomes[0].reason, "ineligible");
  assert.equal(unscored.snapshot.outcomes[0].scores, undefined);
  assert.deepEqual(await request(endpoint, { query: { forecastSlug, slug: unscoredSlug } }), unscored);

  const scored = await run();
  assert.equal(scored.status, "scored");
  assert.deepEqual(await run(), scored);
  const archived = await request(endpoint, { query: { forecastSlug, slug: evaluationSlug } });
  const [result] = archived.snapshot.outcomes;
  const mean = rows.reduce((sum, row) => sum + Number(row.entries), 0) / rows.length;
  assert.equal(result.evidence.observation.value, mean);
  assert.equal(result.evidence.dataset.sourceSha256, prepared.sourceSha256);
  assert.deepEqual(result.evidence.target, expected.target);
  assert.equal(result.scores[0].observedMinusForecast, mean - forecast.forecastMean);
  assert.equal(result.scores[0].absoluteError, Math.abs(mean - forecast.forecastMean));
  assert.equal(result.scores[0].withinPredictiveInterval,
    mean >= forecast.predictiveInterval95.lower && mean <= forecast.predictiveInterval95.upper);
  assert.equal(result.baselineScore.evidenceId, expected.anchorEvidenceId);
  assert.equal(result.baselineScore.observedMinusForecast, mean - forecast.referenceMean);
  assert.equal(result.baselineScore.absoluteError, Math.abs(mean - forecast.referenceMean));
  assert.equal((await request("datasets", { query: datasetQuery })).sourceText, sourceText);
  assert.ok(archived.snapshot.implementationReports.some(({ slug }) => slug === reportSlug));
  const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
  const page = new URL("/policy-lab/evaluations", base);
  page.search = new URLSearchParams({ forecast: forecastSlug, evaluation: evaluationSlug });
  const detail = await fetch(page, { signal: AbortSignal.timeout(30_000) });
  assert.equal(detail.status, 200);
  const html = await detail.text();
  assert.ok(html.includes("Prior-year observed benchmark"));
  assert.ok(html.includes(`/api/knowledge/dataset-evidence/${result.evidence.id}`));
  assert.ok(html.includes(reportSlug));

  const revisedSlug = "february-observed-reissued";
  const reissued = await run({ review: { ...review, evaluationSlug: revisedSlug, supersedesEvaluationSlug: evaluationSlug },
    fixtureExtract: provide(rows.map((row) => ({ ...row, entries: String(Number(row.entries) + 120) }))) });
  const revised = await request(endpoint, { query: { forecastSlug, slug: revisedSlug } });
  assert.equal(revised.supersedesId, archived.id);
  assert.equal(revised.snapshot.outcomes[0].evidence.dataset.version, 2);
  assert.equal(reissued.observedMean, mean + 120);
  for (const record of [archived, revised]) {
    const { comparisonInputs, scores, baselineScore } = record.snapshot.outcomes[0];
    const replayed = await fetch(new URL("/api/knowledge/inference/comparison/replay", base), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(comparisonInputs),
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(replayed.status, 200);
    assert.deepEqual(await replayed.json(), { inputs: comparisonInputs, scores, baselineScore });
    const altered = structuredClone(comparisonInputs);
    altered.outcome.dataset.sourceSha256 = "0".repeat(64);
    await assert.rejects(request("inference/comparison/replay", { body: altered }), /422/);
  }
  assert.deepEqual(await request(endpoint, { query: { forecastSlug, slug: evaluationSlug } }), archived);
  await request(reportEndpoint, { body: {
    forecastSlug, slug: "later-tolling-deviation", kind: "implementation", periodStart: start, periodEnd: end,
    sourceUrl: check.references[0], implementation: "Synthetic unresolved interruption.",
    deviations: [{ assumption: "Continued Phase 1", status: "undetermined", explanation: "Fixture notice awaits review." }],
    measurements: [], unknowns: [], coverageGaps: [],
  } });
  assert.match((await run()).detail, /later-tolling-deviation/);
  assert.deepEqual(await request("inference/comparison/replay", { body: scored.replayInputs }),
    { inputs: scored.replayInputs, scores: result.scores, baselineScore: result.baselineScore });
});
