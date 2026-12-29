import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { fractionCohorts, fractionMeasurementReviewInput, prepareFractionTransferStudy } from "./fixtures/fraction-transfer.mjs";
import { prepareGaussianHoldoutFixture } from "./fixtures/gaussian-holdout.mjs";
import { prepareGaussianPoissonFixture } from "./fixtures/gaussian-poisson.mjs";
import { preparePoissonFixture } from "./fixtures/poisson-release.mjs";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const path = "/api/knowledge/inference/comparison";
const archivePath = "/api/knowledge/held-out-comparisons";
test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL, actionTimeout: 15_000, navigationTimeout: 20_000 });

async function fixtureRequest(request) {
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  return async (endpoint, status, fields) => {
    const url = new URL(`/api/knowledge/${endpoint}`, baseUrl).href;
    const response = fields ? await request.post(url, {
      headers: { Authorization: `Bearer ${token}` },
      data: { source: "Synthetic holdout fixture", rationale: "Verify the comparison workspace.", ...fields },
    }) : await request.get(url);
    expect(response.status(), await response.text()).toBe(status);
    return response.json();
  };
}

async function openReleaseWorkspace(page, scope) {
  const url = new URL("/knowledge", baseUrl);
  url.search = new URLSearchParams({ domain: scope.domain, framework: scope.framework, view: "releases" }).toString();
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
}

async function openHoldoutPanel(page, scope, release) {
  await openReleaseWorkspace(page, scope);
  await page.getByRole("button", { name: `Release ${release.version} · ${release.title}`, exact: false }).click();
  await page.getByRole("link", { name: "Compare holdout predictions" }).click();
  return page.getByRole("region", { name: "Matched holdout comparison" });
}

