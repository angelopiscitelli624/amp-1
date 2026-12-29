import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const aduPath = "/policy-lab/massachusetts-adu/records";
const stages = ["Policy authorization", "Forecast", "Implementation", "Observed outcomes", "Predictive evaluation", "Causal evaluation"];

test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL });

test("the published ADU score traces archived scenario inputs and replays its errors", async ({ page, request }) => {
  const record = await request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href);
  expect(record.ok()).toBe(true);
  const { slug, snapshot } = await record.json();
  const replayUrl = new URL("/api/knowledge/inference/comparison/replay", base);
  replayUrl.search = new URLSearchParams({ trace: "forecast-score", retrospective: slug }).toString();
  await page.goto(new URL("/policy-lab/massachusetts-adu", base).href);
  const forecasts = page.locator("#forecasts");
  const response = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === replayUrl.pathname && url.searchParams.get("trace") === "forecast-score" &&
      url.searchParams.get("retrospective") === slug;
  });
  await forecasts.getByRole("button", { name: "Replay score and show trace" }).click();
  const replay = await response;
  expect(replay.ok()).toBe(true);
  const { trace, scores } = await replay.json();
  expect(scores).toEqual(snapshot.forecasts.map(({ release, observedMinusForecast }) => ({ releaseId: release.id, observedMinusForecast })));
  expect(trace.archive.scenario).toEqual(snapshot.scenario);
  expect(trace.outcome.id).toBe(snapshot.outcome.id);
  expect(trace.predictions.map(({ release }) => release.snapshotSha256))
    .toEqual(snapshot.forecasts.map(({ release }) => release.snapshotSha256));
  expect(trace.predictions[0].conditioning.map(({ id }) => id)).toEqual(snapshot.anchorEvidence.map(({ id }) => id));
  expect(trace.predictions[0].measurement).toEqual(snapshot.forecasts[0].measurement);
  await expect(forecasts.getByRole("status")).toContainText(/Replay (recomputed|reproduced)/);
  if (snapshot.comparisonInputs.version === 1) {
    await expect(forecasts.getByText(/This archive predates execution pins/)).toBeVisible();
    for (const prediction of trace.predictions) {
      expect(prediction.varianceTrace.status).toBe("unavailable");
      const heading = forecasts.getByRole("group", { name: "Archived forecast score trace" })
        .getByText(`${prediction.model.label} · Release v${prediction.release.version}`, { exact: true });
      await heading.click();
      const details = heading.locator("..");
      await details.getByText("Predictive variance", { exact: true }).click();
      await expect(details.getByText(/Nominal 95% predictive interval/)).toBeVisible();
      await expect(details.getByText(/equation-level variance breakdown is unavailable/)).toBeVisible();
      if (prediction.varianceComponents?.measurementVariance !== undefined) {
        await expect(details.getByText(/Recorded measurement error variance/)).toBeVisible();
      }
    }
  }
  await forecasts.getByText("Observed outcome used only for scoring (1)", { exact: true }).click();
  await expect(forecasts.locator(`details[open] a[href="/api/knowledge/dataset-evidence/${snapshot.outcome.id}"]`)).toBeVisible();

  const altered = structuredClone(snapshot.comparisonInputs);
  altered.forecasts[0].forecastMean += 1;
  expect((await request.post(replayUrl.href, { data: altered })).status()).toBe(422);
});

test("shows the predictive variance breakdown for both execution-backed ADU forecasts", async ({ page }) => {
  const query = new URLSearchParams({ forecast: "massachusetts-adu-outcome-evaluation-fixture-v2",
    evaluation: "synthetic-multi-outcome-evaluation" });
  await page.goto(new URL(`/policy-lab/evaluations?${query}`, base).href);
  const score = page.getByRole("article", { name: "Statewide rent burden" });
  const replay = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/inference/comparison/replay") && url.searchParams.get("trace") === "forecast-score";
  });
  await score.getByRole("button", { name: "Replay score and show trace" }).click();
  const response = await replay;
  expect(response.ok()).toBe(true);
  const { trace } = await response.json();
  expect(trace.predictions).toHaveLength(2);
  const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
  for (const prediction of trace.predictions) {
    const { predictiveInterval95, disturbances, processVariance, measurement, totalVariance } = prediction.varianceTrace;
    const heading = score.getByRole("group", { name: "Archived forecast score trace" })
      .getByText(`${prediction.model.label} · Release v${prediction.release.version}`, { exact: true });
    await heading.click();
    const details = heading.locator("..");
    await details.getByText("Predictive variance", { exact: true }).click();
    await expect(details.getByText(`Nominal 95% predictive interval ${number.format(predictiveInterval95.lower)}% to ${number.format(predictiveInterval95.upper)}%`))
      .toBeVisible();
    await expect(details.getByText(`Process variance ${processVariance} percentage points squared`)).toBeVisible();
    await expect(details.getByText(`Measurement error variance ${measurement.variance} percentage points squared`)).toBeVisible();
    await expect(details.getByText(`Total predictive variance ${totalVariance} percentage points squared`)).toBeVisible();
    await expect(details.getByRole("link", { name: /Released equation/ })).toHaveCount(disturbances.length);
    await expect(details.getByText(/Disturbance removed by fixed assignment/)).toHaveCount(disturbances.filter(({ fixed }) => fixed).length);
    await expect(details.getByText(/Unquantified uncertainty includes/)).toBeVisible();
  }
});

