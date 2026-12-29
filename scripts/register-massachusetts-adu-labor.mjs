import { readFile } from "node:fs/promises";

const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000");
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const source = "Illustrative Massachusetts ADU labor composition";
const rationale = "Explore how employment and income assumptions affect the archived ADU forecast means.";
const laborDomain = "massachusetts-adu-labor";
const laborFramework = "renter-labor-market";
const housingFramework = "adu-labor-housing";
const compositionFramework = "adu-labor-composition";
const pin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
const ref = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision });

async function request(path, { query, body, allowMissing } = {}) {
  const url = new URL(path, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...(body && {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, rationale, ...body }),
  }) });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

async function firstRelease(domain, framework) {
  const { releases } = await request("releases", { query: { domain, framework } });
  const first = releases.find(({ version }) => version === 1);
  return first && request(`releases/${first.id}`);
}

async function prepareFramework(domain, framework, name, topic) {
  const scope = { domain: domain.slug, framework };
  const graph = await request("graph", { query: scope, allowMissing: true });
  const current = graph?.framework ?? await request("frameworks", { body: { domainId: domain.id, slug: framework, name } });
  const define = async (entityKind, label, description, attributes = {}) => {
    const existing = graph?.entities.find(({ kind, definition }) => kind === entityKind && definition.label === label);
    if (existing) return { entityId: existing.id, definitionId: existing.definition.id, revision: existing.definition.revision };
    return ref(await request("definitions", { body: { domainId: domain.id, entityKind, label, description, ...attributes } }));
  };
  async function seal(definitions, extras = {}) {
    if (current.revision > 1) return { ...scope, revision: current.revision };
    const problem = await define("problem", topic, rationale);
    const claim = await request("claims", { body: {
      domainId: domain.id, proposition: topic, scope: "Illustrative Massachusetts renter market in 2025.",
      status: "hypothesized", participants: [{ entityId: problem.entityId, role: "problem" }],
    } });
    const { revision } = await request("membership", { body: {
      frameworkId: current.id, expectedRevision: current.revision,
      definitions: [{ ...problem, role: "adopts" }, ...definitions],
      claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [], ...extras,
    } });
    return { ...scope, revision };
  }
  return { define, seal };
}

async function publishModel(scope, title, assumptions, equations) {
  const { id, revision } = await request("structural-models", { body: {
    ...scope, label: title, specification: { kind: "linear-gaussian", assumptions, equations },
  } });
  return request("releases", { body: { ...scope, title, structuralModel: { id, revision } } });
}

