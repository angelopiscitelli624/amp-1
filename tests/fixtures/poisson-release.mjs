import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function preparePoissonFixture(request, example, label, collectionPeriodFor = () => undefined) {
  const domain = await request("domains", 201, { slug: `poisson-${randomUUID()}`, name: label });
  const framework = await request("frameworks", 201, { domainId: domain.id, slug: "count-forecast", name: label });
  const scope = { domain: domain.slug, framework: framework.slug, revision: 2 };
  async function define(entityKind, label) {
    const { entityId, definitionId, revision } = await request("definitions", 201, {
      domainId: domain.id, entityKind, label, description: label,
    });
    return { entityId, definitionId, revision };
  }
  const population = await define("population", example.metadata.population);
  const problem = await define("problem", `Forecast ${label.toLowerCase()}`);
  const [count, exposure, covariate] = await Promise.all(example.metadata.columns.map(({ label }) => define("observed_variable", label)));
  const claim = await request("claims", 201, { domainId: domain.id, status: "hypothesized", proposition: "Exposure-adjusted counts vary with the prior period rate.",
    scope: "Synthetic reporting periods", participants: [{ entityId: problem.entityId, role: "problem" }] });
  async function seal(expectedRevision) {
    await request("membership", 201, { frameworkId: framework.id, expectedRevision,
      definitions: [population, problem, count, exposure, covariate].map((reference) => ({ ...reference, role: "adopts" })),
      claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
  }
  await seal(1);
  const rowKeys = example.sourceText.trim().split("\n").slice(1).map((line) => line.split("|")[0]);
  const coverages = rowKeys.map((key) => {
    const [code, year] = key.split("-");
    return { population, geography: { namespace: "synthetic", code }, temporalResolution: "annual",
      referencePeriod: { start: `${year}-01-01`, end: `${year}-12-31` } };
  });
  const measurementInput = { ...scope, label: "Direct reported count", specification: { kind: "direct-count", version: 1,
    channel: { target: count, unit: example.metadata.columns[0].unit, coverages, assumptions: "Complete reporting in the simulated source." } } };
  const measurement = await request("measurement-models", 201, measurementInput);
  const measurementPin = { id: measurement.id, revision: measurement.revision };
  const publishedChannel = await request(`measurement-models/${measurement.id}/compile?revision=1`, 200);
  assert.equal(publishedChannel.kind, "direct-count");
  assert.deepEqual(publishedChannel.model.error, { kind: "identity", variance: 0 });
  async function publishData(sourceText, expectedVersion) {
    const dataset = await request("datasets", 201, { ...example, sourceText, domain: domain.slug, expectedVersion,
      metadata: { ...example.metadata, observationCoverage: rowKeys.flatMap((rowKey, index) => example.transformations.map(({ slug }) =>
        ({ rowKey, transformationSlug: slug, coverage: coverages[index], collectionPeriod: collectionPeriodFor(rowKey, slug) }))) } });
    const records = await Promise.all([count, exposure, covariate].map((target, index) => request("dataset-evidence", 201, {
      datasetId: dataset.datasetId, datasetVersion: dataset.version, target, rowKeys, transformationSlug: example.transformations[index].slug,
    })));
    const aligned = records.map(({ records }) => new Map(records.map((record) => [record.observation.rowKey, record])));
    return rowKeys.map((key) => ({ role: key.endsWith("2025") ? "training" : "holdout",
      countEvidenceId: aligned[0].get(key).id, exposureEvidenceId: aligned[1].get(key).id, covariateEvidenceId: aligned[2].get(key).id }));
  }
  const rows = await publishData(example.sourceText);
  const slopePrior = { lower: -1, upper: 2, rationale: "Bound the rate ratio associated with one transformed covariate unit." };
  const specification = { kind: "poisson-log-linear", version: 1,
    assumptions: "Reporting windows and geographies are disjoint within a period. Event counts are conditionally independent given the fitted rate.",
    interceptPrior: { lower: -10, upper: -4, rationale: "Allow a broad range of expected counts per exposure unit." },
    exposure: { target: exposure, unit: example.metadata.columns[1].unit }, measurement: measurementPin,
    covariate: { target: covariate, unit: example.metadata.columns[2].unit, center: 2, scale: 3, prior: slopePrior }, rows,
  };
  return { scope, seal, measurement, measurementInput, specification, publishData };
}
