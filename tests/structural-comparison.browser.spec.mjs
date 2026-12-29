import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3000";
const comparisonPath = "/api/knowledge/inference/structural-model-comparison";
test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL, actionTimeout: 15_000, navigationTimeout: 20_000 });

async function fixtureWriter(request) {
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  return async (path, fields) => {
    const response = await request.post(new URL(`/api/knowledge/${path}`, baseUrl).href, {
      headers: { Authorization: `Bearer ${token}` },
      data: { source: "Structural comparison browser fixture", rationale: "Verify model priors using shared dataset evidence.", ...fields },
    });
    expect(response.status(), `POST ${path}: ${await response.text()}`).toBe(201);
    return response.json();
  };
}

test("compares structural models in the Workspace with default and explicit priors", async ({ page, request }) => {
  test.setTimeout(120_000);
  const write = await fixtureWriter(request);

  const { id: domainId, slug: domain } = await write("domains", {
    slug: `structural-browser-${randomUUID()}`, name: "Structural comparison browser fixture",
  });
  const define = async (entityKind, label) => {
    const { entityId, definitionId, revision } = await write("definitions", { domainId, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  };
  const problem = await define("problem", "Housing affordability");
  const burden = await define("observed_variable", "Rent burden");
  const population = await define("population", "Renting households");
  const referencePeriod = { start: "2024-01-01", end: "2024-12-31" };
  const scope = { population, geography: { namespace: "census-geoid", code: "0400000US25" }, temporalResolution: "annual" };
  const coverage = { ...scope, referencePeriod };
  const claim = await write("claims", { domainId, status: "hypothesized", proposition: "Rent burden can vary across markets.",
    scope: "Illustrative structural comparison.", participants: [{ entityId: problem.entityId, role: "problem" }] });
  const example = JSON.parse(await readFile(new URL("../examples/acs-2024-rent-burden.json", import.meta.url), "utf8"));
  const dataset = await write("datasets", { ...example, domain, metadata: { ...example.metadata, observationCoverage: [
    { rowKey: "0400000US25", transformationSlug: "rent-burden-30-plus", coverage },
  ] } });
  const { records } = await write("dataset-evidence", { target: burden, datasetId: dataset.datasetId, datasetVersion: dataset.version,
    transformationSlug: "rent-burden-30-plus", rowKeys: ["0400000US25", "0100000US"] });

  async function publish(framework, title, intercept, variance) {
    const { id: frameworkId } = await write("frameworks", { domainId, slug: framework, name: title });
    const { revision } = await write("membership", { frameworkId, expectedRevision: 1,
      definitions: [problem, burden, population].map((reference) => ({ ...reference, role: "adopts" })),
      claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
    const model = await write("structural-models", { domain, framework, revision, label: title, specification: {
      kind: "linear-gaussian", assumptions: "Fixed intercept and Gaussian residual.",
      equations: [{ variable: burden, intercept, noiseVariance: 9, parents: [], contract: { ...scope, unit: "percent" }, referencePeriod }],
    } });
    const measurement = await write("measurement-models", { domain, framework, revision, label: "Rent burden channel", specification: {
      kind: "linear-gaussian", version: 1, channel: { target: burden, variance, unit: "percent", targetCoverage: coverage,
        assumptions: "Additive Gaussian observation error." },
    } });
    return write("releases", { domain, framework, revision, title, structuralModel: { id: model.id, revision: model.revision },
      structuralEvidenceIds: [records[0].id], measurementModels: [{ id: measurement.id, revision: measurement.revision }] });
  }
  const first = await publish("supply", "Supply structural model", 51, 4);
  const second = await publish("financing", "Financing structural model", 54, 4);
  const incompatible = await publish("other", "Different calibration", 55, 9);

  const workspace = new URL("/knowledge", baseUrl);
  workspace.search = new URLSearchParams({ domain, framework: "supply", view: "releases" }).toString();
  await page.goto(workspace.href, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /^Release 1 · Supply structural model/ }).click();
  const panel = page.getByRole("region", { name: "Compare structural models" });
  await panel.getByLabel("Second release").selectOption(second.id);
  await expect(panel.locator(`option[value="${incompatible.id}"]`)).toHaveCount(0);
  await panel.getByRole("checkbox", { name: /0400000US25/ }).check();
  await expect(panel.getByRole("checkbox", { name: /0100000US/ })).toHaveCount(0);
  const probability = panel.getByLabel("First release prior probability");
  const rationaleField = panel.getByLabel("Model prior rationale");
  await expect(probability).toHaveValue("");
  await expect(rationaleField).toHaveValue("");

  async function compare() {
    const [response] = await Promise.all([
      page.waitForResponse((entry) => new URL(entry.url()).pathname === comparisonPath),
      panel.getByRole("button", { name: "Run comparison" }).click(),
    ]);
    expect(response.status()).toBe(200);
    const query = new URL(response.url()).searchParams;
    expect(query.get("numeratorReleaseId")).toBe(first.id);
    expect(query.get("denominatorReleaseId")).toBe(second.id);
    expect(query.getAll("evidenceId")).toEqual([records[0].id]);
    return { query, result: await response.json() };
  }
  const defaults = await compare();
  expect(defaults.query.has("numeratorModelPrior")).toBe(false);
  expect(defaults.query.has("modelPriorRationale")).toBe(false);
  expect(defaults.result.comparison.modelPriors).toEqual({ numerator: 0.5, denominator: 0.5 });
  const support = panel.getByRole("region", { name: "Structural model support" });
  await expect(support.getByRole("cell", { name: "50%", exact: true })).toHaveCount(2);

  await probability.fill("0.75");
  await panel.getByRole("button", { name: "Run comparison" }).click();
  await expect(panel.getByRole("alert")).toContainText("together");
  const rationale = "Earlier evidence favors supply & warrants 3:1 prior odds.";
  await rationaleField.fill(rationale);
  const weighted = await compare();
  expect(weighted.query.get("numeratorModelPrior")).toBe("0.75");
  expect(weighted.query.get("modelPriorRationale")).toBe(rationale);
  expect(weighted.result.comparison.modelPriors).toEqual({ numerator: 0.75, denominator: 0.25 });
  expect(weighted.result.comparison.modelPriorRationale).toBe(rationale);
  expect(weighted.result.comparison.bayesFactor).toBe(defaults.result.comparison.bayesFactor);
  const posterior = weighted.result.comparison.modelPosteriors;
  expect(posterior.numerator / posterior.denominator).toBeCloseTo(3 * defaults.result.comparison.bayesFactor, 12);
  await expect(support.getByRole("cell", { name: "75%", exact: true })).toHaveCount(1);
  await expect(support.getByRole("cell", { name: "25%", exact: true })).toHaveCount(1);
  await expect(panel.getByText(`Model prior rationale · ${rationale}`, { exact: true })).toBeVisible();
});

test("compares and replays composed releases on compatible mixed evidence", async ({ page, request }) => {
  test.setTimeout(120_000);
  const write = await fixtureWriter(request);
  const pin = ({ id, revision }) => ({ id, revision });
  const releasePin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });
  const adopt = (reference) => ({ ...reference, role: "adopts" });
  async function domain(name) {
    return write("domains", { slug: `${name}-${randomUUID()}`, name });
  }
  async function define(domainId, entityKind, label) {
    const { entityId, definitionId, revision } = await write("definitions", { domainId, entityKind, label, description: label });
    return { entityId, definitionId, revision };
  }
  async function framework(domain, name, definitions) {
    const { id: frameworkId } = await write("frameworks", { domainId: domain.id, slug: name, name });
    const problem = await define(domain.id, "problem", `${name} problem`);
    const claim = await write("claims", { domainId: domain.id, status: "hypothesized", proposition: `${name} outcomes vary.`,
      scope: "Synthetic markets", participants: [{ entityId: problem.entityId, role: "problem" }] });
    const membership = { frameworkId, definitions: [adopt(problem), ...definitions], claimLinks: [],
      claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }] };
    await write("membership", { ...membership, expectedRevision: 1 });
    return { scope: { domain: domain.slug, framework: name, revision: 2 }, membership };
  }
  async function evidence(domain, file, target, transformationSlug, rowKey, coverage) {
    const example = JSON.parse(await readFile(new URL(`../examples/${file}`, import.meta.url), "utf8"));
    const dataset = await write("datasets", { ...example, domain: domain.slug, metadata: { ...example.metadata,
      observationCoverage: [{ rowKey, transformationSlug, coverage }],
    } });
    const { records } = await write("dataset-evidence", { target, datasetId: dataset.datasetId, datasetVersion: dataset.version,
      transformationSlug, rowKeys: [rowKey] });
    return records[0];
  }
  async function structural(scope, equations) {
    return pin(await write("structural-models", { ...scope, label: "Component joint", specification: {
      kind: "linear-gaussian", assumptions: "Independent Gaussian residuals.", equations,
    } }));
  }

  const labor = await domain("labor-comparison");
  const housing = await domain("housing-comparison");
  const population = await define(labor.id, "population", "Shared population");
  const employment = await define(labor.id, "observed_variable", "Employment");
  const rate = await define(labor.id, "observed_variable", "Published market rate");
  const proxy = await define(housing.id, "observed_variable", "Housing input");
  const confidence = await define(housing.id, "observed_variable", "Housing confidence");
  const surveyItem = await define(housing.id, "observed_variable", "Survey response");
  const laborModel = await framework(labor, "labor", [employment, rate, population].map(adopt));
  const housingModel = await framework(housing, "housing", [...[proxy, confidence, surveyItem].map(adopt), {
    ...population, role: "references", sourceFramework: { domainId: labor.id, frameworkId: laborModel.membership.frameworkId, revision: 2 },
  }]);
  const comparison = await framework(housing, "composed", []);
  const coverage = { population, geography: { namespace: "market", code: "shared" }, temporalResolution: "annual" };
  const referencePeriod = { start: "2024-01-01", end: "2024-12-31" };
  const observationCoverage = { ...coverage, referencePeriod };
  const gaussian = await evidence(labor, "acs-2024-rent-burden.json", rate, "rent-burden-30-plus", "0400000US25", observationCoverage);
  const ordinal = await evidence(housing, "synthetic-housing-confidence-ordinal-survey.json", surveyItem, "confidence-item", "example-high", observationCoverage);
  const contract = { ...coverage, unit: "percent" };
  const equation = (variable, intercept, parents = [], scope = {}) => ({ variable, intercept, noiseVariance: 4, parents, ...scope });
  const laborMeasurement = await write("measurement-models", { ...laborModel.scope, label: "Market rate channel", specification: {
    kind: "linear-gaussian", version: 1, channel: { target: rate, variance: 4, unit: "percent", targetCoverage: observationCoverage,
      assumptions: "Additive observation error." },
  } });
  const laborRelease = await write("releases", { ...laborModel.scope, title: "Labor constituent", structuralEvidenceIds: [gaussian.id],
    structuralModel: await structural(laborModel.scope, [equation(employment, 52, [], { contract }),
      equation(rate, 0, [{ entityId: employment.entityId, coefficient: 1 }], { contract, referencePeriod })]),
    measurementModels: [pin(laborMeasurement)],
  });
  const housingStructural = await structural(housingModel.scope, [equation(proxy, 50, [], { contract }),
    equation(confidence, 0, [{ entityId: proxy.entityId, coefficient: 0.01 }], { contract: { ...coverage, unit: "index" }, referencePeriod })]);
  async function publishHousing(scope, threshold) {
    const measurement = await write("measurement-models", { ...scope, label: "Confidence survey", specification: {
      kind: "ordinal-probit", version: 1, channel: { target: confidence, observationTarget: surveyItem, unit: "survey-response-code", targetCoverage: observationCoverage,
        thresholds: [threshold], categories: [{ code: 30, label: "Low confidence" }, { code: 20, label: "High confidence" }],
        assumptions: "Independent standard normal response error." },
    } });
    return write("releases", { ...scope, title: "Housing constituent", structuralModel: housingStructural,
      measurementModels: [pin(measurement)], structuralEvidenceIds: [ordinal.id] });
  }
  const housingRelease = await publishHousing(housingModel.scope, 0.5);
  await write("membership", { ...housingModel.membership, expectedRevision: 2 });
  const changedHousing = await publishHousing({ ...housingModel.scope, revision: 3 }, 1);
  async function compose(revision, title, target, offset, variables = [proxy.entityId, confidence.entityId]) {
    if (revision > 2) await write("membership", { ...comparison.membership, expectedRevision: revision - 1 });
    return write("releases", { ...comparison.scope, revision, title, composition: {
      version: 2, assumptions: "Map labor conditions into the housing joint.",
      components: [{ release: releasePin(laborRelease), variableIds: [employment.entityId, rate.entityId] },
        { release: releasePin(target), variableIds: variables }],
      mappings: [{ source: { releaseId: laborRelease.id, entityId: employment.entityId },
        target: { releaseId: target.id, entityId: proxy.entityId }, transformation: { scale: 1, offset, noiseVariance: 1 },
        compatibility: { ...coverage, sourceUnit: "percent", targetUnit: "percent", unitMapping: "affine",
          semanticCorrespondence: "Employment informs the modeled housing input.", interpretation: "Compare explicit mappings." } }],
    } });
  }
  const first = await compose(2, "First composition", housingRelease, 0);
  const second = await compose(3, "Second composition", housingRelease, 20);
  await compose(4, "Changed calibration", changedHousing, 1);
  await compose(5, "Missing ordinal evidence", housingRelease, 1, [proxy.entityId]);

  const workspace = new URL("/knowledge", baseUrl);
  workspace.search = new URLSearchParams({ ...comparison.scope, revision: "", view: "releases" }).toString();
  await page.goto(workspace.href, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /^Release 1 · First composition/ }).click();
  await page.getByRole("button", { name: "Compile composed model" }).click();
  const tracePanel = page.getByRole("region", { name: "Mixed Gaussian and ordinal trace" });
  await tracePanel.getByRole("combobox", { name: "Outcome" }).selectOption(confidence.entityId);
  const traceButton = tracePanel.getByRole("button", { name: "Replay mixed conditioning trace" });
  const omissionButton = tracePanel.getByRole("button", { name: "Replay mixed observation omission" });
  await expect(traceButton).toBeDisabled();
  await expect(omissionButton).toBeDisabled();
  await tracePanel.getByRole("checkbox", { name: /^Ordinal/ }).check();
  await expect(traceButton).toBeDisabled();
  await tracePanel.getByRole("checkbox", { name: /^Gaussian/ }).check();
  await traceButton.click();
  const trace = tracePanel.getByRole("region", { name: "Replayed mixed conditioning trace" });
  await expect(trace.getByRole("status")).toContainText("After Gaussian evidence");
  await expect(trace.getByText(/After Gaussian and ordinal evidence/)).toBeVisible();
  await expect(trace.getByText(/Gaussian log density.*Conditional ordinal log probability.*Joint log score/)).toBeVisible();
  await expect(trace.getByRole("link", { name: "Ordinal measurement revision 1" })).toBeVisible();
  await expect(trace.getByText(/Latent response interval/)).toBeVisible();
  await omissionButton.click();
  const omissions = tracePanel.getByRole("region", { name: "Mixed observation omission" });
  await expect(omissions.getByRole("link", { name: "Pinned composition" })).toHaveAttribute("href", `/api/knowledge/releases/${first.id}`);
  for (const name of [/^Ordinal/, /^Gaussian/]) {
    const row = omissions.getByRole("row", { name });
    await expect(row.getByRole("link")).toHaveAttribute("href", /\/api\/knowledge\/dataset-evidence\//);
    await expect(row.getByRole("cell")).toHaveCount(2);
  }
  await tracePanel.getByRole("checkbox", { name: /^Gaussian/ }).uncheck();
  await expect(omissions).toHaveCount(0);
  await expect(omissionButton).toBeDisabled();
  const panel = page.getByRole("region", { name: "Compare composed releases" });
  const picker = panel.getByLabel("Second release");
  await expect(picker.locator("option")).toHaveCount(2);
  await picker.selectOption(second.id);
  const runButton = panel.getByRole("button", { name: "Run comparison" });
  await panel.getByRole("checkbox", { name: /High confidence/ }).check();
  await expect(runButton).toBeDisabled();
  await panel.getByRole("checkbox", { name: /0400000US25/ }).check();
  await panel.getByLabel("First release prior probability").fill("0.7");
  await panel.getByLabel("Model prior rationale").fill("Prior odds for the pinned mapping comparison.");

  const comparisonResponse = page.waitForResponse((entry) => new URL(entry.url()).pathname === comparisonPath);
  await runButton.click();
  const compared = await comparisonResponse;
  expect(compared.status()).toBe(200);
  const result = await compared.json();
  expect(result.inputs.releases).toEqual({ numerator: releasePin(first), denominator: releasePin(second) });
  expect(result.inputs.evidenceIds).toEqual([ordinal.id, gaussian.id]);
  await expect(panel.getByRole("columnheader", { name: "Log mixed evidence score" })).toBeVisible();
  await panel.getByText("Metric scope, validation, and uncertainty", { exact: true }).click();
  await expect(panel.getByText("conditional-ordinal-log-probability", { exact: true })).toBeVisible();
  await expect(panel.getByText("Predictive validation", { exact: true })).toBeVisible();
  await panel.getByText("Recorded comparison inputs", { exact: true }).click();
  await expect(panel.getByText(first.snapshotSha256, { exact: false })).toBeVisible();

  const replayResponse = page.waitForResponse((entry) => new URL(entry.url()).pathname === "/api/knowledge/inference/comparison/replay");
  await panel.getByRole("button", { name: "Replay comparison" }).click();
  const replayed = await replayResponse;
  expect(replayed.request().postDataJSON()).toEqual(result.inputs);
  expect(replayed.status()).toBe(200);
  expect(await replayed.json()).toEqual(result);
  await expect(panel.getByRole("status")).toHaveText("Comparison replayed from its recorded inputs.");

  const savedPath = "/api/knowledge/mixed-composition-comparisons";
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const savedTitle = "Original pinned market comparison";
  await panel.getByRole("button", { name: "Save comparison" }).click();
  const save = panel.getByRole("group", { name: "Save comparison" });
  await save.getByLabel("Comparison title").fill(savedTitle);
  await save.getByLabel("Source").fill("Workspace comparison fixture");
  await save.getByLabel("Rationale").fill("Keep evidence, release fingerprints, and model priors available for replay.");
  await save.getByLabel("Editor token").fill(token);
  const saveResponse = page.waitForResponse((entry) => new URL(entry.url()).pathname === savedPath && entry.request().method() === "POST");
  await save.getByRole("button", { name: "Save comparison" }).click();
  const saved = await saveResponse;
  expect(saved.status(), await saved.text()).toBe(201);
  const archive = await saved.json();
  expect(archive.snapshot).toEqual(result);
  const legacyInputs = structuredClone(result.inputs);
  expect(legacyInputs.metricContext.scope.evidence.map(({ channel }) => channel).sort()).toEqual(["gaussian", "ordinal"]);
  expect(legacyInputs.metricContext.metrics.ordinalLogProbabilityGivenGaussian.method.id).toBe("conditional-ordinal-log-probability");
  delete legacyInputs.metricContext;
  delete legacyInputs.uncertaintyVersion;
  const saveRequest = saved.request().postDataJSON();
  expect((await request.post(new URL(savedPath, baseUrl).href, { data: saveRequest })).status()).toBe(401);
  const retry = await request.post(new URL(savedPath, baseUrl).href, {
    headers: { Authorization: `Bearer ${token}` }, data: saveRequest,
  });
  expect(retry.status()).toBe(201);
  expect(await retry.json()).toEqual(archive);
  const legacy = await request.post(new URL(savedPath, baseUrl).href, {
    headers: { Authorization: `Bearer ${token}` }, data: { ...saveRequest, id: randomUUID(), title: "Version 1 comparison", inputs: legacyInputs },
  });
  expect(legacy.status(), await legacy.text()).toBe(201);
  const legacyRecord = await legacy.json();
  const legacyUrl = new URL(savedPath, baseUrl);
  legacyUrl.search = new URLSearchParams({ id: legacyRecord.id, replay: "true" });
  const legacyReplay = await request.get(legacyUrl.href);
  const legacyResult = { ...result, inputs: legacyInputs };
  delete legacyResult.uncertaintyReport;
  expect(await legacyReplay.json()).toEqual({ matches: true, result: legacyResult });

  await compose(6, "Later composition", housingRelease, 25);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /^Release 2 · Second composition/ }).click();
  await panel.getByRole("button", { name: new RegExp(savedTitle) }).click();
  await expect(panel.getByRole("heading", { name: savedTitle })).toBeVisible();
  await expect(panel.getByRole("rowheader", { name: "First composition" })).toBeVisible();
  const archivedReplayResponse = page.waitForResponse((entry) => {
    const url = new URL(entry.url());
    return url.pathname === savedPath && url.searchParams.get("replay") === "true";
  });
  await panel.getByRole("button", { name: "Replay comparison" }).click();
  const archivedReplay = await archivedReplayResponse;
  expect(new URL(archivedReplay.url()).searchParams.get("id")).toBe(archive.id);
  expect(archivedReplay.status()).toBe(200);
  expect(await archivedReplay.json()).toEqual({ matches: true, result });
  await expect(panel.getByRole("status")).toHaveText("Replay matches the saved comparison.");
  await panel.getByRole("button", { name: /Version 1 comparison/ }).click();
  await expect(panel.getByRole("heading", { name: "Version 1 comparison" })).toBeVisible();
  const legacyDetails = panel.locator('details:has(> summary:text-is("Metric scope, validation, and uncertainty"))');
  await legacyDetails.evaluate((element) => { element.open = true; });
  await expect(legacyDetails.getByText("Shared metric definitions are unavailable in this record.")).toBeVisible();
  await expect(legacyDetails.getByText("Shared uncertainty metadata is unavailable in this record.")).toBeVisible();
  await expect(panel.getByRole("rowheader", { name: "First composition" })).toBeVisible();
});