test("two policy cases expose scoped lifecycle records with reproducible NYC observations", async ({ page, request }) => {
  test.setTimeout(90_000);
  const policyUrl = (path) => new URL(path, base).href;
  await page.goto(policyUrl(aduPath));
  for (const name of stages) await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  const forecast = page.getByRole("region", { name: "Forecast", exact: true });
  const replayHref = await forecast.getByRole("link", { name: "Archived retrospective scenario and predictions (JSON)" }).getAttribute("href");
  const replayResponse = await request.get(policyUrl(replayHref));
  expect(replayResponse.ok()).toBe(true);
  const { snapshot } = await replayResponse.json();
  for (const { release } of snapshot.forecasts) {
    await expect(forecast.getByText(release.snapshotSha256, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Observed outcomes" }).getByRole("link", { name: "Observed statewide rent burden" }))
    .toHaveAttribute("href", `/api/knowledge/dataset-evidence/${snapshot.outcome.id}`);

  const foreignForecast = "massachusetts-adu-protocol-multiple-outcomes";
  const genericResponse = await request.get(policyUrl(`/api/knowledge/intervention-forecasts?slug=${foreignForecast}`));
  expect(genericResponse.ok()).toBe(true);
  expect((await genericResponse.json()).program).toBe("general");
  expect((await request.get(policyUrl(`${aduPath}?forecast=${foreignForecast}`))).status()).toBe(404);

  await forecast.getByRole("link", { name: /registration · massachusetts-adu-implementation-verification$/ }).click();
  const implementation = page.getByRole("region", { name: "Implementation", exact: true });
  const originalHref = await implementation.getByRole("link", { name: "Historical context · first-year-rollout-context", exact: true })
    .getAttribute("href");
  const correctionHref = await implementation.getByRole("link", { name: "Historical context · first-year-rollout-context-clarified", exact: true })
    .getAttribute("href");
  const [originalResponse, correctionResponse] = await Promise.all([request.get(policyUrl(originalHref)), request.get(policyUrl(correctionHref))]);
  expect(originalResponse.ok()).toBe(true);
  expect(correctionResponse.ok()).toBe(true);
  const [original, correction] = await Promise.all([originalResponse.json(), correctionResponse.json()]);
  expect(correction.forecastId).toBe(original.forecastId);
  expect(correction.report.supersedesId).toBe(original.report.id);
  const registrationHref = await forecast.getByRole("link", { name: "Exact prospective registration and scenario (JSON)" }).getAttribute("href");
  const registrationResponse = await request.get(policyUrl(registrationHref));
  expect(registrationResponse.ok()).toBe(true);
  expect((await registrationResponse.json()).id).toBe(original.forecastId);

  await page.getByRole("link", { name: "NYC congestion pricing published records" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("NYC congestion pricing published records");
  for (const name of stages) await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  const nycForecast = page.getByRole("region", { name: "Forecast", exact: true });
  await expect(nycForecast).toContainText("13.4%");
  const live = await request.get(policyUrl("/api/knowledge/intervention-forecasts?slug=nyc-crz-february-2027-phase-one"));
  if (live.ok()) {
    const { predictions } = await live.json();
    const [{ forecasts: [{ release }] }] = predictions;
    await expect(nycForecast.getByRole("link", { name: "Pinned NYC scientific release" })).toHaveAttribute("href", `/api/knowledge/releases/${release.id}`);
    await expect(page.getByRole("region", { name: "Predictive evaluation" })).toContainText("Predictive evaluation under continued Phase 1");
  } else {
    expect(live.status()).toBe(404);
    await expect(page.getByRole("region", { name: "Predictive evaluation" })).toContainText("Unavailable");
    await expect(page.locator('main a[href^="/api/knowledge/releases/"]')).toHaveCount(0);
  }
  await expect(page.getByRole("region", { name: "Causal evaluation" })).toContainText("Pending");

  const observations = page.getByRole("region", { name: "Observed outcomes" });
  await expect(observations).toContainText("471,794");
  await expect(observations).toContainText("473,053");
  await expect(observations).toContainText("discrepancy is unresolved");
  await observations.getByText("View daily counts").click();
  const rows = observations.getByRole("row");
  await expect(rows).toHaveCount(28);
  await expect(rows.nth(1)).toContainText("2025-01-05");
  await expect(rows.nth(27)).toContainText("2025-01-31");
  expect((await rows.locator("td:nth-child(2)").allTextContents()).reduce((sum, value) =>
    sum + Number(value.replaceAll(",", "")), 0)).toBe(12_738_425);
  expect((await rows.locator("td:nth-child(3)").allTextContents()).reduce((sum, value) =>
    sum + Number(value.replaceAll(",", "")), 0)).toBe(1_664_290);

  const csvUrl = await observations.getByRole("link", { name: "Pinned MTA extract (CSV)" }).getAttribute("href");
  const provenanceUrl = await observations.getByRole("link", { name: "Extract query, field definitions, and transformation (JSON)" }).getAttribute("href");
  const [csvResponse, metadataResponse] = await Promise.all([request.get(policyUrl(csvUrl)), request.get(policyUrl(provenanceUrl))]);
  expect(csvResponse.ok()).toBe(true);
  expect(metadataResponse.ok()).toBe(true);
  const provenance = await metadataResponse.json();
  expect(createHash("sha256").update(await csvResponse.body()).digest("hex")).toBe(provenance.sha256);
  expect(new URL(provenance.queryUrl).searchParams.get("$group")).toBe("toll_10_minute_block");
  expect(provenance.transformation.version).toBe(1);
});