test("authors, diagnoses, compares and replays the labor-to-permits composition in the Workspace", async ({ page, request }) => {
  test.setTimeout(90_000);
  const write = await fixtureRequest(request);
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));
  const { housing, baselineSpec, candidate, composition, forecastCutoff, source, target, holdout, observations, sourceFramework, publishSource } =
    await prepareGaussianPoissonFixture(write, example);
  await housing.seal(2);
  const baseline = await write("releases", 201, { ...housing.scope, revision: 3, title: "Intercept-only permit baseline", poissonModel: baselineSpec });
  await openReleaseWorkspace(page, candidate);
  const authoring = page.getByRole("region", { name: "Publish a scientific release" });
  const compositionToggle = authoring.getByLabel("Include a Gaussian-to-Poisson composition");
  await compositionToggle.check();
  await expect(authoring.getByLabel("Include a binary model")).toBeDisabled();
  await expect(authoring.getByLabel("Include a linear-Gaussian structural model")).toBeDisabled();
  await expect(authoring.getByRole("button", { name: "Validate composition" })).toBeDisabled();
  await authoring.getByLabel("Gaussian source release ID").fill(source.id);
  await authoring.getByLabel("Poisson target release ID").fill(target.id);
  await authoring.getByRole("button", { name: "Load Gaussian source release" }).click();
  await authoring.getByRole("button", { name: "Load Poisson target release" }).click();
  const output = authoring.getByRole("combobox", { name: "Gaussian output", exact: true });
  await output.selectOption({ label: "Employment rate of working-age residents · 2025-01-01 to 2025-12-31 · percent" });
  const rowPicker = authoring.getByRole("combobox", { name: "Held-out count row", exact: true });
  await expect(rowPicker.locator("option")).toHaveCount(3);
  await rowPicker.selectOption(holdout.count.id);
  await authoring.getByLabel("Semantic correspondence").fill(composition.mapping.semanticCorrespondence);
  await authoring.getByLabel("Prediction assumptions").fill(composition.assumptions);
  const validate = authoring.getByRole("button", { name: "Validate composition" });
  await validate.click();
  const diagnostic = authoring.getByRole("alert");
  await expect(diagnostic).toContainText("Scope incompatibility");
  await expect(diagnostic).toContainText("period-mismatch · /composition/source/referencePeriod");
  await expect(authoring.getByRole("button", { name: "Publish release" })).toHaveCount(0);
  await output.selectOption({ label: "Employment rate of working-age residents · 2026-01-01 to 2026-12-31 · percent" });
  await expect(diagnostic).toHaveCount(0);
  await validate.click();
  await expect(authoring.getByText(/Same-period Gaussian-to-Poisson composition validated/)).toBeVisible();
  await authoring.getByLabel("Prediction assumptions").fill(`${composition.assumptions} The prediction is conditional on the recorded exposure.`);
  await expect(authoring.getByRole("button", { name: "Publish release" })).toHaveCount(0);
  await validate.click();
  await authoring.getByLabel("Release title").fill(candidate.title);
  await authoring.getByLabel("Source", { exact: true }).fill("Synthetic labor and permit panel");
  await authoring.getByLabel("Rationale", { exact: true }).fill("Publish a same-period forecast for the Alder holdout.");
  await authoring.getByLabel("Editor token").fill(process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
    (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim());
  const publication = page.waitForResponse((entry) => new URL(entry.url()).pathname === "/api/knowledge/releases" && entry.request().method() === "POST");
  await authoring.getByRole("button", { name: "Publish release" }).click();
  const published = await publication;
  expect(published.status(), await published.text()).toBe(201);
  const composed = await published.json();
  expect(composed.snapshot.composition).toMatchObject({
    ...composition, assumptions: `${composition.assumptions} The prediction is conditional on the recorded exposure.`,
    validation: { version: 5, exposureEvidenceId: holdout.exposure.id },
  });
  await expect(authoring.getByText("Scientific release 1 published.")).toBeVisible();
  expect((await write(`releases/${composed.id}/compile`, 200)).predictionContract).toEqual(composed.snapshot.composition);
  await page.getByRole("button", { name: "Compile composed model" }).click();
  const prediction = page.getByRole("region", { name: "Composed count prediction" });
  await prediction.getByRole("checkbox", { name: /62 percent/ }).check();
  await prediction.getByRole("checkbox", { name: /61 percent/ }).check();
  await prediction.getByRole("button", { name: "Predict the held-out count" }).click();
  await expect(prediction.getByRole("status")).toContainText("Observed count 4");
  await prediction.getByRole("button", { name: "Replay composed prediction trace" }).click();
  const trace = prediction.getByRole("region", { name: "Gaussian-to-Poisson prediction trace" });
  await expect(trace.getByRole("link", { name: "Pinned Gaussian release" })).toHaveAttribute("href", `/api/knowledge/releases/${source.id}`);
  await expect(trace.getByRole("link", { name: "Pinned Poisson release" })).toHaveAttribute("href", `/api/knowledge/releases/${target.id}`);
  await expect(trace.getByText(/Conditioned Gaussian mean 60.4 percent/)).toBeVisible();
  await expect(trace.getByText(/Standardized Gaussian mean 1.08/)).toBeVisible();
  await expect(trace.getByText(/Gaussian predictor variance/)).toBeVisible();
  await expect(trace.getByRole("link", { name: "Held-out count (scoring)" })).toBeVisible();
  await prediction.getByRole("button", { name: "Replay Gaussian observation omission" }).click();
  const omission = prediction.getByRole("region", { name: "Gaussian observation omission" });
  const earlier = omission.getByRole("row", { name: /62 percent/ });
  const samePeriod = omission.getByRole("row", { name: /61 percent/ });
  await expect(earlier.getByRole("link")).toHaveAttribute("href", `/api/knowledge/dataset-evidence/${observations[0].record.id}`);
  await expect(earlier.getByRole("cell", { name: "60.4 (0)", exact: true })).toBeVisible();
  await expect(samePeriod.getByRole("cell", { name: "58 (+2.4)", exact: true })).toBeVisible();
  await prediction.getByRole("button", { name: "Coefficient prior sensitivity", exact: true }).click();
  const priorForm = prediction.getByRole("group", { name: "Alternative coefficient prior" });
  await priorForm.getByLabel("Coefficient").selectOption("slope");
  await expect(priorForm.getByLabel("Lower bound")).toHaveValue("-1");
  await priorForm.getByLabel("Alternative prior rationale").fill("Confirm identical predictions under the released bounds.");
  await priorForm.getByRole("button", { name: "Replay prior sensitivity" }).click();
  const sensitivity = prediction.getByRole("region", { name: "Composed coefficient prior sensitivity" });
  await expect(sensitivity.getByText(/Fixed Gaussian predictor mean 60.4 percent/)).toBeVisible();
  await expect(sensitivity.getByRole("columnheader", { name: /Gaussian predictor variance contribution/ })).toBeVisible();
  await expect(sensitivity.getByRole("row", { name: /Change/ }).getByRole("cell")).toHaveText(["0", "0", "0", "0", "0", "0"]);
  await sensitivity.getByText("Prior sensitivity replay request", { exact: true }).click();
  const sensitivityInputs = JSON.parse(await sensitivity.getByLabel("Prior sensitivity request JSON").inputValue());
  expect(sensitivityInputs).toMatchObject({ countEvidenceId: holdout.count.id, coefficient: "slope",
    execution: { release: { id: composed.id } }, prior: { lower: -1, upper: 2 } });
  await prediction.getByRole("button", { name: "Replay Poisson training-row omission" }).click();
  const trainingOmission = prediction.getByRole("region", { name: "Poisson training-row omission" });
  await expect(trainingOmission.getByText(/Fixed Gaussian predictor mean 60.4 percent/)).toBeVisible({ timeout: 20_000 });
  await expect(trainingOmission.getByRole("columnheader", { name: "Gaussian predictor variance contribution" })).toBeVisible();
  await expect(trainingOmission.getByRole("link", { name: "Held-out count" })).toHaveAttribute("href", `/api/knowledge/dataset-evidence/${holdout.count.id}`);
  for (const key of ["alder-2025", "birch-2025", "cedar-2025"]) {
    const row = trainingOmission.getByRole("row", { name: new RegExp(key) });
    await expect(row.getByRole("link")).toHaveCount(3);
    await expect(row.getByRole("cell")).toHaveCount(6);
  }
  await prediction.getByRole("checkbox", { name: /62 percent/ }).uncheck();
  await expect(omission).toHaveCount(0);
  await expect(sensitivity).toHaveCount(0);
  await expect(trainingOmission).toHaveCount(0);
  await expect(prediction.getByRole("button", { name: "Replay Gaussian observation omission" })).toHaveCount(0);
  await page.getByRole("link", { name: "Compare holdout predictions" }).click();
  const panel = page.getByRole("region", { name: "Matched holdout comparison" });
  const options = panel.getByRole("combobox", { name: "Second release" });
  await options.selectOption(baseline.id);
  expect(await options.locator(`option[value="${target.id}"]`).count()).toBe(0);
  await panel.getByLabel("Forecast cutoff").fill(forecastCutoff);
  const conditioning = panel.getByRole("group", { name: "Gaussian conditioning evidence (optional)" });
  await expect(conditioning.getByRole("checkbox")).toHaveCount(1);
  await conditioning.getByRole("checkbox").check();
  await panel.getByLabel("First release availability rationale").fill("The synthetic 2025 employment survey and source model were available at the cutoff.");
  await panel.getByLabel("Second release availability rationale").fill("The training outcomes and planned exposure were known at the cutoff.");
  const response = page.waitForResponse((entry) => new URL(entry.url()).pathname === path && entry.request().method() === "POST");
  await panel.getByRole("button", { name: "Run holdout comparison" }).click();
  const run = await response;
  expect(run.status(), await run.text()).toBe(200);
  const result = await run.json();
  expect(result.inputs.plan.numerator.gaussianConditioningEvidenceIds).toEqual([observations[0].record.id]);
  const table = panel.getByRole("region", { name: "Holdout scores and predictive uncertainty" }).getByRole("table");
  const outcome = table.getByRole("row", { name: /alder-2026/ });
  await expect(panel.getByText("1 of 1 outcomes scored by both releases", { exact: false })).toBeVisible();
  await expect(outcome.getByText(/Conditional count variance/)).toHaveCount(2);
  await expect(outcome.getByText(/Coefficient variance/)).toHaveCount(2);
  await expect(outcome.getByText(/Predictor variance/)).toHaveCount(1);
  const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
  const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6, signDisplay: "exceptZero" });
  const scores = [number.format(result.comparison.numeratorTotal), number.format(result.comparison.denominatorTotal),
    signed.format(result.comparison.difference)];
  await expect(table.getByRole("row", { name: /Totals/ }).getByRole("cell")).toHaveText(scores);

  await panel.getByRole("button", { name: "Save holdout comparison", exact: true }).click();
  const form = panel.getByRole("group", { name: "Save holdout comparison", exact: true });
  const title = "Labor-to-permits before an employment release successor";
  await form.getByLabel("Comparison title").fill(title);
  await form.getByLabel("Source").fill("Synthetic labor and permit panel");
  await form.getByLabel("Rationale").fill("Freeze the matched count, availability rationale, and paired predictions.");
  await form.getByRole("button", { name: "Save comparison", exact: true }).click();
  await expect(panel.getByText("Holdout comparison saved.")).toBeVisible();

  await sourceFramework.seal(2);
  await publishSource(3, 9);
  const baselinePanel = await openHoldoutPanel(page, housing.scope, baseline);
  await baselinePanel.getByRole("region", { name: "Saved holdout comparisons" }).getByRole("button", { name: new RegExp(title) }).click();
  await expect(baselinePanel.getByRole("row", { name: /Totals/ }).getByRole("cell")).toHaveText(scores);
  await baselinePanel.getByRole("button", { name: "Replay holdout comparison" }).click();
  await expect(baselinePanel.getByText("Replay matches the saved holdout comparison.")).toBeVisible();
});

