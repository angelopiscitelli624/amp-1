import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const domain = "housing-affordability";
const source = "Illustrative ACS structural comparison";
const rationale = "Compare distinct prior explanations under a shared observation model and pinned ACS evidence.";
const models = [
  { slug: "acs-supply-led", name: "Supply-led ACS example", coefficients: [6, 2] },
  { slug: "acs-financing-led", name: "Financing-led ACS example", coefficients: [2, 6] },
];
const withIndicators = process.argv.includes("--with-indicators");
const state = "0400000US25";
const referencePeriod = { start: "2024-01-01", end: "2024-12-31" };

async function request(path, query, body, allowMissing = false) {
  const url = new URL("/api/knowledge/" + path, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    ...(body && { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ source, rationale, ...body }) }),
  });
  if (allowMissing && response.status === 404) return undefined;
  if (!response.ok) throw new Error(path + ": " + response.status + " " + await response.text());
  return response.json();
}

const { domain: { id: domainId } } = await request("graph", { domain, framework: "supply-constraints" });
const graphFor = (framework) => request("graph", { domain, framework }, undefined, true);
const ref = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision });
const pin = ({ id, revision }) => ({ id, revision });
const define = async (entityKind, label, description) =>
  ref(await request("definitions", null, { domainId, entityKind, label, description }));
const example = async (name) => JSON.parse(await readFile(new URL("../examples/" + name + ".json", import.meta.url), "utf8"));
const rentInput = await example("acs-2024-rent-burden");
const stockInput = withIndicators ? await example("acs-2024-recent-housing-stock") : undefined;
const mortgageInput = withIndicators ? await example("pmms-2024-mortgage-rate") : undefined;
const rowKeys = rentInput.sourceText.trim().split(/\r?\n/u).slice(1).map((row) => row.split("|")[0]);
const titles = (model) => withIndicators ? model.name + " with observed indicators" : model.name;

async function readPublished(model, framework) {
  const history = await request("releases", { domain, framework }, undefined, true);
  const summary = history?.releases.find(({ title }) => title === titles(model));
  return summary && request("releases/" + summary.id);
}

const canonical = await Promise.all(models.map((model) => readPublished(model, model.slug)));
const byGeography = new Map();
for (const rowKey of rowKeys) {
  const releases = await Promise.all(models.map((model, index) => {
    if (canonical[index]?.snapshot.structuralEvidence?.some(({ observation }) =>
      observation.rowKey === rowKey && observation.transformationSlug === "rent-burden-30-plus")) return canonical[index];
    return rowKey === state ? canonical[index] : readPublished(model, model.slug + "-" + rowKey.toLowerCase());
  }));
  if (releases.some((release) => !release)) {
    releases.forEach((release, index) => {
      if (release && !release.snapshot.gaussianMeasurements?.every(({ measurementModel }) => measurementModel)) releases[index] = undefined;
    });
  }
  byGeography.set(rowKey, releases);
}

