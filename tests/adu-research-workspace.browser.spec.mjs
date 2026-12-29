import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const casePath = "/policy-lab/massachusetts-adu";
const scenariosPath = "/api/knowledge/structural-scenarios";
const deliberationPath = "/api/knowledge/adu-deliberation";

test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL, navigationTimeout: 25_000 });

test("both ADU scenarios explain why a same-case counterfactual is unavailable", async ({ page, request }) => {
  const response = await request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href);
  expect(response.ok()).toBe(true);
  const { snapshot } = await response.json();
  await page.goto(new URL(`${casePath}/workspace`, base).href);
  const scenarios = page.getByRole("region", { name: "Policy and market scenarios" });
  const support = scenarios.getByRole("region", { name: "Same-case counterfactual support" });
  await expect(support.getByText(/The held-out outcome is used to score the forecasts/)).toBeVisible();
  await expect(support.getByText(/This case lacks a pinned factual assignment/)).toHaveCount(2);
  for (const { model, release } of snapshot.forecasts) {
    await expect(support.getByRole("link", { name: model.label, exact: true }))
      .toHaveAttribute("href", `/api/knowledge/releases/${release.id}`);
  }
  await expect(scenarios.getByRole("heading", { name: "Explore the 2025 replay" })).toBeVisible();
  await page.getByRole("button", { name: "Replay score and show trace" }).click();
  await expect(page.getByRole("group", { name: "Archived forecast score trace" }).getByRole("status"))
    .toContainText(/Replay (recomputed|reproduced)/);
});

test("compares observation omissions for both ADU models without using the held-out outcome", async ({ page, request }) => {
  const archive = await request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href);
  expect(archive.ok()).toBe(true);
  const { snapshot } = await archive.json();
  const anchors = snapshot.anchorEvidence.map(({ id }) => id);
  const responses = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname.endsWith("/inference/execution/replay") && url.searchParams.get("diagnostic") === "gaussian-omission-v1") {
      responses.push(response);
    }
  });
  await page.goto(new URL(`${casePath}/workspace`, base).href);
  const sensitivity = page.getByRole("region", { name: "Conditioning sensitivity" });
  await sensitivity.getByRole("button", { name: "Compare observation omissions" }).click();
  await expect(sensitivity.getByRole("table")).toHaveCount(2);
  expect(responses).toHaveLength(2);
  const reports = await Promise.all(responses.map(async (response) => {
    expect(response.ok()).toBe(true);
    return response.json();
  }));
  expect(reports.map(({ request }) => request.release.id).sort()).toEqual(snapshot.forecasts.map(({ release }) => release.id).sort());
  for (const { request, omissions, target } of reports) {
    expect(target.variableId).toBe(snapshot.outcome.target.entityId);
    expect(request.evidence.map(({ id }) => id)).toEqual(anchors);
    expect(request.evidence.map(({ id }) => id)).not.toContain(snapshot.outcome.id);
    expect(omissions).toHaveLength(anchors.length);
  }
  for (const table of await sensitivity.getByRole("table").all()) {
    await expect(table.getByRole("row")).toHaveCount(anchors.length + 1);
    await expect(table.getByRole("link", { name: "Measurement binding" })).toHaveCount(anchors.length);
  }
  await sensitivity.getByText("Retained observations", { exact: true }).first().click();
  const row = sensitivity.getByRole("table").first().getByRole("row").nth(1);
  await expect(row.locator("details[open] li")).toHaveCount(anchors.length - 1);
  if (snapshot.forecasts.some(({ forecastExecution }) => !forecastExecution)) {
    await expect(sensitivity.getByText(/The archived forecast predates execution pins/)).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Replay score and show trace" })).toBeVisible();
});

