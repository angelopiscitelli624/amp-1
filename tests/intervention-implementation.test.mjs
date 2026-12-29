import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const forecastSlug = "massachusetts-adu-implementation-verification";
const originalSlug = "first-year-rollout-context";
const correctionSlug = "first-year-rollout-context-clarified";
const adu = "/api/knowledge/adu-forecasts";
const endpoint = "/api/knowledge/intervention-forecasts/implementation";
const listPath = `${endpoint}?forecastSlug=${forecastSlug}`;

async function request(path, { body, status = 200, authorized = true } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorized && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ source: "Implementation integration test", rationale: "Verify report history.", ...body }),
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text;
}

test("ADU rollout records preserve the frozen plan, measured quantities, unknowns, and corrections", async () => {
  const [initial, exactCorrection, history, registration, replay, page] = await Promise.all([
    request(`${listPath}&reportSlug=${originalSlug}`), request(`${listPath}&reportSlug=${correctionSlug}`),
    request(listPath), request(`${adu}?slug=${forecastSlug}`),
    request("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay"),
    request(`/policy-lab/massachusetts-adu?forecast=${forecastSlug}`),
  ]);
  const original = initial.report;
  const correction = exactCorrection.report;
  const { protocol } = registration.snapshot;
  assert.equal(initial.forecastId, registration.id);
  assert.equal(exactCorrection.forecastId, registration.id);
  assert.equal(correction.supersedesId, original.id);
  assert.deepEqual(history.reports, registration.reports);
  assert.deepEqual(history.reports.filter(({ slug }) => [originalSlug, correctionSlug].includes(slug)), [original, correction]);
  const { planned, implementation, measurements, unknowns, deviations, coverageGaps, ...rest } = correction.snapshot;
  assert.equal(rest.kind, "historical-context");
  assert.equal(rest.version, 1);
  assert.equal(rest.periodStart, replay.snapshot.policy.effectiveDate);
  assert.ok(rest.periodEnd < protocol.timeHorizon.start);
  assert.equal(implementation, replay.snapshot.policy.implementation);
  assert.deepEqual(planned, {
    scenario: protocol.scenario, population: protocol.population, geography: protocol.geography, intervention: protocol.intervention,
    comparisonCondition: protocol.comparisonCondition, timeHorizon: protocol.timeHorizon,
  });
  assert.match(planned.scenario.assumptions, /1,600 net additional occupied ADUs/);
  assert.deepEqual(original.snapshot.planned, planned);
  assert.deepEqual(measurements.map(({ measure, value, sourceUrl }) => ({ measure, value, sourceUrl })),
    replay.snapshot.policy.reportedResults.map(({ label, value, sourceUrl }) => ({ measure: label, value, sourceUrl })));
  assert.equal(measurements[1].precision, "approximate");
  assert.notEqual(original.snapshot.measurements[1].coverage, measurements[1].coverage);
  assert.match(measurements[0].coverage, /217 communities/);
  assert.match(measurements[1].coverage, /235 officials responded/);
  assert.ok(unknowns.some(({ item }) => item === "Statewide net additional occupied ADUs"));
  assert.ok(unknowns.some(({ item }) => item === "Realized financing pressure"));
  assert.equal(deviations.find(({ assumption }) => assumption.includes("1,600")).status, "undetermined");
  assert.equal(deviations.find(({ assumption }) => assumption.includes("geography")).status, "confirmed");
  assert.deepEqual(coverageGaps.map(({ dimension }) => dimension), ["geography", "population", "time"]);
  assert.match(coverageGaps[0].excluded, /Boston/);
  for (const text of ["Planned", "Implemented", "Measured", "Still unknown", "Deviations", "Coverage gaps", "Historical context"]) {
    assert.ok(page.includes(text));
  }
  assert.ok(page.includes(`id="implementation-${originalSlug}"`));
  assert.ok(page.includes(`id="implementation-${correctionSlug}"`));
  assert.ok(page.includes(`href="#implementation-${originalSlug}"`));
  assert.ok(page.includes("Undetermined"));
});

