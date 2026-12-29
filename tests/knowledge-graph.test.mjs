import assert from "node:assert/strict";
import test from "node:test";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";

function requestGraph(framework, revision) {
  const url = new URL("/api/knowledge/graph", baseUrl);
  url.searchParams.set("domain", "housing-affordability");
  url.searchParams.set("framework", framework);
  if (revision !== undefined) {
    url.searchParams.set("revision", revision);
  }
  return fetch(url, { signal: AbortSignal.timeout(15_000) });
}

async function getGraph(framework, revision) {
  const response = await requestGraph(framework, revision);
  const graph = await response.json();
  assert.equal(response.status, 200, JSON.stringify(graph));
  assert.equal(response.headers.get("cache-control"), "no-store");
  return graph;
}

test("frameworks select different definitions of the same problem and preserve competing claims", async () => {
  const [supply, financing] = await Promise.all([
    getGraph("supply-constraints", "1"),
    getGraph("demand-and-financing"),
  ]);
  assert.equal(supply.domain.id, financing.domain.id);
  const supplyProblem = supply.entities.find((entity) => entity.kind === "problem");
  const financingProblem = financing.entities.find((entity) => entity.kind === "problem");
  assert.equal(supplyProblem.id, financingProblem.id);
  assert.notEqual(supplyProblem.definition.id, financingProblem.definition.id);

  const supplyClaim = supply.claims.find((claim) => claim.proposition.startsWith("Constraints"));
  const financingClaim = financing.claims.find((claim) => claim.proposition.startsWith("Changes"));
  assert.notEqual(supplyClaim.id, financingClaim.id);
  assert.equal(supplyClaim.membershipRole, "proposes");
  assert.equal(financingClaim.membershipRole, "proposes");
  assert.equal(supply.claims.find((claim) => claim.id === financingClaim.id).membershipRole, "alternative");
  const contradictions = financing.claimLinks.filter((link) => link.kind === "contradicts");
  assert.equal(contradictions.length, 1);
  assert.equal(contradictions[0].directed, false);
  assert.deepEqual(new Set([contradictions[0].fromClaimId, contradictions[0].toClaimId]),
    new Set([supplyClaim.id, financingClaim.id]));
});

test("latest and historical compositions return exact claim revisions and resolvable edges", async () => {
  const [latest, earlier] = await Promise.all([
    getGraph("supply-constraints"),
    getGraph("supply-constraints", "1"),
  ]);
  assert.equal(latest.framework.id, earlier.framework.id);
  assert.equal(latest.framework.revision, 2);
  assert.equal(earlier.framework.revision, 1);
  const newerClaim = latest.claims.find((claim) => claim.proposition.startsWith("Constraints"));
  const olderClaim = earlier.claims.find((claim) => claim.id === newerClaim.id);
  assert.equal(newerClaim.revision, 2);
  assert.equal(olderClaim.revision, 1);
  assert.notEqual(newerClaim.scope, olderClaim.scope);
  assert.equal(newerClaim.status, "hypothesized");
  assert.ok(newerClaim.provenance.rationale);
  assert.equal(latest.entities.filter((entity) => entity.kind === "intervention").length, 1);

  for (const graph of [latest, earlier]) {
    const entities = new Set(graph.entities.map((entity) => entity.id));
    const claims = new Map(graph.claims.map((claim) => [claim.id, claim.revision]));
    assert.ok(graph.claimEntities.length > 0);
    for (const edge of graph.claimEntities) {
      assert.ok(entities.has(edge.entityId));
      assert.equal(edge.claimRevision, claims.get(edge.claimId));
    }
    for (const edge of graph.claimLinks) {
      assert.equal(edge.fromClaimRevision, claims.get(edge.fromClaimId));
      assert.equal(edge.toClaimRevision, claims.get(edge.toClaimId));
      assert.ok(edge.provenance.source);
    }
  }
  assert.deepEqual(await getGraph("supply-constraints", "1"), earlier);
});

test("invalid selectors return 400 and unknown compositions return 404", async () => {
  const cases = [
    ["supply constraints", undefined, 400],
    ["supply-constraints", "1.5", 400],
    ["supply-constraints", "2147483648", 400],
    ["supply-constraints", "999", 404],
    ["unknown-framework", undefined, 404],
  ];
  for (const [framework, revision, status] of cases) {
    const response = await requestGraph(framework, revision);
    assert.equal(response.status, status);
    assert.equal(typeof (await response.json()).error, "string");
  }
});