if ([...byGeography.values()].some((releases) => releases.some((release) => !release))) {
  const baseGraph = await graphFor(models[0].slug) ?? await graphFor(models[0].slug + "-" + rowKeys[0].toLowerCase());
  const selectedDefinition = (label) => {
    const entity = baseGraph?.entities.find(({ definition }) => definition.label === label);
    return entity && ref({ entityId: entity.id, definitionId: entity.definition.id, revision: entity.definition.revision });
  };
  const storedPopulation = async (input) => {
    const dataset = await request("datasets", { domain, slug: input.slug + "-scoped", version: 1 }, undefined, true);
    return dataset?.metadata.observationCoverage?.[0]?.coverage.population;
  };
  const populationLabel = "Households represented by the ACS comparison";
  const population = await storedPopulation(rentInput) ?? selectedDefinition(populationLabel) ?? await define("population", populationLabel,
    "Households represented by each explicitly scoped geographic comparison.");
  const sourcePopulation = async (label, input) => await storedPopulation(input) ?? selectedDefinition(label) ??
    await define("population", label, input.metadata.population);
  const stockPopulation = stockInput && await sourcePopulation("Housing units represented by ACS stock counts", stockInput);
  const mortgagePopulation = mortgageInput && await sourcePopulation("Conforming purchase loans represented by PMMS", mortgageInput);
  const scopeFor = (code) => ({ population, geography: { namespace: "census-geoid", code }, temporalResolution: "annual" });
  const coverageFor = (code) => ({ ...scopeFor(code), referencePeriod });

  async function scopedRecords(input, description, observedPopulation = population, coverageCode) {
    const unscoped = await request("datasets", { domain, slug: input.slug, version: 1 }, undefined, true);
    const previous = unscoped && await request("dataset-evidence", { datasetId: unscoped.datasetId, datasetVersion: unscoped.version });
    const transformationSlug = input.transformations[0].slug;
    const slug = input.slug + "-scoped";
    const stored = await request("datasets", { domain, slug, version: 1 }, undefined, true);
    const rows = input.sourceText.trim().split(/\r?\n/u).slice(1).map((line) => line.split("|")[0]);
    const dataset = stored ?? await request("datasets", null, { ...input, slug, metadata: { ...input.metadata,
      observationCoverage: rows.map((rowKey) => ({ rowKey, transformationSlug,
        coverage: { ...coverageFor(coverageCode ?? rowKey), population: observedPopulation } })),
    } });
    const query = { datasetId: dataset.datasetId, datasetVersion: dataset.version };
    const { records } = await request("dataset-evidence", query);
    const target = records[0]?.target ?? previous?.records.find(({ observation }) => observation.transformationSlug === transformationSlug)?.target ??
      await define("observed_variable", input.label, description);
    const { records: promoted } = await request("dataset-evidence", null, { ...query, transformationSlug, rowKeys: rows, target });
    return new Map(promoted.map((record) => [record.observation.rowKey, record]));
  }

  const rentRecords = await scopedRecords(rentInput, "Percent of renter-occupied housing units paying at least 30% of income in gross rent.");
  const stockRecords = stockInput && await scopedRecords(stockInput, "Percent of housing units built in 2020 or later.", stockPopulation);
  const mortgage = mortgageInput && [...(await scopedRecords(mortgageInput, "National 2024 average 30-year fixed mortgage rate.", mortgagePopulation, "0100000US")).values()][0];
  const supply = selectedDefinition("Standardized supply pressure") ?? await define("construct", "Standardized supply pressure",
    "Illustrative centered supply constraint for a single geography.");
  const financing = selectedDefinition("Standardized financing pressure") ?? await define("construct", "Standardized financing pressure",
    "Illustrative centered financing constraint for a single geography.");
  const problem = selectedDefinition("Geographic rental affordability") ?? await define("problem", "Geographic rental affordability",
    "Variation in gross rent burden across geographic aggregates.");
  const claim = baseGraph?.claims.find(({ proposition }) => proposition === "Supply pressure and financing pressure may help explain a geography's rent burden.") ??
    await request("claims", null, { domainId, scope: "One covered geographic aggregate in the 2024 ACS.", status: "hypothesized",
      proposition: "Supply pressure and financing pressure may help explain a geography's rent burden.",
      participants: [{ entityId: problem.entityId, role: "problem" }] });

  for (const [rowKey, releases] of byGeography) {
    if (releases.every(Boolean)) continue;
    const rent = rentRecords.get(rowKey);
    const stock = stockRecords?.get(rowKey);
    const target = rent.target;
    const targetCoverage = coverageFor(rowKey);
    const scoped = (equation, unit) => ({ ...equation, contract: { ...scopeFor(rowKey), unit }, referencePeriod });
    const evidence = [rent, ...(stock && mortgage ? [stock, mortgage] : [])];
    const channels = [
      { target, unit: "percent", variance: 4, targetCoverage, assumptions: "Illustrative additive error of 2 percentage points." },
      ...(stock && mortgage ? [
        { target: supply, observationTarget: stock.target, unit: "percent", intercept: 4, loading: -2, variance: 1,
          targetCoverage, assumptions: "A 4% recent-stock share corresponds to centered supply pressure.",
          coverageMapping: { sourceCoverage: stock.observation.coverage, source,
            rationale: "Use housing stock across tenures as an explicitly declared proxy for conditions facing renter households." } },
        { target: financing, observationTarget: mortgage.target, unit: "percent", intercept: 6, loading: 1, variance: 0.25,
          targetCoverage, contextRowKey: mortgage.observation.rowKey, assumptions: "Use the national rate as a financing proxy.",
          coverageMapping: { sourceCoverage: mortgage.observation.coverage, source,
            rationale: "Use the national rate as context for the explicitly scoped local financing variable." } },
      ] : []),
    ];
    for (const [index, model] of models.entries()) {
      if (releases[index]) continue;
      const framework = rowKey === state ? model.slug : model.slug + "-" + rowKey.toLowerCase();
      const graph = await graphFor(framework);
      const identity = graph?.framework ?? await request("frameworks", null, { domainId, slug: framework, name: model.name });
      const required = [problem, supply, financing, population, ...(stock && mortgage ? [stockPopulation, mortgagePopulation] : []),
        ...evidence.map(({ target }) => target)];
      const ids = new Set(required.map(({ entityId }) => entityId));
      const definitions = required.map((definition) => ({ ...definition, role: "adopts" }))
        .concat((graph?.entities ?? []).filter(({ id }) => !ids.has(id)).map(({ id, definition, membershipRole }) => ({
          entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole,
        })));
      const seal = (expectedRevision) => request("membership", null, { frameworkId: identity.id, expectedRevision,
        definitions, claims: [{ claimId: claim.claimId ?? claim.id, revision: claim.revision, role: "proposes" }], claimLinks: [] });
      const { revision } = await seal(identity.revision);
      const candidate = { domain, framework, revision };
      const structural = await request("structural-models", null, { ...candidate, label: model.name, specification: {
        kind: "linear-gaussian", assumptions: "Illustrative unfitted parameters and independent structural errors within one geography.",
        equations: [scoped({ variable: supply, intercept: 0, noiseVariance: 1, parents: [] }, "index"),
          scoped({ variable: financing, intercept: 0, noiseVariance: 1, parents: [] }, "index"),
          scoped({ variable: target, intercept: 50, noiseVariance: 9, parents: [supply, financing].map(({ entityId }, i) =>
            ({ entityId, coefficient: model.coefficients[i] })) }, "percent")],
      } });
      const measurementModels = await Promise.all(channels.map(async (channel) => pin(await request("measurement-models", null, {
        ...candidate, label: model.name + " observation channel", specification: { kind: "linear-gaussian", version: 1, channel },
      }))));
      const history = withIndicators && await request("releases", { domain, framework });
      const needsBaseline = withIndicators && !history.releases.some(({ title }) => title === model.name);
      if (needsBaseline) {
        await request("releases", null, { ...candidate, title: model.name, structuralModel: pin(structural),
          measurementModels: measurementModels.slice(0, 1), structuralEvidenceIds: [rent.id] });
      }
      const publication = needsBaseline ? { ...candidate, revision: (await seal(revision)).revision } : candidate;
      releases[index] = await request("releases", null, { ...publication, title: titles(model), structuralModel: pin(structural),
        measurementModels, structuralEvidenceIds: evidence.map(({ id }) => id) });
    }
  }
}

