import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const domain = "housing-affordability";
const slug = "massachusetts-adu-2025-replay";
const route = "structural-intervention-evaluations";
const source = "Massachusetts ADU retrospective policy replay";
const rationale = "Replay an explicitly assumed supply scenario against the statewide 2025 ACS outcome with both housing models.";
const law = "https://malegislature.gov/Laws/SessionLaws/Acts/2024/Chapter150";
const rollout = "https://www.mass.gov/news/accessory-dwelling-units-officially-allowed-statewide";
const approvals = "https://www.mass.gov/news/governor-healey-announces-more-than-1200-adus-approved-in-first-year-with-more-to-come";
const midyear = "https://www.mass.gov/info-details/how-hlc-is-tracking-housing-production";

async function request(path, query, body, allowMissing = false) {
  const url = new URL(`/api/knowledge/${path}`, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    ...(body && { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source, rationale, ...body }) }),
  });
  if (allowMissing && response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

async function createEvaluation() {
  const frameworks = ["acs-supply-led", "acs-financing-led"];
  const histories = await Promise.all(frameworks.map((framework) => request("releases", { domain, framework })));
  const bases = await Promise.all(histories.map(({ releases }) => {
    const release = releases.find(({ title }) => title.endsWith("with observed indicators"));
    if (!release) throw new Error("The Phase 4 housing releases with observed indicators are required.");
    return request(`releases/${release.id}`);
  }));
  const basis = bases[0].snapshot;
  const [rent, stock, mortgage] = basis.gaussianMeasurements;
  const findEvidence = (target, rowKey) => basis.structuralEvidence.find(({ target: observed, observation }) =>
    observed.definitionId === target.definitionId && observation.rowKey === rowKey);
  const state = "0400000US25";
  const anchor = [findEvidence(rent.target, state), findEvidence(stock.observationTarget, state),
    findEvidence(mortgage.observationTarget, mortgage.contextRowKey)];
  if (anchor.some((record) => !record)) throw new Error("The Massachusetts pre-policy evidence pins are incomplete.");
  const anchorEvidenceIds = anchor.map(({ id }) => id);
  const causality = {
    causalDirection: "For this replay, standardized supply and financing pressures are assumed to affect statewide rent burden through the original Phase 4 equations.",
    disturbanceIndependence: "The replay assumes independent disturbances across the structural equations within a single statewide scenario.",
    nonTargetInvariance: "The scenario freezes financing and alters only supply pressure. Rent-burden coefficients and its residual distribution stay fixed.",
    interventionTargets: [
      { entityId: stock.target.entityId, rationale: "Encode the modeled stock increase as an illustrative fixed supply-pressure change." },
      { entityId: mortgage.target.entityId, rationale: "Hold financing pressure at its 2024 conditioned mean in each model's reference and policy scenarios." },
    ],
  };
  const releaseIds = [];
  for (const [i, framework] of frameworks.entries()) {
    const baseline = bases[i];
    const title = `${baseline.snapshot.structuralModel.label} for the Massachusetts ADU replay`;
    const existing = histories[i].releases.find((release) => release.title === title);
    if (existing) {
      releaseIds.push(existing.id);
      continue;
    }
    const measurementModels = baseline.snapshot.gaussianMeasurements.map(({ measurementModel }) => {
      if (!measurementModel) throw new Error("Publishing a new ADU replay requires scoped ACS releases with pinned measurement revisions.");
      return { id: measurementModel.id, revision: measurementModel.revision };
    });
    const graph = await request("graph", { domain, framework });
    const latest = histories[i].releases[0];
    const revision = graph.framework.revision > latest.frameworkRevision ? graph.framework.revision :
      (await request("membership", null, {
        frameworkId: graph.framework.id, expectedRevision: graph.framework.revision,
        definitions: graph.entities.map(({ id, definition, membershipRole }) => ({
          entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole,
        })),
        claims: graph.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })),
        claimLinks: graph.claimLinks.map(({ fromClaimId, toClaimId, kind }) => ({ fromClaimId, toClaimId, kind })),
      })).revision;
    const model = baseline.snapshot.structuralModel;
    const revised = await request("structural-models", null, {
      domain, framework, revision, label: model.label, modelId: model.id, expectedRevision: model.revision,
      specification: { ...model.specification, causalAssumptions: causality },
    });
    const release = await request("releases", null, { domain, framework, revision, title,
      structuralModel: { id: revised.id, revision: revised.revision },
      structuralEvidenceIds: baseline.snapshot.structuralEvidence.map(({ id }) => id), measurementModels });
    releaseIds.push(release.id);
  }
  const input = JSON.parse(await readFile(new URL("../examples/acs-2025-massachusetts-rent-burden.json", import.meta.url), "utf8"));
  const data = await request("datasets", { domain, slug: input.slug, version: 1 }, undefined, true) ??
    await request("datasets", null, input);
  const { records: [outcome] } = await request("dataset-evidence", null, {
    datasetId: data.datasetId, datasetVersion: data.version, target: rent.target, rowKeys: [state],
    transformationSlug: "rent-burden-30-plus", source: input.source,
  });
  const cells = new Map(anchor[1].sourceCells.map(({ columnKey, value }) => [columnKey, value]));
  const recent = cells.get("B25034_E002");
  const stockTotal = cells.get("B25034_E001");
  const units = 1600;
  const stockShareChange = 100 * ((recent + units) / (stockTotal + units) - recent / stockTotal);
  return request(route, null, {
    slug, firstReleaseId: releaseIds[0], secondReleaseId: releaseIds[1], outcomeEvidenceId: outcome.id, anchorEvidenceIds,
    policy: {
      label: "Massachusetts Affordable Homes Act by-right accessory dwelling units",
      jurisdiction: "Massachusetts municipalities covered by the Zoning Act, excluding Boston",
      effectiveDate: "2025-02-02",
      implementation: "Chapter 150, sections 7 and 8, removed discretionary zoning approval for one qualifying ADU in a single-family zoning district. Owners could apply directly to municipal building officials. Building and sanitary requirements, reasonable dimensional rules and local short-term rental rules continued to apply. HLC issued protected-use regulations and collected municipal permit and occupancy reports.",
      implementationSourceUrl: law,
      reportedResults: [
        { label: "ADUs permitted or approved", value: 1224, unit: "ADUs",
          scope: "State announcement dated February 5, 2026. Reported across 217 communities in the first-year snapshot.", sourceUrl: approvals },
        { label: "Certificates of occupancy in the early survey", value: 70, unit: "certificates, approximate",
          scope: "July 2025 survey of municipal building officials. 235 officials responded. The figure covers that survey window.", sourceUrl: midyear },
      ],
    },
    scenario: {
      changes: [{ entityId: stock.target.entityId, change: stockShareChange / stock.loading },
        { entityId: mortgage.target.entityId, change: 0 }],
      assumptions: "Use 1,600 occupied net additions by the 2025 measurement as a scenario, annualizing the low end of the state's 8,000 to 10,000 over five years. Add 1,600 to both the 2024 recent-unit count and the total stock. Translate the percentage-point change through the released supply loading. Fix each model's financing pressure at its conditioned 2024 mean. The reference fixes both pressures at their 2024 conditioned means.",
      sourceUrl: rollout,
    },
    design: "Retrospective scenario replay using three pinned 2024 measurements. There was no prospective forecast in these releases and no randomized allocation or matched comparison group. The 2025 ACS outcome is held out from the anchor.",
    limitations: "Permit approvals, certificates of occupancy, and the modeled net additions measure different stages. The Massachusetts outcome includes Boston and January before implementation. Statewide changes may reflect other policy, income, financing, or market changes. The interval includes residual and assumed measurement variation with pressure means fixed.",
  });
}

const record = await request(route, { slug }, undefined, true) ?? await createEvaluation();
console.log(JSON.stringify({
  url: new URL(`/api/knowledge/${route}?slug=${slug}`, base).href,
  observed: record.snapshot.outcome.observation.value,
  forecasts: record.snapshot.forecasts.map(({ release, referenceMean, forecastMean, forecastChange,
    observedMinusForecast, predictiveInterval95 }) =>
    ({ release, referenceMean, forecastMean, forecastChange, observedMinusForecast, predictiveInterval95 })),
}, null, 2));
