import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const year = Number(new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/New_York" }).format(new Date())) + 1;
const forecastSlug = "massachusetts-adu-outcome-evaluation-fixture-v2";
const evaluationSlug = "synthetic-multi-outcome-evaluation";
const forecasts = "/api/knowledge/intervention-forecasts";
const evaluations = `${forecasts}/evaluations`;
const source = "Massachusetts ADU outcome evaluation verification fixture";

async function request(path, { body, query, allowMissing = false } = {}) {
  const url = new URL(path, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source, ...body }),
    }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const { snapshot: replay } = await request("/api/knowledge/structural-intervention-evaluations", {
  query: { slug: "massachusetts-adu-2025-replay" },
});
const slots = [
  { slug: "rent-burden", transformation: "rent-burden-30-plus", measure: "Statewide rent burden", template: "acs-2025-massachusetts-rent-burden",
    coverageGaps: [{ dimension: "geography", detail: "The statewide ACS geography includes Boston, outside the by-right reform’s jurisdiction." }] },
  { slug: "recent-stock", transformation: "recent-housing-stock-share", measure: "Recent housing stock share", template: "acs-2024-recent-housing-stock",
    coverageGaps: [{ dimension: "population", detail: "The stock proxy covers occupied and vacant housing units. Net additional occupied ADUs require a separate measure." }] },
  { slug: "mortgage-rate", transformation: "annual-30-year-rate", measure: "National 30-year mortgage rate", template: null,
    coverageGaps: [{ dimension: "geography", detail: "The registered financing proxy is national. A Massachusetts-specific financing measure is outside its coverage." }] },
];
const registration = await request(forecasts, { query: { slug: forecastSlug }, allowMissing: true }) ?? await request(forecasts, { body: {
  slug: forecastSlug, population: "Massachusetts renter households and housing units, with national financing context.",
  geography: "Statewide Massachusetts housing measures include Boston. The by-right policy excludes Boston. Financing context is national.",
  intervention: "The original pinned ADU supply scenario, used here to verify forecast scoring with synthetic follow-up observations.",
  comparisonCondition: "Use each model’s conditioned baseline assignments.",
  timeHorizon: { start: `${year}-01-01`, end: `${year}-12-31` },
  scenario: replay.scenario,
  scoring: "absolute-error-and-95-percent-coverage-v1",
  anchorEvidenceIds: replay.anchorEvidence.map(({ id }) => id),
  releases: replay.forecasts.map(({ release: { id, snapshotSha256 } }) => ({ id, snapshotSha256 })),
  outcomes: slots.map(({ slug, transformation, measure }) => ({
    slug, anchorEvidenceId: replay.anchorEvidence.find(({ observation }) => observation.transformationSlug === transformation).id,
    measure, collectionPeriod: slug === "recent-stock" ? `Illustrative July ${year} stock snapshot` : `January through December ${year}`,
    sourceUrl: `https://example.org/amp-fixtures/massachusetts-adu/v2/${year}/${slug}`,
  })),
  rationale: "Verify multi-outcome scoring with the original ADU releases and explicitly synthetic outcome sources.",
} });

const implementationPath = `${forecasts}/implementation`;
const reportSlug = "archived-rollout-coverage";
const report = await request(implementationPath, { query: { forecastSlug, reportSlug }, allowMissing: true });
if (!report) await request(implementationPath, { body: {
  forecastSlug, slug: reportSlug, kind: "historical-context", periodStart: replay.policy.effectiveDate, periodEnd: "2026-02-05",
  sourceUrl: replay.policy.implementationSourceUrl, implementation: replay.policy.implementation, measurements: [],
  unknowns: [{ item: "Net additional occupied ADUs", reason: "Early rollout reporting measures permits and certificates at different stages." }],
  deviations: [{ assumption: "Coverage aligned with statewide ACS", status: "confirmed",
    explanation: "The by-right reform excludes Boston, which the statewide ACS row includes." }],
  coverageGaps: [{ dimension: "geography", excluded: "Boston lies outside the policy jurisdiction.",
    implication: "The statewide measures include areas outside the policy scope." }],
  rationale: "Pin the archived policy coverage statement alongside the synthetic scoring exercise.",
} });

