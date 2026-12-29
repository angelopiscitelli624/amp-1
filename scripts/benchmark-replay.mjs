import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism, cpus, totalmem } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { prepareReplayBudgetFixtures } from "../tests/fixtures/replay-budget-fixtures.mjs";
import { startReplayTestApp } from "../tests/fixtures/replay-test-app.mjs";

const [mode, reportPath] = process.argv.slice(2);
assert.ok((mode === "record" || mode === "verify") && reportPath, "Use benchmark-replay.mjs record|verify <baseline-fixture-file>.");
for (const name of ["KNOWLEDGE_DATABASE_URL", "KNOWLEDGE_WRITE_DATABASE_URL"]) {
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env[name]).hostname),
    `${name} must point to the disposable local fixture database.`);
}

const { app, baseUrl, stop } = await startReplayTestApp({
  execArgv: ["--import", new URL("replay-benchmark-probe.mjs", import.meta.url).href],
});

try {
  const base = new URL("/api/knowledge/", baseUrl);
  async function call({ path, input }) {
    const started = performance.now();
    const response = await fetch(new URL(path, base), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    return { status: response.status, text, ms: performance.now() - started };
  }
  async function probe(command) {
    const result = once(app, "message", { signal: AbortSignal.timeout(5_000) });
    app.send(command);
    const [metrics] = await result;
    return metrics;
  }
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  const fixtures = mode === "record"
    ? await prepareReplayBudgetFixtures(base, process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim())
    : JSON.parse(await readFile(reportPath, "utf8"));
  for (const fixture of fixtures) {
    const result = await call(fixture);
    assert.equal(result.status, 200, result.text);
    if (fixture.expected) assert.deepEqual(JSON.parse(result.text), fixture.expected);
    if (mode === "verify") assert.equal(digest(result.text), fixture.sha256, fixture.name);
    fixture.sha256 = digest(result.text);
    delete fixture.expected;
  }
  if (mode === "record") await writeFile(reportPath, JSON.stringify(fixtures, null, 2) + "\n");
  console.log(JSON.stringify({
    mode, node: process.version, platform: process.platform, cpu: cpus()[0].model, logicalCpus: availableParallelism(),
    memoryMiB: Math.round(totalmem() / 2 ** 20),
    fixtures: fixtures.map(({ name, input, sha256 }) => ({ name, bodyBytes: Buffer.byteLength(JSON.stringify(input)), sha256 })),
  }));
  const percentile = (times, level) => Math.round(times.toSorted((a, b) => a - b)[Math.ceil(times.length * level) - 1]);
  const jobs = Array.from({ length: 8 }, (_, round) => fixtures.map((_, index) => fixtures[(round + index) % fixtures.length])).flat();
  for (const concurrency of [1, 2, 4, 8]) {
    await probe("start");
    const started = performance.now();
    const results = [];
    for (let index = 0; index < jobs.length; index += concurrency) {
      results.push(...await Promise.all(jobs.slice(index, index + concurrency).map(async (fixture) => {
        const result = await call(fixture);
        const saturated = result.status === 503 && JSON.parse(result.text).code === "replay-capacity";
        assert.ok(result.status === 200 || (mode === "record" && result.status === 503) || saturated, result.text);
        if (result.status === 200) assert.equal(digest(result.text), fixture.sha256);
        return { name: fixture.name, status: result.status, saturated, ms: result.ms };
      })));
    }
    const duration = performance.now() - started;
    await wait(25);
    const metrics = await probe("sample");
    const completed = results.filter(({ status }) => status === 200);
    const rejected = results.filter((result) => result.saturated);
    console.log(JSON.stringify({
      concurrency, succeeded: completed.length, saturated: rejected.length,
      ...(rejected.length && { saturatedP95Ms: percentile(rejected.map(({ ms }) => ms), 0.95) }),
      otherFailures: results.filter((result) => result.status !== 200 && !result.saturated).length,
      succeededPerSecond: Number((completed.length * 1000 / duration).toFixed(2)), ...metrics,
      latencyMs: Object.fromEntries(fixtures.flatMap(({ name }) => {
        const times = completed.filter((result) => result.name === name).map(({ ms }) => ms);
        return times.length ? [[name, { samples: times.length, p50: percentile(times, 0.5), p95: percentile(times, 0.95) }]] : [];
      })),
    }));
  }
  const final = await call(fixtures[0]);
  assert.equal(final.status, 200, final.text);
  assert.equal(digest(final.text), fixtures[0].sha256);
} finally {
  await stop();
}
