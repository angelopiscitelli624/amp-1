import { readFile } from "node:fs/promises";

const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000");
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const framework = "adu-temporal-scenarios";
const source = "Illustrative Massachusetts ADU scenario comparison";
const rationale = "Compare policy exposure and financing assumptions by population and year.";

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

const { snapshot } = await request("structural-intervention-evaluations", { query: { slug: "massachusetts-adu-2025-replay" } });
const { snapshot: basis } = await request(`releases/${snapshot.forecasts[0].release.id}`);
const domain = basis.domain.slug;
const { releases } = await request("releases", { query: { domain, framework } });
const existing = releases.find(({ version }) => version === 1);
const release = existing ? await request(`releases/${existing.id}`) : await publishModel();
const graph = release.snapshot;
const pin = (entity) => ({ entityId: entity.id, definitionId: entity.definition.id, revision: entity.definition.revision });
const byLabel = (label) => pin(graph.entities.find(({ definition }) => definition.label === label));
const populations = [byLabel("Boston"), byLabel("Covered municipalities")];
const policy = byLabel("Protected-use ADU exposure");
const financing = byLabel("Financing pressure");
const periods = [2024, 2025, 2026, 2027].map((year) => ({ start: `${year}-01-01`, end: `${year}-12-31` }));
const inPolicyYear = (variable, population) => ({ entityId: variable.entityId, population, referencePeriod: periods[1] });

async function publishModel() {
  const scope = { domain, framework };
  const previous = await request("graph", { query: scope, allowMissing: true });
  const frameworkRecord = previous?.framework ?? await request("frameworks", { body: {
    domainId: basis.domain.id, slug: framework, name: "Massachusetts ADU long-run scenarios",
  } });
  const define = async (entityKind, label, description, attributes = {}) => {
    const saved = previous?.entities.find(({ kind, definition }) => kind === entityKind && definition.label === label);
    if (saved) return { entityId: saved.id, definitionId: saved.definition.id, revision: saved.definition.revision };
    const { entityId, definitionId, revision } = await request("definitions", { body: { domainId: basis.domain.id,
      entityKind, label, description, ...attributes } });
    return { entityId, definitionId, revision };
  };
  const [statewide, boston, covered, policy, financing, supply, ...origins] = await Promise.all([
    define("population", "Massachusetts statewide", "Massachusetts renter households in the illustrative statewide rollup."),
    define("population", "Boston", "Renter households in Boston, with no direct exposure in the covered-policy scenario."),
    define("population", "Covered municipalities", "Renter households in municipalities covered by the ADU provision."),
    define("construct", "Protected-use ADU exposure", "Illustrative index of exposure to the statewide ADU provision."),
    define("construct", "Financing pressure", "Illustrative index of financing pressure in the first policy year."),
    define("construct", "Housing supply response", "Illustrative delayed supply response to rent burden and ADU exposure."),
    ...snapshot.forecasts.map(({ release }) => define("scientific_release", release.title, "Archived forecast release for the Massachusetts ADU case.",
      { artifactRecord: { kind: "scientific_release", id: release.id } })),
  ]);
  const { revision } = frameworkRecord.revision > 1 ? frameworkRecord : await request("membership", { body: {
    frameworkId: frameworkRecord.id, expectedRevision: frameworkRecord.revision,
    definitions: [...basis.entities.map(({ id, definition, membershipRole }) =>
      ({ entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole })),
      ...[statewide, boston, covered, policy, financing, supply, ...origins].map((definition) => ({ ...definition, role: "adopts" }))],
    claims: basis.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })),
    claimLinks: basis.claimLinks.map(({ fromClaimId, toClaimId, kind }) => ({ fromClaimId, toClaimId, kind })),
    entityRelationships: [boston, covered].map(({ entityId }) => ({
      fromEntityId: entityId, toEntityId: statewide.entityId, kind: "subtype_of", scientificRole: "model_assumption",
      status: "proposed", scope: "Illustrative statewide rollup by policy geography.",
    })),
  } });
  const rent = snapshot.outcome.target;
  const periods = [2024, 2025, 2026, 2027].map((year) => ({ start: `${year}-01-01`, end: `${year}-12-31` }));
  const groups = [
    { population: boston, baseline: 50, reference: 55, persistence: 0.6, policyResponse: -0.5, marketResponse: 1, delayedSupply: 0.5 },
    { population: covered, baseline: 45, reference: 46, persistence: 0.8, policyResponse: -2.5, marketResponse: 1.5, delayedSupply: 2 },
  ];
  function indexed(variable, population, year) {
    return { entityId: variable.entityId, population, referencePeriod: periods[year] };
  }
  function equation(variable, population, year, unit, intercept, noiseVariance, parents = []) {
    return { variable, referencePeriod: periods[year], contract: {
      population, geography: { namespace: "census-geoid", code: snapshot.outcome.observation.rowKey },
      temporalResolution: "annual", unit,
    }, intercept, noiseVariance, parents };
  }
  const inputs = groups.flatMap(({ population }) => [policy, financing].map((input) => equation(input, population, 1, "index", 0, 1)));
  const outcomes = groups.flatMap((group) => {
    const { population, baseline, reference, persistence, policyResponse, marketResponse, delayedSupply } = group;
    return [
      equation(rent, population, 0, "percent", baseline, 4),
      equation(rent, population, 1, "percent", reference - persistence * baseline, 1, [
        { ...indexed(rent, population, 0), coefficient: persistence },
        { ...indexed(policy, population, 1), coefficient: policyResponse },
        { ...indexed(financing, population, 1), coefficient: marketResponse },
      ]),
      ...[2, 3].flatMap((year) => {
        const spillover = population.entityId === boston.entityId;
        const prior = indexed(rent, population, year - 1);
        return [
          equation(supply, population, year, "index", -0.4 * reference - (spillover ? 0.2 * groups[1].reference : 0), 1, [
            { ...prior, coefficient: 0.4 },
            ...(spillover ? [{ ...indexed(rent, covered, year - 1), coefficient: 0.2 }] : []),
            ...(year === 2 ? [{ ...indexed(policy, population, 1), coefficient: delayedSupply }] : []),
          ]),
          equation(rent, population, year, "percent", (1 - persistence) * reference, 1, [
            { ...prior, coefficient: persistence },
            { ...indexed(supply, population, year), coefficient: -1 },
          ]),
        ];
      }),
    ];
  });
  const weights = [[0.2, 0.8], [0.25, 0.75], [0.25, 0.75], [0.3, 0.7]];
  const aggregates = weights.map((shares, year) => ({
    ...equation(rent, statewide, year, "percent", 0, 0, groups.map(({ population }, index) =>
      ({ ...indexed(rent, population, year), coefficient: shares[index] }))),
    aggregation: { kind: "weighted-mean", weightBasis: "Illustrative shares of renter households with computed rent-to-income ratios.",
      source, rationale: "Treat Boston and covered municipalities as a partition in the illustrative model." },
  }));
  const title = "Illustrative Massachusetts ADU population scenarios";
  const model = await request("structural-models", { body: { ...scope, revision, label: title, specification: {
    kind: "linear-gaussian", timeIndexed: true, populationIndexed: true, dynamics: "lagged", population: statewide,
    equations: [...inputs, ...outcomes, ...aggregates],
    assumptions: "Illustrative subgroup levels, coefficients, and statewide weights for 2024–2027.",
    causalAssumptions: {
      causalDirection: "Policy and financing affect the first-year rent burden. Supply is delayed and feeds back into later rent burden.",
      disturbanceIndependence: "Unfixed structural disturbances are independent across equations.",
      nonTargetInvariance: "Assignments hold the subgroup mechanisms and statewide weights fixed.",
      interventionTargets: groups.flatMap(({ population }) => [policy, financing].map((variable) =>
        ({ ...indexed(variable, population, 1), rationale: "Set the subgroup assumption in 2025." }))),
    },
  } } });
  return request("releases", { body: { ...scope, revision, title, structuralModel: { id: model.id, revision: model.revision } } });
}

