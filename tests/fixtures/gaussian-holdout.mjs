import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const singleGeography = [{ code: "fixture-area", values: [2.5, 3.25, 1.75] }];

export async function prepareGaussianHoldoutFixture(write, geographies = singleGeography) {
  function scopedEquation(equation, { referencePeriod, ...scope }) {
    return { ...equation, contract: { ...scope, unit: "index" }, referencePeriod };
  }
  const domain = await write("domains", { slug: `gaussian-holdout-${randomUUID()}`, name: "Gaussian holdout" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "forecast", name: "Continuous forecast" });
  const scope = { domain: domain.slug, framework: framework.slug };
  const define = async (entityKind, label) => {
    const { entityId, definitionId, revision } = await write("definitions", { domainId: domain.id, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  };
  const [problem, population, outcome] = await Promise.all([
    define("problem", "Future index"), define("population", "Fixture population"), define("observed_variable", "Annual index"),
  ]);
  const grouped = geographies.length > 1;
  const localStates = grouped
    ? await Promise.all(geographies.map(({ code }) => define("construct", `Index state in ${code}`)))
    : [outcome];
  const claim = await write("claims", { domainId: domain.id, status: "hypothesized", proposition: "The annual index persists.",
    scope: "Synthetic annual measurements", participants: [{ entityId: problem.entityId, role: "problem" }] });
  const seal = (expectedRevision) => write("membership", { frameworkId: framework.id, expectedRevision,
    definitions: [problem, population, outcome, ...(grouped ? localStates : [])].map((definition) => ({ ...definition, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
  await seal(1);
  const years = ["2024", "2025", "2026"];
  const periods = years.map((year) => ({ start: `${year}-01-01`, end: `${year}-12-31` }));
  // Order by year so geography groups must be assembled from nonadjacent holdout rows.
  const rows = years.flatMap((year, yearIndex) => geographies.map(({ code, values }, geographyIndex) => ({
    rowKey: grouped ? `${code}-${year}` : year,
    target: localStates[geographyIndex],
    value: values[yearIndex],
    training: yearIndex === 0,
    coverage: { population, geography: { namespace: "fixture", code }, temporalResolution: "annual", referencePeriod: periods[yearIndex] },
  })));
  const coverages = rows.map(({ coverage }) => coverage);
  const rowKeys = rows.map(({ rowKey }) => rowKey);
  const datasetExample = JSON.parse(await readFile(new URL("../../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));
  const { datasetId, version } = await write("datasets", {
    ...datasetExample, domain: domain.slug, slug: "annual-index", label: "Synthetic annual index",
    ...(grouped && { source: "Simulated geographic index panel", rationale: "Verify matched Gaussian predictions in a balanced geographic holdout." }),
    sourceText: `row|index\n${rows.map(({ rowKey, value }) => `${rowKey}|${value}\n`).join("")}`,
    metadata: { ...datasetExample.metadata, columns: [{ key: "index", label: "Index", unit: "index", coding: "Continuous" }],
      ...(grouped && { sourceUrl: "https://example.org/synthetic-annual-index", sourceRelease: "Synthetic geographic index panel v1",
        sourceSelection: "One training year and two held-out years in each synthetic geography.",
        collectionPeriod: "2024–2026 (simulated)", samplingMethod: "Fixed synthetic observations.",
        population: "Common synthetic index population", geographicScope: geographies.map(({ code }) => code).join(", "),
        limitations: "The fixture tests grouped predictive scoring on simulated observations.", missingness: "All selected observations are present." }),
      observationCoverage: rows.map(({ rowKey, coverage }) => ({ rowKey, transformationSlug: "index", coverage })) },
    transformations: [{ kind: "identity", version: 1, slug: "index", label: "Index", rationale: "Preserve the index scale.", column: "index" }],
  });
  const { records } = await write("dataset-evidence", { datasetId, datasetVersion: version, target: outcome,
    rowKeys, transformationSlug: "index" });
  const byRow = new Map(records.map((record) => [record.observation.rowKey, record]));
  const trainingRows = rows.filter(({ training }) => training).map(({ rowKey }) => byRow.get(rowKey));
  const holdout = rows.filter(({ training }) => !training).map(({ rowKey }) => byRow.get(rowKey));
  const measurementModels = await Promise.all(rows.map(async ({ rowKey, target, coverage }) => {
    const { id, revision } = await write("measurement-models", { ...scope, revision: 2, label: `Annual measurement ${rowKey}`,
      specification: { kind: "linear-gaussian", version: 1, channel: { target, targetReferencePeriod: coverage.referencePeriod,
        ...(grouped && { observationTarget: outcome, contextRowKey: rowKey }),
        targetCoverage: coverage, unit: "index", variance: 1, intercept: 0.5, loading: 2, assumptions: "Independent Gaussian measurement errors." } } });
    return { id, revision };
  }));
  async function publish(revision, intercept, label, measurements = measurementModels) {
    const { id, revision: modelRevision } = await write("structural-models", { ...scope, revision, label,
      specification: { kind: "linear-gaussian", assumptions: "Fixed coefficients with independent Gaussian disturbances.",
        timeIndexed: true, dynamics: "lagged", population,
        equations: rows.map(({ target, training, coverage }) => scopedEquation({ variable: target, intercept: training ? 0 : intercept,
          noiseVariance: training ? 2 : 1, parents: training ? [] : [{ entityId: target.entityId,
            referencePeriod: periods[0], coefficient: 0.5 }] }, coverage)) } });
    return write("releases", { ...scope, revision, title: label, structuralModel: { id, revision: modelRevision },
      structuralEvidenceIds: records.map(({ id }) => id), measurementModels: measurements });
  }
  const baseline = await publish(2, 0, "Gaussian baseline");
  await seal(2);
  const alternate = await publish(3, 0.5, "Gaussian alternate");
  return { scope, coverages, outcome, publish, measurementModels, seal, training: trainingRows[0], trainingRows, holdout, baseline, alternate };
}