const outcomeInputs = await Promise.all(slots.map(async ({ slug, template, coverageGaps }) => {
  const expected = registration.protocol.outcomes.find((outcome) => outcome.slug === slug);
  if (!template) return { outcome: slug, status: "missing", reason: "not-collected",
    detail: "The verification fixture deliberately omits the national mortgage-rate observation.", coverageGaps };
  const data = JSON.parse(await readFile(new URL(`../examples/${template}.json`, import.meta.url), "utf8"));
  const [header, ...rows] = data.sourceText.trimEnd().split(/\r?\n/);
  const selected = rows.find((row) => row.startsWith(`${expected.rowKey}|`));
  const values = selected.split("|");
  const column = slug === "recent-stock" ? "B25034_E002" : "B25070_E010";
  const index = header.split("|").indexOf(column);
  values[index] = String(Number(values[index]) + 1000);
  const datasetSlug = `massachusetts-adu-outcome-fixture-v2-${slug}`;
  const version = await request("/api/knowledge/datasets", {
    query: { domain: "housing-affordability", slug: datasetSlug, version: 1 }, allowMissing: true,
  }) ?? await request("/api/knowledge/datasets", { body: {
    ...data, slug: datasetSlug, label: `Synthetic ADU evaluation fixture · ${expected.measure}`,
    sourceText: [header, values.join("|"), ""].join("\n"),
    metadata: {
      ...data.metadata, sourceUrl: expected.sourceUrl, collectionPeriod: expected.collectionPeriod,
      sourceRelease: "Synthetic verification fixture v1", sourceSelection: "One Massachusetts-format row with an intentionally modified count.",
      samplingMethod: "Synthetic example derived from archived table structure.",
      geographicScope: "A Massachusetts statewide row including Boston is represented.",
      missingness: "The selected fixture inputs are present.",
      limitations: "Synthetic follow-up data for software verification. The values do not represent published ACS outcome estimates.",
    },
    rationale: "Supply versioned, explicitly synthetic input for the registered outcome.",
  } });
  const { records: [evidence] } = await request("/api/knowledge/dataset-evidence", { body: {
    datasetId: version.datasetId, datasetVersion: version.version, target: expected.target,
    rowKeys: [expected.rowKey], transformationSlug: expected.transformation.slug,
    rationale: "Pin the synthetic observation used by both forecasts.",
  } });
  return { outcome: slug, status: "observed", evidenceId: evidence.id, coverageGaps };
}));

const evaluation = await request(evaluations, { query: { forecastSlug, slug: evaluationSlug }, allowMissing: true }) ??
  await request(evaluations, { body: {
    forecastSlug, slug: evaluationSlug, outcomes: outcomeInputs,
    limitations: "Synthetic verification using real archived ADU model releases and baselines. Scores exercise predictive error and interval coverage without estimating the effect of the reform.",
    rationale: "Verify shared evidence, independent outcome scores, a missing outcome, and visible coverage gaps.",
  } });
assert.deepEqual(evaluation.snapshot.outcomes.map(({ status }) => status), ["scored", "scored", "missing"]);
for (const outcome of evaluation.snapshot.outcomes.filter(({ status }) => status === "scored")) {
  assert.equal(outcome.scores.length, 2);
  assert.equal(outcome.comparisonInputs.version, 2);
  assert.equal(outcome.comparisonInputs.outcome.id, outcome.evidence.id);
  assert.equal(outcome.comparisonInputs.outcome.dataset.version, 1);
}
const revisedSlug = `${evaluationSlug}-reissued-stock`;
const stock = evaluation.snapshot.outcomes.find(({ outcome }) => outcome.slug === "recent-stock");
const datasetSlug = stock.evidence.dataset.slug;
const datasetPath = "/api/knowledge/datasets";
const domain = "housing-affordability";
const stockVersion = await request(datasetPath, { query: { domain, slug: datasetSlug, version: 1 } });
const [header, row] = stockVersion.sourceText.trimEnd().split("\n");
const values = row.split("|");
const stockColumn = header.split("|").indexOf("B25034_E002");
values[stockColumn] = String(Number(values[stockColumn]) + 500);
const reissued = await request(datasetPath, { query: { domain, slug: datasetSlug, version: 2 }, allowMissing: true }) ??
  await request(datasetPath, { body: {
    domain, slug: datasetSlug, expectedVersion: 1, label: stockVersion.label, transformations: stockVersion.transformations,
    sourceText: `${header}\n${values.join("|")}\n`,
    metadata: { ...stockVersion.metadata, sourceRelease: "Synthetic verification fixture v2" },
    rationale: "Reissue the synthetic stock measurement to verify preservation of the original evaluation.",
  } });
const { records: [updatedStock] } = await request("/api/knowledge/dataset-evidence", { body: {
  datasetId: reissued.datasetId, datasetVersion: reissued.version, target: stock.outcome.target,
  rowKeys: [stock.outcome.rowKey], transformationSlug: stock.outcome.transformation.slug,
  rationale: "Pin the reissued synthetic stock evidence.",
} });
const revised = await request(evaluations, { query: { forecastSlug, slug: revisedSlug }, allowMissing: true }) ??
  await request(evaluations, { body: {
    forecastSlug, slug: revisedSlug, supersedesSlug: evaluation.slug, limitations: evaluation.snapshot.limitations,
    outcomes: outcomeInputs.map((entry) => entry.outcome === "recent-stock" ? { ...entry, evidenceId: updatedStock.id } : entry),
    rationale: "Evaluate the same frozen predictions with the reissued synthetic stock observation.",
  } });
assert.equal(revised.supersedesId, evaluation.id);
assert.equal(revised.snapshot.outcomes.find(({ outcome }) => outcome.slug === "recent-stock").evidence.dataset.version, 2);
assert.deepEqual(await request(evaluations, { query: { forecastSlug, slug: evaluationSlug } }), evaluation);

const query = new URLSearchParams({ forecast: forecastSlug, evaluation: evaluationSlug });
console.log(new URL(`/policy-lab/evaluations?${query}`, base).href);
