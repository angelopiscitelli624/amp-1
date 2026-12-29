import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const domain = "housing-affordability";
const caseSlug = "massachusetts-adu-2025-replay";
const augmented = process.argv.includes("--augmented");
const synthetic = augmented || process.argv.includes("--synthetic");
const slug = `massachusetts-adu-2025-${augmented ? "augmented-synthetic-control" : synthetic ? "synthetic-control" : "comparison"}`;
const path = "structural-intervention-comparisons";
const source = `U.S. Census Bureau, ACS 1-Year Estimates, B25070, ${synthetic ? "2019 and " : ""}2021 through 2025`;
const rationale = synthetic
  ? "Fit a synthetic Massachusetts from the screened donor pool and retain the original case and forecast pins."
  : "Compare Massachusetts with an equal-weight Northeast comparison group and retain the original case and forecast pins.";
const policySurvey = "https://www.mercatus.org/research/policy-briefs/taxonomy-state-accessory-dwelling-unit-laws-2025";
const controls = [
  { label: "New Jersey", rowKey: "0400000US34",
    policySourceUrl: "https://policylab.rutgers.edu/publication/new-jersey-accessory-dwelling-unit-adu-laws-affordable-housing-tools-for-the-nations-densest-state/" },
  { label: "Pennsylvania", rowKey: "0400000US42", policySourceUrl: "https://www.palegis.us/legislation/bills/2025/hb2186" },
];
if (synthetic) {
  controls.push(...[
    ["17", "Illinois"], ["18", "Indiana"], ["20", "Kansas"], ["26", "Michigan"], ["27", "Minnesota"],
    ["29", "Missouri"], ["31", "Nebraska"], ["38", "North Dakota"], ["39", "Ohio"], ["46", "South Dakota"], ["55", "Wisconsin"],
  ].map(([fips, label]) => ({ label, rowKey: `0400000US${fips}`, policySourceUrl: policySurvey })));
  controls.sort((a, b) => a.rowKey.localeCompare(b.rowKey));
}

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

