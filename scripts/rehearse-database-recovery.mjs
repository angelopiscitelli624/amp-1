import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { preparePoissonFixture } from "../tests/fixtures/poisson-release.mjs";
import { startReplayTestApp } from "../tests/fixtures/replay-test-app.mjs";

const run = promisify(execFile);
const repo = await realpath(fileURLToPath(new URL("../", import.meta.url)));
assert.equal(relative(repo, await realpath(".")), "", "Run the rehearsal from the repository root.");
assert.ok(existsSync(join(repo, ".next", "BUILD_ID")), "Run npm run build before the recovery rehearsal.");

const platform = process.platform === "win32" ? "windows" : process.platform;
const { pg_ctl: pgCtl } = await import(`@embedded-postgres/${platform}-${process.arch}`);
const workRoot = join(repo, ".amp-dev");
await mkdir(workRoot, { recursive: true, mode: 0o700 });
assert.equal(relative(workRoot, await realpath(workRoot)), "", "Use a workspace-local .amp-dev directory.");
const work = await mkdtemp(join(workRoot, "recovery-"));
const source = join(work, "source");
const sourceData = join(source, ".amp-dev", "postgres");
const backup = join(work, "backup");
const restored = join(work, "restored");
const restoredData = join(restored, "postgres");
const erasuresFile = join(work, "participant-erasures.json");
const migrations = join(repo, "supabase", "migrations");
const expectedLedger = [...(await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort(), "seed.sql"];
const replayPath = "inference/execution/replay";
const privacyPath = "participant-privacy";
const privacyPurpose = "synthetic-participant-privacy-v1";
const sourceProvenance = { source: "Synthetic database recovery rehearsal", rationale: "Verify recovery of pinned library forecasts." };
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

console.log(`Recovery rehearsal artifacts: ${relative(repo, work)}`);

async function loopbackPort() {
  const socket = createServer();
  await new Promise((ready, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", ready);
  });
  const { port } = socket.address();
  const closed = once(socket, "close");
  socket.close();
  await closed;
  return port;
}

async function pgControl(command, data, args) {
  // The detached server can inherit pg_ctl's handles on Windows.
  const controller = spawn(pgCtl, [command, "-D", data, "-w", "-t", "60", ...args], { stdio: "ignore", windowsHide: true });
  const [code, signal] = await once(controller, "exit", { signal: AbortSignal.timeout(70_000) });
  assert.equal(code, 0, `pg_ctl ${command} failed (${signal ?? code}). See the PostgreSQL log in ${work}.`);
}

async function withCluster(data, port, logFile, verify) {
  try {
    await pgControl("start", data, ["-l", logFile, "-o", `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`]);
    return await verify();
  } finally {
    if (existsSync(join(data, "postmaster.pid"))) await pgControl("stop", data, ["-m", "fast"]);
    assert.ok(!existsSync(join(data, "postmaster.pid")), "Stop the cluster cleanly before copying any database files.");
  }
}

async function withApp(reader, writer, verify) {
  const { baseUrl, stop } = await startReplayTestApp({ env: {
    KNOWLEDGE_DATABASE_URL: reader, KNOWLEDGE_WRITE_DATABASE_URL: writer, KNOWLEDGE_ADU_IDENTITY_MODE: "local",
    KNOWLEDGE_SYNTHETIC_PARTICIPANT_PRIVACY: "1",
  } });
  const base = new URL("/api/knowledge/", baseUrl);
  try {
    const request = async (path, status, body, token) => {
      const response = await fetch(new URL(path, base), {
        signal: AbortSignal.timeout(30_000),
        headers: { ...(body && { "Content-Type": "application/json" }), ...(token && { Authorization: `Bearer ${token}` }) },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
      });
      const text = await response.text();
      // Avoid printing the payload of a response that might contain a fixture credential.
      assert.equal(response.status, status, `${path} returned HTTP ${response.status}; expected ${status}.`);
      return { text, value: JSON.parse(text) };
    };
    return await verify(request);
  } finally {
    await stop();
  }
}

async function query(connectionString, sql, values) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 3_000 });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