test("shows matched permit scores, uncertainty, replay, and incomplete predictions", async ({ page, request }) => {
  test.setTimeout(90_000);
  const write = await fixtureRequest(request);
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));
  const { scope, seal, specification, publishData } = await preparePoissonFixture(write, example, "Permit comparison workspace");
  const intercept = { ...specification };
  delete intercept.covariate;
  const baseline = await write("releases", 201, { ...scope, title: "Permit baseline", poissonModel: { ...intercept,
    rows: specification.rows.map(({ role, countEvidenceId, exposureEvidenceId }) => ({ role, countEvidenceId, exposureEvidenceId })),
  } });
  await seal(2);
  const slope = await write("releases", 201, { ...scope, revision: 3, title: "Permit lagged-rate model", poissonModel: specification });
  const sharpRows = await publishData(example.sourceText.replace("cedar-2025|9|", "cedar-2025|100000|"), 1);
  await seal(3);
  const sharp = await write("releases", 201, { ...scope, revision: 4, title: "Permit model with a failed fit",
    poissonModel: { ...specification, rows: sharpRows.map((row, index) => row.role === "holdout" ? specification.rows[index] : row) } });

  const panel = await openHoldoutPanel(page, scope, baseline);
  await page.getByRole("button", { name: "Compile Poisson model" }).click();
  await page.getByRole("button", { name: "Evaluate held-out counts" }).click();
  const fit = page.getByRole("region", { name: "Held-out count predictions" });
  await fit.getByText("Holdout fit diagnostics", { exact: true }).click();
  await expect(fit.getByText(/observed zeros.*expected zeros/)).toBeVisible();
  await fit.getByText("Metric scope, validation, and uncertainty", { exact: true }).click();
  await expect(fit.getByText(/variability across evaluation samples is unestimated/)).toBeVisible();
  await fit.getByRole("button", { name: "Replay prediction trace for alder-2026" }).click();
  const trace = fit.getByRole("region", { name: "Prediction trace for alder-2026" });
  await expect(trace.getByRole("link", { name: "Pinned release" })).toHaveAttribute("href", `/api/knowledge/releases/${baseline.id}`);
  await expect(trace.getByRole("link", { name: "Held-out count (scoring)" })).toBeVisible();
  await expect(trace.getByText("log(λ) = log(exposure) + intercept", { exact: true })).toBeVisible();
  await expect(trace.getByText(/The held-out count enters the score only/)).toBeVisible();
  const table = panel.getByRole("region", { name: "Holdout scores and predictive uncertainty" }).getByRole("table");
  const alder = table.getByRole("row", { name: /alder-2026/ });
  const totals = table.getByRole("row", { name: /Totals/ });

  async function run(partner, grouped = false) {
    await panel.getByRole("combobox", { name: "Second release" }).selectOption(partner.id);
    await panel.getByLabel("Forecast cutoff").fill("2025-12-31");
    await panel.getByLabel("First release availability rationale").fill("Synthetic training counts and exposures were fixed before forecasting.");
    await panel.getByLabel("Second release availability rationale").fill("Synthetic predictors, counts and priors were fixed before forecasting.");
    await panel.getByRole("combobox", { name: "Validation design" }).selectOption(grouped ? "sampling" : "single");
    if (grouped) {
      await panel.getByLabel("Grouped sampling rationale").fill("Treat the simulated municipalities as independent and exchangeable conditional on the fitted models.");
    }
    const response = page.waitForResponse((entry) => new URL(entry.url()).pathname === path && entry.request().method() === "POST");
    await panel.getByRole("button", { name: "Run holdout comparison" }).click();
    const run = await response;
    expect(run.status(), await run.text()).toBe(200);
    return run.json();
  }

  const result = await run(slope, true);
  expect(result.inputs.version).toBe(2);
  expect(result.validation.standardError).toBeGreaterThan(0);
  await expect(panel.getByRole("region", { name: "Grouped validation by geography" }).getByText(/Paired total standard error/)).toBeVisible();
  await expect(panel.getByRole("region", { name: "Paired differences by geography" }).getByRole("rowheader")).toHaveCount(4);
  expect(result.inputs.plan.holdoutEvidenceIds).toEqual(specification.rows.filter(({ role }) => role === "holdout")
    .map(({ countEvidenceId }) => countEvidenceId));
  await expect(panel.getByText("4 of 4 outcomes scored by both releases", { exact: false })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: /Permit baseline.*log predictive mass/ })).toBeVisible();
  await expect(panel.getByRole("table", { name: "Pre-outcome release provenance" })).toHaveCount(0);
  await expect(panel.getByRole("region", { name: "Frozen holdout registration" })).toHaveCount(0);
  await expect(table.getByText(/95% predictive interval/)).toHaveCount(0);
  await expect(alder.getByText(/Conditional count variance/)).toHaveCount(2);
  await expect(alder.getByText(/Coefficient variance/)).toHaveCount(2);
  await expect(alder.getByText("Measurement variance 0")).toHaveCount(2);
  await panel.getByText("Metric scope, validation, and uncertainty", { exact: true }).click();
  await expect(panel.getByText("first-total-minus-second-total", { exact: true })).toBeVisible();
  await expect(panel.getByText("Paired log score difference · Uncertainty schema v1")).toBeVisible();
  await alder.getByText("Other uncertainty components").first().click();
  const rowUncertainty = alder.locator("details[open]").first();
  await expect(rowUncertainty.getByText(/Variance 0 \(permits\)²/)).toBeVisible();
  await expect(rowUncertainty.getByText(/Unavailable · Uncertainty over alternative structures/)).toBeVisible();
  const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6, signDisplay: "exceptZero" });
  await expect(totals.getByRole("cell")).toHaveText(["-17.617", "-18.2737", signed.format(result.comparison.difference)]);
  await panel.getByRole("button", { name: "Replay holdout comparison" }).click();
  await expect(panel.getByText("Comparison replayed from its recorded inputs.")).toBeVisible();

  await panel.getByRole("button", { name: "Save holdout comparison", exact: true }).click();
  const saveForm = panel.getByRole("group", { name: "Save holdout comparison", exact: true });
  const title = "Permit comparison before successor";
  await saveForm.getByLabel("Comparison title").fill(title);
  await saveForm.getByLabel("Source").fill("Synthetic municipal permit panel");
  await saveForm.getByLabel("Rationale").fill("Preserve scores and predictions for the original release pair.");
  await saveForm.getByLabel("Editor token").fill(process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
    (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim());
  const saveResponse = page.waitForResponse((entry) => new URL(entry.url()).pathname === archivePath && entry.request().method() === "POST");
  await saveForm.getByRole("button", { name: "Save comparison", exact: true }).click();
  const saved = await saveResponse;
  expect(saved.status(), await saved.text()).toBe(201);
  const savedRecord = await saved.json();
  expect(savedRecord.snapshot).toEqual(result);
  await expect(panel.getByText("Holdout comparison saved.")).toBeVisible();

  await seal(4);
  await write("releases", 201, { ...scope, revision: 5, title: "Permit successor",
    poissonModel: { ...specification, interceptPrior: { ...specification.interceptPrior, lower: -9 } } });
  const alternatePanel = await openHoldoutPanel(page, scope, slope);
  await alternatePanel.getByRole("region", { name: "Saved holdout comparisons" }).getByRole("button", { name: new RegExp(title) }).click();
  await expect(alternatePanel.getByRole("heading", { name: title })).toBeVisible();
  await expect(alternatePanel.getByRole("row", { name: /Totals/ }).getByRole("cell"))
    .toHaveText(["-17.617", "-18.2737", signed.format(result.comparison.difference)]);
  await expect(alternatePanel.getByRole("columnheader", { name: /Permit baseline.*First release/ })).toBeVisible();
  await expect(alternatePanel.getByRole("link", { name: "Saved comparison JSON" })).toHaveAttribute("href", `${archivePath}?id=${savedRecord.id}`);
  await expect(alternatePanel.getByRole("region", { name: "Grouped validation by geography" }).getByText(/Paired total standard error/)).toBeVisible();
  await alternatePanel.getByRole("button", { name: "Replay holdout comparison" }).click();
  await expect(alternatePanel.getByText("Replay matches the saved holdout comparison.")).toBeVisible();

  await openHoldoutPanel(page, scope, baseline);
  await run(sharp);
  await expect(panel.getByText("0 of 4 outcomes scored by both releases", { exact: false })).toBeVisible();
  await expect(table.getByText("Failed prediction", { exact: true })).toHaveCount(4);
  await expect(alder.getByText(/did not converge/)).toBeVisible();
  await expect(totals.getByRole("cell")).toHaveText(["-17.617", "Unavailable", "Withheld"]);

  // A missing prediction is distinct from a failed backend run in the shared result.
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    const row = result.rows[0];
    row.denominator = { status: "missing", diagnostic: { stage: "evidence", severity: "error", code: "missing-holdout-prediction",
      evidenceId: row.evidenceId, message: "The execution did not supply a prediction for this outcome." } };
    row.difference = null;
    result.evaluatedRowCount--;
    result.comparison.denominatorTotal = null;
    result.comparison.difference = null;
    await route.fulfill({ response, json: result });
  });
  await run(slope);
  await expect(alder.getByText("Missing prediction", { exact: true })).toBeVisible();
  await expect(alder.getByText("The execution did not supply a prediction for this outcome.")).toBeVisible();
  await expect(totals.getByRole("cell")).toHaveText(["-17.617", "Unavailable", "Withheld"]);

  await page.setViewportSize({ width: 390, height: 844 });
  const scrollRegion = panel.getByRole("region", { name: "Holdout scores and predictive uncertainty" });
  await expect(scrollRegion).toBeVisible();
  expect(await scrollRegion.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("replays a library checkout prediction with its frozen covariate in the Workspace", async ({ page, request }) => {
  const write = await fixtureRequest(request);
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-library-checkouts.json", import.meta.url), "utf8"));
  const { scope, specification } = await preparePoissonFixture(write, example, "Library prediction trace workspace");
  const release = await write("releases", 201, { ...scope, title: "Library forecast", poissonModel: {
    ...specification, interceptPrior: { lower: -5, upper: 1, rationale: "Bound checkout rates per open hour." },
  } });
  await openReleaseWorkspace(page, scope);
  await page.getByRole("button", { name: `Release ${release.version} · ${release.title}` }).click();
  await page.getByRole("button", { name: "Compile Poisson model" }).click();
  await page.getByRole("button", { name: "Evaluate held-out counts" }).click();
  await page.getByRole("button", { name: "Replay prediction trace for hill-2026" }).click();
  const trace = page.getByRole("region", { name: "Prediction trace for hill-2026" });
  await expect(trace.getByRole("link", { name: "Direct-count measurement revision 1" })).toBeVisible();
  await expect(trace.getByRole("link", { name: "covariate", exact: true })).toBeVisible();
  await expect(trace.getByText(/Standardized covariate/)).toBeVisible();
  await expect(trace.getByText(/Predictive mean .* checkouts .* Log predictive mass/)).toBeVisible();
  await page.getByRole("button", { name: "Coefficient prior sensitivity for hill-2026" }).click();
  const form = page.getByRole("group", { name: "Alternative coefficient prior" });
  await form.getByLabel("Coefficient").selectOption("slope");
  await expect(form.getByLabel("Lower bound")).toHaveValue("-1");
  await form.getByLabel("Coefficient").selectOption("intercept");
  await expect(form.getByLabel("Lower bound")).toHaveValue("-5");
  await form.getByLabel("Lower bound").fill("-3");
  await form.getByLabel("Upper bound").fill("-2");
  await form.getByLabel("Alternative prior rationale").fill("Test a narrower range of checkout rates.");
  await form.getByRole("button", { name: "Replay prior sensitivity" }).click();
  const sensitivity = page.getByRole("region", { name: "Coefficient prior sensitivity for hill-2026" });
  await expect(sensitivity.getByText(/Alternative intercept prior is uniform/)).toBeVisible();
  await expect(sensitivity.getByRole("row", { name: /Change/ }).getByRole("cell")).toHaveCount(3);
  await sensitivity.getByText("Prior sensitivity replay request", { exact: true }).click();
  const inputs = JSON.parse(await sensitivity.getByLabel("Prior sensitivity request JSON").inputValue());
  expect(inputs.prior).toEqual({ lower: -3, upper: -2, rationale: "Test a narrower range of checkout rates." });
  expect(inputs.execution.release.id).toBe(release.id);
});

test("selects Gaussian training and holdout evidence and shows density and propagated variance", async ({ page, request }) => {
  test.setTimeout(90_000);
  const write = await fixtureRequest(request);
  const { scope, baseline, alternate, training, holdout } =
    await prepareGaussianHoldoutFixture((endpoint, fields) => write(endpoint, 201, fields));
  const panel = await openHoldoutPanel(page, scope, baseline);
  await panel.getByRole("combobox", { name: "Second release" }).selectOption(alternate.id);
  await panel.getByLabel("Forecast cutoff").fill("2024-12-31");
  const outcomes = panel.getByRole("group", { name: "Holdout outcomes" });
  await expect(outcomes.getByRole("checkbox")).toHaveCount(2);
  for (const { observation } of holdout) await outcomes.getByRole("checkbox", { name: new RegExp(observation.rowKey) }).check();
  for (const candidate of ["First", "Second"]) {
    const trainingEvidence = panel.getByRole("group", { name: `${candidate} release training evidence` });
    await expect(trainingEvidence.getByRole("checkbox")).toHaveCount(1);
    await trainingEvidence.getByRole("checkbox", { name: /2024/ }).check();
    await panel.getByLabel(`${candidate} release availability rationale`).fill("Fixed coefficients and the 2024 index were available at the cutoff.");
  }
  const response = page.waitForResponse((entry) => new URL(entry.url()).pathname === path && entry.request().method() === "POST");
  await panel.getByRole("button", { name: "Run holdout comparison" }).click();
  const result = await response;
  expect(result.status(), await result.text()).toBe(200);
  const { numerator, denominator, holdoutEvidenceIds } = result.request().postDataJSON();
  expect(numerator.trainingEvidenceIds).toEqual([training.id]);
  expect(denominator.trainingEvidenceIds).toEqual([training.id]);
  expect(new Set(holdoutEvidenceIds)).toEqual(new Set(holdout.map(({ id }) => id)));
  await expect(panel.getByText("2 of 2 outcomes scored by both releases", { exact: false })).toBeVisible();
  const table = panel.getByRole("table");
  await expect(table.getByRole("columnheader", { name: /Gaussian baseline.*log predictive density/ })).toBeVisible();
  await expect(table.getByText(/Propagated posterior variance/)).toHaveCount(4);
  await expect(table.getByText("Coefficient variance not estimated", { exact: true })).toHaveCount(4);
  await expect(table.getByText("Measurement variance 1", { exact: true })).toHaveCount(4);
});

test("reports and historically replays the fraction-equivalence finding and review", async ({ page, request }) => {
  test.setTimeout(90_000);
  const send = await fixtureRequest(request);
  const write = (endpoint, fields) => send(endpoint, 201, fields);
  const evaluationCohorts = fractionCohorts.toReversed();
  const timing = JSON.parse(await readFile(new URL("./fixtures/fraction-study-attestation.json", import.meta.url), "utf8"));
  timing.attestation.approvedOutcomeKeys = evaluationCohorts.map(({ code }) => code);
  const fixture = await prepareFractionTransferStudy(write, evaluationCohorts, timing);
  const response = await request.post(new URL(path, baseUrl).href, { data: fixture.plan });
  expect(response.status(), await response.text()).toBe(200);
  const { inputs } = await response.json();
  const saved = await write("held-out-comparisons", { id: randomUUID(), title: "Synthetic fraction transfer holdout", inputs });
  const measurementInput = fractionMeasurementReviewInput(fixture.candidate, fixture.holdout[0]);
  const measurementReview = await write("measurement-validations", measurementInput);
  const baselineReview = await write("measurement-validations", fractionMeasurementReviewInput(fixture.baseline, fixture.holdout[1]));
  const finding = await write("research/findings", fixture.findingInput(saved, [measurementReview, baselineReview]));
  const newerReview = await write("measurement-validations", {
    ...measurementInput, validationId: measurementReview.id, expectedVersion: measurementReview.version,
    findings: measurementInput.findings.map((entry) => entry.dimension === "criterion" ? { ...entry, status: "mismatch" } : entry),
  });
  expect(newerReview).toMatchObject({ version: 2, snapshot: { status: "unsupported" } });
  const review = await write("research/revisions", fixture.reviewInput(finding.id));
  const decided = await write("research/revisions", fixture.decisionInput(review.id, saved.id));

  async function expectFractionIntervals(table) {
    // Reference moments: candidate means 2/3 and -1/3 with variance 13/6, baseline mean 0 with variance 5/2.
    const candidateBounds = [
      ["classroom-a", "-2.21832 to 3.55166"],
      ["classroom-b", "-3.21832 to 2.55166"],
    ];
    for (const [classroom, bounds] of candidateBounds) {
      const cells = table.getByRole("row", { name: new RegExp(`^${classroom}`) }).getByRole("cell");
      await expect(cells.nth(0).getByText(`95% predictive interval ${bounds} index`, { exact: true })).toBeVisible();
      await expect(cells.nth(1).getByText("95% predictive interval -3.09898 to 3.09898 index", { exact: true })).toBeVisible();
    }
  }

  async function expectReleasePairs(report, verifyRecords = false) {
    const provenance = report.getByRole("table", { name: "Pre-outcome release provenance" });
    await expect(provenance.getByRole("link")).toHaveCount(4);
    for (const [frozen, evaluation] of [[fixture.frozenCandidate, fixture.candidate], [fixture.frozenBaseline, fixture.baseline]]) {
      const row = provenance.getByRole("row").filter({ has: page.getByRole("rowheader", { name: evaluation.title, exact: true }) });
      const pairs = [[frozen, "Frozen release JSON"], [evaluation, "Evaluation release JSON"]];
      for (const [column, [pin, label]] of pairs.entries()) {
        const cell = row.getByRole("cell").nth(column);
        const link = cell.getByRole("link", { name: label, exact: true });
        await expect(link).toHaveAttribute("href", `/api/knowledge/releases/${pin.id}`);
        await expect(cell.getByText(pin.snapshotSha256, { exact: true })).toBeVisible();
        if (verifyRecords) {
          const linked = await request.get(new URL(await link.getAttribute("href"), baseUrl).href);
          expect(linked.status(), await linked.text()).toBe(200);
          expect(await linked.json()).toMatchObject({ id: pin.id, snapshotSha256: pin.snapshotSha256 });
        }
      }
    }
  }

  async function expectFrozenRegistration(report) {
    const registration = report.getByRole("region", { name: "Frozen holdout registration" });
    await expect(registration.getByText("Registered cutoff", { exact: true })).toBeVisible();
    await expect(registration.getByText("2025-10-12", { exact: true })).toBeVisible();
    await expect(registration.getByText("2025-10-12 inclusive to 2025-11-03 exclusive", { exact: true })).toBeVisible();
    await expect(registration.getByText("America/New_York", { exact: true })).toBeVisible();
    const { reference, missingKeyCount, duplicateKeyCount, excludedForTimingCount } = timing.attestation;
    const timingDetails = [
      ["Timing source", "Custodian attestation"],
      ["Custodian reference", reference],
      ["Unresolved missing keys", String(missingKeyCount)],
      ["Unresolved duplicate keys", String(duplicateKeyCount)],
      ["Excluded for timing", String(excludedForTimingCount)],
    ];
    for (const [label, value] of timingDetails) {
      const row = registration.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) });
      await expect(row.locator("dd")).toHaveText(value);
    }
    const { definitionId, revision } = fixture.holdout[0].observation.coverage.population;
    await expect(registration.getByRole("list", { name: "Registered outcome scopes" }).getByRole("listitem"))
      .toHaveText(["classroom-b", "classroom-a"].map((classroom) =>
        `${classroom} · synthetic-classroom ${classroom} · weekly · Population definition ${definitionId} r${revision} · 2025-11-03 to 2025-11-09`));
  }

  const panel = await openHoldoutPanel(page, fixture.scope, fixture.candidate);
  await panel.getByRole("button", { name: saved.title }).click();
  await expectFractionIntervals(panel.getByRole("region", { name: "Holdout scores and predictive uncertainty" }));
  await expectReleasePairs(panel);
  await expectFrozenRegistration(panel);
  await panel.getByRole("link", { name: "Open comparison report" }).click();
  const reportPath = `/knowledge/comparison-reports?holdoutId=${saved.id}`;
  const reportUrl = new URL(reportPath, baseUrl).href;
  await expect(page).toHaveURL(reportUrl);
  await expect(page.getByRole("heading", { level: 1, name: saved.title })).toBeVisible();
  await expectFrozenRegistration(page);
  await expect(page.getByText(`2 of 2 outcomes scored by both releases · Forecast cutoff ${fixture.plan.forecastCutoff}`)).toBeVisible();
  const table = page.getByRole("region", { name: "Holdout scores and predictive uncertainty" });
  for (const release of [fixture.candidate, fixture.baseline]) {
    await expect(table.getByRole("columnheader", { name: new RegExp(release.title) })).toBeVisible();
  }
  for (const { id, observation } of fixture.holdout) {
    await expect(table.getByRole("link", { name: observation.rowKey })).toHaveAttribute("href", `/api/knowledge/dataset-evidence/${id}`);
  }
  await expectFractionIntervals(table);
  await expect(table.getByText("Measurement variance 0.5", { exact: true })).toHaveCount(4);
  await expect(table.getByRole("row", { name: /^Totals/ }).getByRole("cell")).toHaveText(["-2.64312", "-3.00417", "+0.36105"]);
  await page.getByText("Recorded comparison inputs", { exact: true }).click();
  const recorded = await page.locator("details").filter({ hasText: "Recorded comparison inputs" }).locator("code").textContent();
  expect(JSON.parse(recorded)).toEqual(saved.snapshot.inputs);

  await fixture.seal(5);
  const successor = await fixture.publish(6, 0.25, "Later fraction proficiency specification");
  expect(successor.previousReleaseId).toBe(fixture.candidate.id);
  const reportReplay = page.waitForResponse((entry) =>
    entry.url() === new URL(`${archivePath}?id=${saved.id}&replay=true`, baseUrl).href);
  await page.getByRole("button", { name: "Replay archived result" }).click();
  const archived = await reportReplay;
  expect(archived.status(), await archived.text()).toBe(200);
  expect(await archived.json()).toEqual({ matches: true, result: saved.snapshot });
  await expect(page.getByText("Replay matches the archived result.", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Research finding and review" }).click();
  await expect(page).toHaveURL(new URL(`/research?question=${fixture.question.slug}#finding-${finding.id}`, baseUrl).href);
  const findingCard = page.locator(`#finding-${finding.id}`);
  await expect(findingCard.getByText(/0\.361 higher across two synthetic classrooms/)).toBeVisible();
  await expect(findingCard.getByText(/neither validates the instrument nor estimates an instructional effect/)).toBeVisible();
  await expect(findingCard.getByRole("link", { name: saved.title })).toHaveAttribute("href", reportPath);
  for (const [classroom, cited] of [["classroom-a", measurementReview], ["classroom-b", baselineReview]]) {
    const item = findingCard.getByRole("listitem").filter({ hasText: classroom });
    const link = item.getByRole("link", { name: new RegExp(`${classroom}.*v1`) });
    await expect(link).toHaveAttribute("href", `/api/knowledge/measurement-validations/${cited.id}?version=1`);
    await expect(item).toContainText("Insufficient evidence");
    const archivedReview = await request.get(new URL(await link.getAttribute("href"), baseUrl).href);
    expect(archivedReview.status(), await archivedReview.text()).toBe(200);
    expect(await archivedReview.json()).toMatchObject({ id: cited.id, version: 1, snapshot: { status: "insufficient-evidence" } });
  }
  const reviewCard = page.getByRole("region", { name: "Scientific revision review" });
  await expect(reviewCard.getByText("Request more evidence", { exact: true })).toBeVisible();
  await expect(reviewCard.getByText("An authorized independent assessment with validated forms.")).toBeVisible();
  await expect(reviewCard.getByRole("link", { name: /Task-specific fraction fluency baseline/ }))
    .toHaveAttribute("href", `/api/knowledge/releases/${fixture.baseline.id}`);
  await expect(reviewCard.getByRole("link", { name: "Evaluated candidate" }))
    .toHaveAttribute("href", `/api/knowledge/releases/${fixture.candidate.id}`);

  async function replayFrom(card, expectedInputs) {
    const replayResponse = page.waitForResponse((entry) =>
      new URL(entry.url()).pathname === `${path}/replay` && entry.request().method() === "POST");
    await card.getByRole("button", { name: "Replay archived result" }).click();
    const replayed = await replayResponse;
    expect(replayed.request().postDataJSON()).toEqual(expectedInputs);
    expect(replayed.status(), await replayed.text()).toBe(200);
    await expect(card.getByRole("status")).toHaveText("Replay matches the archived result.");
    return replayed.json();
  }
  const findingReplay = await replayFrom(findingCard, finding.replayInputs);
  expect(findingReplay.evaluation).toEqual(saved.snapshot);
  const reviewReplay = await replayFrom(reviewCard, {
    kind: "research-holdout-review", version: 1, reviewId: review.id, evaluationId: saved.id,
  });
  expect(reviewReplay.comparison).toEqual(saved.snapshot);
  expect(reviewReplay.decision).toEqual(decided.decision);
  expect(reviewReplay.decision).toMatchObject({ decision: "request-more-evidence", releaseId: null, activationId: null });
  await reviewCard.getByRole("link", { name: saved.title }).click();
  await expect(page).toHaveURL(reportUrl);
  await expectFractionIntervals(table);
  await expectReleasePairs(page, true);
  await expectFrozenRegistration(page);
});
