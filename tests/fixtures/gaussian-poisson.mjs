import { randomUUID } from "node:crypto";
import { preparePoissonFixture } from "./poisson-release.mjs";

export async function prepareGaussianPoissonFixture(request, example) {
  const employment = { key: "employment", label: "Employment rate of working-age residents", unit: "percent", coding: "Percentage points" };
  const panel = { ...example, slug: "labor-permits", label: "Synthetic employment and permit counts",
    metadata: { ...example.metadata, population: "Municipal working-age residents", limitations: "Synthetic municipal panel.",
      columns: [...example.metadata.columns.slice(0, 2), employment] },
    transformations: [...example.transformations.slice(0, 2), { ...example.transformations[2], label: employment.label,
      column: employment.key, rationale: "Preserve the reported employment percentage." },
    { ...example.transformations[1], slug: "unverified-exposure" }],
    sourceText: "row|permits|eligible_parcels|employment\nalder-2025|2|1000|50\nbirch-2025|5|1200|55\ncedar-2025|9|1300|60\nalder-2026|4|1100|58\nbirch-2026|3|900|52\n" };
  const forecastCutoff = "2025-12-31";
  const preCutoff = { start: forecastCutoff, end: forecastCutoff };
  const housing = await preparePoissonFixture(request, panel, "Housing permits with local employment", (row, slug) =>
    row.endsWith("2025") || slug === panel.transformations[1].slug ? preCutoff : undefined);
  const spec = { ...housing.specification, covariate: { ...housing.specification.covariate, center: 55, scale: 5 } };
  const target = await request("releases", 201, { ...housing.scope, title: "Municipal permits", poissonModel: spec });
  const countSpec = target.snapshot.poissonModel;
  const holdout = countSpec.rows.find((row) => row.role === "holdout");
  const coverage = holdout.count.observation.coverage;
  const { referencePeriod, ...scope } = coverage;
  const periods = [{ start: "2025-01-01", end: "2025-12-31" }, referencePeriod];
  const labor = await request("domains", 201, { slug: `labor-${randomUUID()}`, name: "Labor market" });
  const define = async (entityKind, label) => {
    const { entityId, definitionId, revision } = await request("definitions", 201, { domainId: labor.id, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  };
  const rate = await define("observed_variable", employment.label);
  const commuters = await define("population", "Municipal commuters");
  const problem = await define("problem", "Estimate annual municipal employment");
  const claim = await request("claims", 201, { domainId: labor.id, status: "hypothesized", proposition: "Annual rates vary independently.",
    scope: "Synthetic municipal labor market", participants: [{ entityId: problem.entityId, role: "problem" }] });
  async function framework(slug) {
    const fw = await request("frameworks", 201, { domainId: labor.id, slug, name: slug });
    const seal = (expectedRevision) => request("membership", 201, { frameworkId: fw.id, expectedRevision, claimLinks: [],
      claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }],
      definitions: [{ ...rate, role: "adopts" }, { ...problem, role: "adopts" }, { ...commuters, role: "adopts" }, { ...scope.population, role: "references",
        sourceFramework: { domainId: target.domainId, frameworkId: target.frameworkId, revision: target.frameworkRevision } }] });
    await seal(1);
    return { domain: labor.slug, framework: slug, seal };
  }
  const sourceFramework = await framework("employment");
  const jointFramework = await framework("employment-permits");
  const observations = await Promise.all(periods.map(async (p, i) => {
    const coverage = { ...scope, referencePeriod: p };
    const dataset = await request("datasets", 201, { domain: labor.slug, slug: `employment-${i}`, label: employment.label,
      sourceText: `row|employment\nalder|${i ? 61 : 62}\n`, metadata: { ...panel.metadata, columns: [employment],
        sourceUrl: `https://example.org/labor-survey-${i}`, observationCoverage: [{ rowKey: "alder", transformationSlug: "covariate",
          coverage, collectionPeriod: { start: p.end, end: p.end } }] },
      transformations: [panel.transformations[2]] });
    const { records: [record] } = await request("dataset-evidence", 201, { datasetId: dataset.datasetId, datasetVersion: 1,
      target: rate, transformationSlug: "covariate", rowKeys: ["alder"] });
    const channel = await request("measurement-models", 201, { ...sourceFramework, revision: 2, label: `Survey ${i}`,
      specification: { kind: "linear-gaussian", version: 1, channel: { target: rate, targetReferencePeriod: p, targetCoverage: coverage,
        unit: "percent", variance: 4, assumptions: "Independent survey noise." } } });
    return { record, measurement: { id: channel.id, revision: channel.revision } };
  }));
  // Rebind the count cell through a different dataset pin to test source-cell leakage.
  const leakDataset = await request("datasets", 201, { ...panel, domain: labor.slug, slug: "overlapping-source",
    metadata: { ...panel.metadata, columns: [{ ...panel.metadata.columns[0], unit: "percent" }, ...panel.metadata.columns.slice(1)],
      observationCoverage: [{ rowKey: "alder-2026", transformationSlug: "reused-count",
      coverage: { ...scope, referencePeriod: periods[0] }, collectionPeriod: preCutoff }] },
    transformations: [{ ...panel.transformations[2], slug: "reused-count", column: "permits" }] });
  const { records: [leakedObservation] } = await request("dataset-evidence", 201, { datasetId: leakDataset.datasetId, datasetVersion: 1,
    target: rate, transformationSlug: "reused-count", rowKeys: ["alder-2026"] });
  async function publishSource(revision, variance) {
    const candidate = { domain: labor.slug, framework: sourceFramework.framework, revision };
    const model = await request("structural-models", 201, { ...candidate, label: "Two annual employment rates",
      specification: { kind: "linear-gaussian", timeIndexed: true, assumptions: "Independent annual Gaussian states.",
        equations: periods.map((p, i) => ({ variable: rate, parents: [], intercept: i ? 58 : 55, noiseVariance: variance,
          contract: { ...scope, unit: "percent" }, referencePeriod: p })) } });
    return request("releases", 201, { ...candidate, title: "Employment distribution", structuralModel: { id: model.id, revision: model.revision },
      measurementModels: observations.map((o) => o.measurement), structuralEvidenceIds: [...observations.map((o) => o.record.id), leakedObservation.id] });
  }
  const source = await publishSource(2, 16);
  const pin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
  const composition = { version: 5, prediction: "full-gaussian-extrapolation-v1", dependence: "conditionally-independent",
    source: { release: pin(source), entityId: rate.entityId, referencePeriod },
    target: { release: pin(target), role: "covariate", entityId: spec.covariate.target.entityId, countEvidenceId: holdout.count.id },
    mapping: { kind: "identity", unit: "percent", semanticCorrespondence: "Both definitions measure employment among the same working-age residents." },
    assumptions: "The employment state and coefficient posterior are independent conditional on their separate data. The log link extends over all Gaussian tails." };
  const candidate = { domain: labor.slug, framework: jointFramework.framework, revision: 2, title: "Labor-to-permits" };
  const baselineSpec = { ...spec, covariate: undefined, rows: spec.rows.map(({ role, countEvidenceId, exposureEvidenceId }) =>
    ({ role, countEvidenceId, exposureEvidenceId })) };
  return { panel, housing, spec, baselineSpec, target, countSpec, holdout, referencePeriod, scope, periods, labor, rate, commuters,
    sourceFramework, jointFramework, observations, leakedObservation, publishSource, source, pin, composition, candidate, forecastCutoff };
}
