import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const forecastSlug = "massachusetts-adu-outcome-evaluation-fixture-v2";
const evaluationSlug = "synthetic-multi-outcome-evaluation";
const revisedSlug = `${evaluationSlug}-reissued-stock`;
const forecasts = "/api/knowledge/intervention-forecasts";
const endpoint = `${forecasts}/evaluations`;
const evaluation = (slug = evaluationSlug) => request(`${endpoint}?forecastSlug=${forecastSlug}&slug=${slug}`);

async function request(path, { body, status = 200, authorized = true } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorized && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ source: "Outcome evaluation integration test", rationale: "Verify frozen evidence and scores.", ...body }),
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text;
}

test("both ADU forecasts share each outcome evidence version and preserve missingness and coverage", async () => {
  const [record, revised, forecast, page, casePage, history] = await Promise.all([
    evaluation(), evaluation(revisedSlug), request(`${forecasts}?slug=${forecastSlug}`),
    request(`/policy-lab/evaluations?forecast=${forecastSlug}&evaluation=${evaluationSlug}`),
    request("/policy-lab/massachusetts-adu"), request(`${endpoint}?forecastSlug=${forecastSlug}`),
  ]);
  assert.equal(record.forecastId, forecast.id);
  assert.equal(record.snapshot.scoring, forecast.protocol.scoring);
  assert.equal(revised.supersedesId, record.id);
  assert.deepEqual(history.evaluations.map(({ slug }) => slug).slice(0, 2), [revisedSlug, evaluationSlug]);
  const [rent, stock, missing] = record.snapshot.outcomes;
  assert.deepEqual(record.snapshot.outcomes.map(({ outcome }) => outcome), forecast.protocol.outcomes);
  assert.notEqual(rent.outcome.collectionPeriod, stock.outcome.collectionPeriod);
  assert.equal(missing.status, "missing");
  assert.equal(missing.reason, "not-collected");
  assert.match(missing.detail, /deliberately omits/);
  assert.equal(missing.predictions.length, 2);
  assert.equal(missing.scores, undefined);
  assert.equal(missing.evidence, undefined);
  assert.deepEqual(missing, revised.snapshot.outcomes[2]);
  assert.match(rent.coverageGaps[0].detail, /Boston/);
  assert.match(stock.coverageGaps[0].detail, /vacant/);
  assert.match(missing.coverageGaps[0].detail, /national/);
  assert.equal(record.snapshot.implementationReports[0].snapshot.kind, "historical-context");
  assert.match(record.snapshot.implementationReports[0].snapshot.coverageGaps[0].excluded, /Boston/);

  for (const entry of [rent, stock, revised.snapshot.outcomes[1]]) {
    assert.equal(entry.status, "scored");
    assert.equal(entry.scores.length, 2);
    assert.equal(entry.comparisonInputs.outcome.id, entry.evidence.id);
    const exact = await request(`/api/knowledge/dataset-evidence/${entry.evidence.id}`);
    assert.deepEqual(exact, entry.evidence);
    assert.equal(exact.dataset.sourceUrl, entry.outcome.sourceUrl);
    assert.equal(exact.dataset.collectionPeriod, entry.outcome.collectionPeriod);
    assert.deepEqual(entry.comparisonInputs.outcome.dataset, {
      id: exact.dataset.id, version: exact.dataset.version, sourceSha256: exact.dataset.sourceSha256,
    });
    for (const [index, { release, forecastMean, predictiveInterval95 }] of entry.predictions.entries()) {
      assert.deepEqual(release, forecast.protocol.models[index].release);
      const inputs = entry.comparisonInputs.forecasts[index];
      assert.deepEqual({ release: inputs.release, forecastMean: inputs.forecastMean, predictiveInterval95: inputs.predictiveInterval95 },
        { release, forecastMean, predictiveInterval95 });
      if (entry.comparisonInputs.uncertaintyVersion) {
        assert.equal(inputs.uncertaintyReport.components.predictive.status, "quantified");
        assert.equal(inputs.uncertaintyReport.components.dataSource.status, "unavailable");
      }
      const observed = exact.observation.value;
      assert.deepEqual(entry.scores[index], {
        releaseId: release.id, observedMinusForecast: observed - forecastMean, absoluteError: Math.abs(observed - forecastMean),
        withinPredictiveInterval: observed >= predictiveInterval95.lower && observed <= predictiveInterval95.upper,
      });
    }
    const replay = await request("/api/knowledge/inference/comparison/replay", { body: entry.comparisonInputs });
    assert.deepEqual(replay, { inputs: entry.comparisonInputs, scores: entry.scores });
    const single = { ...entry.comparisonInputs, forecasts: entry.comparisonInputs.forecasts.slice(0, 1) };
    assert.deepEqual(await request("/api/knowledge/inference/comparison/replay", { body: single }),
      { inputs: single, scores: entry.scores.slice(0, 1) });
  }
  assert.deepEqual(revised.snapshot.outcomes[0], rent);
  assert.deepEqual(stock.predictions, revised.snapshot.outcomes[1].predictions);
  assert.equal(stock.evidence.dataset.version, 1);
  assert.equal(revised.snapshot.outcomes[1].evidence.dataset.version, 2);
  assert.notDeepEqual(stock.scores, revised.snapshot.outcomes[1].scores);
  assert.deepEqual(await evaluation(), record);
  assert.ok(casePage.includes('href="/policy-lab/evaluations"'));
  const text = page.replaceAll("<!-- -->", "");
  for (const label of ["2 scored · 1 missing", "Missing outcome · Not collected", "Coverage gaps",
    "Outside the policy scope", "Synthetic verification", "Unscored", "Metric scope, validation, and uncertainty",
    "Each score describes one observed outcome"]) {
    assert.ok(text.toLowerCase().includes(label.toLowerCase()), label);
  }
  for (const { evidence } of [rent, stock]) assert.ok(text.includes(`href="/api/knowledge/dataset-evidence/${evidence.id}"`));
});

