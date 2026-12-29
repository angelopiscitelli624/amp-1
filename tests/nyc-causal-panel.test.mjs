import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { prepareNycCausalPanel } from "../scripts/prepare-nyc-causal-panel.mjs";
import { causalFingerprint } from "../src/knowledge/causal-fingerprint.mjs";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const caseSlug = "nyc-congestion-pricing";
const endpoint = "causal-evaluations";
const replayPath = "inference/comparison/replay";
const metros = ["nyc", "donor-a", "donor-b", "donor-c", "donor-d", "donor-e"];
const weekMs = 7 * 86_400_000;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≈ ${expected}`);
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function request(path, { body, query, status = 200 } = {}) {
  const url = new URL(`/api/knowledge/${path}`, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...(body && {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source: "NYC synthetic speed causal evaluation verification", rationale: "Exercise the immutable protocol and estimator using known outcomes.", ...body }),
  }) });
  const payload = await response.json();
  assert.equal(response.status, status, JSON.stringify(payload));
  return payload;
}

const calendar = { trainingStart: "2024-05-06", holdoutStart: "2024-09-02", anticipationStart: "2024-11-11",
  postStart: "2025-01-06", endExclusive: "2025-04-28", excludedWeekdays: [{ date: "2025-01-20", reason: "Fixture holiday" }] };
const protocol = {
  treated: "nyc",
  donors: [...metros.slice(1).map((metro) => ({ metro, eligibility: "included", rationale: "Synthetic unexposed metro.",
    source: "Fixture exposure register" })), { metro: "nearby", eligibility: "excluded", rationale: "Synthetic possible spillover.", source: "Fixture exposure register" }],
  calendar, inventoryReference: "Synthetic fixed weekday peak speed crosswalk",
  segments: metros.flatMap((metro) => [1, 3].map((lengthMiles) => ({ id: `${metro}-${lengthMiles}`, metro, lengthMiles,
    roadClass: "Synthetic arterial", crosswalkRef: `fixture/map/${metro}` }))),
  gates: { minSlotCoverage: 0.9, maxHoldoutRmspe: 0.8, maxTimePlacebo: 0.7, maxDonorSensitivity: 0.4, unitRidge: 0.1, timeRidge: 0.1 },
  estimand: { population: "Monitored in-zone fixture arterials, 7–9 a.m. weekdays", intervention: "Synthetic January 2025 launch",
    comparison: "Synthetic non-NYC downtown metros in the absence of the launch" },
};

const assumptions = Object.fromEntries(["comparability", "exposure", "interference", "confounding"]
  .map((key) => [key, { status: "supported", rationale: `Synthetic design review of ${key}.` }]));

function evidenceFor({ effect = 2, breakPreFit = false, breakCoverage = false } = {}) {
  const start = Date.parse(calendar.trainingStart);
  const length = (Date.parse(calendar.endExclusive) - start) / weekMs;
  return { evidenceKind: "fixture",
    sources: ["speed", "crosswalk", "implementation", "concurrent-events"].map((role) => ({
      role, vintage: "fixture-1", reference: `fixture/${role}`,
      sha256: digest(`${role}:${effect}:${breakPreFit}:${breakCoverage}`),
    })),
    rows: protocol.segments.map(({ id, metro, lengthMiles }) => ({
      segmentId: id,
      weekly: Array.from({ length }, (_, index) => {
        const week = new Date(start + index * weekMs).toISOString().slice(0, 10);
        const post = week >= calendar.postStart;
        const preFitBreak = breakPreFit && week >= calendar.holdoutStart && week < calendar.anticipationStart;
        const shift = metro === "nyc" ? post ? effect : preFitBreak ? 4 : 0 : 0;
        if (breakCoverage && id === "nyc-1" && week === calendar.postStart) return { observedSlots: 0, meanMph: null };
        const metroLevel = metros.indexOf(metro);
        const common = 14 + index % 7 / 4 + (post ? 1 : 0);
        return { observedSlots: week === "2025-01-20" ? 96 : 120,
          meanMph: common + metroLevel + shift + (lengthMiles === 1 ? -3 : 1) };
      }),
    })),
  };
}

function register(suffix, evidenceKind = "fixture") {
  return request(endpoint, { status: 201, body: { action: "register-speed-protocol", slug: `speed-design-${suffix}`,
    caseSlug, evidenceKind, protocol } });
}

function publish(design, suffix, evidence, options = {}) {
  return request(endpoint, { status: options.status ?? 201, body: { action: "evaluate-speed-panel", slug: `speed-assessment-${suffix}`,
    protocolSlug: design.slug, protocolSha256: design.snapshot.protocolSha256, evidence,
    identificationAssumptions: options.assumptions ?? assumptions, interpretation: "Synthetic analysis of a known effect.",
    ...(options.supersedesSlug && { supersedesSlug: options.supersedesSlug }),
  } });
}

async function replay(record) {
  // The comparison replay route checks the recorded input shape and takes no write metadata.
  const response = await fetch(new URL(`/api/knowledge/${replayPath}`, base), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(record.comparisonInputs),
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const reproduced = await response.json();
  assert.equal(reproduced.matches, true);
  assert.deepEqual(reproduced.snapshot, record.snapshot);
}

test("NYC's speed assessment replays a qualifying panel and preserves the first result after correction", async () => {
  const suffix = randomUUID().slice(0, 8);
  const design = await register(suffix);
  const record = await publish(design, suffix, evidenceFor());
  const { result } = record.snapshot;
  assert.equal(result.identification, "conditional");
  near(result.effect.estimate, 2);
  assert.equal(result.effect.unit, "mph");
  near(result.diagnostics.holdoutRmspe, 0);
  assert.equal(result.diagnostics.timePlacebos.length, 2);
  result.diagnostics.timePlacebos.forEach(({ estimate }) => near(estimate, 0));
  near(result.diagnostics.donors.reduce((sum, { weight }) => sum + weight, 0), 1);
  near(result.diagnostics.preWeeks.reduce((sum, { weight }) => sum + weight, 0), 1);
  assert.equal(result.diagnostics.comparablePlacebos, 5);
  near(result.diagnostics.placeboRank, 1 / 6);
  near(result.diagnostics.placeboResolution, 1 / 6);
  near(result.uncertainty.sensitivityRange.lower, 2);
  near(result.uncertainty.sensitivityRange.upper, 2);
  assert.equal(result.uncertainty.interval95, null);
  assert.ok(result.anticipation.length > 0);
  assert.equal(result.diagnostics.counterfactual.filter(({ week }) => week >= calendar.postStart).length, 16);
  await replay(record);
  await publish(design, `${suffix}-duplicate`, evidenceFor(), { status: 409 });

  const revised = await publish(design, `${suffix}-correction`, evidenceFor({ effect: 2.25 }), { supersedesSlug: record.slug });
  near(revised.snapshot.result.effect.estimate, 2.25);
  assert.equal(revised.supersedesId, record.id);
  const original = await request(endpoint, { query: { slug: record.slug, caseSlug } });
  assert.deepEqual(original.snapshot, record.snapshot);
  await replay(original);
  await replay(revised);
  const { evaluations } = await request(endpoint, { query: { caseSlug } });
  assert.ok(!evaluations.some(({ id }) => id === record.id || id === revised.id));
  await request(endpoint, { query: { slug: record.slug, caseSlug: "different-case" }, status: 404 });

  for (const field of ["protocolSha256", "panelSha256"]) {
    const response = await fetch(new URL(`/api/knowledge/${replayPath}`, base), { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...record.comparisonInputs, [field]: "0".repeat(64) }) });
    assert.equal(response.status, 422, await response.text());
  }
});

test("NYC's speed assessment withholds effects for poor fit, missing coverage, or limited review and replays each decision", async () => {
  const suffix = randomUUID().slice(0, 8);
  for (const [name, evidence, needsReview, diagnostic] of [
    ["fit", evidenceFor({ breakPreFit: true }), false, /Held-out pre-period fit/],
    ["coverage", evidenceFor({ breakCoverage: true }), false, /coverage below threshold/],
    ["review", evidenceFor(), true, /Unresolved review: Spillovers/],
  ]) {
    const id = `${suffix}-${name}`;
    const design = await register(id);
    const reviewed = !needsReview ? assumptions :
      { ...assumptions, interference: { status: "limited", rationale: "Unresolved rerouting in synthetic data." } };
    const record = await publish(design, id, evidence, { assumptions: reviewed });
    const { result } = record.snapshot;
    assert.equal(result.identification, "uncertain");
    assert.equal(result.effect, null);
    assert.match(result.failures.join(" "), diagnostic);
    assert.equal(result.uncertainty.interval95, null);
    await replay(record);
  }
  const unapproved = await register(`${suffix}-observed`, "observed");
  const panel = { ...evidenceFor(), evidenceKind: "observed" };
  const denial = await publish(unapproved, `${suffix}-unapproved`, panel, { status: 422 });
  assert.match(denial.error, /permission to retain and publish/);
});

test("NYC observed registration enforces its launch dates while other scopes can set their own", async () => {
  const suffix = randomUUID().slice(0, 8);
  const body = { action: "register-speed-protocol", slug: `speed-design-boundary-${suffix}`,
    caseSlug, evidenceKind: "observed", protocol };
  const differentMetro = { ...protocol, treated: "other-metro",
    segments: protocol.segments.map((segment) => segment.metro === "nyc" ? { ...segment, metro: "other-metro" } : segment) };
  const differentPost = { ...calendar, postStart: "2025-01-13" };
  for (const invalid of [
    differentMetro,
    { ...protocol, calendar: { ...calendar, anticipationStart: "2024-11-18" } },
    { ...protocol, calendar: differentPost },
    { ...protocol, calendar: { ...calendar, endExclusive: "2025-05-05" } },
  ]) {
    const rejected = await request(endpoint, { body: { ...body, protocol: invalid }, status: 422 });
    assert.match(rejected.error, /NYC launch design/);
    await request(endpoint, { query: { protocolSlug: body.slug }, status: 404 });
  }
  const nyc = await request(endpoint, { body, status: 201 });
  assert.deepEqual(nyc.snapshot.protocol.calendar, calendar);
  assert.deepEqual(await request(endpoint, { query: { protocolSlug: nyc.slug } }), nyc);

  const other = await request(endpoint, { status: 201, body: { ...body, slug: `${body.slug}-other`, caseSlug: `other-case-${suffix}`,
    protocol: { ...differentMetro, calendar: differentPost } } });
  assert.equal(other.snapshot.protocol.treated, "other-metro");
  assert.deepEqual(other.snapshot.protocol.calendar, differentPost);
  const fixture = await request(endpoint, { status: 201, body: { ...body, slug: `${body.slug}-fixture`, evidenceKind: "fixture",
    protocol: { ...protocol, calendar: differentPost } } });
  assert.equal(fixture.evidenceKind, "fixture");
  await publish(fixture, `${suffix}-wrong-kind`, { ...evidenceFor(), evidenceKind: "observed" }, { status: 422 });
});

test("five-minute intake preserves fixed coverage, publishes fixture aggregates, and replays corrections", async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const design = await register(suffix);
  const dir = await mkdtemp(join(".amp-dev", "nyc-intake-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const extract = join(dir, "speeds.ndjson");
  const crosswalkPath = join(dir, "crosswalk.json");
  const crosswalk = protocol.segments.map(({ id, metro, lengthMiles }) => ({
    segmentId: id, timeZone: metro === "donor-a" ? "America/Los_Angeles" : "America/New_York",
    direction: lengthMiles === 1 ? "N" : "S",
    aliases: ["first", "second"].map((networkVintage) => ({ networkVintage, tmc: metro })),
  }));
  const crosswalkText = JSON.stringify(crosswalk);
  await writeFile(crosswalkPath, crosswalkText);
  const config = {
    design,
    assessment: { slug: `speed-intake-${suffix}`, source: "Synthetic export", rationale: "Verify observed slots and pinned replay.",
      interpretation: "Synthetic known effect.", identificationAssumptions: assumptions },
    sources: Object.fromEntries(["speed", "crosswalk", "implementation", "concurrent-events"].map((role) => [
      role, { reference: `fixture/${role}`, scope: "Synthetic passenger-vehicle launch panel", vintage: "fixture-1", sha256: digest(role) },
    ])),
  };
  await assert.rejects(prepareNycCausalPanel({ ...config, design: { ...design, evidenceKind: "observed" } }, extract, crosswalkPath),
    /publication approval/);
  await assert.rejects(prepareNycCausalPanel({ ...config, retentionApproval: { reference: "fixture" } }, extract, crosswalkPath),
    /cannot carry observed approval/);
  const editedDesign = structuredClone(design);
  editedDesign.snapshot.protocol.gates.minSlotCoverage = 0.8;
  await assert.rejects(prepareNycCausalPanel({ ...config, design: editedDesign }, extract, crosswalkPath), /fingerprint/);
  await writeFile(extract, JSON.stringify({ direction: "S", tmc: "unknown", networkVintage: "first", vehicleClass: "passenger" }));
  await assert.rejects(prepareNycCausalPanel(config, extract, crosswalkPath), /Unmapped directed TMC/);

  const exportRows = [];
  const fixtures = evidenceFor().rows;
  for (const [index, mapping] of crosswalk.entries()) {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: mapping.timeZone, hour: "numeric", hourCycle: "h23" });
    for (const [week, cell] of fixtures[index].weekly.entries()) {
      for (let day = 0; day < 5; day++) {
        const midnight = Date.parse(calendar.trainingStart) + week * weekMs + day * 86_400_000;
        const date = new Date(midnight).toISOString().slice(0, 10);
        if (calendar.excludedWeekdays.some((exclusion) => exclusion.date === date)) continue;
        const start = [11, 12, 14, 15].map((hour) => midnight + hour * 3_600_000)
          .find((instant) => formatter.format(instant) === "07");
        assert.ok(start);
        for (let slot = 0; slot < 24; slot++) {
          exportRows.push({ networkVintage: date < "2025-01-01" ? "first" : "second", tmc: mapping.aliases[0].tmc,
            direction: mapping.direction, vehicleClass: "passenger",
            timestamp: new Date(start + slot * 300_000).toISOString().replace(".000Z", "Z"), speedMph: cell.meanMph });
        }
      }
    }
  }
  const first = exportRows[0];
  const inputs = [...exportRows, { ...first, networkVintage: "second" }, { ...first, speedMph: 101 },
    { ...first, speedMph: null }, { ...first, timestamp: "2025-01-20T12:00:00Z", speedMph: 88 },
    { ...first, timestamp: "2025-01-05T12:00:00Z", speedMph: 88 }, { ...first, timestamp: "2025-01-06T14:00:00Z", speedMph: 88 }];
  const ndjson = (rows) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  // Check observed payload preparation locally without submitting synthetic evidence as observed.
  const observedDesign = { ...design, evidenceKind: "observed", snapshot: { ...design.snapshot } };
  observedDesign.snapshot.protocolSha256 = causalFingerprint({
    method: observedDesign.snapshot.method, caseSlug, evidenceKind: "observed", protocol: design.snapshot.protocol,
  });
  const observedConfig = { ...config, design: observedDesign, retentionApproval: {
    reference: "fixture/approval", coverageReference: "fixture/coverage",
  } };
  await writeFile(extract, ndjson([first]));
  await assert.rejects(prepareNycCausalPanel(observedConfig, extract, crosswalkPath), /original licensed speed export SHA-256/);
  const upstreamSha256 = digest("original export fixture");
  const observed = await prepareNycCausalPanel({ ...observedConfig, sources: {
    ...config.sources, speed: { ...config.sources.speed, upstreamSha256 },
  } }, extract, crosswalkPath);
  assert.equal(observed.coverage.sources.find(({ role }) => role === "speed").upstreamSha256, upstreamSha256);
  assert.deepEqual(observed.submission.evidence.retentionApproval, {
    reference: "fixture/approval", coverageReference: `fixture/coverage (SHA-256: ${digest(observed.coverageText)})`,
  });

  const originalText = ndjson(inputs);
  await writeFile(extract, originalText);
  const prepared = await prepareNycCausalPanel(config, extract, crosswalkPath);
  assert.deepEqual(await prepareNycCausalPanel(config, extract, crosswalkPath), prepared);
  assert.deepEqual(prepared.submission.evidence.rows, fixtures);
  assert.deepEqual(prepared.coverage.counts, {
    rows: inputs.length, outsideWindow: 3, duplicateRows: 1, conflictingSlots: 0, invalidRows: 1, missingRows: 1,
  });
  assert.deepEqual(prepared.coverage.belowThreshold, []);
  assert.ok(prepared.coverage.summaries.every(({ missingSlots }) => missingSlots === 0));
  assert.equal(prepared.submission.evidence.sources.find(({ role }) => role === "speed").sha256, digest(originalText));
  assert.equal(prepared.submission.evidence.sources.find(({ role }) => role === "crosswalk").sha256, digest(crosswalkText));
  assert.ok(!JSON.stringify(prepared.submission).includes(first.timestamp));
  const record = await request(endpoint, { body: prepared.submission, status: 201 });
  near(record.snapshot.result.effect.estimate, 2);
  await replay(record);

  const conflicts = exportRows.filter(({ tmc, direction, timestamp }) => tmc === "nyc" && direction === "N" &&
    timestamp.startsWith("2025-01-06")).map((row) => ({ ...row, speedMph: row.speedMph + 1 }));
  assert.equal(conflicts.length, 24);
  await writeFile(extract, ndjson([...inputs, ...conflicts]));
  const corrected = await prepareNycCausalPanel({ ...config, assessment: {
    ...config.assessment, slug: `${record.slug}-correction`, supersedesSlug: record.slug,
  } }, extract, crosswalkPath);
  assert.equal(corrected.coverage.counts.conflictingSlots, 24);
  assert.deepEqual(corrected.coverage.belowThreshold, [{ segmentId: "nyc-1", metro: "nyc", week: "2025-01-06",
    period: "post", expectedSlots: 120, observedSlots: 96, coverage: 0.8 }]);
  assert.equal(corrected.coverage.summaries.find(({ metro, period }) => metro === "nyc" && period === "post").missingSlots, 24);
  const correction = await request(endpoint, { body: corrected.submission, status: 201 });
  assert.equal(correction.supersedesId, record.id);
  assert.equal(correction.snapshot.result.identification, "uncertain");
  assert.equal(correction.snapshot.result.effect, null);
  assert.equal(correction.snapshot.protocolSha256, record.snapshot.protocolSha256);
  assert.notEqual(correction.snapshot.panelSha256, record.snapshot.panelSha256);
  const archived = await request(endpoint, { query: { slug: record.slug, caseSlug } });
  assert.deepEqual(archived.snapshot, record.snapshot);
  await replay(archived);
  await replay(correction);
  const { evaluations } = await request(endpoint, { query: { caseSlug } });
  assert.ok(!evaluations.some(({ id }) => [record.id, correction.id].includes(id)));
});
