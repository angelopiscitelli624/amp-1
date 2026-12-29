import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
const attemptSlug = "massachusetts-2025-occupied-adu-supply-response";
const use = "massachusetts-2025-net-additional-occupied-adus";

async function request(path, { init, status = 200, optional = false } = {}) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(20_000), ...init });
  const body = await response.json();
  if (optional && response.status === 404) return undefined;
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

const { snapshot } = await request("structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
const stock = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
assert.ok(stock, "The evaluation must pin the recent-stock observation.");
const releases = snapshot.forecasts.map(({ release: { id, snapshotSha256 } }) => ({ id, snapshotSha256 }));

const latestPath = `calibration-attempts?slug=${attemptSlug}`;
let record = await request(latestPath, { optional: true });
if (!record) {
  const { validations } = await request(`measurement-validations?${new URLSearchParams({ releaseId: releases[0].id, use })}`);
  const review = validations.find(({ snapshot: { measurement, proxyEvidence } }) =>
    (measurement.observationTarget ?? measurement.target).entityId === stock.target.entityId &&
    proxyEvidence.some(({ id }) => id === stock.id));
  assert.equal(review?.snapshot.status, "unsupported", "Publish the unsupported recent-stock proxy review for this case first.");
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  record = await request("calibration-attempts", { status: 201, init: {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      slug: attemptSlug, releases, evidenceIds: [...snapshot.anchorEvidence, snapshot.outcome].map(({ id }) => id),
      measurementValidations: [{ id: review.id, version: review.version }],
      design: {
        parameter: "Net increase in occupied protected-use ADUs attributable to the Massachusetts by-right reform",
        predictor: "Exposure to the statewide protected-use by-right ADU reform",
        outcome: "Net additional occupied protected-use ADUs by municipality and period",
        population: "Occupied qualifying ADUs that contribute net additions to the housing stock",
        geography: snapshot.policy.jurisdiction,
        referencePeriod: { start: snapshot.policy.effectiveDate, end: "2025-12-31" },
        method: "Feasibility review for a before-and-after supply comparison with an aligned comparison cohort.",
      },
      reason: {
        code: "missing-outcome-observations",
        detail: "The released ACS recent-stock share is a pre-reform, statewide structure-age measure covering all housing units. The ACS rent-burden observations measure affordability. The state reports approvals and partial certificate counts, and actual net occupied ADU additions over the eligible geography and 2025 policy window remain unmeasured. The 1,600 occupied net additions in the case are a scenario assumption. The reviewed data also lack a matched pre-policy and comparison series of occupied ADU additions to identify the effect of the reform.",
        neededEvidence: "A de-duplicated municipal series of qualifying ADU completions, actual occupancy dates, and removals or conversions out of the occupied stock. Align coverage to the case period and eligible municipalities outside Boston. Use comparable pre-policy and comparison observations to estimate additions attributable to the reform.",
      },
      source: "Pinned Massachusetts ADU evaluation, ACS anchor and outcome observations, and the versioned recent-stock measurement review",
      rationale: "Record the point at which the ADU supply-response calibration is blocked so the research workflow can revisit it when aligned occupancy and comparison data are available.",
    }),
  } });
}
const path = `${latestPath}&version=${record.version}`;
assert.deepEqual(await request(path), record);
console.log(JSON.stringify({ slug: record.slug, version: record.version, status: record.snapshot.status,
  reason: record.snapshot.reason, releasePins: record.snapshot.releases,
  evidenceIds: record.snapshot.evidence.map(({ id }) => id), measurementValidations: record.snapshot.measurementValidations,
  url: new URL(path, base).href }, null, 2));
