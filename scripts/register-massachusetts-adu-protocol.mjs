import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const adu = "/api/knowledge/adu-forecasts";
const generic = "/api/knowledge/intervention-forecasts";
const initialSlug = "massachusetts-adu-protocol-verification";
const amendmentSlug = `${initialSlug}-clarified`;
const multipleSlug = "massachusetts-adu-protocol-multiple-outcomes";
const year = Number(new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/New_York" }).format(new Date())) + 1;

async function request(path, { body, allowMissing = false } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source: "Massachusetts ADU protocol verification", ...body }),
    }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const { snapshot: replay } = await request("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
const anchorEvidenceIds = replay.anchorEvidence.map(({ id }) => id);
const [firstReleaseId, secondReleaseId] = replay.forecasts.map(({ release }) => release.id);
const scenario = {
  ...replay.scenario,
  assumptions: "Illustrative forecast protocol using the original 2024 anchors and the original fixed ADU supply scenario. Hold financing at the model's conditioned baseline.",
};
const original = await request(`${adu}?slug=${initialSlug}`, { allowMissing: true }) ?? await request(adu, { body: {
  action: "register", slug: initialSlug, outcomeYear: year, firstReleaseId, secondReleaseId, anchorEvidenceIds, scenario,
  rationale: "Verify that the prospective registration freezes the intervention protocol and forecast.",
} });
const amended = await request(`${adu}?slug=${amendmentSlug}`, { allowMissing: true }) ?? await request(adu, { body: {
  action: "register", slug: amendmentSlug, supersedesSlug: original.slug, outcomeYear: original.snapshot.outcome.year,
  firstReleaseId, secondReleaseId, anchorEvidenceIds,
  scenario: { ...scenario, assumptions: `${scenario.assumptions} The outcome aggregates Boston with municipalities covered by the intervention.` },
  rationale: "Clarify the interpretation of the statewide outcome in a separate registration.",
} });
assert.equal(amended.supersedesId, original.id);
assert.notEqual(amended.snapshot.protocol.scenario.assumptions, original.snapshot.protocol.scenario.assumptions);
assert.deepEqual((await request(`${adu}?slug=${initialSlug}`)).snapshot, original.snapshot);

const standard = await request(`${generic}?slug=${initialSlug}`);
assert.deepEqual(standard.protocol, original.snapshot.protocol);
assert.deepEqual(standard.predictions[0].forecasts, original.snapshot.forecasts);
const protocol = standard.protocol;
const [rent] = protocol.outcomes;
const stock = replay.anchorEvidence.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
if (!stock) throw new Error("The original ADU replay must include the housing stock measure.");

const outcomeYear = original.snapshot.outcome.year;
const multiple = await request(`${generic}?slug=${multipleSlug}`, { allowMissing: true }) ?? await request(generic, { body: {
  slug: multipleSlug, population: protocol.population, geography: protocol.geography,
  intervention: protocol.intervention, comparisonCondition: protocol.comparisonCondition,
  timeHorizon: protocol.timeHorizon, scenario: protocol.scenario, scoring: protocol.scoring, anchorEvidenceIds,
  releases: [protocol.models[0].release],
  outcomes: [
    { slug: rent.slug, anchorEvidenceId: rent.anchorEvidenceId, measure: rent.measure,
      collectionPeriod: rent.collectionPeriod, sourceUrl: rent.sourceUrl },
    { slug: "recent-housing-stock", anchorEvidenceId: stock.id,
      measure: "Statewide share of housing units in the recent-construction category used by the released model.",
      collectionPeriod: `January through December ${outcomeYear}`,
      sourceUrl: stock.dataset.sourceUrl.replaceAll("2024", String(outcomeYear)) },
  ],
  rationale: "Exercise the generic protocol with two versioned outcome measures and one model release.",
} });
assert.deepEqual(multiple.predictions[0].forecasts[0], standard.predictions[0].forecasts[0]);
assert.deepEqual(multiple.protocol.outcomes.map(({ slug }) => slug), ["rent-burden", "recent-housing-stock"]);

console.log(new URL(`/policy-lab/massachusetts-adu?forecast=${initialSlug}#prospective-forecasts`, base).href);
console.log(new URL(`${generic}?slug=${multipleSlug}`, base).href);
