import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { startAduIdentityFixture } from "./fixtures/adu-revision-identity-provider.mjs";

const base = new URL(process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
const databaseDirectory = process.env.KNOWLEDGE_TEST_DATABASE_DIRECTORY ?? ".amp-dev";
const research = "/api/knowledge/research";
const revisions = `${research}/revisions`;
const adu = `${research}?question=massachusetts-adu-rent-burden`;
const replay = "/api/knowledge/inference/comparison/replay";
const provenance = { source: "Synthetic ADU revision tenant test", rationale: "Verify proposal isolation and exact public replay." };
const dbSetting = async (file) => (await readFile(join(databaseDirectory, file), "utf8")).trim();

async function request(path, status, { token, body, headers = {}, baseUrl = base } = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    signal: AbortSignal.timeout(30_000),
    headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(path === replay ? body : { ...provenance, ...body }) }),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${path}: ${text}`);
  if (status === 401) assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer\b/);
  return JSON.parse(text);
}

async function asContributor(pool, principal, action) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`select set_config('amp.revision_contributor', $1, true),
      set_config('amp.revision_credential_revision', $2, true), set_config('amp.revision_identity_binding', $3, true),
      set_config('amp.revision_identity_required', $4, true)`, [principal.id, String(principal.revision),
      principal.bindingId ?? "", principal.bindingId ? "on" : ""]);
    return await action(client);
  } finally {
    await client.query("rollback");
    client.release();
  }
}

test("two synthetic ADU tenants isolate proposals and decisions while published pins replay anonymously", async (t) => {
  const writerUrl = new URL(await dbSetting("knowledge-write-database-url"));
  const readerUrl = new URL(await dbSetting("knowledge-database-url"));
  for (const { hostname } of [base, writerUrl, readerUrl]) {
    assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(hostname), "Use a loopback app and disposable test database.");
  }
  const writer = new pg.Pool({ connectionString: writerUrl.href, max: 1 });
  const reader = new pg.Pool({ connectionString: readerUrl.href, max: 1 });
  const admin = new pg.Pool({ host: writerUrl.hostname, port: Number(writerUrl.port), database: writerUrl.pathname.slice(1),
    user: "postgres", password: await dbSetting("postgres-password") });
  t.after(async () => Promise.all([writer.end(), reader.end(), admin.end()]));
  const adminToken = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? await dbSetting("knowledge-write-token");
  const detail = await request(adu, 200);
  const historic = detail.revisions.find(({ slug }) => slug === "massachusetts-adu-attenuated-supply-response");
  assert.ok(historic?.decision);
  for (const connection of [reader, writer, admin]) {
    const { rowCount } = await connection.query("select 1 from scientific_knowledge.research_revision_reviews where id = $1", [historic.id]);
    assert.equal(rowCount, 1, "Use the same disposable database for the app and SQL checks.");
  }

  const run = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  await admin.query("insert into knowledge_governance.adu_revision_tenants (id) values ($1), ($2)", [tenantA, tenantB]);

  async function register(tenant, label, role) {
    const { event, token } = await request("/api/knowledge/contributors", 201, {
      token: adminToken,
      body: { kind: "register", contributorId: `${run}-${label.toLowerCase()}-${role}`, name: `Synthetic ${label} ${role}`, role },
    });
    await admin.query("insert into knowledge_governance.adu_revision_memberships (contributor_id, tenant_id) values ($1, $2)",
      [event.contributorId, tenant]);
    return { id: event.contributorId, name: event.name, revision: event.revision, token };
  }

  const a = {}, b = {};
  for (const role of ["contributor", "publisher", "reviewer"]) {
    a[role] = await register(tenantA, "A", role);
    b[role] = await register(tenantB, "B", role);
  }

  const proposal = {
    kind: "review", slug: `synthetic-tenant-${run}`, disagreementId: historic.disagreementId, hypothesisId: historic.hypothesisId,
    parent: historic.parent, basisEvaluation: historic.basis.slug, proposal: historic.proposal, evidenceNeeded: historic.evidenceNeeded,
  };
  const create = (actor, status = 201, body = proposal) => request(revisions, status, { token: actor.token, body });
  const reviewA = await create(a.contributor);
  const reviewB = await create(b.contributor);
  assert.notEqual(reviewA.id, reviewB.id);
  assert.equal(reviewA.provenance.contributorId, a.contributor.id);
  assert.equal(reviewA.provenance.author, a.contributor.name);
  assert.equal(reviewB.provenance.contributorId, b.contributor.id);
  await create(a.contributor, 409);
  await create(a.contributor, 400, { ...proposal, tenantId: tenantB });

  const read = (id, status, options) => request(`${revisions}?reviewId=${id}`, status, options);
  assert.deepEqual(await read(reviewA.id, 200, { token: a.publisher.token }), reviewA);
  await read(reviewA.id, 404);
  await read(reviewA.id, 404, { token: b.publisher.token, headers: { "X-Tenant-Id": tenantA } });
  await read(reviewB.id, 404, { token: a.reviewer.token });
  await read(reviewA.id, 401, { token: randomUUID() });
  assert.ok(!(await request(adu, 200)).revisions.some(({ id }) => [reviewA.id, reviewB.id].includes(id)));
  await request(replay, 404, { body: { kind: "policy-research-review", version: 1, reviewId: reviewA.id, evaluationId: randomUUID() } });

  const privateRows = async (client) => (await client.query(
    "select id from scientific_knowledge.research_revision_reviews where id = any($1::uuid[])",
    [[reviewA.id, reviewB.id]],
  )).rows.map(({ id }) => id);
  assert.deepEqual(await asContributor(writer, a.publisher, privateRows), [reviewA.id]);
  assert.deepEqual(await asContributor(writer, b.publisher, privateRows), [reviewB.id]);
  assert.deepEqual(await privateRows(writer), []);
  assert.deepEqual(await privateRows(reader), []);
  assert.deepEqual(await asContributor(reader, a.publisher, privateRows), []);
  await assert.rejects(writer.query("select tenant_id from knowledge_governance.adu_revision_memberships"), { code: "42501" });
  await assert.rejects(asContributor(writer, b.contributor, (client) => client.query(`
    insert into scientific_knowledge.research_revision_reviews
      (disagreement_id, hypothesis_id, slug, basis_evaluation_id, parent_release_id, proposal, evidence_needed,
        author, source, rationale, contributor_id, tenant_id)
    select disagreement_id, hypothesis_id, slug || '-forged', basis_evaluation_id, parent_release_id, proposal,
      evidence_needed, author, source, rationale, contributor_id, $2
    from scientific_knowledge.research_revision_reviews where id = $1
  `, [reviewB.id, tenantA])), { code: "42501" });
  await assert.rejects(asContributor(writer, b.publisher, (client) => client.query(`
    insert into scientific_knowledge.research_revision_candidates
      (review_id, release_id, evaluation_id, contributor_id, authorization_role)
    values ($1, $2, $3, $4, 'publisher')
  `, [reviewA.id, historic.candidate.release.id, historic.candidate.evaluationId, b.publisher.id])), { code: "42501" });

  const successor = await request(`/api/knowledge/releases/${historic.candidate.release.id}`, 200);
  const publication = {
    kind: "candidate", reviewId: reviewA.id, decision: "publish-candidate", parent: reviewA.parent,
    basisEvaluationId: reviewA.basis.id, title: "Synthetic tenant replay", specification: successor.snapshot.structuralModel.specification,
  };
  await create(b.publisher, 404, publication);
  await create(a.contributor, 403, publication);
  await create(a.publisher, 404, { ...publication, reviewId: historic.id });
  const published = await create(a.publisher, 201, publication);
  assert.equal(published.candidate.provenance.contributorId, a.publisher.id);
  assert.equal(published.candidate.authorizationRole, "publisher");
  assert.deepEqual(await read(reviewA.id, 200), published);
  assert.deepEqual(await read(reviewA.id, 200, { token: b.reviewer.token }), published);
  assert.deepEqual(await privateRows(reader), [reviewA.id]);
  await read(reviewB.id, 404);
  await create(b.publisher, 404, publication);

  const decision = {
    kind: "decision", reviewId: reviewA.id, decision: "retain-parent", candidate: published.candidate.release,
    evaluationId: published.candidate.evaluationId,
  };
  await create(b.reviewer, 404, decision);
  await create(a.publisher, 403, decision);
  await assert.rejects(asContributor(writer, b.reviewer, (client) => client.query(`
    insert into scientific_knowledge.research_revision_decisions
      (review_id, parent_release_id, candidate_release_id, evaluation_id, decision, author, source, rationale, contributor_id, authorization_role)
    values ($1, $2, $3, $4, 'retain-parent', $5, 'Synthetic test', 'Synthetic test', $6, 'reviewer')
  `, [reviewA.id, published.parent.id, decision.candidate.id, decision.evaluationId, b.reviewer.name, b.reviewer.id])), { code: "42501" });
  const decided = await create(a.reviewer, 201, decision);
  assert.equal(decided.decision.provenance.contributorId, a.reviewer.id);
  assert.equal(decided.decision.authorizationRole, "reviewer");
  assert.deepEqual(await read(reviewA.id, 200), decided);
  assert.deepEqual(await read(historic.id, 200), historic);
  const result = await request(replay, 200, { body: { kind: "policy-research-review", version: 1,
    reviewId: reviewA.id, evaluationId: decision.evaluationId } });
  assert.equal(result.matches, true);
  assert.deepEqual(result.decision, decided.decision);
  assert.deepEqual(result.comparison.inputs, published.candidate.comparisonInputs);

  await admin.query("update knowledge_governance.adu_revision_memberships set active = false where contributor_id = $1", [b.contributor.id]);
  await read(reviewB.id, 404, { token: b.contributor.token });
  await create(b.contributor, 403, { ...proposal, slug: `${proposal.slug}-disabled` });

  await t.test("production identity preserves contributor roles and tenant ownership through revocation and recovery", async (identityTest) => {
    const identity = await startAduIdentityFixture(identityTest, readerUrl, writerUrl);
    const call = (path, status, options) => request(path, status, { ...options, baseUrl: identity.baseUrl });
    const getReview = (id, status, token) => call(`${revisions}?reviewId=${id}`, status, { token });
    const submit = (status, token, body) => call(revisions, status, { token, body });
    const links = "knowledge_governance.adu_revision_identities";
    async function link(principal, subject = randomUUID()) {
      const { rows: [{ id: bindingId }] } = await admin.query(`
        insert into ${links} (contributor_id, issuer, subject, link_reason)
        values ($1, $2, $3, 'Verified synthetic identity') returning id
      `, [principal.id, identity.issuer, subject]);
      return { ...principal, bindingId, subject, token: identity.issue(subject) };
    }

    const proposer = await link(a.contributor);
    const publisher = await link(a.publisher);
    const reviewer = await link(a.reviewer);
    const otherPublisher = await link(b.publisher);
    const otherReviewer = await link(b.reviewer);
    const externalProposal = { ...proposal, slug: `${proposal.slug}-identity` };
    await submit(403, a.contributor.token, externalProposal);
    await submit(403, adminToken, externalProposal);
    await getReview(reviewB.id, 404, b.publisher.token);
    await call("/api/knowledge/contributors", 401, { token: proposer.token });

    const invalidClaims = [
      { iss: "https://untrusted.example" }, { aud: ["different-resource"] }, { scope: "adu:revisions-other" },
      { exp: Math.floor(Date.now() / 1000) - 1 }, { nbf: Math.floor(Date.now() / 1000) + 600 },
      { token_type: "Refresh" }, { sub: randomUUID() },
    ];
    for (const claims of invalidClaims) {
      await submit(401, identity.issue(proposer.subject, claims), externalProposal);
    }

    const externalReview = await submit(201, proposer.token, externalProposal);
    assert.equal(externalReview.provenance.contributorId, a.contributor.id);
    assert.equal(externalReview.provenance.author, a.contributor.name);
    await getReview(externalReview.id, 404);
    await getReview(externalReview.id, 404, otherPublisher.token);
    await getReview(reviewB.id, 404, proposer.token);
    assert.deepEqual(await getReview(reviewB.id, 200, otherPublisher.token), reviewB);
    await read(externalReview.id, 404, { token: a.contributor.token });

    const externalPublication = { ...publication, reviewId: externalReview.id, title: "Synthetic provider-authenticated revision" };
    await submit(403, identity.issue(proposer.subject, { role: "administrator", tenant_id: tenantA }), externalPublication);
    await submit(404, otherPublisher.token, externalPublication);
    const publishedExternally = await submit(201, publisher.token, externalPublication);
    assert.equal(publishedExternally.candidate.provenance.contributorId, a.publisher.id);
    assert.equal(publishedExternally.candidate.authorizationRole, "publisher");
    const externalDecision = { ...decision, reviewId: externalReview.id, candidate: publishedExternally.candidate.release,
      evaluationId: publishedExternally.candidate.evaluationId };
    await submit(404, otherReviewer.token, externalDecision);
    const decidedExternally = await submit(201, reviewer.token, externalDecision);
    assert.equal(decidedExternally.decision.provenance.contributorId, a.reviewer.id);
    assert.equal(decidedExternally.decision.authorizationRole, "reviewer");

    const draft = await submit(201, proposer.token, { ...externalProposal, slug: `${proposal.slug}-recovery` });
    const draftRows = (client) => client.query("select id from scientific_knowledge.research_revision_reviews where id = $1", [draft.id]);
    assert.equal((await asContributor(writer, proposer, draftRows)).rowCount, 1);
    assert.equal((await asContributor(writer, { ...otherPublisher, bindingId: proposer.bindingId }, draftRows)).rowCount, 0);
    assert.equal((await asContributor(reader, proposer, draftRows)).rowCount, 0);

    identity.revoke(proposer.token);
    await getReview(draft.id, 401, proposer.token);
    const replacementSession = identity.issue(proposer.subject);
    assert.deepEqual(await getReview(draft.id, 200, replacementSession), draft);

    await admin.query(`update ${links} set revoked_at = clock_timestamp(), revoked_by = session_user,
      revoke_reason = 'Synthetic credential recovery drill' where id = $1`, [proposer.bindingId]);
    await getReview(draft.id, 401, replacementSession);
    await read(draft.id, 404, { token: a.contributor.token });
    assert.equal((await asContributor(writer, proposer, draftRows)).rowCount, 0);
    await assert.rejects(admin.query(`update ${links} set revoked_at = null, revoked_by = null, revoke_reason = null where id = $1`,
      [proposer.bindingId]), { code: "23514" });
    await assert.rejects(link(b.contributor, proposer.subject), { code: "23505" });

    const recovered = await link(a.contributor);
    assert.deepEqual(await getReview(draft.id, 200, recovered.token), draft);
    await getReview(draft.id, 401, replacementSession);
    await getReview(reviewB.id, 404, recovered.token);
    const recoveredProposal = await submit(201, recovered.token, { ...externalProposal, slug: `${proposal.slug}-recovered` });
    assert.equal(recoveredProposal.provenance.contributorId, draft.provenance.contributorId);
    assert.equal(recoveredProposal.provenance.author, draft.provenance.author);

    await request("/api/knowledge/contributors", 201, { token: adminToken, body: {
      kind: "change-role", contributorId: recovered.id, expectedRevision: recovered.revision, role: "reviewer",
    } });
    await submit(403, recovered.token, { ...externalProposal, slug: `${proposal.slug}-after-role-change` });
    assert.equal((await asContributor(writer, recovered, draftRows)).rowCount, 0);
    assert.deepEqual(await getReview(draft.id, 200, recovered.token), draft);

    const replayRequest = { kind: "policy-research-review", version: 1, reviewId: externalReview.id, evaluationId: externalDecision.evaluationId };
    identity.setAvailable(false);
    await getReview(draft.id, 503, recovered.token);
    assert.deepEqual(await getReview(externalReview.id, 200), decidedExternally);
    const archived = await call(replay, 200, { body: replayRequest });
    assert.equal(archived.matches, true);
    assert.deepEqual(archived.decision, decidedExternally.decision);
    assert.deepEqual(archived.comparison.inputs, publishedExternally.candidate.comparisonInputs);
  });
});
