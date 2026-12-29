## Cognition Architecture development database

Install the project dependencies with `npm ci`, then run `npm run db:dev` in a dedicated terminal. It starts a workspace-local PostgreSQL server on `127.0.0.1:55432`, applies the migrations in `supabase/migrations`, and loads `supabase/seed.sql` on first setup. Database files and local credentials are stored in the ignored `.amp-dev/` directory. Keep this terminal open while using the graph. Restarting it reuses the existing database.

Run `npm run dev` in another terminal. The database command adds missing settings to `.env.development.local`, including separate read and write database URLs. Run `npm run db:setup` to apply new migrations. It reuses a running local database or starts and stops one for provisioning.

### Browse a clean research catalog

Run `npm run db:setup:browse` to create or update `amp_browse` on the local PostgreSQL server. It applies the same schema migrations and initializes twelve research domains with two starter frameworks and scoped research questions apiece. Each question appears in Research World and in the rationale of its framework’s first revision. The fixture seed belongs to the standard development database. Rerunning browsing setup preserves existing records.

Keep the PostgreSQL server running (`npm run db:start` if needed). Run `npm run build` to build the app, then run `npm run start:browse` and open [the browsing catalog](http://127.0.0.1:3001/#domains). The app reads both database URLs from the ignored `.amp-dev/browse.env` file. Use the normal development or test server on port 3000 to return to the fixture-backed catalog.

### Reproduce the Phase 0 baseline

Use a fresh checkout with Node 22.13.1, npm 11.7.0, and a disposable database because the suites publish scientific records. The ADU identity test uses OpenSSL to generate a temporary HTTPS certificate for its synthetic provider. The build needs access to Google Fonts. Dependency and browser installation use the npm registry and Playwright's browser CDN.

Run these commands in the first terminal. On Linux, use `npx playwright install --with-deps chromium` to install Chromium's system dependencies too.

~~~sh
npm ci
npx playwright install chromium
npm run lint
npm run type-check
npm run build
npm run db:setup
npm run db:setup
npm run db:start
~~~

The first setup starts and stops PostgreSQL and reports each applied migration and `seed.sql`. The second reports that setup is current without reapplying those files. `db:start` keeps the provisioned database running in the foreground.

In a second terminal, verify the migration ledger and both seeded housing frameworks, then serve the production build with the generated local settings.

~~~sh
npm run db:verify
npm run start:test
~~~

In a third terminal, publish the housing and Massachusetts ADU fixtures through the existing APIs, then run both suites. The NYC continuation tests publish their own synthetic registrations. The February closeout tests simulate a missing live registration and check that a live registration rejects a synthetic extract, so fixture preparation requires only the housing and ADU records.

~~~sh
npm run test:fixtures
npm test
npm run test:browser
~~~

`npm test` discovers all `tests/*.test.mjs` and runs them serially. `npm run test:browser` discovers all `tests/*.browser.spec.mjs` and writes results and an HTML report under `.amp-dev/`. The [repository baseline workflow](../.github/workflows/phase-0.yml) uses the same commands and uploads logs and browser reports.

#### Run the hosted baseline

Push the project commit, including the workflow, lockfile, migrations, and test fixtures, to a GitHub repository with Actions enabled. The push triggers **Repository baseline**. The runner provisions its own test database and credentials. Keep local environment files and `.amp-dev/` out of the commit.

Check that the workflow ran against the intended commit. Record the commit SHA and run link in [verification](VERIFICATION.md) after the job passes. Retain the workflow logs and the `repository-baseline` artifact, which contains the database, app, fixture, and test logs and the Playwright report.

### Rehearse a local database restore

From the repository root, run the recovery rehearsal against the current production build.

~~~sh
npm run build
node scripts/rehearse-database-recovery.mjs
~~~

The script creates a fresh loopback cluster, applies the migrations and seed, and publishes a synthetic library forecast and its successor through the API. It also creates two synthetic participant records. It uses PostgreSQL's clean shutdown before copying the full cluster and starts the restored copy at a separate path and port with the same PostgreSQL binaries. It verifies that a source write committed after the backup is absent from the restored copy and that the restored app accepts an authorized write. [Recovery script](../scripts/rehearse-database-recovery.mjs) · [PostgreSQL file system backup guidance](https://www.postgresql.org/docs/18/backup-file.html)

After copying the cluster, the drill deletes one participant record through the source API and confirms the deletion. It captures the synthetic account identifier, purpose, and database cutoff in `participant-erasures.json`, alongside the backup. It validates the manifest against this backup run and reconciles the restored database before starting the restored app. With that app running, the drill checks that the deleted record cannot be read or exported, and that the second participant's export matches its pre-backup bytes. [Participant erasure verification](VERIFICATION.md#post-backup-participant-erasure)

Each run keeps its source, backup, restored database, erasure manifest, PostgreSQL logs, and `verification.json` in a new ignored `.amp-dev/recovery-*/` directory. Keep the directory local because it contains synthetic participant records and database credentials. The report records release and replay fingerprints, audit and erasure verification, and elapsed time. [Recovery verification](VERIFICATION.md#slice-8--local-database-recovery-rehearsal)

### Verify a scientific workflow change

- Reuse the shared scientific contracts where they govern the workflow. Document why a separate contract is needed. Preserve scientific semantics, API and data compatibility, and historical replay, or document the migration and immutable successor path. Verify migrations on a clean database and supported prior schemas.
- Record the exact release, evidence, measurement, assumptions, priors, parameters, compiler and backend versions. Distinguish schema and mathematical validity, numerical correctness, measurement validity, predictive evaluation, and causal identification. Report which sources of uncertainty are represented, propagated, approximated, or unavailable. Keep scientific findings and policy judgments separate.
- Verify the changed behavior through the relevant end-to-end workflow. Use independent numerical references, changed or missing pin checks, failure diagnostics, and replay after successor publication where applicable. Retain relevant ADU and NYC regression coverage. Use a materially different study to verify claims of cross-domain reuse.
- Update the architecture and runbooks when contracts or operating procedures change. Record implemented scope in [development status](../DEVELOPMENT_STATUS.md), and preserve scoped test evidence and limitations in [verification](VERIFICATION.md).

### Verify the target deployment

Use the intended environment, identity provider, and representative workloads. Record the deployment and configuration tested, the procedures exercised, and the results. The local fixture and recovery runs provide procedures and regression evidence for these rehearsals. [Local operations verification](VERIFICATION.md#slice-8--execution-replay-budgets)

- **Identity and tenant isolation.** Use test accounts in separate tenants. Verify sign-in, role separation, revocation, and account recovery with stable contributor attribution. Exercise isolation at the API and database boundaries and verify anonymous replay of published reviews. [ADU provider setup](CONTRIBUTOR_GOVERNANCE.md#production-identity-for-adu-revisions)
- **Participant privacy.** Record the study’s purpose, instrument, consent notice, retention policy, and deployment security and data obligations. Verify participant-scoped access and export, scheduled purge, expiry, withdrawal, and deletion. Keep durable erasure records available during recovery. Complete verification before external enrollment or sensitive data collection. [Synthetic participant protocol](PARTICIPANT_PRIVACY.md) · [Local erasure rehearsal](VERIFICATION.md#post-backup-participant-erasure)
- **Execution operations.** Measure latency, resource usage, saturation, and recovery under representative load. Use those results to size limits and concurrency budgets. Verify operational visibility and pinned replay under the configured limits. If the workload justifies durable jobs, verify restart recovery, retries, idempotency, cancellation, and failure reporting. [Local replay benchmark](VERIFICATION.md#local-benchmark)
- **Deployment and recovery.** Rehearse clean migrations, environment separation, secrets rotation, deployment rollback, and backup and restore. Verify that historical records replay after migration, rollback, and restoration. Reconcile erasures recorded after the backup before exposing restored participant records. [Local restore procedure](#rehearse-a-local-database-restore)

### Local environment

- Setup creates `KNOWLEDGE_DATABASE_URL` for the application reader and `KNOWLEDGE_WRITE_DATABASE_URL` for the application writer. `start:test` loads them from `.env.development.local`. Keep that file and `.amp-dev/` private.
- To use a different PostgreSQL port, set `AMP_DEV_DATABASE_PORT` to a free port such as `55437` before the first database command in a fresh checkout. Use the same port for each database command in that checkout.
- Tests and fixture preparation default to `http://127.0.0.1:3000`. For another local port, set `KNOWLEDGE_TEST_BASE_URL`, for example `http://127.0.0.1:3017`. Tests load the administrator token and limited-role credentials from `.amp-dev/` by default. With a separately provisioned local test database, `KNOWLEDGE_TEST_WRITE_TOKEN` supplies an administrator token and `KNOWLEDGE_TEST_CONTRIBUTORS` supplies a JSON array with contributor, publisher, and reviewer tokens.
- `KNOWLEDGE_TEST_BROWSER_CHANNEL` optionally selects an installed browser channel such as `msedge`. The baseline uses bundled Chromium.
