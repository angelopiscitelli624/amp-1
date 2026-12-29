#### ADU contributor permissions

Published artifacts and public discussion are readable without credentials. Public comments require a contributor token and use its configured display name. The scientific endpoints distinguish proposing a revision, publishing a finding or revision candidate, and recording the final revision decision.

Open [Massachusetts ADU published records](/policy-lab/massachusetts-adu/records) for a public index of pinned evidence, model releases, scenario versions, and scientific decisions. Artifact records use the reader connection, whose PostgreSQL sessions default to read-only. Configure its database role with read privileges only and keep writer credentials on the server.

| Role | Comment | Propose | Publish | Decide a revision | Administer |
| --- | --- | --- | --- | --- | --- |
| Public reader | | | | | |
| Contributor | ✓ | ✓ | | | |
| Publisher | ✓ | | ✓ | | |
| Reviewer | ✓ | | | ✓ | |
| Administrator | ✓ | ✓ | ✓ | ✓ | ✓ |

The server authenticates against database credential events. The local editor token acts as an administrator. An administrator can register additional credentials through `POST /api/knowledge/contributors`. The server stores a hash of each generated token and returns the token at issuance. Keep tokens private and provide each one only to its holder.

### ADU research revision tenants

The tenant boundary applies to reviews of the `massachusetts-adu-rent-burden` research question. A credential can belong to one ADU revision tenant. The server resolves membership from the authenticated contributor ID. Request headers, request bodies, and review slugs cannot select a tenant. Continue to use contributor, publisher, and reviewer credentials for the three actions. Global administrators and database operators are trusted platform operators because they can manage credentials and membership across tenants.

- A tenant proposal is private until its tenant publishes a candidate. Tenant members can retrieve it by review ID using their bearer credential. Public research listings, reports, and replay expose the review after candidate publication commits. The candidate, evaluation, decision, and release activation are part of the shared public scientific record.
- Only a contributor with the appropriate role in the owning tenant can advance its review, including after publication. ADU tenants share the underlying research question, evidence, models, and active release. The existing active-parent check still applies when publishing a candidate or recording a decision.
- Existing records and the shared workflow used by contributors without a tenant assignment remain public. Other research questions keep their existing behavior. Keep the shared credentials with trusted operators when provisioning tenant users.

A database operator creates a row in `knowledge_governance.adu_revision_tenants` and inserts the registered IDs into `knowledge_governance.adu_revision_memberships` with the tenant ID. Set a membership's `active` flag to false to revoke access. Keep the membership row so that a revoked member cannot fall back to the shared ADU workflow. Reactivating the row restores membership for an active credential. Tenant assignments do not change authorship or the ownership of past proposals.

Use distinct reader and writer logins without table ownership, superuser, or `BYPASSRLS` privileges. PostgreSQL row-level policies on reviews, candidates, and decisions check the writer's transaction-local contributor context, the current credential revision and role, and membership. Only the trusted backend writer login can assert contributor context. Keep governance membership tables writable only by the database operator. Public reads use the reader login.

### Production identity for ADU revisions