async function verifyDatabase(settings) {
  const ledger = (await query(settings.admin, "select name from amp_dev.applied_sql order by name")).map(({ name }) => name);
  assert.deepEqual(ledger, expectedLedger);
  const sql = `select current_user as role, current_setting('server_version') as version,
    has_table_privilege(current_user, 'scientific_knowledge.releases', 'SELECT') as reads_releases,
    has_table_privilege(current_user, 'scientific_knowledge.releases', 'INSERT') as writes_releases,
    case when has_schema_privilege(current_user, 'knowledge_governance', 'USAGE') then
      has_table_privilege(current_user, 'knowledge_governance.contributor_credential_events', 'SELECT')
    else false end as reads_credentials`;
  const [reader] = await query(settings.reader, sql);
  const [writer] = await query(settings.writer, sql);
  assert.deepEqual(reader, { role: "amp_knowledge_reader", version: reader.version, reads_releases: true,
    writes_releases: false, reads_credentials: false });
  assert.deepEqual(writer, { role: "amp_knowledge_writer", version: reader.version, reads_releases: true,
    writes_releases: true, reads_credentials: true });
  await assert.rejects(query(settings.reader, "select 1 from knowledge_governance.contributor_credential_events limit 0"), { code: "42501" });
  return reader.version;
}

function settingsOnPort(settings, port) {
  return Object.fromEntries(Object.entries(settings).map(([kind, connection]) => {
    const url = new URL(connection);
    assert.equal(url.hostname, "127.0.0.1");
    url.port = String(port);
    return [kind, url.href];
  }));
}

await mkdir(join(source, "supabase"), { recursive: true });
await cp(migrations, join(source, "supabase", "migrations"), { recursive: true, force: false, errorOnExist: true });
await cp(join(repo, "supabase", "seed.sql"), join(source, "supabase", "seed.sql"), { force: false, errorOnExist: true });
const sourcePort = await loopbackPort();
await run(process.execPath, [join(repo, "scripts", "dev-database.mjs"), "--setup"], {
  cwd: source, env: { ...process.env, AMP_DEV_DATABASE_PORT: String(sourcePort) }, timeout: 120_000, windowsHide: true,
});
const setting = async (name) => (await readFile(join(source, ".amp-dev", name), "utf8")).trim();
const adminUrl = new URL(`postgresql://postgres@127.0.0.1:${sourcePort}/postgres`);
adminUrl.password = await setting("postgres-password");
const settings = {
  admin: adminUrl.href, reader: await setting("knowledge-database-url"), writer: await setting("knowledge-write-database-url"),
};
const token = await setting("knowledge-write-token");
const reviewer = JSON.parse(await setting("knowledge-contributors.json")).find(({ role }) => role === "reviewer");
assert.ok(reviewer?.token);

function privacy(request, participantToken, status, kind, fields = {}) {
  return request(privacyPath, status, { kind, purpose: privacyPurpose, ...fields }, participantToken);
}

async function prepareParticipant(request, contributorId, rating) {
  const { value } = await request("contributors", 201, {
    ...sourceProvenance, kind: "register", contributorId, name: "Synthetic recovery participant", role: "contributor",
  }, token);
  assert.equal(value.event.contributorId, contributorId);
  await privacy(request, value.token, 200, "consent", { noticeVersion: 1, agreed: true });
  await privacy(request, value.token, 200, "record", { rating });
  const exported = await privacy(request, value.token, 200, "export");
  assert.equal(exported.value.record.rating, rating);
  return { contributorId, token: value.token, exportSha256: sha256(exported.text) };
}

const findParticipant = "select contributor_id from participant_privacy.synthetic_records where contributor_id = $1 and purpose = $2";

async function applyErasure(admin, erasure) {
  return query(admin, `
    delete from participant_privacy.synthetic_records
    where contributor_id = $1 and purpose = $2 and consented_at <= $3::timestamptz
    returning contributor_id
  `, [erasure.contributorId, erasure.purpose, erasure.erasedThrough]);
}

