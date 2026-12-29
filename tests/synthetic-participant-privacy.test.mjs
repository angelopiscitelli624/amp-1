import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { startReplayTestApp } from "./fixtures/replay-test-app.mjs";

const directory = process.env.KNOWLEDGE_TEST_DATABASE_DIRECTORY ?? ".amp-dev";
const setting = async (file) => (await readFile(join(directory, file), "utf8")).trim();
const endpoint = "/api/knowledge/participant-privacy";
const purpose = "synthetic-participant-privacy-v1";
const consent = { kind: "consent", noticeVersion: 1, agreed: true };

async function call(base, route, status, { token, body } = {}) {
  const response = await fetch(new URL(route, base), {
    signal: AbortSignal.timeout(10_000),
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  assert.equal(response.status, status, `${route} returned HTTP ${response.status}.`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  if (status === 401) assert.equal(response.headers.get("www-authenticate"), "Bearer");
  return { data: await response.json(), headers: response.headers };
}

test("synthetic participants control consent, private access, retention, export and deletion", { timeout: 60_000 }, async (t) => {
  const readerUrl = new URL(await setting("knowledge-database-url"));
  const writerUrl = new URL(await setting("knowledge-write-database-url"));
  assert.equal(readerUrl.hostname, "127.0.0.1", "Use a disposable embedded test database.");
  assert.equal(writerUrl.hostname, readerUrl.hostname);
  assert.equal(writerUrl.port, readerUrl.port);
  assert.equal(writerUrl.pathname, readerUrl.pathname);
  const adminUrl = new URL(writerUrl);
  adminUrl.username = "postgres";
  adminUrl.password = await setting("postgres-password");
  const database = new pg.Pool({ connectionString: adminUrl.href, connectionTimeoutMillis: 3_000 });
  const reader = new pg.Pool({ connectionString: readerUrl.href, connectionTimeoutMillis: 3_000 });
  const writer = new pg.Pool({ connectionString: writerUrl.href, connectionTimeoutMillis: 3_000 });
  t.after(() => Promise.all([database.end(), reader.end(), writer.end()]));

  const env = { KNOWLEDGE_DATABASE_URL: readerUrl.href, KNOWLEDGE_WRITE_DATABASE_URL: writerUrl.href };
  const disabled = await startReplayTestApp({ env: { ...env, KNOWLEDGE_SYNTHETIC_PARTICIPANT_PRIVACY: "" } });
  try {
    await call(disabled.baseUrl, endpoint, 404);
    await call(disabled.baseUrl, endpoint, 404, { body: { ...consent, purpose } });
  } finally {
    await disabled.stop();
  }
  const { baseUrl, stop } = await startReplayTestApp({ env: { ...env, KNOWLEDGE_SYNTHETIC_PARTICIPANT_PRIVACY: "1" } });
  t.after(stop);
  const adminToken = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? await setting("knowledge-write-token");
  async function register() {
    const id = `synthetic-privacy-${randomUUID()}`;
    const { data } = await call(baseUrl, "/api/knowledge/contributors", 201, { token: adminToken, body: {
      kind: "register", contributorId: id, name: "Synthetic participant", role: "contributor",
      source: "Participant privacy test", rationale: "Disposable synthetic account",
    } });
    return { id, token: data.token, revision: data.event.revision };
  }
  const a = await register();
  const b = await register();
  const action = (actor, status, body) => call(baseUrl, endpoint, status, { token: actor?.token, body: { purpose, ...body } });
  const saved = async (id) => (await database.query(
    "select purpose, notice_version, consented_at, expires_at, rating from participant_privacy.synthetic_records where contributor_id = $1", [id])).rows;
  const read = async (actor, status = 200) => (await action(actor, status, { kind: "read" })).data;
  const expire = (id) => database.query(`update participant_privacy.synthetic_records
    set consented_at = statement_timestamp() - interval '168 hours', expires_at = statement_timestamp(),
        recorded_at = statement_timestamp() - interval '1 hour'
    where contributor_id = $1`, [id]);

  const { data: notice } = await call(baseUrl, endpoint, 200);
  assert.equal(notice.purpose, purpose);
  assert.equal(notice.noticeVersion, consent.noticeVersion);
  assert.equal(notice.retentionHours, 168);
  await action(null, 401, { kind: "read" });
  await action(null, 401, { kind: "export" });
  await action(a, 409, { kind: "record", rating: 4 });
  await action(a, 404, { kind: "export" });
  await action(a, 422, { ...consent, agreed: false });
  await action(a, 422, { ...consent, noticeVersion: 2 });
  await action(a, 422, { ...consent, purpose: "unrelated-study" });
  assert.deepEqual(await saved(a.id), []);

  const table = "participant_privacy.synthetic_records";
  await assert.rejects(reader.query(`select 1 from ${table} limit 0`), { code: "42501" });
  await assert.rejects(writer.query(`select 1 from ${table} limit 0`), { code: "42501" });
  await assert.rejects(writer.query(`delete from ${table} where false`), { code: "42501" });
  const invokeConsent = "select knowledge_governance.synthetic_participant_action($1,$2,$3,'consent',1,false,null) as value";
  await assert.rejects(reader.query(invokeConsent, [a.id, a.revision, purpose]), { code: "42501" });
  const { rows: [{ value: denied }] } = await writer.query(invokeConsent, [a.id, a.revision, purpose]);
  assert.equal(denied.outcome, "invalid-consent");
  assert.deepEqual(await saved(a.id), []);

  const { data: firstConsent } = await action(a, 200, consent);
  assert.equal(firstConsent.record, null);
  const [storedConsent] = await saved(a.id);
  assert.equal(storedConsent.purpose, firstConsent.purpose);
  assert.equal(storedConsent.notice_version, firstConsent.noticeVersion);
  assert.equal(Date.parse(firstConsent.expiresAt) - Date.parse(firstConsent.consentedAt), 168 * 60 * 60 * 1000);
  await action(b, 200, consent);
  await action(a, 422, { kind: "record", rating: 2.5 });
  await action(a, 400, { kind: "record", rating: 4, notes: "Free text is outside the synthetic protocol." });
  await action(a, 422, { kind: "record", rating: 4, purpose: "unrelated-study" });
  await action(a, 200, { kind: "record", rating: 4 });
  await action(b, 200, { kind: "record", rating: 2 });
  const aRecord = await read(a);
  assert.equal(aRecord.record.rating, 4);
  assert.equal((await read(b)).record.rating, 2);
  await read({ token: adminToken }, 404);
  await action(b, 400, { kind: "export", contributorId: a.id });
  await action(b, 400, { kind: "delete", contributorId: a.id });
  const exported = await action(a, 200, { kind: "export" });
  assert.deepEqual(exported.data, aRecord);
  assert.equal(exported.headers.get("content-disposition"), 'attachment; filename="synthetic-participant.json"');
  assert.deepEqual(Object.keys(exported.data).sort(), ["consentedAt", "expiresAt", "formatVersion", "noticeVersion", "purpose", "record"]);
  assert.deepEqual((await action(a, 200, consent)).data, aRecord);
  assert.equal(aRecord.expiresAt, firstConsent.expiresAt);

  const [concurrentWrite, withdrawn] = await Promise.all([
    fetch(new URL(endpoint, baseUrl), {
      method: "POST", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ purpose, kind: "record", rating: 5 }),
    }),
    action(a, 200, { kind: "withdraw" }),
  ]);
  assert.ok([200, 409].includes(concurrentWrite.status));
  await concurrentWrite.json();
  assert.equal(withdrawn.data.erased, true);
  assert.deepEqual(await saved(a.id), []);
  await read(a, 404);
  await action(a, 409, { kind: "record", rating: 4 });
  assert.equal((await action(a, 200, consent)).data.record, null);
  await action(a, 200, { kind: "record", rating: 1 });
  await action(a, 200, { kind: "delete" });
  await action(a, 200, { kind: "delete" });
  assert.deepEqual(await saved(a.id), []);
  await action(a, 404, { kind: "export" });
  await action(a, 200, consent);
  await action(a, 200, { kind: "record", rating: 1 });
  await expire(a.id);
  assert.equal((await action(a, 200, consent)).data.record, null);

  await expire(b.id);
  assert.equal((await saved(b.id))[0].rating, 2);
  await read(b, 404);
  await action(b, 404, { kind: "export" });
  await action(b, 409, { kind: "record", rating: 3 });
  await action(a, 403, { kind: "purge" });
  assert.ok((await action({ token: adminToken }, 200, { kind: "purge" })).data.purged >= 1);
  assert.deepEqual(await saved(b.id), []);
  assert.equal((await saved(a.id)).length, 1);
  assert.equal((await action(b, 200, consent)).data.record, null);
  await action(a, 200, { kind: "delete" });
  await action(b, 200, { kind: "delete" });
  assert.deepEqual(await saved(a.id), []);
  assert.deepEqual(await saved(b.id), []);
});
