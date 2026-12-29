import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";

const databaseDir = resolve(".amp-dev/postgres");
const mode = process.argv[2];
const browse = mode === "--setup-browse";
const databaseName = browse ? "amp_browse" : "postgres";
const port = Number(process.env.AMP_DEV_DATABASE_PORT ?? 55432);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("AMP_DEV_DATABASE_PORT must be a port from 1024 to 65535.");
}
const adminPasswordFile = resolve(".amp-dev/postgres-password");
const readerUrlFile = resolve(".amp-dev/knowledge-database-url");
const writerUrlFile = resolve(".amp-dev/knowledge-write-database-url");
const tokenFile = resolve(".amp-dev/knowledge-write-token");
const contributorsFile = resolve(".amp-dev/knowledge-contributors.json");
const nextEnvFile = resolve(".env.development.local");
const migrationsPath = resolve("supabase/migrations");
const seedPath = resolve(browse ? "supabase/browse-seed.sql" : "supabase/seed.sql");
const migrations = (await readdir(migrationsPath)).filter((name) => name.endsWith(".sql")).sort();

async function readOrCreate(file, content) {
  if (mode === "--start" || mode === "--verify") {
    try {
      return (await readFile(file, "utf8")).trim();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      throw new Error("Development database settings are missing. Run npm run db:setup first.", { cause: error });
    }
  }
  try {
    await writeFile(file, content, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") {
      throw error;
    }
  }
  return (await readFile(file, "utf8")).trim();
}

async function applySql(client, name, sqlPath) {
  await client.query("begin");
  try {
    await client.query("select pg_advisory_xact_lock(417831029)");
    const existing = await client.query(
      "select 1 from amp_dev.applied_sql where name = $1",
      [name],
    );
    if (existing.rowCount === 0) {
      await client.query(await readFile(sqlPath, "utf8"));
      await client.query("insert into amp_dev.applied_sql (name) values ($1)", [name]);
      console.log(`Applied ${name}`);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw new Error(`Could not apply ${name}: ${error.message}`, { cause: error });
  }
}

if (mode !== "--start" && mode !== "--verify") await mkdir(resolve(".amp-dev"), { recursive: true });
const adminPassword = await readOrCreate(adminPasswordFile, randomBytes(24).toString("hex"));
const readerUrl = await readOrCreate(
  readerUrlFile,
  `postgresql://amp_knowledge_reader:${randomBytes(24).toString("hex")}@127.0.0.1:${port}/postgres`,
);
const writerUrl = await readOrCreate(
  writerUrlFile,
  `postgresql://amp_knowledge_writer:${randomBytes(24).toString("hex")}@127.0.0.1:${port}/postgres`,
);
const token = await readOrCreate(tokenFile, randomBytes(32).toString("hex"));
const contributors = JSON.parse(await readOrCreate(contributorsFile, JSON.stringify([
  { id: "local-contributor", name: "Local contributor", role: "contributor", token: randomBytes(32).toString("hex") },
  { id: "local-publisher", name: "Local publisher", role: "publisher", token: randomBytes(32).toString("hex") },
  { id: "local-reviewer", name: "Local reviewer", role: "reviewer", token: randomBytes(32).toString("hex") },
])));
const developmentContributors = [
  { id: "local-editor", name: "Local development editor", role: "administrator", token },
  ...contributors,
];
for (const url of [readerUrl, writerUrl]) {
  if (Number(new URL(url).port) !== port) {
    throw new Error("This checkout has credentials for a different port. Use its original AMP_DEV_DATABASE_PORT or provision a separate checkout.");
  }
}

function adminClient(database = "postgres") {
  return new pg.Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: adminPassword,
    database,
    connectionTimeoutMillis: 3_000,
  });
}

async function createBrowseDatabase() {
  const client = adminClient();
  await client.connect();
  try {
    await client.query("select pg_advisory_lock(417831029)");
    const existing = await client.query("select 1 from pg_database where datname = $1", [databaseName]);
    if (existing.rowCount === 0) {
      await client.query(`create database ${client.escapeIdentifier(databaseName)} template template0`);
    }
  } finally {
    await client.end();
  }
}