test("the shared endpoint rejects replacement, conflicting corrections and untyped evidence", async () => {
  const { report: original } = await request(`${listPath}&reportSlug=${originalSlug}`);
  const { version, planned, ...report } = original.snapshot;
  assert.equal(version, 1);
  const baseInput = { ...report, forecastSlug, slug: originalSlug };
  await request(endpoint, { body: baseInput, status: 401, authorized: false });
  await request(endpoint, { body: baseInput, status: 409 });
  await request(endpoint, { body: { ...baseInput, slug: "alternate-correction-test", supersedesSlug: originalSlug }, status: 409 });
  await request(endpoint, { body: { ...baseInput, slug: "mismatched-kind-test", supersedesSlug: originalSlug,
    kind: "implementation" }, status: 422 });
  await request(endpoint, { body: { ...baseInput, planned }, status: 400 });
  await request(endpoint, { body: { ...baseInput, measurements: [{ ...report.measurements[0], value: "1,224" }] }, status: 400 });
  await request(endpoint, { body: { ...baseInput, deviations: [{ ...report.deviations[0], status: "unverified-text" }] }, status: 400 });
  await request(endpoint, { body: { ...baseInput, periodEnd: planned.timeHorizon.start }, status: 422 });
  await request(endpoint, { body: { ...baseInput, forecastSlug: "massachusetts-adu-protocol-multiple-outcomes",
    slug: "cross-forecast-correction-test", supersedesSlug: originalSlug }, status: 422 });
  await request(`${endpoint}?forecastSlug=massachusetts-adu-protocol-multiple-outcomes&reportSlug=${originalSlug}`, { status: 404 });
  assert.deepEqual((await request(`${listPath}&reportSlug=${originalSlug}`)).report, original);
});

test("the ADU endpoint accepts legacy reports and structured corrections on the same pinned forecast", async () => {
  const { snapshot } = await request(`${adu}?slug=${forecastSlug}`);
  const isolatedSlug = `adu-implementation-compat-${randomUUID()}`;
  const [first, second] = snapshot.forecasts;
  const registration = await request(adu, { status: 201, body: {
    action: "register", slug: isolatedSlug, outcomeYear: snapshot.outcome.year,
    firstReleaseId: first.release.id, secondReleaseId: second.release.id,
    anchorEvidenceIds: snapshot.anchorEvidence.map(({ id }) => id), scenario: snapshot.scenario,
  } });

  const legacySnapshot = { periodStart: "2025-02-02", periodEnd: "2025-02-28",
    sourceUrl: "https://example.org/fixture-rollout", implementation: "Legacy fixture rollout", deviations: "No deviation documented" };
  const legacy = { action: "implementation", forecastSlug: isolatedSlug, slug: "legacy-report", ...legacySnapshot };
  const foreignSlug = "massachusetts-adu-protocol-multiple-outcomes";
  assert.equal((await request(`/api/knowledge/intervention-forecasts?slug=${foreignSlug}`)).program, "general");
  const rejection = await request(adu, { status: 404, body: { ...legacy, forecastSlug: foreignSlug, slug: isolatedSlug } });
  assert.equal(rejection.error, "Prospective forecast registration was not found.");
  await request(`${endpoint}?forecastSlug=${foreignSlug}&reportSlug=${isolatedSlug}`, { status: 404 });
  await request(endpoint, { status: 400, body: { ...legacy, action: undefined } });

  const original = await request(adu, { status: 201, body: legacy });
  assert.deepEqual(original.snapshot, legacySnapshot);
  assert.equal(original.supersedesId, undefined);
  await request(adu, { status: 422, body: { ...legacy, slug: "legacy-correction", supersedesSlug: original.slug } });
  const correction = await request(adu, { status: 201, body: {
    ...legacy, kind: "implementation", slug: "structured-correction", supersedesSlug: original.slug,
    deviations: [], measurements: [], unknowns: [], coverageGaps: [],
  } });
  assert.equal(correction.supersedesId, original.id);
  assert.equal(correction.snapshot.version, 1);
  assert.deepEqual(correction.snapshot.planned.scenario, registration.snapshot.protocol.scenario);
  const [archived, corrected, forecast] = await Promise.all([
    request(`${endpoint}?forecastSlug=${isolatedSlug}&reportSlug=${original.slug}`),
    request(`${endpoint}?forecastSlug=${isolatedSlug}&reportSlug=${correction.slug}`),
    request(`${adu}?slug=${isolatedSlug}`),
  ]);
  assert.deepEqual(archived, { forecastId: registration.id, report: original });
  assert.deepEqual(corrected, { forecastId: registration.id, report: correction });
  assert.deepEqual(forecast.reports, [original, correction]);
  assert.deepEqual(forecast.snapshot, registration.snapshot);
});
