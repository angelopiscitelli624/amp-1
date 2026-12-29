import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkFractionStudyCutoff } from "../scripts/check-fraction-study-cutoff.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/fraction-study-timing.json", import.meta.url), "utf8"));
const attested = JSON.parse(await readFile(new URL("./fixtures/fraction-study-attestation.json", import.meta.url), "utf8"));

test("uses the latest input and earliest delayed outcome for an inclusive/exclusive cutoff range", () => {
  const report = checkFractionStudyCutoff(fixture);
  assert.deepEqual(report, {
    status: "valid-cutoff-range", studyTimeZone: "America/New_York", fittingCount: 2, evaluationCount: 2,
    latestInputDate: "2025-11-05", earliestDelayedDate: "2025-11-10",
    cutoffRange: { startInclusive: "2025-11-05", endExclusive: "2025-11-10" }, issues: [],
  });
  const oneDay = structuredClone(fixture);
  oneDay.fitting[1].availableDate = "2025-11-09";
  assert.deepEqual(checkFractionStudyCutoff(oneDay).cutoffRange,
    { startInclusive: "2025-11-09", endExclusive: "2025-11-10" });
});

test("reports no cutoff for overlapping windows or an input available on the outcome date", () => {
  const overlap = structuredClone(fixture);
  overlap.evaluation[0].predictorsAvailableDate = "2025-11-11";
  for (const input of [overlap, {
    ...fixture, fitting: [{ studyKey: "fit-a", availableDate: "2025-11-10" }],
  }]) {
    const report = checkFractionStudyCutoff(input);
    assert.equal(report.status, "no-valid-cutoff");
    assert.ok(report.latestInputDate >= report.earliestDelayedDate);
    assert.equal(report.cutoffRange, null);
    assert.match(report.issues[0], /on or after the earliest delayed outcome/);
  }
});

test("rejects missing and invalid dates rather than dropping timing records", () => {
  const missing = structuredClone(fixture);
  delete missing.fitting[0].availableDate;
  missing.evaluation[0].baselineDate = "";
  missing.evaluation[0].predictorsAvailableDate = "2025-02-29";
  missing.evaluation[1].delayedDate = null;
  const report = checkFractionStudyCutoff(missing);
  assert.equal(report.status, "invalid-metadata");
  assert.equal(report.cutoffRange, null);
  assert.deepEqual(report.issues.map((issue) => issue.split(" requires")[0]), [
    "fitting[0].availableDate", "evaluation[0].baselineDate",
    "evaluation[0].predictorsAvailableDate", "evaluation[1].delayedDate",
  ]);
});

test("rejects repeated keys within either cohort or across cohorts without printing keys", () => {
  const repeated = structuredClone(fixture);
  repeated.fitting[1].studyKey = fixture.fitting[0].studyKey;
  repeated.evaluation[0].studyKey = fixture.fitting[0].studyKey;
  repeated.evaluation[1].studyKey = fixture.evaluation[0].studyKey;
  repeated.evaluation.push({ ...repeated.evaluation[1] });
  const report = checkFractionStudyCutoff(repeated);
  assert.equal(report.status, "invalid-metadata");
  assert.equal(report.cutoffRange, null);
  assert.equal(report.issues.length, 3);
  assert.match(report.issues[0], /fitting\[1\].*duplicates fitting\[0\]/);
  assert.match(report.issues[1], /evaluation\[0\].*duplicates fitting\[0\]/);
  assert.match(report.issues[2], /evaluation\[2\].*duplicates evaluation\[1\]/);
  assert.doesNotMatch(JSON.stringify(report), /fit-b|evaluation-b/);
});

test("rejects score-bearing rows and invalid cohort metadata", () => {
  const scoreBearing = structuredClone(fixture);
  scoreBearing.evaluation[0].score = 91876;
  const report = checkFractionStudyCutoff(scoreBearing);
  assert.equal(report.status, "invalid-metadata");
  assert.equal(report.cutoffRange, null);
  assert.doesNotMatch(JSON.stringify(report), /91876/);
  for (const overrides of [{ studyTimeZone: "invented-zone" }, { fitting: [] }, { evaluation: [] }]) {
    assert.equal(checkFractionStudyCutoff({ ...fixture, ...overrides }).status, "invalid-metadata");
  }
});

test("rejects inconsistent session dates", () => {
  const inconsistent = structuredClone(fixture);
  inconsistent.evaluation[0].baselineDate = "2025-11-13";
  const report = checkFractionStudyCutoff(inconsistent);
  assert.equal(report.status, "invalid-metadata");
  assert.match(report.issues[0], /before baseline/);
});

test("uses attested timing bounds and reports aggregate counts without the approved keys", () => {
  const report = checkFractionStudyCutoff(attested);
  assert.deepEqual(report, {
    status: "valid-cutoff-range", studyTimeZone: "America/New_York", fittingCount: 1, evaluationCount: 2,
    latestInputDate: "2025-10-12", earliestDelayedDate: "2025-11-03",
    cutoffRange: { startInclusive: "2025-10-12", endExclusive: "2025-11-03" }, issues: [],
    attestation: { reference: "synthetic-custodian-timing-v1", missingKeyCount: 0, duplicateKeyCount: 0, excludedForTimingCount: 1 },
  });
});

test("rejects overlapping attested windows and unresolved or inconsistent keys", () => {
  for (const latestInputDate of ["2025-11-03", "2025-11-04"]) {
    const report = checkFractionStudyCutoff({ ...attested, attestation: { ...attested.attestation, latestInputDate } });
    assert.equal(report.status, "no-valid-cutoff");
    assert.equal(report.cutoffRange, null);
  }
  for (const counts of [{ missingKeyCount: 1 }, { duplicateKeyCount: 1 }]) {
    const report = checkFractionStudyCutoff({ ...attested, attestation: { ...attested.attestation, ...counts } });
    assert.equal(report.status, "invalid-metadata");
    assert.match(report.issues[0], /Resolve missing or duplicate keys/);
  }
  for (const fields of [{ approvedOutcomeKeys: ["classroom-a", "classroom-a"] }, { missingKeyCount: undefined }, { score: 1 }]) {
    const report = checkFractionStudyCutoff({ ...attested, attestation: { ...attested.attestation, ...fields } });
    assert.equal(report.status, "invalid-metadata");
    assert.equal(report.cutoffRange, null);
  }
});
