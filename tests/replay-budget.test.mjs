import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { executionReplayPath, prepareReplayBudgetFixtures } from "./fixtures/replay-budget-fixtures.mjs";
import { startReplayTestApp } from "./fixtures/replay-test-app.mjs";

const base = new URL(process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
const directory = process.env.KNOWLEDGE_TEST_DATABASE_DIRECTORY ?? ".amp-dev";
const dbSetting = async (file) => (await readFile(join(directory, file), "utf8")).trim();

function openChunked(url) {
  let request;
  const result = new Promise((resolve) => {
    request = httpRequest(url, { method: "POST", agent: false, headers: {
      "Content-Type": "application/json", "Transfer-Encoding": "chunked",
    } }, (response) => {
      response.setEncoding("utf8");
      let text = "";
      response.on("data", (part) => { text += part; });
      response.once("end", () => resolve({ status: response.statusCode, text }));
      response.once("error", (error) => resolve({ error }));
    });
    request.once("error", (error) => resolve({ error }));
    request.setTimeout(10_000, () => request.destroy(new Error("Test connection timed out.")));
  });
  return { request, result };
}

test("execution replay budgets bound bytes and refits and recover after saturation, errors, timeouts and aborts",
  { timeout: 60_000 }, async (t) => {
    const database = process.env.KNOWLEDGE_DATABASE_URL ?? await dbSetting("knowledge-database-url");
    const writer = process.env.KNOWLEDGE_WRITE_DATABASE_URL ?? await dbSetting("knowledge-write-database-url");
    for (const url of [base, new URL(database), new URL(writer)]) {
      assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Use a disposable loopback database and app.");
    }
    const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? await dbSetting("knowledge-write-token");
    const [adu, composed, library, libraryRefits] = await prepareReplayBudgetFixtures(base, token);
    const records = [];
    const bodyLimit = 32_768;
    const { baseUrl, stop } = await startReplayTestApp({ env: {
      KNOWLEDGE_DATABASE_URL: database, KNOWLEDGE_WRITE_DATABASE_URL: writer,
      KNOWLEDGE_REPLAY_CONCURRENCY: "1", KNOWLEDGE_REPLAY_MAX_BODY_BYTES: String(bodyLimit),
      KNOWLEDGE_REPLAY_BODY_TIMEOUT_MS: "2000", KNOWLEDGE_REPLAY_MAX_POISSON_FITS: "3",
      KNOWLEDGE_REPLAY_MAX_COMPOSED_POISSON_FITS: "3",
    }, onLog(line) {
      if (line.startsWith('{"event":"execution-replay"')) records.push(JSON.parse(line));
    } });
    t.after(stop);
    const endpoint = (path) => new URL(`/api/knowledge/${path}`, baseUrl);
    async function post(path, body) {
      const response = await fetch(endpoint(path), { method: "POST", headers: { "Content-Type": "application/json" }, body,
        signal: AbortSignal.timeout(10_000) });
      return { status: response.status, retryAfter: response.headers.get("retry-after"), value: await response.json() };
    }
    async function unchanged(fixture) {
      const result = await post(fixture.path, JSON.stringify(fixture.input));
      assert.equal(result.status, 200);
      assert.deepEqual(result.value, fixture.expected);
    }
    await unchanged(adu);
    await unchanged(library);
    for (const fixture of [composed, libraryRefits]) {
      const rejected = await post(fixture.path, JSON.stringify(fixture.input));
      assert.equal(rejected.status, 422);
      assert.equal(rejected.value.code, "replay-work-budget");
      assert.match(rejected.value.error, /4 Poisson fits and allows 3/);
    }
    const wrongPin = structuredClone(adu.input);
    wrongPin.release.snapshotSha256 = "0".repeat(64);
    const invalid = await post(adu.path, JSON.stringify(wrongPin));
    assert.equal(invalid.status, 422);
    assert.match(invalid.value.error, /fingerprint/i);

    const body = JSON.stringify(adu.input);
    const padding = " ".repeat(bodyLimit - Buffer.byteLength(body));
    assert.equal((await post(adu.path, body + padding)).status, 200);
    const oversized = await post(adu.path, body + padding + " ");
    assert.equal(oversized.status, 413);
    assert.equal(oversized.value.code, "replay-body-size");
    const chunked = openChunked(endpoint(adu.path));
    chunked.request.write(body);
    chunked.request.end(padding + " ");
    const oversizedStream = await chunked.result;
    assert.equal(oversizedStream.status, 413, String(oversizedStream.error));
    assert.equal(JSON.parse(oversizedStream.text).code, "replay-body-size");

    async function occupied(prefix) {
      const held = openChunked(endpoint(adu.path));
      held.request.write(prefix);
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const busy = await post(adu.path, "{");
        if (busy.status === 503) {
          assert.equal(busy.value.code, "replay-capacity");
          assert.equal(busy.retryAfter, "1");
          return held;
        }
        assert.equal(busy.status, 400);
        await wait(20);
      }
      held.request.destroy();
      assert.fail("The open request never occupied the replay slot.");
    }

    const held = await occupied(body.slice(0, 1));
    held.request.end(body.slice(1));
    const completed = await held.result;
    assert.equal(completed.status, 200, String(completed.error));
    assert.deepEqual(JSON.parse(completed.text), adu.expected);
    assert.equal((await post(adu.path, "{")).status, 400);
    await unchanged(adu);

    const stalled = await occupied("{");
    const timedOut = await stalled.result;
    assert.equal(timedOut.status, 408, String(timedOut.error));
    assert.equal(JSON.parse(timedOut.text).code, "replay-body-timeout");
    stalled.request.destroy();
    await unchanged(adu);

    const disconnected = await occupied("{");
    disconnected.request.destroy();
    await disconnected.result;
    let recovered;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      recovered = await post(executionReplayPath, body);
      if (recovered.status !== 503) break;
      await wait(20);
    }
    assert.equal(recovered.status, 200);
    assert.deepEqual(recovered.value, adu.expected);
    assert.ok(records.some(({ admitted, status, active }) => !admitted && status === 503 && active === 1));
    assert.ok(records.some(({ admitted, status }) => admitted && status === 408));
    assert.ok(records.every((record) => record.active <= 1 && typeof record.durationMs === "number" &&
      Object.keys(record).every((key) => ["event", "operation", "admitted", "status", "active", "concurrency", "durationMs"].includes(key))));
  });