async function provisionDatabase() {
  if (browse) await createBrowseDatabase();
  const client = adminClient(databaseName);
  await client.connect();
  try {
    await client.query(`
      create schema if not exists amp_dev;
      revoke all on schema amp_dev from public;
      create table if not exists amp_dev.applied_sql (name text primary key);
    `);
    for (const name of migrations) {
      await applySql(client, name, resolve(migrationsPath, name));
    }
    await applySql(client, browse ? "browse-seed.sql" : "seed.sql", seedPath);
    if (browse) {
      await applySql(client, "browse-frameworks.sql", resolve("supabase/browse-frameworks.sql"));
    }

    await client.query("begin");
    try {
      await client.query("select pg_advisory_xact_lock(417831029)");
      for (const [role, url] of [["amp_knowledge_reader", readerUrl], ["amp_knowledge_writer", writerUrl]]) {
        const existing = await client.query("select 1 from pg_roles where rolname = $1", [role]);
        if (existing.rowCount === 0) {
          await client.query(`create role ${client.escapeIdentifier(role)} login`);
        }
        const password = new URL(url).password;
        await client.query(`alter role ${client.escapeIdentifier(role)} password ${client.escapeLiteral(password)}`);
      }
      await client.query(`
        grant usage on schema scientific_knowledge to amp_knowledge_reader, amp_knowledge_writer;
        grant select on all tables in schema scientific_knowledge to amp_knowledge_reader, amp_knowledge_writer;
        grant insert on all tables in schema scientific_knowledge to amp_knowledge_writer;
        grant update (sealed_at) on scientific_knowledge.framework_revisions,
          scientific_knowledge.claim_revisions to amp_knowledge_writer;
        grant usage on schema knowledge_governance to amp_knowledge_writer;
        grant select, insert on knowledge_governance.contributor_credential_events to amp_knowledge_writer;
        grant execute on function knowledge_governance.synthetic_participant_action(text, integer, text, text, integer, boolean, integer)
          to amp_knowledge_writer;
      `);
      for (const { id, name, role, token: credential } of developmentContributors) {
        await client.query(`
          insert into knowledge_governance.contributor_credential_events
            (contributor_id, revision, display_name, role, kind, token_digest,
              actor_id, actor_name, actor_role, source, rationale)
          values ($1, 1, $2, $3, 'register', $4,
            'local-bootstrap', 'Local development setup', 'bootstrap', 'Embedded development database',
            'Initialize the local development contributor.')
          on conflict (contributor_id, revision) do nothing
        `, [id, name, role, createHash("sha256").update(credential).digest()]);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  } finally {
    await client.end();
  }

  function databaseUrl(connectionString) {
    const url = new URL(connectionString);
    url.pathname = `/${databaseName}`;
    return url.href;
  }

  const configuration = {
    KNOWLEDGE_DATABASE_URL: browse ? databaseUrl(readerUrl) : readerUrl,
    KNOWLEDGE_WRITE_DATABASE_URL: browse ? databaseUrl(writerUrl) : writerUrl,
    KNOWLEDGE_WRITE_TOKEN: token,
    KNOWLEDGE_EDITOR_NAME: '"Local development editor"',
    KNOWLEDGE_CONTRIBUTORS: JSON.stringify(contributors),
  };
  if (browse) {
    const environment = Object.entries(configuration).map(([key, value]) => `${key}=${value}`);
    await writeFile(resolve(".amp-dev/browse.env"), `${environment.join("\n")}\n`, { mode: 0o600 });
    return;
  }
  const existing = existsSync(nextEnvFile) ? await readFile(nextEnvFile, "utf8") : "";
  const missing = Object.entries(configuration)
    .filter(([key]) => !new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`, "m").test(existing))
    .map(([key, value]) => `${key}=${value}`);
  if (missing.length) {
    const newline = existing && !existing.endsWith("\n") ? "\n" : "";
    await appendFile(nextEnvFile, `${newline}${missing.join("\n")}\n`, { mode: 0o600 });
  }
}

async function verifyDatabase() {
  const client = adminClient();
  await client.connect();
  try {
    const { rows } = await client.query("select name from amp_dev.applied_sql");
    const applied = new Set(rows.map(({ name }) => name));
    const missing = [...migrations, "seed.sql"].filter((name) => !applied.has(name));
    if (missing.length) throw new Error(`Run npm run db:setup. Missing database inputs: ${missing.join(", ")}`);
  } finally {
    await client.end();
  }
  const reader = new pg.Client({ connectionString: readerUrl, connectionTimeoutMillis: 3_000 });
  await reader.connect();
  try {
    const { rows } = await reader.query(`
      select f.slug from scientific_knowledge.frameworks f
      join scientific_knowledge.domains d on d.id = f.domain_id
      where d.slug = 'housing-affordability' and f.slug in ('supply-constraints', 'demand-and-financing')
    `);
    if (rows.length !== 2) throw new Error("The two seeded housing frameworks are missing.");
  } finally {
    await reader.end();
  }
  console.log(`Verified ${migrations.length} migrations, seed.sql, and both seeded housing frameworks.`);
}

async function runDevelopmentDatabase(mode) {
  const postgres = new EmbeddedPostgres({
    databaseDir,
    port,
    user: "postgres",
    password: adminPassword,
    authMethod: "scram-sha-256",
    initdbFlags: ["--locale=C", "--encoding=UTF8"],
    postgresFlags: ["-h", "127.0.0.1"],
    persistent: true,
  });

  if (!existsSync(resolve(databaseDir, "PG_VERSION"))) {
    if (mode === "--start") throw new Error("The development database is missing. Run npm run db:setup first.");
    await postgres.initialise();
  }
  await postgres.start().catch((error) => {
    throw new Error(`Could not start PostgreSQL on 127.0.0.1:${port}. Check whether the port is already in use.`, { cause: error });
  });

  try {
    if (mode !== "--start") await provisionDatabase();
    if (mode === "--setup" || browse) {
      console.log(`${browse ? "Browsing" : "Knowledge"} database setup is current.`);
      return;
    }
    console.log(`Knowledge database ready on 127.0.0.1:${port}. Press Ctrl+C to stop it.`);
    await new Promise((resolveSignal) => {
      process.once("SIGINT", resolveSignal);
      process.once("SIGTERM", resolveSignal);
    });
  } finally {
    await postgres.stop();
  }
}

if (mode === "--verify") {
  await verifyDatabase();
} else if (mode === "--setup" || browse) {
  try {
    await provisionDatabase();
    console.log(`${browse ? "Browsing" : "Knowledge"} database setup is current.`);
  } catch (error) {
    if (error.code !== "ECONNREFUSED") throw error;
    await runDevelopmentDatabase(mode);
  }
} else {
  await runDevelopmentDatabase(mode);
}
