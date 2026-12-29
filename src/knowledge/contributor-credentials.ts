import "server-only";

import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { contributorRoles, credentialEventsTable, digestContributorToken, type Contributor } from "./contributor-permissions";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, revision, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Kind = "register" | "rotate-token" | "change-role" | "revoke";
type CredentialEvent = {
  id: string; contributorId: string; name: string; revision: number; kind: Kind;
  role: Contributor["role"]; previousRole: Contributor["role"] | null;
  recordedBy: { id: string; name: string; role: "administrator" | "bootstrap" };
  source: string; rationale: string; recordedAt: string;
};

const eventSelect = `select e.event_id as id, e.contributor_id as "contributorId", e.display_name as name, e.revision, e.kind, e.role,
  previous.role as "previousRole", e.source, e.rationale, e.recorded_at as "recordedAt",
  jsonb_build_object('id', e.actor_id, 'name', e.actor_name, 'role', e.actor_role) as "recordedBy"
  from ${credentialEventsTable} e left join ${credentialEventsTable} previous
    on previous.contributor_id = e.contributor_id and previous.revision = e.previous_revision`;

function contributorId(input: Record<string, unknown>) {
  const id = string(input, "contributorId", 80);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new KnowledgeWriteError(400, "Supply a valid contributor ID.");
  return id;
}

export async function readCredentialAudit(client: Reader, query: URLSearchParams) {
  const filter = query.get("contributorId");
  const before = query.get("before");
  const { rows } = await client.query<CredentialEvent>(`${eventSelect}
    where ($1::text is null or e.contributor_id = $1)
      and ($2::uuid is null or (e.recorded_at, e.event_id) < (
        select recorded_at, event_id from ${credentialEventsTable} where event_id = $2
      ))
    order by e.recorded_at desc, e.event_id desc limit 101`,
  [filter === null ? null : contributorId({ contributorId: filter }), before === null ? null : uuid({ before }, "before")]);
  const events = rows.slice(0, 100);
  return { events, nextCursor: rows.length > events.length ? events.at(-1)!.id : null };
}

async function currentCredential(client: Reader, id: string) {
  const { rows: [state] } = await client.query<Contributor & { kind: Kind; digest: Buffer }>(
    `select contributor_id as id, display_name as name, role, revision, kind, token_digest as digest
     from ${credentialEventsTable} where contributor_id = $1 order by revision desc limit 1`, [id]);
  return state;
}

export async function writeContributorCredential(client: PoolClient, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
  const kind = choice(input, "kind", ["register", "rotate-token", "change-role", "revoke"]);
  const common = ["kind", "contributorId", "source", "rationale"];
  checkFields(input, kind === "register" ? [...common, "name", "role"] :
    kind === "change-role" ? [...common, "expectedRevision", "role"] : [...common, "expectedRevision"], "Contributor credential");
  const id = contributorId(input);
  // Serialize state changes, including authorization and the last-administrator check.
  await client.query("select pg_advisory_xact_lock(hashtextextended('knowledge-contributor-credentials', 0))");
  const actor = await currentCredential(client, principal.id);
  if (!actor || actor.kind === "revoke" || actor.role !== "administrator" || actor.revision !== principal.revision) {
    throw new KnowledgeWriteError(403, "The administrator credential changed. Authenticate again before making changes.");
  }
  const previous = await currentCredential(client, id);
  let name: string;
  let role: Contributor["role"];
  if (kind === "register") {
    if (previous) throw new KnowledgeWriteError(409, "That contributor ID already exists.");
    name = string(input, "name", 60);
    role = choice(input, "role", contributorRoles);
  } else {
    if (!previous || previous.kind === "revoke") throw new KnowledgeWriteError(404, "An active contributor credential is required.");
    if (previous.revision !== revision(input, "expectedRevision")) {
      throw new KnowledgeWriteError(409, "The credential has changed. Read its latest audit event before retrying.");
    }
    name = previous.name;
    role = kind === "change-role" ? choice(input, "role", contributorRoles) : previous.role;
    if (kind === "change-role" && role === previous.role) throw new KnowledgeWriteError(400, "Choose a different role.");
    if (previous.role === "administrator" && (role !== "administrator" || kind === "revoke")) {
      const { rowCount } = await client.query(
        `select 1 from ${credentialEventsTable} e where e.contributor_id <> $1 and e.role = 'administrator'
           and e.kind <> 'revoke' and not exists (
             select 1 from ${credentialEventsTable} newer
             where newer.contributor_id = e.contributor_id and newer.revision > e.revision
           ) limit 1`, [id]);
      if (!rowCount) throw new KnowledgeWriteError(409, "Keep at least one active administrator.");
    }
  }
  const token = kind === "register" || kind === "rotate-token" ? randomBytes(32).toString("hex") : undefined;
  const { rows: [{ eventId }] } = await client.query<{ eventId: string }>(
    `insert into ${credentialEventsTable}
       (contributor_id, revision, display_name, role, kind, token_digest, actor_id, actor_name, actor_role, source, rationale)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning event_id as "eventId"`,
    [id, (previous?.revision ?? 0) + 1, name, role, kind, token ? digestContributorToken(token) : previous!.digest,
      actor.id, actor.name, actor.role, provenance.source, provenance.rationale]);
  const { rows: [event] } = await client.query<CredentialEvent>(`${eventSelect} where e.event_id = $1`, [eventId]);
  return { event, ...(token && { token }) };
}
