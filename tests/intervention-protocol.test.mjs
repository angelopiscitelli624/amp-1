import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const adu = "/api/knowledge/adu-forecasts";
const generic = "/api/knowledge/intervention-forecasts";
const originalSlug = "massachusetts-adu-protocol-verification";
const amendedSlug = `${originalSlug}-clarified`;
const multiSlug = "massachusetts-adu-protocol-multiple-outcomes";

async function request(path, { body, status = 200, authorized = true } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorized && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ source: "Forecast protocol integration test", rationale: "Verify registration invariants.", ...body }),
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text;
}

test("the ADU case freezes its protocol, both exact release pins, and forecasts across an amendment", async () => {
  const [original, amended, shared, replay, page] = await Promise.all([
    request(`${adu}?slug=${originalSlug}`), request(`${adu}?slug=${amendedSlug}`), request(`${generic}?slug=${originalSlug}`),
    request("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay"),
    request(`/policy-lab/massachusetts-adu?forecast=${originalSlug}`),
  ]);
  const { protocol, scenario, outcome, anchorEvidence, forecasts, scoring } = original.snapshot;
  assert.equal(protocol.version, 1);
  assert.equal(shared.id, original.id);
  assert.equal(shared.program, "massachusetts-adu");
  assert.deepEqual(shared.protocol, protocol);
  assert.deepEqual(shared.predictions, [{ outcome: "rent-burden", forecasts }]);
  assert.deepEqual(protocol.scenario, scenario);
  assert.deepEqual(scenario.changes, replay.snapshot.scenario.changes);
  assert.deepEqual(protocol.anchorEvidenceIds, anchorEvidence.map(({ id }) => id));
  assert.deepEqual(protocol.anchorEvidenceIds, replay.snapshot.anchorEvidence.map(({ id }) => id));
  assert.match(protocol.population, /renter-occupied.*computed/);
  assert.match(protocol.geography, /including Boston/);
  assert.match(protocol.intervention, /By-right accessory dwelling units/);
  assert.match(protocol.comparisonCondition, /baseline assignments/);
  assert.equal(protocol.procedure, "fixed-assignment-linear-gaussian-v1");
  assert.equal(protocol.scoring, "absolute-error-and-95-percent-coverage-v1");
  assert.equal(scoring, protocol.scoring);
  assert.deepEqual(protocol.timeHorizon, { start: `${outcome.year}-01-01`, end: `${outcome.year}-12-31` });
  const [rent] = protocol.outcomes;
  assert.equal(rent.measure, outcome.measure);
  assert.equal(rent.rowKey, outcome.rowKey);
  assert.equal(rent.sourceUrl, outcome.sourceUrl);
  assert.equal(rent.collectionPeriod, outcome.collectionPeriod);
  assert.deepEqual(rent.target, outcome.target);
  assert.deepEqual(rent.transformation, { slug: "rent-burden-30-plus", kind: "percent-of-total", version: 1 });
  assert.equal(protocol.models.length, 2);
  for (const [index, model] of protocol.models.entries()) {
    const release = await request(`/api/knowledge/releases/${model.release.id}`);
    assert.equal(release.snapshotSha256, model.release.snapshotSha256);
    assert.deepEqual(model.causalAssumptions, release.snapshot.structuralModel.specification.causalAssumptions);
    assert.deepEqual(model.causalAssumptions, forecasts[index].causalAssumptions);
    assert.equal(release.id, replay.snapshot.forecasts[index].release.id);
    assert.ok(forecasts[index].predictiveInterval95.lower < forecasts[index].forecastMean);
  }
  assert.equal(amended.supersedesId, original.id);
  assert.notEqual(amended.snapshot.protocol.scenario.assumptions, protocol.scenario.assumptions);
  assert.deepEqual(amended.snapshot.protocol.models, protocol.models);
  assert.deepEqual(amended.snapshot.forecasts, forecasts);
  await request(adu, { body: {
    action: "register", slug: originalSlug, outcomeYear: outcome.year, firstReleaseId: protocol.models[0].release.id,
    secondReleaseId: protocol.models[1].release.id, anchorEvidenceIds: protocol.anchorEvidenceIds,
    scenario: { ...scenario, assumptions: "Attempted overwrite" },
  }, status: 409 });
  assert.deepEqual((await request(`${adu}?slug=${originalSlug}`)).snapshot, original.snapshot);
  assert.ok(page.includes("Frozen intervention protocol") && page.includes("Target population"));
  assert.ok(page.includes(`href="${generic}?slug=${originalSlug}"`));
});

