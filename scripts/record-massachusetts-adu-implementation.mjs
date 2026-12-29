import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const forecastSlug = "massachusetts-adu-implementation-verification";
const reportSlug = "first-year-rollout-context";
const correctionSlug = "first-year-rollout-context-clarified";
const adu = "/api/knowledge/adu-forecasts";
const reports = "/api/knowledge/intervention-forecasts/implementation";
const year = Number(new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/New_York" }).format(new Date())) + 1;

async function request(path, { body, allowMissing = false } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source: "Archived Massachusetts ADU retrospective replay and state implementation reports", ...body }),
    }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const { snapshot: replay } = await request("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
const [firstReleaseId, secondReleaseId] = replay.forecasts.map(({ release }) => release.id);
const forecastPath = `${adu}?slug=${forecastSlug}`;
const forecast = await request(forecastPath, { allowMissing: true }) ?? await request(adu, { body: {
  action: "register", slug: forecastSlug, outcomeYear: year, firstReleaseId, secondReleaseId,
  anchorEvidenceIds: replay.anchorEvidence.map(({ id }) => id),
  scenario: {
    ...replay.scenario,
    assumptions: "Reuse the retrospective replay's 1,600 net additional occupied ADUs as an illustrative fixed supply scenario. Use the original 2024 baseline and hold financing at its conditioned level.",
  },
  rationale: "Demonstrate the link between an immutable forecast plan and separately reported historical implementation evidence.",
} });
const [approvals, certificates] = ["ADUs permitted or approved", "Certificates of occupancy in the early survey"]
  .map((label) => replay.policy.reportedResults.find((result) => result.label === label));
if (!approvals || !certificates) throw new Error("The archived ADU case must include approvals and early occupancy counts.");

const report = {
  forecastSlug, kind: "historical-context", periodStart: replay.policy.effectiveDate, periodEnd: "2026-02-05",
  sourceUrl: replay.policy.implementationSourceUrl, implementation: replay.policy.implementation,
  measurements: [
    { measure: approvals.label, value: approvals.value, unit: approvals.unit, precision: "reported",
      coverage: approvals.scope, sourceUrl: approvals.sourceUrl },
    { measure: certificates.label, value: certificates.value, unit: "certificates", precision: "approximate",
      coverage: certificates.scope, sourceUrl: certificates.sourceUrl },
  ],
  unknowns: [
    { item: "Statewide net additional occupied ADUs", reason: "The sources cover approvals and early certificates in different places and periods. A full-horizon count of net additional occupied units remains unknown." },
    { item: "Realized financing pressure", reason: "These rollout sources report zoning and ADU activity. They provide no financing measure for testing the fixed financing assumption." },
  ],
  deviations: [
    { assumption: "1,600 net additional occupied ADUs", status: "undetermined",
      explanation: "Approvals, occupancy certificates, and net occupied additions measure different stages. The available counts cannot quantify a deviation from the planned 1,600." },
    { assumption: "Alignment with the statewide ACS geography", status: "confirmed",
      explanation: "The policy geography excludes Boston, while the forecast outcome uses the statewide ACS measure including Boston." },
  ],
  coverageGaps: [
    { dimension: "geography", excluded: "Boston and any nonresponding municipalities in the early occupancy survey",
      implication: "The policy and reported occupancy coverage differ from the statewide ACS outcome." },
    { dimension: "population", excluded: "Projects without a reported certificate and households whose actual ADU occupancy was unobserved",
      implication: "The records cannot establish net additional occupied units among all households." },
    { dimension: "time", excluded: "January 2025 and the period after the early July survey for the certificate count",
      implication: "The early survey provides a partial view of the annual outcome period. Both archived sources precede this prospective forecast horizon." },
  ],
};

async function getReport(slug, body) {
  const query = new URLSearchParams({ forecastSlug, reportSlug: slug });
  return (await request(`${reports}?${query}`, { allowMissing: true }))?.report ??
    request(reports, { body: { ...body, slug } });
}

const original = await getReport(reportSlug, {
  ...report, rationale: "Record the archived implementation context against the frozen illustrative protocol.",
});
const corrected = await getReport(correctionSlug, {
  ...report, supersedesSlug: original.slug,
  measurements: [report.measurements[0], {
    ...report.measurements[1], coverage: `${certificates.scope} Treat the count as approximate and limited to reporting jurisdictions.`,
  }],
  rationale: "Clarify the early survey’s response coverage while preserving the earlier report and both published counts.",
});
assert.equal(corrected.supersedesId, original.id);
assert.deepEqual((await request(forecastPath)).snapshot, forecast.snapshot);
console.log(new URL(`/policy-lab/massachusetts-adu?forecast=${forecastSlug}#implementation-${correctionSlug}`, base).href);