const sourceLog = join(work, "source-postgres.log");
const before = await withCluster(sourceData, sourcePort, sourceLog, async () => {
  const version = await verifyDatabase(settings);
  return withApp(settings.reader, settings.writer, async (request) => {
    const write = async (path, status, body) => (await request(path, status, body && { ...sourceProvenance, ...body }, body && token)).value;
    const library = JSON.parse(await readFile(join(repo, "examples", "synthetic-library-checkouts.json"), "utf8"));
    const { scope, specification, seal } = await preparePoissonFixture(write, library, "Synthetic recovery library checkouts");
    const poissonModel = {
      ...specification, interceptPrior: { lower: -5, upper: 1, rationale: "Bound synthetic checkouts per open hour." },
    };
    const initial = await write("releases", 201, { ...scope, title: "Synthetic library forecast", poissonModel });
    await seal(2);
    const { covariate, ...interceptOnly } = poissonModel;
    assert.ok(covariate);
    const successor = await write("releases", 201, {
      ...scope, revision: 3, title: "Synthetic library successor",
      poissonModel: { ...interceptOnly, rows: specification.rows.map(({ role, countEvidenceId, exposureEvidenceId }) =>
        ({ role, countEvidenceId, exposureEvidenceId })) },
    });
    assert.equal(successor.previousReleaseId, initial.id);
    const releases = [];
    for (const release of [initial, successor]) {
      const path = `releases/${release.id}`;
      const artifact = await request(path, 200);
      const execution = await request(`${path}/inference?format=execution-v1`, 200);
      assert.ok(execution.value.request.evidence.length > 0);
      assert.equal(artifact.value.provenance.contributorId, "local-editor");
      assert.equal(execution.value.request.release.snapshotSha256, release.snapshotSha256);
      const replay = await request(replayPath, 200, execution.value.request);
      assert.deepEqual(replay.value, execution.value);
      releases.push({ id: release.id, snapshotSha256: release.snapshotSha256, artifactSha256: sha256(artifact.text),
        request: execution.value.request, replaySha256: sha256(replay.text) });
    }
    const erased = await prepareParticipant(request, "synthetic-recovery-erased", 4);
    const retained = await prepareParticipant(request, "synthetic-recovery-retained", 2);
    const audit = await request("contributors", 200, undefined, token);
    return { version, releases, erased, retained, auditSha256: sha256(audit.text) };
  });
});

const backupStarted = performance.now();
await cp(sourceData, backup, { recursive: true, force: false, errorOnExist: true });
const backupMs = Math.round(performance.now() - backupStarted);
const findLateWrite = "select id from scientific_knowledge.domains where slug = 'after-recovery-backup'";
const lateWrite = await withCluster(sourceData, sourcePort, sourceLog, () => withApp(settings.reader, settings.writer, async (request) => {
  const { value } = await request("domains", 201, { ...sourceProvenance, slug: "after-recovery-backup", name: "Synthetic after-backup write" }, token);
  assert.deepEqual(await query(settings.reader, findLateWrite), [{ id: value.id }]);
  const { contributorId, token: participantToken, exportSha256 } = before.erased;
  assert.equal(sha256((await privacy(request, participantToken, 200, "export")).text), exportSha256);
  assert.deepEqual((await privacy(request, participantToken, 200, "delete")).value, { erased: true });
  const [{ cutoff }] = await query(settings.admin, "select clock_timestamp()::text as cutoff");
  await privacy(request, participantToken, 404, "read");
  assert.deepEqual(await query(settings.admin, findParticipant, [contributorId, privacyPurpose]), []);
  // Capture the confirmed erasure outside the cluster and its cold backup.
  const manifest = { formatVersion: 1, backupId: basename(work), erasures: [
    { contributorId, purpose: privacyPurpose, erasedThrough: cutoff },
  ] };
  await writeFile(erasuresFile, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true });
  return value.id;
}));