test("a public reader can inspect pinned ADU artifacts without write permission", async ({ page, request }) => {
  const researchApi = "/api/knowledge/research";
  const publicRequest = (href) => request.get(new URL(href, base).href);
  await page.goto(new URL(`${casePath}/workspace`, base).href);
  await page.getByRole("link", { name: "Published records", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Massachusetts ADU published records");
  await expect(page.locator("main form")).toHaveCount(0);

  const evidenceLink = page.getByRole("link", { name: "Observed statewide rent burden" });
  const evidenceResponse = await publicRequest(await evidenceLink.getAttribute("href"));
  expect(evidenceResponse.status()).toBe(200);
  const evidence = await evidenceResponse.json();
  expect(evidence.observation.transformationSlug).toBe("rent-burden-30-plus");

  const models = page.getByRole("region", { name: "Model releases" });
  const releaseResponse = await publicRequest(await models.getByRole("link").first().getAttribute("href"));
  expect(releaseResponse.status()).toBe(200);
  const release = await releaseResponse.json();
  await expect(models.getByText(release.snapshotSha256, { exact: true })).toBeVisible();

  const scenarios = page.getByRole("region", { name: "Scenario versions" });
  const scenarioLink = scenarios.getByText("Covered ADU policy · mixed financing · v3", { exact: true });
  await scenarioLink.locator("xpath=ancestor::details").locator("summary").click();
  const scenarioResponse = await publicRequest(await scenarioLink.getAttribute("href"));
  expect(scenarioResponse.status()).toBe(200);
  expect((await scenarioResponse.json()).version).toBe(3);

  const registration = await publicRequest(`${researchApi}?question=massachusetts-adu-rent-burden`);
  expect(registration.status()).toBe(200);
  const { findings: [finding], revisions } = await registration.json();
  const recorded = revisions.find(({ slug }) => slug === "massachusetts-adu-attenuated-supply-response");
  const reviewLink = page.getByRole("link", { name: "Review and decision record (JSON)" })
    .and(page.locator(`a[href$="reviewId=${recorded.id}"]`));
  const reviewHref = await reviewLink.getAttribute("href");
  const reviewResponse = await publicRequest(reviewHref);
  expect(reviewResponse.status()).toBe(200);
  const review = await reviewResponse.json();
  expect(review.decision.decision).toBe("retain-parent");
  expect(review.candidate.comparisonInputs.outcome.id).toBe(evidence.id);

  const writes = [
    [deliberationPath, { id: crypto.randomUUID(), body: "An unauthenticated comment.", citations: [`evidence:${evidence.kind}:${evidence.id}`] }],
    [`${researchApi}/findings`, { kind: "finding", studyId: finding.studyId, hypothesisId: finding.hypothesisId }],
    [`${researchApi}/revisions`, { kind: "decision", reviewId: review.id, decision: "adopt-successor" }],
    ["/api/knowledge/releases", { domain: "housing-affordability", framework: release.snapshot.framework.slug }],
    [scenariosPath, { release: { id: release.id, snapshotSha256: release.snapshotSha256 } }],
  ];
  for (const [href, data] of writes) {
    const result = await request.post(new URL(href, base).href, { data });
    expect(result.status(), href).toBe(401);
    expect(result.headers()["www-authenticate"], href).toBe("Bearer");
  }
  expect(await (await publicRequest(reviewHref)).json()).toEqual(review);
});

test("ADU study, released claim, publication, and review display their recorded authors", async ({ page, request }) => {
  const response = await request.get(new URL("/api/knowledge/research?question=massachusetts-adu-rent-burden", base).href);
  const research = await response.json();
  const study = research.studies.find(({ slug }) => slug === "2025-retrospective-replay");
  const review = research.revisions.find(({ slug }) => slug === "massachusetts-adu-attenuated-supply-response");
  const [pin] = study.releases;
  const releaseResponse = await request.get(new URL(`/api/knowledge/releases/${pin.id}`, base).href);
  const release = await releaseResponse.json();
  expect(release.snapshotSha256).toBe(pin.snapshotSha256);
  const [claim] = release.snapshot.claims;
  expect(claim.provenance.author).toBeTruthy();
  const attribution = ({ author, contributorId }) => contributorId ? `${author} · Contributor ${contributorId}` : author;

  await page.goto(new URL(`${casePath}/workspace`, base).href);
  const modelCard = page.locator(`#model-${release.id}`);
  await expect(modelCard.getByText(`Published by ${attribution(release.provenance)}`, { exact: true })).toBeVisible();
  await modelCard.getByText("Claims in this release and their authors", { exact: true }).click();
  await expect(modelCard.getByText(claim.proposition, { exact: false })).toContainText(attribution(claim.provenance));
  const section = page.getByRole("region", { name: "Study and review" });
  await expect(section.getByText(`Registered by ${attribution(study.provenance)}`, { exact: false })).toBeVisible();
  const studyLink = section.getByRole("link", { name: study.title, exact: true });
  await studyLink.click();
  await expect(page.locator(`#study-${study.slug}`).getByText("Registered by", { exact: true }).locator("xpath=following-sibling::dd[1]"))
    .toHaveText(attribution(study.provenance));
  await page.goBack();
  await section.getByRole("link", { name: "Scientific revision review", exact: true })
    .and(section.locator(`a[href$="#revision-${review.id}"]`)).click();
  const revision = page.locator(`#revision-${review.id}`);
  await expect(revision.getByText("Published by", { exact: true }).locator("xpath=following-sibling::dd[1]"))
    .toHaveText(attribution(review.candidate.provenance));
  await expect(revision.getByText("Publication decision", { exact: true }).locator("xpath=following-sibling::dd[1]"))
    .toContainText("Publish candidate");
  await expect(revision.getByText("Decision recorded by", { exact: true }).locator("xpath=following-sibling::dd[1]"))
    .toHaveText(attribution(review.decision.provenance));
});

test("public comments and replies keep exact evidence and scenario citations across visits", async ({ page, request }) => {
  test.setTimeout(90_000);
  const [replay, registration] = await Promise.all([
    request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href),
    request.get(new URL("/api/knowledge/research?question=massachusetts-adu-rent-burden", base).href),
  ]);
  const { snapshot: { outcome } } = await replay.json();
  const { findings: [finding] } = await registration.json();
  const credentials = JSON.parse(process.env.KNOWLEDGE_TEST_CONTRIBUTORS ?? await readFile(".amp-dev/knowledge-contributors.json", "utf8"));
  const contributor = credentials.find(({ role }) => role === "contributor");
  const reviewer = credentials.find(({ role }) => role === "reviewer");
  const workspace = new URL(`${casePath}/workspace`, base);
  await page.goto(workspace.href, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Compare mixed financing", exact: true }).click();
  await expect(page).toHaveURL(/alternative=[^&]+%3A3/);
  const selection = new URL(page.url()).searchParams;
  const [scenarioId, version] = selection.get("alternative").split(":");
  await page.getByRole("link", { name: "Discuss these tradeoffs", exact: true }).click();
  await expect(page).toHaveURL(/#deliberation$/);
  const region = page.getByRole("region", { name: "Public deliberation" });
  const form = region.getByRole("form", { name: "Post a public comment" });
  const marker = `Workspace verification ${crypto.randomUUID().slice(0, 8)}`;
  const body = `${marker} — The mixed-financing tradeoff warrants a closer look. <b>Check the evidence.</b>`;
  await form.getByLabel("Contributor token").fill(contributor.token);
  await form.getByLabel("Comment", { exact: true }).fill(body);
  await form.getByRole("button", { name: "Cite selected comparison" }).click();
  await form.getByLabel("Find a citation").selectOption(`evidence:${outcome.kind}:${outcome.id}`);
  await form.getByRole("button", { name: "Add citation", exact: true }).click();
  await form.getByLabel("Find a citation").selectOption(`finding:${finding.id}`);
  await form.getByRole("button", { name: "Add citation", exact: true }).click();
  const postedResponse = page.waitForResponse((response) => response.url().endsWith(deliberationPath) && response.request().method() === "POST");
  await form.getByRole("button", { name: "Publish comment" }).click();
  const posted = await postedResponse;
  expect(posted.status()).toBe(201);
  const result = await posted.json();
  expect(result.citations).toHaveLength(4);
  expect(result.contributorId).toBe(contributor.id);
  const comment = region.getByRole("article", { name: `Comment by ${contributor.name}`, exact: true }).filter({ hasText: body });
  await expect(comment.getByText(/<b>Check the evidence.<\/b>/)).toBeVisible();
  await expect(comment.locator(`a[href="/api/knowledge/dataset-evidence/${outcome.id}"]`)).toBeVisible();
  await expect(comment.locator(`a[href="/api/knowledge/structural-scenarios/${scenarioId}?version=${version}"]`)).toBeVisible();
  await expect(comment.locator(`a[href$="#finding-${finding.id}"]`)).toBeVisible();
  const replayLink = new URL(await comment.getByRole("link", { name: "Compare cited versions" }).getAttribute("href"), base);
  expect(replayLink.searchParams.get("reference")).toBe(selection.get("reference"));
  expect(replayLink.searchParams.get("alternative")).toBe(selection.get("alternative"));

  await comment.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(form.getByText(`Reply to ${contributor.name}`, { exact: true })).toBeVisible();
  await form.getByLabel("Contributor token").fill(reviewer.token);
  const replyBody = `${marker} — The statewide outcome and the subgroup projection answer different questions.`;
  await form.getByLabel("Comment", { exact: true }).fill(replyBody);
  await form.getByLabel("Find a citation").selectOption(`evidence:${outcome.kind}:${outcome.id}`);
  await form.getByRole("button", { name: "Add citation", exact: true }).click();
  await form.getByRole("button", { name: "Publish comment" }).click();
  const reply = region.getByRole("article", { name: `Comment by ${reviewer.name}`, exact: true }).filter({ hasText: replyBody });
  await expect(reply.getByRole("link", { name: contributor.name, exact: true })).toHaveAttribute("href", `#comment-${result.id}`);
  await page.goto(workspace.href);
  await expect(reply).toBeVisible();
  await expect(comment.locator(`a[href="/api/knowledge/structural-scenarios/${scenarioId}?version=${version}"]`)).toBeVisible();

  const endpoint = new URL(deliberationPath, base).href;
  const headers = { Authorization: `Bearer ${contributor.token}` };
  const invalid = await request.post(endpoint, { headers, data: {
    id: crypto.randomUUID(), body: "This version does not exist.", citations: [`scenario:${scenarioId}:99999`],
  } });
  expect(invalid.status()).toBe(422);
  const uncited = await request.post(endpoint, { headers, data: {
    id: crypto.randomUUID(), body: "Missing citations.", citations: [],
  } });
  expect(uncited.status()).toBe(400);
  const retryData = {
    id: result.id, body: result.body, citations: [
      `scenario:${selection.get("reference")}`, `scenario:${selection.get("alternative")}`,
      `evidence:${outcome.kind}:${outcome.id}`, `finding:${finding.id}`,
    ],
  };
  const retry = await request.post(endpoint, { headers, data: retryData });
  expect(retry.status()).toBe(201);
  expect((await retry.json()).postedAt).toBe(result.postedAt);
  expect((await request.post(endpoint, { headers: { Authorization: `Bearer ${reviewer.token}` }, data: retryData })).status()).toBe(409);
  expect((await request.post(endpoint, { data: retryData })).status()).toBe(401);
  expect((await request.post(endpoint, { headers, data: { ...retryData, displayName: reviewer.name } })).status()).toBe(400);
});

test("the scientific report traces archived findings and preserves the selected scenario versions", async ({ page, request }) => {
  test.setTimeout(90_000);
  const [replayResponse, researchResponse] = await Promise.all([
    request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href),
    request.get(new URL("/api/knowledge/research?question=massachusetts-adu-rent-burden", base).href),
  ]);
  expect(replayResponse.ok()).toBeTruthy();
  expect(researchResponse.ok()).toBeTruthy();
  const { id, snapshot } = await replayResponse.json();
  const { findings } = await researchResponse.json();

  await page.goto(new URL(`${casePath}/workspace`, base).href);
  await page.getByRole("link", { name: "Compare mixed financing", exact: true }).click();
  await expect(page).toHaveURL(/alternative=[^&]+%3A3/);
  const selected = new URL(page.url()).searchParams;
  const [scenarioId, version] = selected.get("alternative").split(":");
  expect(version).toBe("3");
  const scenarioResponse = await request.get(new URL(`${scenariosPath}/${scenarioId}?version=${version}`, base).href);
  expect(scenarioResponse.ok()).toBeTruthy();
  const scenario = await scenarioResponse.json();
  await page.getByRole("link", { name: "Generate scientific report" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Massachusetts ADU reform and rent burden");
  expect(new URL(page.url()).searchParams.get("reference")).toBe(selected.get("reference"));
  expect(new URL(page.url()).searchParams.get("alternative")).toBe(selected.get("alternative"));

  const observed = page.locator("#observed-rent-burden");
  await expect(observed.getByRole("link", { name: "Outcome observation" })).toHaveAttribute("href",
    `/api/knowledge/dataset-evidence/${snapshot.outcome.id}`);
  await expect(observed.getByText(snapshot.outcome.dataset.sourceSha256, { exact: true })).toBeVisible();
  const replay = page.locator("#retrospective-forecasts");
  await expect(replay.getByText(id, { exact: true })).toBeVisible();
  await expect(replay.getByText(snapshot.scenario.assumptions, { exact: true })).toBeVisible();
  for (const { model, release, causalAssumptions } of snapshot.forecasts) {
    const forecast = replay.getByRole("group", { name: model.label, exact: true });
    await expect(forecast.locator(`a[href="/api/knowledge/releases/${release.id}"]`)).toBeVisible();
    await expect(forecast.getByText(release.snapshotSha256, { exact: true })).toBeVisible();
    await expect(forecast.getByText(causalAssumptions.nonTargetInvariance, { exact: true })).toBeVisible();
  }

  for (const finding of findings.filter(({ comparison }) => comparison)) {
    const published = page.locator(`#finding-${finding.id}`);
    await expect(published.getByText(finding.result, { exact: true })).toBeVisible();
    await expect(published.getByRole("link", { name: "Underlying comparison and its assumptions" }))
      .toHaveAttribute("href", `#comparison-${finding.comparison.id}`);
    const comparison = page.locator(`#comparison-${finding.comparison.id}`);
    const panelLink = comparison.locator('a[href^="#panel-evidence-"]').first();
    const pin = await panelLink.getAttribute("href");
    await panelLink.click();
    await expect(page.locator(pin).getByRole("link")).toHaveAttribute("href", `/api/knowledge/dataset-evidence/${pin.slice("#panel-evidence-".length)}`);
  }

  const forecasts = page.getByRole("region", { name: "Versioned scenario results" });
  await expect(forecasts.getByRole("heading", { name: "Alternative · Covered ADU policy · mixed financing · v3" })).toBeVisible();
  await expect(forecasts.locator(`a[href="${scenariosPath}/${scenarioId}?version=${version}"]`)).toBeVisible();
  await expect(forecasts.getByText(scenario.snapshot.release.snapshotSha256, { exact: true })).toBeVisible();
  await expect(forecasts.getByText(scenario.snapshot.conditions.market.assumptions, { exact: true })).toBeVisible();
  await expect(forecasts.getByText(/Statewide improvement masks higher rent burden in Covered municipalities/)).toBeVisible();
  const results = forecasts.getByRole("table", { name: "Modeled rent burden with 95% predictive intervals" });
  for (const name of ["Boston", "Covered municipalities", "Massachusetts statewide"]) {
    await expect(results.getByRole("cell", { name, exact: true })).toHaveCount(4);
  }

  await page.evaluate(() => { window.print = () => { document.documentElement.dataset.printed = "report"; }; });
  await page.getByRole("button", { name: "Print or save PDF" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-printed", "report");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("navigation", { name: "Report actions" })).toBeHidden();
  await expect(forecasts.getByText(scenario.snapshot.release.snapshotSha256, { exact: true })).toBeVisible();
  const pdf = await page.pdf({ format: "Letter" });
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  await page.emulateMedia({ media: "screen" });

  const invalid = new URL(page.url());
  invalid.searchParams.set("alternative", `${scenarioId}:9999`);
  await page.goto(invalid.href);
  await expect(page.getByText("Choose two different versions from the same model release linked to this case.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Scenario assumptions and exact assignments" })).toHaveCount(0);
});

test("researchers can trace the ADU observations and compare policy assumptions on pinned models", async ({ page, request }) => {
  test.setTimeout(90_000);
  const replayResponse = await request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href);
  expect(replayResponse.ok()).toBeTruthy();
  const { snapshot } = await replayResponse.json();
  const [forecast] = snapshot.forecasts;

  await page.goto(new URL(casePath, base).href, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Research workspace", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${casePath}/workspace$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Can more homes ease rent burden?");
  const models = page.getByRole("region", { name: "Competing explanations" });
  await expect(models.getByRole("heading", { name: "Supply-led", exact: true })).toBeVisible();
  await expect(models.getByRole("heading", { name: "Financing-led", exact: true })).toBeVisible();
  await expect(models.locator(`a[href="/api/knowledge/releases/${forecast.release.id}"]`)).toBeVisible();

  const hypothesisPaths = models.getByRole("navigation", { name: "Hypothesis paths" });
  await hypothesisPaths.getByRole("link", { name: "Supply-led hypothesis", exact: true }).click();
  await expect(page).toHaveURL(/#hypothesis-supply-led$/);
  const supplyHypothesis = page.locator("#hypothesis-supply-led");
  const stock = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
  await expect(supplyHypothesis.getByText("Challenges relative forecast fit", { exact: true })).toBeVisible();
  await expect(supplyHypothesis.getByRole("link", { name: "2024 ACS recent housing stock" }))
    .toHaveAttribute("href", `#evidence-${stock.id}`);
  await supplyHypothesis.getByRole("link", { name: "2025 ACS rent-burden observation" }).click();
  await expect(page).toHaveURL(new RegExp(`#evidence-${snapshot.outcome.id}$`));

  await hypothesisPaths.getByRole("link", { name: "Financing-led hypothesis", exact: true }).click();
  await expect(page).toHaveURL(/#hypothesis-financing-led$/);
  const financingHypothesis = page.locator("#hypothesis-financing-led");
  const mortgage = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "annual-30-year-rate");
  await expect(financingHypothesis.getByText("Supports relative forecast fit", { exact: true })).toBeVisible();
  await expect(financingHypothesis.getByRole("link", { name: "2024 Freddie Mac mortgage rate" }))
    .toHaveAttribute("href", `#evidence-${mortgage.id}`);
  await expect(financingHypothesis.getByText(/leaving the response to changing rates untested/)).toBeVisible();
  await financingHypothesis.getByRole("link", { name: "Model and assumptions" }).click();
  await expect(page).toHaveURL(new RegExp(`#model-${snapshot.forecasts[1].release.id}$`));

  await page.getByRole("link", { name: "Inspect the observation" }).click();
  await expect(page).toHaveURL(new RegExp(`#evidence-${snapshot.outcome.id}$`));
  const outcome = page.locator(`#evidence-${snapshot.outcome.id}`);
  await expect(outcome.getByRole("link", { name: "Rent burden", exact: true }))
    .toHaveAttribute("href", `/api/knowledge/dataset-evidence/${snapshot.outcome.id}`);
  await outcome.getByText("Coverage and limitations", { exact: true }).click();
  await expect(outcome.getByText(snapshot.outcome.dataset.limitations, { exact: true })).toBeVisible();

  const projections = page.getByRole("region", { name: "Policy scenario projections" });
  const supply = projections.getByRole("row", { name: /Supply-led/ });
  const financing = projections.getByRole("row", { name: /Financing-led/ });
  const initial = await supply.getByRole("cell").last().innerText();
  await page.getByLabel("Reference scenario").selectOption("pinned");
  await page.getByLabel("Alternative scenario").selectOption("tighter-financing");
  await expect(supply.getByRole("cell").last()).not.toHaveText(initial);
  await expect(financing.getByRole("cell").last()).not.toHaveText(await supply.getByRole("cell").last().innerText());
  await supply.getByRole("link", { name: "Supply-led" }).click();
  await expect(page).toHaveURL(new RegExp(`#model-${forecast.release.id}$`));

  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const { id, snapshotSha256 } = forecast.release;
  const publish = async (label, assignments) => {
    const response = await request.post(new URL(scenariosPath, base).href, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        label, release: { id, snapshotSha256 }, source: "ADU workspace browser test",
        rationale: "Validate exact version selection in the research workspace.",
        conditions: {
          policy: { assumptions: label, assignments },
          market: { assumptions: "Use the pinned replay financing assumption.", assignments: [] },
        },
      },
    });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const [reference, alternative] = await Promise.all([
    publish("Workspace reference fixture", forecast.referenceAssignments),
    publish("Workspace alternative fixture", forecast.interventionAssignments),
  ]);
  await page.goto(new URL(`${casePath}/workspace`, base).href, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Versioned scenario comparison" })).toBeVisible();
  await page.getByLabel("Reference version").selectOption(`${reference.id}:${reference.version}`);
  await page.getByLabel("Alternative version").selectOption(`${alternative.id}:${alternative.version}`);
  await page.getByRole("button", { name: "Compare versions" }).click();
  const archived = page.getByRole("region", { name: "Versioned rent burden projections" });
  await expect(archived.getByRole("table", { name: "Statewide", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Policy tradeoffs", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Verify replay" }).first())
    .toHaveAttribute("href", `${scenariosPath}/${reference.id}?version=1&replay=true`);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("versioned policy and market scenarios compare each ADU population over time", async ({ page }) => {
  await page.goto(new URL(`${casePath}/workspace#archive`, base).href, { waitUntil: "domcontentloaded" });
  const archive = page.getByRole("region", { name: "Versioned scenario comparison" });
  const contrasts = archive.getByRole("navigation", { name: "Example scenario comparisons" });
  const charts = archive.getByRole("region", { name: "Versioned rent burden projections" });
  const row = (population, year) => charts.getByRole("table", { name: population, exact: true })
    .getByRole("row", { name: new RegExp(`^${year}`) });

  await expect(contrasts.getByRole("link", { name: "Compare policy exposure" })).toHaveAttribute("aria-current", "true");
  await expect(row("Boston", 2025).getByRole("cell").last()).toHaveText("0.00 pp");
  await expect(row("Covered municipalities", 2025).getByRole("cell").last()).toHaveText("−2.50 pp");
  await expect(row("Massachusetts statewide", 2027).getByRole("cell").last()).toHaveText("−0.63 pp");

  await contrasts.getByRole("link", { name: "Compare financing conditions" }).click();
  await expect(archive.getByRole("heading", { name: "Covered ADU policy · tighter financing · v2" })).toBeVisible();
  await expect(row("Boston", 2025).getByRole("cell")).toHaveText(["55.00%", "56.00%", "+1.00 pp"]);
  await expect(row("Covered municipalities", 2025).getByRole("cell").last()).toHaveText("+1.50 pp");
  await expect(row("Massachusetts statewide", 2027).getByRole("cell").last()).toHaveText("+0.13 pp");
  const [reference, alternative] = await archive.getByRole("link", { name: "Verify replay" }).all();
  const referenceUrl = new URL(await reference.getAttribute("href"), base);
  const alternativeUrl = new URL(await alternative.getAttribute("href"), base);
  expect(referenceUrl.pathname).toBe(alternativeUrl.pathname);
  expect(referenceUrl.searchParams.get("version")).toBe("1");
  expect(alternativeUrl.searchParams.get("version")).toBe("2");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(contrasts.getByRole("link", { name: "Compare financing conditions" })).toHaveAttribute("aria-current", "true");
  await archive.getByText("How subgroup changes add up statewide", { exact: true }).click();
  const weights = archive.getByRole("region", { name: "Weighted statewide contributions" });
  await expect(weights.getByRole("row", { name: /Boston.*25.00%.*\+1.00 pp.*\+0.25 pp/ })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("policy tradeoffs flag the subgroup that loses while the statewide forecast improves", async ({ page }) => {
  await page.goto(new URL(`${casePath}/workspace#tradeoffs`, base).href, { waitUntil: "domcontentloaded" });
  const tradeoffs = page.getByRole("region", { name: "Policy tradeoffs", exact: true });
  const row = (year) => tradeoffs.getByRole("row", { name: new RegExp(`^${year}`) });
  const contrasts = page.getByRole("navigation", { name: "Example scenario comparisons" });
  await expect(tradeoffs.getByText("2 periods with a masked increase")).toBeVisible();
  await expect(row(2025)).toContainText("Statewide improvement");
  await expect(row(2025)).not.toContainText("Masked increase");
  await expect(row(2026).getByRole("cell")).toHaveText(["−2.13 pp", "+0.50 pp", "−3.00 pp", "Masked increase in Boston"]);
  await expect(row(2027).getByRole("cell")).toHaveText(["−0.63 pp", "+0.70 pp", "−1.20 pp", "Masked increase in Boston"]);
  await expect(tradeoffs.getByRole("link", { name: /Inspect the statewide weights/ })).toHaveAttribute("href", "#statewide-weights");

  await contrasts.getByRole("link", { name: "Compare financing conditions", exact: true }).click();
  await expect(tradeoffs.getByText("0 periods with a masked increase")).toBeVisible();
  await expect(row(2026)).toContainText("Statewide increase");

  await contrasts.getByRole("link", { name: "Compare mixed financing", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Covered ADU policy · mixed financing · v3" })).toBeVisible();
  await expect(tradeoffs.getByText("1 period with a masked increase")).toBeVisible();
  await expect(row(2025).getByRole("cell")).toHaveText(["−0.19 pp", "−3.00 pp", "+0.75 pp", "Masked increase in Covered municipalities"]);
  await expect(row(2026)).toContainText("Statewide increase");
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileTable = tradeoffs.getByRole("region", { name: "Policy tradeoffs by period" });
  await expect(mobileTable.getByText("Masked increase in Covered municipalities", { exact: true }).filter({ visible: true })).toBeVisible();
  expect(await mobileTable.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("ADU distributions compare both archived forecasts on the same scale across populations and years", async ({ page, request }) => {
  await page.goto(new URL(`${casePath}/workspace#distributions`, base).href, { waitUntil: "domcontentloaded" });
  const section = page.getByRole("region", { name: "Projected rent-burden distributions" });
  const format = (value) => `${value.toFixed(2)}%`;
  const evidence = await request.get(new URL("/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", base).href);
  expect(evidence.ok()).toBeTruthy();
  const { snapshot: { outcome: { target } } } = await evidence.json();
  async function readComparison() {
    const href = await page.getByRole("link", { name: "Full versioned comparison and weighted contributions" }).getAttribute("href");
    const response = await request.get(new URL(href, base).href);
    expect(response.ok()).toBeTruthy();
    const { results } = await response.json();
    return results.filter(({ source }) => source.entityId === target.entityId);
  }
  async function verifyYear(results, year) {
    const region = section.getByRole("region", { name: `Rent-burden distributions for ${year}` });
    for (const label of ["Boston", "Covered municipalities", "Massachusetts statewide"]) {
      const row = results.find(({ population, referencePeriod }) => population.label === label && referencePeriod.start.startsWith(year));
      const figure = region.getByRole("figure", { name: label, exact: true });
      for (const side of ["reference", "alternative"]) {
        const mean = row[`${side}Mean`];
        const radius = 1.959963984540054 * Math.sqrt(row[`${side}Variance`]);
        await expect(figure).toContainText(`95% predictive interval ${format(mean - radius)} to ${format(mean + radius)}`);
      }
      await expect(figure.locator("[style^='clip-path:']")).toHaveCount(2);
    }
    return region.getByRole("figure", { name: "Boston", exact: true }).locator("[aria-hidden='true']").innerText();
  }

  const original = await readComparison();
  await expect(section.getByRole("button", { name: "2025", exact: true })).toHaveAttribute("aria-pressed", "true");
  const initialAxis = await verifyYear(original, "2025");
  await section.getByRole("button", { name: "2027", exact: true }).press("Enter");
  expect(await verifyYear(original, "2027")).toBe(initialAxis);
  await section.getByRole("button", { name: "2024", exact: true }).click();
  expect(await verifyYear(original, "2024")).toBe(initialAxis);

  await page.getByRole("link", { name: "Compare mixed financing", exact: true }).click();
  await expect(section.getByText(/Covered ADU policy · mixed financing · v3/)).toBeVisible();
  await section.getByRole("button", { name: "2025", exact: true }).click();
  await verifyYear(await readComparison(), "2025");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("ADU labor inputs reach both pinned housing forecasts through their released mappings", async ({ page }) => {
  await page.goto(new URL(`${casePath}/workspace`, base).href, { waitUntil: "domcontentloaded" });
  await page.getByRole("navigation", { name: "Investigation sections" })
    .getByRole("link", { name: "Labor and housing models" }).click();
  await expect(page).toHaveURL(/#labor$/);
  const section = page.getByRole("region", { name: "Labor and housing models" });
  const forecasts = section.getByRole("region", { name: "Labor scenario housing forecasts" });
  const supply = forecasts.getByRole("row", { name: /Supply-led/ });
  const financing = forecasts.getByRole("row", { name: /Financing-led/ });
  await expect(supply.getByRole("cell").last()).toHaveText("+1.00 pp");
  await expect(financing.getByRole("cell").last()).toHaveText("+1.12 pp");

  const employment = section.getByLabel(/Employment rate/);
  const income = section.getByLabel(/Annual household income/);
  const compare = section.getByRole("button", { name: "Compare labor assumptions" });
  const contributions = section.getByRole("region", { name: "Contributions from employment and income" });
  await income.fill("60000");
  await compare.click();
  await expect(supply.getByRole("cell").last()).toHaveText("+0.60 pp");
  await expect(financing.getByRole("cell").last()).toHaveText("+0.32 pp");
  await expect(contributions.getByRole("row", { name: /Annual household income/ }).locator("td strong"))
    .toHaveText(["0.00 pp", "0.00 pp"]);

  await employment.fill("70");
  await income.fill("55000");
  await compare.click();
  await expect(supply.getByRole("cell").last()).toHaveText("+0.40 pp");
  await expect(financing.getByRole("cell").last()).toHaveText("+0.80 pp");
  await expect(contributions.getByRole("row", { name: /Employment rate/ }).locator("td strong"))
    .toHaveText(["0.00 pp", "0.00 pp"]);
  await expect(contributions.getByRole("link", { name: "Pinned mapping" })).toHaveCount(2);
  await section.getByText("Model provenance and mapping assumptions", { exact: true }).click();
  await expect(section.getByRole("link", { name: /Illustrative Massachusetts renter labor model/ })).toBeVisible();
  await expect(section.getByRole("link", { name: /ADU forecasts with illustrative labor adjustments/ })).toBeVisible();
  await expect(section.getByRole("link", { name: /Massachusetts ADU labor and housing composition/ })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("ADU evidence charts distinguish forecast intervals from sampling intervals and expose pinned sources", async ({ page, request }) => {
  const replayPath = "/api/knowledge/structural-intervention-evaluations?slug=massachusetts-adu-2025-replay";
  const comparisonPath = (slug) => `/api/knowledge/structural-intervention-comparisons?slug=massachusetts-adu-2025-${slug}`;
  const [replay, did, synthetic] = await Promise.all([
    replayPath, comparisonPath("comparison"), comparisonPath("synthetic-control"),
  ].map(async (path) => {
    const response = await request.get(new URL(path, base).href);
    expect(response.ok()).toBeTruthy();
    return response.json();
  }));
  const number = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pp = (value) => `${signed.format(value).replace("-", "−")} pp`;
  await page.goto(new URL(`${casePath}/workspace#evidence`, base).href, { waitUntil: "domcontentloaded" });
  const outcomes = page.getByRole("figure", { name: "Observed and forecast rent burden" });
  await expect(outcomes.getByRole("button", { name: /2024 ACS observation.*Approximate 95% ACS sampling interval/ })).toBeVisible();
  const observed = outcomes.getByRole("button", { name: /2025 ACS observation/ });
  const value = replay.snapshot.outcome.observation.value;
  const radius = 1.959963984540054 * did.snapshot.panel.at(-1).treated.standardError;
  await expect(observed).toHaveAttribute("aria-pressed", "true");
  await expect(observed).toContainText(`Approximate 95% ACS sampling interval ${number.format(value - radius)}% to ${number.format(value + radius)}%`);
  await expect(outcomes.getByRole("link", { name: "Pinned ACS evidence" })).toHaveAttribute("href", `#evidence-${replay.snapshot.outcome.id}`);
  for (const { release, model, predictiveInterval95 } of replay.snapshot.forecasts) {
    const forecast = outcomes.getByRole("button", { name: new RegExp(model.label.replace(/ ACS example$/, "")) });
    await expect(forecast).toContainText(`95% predictive interval ${number.format(predictiveInterval95.lower)}% to ${number.format(predictiveInterval95.upper)}%`);
    await forecast.focus();
    await page.keyboard.press("Enter");
    await expect(forecast).toHaveAttribute("aria-pressed", "true");
    await expect(outcomes.getByRole("link", { name: /Pinned model release/ })).toHaveAttribute("href", `/api/knowledge/releases/${release.id}`);
  }

  const estimates = page.getByRole("figure", { name: "Estimated policy gaps" });
  await expect(estimates.getByText("Zero gap · percentage points")).toBeVisible();
  await expect(page.getByText("Every displayed sampling interval includes zero.")).toBeVisible();
  for (const [label, record, slug] of [
    ["Equal-weight difference-in-differences", did, "comparison"], ["Standard synthetic control", synthetic, "synthetic-control"],
  ]) {
    const { estimate, samplingInterval95 } = record.snapshot;
    const row = estimates.getByRole("button", { name: new RegExp(label) });
    await expect(row).toContainText(pp(estimate));
    await expect(row).toContainText(`Conditional 95% sampling interval ${pp(samplingInterval95.lower)} to ${pp(samplingInterval95.upper)}`);
    await row.click();
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await expect(estimates.getByRole("link", { name: "Archived comparison and sampling inputs" }))
      .toHaveAttribute("href", comparisonPath(slug));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});