test("both pinned ADU forecasts trace the disturbance and measurement variances through score replay", async () => {
  const record = await evaluation();
  const tracePath = `/api/knowledge/inference/comparison/replay?${new URLSearchParams({
    trace: "forecast-score", forecast: forecastSlug, evaluation: evaluationSlug,
  })}`;
  const verified = [];
  for (const [entry, process, measurement] of [[record.snapshot.outcomes[0], 9, 4], [record.snapshot.outcomes[1], 0, 1]]) {
    const body = entry.comparisonInputs;
    assert.equal(body.version, 2);
    const { trace, ...replay } = await request(tracePath, { body });
    assert.deepEqual(replay, { inputs: body, scores: entry.scores });
    assert.equal(trace.predictions.length, 2);
    for (const [index, prediction] of trace.predictions.entries()) {
      const { varianceTrace, release, model } = prediction;
      const forecast = body.forecasts[index];
      assert.equal(varianceTrace.status, "available");
      assert.equal(varianceTrace.version, 1);
      assert.equal(varianceTrace.unit, entry.evidence.observation.unit);
      assert.deepEqual(varianceTrace.measurement, { source: forecast.forecastExecution.measurement.source, variance: measurement });
      assert.equal(varianceTrace.processVariance, process);
      assert.equal(varianceTrace.totalVariance, process + measurement);
      assert.deepEqual(forecast.varianceComponents, { processVariance: process, measurementVariance: measurement });
      const radius = 1.959963984540054 * Math.sqrt(process + measurement);
      assert.deepEqual(varianceTrace.predictiveInterval95, { lower: forecast.forecastMean - radius, upper: forecast.forecastMean + radius });
      assert.deepEqual(varianceTrace.predictiveInterval95, forecast.predictiveInterval95);
      assert.deepEqual(varianceTrace.disturbances.map(({ source }) => source),
        model.specification.equations.map((_, index) => ({ releaseId: release.id, snapshotPointer: `/structuralModel/specification/equations/${index}` })));
      assert.equal(varianceTrace.disturbances.find(({ variableId }) => variableId === varianceTrace.targetVariableId).variance, process);
      assert.deepEqual(varianceTrace.disturbances.filter(({ fixed }) => fixed).map(({ variableId, variance }) => ({ variableId, variance })),
        model.specification.equations.filter(({ variable }) => prediction.scenario.interventionAssignments.some(({ entityId }) => entityId === variable.entityId))
          .map(({ variable }) => ({ variableId: variable.entityId, variance: 0 })));
    }
    verified.push({ body, response: { ...replay, trace } });
  }
  for (const [mutate, error] of [
    [(pin) => { pin.intervention.configuration.assignments[0].value++; }, /execution configuration/],
    [(pin) => { pin.measurement.source.snapshotPointer = "/wrong-binding"; }, /forecast measurement/],
  ]) {
    const body = structuredClone(verified[0].body);
    mutate(body.forecasts[0].forecastExecution);
    assert.match((await request(tracePath, { body, status: 422 })).error, error);
  }
  const { releases } = await request("/api/knowledge/releases?domain=housing-affordability&framework=acs-supply-led");
  const successor = releases.find(({ previousReleaseId }) =>
    verified[0].body.forecasts.some(({ release }) => release.id === previousReleaseId));
  assert.ok(successor);
  assert.ok(verified[0].body.forecasts.every(({ release }) => release.snapshotSha256 !== successor.snapshotSha256));
  for (const { body, response } of verified) assert.deepEqual(await request(tracePath, { body }), response);
  assert.deepEqual(await evaluation(), record);
});

test("publication requires the registered outcome set, matching evidence, and immutable identities", async () => {
  const record = await evaluation();
  const outcomes = record.snapshot.outcomes.map((entry) => entry.status === "missing"
    ? { outcome: entry.outcome.slug, status: "missing", reason: entry.reason, detail: entry.detail, coverageGaps: entry.coverageGaps }
    : { outcome: entry.outcome.slug, status: "observed", evidenceId: entry.evidence.id, coverageGaps: entry.coverageGaps });
  const body = { forecastSlug, slug: `test-${randomUUID()}`, outcomes, limitations: record.snapshot.limitations };
  await request(endpoint, { body, authorized: false, status: 401 });
  await request(endpoint, { body: { ...body, outcomes: outcomes.slice(0, 2) }, status: 422 });
  await request(endpoint, { body: { ...body, outcomes: [outcomes[0], outcomes[0], outcomes[2]] }, status: 422 });
  await request(endpoint, { body: { ...body, outcomes: [{ ...outcomes[0], evidenceId: outcomes[1].evidenceId }, ...outcomes.slice(1)] }, status: 422 });
  await request(endpoint, { body: { ...body, outcomes: [...outcomes.slice(0, 2), { ...outcomes[2], evidenceId: outcomes[0].evidenceId }] }, status: 400 });
  await request(endpoint, { body: { ...body, slug: evaluationSlug }, status: 409 });
  assert.deepEqual(await evaluation(), record);
});
