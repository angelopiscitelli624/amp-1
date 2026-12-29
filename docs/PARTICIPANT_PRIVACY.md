# Synthetic participant privacy

The first Slice 8 privacy increment exercises one self-service protocol with synthetic accounts and a single made-up rating from 1 to 5. The notice identifies the purpose `synthetic-participant-privacy-v1`, notice version 1, and a 168-hour retention period. The private schema holds the existing account identifier, consent metadata, and at most one rating. The API accepts only the fields below. Participant records have no scientific publication or replay path. [Privacy migration](../supabase/migrations/20261226000300_synthetic_participant_privacy.sql)

Set `KNOWLEDGE_SYNTHETIC_PARTICIPANT_PRIVACY=1` on a loopback app backed by a disposable migrated database. Development database setup grants the server writer permission to call the privacy operation. The writer and the public reader have no direct privileges on the participant table. The operation checks the current contributor credential revision in PostgreSQL and scopes each action to that contributor. An administrator can purge expired records and receives a count. The administrator's own read and export use the same account boundary as other credentials. [Setup](DEVELOPMENT.md) · [API route](../app/api/knowledge/participant-privacy/route.ts)

Read the notice with `GET /api/knowledge/participant-privacy`. Make the following requests as JSON to the same path with the synthetic account's bearer credential. Include `"purpose": "synthetic-participant-privacy-v1"` on every POST. Responses carry `Cache-Control: no-store`.

| POST `kind` | Additional fields | Effect |
| --- | --- | --- |
| `consent` | `"noticeVersion": 1`, `"agreed": true` | Records affirmative consent with the purpose, notice version, and server timestamp. Repeating active consent preserves its expiration and rating. Fresh consent after expiry starts a new period with an empty record. |
| `record` | `rating` as an integer from 1 to 5 | Saves the participant's current rating while consent is active. A later rating replaces it. |
| `read` | | Returns the participant's active consent and rating, if present. |
| `export` | | Downloads the same record as versioned JSON. |
| `withdraw` | | Withdraws consent and erases the stored consent and rating immediately. |
| `delete` | | Erases the stored consent and rating immediately. Retrying leaves the record absent. |
| `purge` | Administrator credential | Deletes up to 100 expired records per call and returns the count. Repeat until the count is zero for a maintenance pass. |

The database clock controls expiry. At expiration, read and export return HTTP 404 and recording requires fresh consent. The purge operation physically removes expired rows from the live store; expiry is enforced even between purge runs. Withdrawal and deletion erase the self-service row, including its participant link. The account and its existing credential audit remain available for authentication.

The local recovery drill verifies erasure after a cold backup. It captures a confirmed synthetic deletion in a manifest outside the backup and applies it to the restored database before starting the app. Reconciliation is scoped to the erased account, its purpose, and consent at or before the recorded cutoff. Repeating it is harmless, and an unrelated participant's export is preserved. The intended deployment needs a durable source of erasure events that survives database loss and a restore procedure that reconciles those events before serving participant traffic. [Recovery rehearsal](DEVELOPMENT.md#rehearse-a-local-database-restore) · [Verification](VERIFICATION.md#post-backup-participant-erasure)

Run `node --test tests/synthetic-participant-privacy.test.mjs` with a production build and a disposable embedded database. The test starts loopback app instances with the protocol disabled and enabled. For a separately provisioned database, set `KNOWLEDGE_TEST_DATABASE_DIRECTORY` to its settings directory. [Verification evidence](VERIFICATION.md#slice-8--synthetic-participant-privacy)

Before collecting participant data, define the actual study purpose, instrument, consent notice, and retention policy. The intended deployment still needs participant identity and access verification, scheduled purging, export handling, backup and restore procedures that honor erasure, and a review of its security and data obligations.