const { snapshot } = await request("structural-intervention-evaluations", { query: { slug: "massachusetts-adu-2025-replay" } });
const origin = await request(`releases/${snapshot.forecasts[0].release.id}`);
const housing = origin.snapshot.domain;
const existing = await firstRelease(housing.slug, compositionFramework);
if (existing) {
  console.log(new URL(`releases/${existing.id}`, base).href);
} else {
  const fields = [
    { label: "Employment rate", unit: "percent", mean: 70, variance: 4,
      description: "Illustrative employment share of working-age adults in renter households." },
    { label: "Annual household income", unit: "usd", mean: 60_000, variance: 25_000_000,
      description: "Illustrative annual household income among renter households, in nominal dollars." },
  ];
  const geography = { namespace: "census-geoid", code: snapshot.outcome.observation.rowKey };
  const temporalResolution = "annual";
  const referencePeriod = { start: "2025-01-01", end: "2025-12-31" };
  const adopts = (definition) => ({ ...definition, role: "adopts" });

  let labor = await firstRelease(laborDomain, laborFramework);
  if (!labor) {
    const previous = await request("graph", { query: { domain: laborDomain, framework: laborFramework }, allowMissing: true });
    const domain = previous?.domain ?? await request("domains", { body: { slug: laborDomain, name: "Massachusetts renter labor market" } });
    const { define, seal } = await prepareFramework(domain, laborFramework, "Renter labor market", "Employment and income of Massachusetts renter households");
    const [population, ...inputs] = await Promise.all([
      define("population", "Massachusetts renter households", "Statewide renter households represented by the illustrative labor and housing model."),
      ...fields.map(({ label, description }) => define("construct", label, description)),
    ]);
    const scope = await seal([population, ...inputs].map(adopts));
    labor = await publishModel(scope, "Illustrative Massachusetts renter labor model",
      "The 2025 employment and annual household income distributions are independent illustrative assumptions.", fields.map((field, index) => ({
        variable: inputs[index], intercept: field.mean, noiseVariance: field.variance, parents: [],
        contract: { population, geography, temporalResolution, unit: field.unit }, referencePeriod,
      })));
  }
  const laborEquations = labor.snapshot.structuralModel.specification.equations;
  const population = laborEquations[0].contract.population;
  const scopeContract = { population, geography, temporalResolution };
  let extension = await firstRelease(housing.slug, housingFramework);
  if (!extension) {
    const { define, seal } = await prepareFramework(housing, housingFramework, "ADU housing forecasts with labor inputs",
      "Statewide rent burden under different Massachusetts labor conditions");
    const inputs = await Promise.all(fields.map(({ label, description }) => define("construct", `Housing input · ${label}`, description)));
    const forecasts = await Promise.all(snapshot.forecasts.map(async (forecast) => {
      const release = await request(`releases/${forecast.release.id}`);
      if (release.snapshotSha256 !== forecast.release.snapshotSha256) throw new Error("The ADU replay release pin is inconsistent.");
      const profile = release.snapshot.framework.slug;
      const coefficients = profile === "acs-supply-led" ? [-0.15, -0.00008] : profile === "acs-financing-led" ? [-0.08, -0.00016] : null;
      if (!coefficients) throw new Error(`Unexpected ADU framework: ${profile}`);
      const [outcome, artifact] = await Promise.all([
        define("construct", `${forecast.model.label.replace(/ ACS example$/u, "")} projected rent burden`,
          "Statewide 2025 rent-burden forecast with illustrative labor adjustments."),
        define("scientific_release", forecast.release.title, "Original ADU replay release underlying this forecast.",
          { artifactRecord: { kind: "scientific_release", id: release.id } }),
      ]);
      const radius = (forecast.predictiveInterval95.upper - forecast.predictiveInterval95.lower) / 2;
      return { outcome, artifact, equation: {
        variable: outcome, intercept: forecast.forecastMean - coefficients.reduce((sum, coefficient, index) =>
          sum + coefficient * laborEquations[index].intercept, 0),
        noiseVariance: (radius / 1.959963984540054) ** 2,
        parents: inputs.map(({ entityId }, index) => ({ entityId, coefficient: coefficients[index] })),
        contract: { ...scopeContract, unit: "percent" }, referencePeriod,
      } };
    }));
    const scope = await seal([...inputs, ...forecasts.flatMap(({ outcome, artifact }) => [outcome, artifact])].map(adopts).concat([
      { ...population, role: "references", sourceFramework: { domainId: labor.domainId, frameworkId: labor.frameworkId, revision: labor.frameworkRevision } },
    ]), { entityRelationships: forecasts.map(({ outcome, artifact }) => ({
      fromEntityId: outcome.entityId, toEntityId: artifact.entityId, kind: "depends_on", scientificRole: "model_assumption",
      status: "proposed", scope: "The original replay fixes this forecast's reference mean and residual uncertainty.",
    })) });
    extension = await publishModel(scope, "ADU forecasts with illustrative labor adjustments",
      "The reference means match the archived ADU forecasts at the labor model's reference values. Labor coefficients are illustrative.",
      [...inputs.map((variable, index) => ({
        variable, intercept: fields[index].mean, noiseVariance: fields[index].variance, parents: [],
        contract: { ...scopeContract, unit: fields[index].unit }, referencePeriod,
      })), ...forecasts.map(({ equation }) => equation)]);
  }
  const housingEquations = extension.snapshot.structuralModel.specification.equations;
  const compositionModel = await prepareFramework(housing, compositionFramework, "Massachusetts ADU labor and housing composition",
    "Labor assumptions and Massachusetts ADU housing forecasts");
  const scope = await compositionModel.seal([]);
  const composition = {
    version: 2,
    assumptions: "Use the same illustrative Massachusetts renter population and 2025 annual scope in both domains. Hold the original ADU uptake and financing assumptions fixed.",
    components: [
      { release: pin(labor), variableIds: laborEquations.map(({ variable }) => variable.entityId) },
      { release: pin(extension), variableIds: housingEquations.map(({ variable }) => variable.entityId) },
    ],
    mappings: fields.map(({ label, unit }, index) => ({
      source: { releaseId: labor.id, entityId: laborEquations[index].variable.entityId },
      target: { releaseId: extension.id, entityId: housingEquations[index].variable.entityId },
      transformation: { scale: 1, offset: 0, noiseVariance: 0 },
      compatibility: { ...scopeContract, sourceUnit: unit, targetUnit: unit, unitMapping: "conversion",
        semanticCorrespondence: `${label} is shared across the pinned labor and housing models.`,
        interpretation: "Carry the annual value into the housing equations in the same unit." },
    })),
  };
  const published = await request("releases", { body: { ...scope, title: "Massachusetts ADU labor and housing composition", composition } });
  console.log(new URL(`releases/${published.id}`, base).href);
}
