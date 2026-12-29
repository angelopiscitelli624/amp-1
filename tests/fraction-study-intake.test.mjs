import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { checkFractionStudyIntake } from "../scripts/check-fraction-study-intake.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/fraction-study-intake.json", import.meta.url), "utf8"));

test("complete score-free metadata for the frozen study is ready", () => {
  assert.deepEqual(checkFractionStudyIntake(fixture), { status: "ready", issues: [] });
});

test("missing or unusable form mappings leave intake pending", () => {
  const { fluency, transfer } = fixture.formMap;
  for (const formMap of [
    {},
    { fluency },
    { fluency, transfer: { ...transfer, scoringVersion: undefined } },
    { fluency, transfer: { ...transfer, field: "unknown-field" } },
    { fluency, transfer: { ...transfer, formVersion: fluency.formVersion } },
  ]) {
    const report = checkFractionStudyIntake({ ...fixture, formMap });
    assert.equal(report.status, "pending");
    assert.ok(report.issues.some((issue) => /assessment|scoring versions/.test(issue)));
  }
});

test("intake stays pending until retaining and publishing exact replay inputs are both authorized", () => {
  for (const archivePermission of [
    undefined,
    {},
    { ...fixture.archivePermission, reference: undefined },
    { ...fixture.archivePermission, retainInputs: undefined },
    { ...fixture.archivePermission, publishReplayInputs: false },
    { ...fixture.archivePermission, publishReplayInputs: "pending" },
  ]) {
    const report = checkFractionStudyIntake({ ...fixture, archivePermission });
    assert.equal(report.status, "pending");
    assert.match(report.issues[0], /retain the exact inputs and expose them through public replay/);
  }
});

test("preflight checks the frozen timing and ordered cohort using the registration rules", () => {
  for (const [change, expected] of [
    [{ forecastCutoff: "2025-11-03" }, /within the score-free cutoff range/],
    [{ outcomeKeys: ["classroom-b", "classroom-a"] }, /approved order/],
    [{ outcomeKeys: ["classroom-a", "classroom-c"] }, /approved order/],
    [{ timing: { ...fixture.frozenRegistration.timing, fittingCount: 2 } }, /match the frozen registration/],
  ]) {
    const report = checkFractionStudyIntake({ ...fixture, frozenRegistration: { ...fixture.frozenRegistration, ...change } });
    assert.equal(report.status, "invalid-metadata");
    assert.match(report.issues[0], expected);
  }
});

test("preflight rejects score fields without exposing their contents", () => {
  for (const input of [
    { ...fixture, rows: [{ score: 91876 }] },
    { ...fixture, formMap: { ...fixture.formMap, transfer: { ...fixture.formMap.transfer, score: 91876 } } },
    { ...fixture, timing: { ...fixture.timing, attestation: { ...fixture.timing.attestation, score: 91876 } } },
  ]) {
    const report = checkFractionStudyIntake(input);
    assert.equal(report.status, "invalid-metadata");
    assert.doesNotMatch(JSON.stringify(report), /91876/);
  }
});