for (const [rowKey, [numerator, denominator]] of byGeography) {
  const shared = numerator.snapshot.structuralEvidence.filter(({ observation }) => observation.rowKey === rowKey);
  const rent = shared.find(({ observation }) => observation.transformationSlug === "rent-burden-30-plus");
  const stock = shared.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
  const mortgageChannel = numerator.snapshot.gaussianMeasurements?.find(({ contextRowKey }) => contextRowKey);
  const mortgage = withIndicators && numerator.snapshot.structuralEvidence.find(({ observation, target }) =>
    observation.rowKey === mortgageChannel?.contextRowKey && target.entityId === mortgageChannel.observationTarget?.entityId);
  const evidence = [rent, ...(withIndicators ? [stock, mortgage] : [])];
  if (evidence.some((record) => !record)) throw new Error("The comparison lacks pinned observations for " + rowKey);
  const query = new URLSearchParams({ numeratorReleaseId: numerator.id, denominatorReleaseId: denominator.id });
  for (const { id } of evidence) query.append("evidenceId", id);
  const path = "inference/structural-model-comparison";
  const result = await request(path, query);
  const means = ({ posterior, variables }) => Object.fromEntries(variables.map(({ label }, i) => [label, posterior.mean[i]]));
  console.log(JSON.stringify({ geography: rowKey, observedPercent: rent.observation.value, comparison: result.comparison,
    ...(withIndicators && { recentHousingPercent: stock.observation.value, nationalMortgagePercent: mortgage.observation.value }),
    supplyLedMeans: means(result.numerator), financingLedMeans: means(result.denominator),
    url: new URL("/api/knowledge/" + path + "?" + query, base).href,
  }));
}
