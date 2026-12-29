import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
const use = "massachusetts-2025-net-additional-occupied-adus";

async function request(path, init, status = 200) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(20_000), ...init });
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

const { snapshot } = await request("structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
const stock = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
assert.ok(stock && stock.observation.rowKey === "0400000US25", "Expected the Massachusetts statewide recent-stock anchor.");
const forecasts = await Promise.all(snapshot.forecasts.map(async ({ release }) => {
  const published = await request(`releases/${release.id}`);
  assert.equal(published.snapshotSha256, release.snapshotSha256);
  assert.ok(published.snapshot.structuralEvidence.some(({ id }) => id === stock.id), "Each forecast must pin the stock anchor.");
  const measurement = published.snapshot.gaussianMeasurements.find(({ target, observationTarget }) =>
    (observationTarget ?? target).entityId === stock.target.entityId);
  assert.ok(measurement, "Each forecast must publish a recent-stock observation channel.");
  return { release: { id: release.id, snapshotSha256: release.snapshotSha256 }, measurement };
}));
const [first, ...others] = forecasts;
assert.ok(first, "Expected a published ADU forecast measurement.");
const calibration = ({ measurementModel, ...channel }) => channel;
for (const { measurement } of others) assert.deepEqual(calibration(measurement), calibration(first.measurement));

const published = await request(`measurement-validations?${new URLSearchParams({ releaseId: first.release.id, use })}`);
let record = published.validations.find(({ snapshot: { measurement } }) =>
  (measurement.observationTarget ?? measurement.target).entityId === stock.target.entityId);
if (!record) {
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const census = { label: "2024 ACS 1-Year Estimates, B25034 Massachusetts row", url: stock.dataset.sourceUrl };
  const rule = { label: "Massachusetts protected-use ADU law and Boston coverage", url: "https://www.mass.gov/info-details/accessory-dwelling-unit-adu-faqs" };
  const reporting = { label: "Massachusetts July 2025 municipal ADU survey", url: "https://www.mass.gov/info-details/how-hlc-is-tracking-housing-production" };
  record = await request("measurement-validations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      release: first.release, observationEntityId: stock.target.entityId, proxyEvidenceIds: [stock.id], referenceEvidenceIds: [],
      intendedUse: {
        slug: use, quantity: "Net additional occupied ADUs in the 2025 protected-use policy scenario", unit: "occupied ADUs",
        population: "Occupied qualifying ADUs contributing net additions to the housing stock",
        geography: snapshot.policy.jurisdiction,
        referencePeriod: { start: snapshot.policy.effectiveDate, end: "2025-12-31" },
      },
      findings: [
        { dimension: "construct", status: "mismatch",
          rationale: "B25034 measures structure age. The released stock percentage divides all units in structures built in 2020 or later by all housing units. It pools ADUs with other units and has no ADU or net-additions field. The released supply loading is illustrative.",
          sources: [census, { label: "Census housing survey concepts and structure age", url: "https://www2.census.gov/programs-surveys/acs/methodology/design_and_methodology/2024/acs_design_methodology_report_2024.pdf#page=103" }] },
        { dimension: "population", status: "mismatch",
          rationale: "The ACS denominator covers occupied and vacant housing units of all types. The intended quantity counts occupied protected-use ADUs that add to the stock. Certificates of occupancy indicate clearance for occupancy; actual occupancy and net additions still need to be measured.",
          sources: [census, reporting] },
        { dimension: "geography", status: "mismatch",
          rationale: "The pinned ACS row is statewide and includes Boston. The case covers municipalities governed by the protected-use rule and excludes Boston, which has separate zoning authority.",
          sources: [census, rule] },
        { dimension: "temporal", status: "mismatch",
          rationale: "The pinned ACS value was observed in 2024 and its structure-age band begins in 2020. The case needs additions during the 2025 policy window. The 2025 vintage still uses a 2020-or-later band.",
          sources: [census, rule, { label: "2025 ACS B25034 variable definitions", url: "https://api.census.gov/data/2025/acs/acs1/groups/B25034.html" }] },
        { dimension: "criterion", status: "insufficient-evidence",
          rationale: "The July survey found about 70 certificates among respondents, with 67% of municipalities responding. The 1,224 first-year count covers permits or approvals, and the later 2,084 total includes approvals in 2026. These data leave actual net additional occupied ADUs for the case scope and period unmeasured. The 1,600 figure is a scenario assumption.",
          sources: [reporting,
            { label: "Massachusetts first-year ADU approvals", url: "https://www.mass.gov/news/governor-healey-announces-more-than-1200-adus-approved-in-first-year-with-more-to-come" },
            { label: "Massachusetts ADU approvals through June 2026", url: "https://www.mass.gov/news/more-than-2000-adus-approved-under-governor-healeys-housing-bill" }] },
      ],
      conclusion: "The 2024 ACS recent-stock share can describe the statewide housing-stock baseline. It cannot quantify net additional occupied ADUs in the 2025 protected-use policy scenario.",
      source: "U.S. Census Bureau ACS B25034 and Massachusetts HLC protected-use ADU documentation and reporting",
      rationale: "Distinguish the stock measure used in the illustrative supply scenario from a direct or empirically validated measure of its occupied-ADU input.",
    }),
  }, 201);
}

const path = `measurement-validations/${record.id}?version=${record.version}`;
assert.deepEqual(await request(path), record);
console.log(JSON.stringify({ id: record.id, version: record.version, status: record.snapshot.status,
  conclusion: record.snapshot.conclusion, release: record.snapshot.release, proxyEvidenceId: stock.id,
  findings: record.snapshot.findings.map(({ dimension, status }) => ({ dimension, status })),
  url: new URL(path, base).href }, null, 2));