const restoreStarted = performance.now();
const erasures = JSON.parse(await readFile(erasuresFile, "utf8"));
assert.equal(erasures.formatVersion, 1);
assert.equal(erasures.backupId, basename(work));
assert.equal(erasures.erasures.length, 1);
const [erasure] = erasures.erasures;
assert.equal(erasure.contributorId, before.erased.contributorId);
assert.equal(erasure.purpose, privacyPurpose);
assert.equal(typeof erasure.erasedThrough, "string");
await mkdir(restored, { mode: 0o700 });
await cp(backup, restoredData, { recursive: true, force: false, errorOnExist: true });
let restoredPort = await loopbackPort();
if (restoredPort === sourcePort) restoredPort = await loopbackPort();
assert.notEqual(restoredPort, sourcePort, "Source and restored clusters must use separate ports.");
const target = settingsOnPort(settings, restoredPort);

await withCluster(restoredData, restoredPort, join(work, "restored-postgres.log"), async () => {
  assert.equal(await verifyDatabase(target), before.version);
  assert.deepEqual(await query(target.reader, findLateWrite), [], `Post-backup write ${lateWrite} was unexpectedly restored.`);
  for (const { contributorId } of [before.erased, before.retained]) {
    assert.deepEqual(await query(target.admin, findParticipant, [contributorId, privacyPurpose]),
      [{ contributor_id: contributorId }], "Both pre-backup participant records must be present in the cold copy.");
  }
  // The restored database is still isolated from app traffic here.
  assert.deepEqual(await applyErasure(target.admin, erasure), [{ contributor_id: before.erased.contributorId }]);
  assert.deepEqual(await applyErasure(target.admin, erasure), [], "Reapplying the erasure must be harmless.");
  assert.deepEqual(await query(target.admin, findParticipant, [before.erased.contributorId, privacyPurpose]), []);
  await withApp(target.reader, target.writer, async (request) => {
    await privacy(request, before.erased.token, 404, "read");
    await privacy(request, before.erased.token, 404, "export");
    await privacy(request, before.erased.token, 409, "record", { rating: 5 });
    const retained = await privacy(request, before.retained.token, 200, "export");
    assert.equal(sha256(retained.text), before.retained.exportSha256);
    await request("contributors", 401);
    await request("contributors", 403, undefined, reviewer.token);
    assert.equal(sha256((await request("contributors", 200, undefined, token)).text), before.auditSha256);
    const probe = await request("domains", 201, { ...sourceProvenance,
      slug: "recovery-write-probe", name: "Synthetic restored database write probe" }, token);
    assert.deepEqual(await query(target.reader, "select id from scientific_knowledge.domains where slug = 'recovery-write-probe'"),
      [{ id: probe.value.id }]);
    for (const release of before.releases) {
      assert.equal(sha256((await request(`releases/${release.id}`, 200)).text), release.artifactSha256);
      assert.equal(sha256((await request(replayPath, 200, release.request)).text), release.replaySha256);
      const altered = structuredClone(release.request);
      altered.release.snapshotSha256 = "0".repeat(64);
      const invalid = await request(replayPath, 422, altered);
      assert.match(invalid.value.error, /fingerprint/i);
    }
  });
});

const report = {
  postgresVersion: before.version, platform: process.platform, migrations: expectedLedger.length - 1,
  backupMs, restoreAndVerifyMs: Math.round(performance.now() - restoreStarted), postBackupWriteExcluded: lateWrite,
  participantErasure: { applied: 1, reapplied: 0, erasedRecordInaccessible: true, retainedExportMatched: true },
  credentialAuditSha256: before.auditSha256,
  releases: before.releases.map(({ request, ...release }) => ({ ...release, evidencePins: request.evidence.length })),
};
await writeFile(join(work, "verification.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
console.log(JSON.stringify(report, null, 2));
console.log("Verified post-backup participant erasure, original and successor release replay, contributor audit, and role boundaries.");
