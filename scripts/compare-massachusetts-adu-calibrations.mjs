import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [calibrationId, version] = process.argv.slice(2);
assert.ok(calibrationId && /^[1-9][0-9]*$/.test(version ?? ""),
  "Supply the Massachusetts rent calibration ID and its exact version.");
const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const scope = { domain: "housing-affordability", framework: "ma-adu-acs-rent-calibration-succession" };
const comparisonSlug = "massachusetts-adu-acs-rent-held-out-v1";
const query = new URLSearchParams(scope);
const provenance = {
  source: "Pinned Massachusetts ACS B25058 and B25064 rent calibration",
  rationale: "Compare fixed fitted coefficients with coefficient uncertainty for the same held-out contract and gross rent observations.",
};

async function read(path, optional = false) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(20_000) });
  const body = await response.json();
  if (optional && response.status === 404) return undefined;
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

async function post(path, input, publish = true) {
  const response = await fetch(new URL(path, base), { method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { "Content-Type": "application/json", ...(publish && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(publish ? { ...provenance, ...input } : input) });
  const body = await response.json();
  assert.equal(response.status, publish ? 201 : 200, JSON.stringify(body));
  return body;
}

const fit = await read(`mapping-calibrations/${calibrationId}?version=${version}`);
const { snapshot } = fit;
assert.equal(snapshot.method.version, 2, "The successor requires a covariance-aware affine fit.");
assert.deepEqual(snapshot.validation.map(({ target }) => target.observation.coverage?.referencePeriod.start.slice(0, 4)), ["2024", "2025"]);
assert.ok(snapshot.validation.every(({ source, target }) =>
  source.dataset.slug === `ma-acs-${source.observation.coverage.referencePeriod.start.slice(0, 4)}-b25058` &&
  target.dataset.slug === `ma-acs-${target.observation.coverage.referencePeriod.start.slice(0, 4)}-b25064`),
"Supply the Massachusetts contract-to-gross-rent fit.");
const { population, geography, temporalResolution } = snapshot.validation[0].source.observation.coverage;
assert.equal(geography.code, "0400000US25");

const pinRelease = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
const calibration = { id: fit.id, version: fit.version };
const endpoint = ({ release, entityId }) => ({ releaseId: release.id, entityId });
const { offset, scale, noiseVariance } = snapshot.estimates;
const mapping = {
  source: endpoint(snapshot.source), target: endpoint(snapshot.target), transformation: { offset, scale, noiseVariance }, calibration,
  compatibility: { population, geography, temporalResolution, sourceUnit: "usd", targetUnit: "usd", unitMapping: "affine",
    semanticCorrespondence: "Contract and gross rent are medians for the same statewide cash-renter population. Gross rent includes separately paid utilities and fuels.",
    interpretation: "This is a descriptive relationship between contemporaneous Massachusetts rent medians in ACS-vintage dollars." },
};
const baselineManifest = {
  version: 2, components: [snapshot.source, snapshot.target].map(({ release, entityId }) => ({ release, variableIds: [entityId] })),
  mappings: [mapping], assumptions: "The fitted offset, slope and residual variance are fixed at their archived estimates.",
};
const successorManifest = { ...baselineManifest, mappings: [{ ...mapping, coefficientUncertainty: "gaussian-quadrature-v1" }],
  assumptions: "Integrate the fitted offset and slope uncertainty using the archived covariance. Keep the same fitted residual variance." };

let graph = await read(`graph?${query}`, true);
if (!graph || !graph.claims.length) {
  const domainId = snapshot.validation[0].target.domainId;
  const framework = graph?.framework ?? await post("frameworks", { domainId, slug: scope.framework, name: "Massachusetts ACS rent calibration comparison" });
  const problem = await post("definitions", { domainId, entityKind: "problem", label: "Massachusetts gross-rent prediction",
    description: "Assess how fitted coefficient uncertainty affects predictions from observed statewide contract rent." });
  const claim = await post("claims", { domainId, status: "hypothesized",
    proposition: "Accounting for uncertainty in the contract-to-gross-rent coefficients changes the predictive distribution of gross rent.",
    scope: "Massachusetts statewide median rent for renter-occupied units paying cash rent.",
    participants: [{ entityId: problem.entityId, role: "problem" }] });
  await post("membership", { frameworkId: framework.id, expectedRevision: graph?.framework.revision ?? 1,
    definitions: [{ entityId: problem.entityId, definitionId: problem.definitionId, revision: problem.revision, role: "adopts" }],
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
  graph = await read(`graph?${query}`);
}

const { releases } = await read(`releases?${query}`);
async function publish(version, title, composition) {
  const existing = releases.find((entry) => entry.version === version);
  if (!existing) return post("releases", { ...scope, revision: graph.framework.revision, title, composition });
  const release = await read(`releases/${existing.id}`);
  const { evidenceCoverageVersion, validation, ...manifest } = release.snapshot.composition;
  assert.equal(evidenceCoverageVersion, 1);
  assert.equal(validation.domainCount, 2);
  assert.deepEqual(manifest, composition, "The existing case release must pin the requested calibration and mode.");
  return release;
}
const baseline = await publish(1, "Massachusetts rent calibration baseline", baselineManifest);
if (!releases.some(({ version }) => version === 2) && graph.framework.revision === baseline.frameworkRevision) {
  await post("membership", { frameworkId: graph.framework.id, expectedRevision: graph.framework.revision,
    definitions: graph.entities.map(({ id, definition, membershipRole }) =>
      ({ entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole })),
    claims: graph.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })), claimLinks: [] });
  graph = await read(`graph?${query}`);
}
const successor = await publish(2, "Massachusetts rent calibration with coefficient uncertainty", successorManifest);
assert.equal(successor.previousReleaseId, baseline.id);

const path = `composition-comparisons?slug=${comparisonSlug}`;
const comparison = await read(path, true) ?? await post("composition-comparisons", {
  slug: comparisonSlug, baseline: pinRelease(baseline), successor: pinRelease(successor), validationCalibration: calibration,
});
const { inputs } = comparison.snapshot;
assert.deepEqual(inputs.baseline, pinRelease(baseline));
assert.deepEqual(inputs.successor, pinRelease(successor));
assert.deepEqual(inputs.validationCalibration, calibration);
assert.deepEqual(await post("inference/comparison/replay", inputs, false), comparison.snapshot);
console.log(JSON.stringify({ url: new URL(path, base).href, id: comparison.id, ...comparison.snapshot }, null, 2));