const market = (assumptions, values) => ({
  assumptions,
  assignments: populations.map((population, index) => ({ ...inPolicyYear(financing, population), value: values[index] })),
});
const exposure = (enabled) => ({
  assumptions: enabled ? "Direct ADU exposure in covered municipalities in 2025. Boston has zero direct exposure." :
    "Zero direct ADU exposure in both populations in 2025.",
  assignments: populations.map((population, index) => ({ ...inPolicyYear(policy, population), value: enabled ? index : 0 })),
});
const releasePin = { id: release.id, snapshotSha256: release.snapshotSha256 };
const { scenarios } = await request("structural-scenarios", { query: { releaseId: release.id } });
async function publishScenario(label, version, conditions, previous) {
  const saved = scenarios.find((entry) => entry.label === label && entry.version === version &&
    entry.provenance.source === source && (!previous || entry.id === previous.id));
  return saved ?? request("structural-scenarios", { body: { release: releasePin, label, conditions,
    ...(previous && { scenarioId: previous.id, expectedVersion: previous.version }) } });
}
const neutral = market("Neutral financing in both populations in 2025.", [0, 0]);
const tighter = market("Tighter financing in both populations in 2025.", [1, 1]);
const mixed = market("Easier financing in Boston and tighter financing in covered municipalities in 2025.", [-3, 0.5]);
const reference = await publishScenario("No ADU policy · neutral financing", 1, { policy: exposure(false), market: neutral });
const policyOnly = await publishScenario("Covered ADU policy · neutral financing", 1, { policy: exposure(true), market: neutral });
const tightScenario = await publishScenario("Covered ADU policy · tighter financing", 2, { policy: exposure(true), market: tighter }, policyOnly);
await publishScenario("Covered ADU policy · mixed financing", 3, { policy: exposure(true), market: mixed }, tightScenario);
const selectors = new URLSearchParams({ reference: `${reference.id}:1`, alternative: `${policyOnly.id}:1` });
console.log(new URL(`/policy-lab/massachusetts-adu/workspace?${selectors}#archive`, base).href);