async function createComparison(resultSlug, omitNewJersey) {
  const { snapshot } = await request("structural-intervention-evaluations", { slug: caseSlug });
  const { target, observation } = snapshot.outcome;
  const originalAnchor = snapshot.anchorEvidence.find((record) => record.target.definitionId === target.definitionId &&
    record.target.revision === target.revision && record.observation.rowKey === observation.rowKey);
  const panelName = synthetic ? "acs-adu-synthetic-panel" : "acs-adu-comparison-panel";
  const { header, years } = JSON.parse(await readFile(new URL(`../examples/${panelName}.json`, import.meta.url), "utf8"));
  const template = JSON.parse(await readFile(new URL("../examples/acs-2024-rent-burden.json", import.meta.url), "utf8"));
  const selectedControls = omitNewJersey ? controls.filter(({ rowKey }) => rowKey !== "0400000US34") : controls;
  const periods = [];
  for (const [yearText, rows] of Object.entries(years)) {
    const year = Number(yearText);
    const datasetSlug = `acs-${year}-adu-${synthetic ? "synthetic" : "comparison"}-panel`;
    const folder = year === 2019 ? "prototype/1YRData" : "table-based-SF/data/1YRData";
    const data = await request("datasets", { domain, slug: datasetSlug, version: 1 }, undefined, true) ??
      await request("datasets", null, {
        ...template, slug: datasetSlug, label: `${year} ACS rent-burden comparison panel excerpt`,
        sourceText: [header, ...rows, ""].join("\n"),
        metadata: {
          ...template.metadata,
          sourceUrl: `https://www2.census.gov/programs-surveys/acs/summary_file/${year}/${folder}/acsdt1y${year}-b25070.dat`,
          sourceRelease: `${year} ACS 1-Year Estimates, Table-Based Summary File B25070`,
          sourceSelection: "Published header and selected state rows by GEO_ID.",
          collectionPeriod: `January through December ${year}`,
          geographicScope: [year < 2024 ? "Massachusetts" : "", ...controls.map(({ label }) => label)].filter(Boolean).join(", "),
          limitations: "Annual statewide survey estimates. Margins of error are supplied for the raw brackets. Differences may reflect sampling, population changes, and market or policy changes.",
        },
      });
    const controlRows = selectedControls.map(({ rowKey }) => rowKey);
    const { records } = await request("dataset-evidence", null, {
      datasetId: data.datasetId, datasetVersion: data.version, target,
      transformationSlug: observation.transformationSlug,
      rowKeys: year < 2024 ? [observation.rowKey, ...controlRows] : controlRows,
    });
    const byRow = new Map(records.map((record) => [record.observation.rowKey, record.id]));
    periods.push({ year, treatedId: year === 2025 ? snapshot.outcome.id :
      year === 2024 ? originalAnchor.id : byRow.get(observation.rowKey),
    controlEvidence: controlRows.map((rowKey) => ({ id: byRow.get(rowKey) })) });
  }
  return request(path, null, {
    slug: resultSlug, caseSlug, controls: selectedControls, periods,
    ...(synthetic ? {
      method: augmented ? "annual-rent-burden-augmented-synthetic-control-v1" : "annual-rent-burden-synthetic-control-v1",
      controlRationale: `Screen the Census Northeast and Midwest states for broad statewide ADU reforms. Exclude the other New England states and Iowa for statewide reforms, and New York for the statewide Plus One ADU program and New York City zoning changes. Retain the remaining 13 states.${omitNewJersey ? " Also omit New Jersey to check reliance on the original synthetic control's sole active donor." : ""} The screen allows local reforms and does not establish policy equivalence.`,
      estimationAssumptions: `Fit nonnegative weights summing to one by equally weighted squared error on 2019 and 2021–2024 B25070 rent-burden levels.${augmented ? " Adjust these weights with ridge augmentation, permitting signed weights that still sum to one. Select the finite ridge penalty multiplier with minimum leave-one-pre-year-out RMSPE, preferring more regularization in a tie. Also score unaugmented SCM in the same folds. Repeat tuning for every placebo and donor omission." : ""} Use the original Massachusetts 2024 and 2025 evidence. There is no standard comparable 2020 ACS 1-year release. For 2025, subtract the synthetic share from the observed share. Refit each donor as a placebo excluding Massachusetts and the placebo state from its donor pool, and hold out 2024 in a time placebo. Compare absolute gaps and post/pre RMSPE ratios, also restricting ratios to pre-fit within twice the treated RMSPE. Placebo ranks are descriptive. The 95% ACS interval uses published bracket margins and approximate independence across brackets and states, conditional on the fitted weights. It excludes counterfactual uncertainty and uncertainty in the weights.`,
    } : {
      controlRationale: "Equal-weight Northeast state comparisons selected for similar regional exposure and no corresponding statewide by-right ADU reform taking effect in 2025. Local zoning and other housing policies may differ. Weights were not fitted to post-policy outcomes.",
      estimationAssumptions: "Compare each state's percentage among renter-occupied units with a computed ratio. The primary estimate differences 2024-to-2025 changes. Sampling uncertainty uses marginal ACS 90% bracket margins and approximate independent bracket, state, and annual estimates. It excludes uncertainty about the counterfactual. A separate linear pre-gap extrapolation uses its four-year residual variation and a t prediction interval. Neither method accounts for state-specific shocks, spillover, or statewide exposure misclassification.",
    }),
  });
}

async function replay(resultSlug, omitNewJersey = false) {
  const record = await request(path, { slug: resultSlug }, undefined, true) ?? await createComparison(resultSlug, omitNewJersey);
  const { snapshot } = record;
  return {
    url: new URL(`/api/knowledge/${path}?slug=${resultSlug}`, base).href,
    series: snapshot.series, estimate: snapshot.estimate, samplingInterval95: snapshot.samplingInterval95,
    preTrend: snapshot.preTrend, trendAdjusted: snapshot.trendAdjusted, singleControlEstimates: snapshot.singleControlEstimates,
    ...(synthetic && { weights: snapshot.controls.map(({ label }, index) => ({ label, weight: snapshot.weights[index] })),
      ridge: snapshot.ridge, preRmspe: snapshot.preRmspe, postPreRmspeRatio: snapshot.postPreRmspeRatio,
      spacePlacebos: snapshot.spacePlacebos, placeboRanks: snapshot.placeboRanks, timePlacebo: snapshot.timePlacebo,
      omittedDonors: snapshot.omittedDonors }),
    forecasts: snapshot.forecasts,
  };
}

const primary = await replay(slug);
const output = augmented ? { primary, withoutNewJersey: await replay(`${slug}-without-new-jersey`, true) } : primary;
console.log(JSON.stringify(output, null, 2));