test("the reusable endpoint freezes one release and two outcome measures and rejects unpinned inputs", async () => {
  const [record, standard] = await Promise.all([request(`${generic}?slug=${multiSlug}`), request(`${generic}?slug=${originalSlug}`)]);
  const { protocol, predictions } = record;
  assert.equal(record.program, "general");
  assert.equal(protocol.models.length, 1);
  assert.deepEqual(protocol.outcomes.map(({ slug }) => slug), ["rent-burden", "recent-housing-stock"]);
  assert.deepEqual(predictions[0].forecasts[0], standard.predictions[0].forecasts[0]);
  for (const [index, { outcome, forecasts }] of predictions.entries()) {
    const expected = protocol.outcomes[index];
    const anchor = await request(`/api/knowledge/dataset-evidence/${expected.anchorEvidenceId}`);
    assert.equal(outcome, expected.slug);
    assert.deepEqual(expected.target, anchor.target);
    assert.equal(expected.transformation.version, anchor.transformation.version);
    assert.equal(expected.rowKey, anchor.observation.rowKey);
    assert.equal(forecasts[0].release.id, protocol.models[0].release.id);
    assert.ok(Number.isFinite(forecasts[0].forecastMean));
  }
  const { population, geography, intervention, comparisonCondition, timeHorizon, scenario, scoring, anchorEvidenceIds } = protocol;
  const input = {
    slug: `protocol-test-${randomUUID()}`, population, geography, intervention, comparisonCondition, timeHorizon, scenario, scoring,
    anchorEvidenceIds, releases: protocol.models.map(({ release }) => release),
    outcomes: protocol.outcomes.map(({ slug, anchorEvidenceId, measure, collectionPeriod, sourceUrl }) =>
      ({ slug, anchorEvidenceId, measure, collectionPeriod, sourceUrl })),
  };
  await request(generic, { body: input, status: 401, authorized: false });
  await request(generic, { body: { ...input, releases: [{ ...input.releases[0], snapshotSha256: "0".repeat(64) }] }, status: 422 });
  await request(generic, { body: { ...input, scoring: "observed-minus-forecast-v1" }, status: 400 });
  await request(generic, { body: { ...input, timeHorizon: { start: "2020-01-01", end: "2020-12-31" } }, status: 422 });
  const known = await request("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
  await request(generic, { body: { ...input, outcomes: [input.outcomes[0], {
    ...input.outcomes[1], sourceUrl: known.snapshot.outcome.dataset.sourceUrl,
  }] }, status: 422 });
  await request(generic, { body: { ...input, supersedesSlug: multiSlug, outcomes: [{
    ...input.outcomes[0], anchorEvidenceId: randomUUID(),
  }, input.outcomes[1]] }, status: 422 });
  await request(generic, { body: { ...input, supersedesSlug: multiSlug, outcomes: [{
    ...input.outcomes[0], collectionPeriod: "Different measurement period",
  }, input.outcomes[1]] }, status: 422 });
  const { forecasts } = await request(adu);
  const { registrations } = await request(generic);
  assert.ok(forecasts.every(({ slug }) => slug !== multiSlug));
  assert.ok(registrations.some(({ slug }) => slug === multiSlug));
  assert.deepEqual(await request(`${generic}?slug=${multiSlug}`), record);
});