Set `KNOWLEDGE_ADU_IDENTITY_MODE=introspection` for the ADU revision deployment. Configure the existing identity provider to issue bearer access tokens for the revision API audience with the `adu:revisions` scope. Use the provider's authenticated OAuth token introspection endpoint. The provider must return an active access token's `iss`, `sub`, `aud`, `exp`, `scope`, and `token_type` claims. The API checks these claims on each request, including `nbf` when present. It uses the database for contributor names, roles, and tenant membership. [OAuth 2.0 Token Introspection](https://www.rfc-editor.org/rfc/rfc7662.html)

| Server setting | Value |
| --- | --- |
| `KNOWLEDGE_ADU_IDENTITY_ISSUER` | Exact HTTPS issuer identifier returned as `iss` |
| `KNOWLEDGE_ADU_IDENTITY_AUDIENCE` | Access token audience for this API |
| `KNOWLEDGE_ADU_IDENTITY_INTROSPECTION_URL` | Provider's HTTPS introspection endpoint |
| `KNOWLEDGE_ADU_IDENTITY_CLIENT_ID` | Client ID for authenticated introspection using OAuth client secret Basic |
| `KNOWLEDGE_ADU_IDENTITY_CLIENT_SECRET` | Introspection secret from the deployment's server-side secret store |

After verifying an account with the identity provider, a trusted database operator links its exact issuer and subject to an existing, active ADU tenant member. Send the user's access token as `Authorization: Bearer …` on authenticated HTTPS requests to `/api/knowledge/research/revisions`. In introspection mode, ADU writes and private proposal reads require the linked identity. Other research questions and endpoints keep their existing contributor authentication. The default `local` mode supports local fixtures. A contributor with a binding history cannot use a local token for ADU revision actions in either mode.

The database operator records the binding in `knowledge_governance.adu_revision_identities`. Keep the table operator-managed. The backend resolves verified provider identities through the database function and rechecks the binding, latest credential revision, role, and membership in the same database statements that enforce revision access. Global administrators continue to manage contributor roles through the existing credential API.

```sql
insert into knowledge_governance.adu_revision_identities
    (contributor_id, issuer, subject, link_reason)
values ('existing-contributor-id', 'https://issuer.example', 'verified-provider-subject',
    'Verified account belongs to the enrolled contributor');
```

For a lost session, revoke the token at the provider and let the verified account obtain a fresh access token. For a compromised identity binding, identify the exact binding ID and revoke it in the database. Recovery provisions a separately verified replacement subject for the same contributor ID, which retains the member's role, tenant, and historical attribution. Each contributor has at most one active binding, and a retired issuer and subject stay reserved so recovery cannot make a compromised token usable again. A permanently revoked contributor credential or inactive tenant membership still denies access.

```sql
update knowledge_governance.adu_revision_identities
set revoked_at = clock_timestamp(), revoked_by = session_user,
    revoke_reason = 'Compromised provider identity'
where id = '<binding-id>'::uuid and revoked_at is null
returning id, contributor_id, revoked_at;
```

Authenticated requests that need the provider fail closed if introspection is unavailable. Anonymous published review reads and replay still use the public reader. This integration covers ADU revisions. Provider enrollment in the target deployment and participant-data controls remain open.

With a production build, a loopback app in local mode, and ADU fixtures on a disposable embedded database, run `node --test tests/adu-revision-tenants.test.mjs`. The test starts a second app with a synthetic HTTPS provider and verifies roles, API and PostgreSQL isolation, token and binding revocation, identity recovery, and anonymous replay. It uses OpenSSL to generate a temporary TLS certificate. Set `KNOWLEDGE_TEST_OPENSSL` if OpenSSL is outside the executable path. For a separate embedded instance, set `KNOWLEDGE_TEST_DATABASE_DIRECTORY` to its settings directory and `KNOWLEDGE_TEST_BASE_URL` to the corresponding app URL.

### Local setup

Run `npm run db:setup` to apply migrations and register the local credentials. The administrator token is in `.amp-dev/knowledge-write-token`. The three limited-role tokens are in `.amp-dev/knowledge-contributors.json`. Custom test environments can set `KNOWLEDGE_TEST_CONTRIBUTORS` to an array of `{ id, name, role, token }` entries for credentials already registered in that environment. Repeated setup preserves credential history, including rotations and revocations.

| POST endpoint | JSON fields in addition to source and rationale |
| --- | --- |
| `/api/knowledge/domains` | `slug`, `name` |
| `/api/knowledge/frameworks` | `domainId`, `slug`, `name`. Creates an empty framework composition at revision 1. |
| `/api/knowledge/definitions` | `domainId`, `label`, `description`. Add `entityKind` to create an entity and its first definition, or `entityId` to define an existing entity. To revise a definition, send its `definitionId` and `expectedRevision`. Entity kinds are `problem`, `mechanism`, and `intervention`. |
| `/api/knowledge/claims` | `domainId`, `proposition`, `scope`, `status` (`hypothesized` or `withdrawn`), and `participants` (each with `entityId` and a `role` matching its entity kind). To revise a claim, also send `claimId` and `expectedRevision`. |
| `/api/knowledge/membership` | `frameworkId`, `expectedRevision`, and the complete `definitions`, `claims`, and `claimLinks` arrays for the next composition. |

Each definition membership contains `entityId`, `definitionId`, `revision`, and a `role` of `adopts` or `references`. Each claim membership contains `claimId`, `revision`, and a `role` of `proposes`, `adopts`, `references`, or `alternative`. Both endpoints of a claim link must be included in the claim memberships. Links specify `fromClaimId`, `toClaimId`, and a `kind` of `supports`, `challenges`, `contradicts`, or `derives_from`. Every claim participant needs a selected definition in the same composition.

Omit a member from the replacement arrays to remove it from the new composition. Earlier compositions keep their original members. Revising a definition or claim leaves framework selections pinned until a membership write selects the new revision. A stale `expectedRevision` returns HTTP 409. Invalid references or graph relationships return HTTP 422 and roll back the entire write. An unchanged link with the same endpoint revisions carries its original provenance forward.

With both servers running, run `npm run test:knowledge` to verify reads and writes. Write tests create a uniquely named domain in the development database. Set `KNOWLEDGE_TEST_BASE_URL` for a different port and `KNOWLEDGE_TEST_WRITE_TOKEN` or `KNOWLEDGE_TEST_EDITOR_NAME` for custom editor settings.

Run `npx playwright install chromium` once, then run `npm run test:browser` with the development database and app running. In one Workspace session, the Playwright suite authors a fraction-mastery release, records initial evidence, compares the releases, completes both follow-ups, and saves the research review. It then publishes the proposed successor, compares it with its parent using the review’s pinned evidence, and records a fresh positive number-line transfer outcome. The browser test verifies that successor support rises from 50% to the forecast 56%, records a decision to request more evidence, and reopens the run to verify its decision and rationale. The suite defaults to `http://localhost:3000` and accepts the same URL and write-token overrides as the API tests. Set `KNOWLEDGE_TEST_BROWSER_CHANNEL` to an installed browser channel such as `msedge` to use it in place of bundled Chromium.

An existing PostgreSQL or Supabase development database can also be used. Apply the migrations and load the development seed if desired. Set `KNOWLEDGE_DATABASE_URL` to a role with schema usage and table read permissions on `scientific_knowledge`. For mutations, configure `KNOWLEDGE_WRITE_DATABASE_URL` with a role that also has table insert permissions, column-level update access to `sealed_at` on `framework_revisions` and `claim_revisions`, and schema usage plus read and insert permissions on `knowledge_governance.contributor_credential_events`. The embedded database setup provisions the initial administrator and limited-role credentials as hashed registration events.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.
