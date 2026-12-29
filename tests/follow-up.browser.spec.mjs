import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { fractionMasteryFactors, higherMagnitudeFactors } from "./fixtures/fraction-mastery.mjs";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3000";
const followUpPath = "/api/knowledge/inference/binary-information-gain/follow-up";
const reviewPath = `${followUpPath}/review`;
const decisionPath = `${followUpPath}/decision`;
const successorWritePath = "/api/knowledge/releases/successor";
const activationPath = "/api/knowledge/releases/activate";
const restorationPath = "/api/knowledge/releases/restore";
test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL, actionTimeout: 15_000, navigationTimeout: 20_000 });

async function publishFixture(request, token, draftRevision = false) {
  async function write(path, data) {
    const response = await request.post(new URL(`/api/knowledge/${path}`, baseUrl).href, {
      headers: { Authorization: `Bearer ${token}` },
      data: { source: "Fraction mastery browser regression", rationale: "Publish a fresh simulated run for UI verification.", ...data },
    });
    expect(response.status(), `POST ${path}`).toBe(201);
    return response.json();
  }

  const domain = await write("domains", { slug: `fraction-browser-${randomUUID()}`, name: "Fraction mastery browser fixture" });
  const domainId = domain.id;
  const framework = await write("frameworks", { domainId, slug: "fraction-mastery", name: "Fraction mastery" });
  async function define(entityKind, label, description) {
    const { entityId, definitionId } = await write("definitions", { domainId, entityKind, label, description });
    return { entityId, definitionId, revision: 1 };
  }
  const construct = await define("problem", "Fraction equivalence mastery", "Recognizes equivalent fractions.");
  const parent = await define("mechanism", "Fraction magnitude understanding", "Understands the relative size of fractions.");
  const transfer = await define("mechanism", "Fraction transfer", "Applies fraction concepts to a new problem.");
  const claim = await write("claims", {
    domainId, status: "hypothesized", proposition: "A correct answer is more likely with fraction equivalence mastery.",
    scope: "Simulated assessment.", participants: [{ entityId: construct.entityId, role: "problem" }],
  });
  const composition = {
    frameworkId: framework.id,
    definitions: [construct, parent, transfer].map((definition) => ({ ...definition, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: 1, role: "proposes" }],
    claimLinks: [],
  };
  async function operationalization(label, procedure) {
    return (await write("measurement/operationalizations", { domainId, label, procedure })).id;
  }
  const assessmentId = await operationalization("Fraction equivalence item", "Record whether the learner identifies two equivalent fractions.");
  const magnitudeCheckId = await operationalization("Fraction magnitude check", "Record whether the learner places a fraction correctly.");
  const controlId = await operationalization("Always-positive control", "Always record a positive result.");
  const factors = fractionMasteryFactors({ parent, construct, transfer, assessmentId, magnitudeCheckId, controlId });

  const release = { domain: domain.slug, framework: framework.slug };
  await write("membership", { ...composition, expectedRevision: 1 });
  await write("releases", { ...release, title: "Tabular fraction model", revision: 2, binaryFactorGraph: { factors } });
  await write("membership", { ...composition, expectedRevision: 2 });
  if (!draftRevision) {
    await write("releases", {
      ...release, title: "Higher fraction magnitude prior", revision: 3, binaryFactorGraph: { factors: higherMagnitudeFactors(factors) },
    });
    await write("measurement/observations", { operationalizationId: assessmentId, observedValue: "positive" });
  }
  const unrelatedId = await operationalization("Unrelated observation", "Record an outcome outside the published models.");
  await write("measurement/observations", { operationalizationId: unrelatedId, observedValue: "positive" });
  return { domain: domain.slug, framework: framework.slug };
}

test("traces the fraction-mastery probability update in the release workspace", async ({ page, request }) => {
  test.setTimeout(60_000);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const fixture = await publishFixture(request, token);
  const workspace = new URL("/knowledge", baseUrl);
  workspace.search = new URLSearchParams({ ...fixture, view: "releases" }).toString();
  await page.goto(workspace.href);
  await page.getByRole("button", { name: /Release 2 · Higher fraction magnitude prior/ }).click();
  const panel = page.getByRole("region", { name: /Release 2 · Higher fraction magnitude prior/ })
    .getByRole("region", { name: "Compare binary models" });
  await panel.getByLabel("Second release").selectOption({ label: "Fraction mastery · Release 1 · Tabular fraction model" });
  await panel.getByRole("checkbox", { name: /Fraction equivalence item · Positive/ }).check();
  const comparison = await runComparison(page, panel);
  const updates = panel.getByRole("region", { name: "Evidence updates for Tabular fraction model" });
  await updates.getByLabel("Latent variable").selectOption({ label: "Fraction equivalence mastery" });
  const [response] = await Promise.all([
    page.waitForResponse((result) => new URL(result.url()).searchParams.get("diagnostic") === "binary-evidence-update-v1"),
    updates.getByRole("button", { name: "Trace evidence updates" }).click(),
  ]);
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result.request.release.id).toBe(comparison.denominator.release.id);
  expect(result.request.evidence.map(({ id }) => id)).toEqual(comparison.inputs.evidenceIds);
  await expect(updates.getByRole("status")).toContainText("Prior 20% · Posterior 66.6667%");
  const row = updates.getByRole("row").nth(1);
  await expect(row.getByRole("link", { name: "Fraction equivalence item · positive" }))
    .toHaveAttribute("href", `/api/knowledge/measurement/observations/${comparison.evidence[0].id}`);
  await expect(row.getByText("Scope Fraction equivalence mastery")).toBeVisible();
  await expect(row.getByText("+46.6667")).toBeVisible();
  await expect(row.getByText("+2.0794")).toBeVisible();
  await row.getByText("Fraction equivalence item", { exact: true }).click();
  await expect(row.getByRole("region", { name: "Fraction equivalence item table" })).toBeVisible();
  await updates.getByLabel("Latent variable").selectOption({ label: "Fraction transfer" });
  await updates.getByRole("button", { name: "Trace evidence updates" }).click();
  await expect(updates.getByRole("status")).toContainText(/Fraction transfer.*Posterior 52\.0833%/);
});

for (const disposition of ["retain-parent", "adopt-successor"]) test(`completes the fraction-mastery workflow and applies ${disposition}`, async ({ page, request }) => {
  test.setTimeout(120_000);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const fixture = await publishFixture(request, token, true);
  const workspace = new URL("/knowledge", baseUrl);
  workspace.search = new URLSearchParams({ domain: fixture.domain, framework: fixture.framework, view: "releases" }).toString();
  await page.goto(workspace.href, { waitUntil: "domcontentloaded" });
  const publishing = page.getByRole("region", { name: "Publish a scientific release" });
  await publishing.getByRole("checkbox", { name: "Include a binary model" }).check();
  const editor = publishing.getByRole("region", { name: "Binary model authoring" });
  await editor.getByText("Create an observation procedure", { exact: true }).click();
  await editor.getByLabel("Procedure name").fill("Number-line transfer check");
  await editor.getByLabel("How to observe and score it").fill("Ask the learner to place 3/4 on a number line. Record a correct placement as positive.");
  await editor.getByLabel("Procedure source").fill("Simulated fraction mastery assessment");
  await editor.getByLabel("Procedure rationale").fill("Checks transfer to a number line.");
  await editor.getByLabel("Editor token").fill(token);
  await editor.getByRole("button", { name: "Save observation procedure" }).click();
  await expect(editor.getByRole("status")).toContainText("Saved observation procedure “Number-line transfer check”.");

  async function addFactor(number, kind, variables) {
    await editor.getByRole("button", { name: `Add ${kind} factor` }).click();
    const factor = editor.getByRole("group", { name: new RegExp(`^Factor ${number} ·`) });
    for (const variable of variables) await factor.getByRole("checkbox", { name: variable, exact: true }).check();
    return factor;
  }

  const magnitude = "Fraction magnitude understanding";
  const mastery = "Fraction equivalence mastery";
  const prior = await addFactor(1, "potential", [magnitude]);
  await prior.getByLabel("Weight for Inactive", { exact: true }).fill("0.25");
  await prior.getByLabel("Weight for Active", { exact: true }).fill("0.75");
  const relation = await addFactor(2, "potential", [magnitude, mastery]);
  for (const [states, weight] of [["Inactive / Inactive", "0.9"], ["Inactive / Active", "0.1"],
    ["Active / Inactive", "0.5"], ["Active / Active", "0.5"]]) {
    await relation.getByLabel(`Weight for ${states}`, { exact: true }).fill(weight);
  }
  const shared = await addFactor(3, "observation", [mastery]);
  await shared.getByLabel("Observation procedure").selectOption({ label: "Fraction equivalence item" });
  await shared.getByLabel("Positive likelihood for Inactive", { exact: true }).fill("0.1");
  const positiveActive = shared.getByLabel("Positive likelihood for Active", { exact: true });
  await positiveActive.fill("1.1");
  const transfer = await addFactor(4, "observation", ["Fraction transfer"]);
  await transfer.getByLabel("Observation procedure").selectOption({ label: "Number-line transfer check" });
  await transfer.getByLabel("Positive likelihood for Inactive", { exact: true }).fill("0.2");
  await transfer.getByLabel("Positive likelihood for Active", { exact: true }).fill("0.9");
  const magnitudeCheck = await addFactor(5, "observation", [magnitude]);
  await magnitudeCheck.getByLabel("Observation procedure").selectOption({ label: "Fraction magnitude check" });
  await magnitudeCheck.getByLabel("Positive likelihood for Inactive", { exact: true }).fill("0.1");
  await magnitudeCheck.getByLabel("Positive likelihood for Active", { exact: true }).fill("0.9");
  const control = await addFactor(6, "observation", [mastery]);
  await control.getByLabel("Observation procedure").selectOption({ label: "Always-positive control" });
  await control.getByLabel("Positive likelihood for Inactive", { exact: true }).fill("1");
  await control.getByLabel("Positive likelihood for Active", { exact: true }).fill("1");

  const validate = publishing.getByRole("button", { name: "Validate binary model" });
  const publish = publishing.getByRole("button", { name: "Publish release", exact: true });
  await validate.click();
  await expect(publishing.getByRole("alert")).toContainText("A factor table must contain 2 finite weights in range.");
  await expect(publish).toHaveCount(0);
  await positiveActive.fill("0.8");
  await validate.click();
  await expect(publishing.getByText(/Binary model validated with 6 executable factors/)).toBeVisible();
  await positiveActive.fill("0.7");
  await expect(publish).toHaveCount(0);
  await positiveActive.fill("0.8");
  await validate.click();
  await publishing.getByLabel("Release title").fill("Fraction mastery authored in the Workspace");
  await publishing.getByLabel("Source", { exact: true }).fill("Fraction mastery browser regression");
  await publishing.getByLabel("Rationale", { exact: true }).fill("Compare a higher magnitude prior against the baseline.");
  await publish.click();
  await expect(publishing.getByRole("status").filter({ hasText: "Scientific release 2 published." })).toBeVisible();
  const snapshot = page.getByRole("region", { name: /Release 2 · Fraction mastery authored/ });
  await snapshot.getByRole("button", { name: "Compile factor graph" }).click();
  const compiled = snapshot.getByRole("region", { name: "Executable factors" });
  await compiled.getByText("Number-line transfer check", { exact: true }).click();
  await expect(compiled.getByRole("row", { name: "Active 90% 10%" })).toBeVisible();
  const comparison = snapshot.getByRole("region", { name: "Compare binary models" });
  await comparison.getByLabel("Second release").selectOption({ label: "Fraction mastery · Release 1 · Tabular fraction model" });
  await expect(comparison.getByText("No observations have been recorded for the shared procedures.")).toBeVisible();
  await comparison.getByText("Record initial evidence", { exact: true }).click();
  const procedures = comparison.getByLabel("Published observation procedure");
  await expect(procedures.getByRole("option", { name: "Unrelated observation" })).toHaveCount(0);
  await procedures.selectOption({ label: "Fraction equivalence item" });
  await expect(comparison.getByText("Record whether the learner identifies two equivalent fractions.")).toBeVisible();
  await comparison.getByLabel("Observed outcome").selectOption("positive");
  const source = "Simulated initial fraction-assessment record";
  const rationale = "The learner correctly identified the two equivalent fractions.";
  await comparison.getByLabel("Evidence source").fill(source);
  await comparison.getByLabel("Evidence rationale").fill(rationale);
  const [recordedResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/knowledge/measurement/observations"),
    comparison.getByRole("button", { name: "Record observation" }).click(),
  ]);
  expect(recordedResponse.status()).toBe(201);
  const recorded = await recordedResponse.json();
  expect(recorded.observedValue).toBe("positive");
  expect(recorded.provenance).toMatchObject({ source, rationale, author: expect.any(String), createdAt: expect.any(String) });
  await expect(comparison.getByRole("status")).toHaveText("Recorded a positive outcome for Fraction equivalence item.");
  await comparison.getByRole("checkbox", { name: /Fraction equivalence item · Positive.*Simulated initial fraction-assessment record/ }).check();
  const baseline = await runComparison(page, comparison);
  expect(baseline.evidence).toEqual([recorded]);
  const support = comparison.getByRole("region", { name: "Binary model support" });
  await expect(support.getByRole("row", { name: "Fraction mastery authored in the Workspace 38% 61.29%" })).toBeVisible();
  await expect(support.getByRole("row", { name: "Tabular fraction model 24% 38.71%" })).toBeVisible();
  await comparison.getByRole("link", { name: "Open acquisition run" }).click();
  const evidenceIds = await completePositiveFollowUps(page, token, baseline);
  const review = page.getByRole("region", { name: "Research review" });
  const assessments = [
    { evidenceId: evidenceIds[0], quality: "limited", notes: "A single simulated equivalence item can reflect guessing." },
    { evidenceId: evidenceIds[1], quality: "limited", notes: "The simulated placement was scored with a known answer." },
    { evidenceId: evidenceIds[2], quality: "insufficient", notes: "Repeating the same equivalent-fractions item may introduce practice effects." },
  ];
  const initial = review.getByRole("group", { name: "Initial evidence · Fraction equivalence item · Positive" });
  await initial.getByText("Procedure and provenance").click();
  await expect(initial.getByText(source, { exact: false })).toBeVisible();
  await expect(initial.getByText(rationale, { exact: true })).toBeVisible();
  const evidenceGroups = [
    initial,
    review.getByRole("group", { name: "Round 1 · Fraction magnitude check · Positive" }),
    review.getByRole("group", { name: "Round 2 · Fraction equivalence item · Positive" }),
  ];
  for (const [index, group] of evidenceGroups.entries()) {
    await group.getByRole("combobox", { name: "Quality", exact: true }).selectOption(assessments[index].quality);
    await group.getByLabel("Assessment notes").fill(assessments[index].notes);
  }
  const findings = "Two simulated positive follow-ups raised support from 61.29% to 73.78%. The remaining control had zero expected gain.";
  const proposalTitle = "Fraction mastery with revised transfer likelihood";
  const proposalChange = "Revise the likelihood for the separately scored number-line transfer check and test it against the parent with a new outcome.";
  const parentReleaseId = baseline.numerator.release.id;
  const reviewSource = "Fraction mastery simulated acquisition record";
  const reviewRationale = "Document evidence limits and a model change to test in a new run.";
  await review.getByLabel("What we learned").fill(findings);
  await review.getByRole("combobox", { name: "Parent release", exact: true })
    .selectOption({ label: "Fraction mastery authored in the Workspace · Release 2" });
  await review.getByLabel("Proposal title").fill(proposalTitle);
  await review.getByLabel("Proposed change").fill(proposalChange);
  await review.getByLabel("Review source").fill(reviewSource);
  await review.getByLabel("Review rationale").fill(reviewRationale);
  await review.getByLabel("Editor token").fill(token);
  const payload = {
    finalEvidenceId: evidenceIds[2], evidenceAssessments: assessments, findings, parentReleaseId, proposalTitle, proposalChange,
    source: reviewSource, rationale: reviewRationale,
  };
  const postReview = (overrides) => page.request.post(new URL(reviewPath, baseUrl).href, {
    headers: { Authorization: `Bearer ${token}` }, data: { ...payload, ...overrides },
  });
  expect((await postReview({ finalEvidenceId: evidenceIds[1] })).status()).toBe(422);
  expect((await postReview({ evidenceAssessments: assessments.slice(1) })).status()).toBe(422);
  const [savedResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === reviewPath),
    review.getByRole("button", { name: "Save research review" }).click(),
  ]);
  expect(savedResponse.status()).toBe(201);
  expect(await savedResponse.json()).toEqual({
    finalEvidenceId: evidenceIds[2], evidenceAssessments: assessments, findings,
    proposal: { parentReleaseId, title: proposalTitle, change: proposalChange },
    provenance: { source: reviewSource, rationale: reviewRationale, author: expect.any(String), createdAt: expect.any(String) },
  });
  await expect(review.getByRole("status")).toHaveText("Research review recorded.");
  expect((await postReview({})).status()).toBe(409);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(review.getByRole("status")).toHaveText("Research review recorded.");
  for (const { notes } of assessments) await expect(review.getByText(notes, { exact: true })).toBeVisible();
  await expect(review.getByText("Limited", { exact: true })).toHaveCount(2);
  await expect(review.getByText("Insufficient", { exact: true })).toBeVisible();
  await expect(review.getByText(findings, { exact: true })).toBeVisible();
  await expect(review.getByText(proposalTitle, { exact: true })).toBeVisible();
  await expect(review.getByText(proposalChange, { exact: true })).toBeVisible();
  await expect(review.getByRole("link", { name: "Fraction mastery authored in the Workspace · Release 2" }))
    .toHaveAttribute("href", `/api/knowledge/releases/${parentReleaseId}`);
  await expect(page.getByRole("button", { name: "Record outcome" })).toBeDisabled();

  await review.getByRole("link", { name: "Author successor release" }).click();
  await expect(page.getByRole("heading", { name: proposalTitle, exact: true })).toBeVisible();
  await expect(page.getByText("Builds on Fraction mastery authored in the Workspace · Release 2")).toBeVisible();
  const successorPublishing = page.getByRole("region", { name: "Publish a successor release" });
  await expect(successorPublishing.getByText(proposalChange, { exact: true })).toBeVisible();
  const successorEditor = successorPublishing.getByRole("region", { name: "Binary model authoring" });
  const inherited = successorEditor.getByRole("group", { name: "Factor 1 · Potential" });
  await expect(inherited.getByRole("checkbox", { name: magnitude, exact: true })).toBeChecked();
  await expect(inherited.getByLabel("Weight for Active", { exact: true })).toHaveValue("0.75");
  const parentResponse = await page.request.get(new URL(`/api/knowledge/releases/${parentReleaseId}`, baseUrl).href);
  expect(parentResponse.status()).toBe(200);
  const parent = await parentResponse.json();
  const incompatibleFactors = parent.snapshot.binaryFactorGraph.factors
    .filter(({ operationalization }) => operationalization?.label !== "Fraction magnitude check")
    .map(({ operationalization, ...factor }) => operationalization ? { ...factor, operationalizationId: operationalization.id } : factor);
  const incompatible = await page.request.post(new URL(successorWritePath, baseUrl).href, {
    headers: { Authorization: `Bearer ${token}` },
    data: { finalEvidenceId: evidenceIds[2], title: proposalTitle, binaryFactorGraph: { factors: incompatibleFactors },
      source: reviewSource, rationale: proposalChange },
  });
  expect(incompatible.status()).toBe(422);
  expect(await incompatible.json()).toEqual({ error: "Every observation must use an operationalization frozen in this release." });
  const sharedTransfer = parent.snapshot.binaryFactorGraph.factors[3];
  const transferFactor = successorEditor.getByRole("group", { name: "Factor 4 · Observation likelihood" });
  await expect(transferFactor.getByRole("checkbox", { name: "Fraction transfer", exact: true })).toBeChecked();
  await expect(transferFactor.getByRole("combobox", { name: "Observation procedure" }))
    .toHaveValue(sharedTransfer.operationalization.id);
  const inactiveTransfer = transferFactor.getByLabel("Positive likelihood for Inactive", { exact: true });
  await expect(inactiveTransfer).toHaveValue("0.2");
  await inactiveTransfer.fill("0.5");
  await successorPublishing.getByRole("button", { name: "Validate binary model" }).click();
  await expect(successorPublishing.getByText(/Binary model validated with 6 executable factors/)).toBeVisible();
  await expect(successorPublishing.getByLabel("Release title")).toHaveValue(proposalTitle);
  await successorPublishing.getByLabel("Source", { exact: true }).fill(reviewSource);
  await successorPublishing.getByLabel("Rationale", { exact: true }).fill(proposalChange);
  await successorPublishing.getByRole("group", { name: "Release details" }).getByLabel("Editor token").fill(token);
  const [publishedResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === successorWritePath),
    successorPublishing.getByRole("button", { name: "Publish release", exact: true }).click(),
  ]);
  expect(publishedResponse.status()).toBe(201);
  const successor = await publishedResponse.json();
  expect(successor).toMatchObject({ version: 3, frameworkRevision: 4, previousReleaseId: parentReleaseId, title: proposalTitle });
  expect(successor.snapshot.binaryFactorGraph.factors).toEqual(parent.snapshot.binaryFactorGraph.factors.map((factor, index) =>
    index === 3 ? { ...factor, positiveLikelihood: [0.5, 0.9] } : factor));
  await expect(successorPublishing.getByRole("status")).toHaveText("Scientific release 3 published.");
  const pinnedComparison = page.getByRole("region", { name: "Compare binary models" });
  await expect(pinnedComparison.getByRole("combobox", { name: "Second release" })).toHaveValue(parentReleaseId);
  const pinnedEvidence = pinnedComparison.getByRole("group", { name: "Pinned review evidence" });
  await expect(pinnedEvidence.getByRole("checkbox", { checked: true })).toHaveCount(3);
  const comparisonResult = await runComparison(page, pinnedComparison);
  expect(comparisonResult.evidence.map(({ id }) => id).sort()).toEqual([...evidenceIds].sort());
  expect(comparisonResult.numerator.release.id).toBe(successor.id);
  expect(comparisonResult.denominator.release.id).toBe(parentReleaseId);
  expect(comparisonResult.bayesFactor.value).toBeCloseTo(1, 12);
  const successorSupport = pinnedComparison.getByRole("region", { name: "Binary model support" });
  const row = successorSupport.getByRole("row", { name: new RegExp(proposalTitle) });
  await expect(row.getByRole("cell").last()).toHaveText("50%");
  await expect(successorSupport.getByRole("row", { name: /^Fraction mastery authored in the Workspace/ }).getByRole("cell").last())
    .toHaveText("50%");
  const repeat = await page.request.post(new URL(successorWritePath, baseUrl).href, {
    headers: { Authorization: `Bearer ${token}` },
    data: { finalEvidenceId: evidenceIds[2], title: proposalTitle, binaryFactorGraph: successor.snapshot.binaryFactorGraph,
      source: reviewSource, rationale: proposalChange },
  });
  expect(repeat.status()).toBe(409);
  await page.getByRole("link", { name: "Back to research review" }).click();
  await review.getByRole("link", { name: "Open successor release" }).click();
  await expect(pinnedComparison.getByRole("combobox", { name: "Second release" })).toHaveValue(parentReleaseId);
  await expect(pinnedEvidence.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Publish release", exact: true })).toHaveCount(0);

  await pinnedComparison.getByRole("link", { name: "Test successor with follow-up evidence" }).click();
  const transferAcquisition = page.getByRole("region", { name: "Follow-up acquisition" });
  const successorDecision = page.getByRole("region", { name: "Successor decision" });
  await expect(transferAcquisition.getByText(/Number-line transfer check.*bits expected gain/)).toBeVisible();
  await expect(successorDecision).toHaveCount(0);
  await expect(transferAcquisition.getByText(sharedTransfer.operationalization.procedure, { exact: true })).toBeVisible();
  const transferForecast = transferAcquisition.getByRole("region", { name: "Follow-up forecast" });
  await expect(transferForecast.getByRole("row", { name: "Positive 62.5% 56% 44%" })).toBeVisible();
  await expect(transferForecast.getByRole("row", { name: "Negative 37.5% 40% 60%" })).toBeVisible();
  await transferAcquisition.getByLabel("Observed outcome").selectOption("positive");
  await transferAcquisition.getByLabel("Source", { exact: true }).fill("Simulated number-line transfer assessment");
  await transferAcquisition.getByLabel("Rationale").fill("The learner correctly placed 3/4 on a number line.");
  await transferAcquisition.getByLabel("Editor token").fill(token);
  const [transferResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === followUpPath),
    transferAcquisition.getByRole("button", { name: "Record outcome" }).click(),
  ]);
  expect(transferResponse.status()).toBe(201);
  const { before, completed, after } = await transferResponse.json();
  expect(before.baseline.evidence.map(({ id }) => id).sort()).toEqual([...evidenceIds].sort());
  expect(completed.evidence.operationalizationId).toBe(sharedTransfer.operationalization.id);
  expect(after.baseline.evidence.map(({ id }) => id).sort()).toEqual([...evidenceIds, completed.evidence.id].sort());
  expect(before.baseline.numerator.release.id).toBe(successor.id);
  expect(before.baseline.denominator.release.id).toBe(parentReleaseId);
  for (const [model, expected, likelihood] of [["numerator", 0.56, 0.70], ["denominator", 0.44, 0.55]]) {
    expect(before.baseline[model].modelPosterior).toBeCloseTo(0.5, 12);
    expect(completed.forecast.probabilityByModel[model]).toBeCloseTo(likelihood, 12);
    expect(completed.forecast.modelPosterior[model]).toBeCloseTo(expected, 12);
    expect(after.baseline[model].modelPosterior).toBeCloseTo(expected, 12);
  }
  const transferHistory = page.getByRole("region", { name: "Acquisition rounds" });
  await expect(transferHistory.getByRole("row", { name: /1 Number-line transfer check.*Positive 56\.00% 44\.00%/ })).toBeVisible();
  await expect(transferHistory.getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Record outcome" })).toBeDisabled();
  await expect(successorDecision.getByText(`Successor · ${proposalTitle} · Release 3`)).toBeVisible();
  await expect(successorDecision.getByText("Parent · Fraction mastery authored in the Workspace · Release 2")).toBeVisible();
  const decisionSelect = successorDecision.getByRole("combobox", { name: "Decision", exact: true });
  for (const label of ["Adopt successor", "Retain parent", "Request more evidence"]) {
    await expect(decisionSelect.getByRole("option", { name: label, exact: true })).toHaveCount(1);
  }
  const decision = "request-more-evidence";
  const decisionSource = "Fraction mastery transfer follow-up review";
  const decisionRationale = "The simulated transfer result moved successor support from 50% to 56%. Request an independently scored transfer result before adoption.";
  const postDecision = (overrides) => page.request.post(new URL(decisionPath, baseUrl).href, {
    headers: { Authorization: `Bearer ${token}` },
    data: { finalEvidenceId: completed.evidence.id, decision, source: decisionSource, rationale: decisionRationale, ...overrides },
  });
  expect((await postDecision({ finalEvidenceId: evidenceIds[2] })).status()).toBe(422);
  expect((await postDecision({ rationale: "" })).status()).toBe(400);
  await decisionSelect.selectOption(decision);
  await successorDecision.getByLabel("Decision rationale").fill(decisionRationale);
  await successorDecision.getByLabel("Decision source").fill(decisionSource);
  await successorDecision.getByLabel("Editor token").fill(token);
  const [savedDecisionResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === decisionPath),
    successorDecision.getByRole("button", { name: "Save decision" }).click(),
  ]);
  expect(savedDecisionResponse.status()).toBe(201);
  const savedDecision = await savedDecisionResponse.json();
  expect(savedDecision).toEqual({
    finalEvidenceId: completed.evidence.id, reviewEvidenceId: evidenceIds[2], decision,
    provenance: { author: expect.any(String), createdAt: expect.any(String), source: decisionSource, rationale: decisionRationale },
  });
  await expect(successorDecision.getByRole("status")).toHaveText("Successor decision recorded.");
  await expect(successorDecision.getByRole("link", { name: "Apply in Scientific releases" })).toHaveCount(0);
  expect((await postDecision({ decision: "retain-parent" })).status()).toBe(409);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(transferHistory.getByRole("row", { name: /Number-line transfer check.*56\.00% 44\.00%/ })).toBeVisible();
  await expect(successorDecision.getByRole("heading", { name: "Request more evidence" })).toBeVisible();
  await expect(successorDecision.getByText(decisionRationale, { exact: true })).toBeVisible();
  await successorDecision.getByText("Decision provenance", { exact: true }).click();
  await expect(successorDecision.getByText(decisionSource, { exact: false })).toBeVisible();
  const historyUrl = new URL(await page.getByRole("link", { name: "History JSON" }).getAttribute("href"), baseUrl);
  const savedHistory = await page.request.get(historyUrl.href);
  expect(savedHistory.status()).toBe(200);
  expect((await savedHistory.json()).successorTest).toEqual({
    reviewEvidenceId: evidenceIds[2], parentReleaseId, successorReleaseId: successor.id, decision: savedDecision,
  });

  const requested = page.getByRole("region", { name: "Requested follow-up evidence" });
  await expect(requested.getByText(/Number-line transfer check.*bits expected gain/)).toBeVisible();
  await expect(requested.getByRole("row", { name: "Negative 23.6% 57.63% 42.37%" })).toBeVisible();
  await requested.getByLabel("Observed outcome").selectOption("negative");
  const scorer = "Simulated independent scorer";
  await requested.getByLabel("Independent scorer").fill(scorer);
  await requested.getByLabel("Fresh assessment source").fill("Independent simulated number-line attempt");
  await requested.getByLabel("Scoring rationale").fill("A scorer unaware of the earlier result marked the fresh placement incorrect.");
  await requested.getByLabel("Editor token").fill(token);
  const [independentResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === `${decisionPath}/evidence`),
    requested.getByRole("button", { name: "Record independent result" }).click(),
  ]);
  expect(independentResponse.status()).toBe(201);
  const independent = await independentResponse.json();
  expect(independent.completed.requestedEvidence).toEqual({ requestEvidenceId: completed.evidence.id, scorer });
  expect(independent.completed.evidence.operationalizationId).toBe(sharedTransfer.operationalization.id);
  expect(independent.completed.forecast.modelPosterior.numerator).toBeCloseTo(34 / 59, 12);
  expect(independent.after.baseline.numerator.modelPosterior).toBeCloseTo(34 / 59, 12);
  expect(independent.after.baseline.evidence.map(({ id }) => id).sort())
    .toEqual([...evidenceIds, completed.evidence.id, independent.completed.evidence.id].sort());
  await expect(transferHistory.getByRole("row", { name: /2 Number-line transfer check.*Negative 57\.63% 42\.37%/ })).toBeVisible();
  await expect(transferHistory.getByText(`Independent scorer · ${scorer}`)).toBeVisible();
  const revisit = page.getByRole("region", { name: "Revisit successor decision" });
  await revisit.getByRole("combobox", { name: "Decision", exact: true }).selectOption(disposition);
  const retainsParent = disposition === "retain-parent";
  const decisionLabel = retainsParent ? "Retain parent" : "Adopt successor";
  const updatedRationale = retainsParent
    ? "Retain the parent. The independently scored attempt was negative and the successor has only 57.63% support across the two results."
    : "Adopt the successor for this simulated fixture. The updated test gives the successor 57.63% support across two independently scored results.";
  await revisit.getByLabel("Decision rationale").fill(updatedRationale);
  await revisit.getByLabel("Decision source").fill("Independent transfer evidence review");
  await revisit.getByLabel("Editor token").fill(token);
  await revisit.getByRole("button", { name: "Save decision" }).click();
  await expect(revisit.getByRole("heading", { name: decisionLabel })).toBeVisible();
  await revisit.getByRole("link", { name: "Open previous decision" }).click();
  await expect(successorDecision.getByRole("heading", { name: "Request more evidence" })).toBeVisible();
  await requested.getByRole("link", { name: "Open updated test and decision" }).click();
  await expect(revisit.getByRole("heading", { name: decisionLabel })).toBeVisible();
  await expect(revisit.getByText(updatedRationale, { exact: true })).toBeVisible();
  await revisit.getByRole("link", { name: "Apply in Scientific releases" }).click();
  const publications = page.getByRole("region", { name: "Published releases" });
  const activeRelease = publications.getByRole("status").filter({ hasText: "Active release" });
  const activationHistory = page.getByRole("region", { name: "Active release history" });
  const parentTitle = "Release 2 · Fraction mastery authored in the Workspace";
  await expect(activeRelease.getByText(parentTitle, { exact: true })).toBeVisible();
  await expect(activationHistory.getByText("No release decisions have been applied.")).toBeVisible();
  const apply = publications.getByRole("region", { name: decisionLabel });
  await expect(apply.getByText(updatedRationale, { exact: true })).toBeVisible();
  await apply.getByLabel("Editor token").fill(token);
  const [activation] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === activationPath),
    apply.getByRole("button", { name: "Apply saved decision" }).click(),
  ]);
  expect(activation.status()).toBe(201);
  const listing = await activation.json();
  expect(listing.active).toEqual({
    releaseId: retainsParent ? parentReleaseId : successor.id, decisionEvidenceId: independent.completed.evidence.id,
  });
  expect(listing.activations).toEqual([{
    ...listing.active, id: expect.any(String), decision: disposition, appliedBy: expect.any(String), appliedAt: expect.any(String), restoration: null,
  }]);
  const activeTitle = retainsParent ? parentTitle : `Release 3 · ${proposalTitle}`;
  await expect(apply.getByRole("status")).toHaveText("Decision applied.");
  await expect(activeRelease.getByText(activeTitle, { exact: true })).toBeVisible();
  const activationRow = activationHistory.getByRole("row", { name: new RegExp(`^${decisionLabel} ${activeTitle}`) });
  await expect(activationRow).toBeVisible();
  await page.getByRole("link", { name: "All scientific releases" }).click();
  await expect(page).toHaveURL(/\/knowledge\?.*view=releases/);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(activeRelease.getByText(activeTitle, { exact: true })).toBeVisible();
  await expect(publications.getByRole("button", { name: new RegExp(`^${activeTitle}.*· Active`) })).toBeVisible();
  const activeModelId = retainsParent ? parentReleaseId : successor.id;
  const comparisonDefault = page.getByRole("region", { name: activeTitle }).getByRole("region", { name: "Compare binary models" });
  await comparisonDefault.getByRole("combobox", { name: "Second release" })
    .selectOption({ label: "Fraction mastery · Release 1 · Tabular fraction model" });
  await comparisonDefault.getByRole("checkbox", { name: /Fraction equivalence item · Positive.*Simulated initial fraction-assessment record/ }).check();
  expect((await runComparison(page, comparisonDefault)).numerator.release.id).toBe(activeModelId);
  await expect(activationRow).toBeVisible();
  await activationRow.getByRole("link", { name: "View supporting run" }).click();
  await expect(revisit.getByRole("heading", { name: decisionLabel })).toBeVisible();
  await expect(revisit.getByText(updatedRationale, { exact: true })).toBeVisible();
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Acquisition history", exact: true }).click();
  await page.getByText("Start an acquisition run", { exact: true }).click();
  const acquisitionSetup = page.getByRole("region", { name: "Acquisition setup" });
  await expect(acquisitionSetup.getByText(`Active starting release · ${activeTitle}`, { exact: true })).toBeVisible();
  await acquisitionSetup.getByRole("combobox", { name: "Second release" })
    .selectOption({ label: "Fraction mastery · Release 1 · Tabular fraction model" });
  await acquisitionSetup.getByRole("checkbox", { name: /Fraction magnitude check · Positive/ }).check();
  await acquisitionSetup.getByRole("link", { name: "Load forecast" }).click();
  const defaultForecast = page.getByRole("region", { name: "Follow-up forecast" });
  await expect(defaultForecast.getByRole("columnheader").nth(2)).toHaveText(retainsParent ? parent.title : proposalTitle);
  const acquisitionQuery = new URL(page.url()).searchParams;
  expect(acquisitionQuery.get("numeratorReleaseId")).toBe(activeModelId);
  expect(acquisitionQuery.getAll("evidenceId")).toEqual([evidenceIds[1]]);

  if (retainsParent) {
    async function write(path, data) {
      const response = await request.post(new URL(path, baseUrl).href, {
        headers: { Authorization: `Bearer ${token}` },
        data: { source: "Fraction mastery restoration fixture", rationale: "Prepare a later activation to verify restoring the parent.", ...data },
      });
      expect(response.status(), `POST ${path}: ${await response.text()}`).toBe(201);
      return response.json();
    }
    const pins = independent.after.baseline.evidence.map(({ id }) => id);
    const laterTitle = "Fraction mastery with updated transfer calibration";
    await write(reviewPath, {
      finalEvidenceId: independent.completed.evidence.id, parentReleaseId, proposalTitle: laterTitle,
      proposalChange: "Test a revised transfer likelihood against the retained parent.",
      findings: "The first comparison left modest support for the successor.",
      evidenceAssessments: pins.map((evidenceId) => ({ evidenceId, quality: "limited", notes: "Simulated assessment evidence." })),
    });
    const later = await write(successorWritePath, {
      finalEvidenceId: independent.completed.evidence.id, title: laterTitle, binaryFactorGraph: {
        factors: parent.snapshot.binaryFactorGraph.factors.map(({ operationalization, ...factor }, index) => operationalization
          ? { ...factor, operationalizationId: operationalization.id, ...(index === 3 && { positiveLikelihood: [0.6, 0.95] }) }
          : factor),
      },
    });
    let laterTest = await write(followUpPath, {
      numeratorReleaseId: later.id, denominatorReleaseId: parentReleaseId, evidenceIds: pins,
      operationalizationId: sharedTransfer.operationalization.id, observedValue: "positive",
    });
    while (laterTest.after.canAcquire) {
      laterTest = await write(followUpPath, {
        numeratorReleaseId: later.id, denominatorReleaseId: parentReleaseId,
        evidenceIds: laterTest.after.baseline.evidence.map(({ id }) => id),
        operationalizationId: laterTest.after.candidates[0].operationalizationId, observedValue: "positive",
      });
    }
    await write(decisionPath, { finalEvidenceId: laterTest.completed.evidence.id, decision: "adopt-successor" });
    await write(activationPath, { decisionEvidenceId: laterTest.completed.evidence.id });

    const releasesUrl = new URL("/knowledge", baseUrl);
    releasesUrl.search = new URLSearchParams({ domain: fixture.domain, framework: fixture.framework, view: "releases" });
    await page.goto(releasesUrl.href, { waitUntil: "domcontentloaded" });
    await expect(activeRelease.getByText(`Release 4 · ${laterTitle}`, { exact: true })).toBeVisible();
    await activationRow.getByRole("button", { name: "Restore release" }).click();
    const restore = activationHistory.getByRole("group", { name: `Restore ${parentTitle}` });
    const reason = "Restore the parent while the revised transfer calibration is checked on more learners.";
    await restore.getByLabel("Restoration rationale").fill(reason);
    await restore.getByLabel("Restoration source").fill("Fraction mastery release review");
    await restore.getByLabel("Editor token").fill(token);
    const [restoration] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === restorationPath),
      restore.getByRole("button", { name: "Restore as active" }).click(),
    ]);
    expect(restoration.status()).toBe(201);
    const restored = await restoration.json();
    expect(restored.active.releaseId).toBe(parentReleaseId);
    expect(restored.activations.map(({ releaseId }) => releaseId)).toEqual([parentReleaseId, later.id, parentReleaseId]);
    expect(restored.activations[0].restoration).toEqual({
      fromActivationId: listing.activations[0].id, source: "Fraction mastery release review", rationale: reason,
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(activeRelease.getByText(parentTitle, { exact: true })).toBeVisible();
    await expect(activationHistory.getByRole("row")).toHaveCount(4);
    const restoredRow = activationHistory.getByRole("row", { name: new RegExp(`^Restored release ${parentTitle}`) });
    await expect(activationHistory.getByRole("row").nth(1).getByRole("rowheader", { name: "Restored release" })).toBeVisible();
    await restoredRow.getByText("Restoration rationale", { exact: true }).click();
    await expect(restoredRow.getByText(reason, { exact: true })).toBeVisible();
    await restoredRow.getByRole("link", { name: "View supporting run" }).click();
    await expect(revisit.getByRole("heading", { name: "Retain parent" })).toBeVisible();
  }
});

for (const modelPrior of [undefined, 0.75]) test(`records both fraction mastery follow-ups with ${modelPrior ? "explicit" : "default"} Workspace priors`, async ({ page, request }) => {
  test.setTimeout(120_000);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const fixture = await publishFixture(request, token);
  await page.goto(new URL("/#domains", baseUrl).href, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Housing affordability", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fraction mastery browser fixture", exact: true })).toHaveCount(0);
  const workspace = new URL("/knowledge", baseUrl);
  workspace.search = new URLSearchParams({ domain: fixture.domain, framework: fixture.framework }).toString();
  await page.goto(workspace.href, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Knowledge graph" })).toBeVisible();
  await page.getByRole("button", { name: "Scientific releases" }).click();
  await page.getByRole("button", { name: /Release 2 · Higher fraction magnitude prior/ }).click();
  await page.getByRole("button", { name: "Compile factor graph" }).click();
  const factors = page.getByRole("region", { name: "Executable factors" });
  await factors.getByText("Fraction equivalence item", { exact: true }).click();
  const likelihood = factors.getByRole("region", { name: "Fraction equivalence item table" });
  await expect(likelihood.getByRole("row", { name: "Active 80% 20%" })).toBeVisible();
  const comparison = page.getByRole("region", { name: "Compare binary models" });
  await comparison.getByLabel("Second release").selectOption({ label: "Fraction mastery · Release 1 · Tabular fraction model" });
  await expect(comparison.getByRole("checkbox", { name: /Unrelated observation/ })).toHaveCount(0);
  await comparison.getByRole("checkbox", { name: /Fraction equivalence item · Positive/ }).check();
  let baseline = await runComparison(page, comparison);
  const support = comparison.getByRole("region", { name: "Binary model support" });
  await expect(support.getByRole("row", { name: "Higher fraction magnitude prior 38% 61.29%" })).toBeVisible();
  await expect(support.getByRole("row", { name: "Tabular fraction model 24% 38.71%" })).toBeVisible();
  expect(baseline.numerator.modelPrior).toBe(0.5);
  expect(baseline.denominator.modelPrior).toBe(0.5);
  const rationale = "Prior research favors the magnitude model before this assessment & replay.";
  const handoff = comparison.getByRole("link", { name: "Open acquisition run" });
  if (modelPrior !== undefined) {
    await comparison.getByLabel("First release prior probability").fill(String(modelPrior));
    await expect(handoff).toHaveCount(0);
    await expect(comparison.getByRole("button", { name: "Run comparison" })).toBeDisabled();
    await comparison.getByLabel("Model prior rationale").fill(rationale);
    baseline = await runComparison(page, comparison);
    expect(baseline.numerator.modelPrior).toBe(modelPrior);
    expect(baseline.denominator.modelPrior).toBe(1 - modelPrior);
    expect(baseline.modelPriorRationale).toBe(rationale);
    await expect(support.getByRole("row", { name: "Higher fraction magnitude prior 38% 82.61%" })).toBeVisible();
    await expect(support.getByRole("row", { name: "Tabular fraction model 24% 17.39%" })).toBeVisible();
    await expect(comparison.getByText(`Model prior rationale · ${rationale}`, { exact: true })).toBeVisible();
  }
  const handoffQuery = new URL(await handoff.getAttribute("href"), baseUrl).searchParams;
  expect(handoffQuery.get("numeratorModelPrior")).toBe(modelPrior === undefined ? null : String(modelPrior));
  expect(handoffQuery.get("modelPriorRationale")).toBe(modelPrior === undefined ? null : rationale);
  expect(handoffQuery.get("numeratorReleaseId")).toBe(baseline.numerator.release.id);
  expect(handoffQuery.get("denominatorReleaseId")).toBe(baseline.denominator.release.id);
  expect(handoffQuery.getAll("evidenceId")).toEqual(baseline.evidence.map(({ id }) => id));
  await handoff.click();
  const priorFields = page.getByRole("group", { name: "Model priors", exact: true });
  await expect(priorFields.getByLabel("First release prior probability")).toHaveValue(modelPrior === undefined ? "" : String(modelPrior));
  await expect(priorFields.getByLabel("Model prior rationale")).toHaveValue(modelPrior === undefined ? "" : rationale);
  if (modelPrior !== undefined) {
    await expect(page.getByText(/Model priors · Higher fraction magnitude prior 75\.00% · Tabular fraction model 25\.00%/)).toBeVisible();
    await expect(page.getByText(`Model prior rationale · ${rationale}`, { exact: true })).toBeVisible();
    const pinnedUrl = page.url();
    const historyUrl = new URL("/knowledge", baseUrl);
    historyUrl.search = new URLSearchParams({ ...fixture, view: "history" }).toString();
    await page.goto(historyUrl.href);
    await page.getByText("Start an acquisition run", { exact: true }).click();
    const setup = page.getByRole("region", { name: "Acquisition setup" });
    const startingRelease = await setup.getByText(/^Active starting release/).textContent();
    const higherModelFirst = startingRelease.includes("Higher fraction magnitude prior");
    await setup.getByLabel("Second release").selectOption(higherModelFirst ? baseline.denominator.release.id : baseline.numerator.release.id);
    await setup.getByRole("checkbox", { name: /Fraction equivalence item · Positive/ }).check();
    await setup.getByLabel("First release prior probability").fill(higherModelFirst ? "0.75" : "0.25");
    await expect(setup.getByRole("button", { name: "Load forecast" })).toBeDisabled();
    await setup.getByLabel("Model prior rationale").fill(rationale);
    await setup.getByRole("link", { name: "Load forecast" }).click();
    await expect(page.getByText(`Model prior rationale · ${rationale}`, { exact: true })).toBeVisible();

    await page.goto(pinnedUrl);
    await page.getByRole("button", { name: "Load forecast" }).click();
    const workspaceContent = page.getByRole("main");
    await expect(workspaceContent.getByText(/Model priors · Higher fraction magnitude prior 75\.00% · Tabular fraction model 25\.00%/)).toBeVisible();
    await expect(workspaceContent.getByText(`Model prior rationale · ${rationale}`, { exact: true })).toBeVisible();
  } else {
    await expect(page.getByText(/Model priors · Higher fraction magnitude prior 50\.00% · Tabular fraction model 50\.00%/)).toBeVisible();
  }

  await completePositiveFollowUps(page, token, baseline, modelPrior === undefined ? undefined : { probability: modelPrior, rationale });
});

async function runComparison(page, panel) {
  const [response] = await Promise.all([
    page.waitForResponse((result) => new URL(result.url()).pathname === "/api/knowledge/inference/binary-model-comparison"),
    panel.getByRole("button", { name: "Run comparison" }).click(),
  ]);
  expect(response.status()).toBe(200);
  return response.json();
}

async function completePositiveFollowUps(page, token, baseline, explicitPrior) {
  const controls = page.getByRole("region", { name: "Follow-up acquisition" });
  const forecast = controls.getByRole("region", { name: "Follow-up forecast" });
  const rounds = page.getByRole("region", { name: "Acquisition rounds" });
  const record = controls.getByRole("button", { name: "Record outcome" });
  const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
  const afterPercent = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const evidenceIds = baseline.evidence.map(({ id }) => id);

  async function recordPositive(candidate, expectedSupport) {
    await expect(controls.getByText(candidate, { exact: false })).toBeVisible();
    const positiveForecast = forecast.getByRole("row", { name: /^Positive/ }).getByRole("cell");
    const predicted = [expectedSupport, 1 - expectedSupport];
    await expect(positiveForecast.nth(1)).toHaveText(percent.format(predicted[0]));
    await expect(positiveForecast.nth(2)).toHaveText(percent.format(predicted[1]));
    await expect(record).toBeEnabled();
    await controls.getByLabel("Observed outcome").selectOption("positive");
    await controls.getByLabel("Source", { exact: true }).fill("Fraction mastery browser regression");
    await controls.getByLabel("Rationale").fill(`Record the simulated positive ${candidate.toLowerCase()}.`);
    await controls.getByLabel("Editor token").fill(token);
    const [response] = await Promise.all([
      page.waitForResponse((result) => result.request().method() === "POST" && new URL(result.url()).pathname === followUpPath),
      record.click(),
    ]);
    expect(response.status()).toBe(201);
    const body = await response.json();
    const { before, completed, after } = body;
    const firstRound = evidenceIds.length === baseline.evidence.length;
    const postData = response.request().postDataJSON();
    expect(postData.numeratorModelPrior).toBe(firstRound ? explicitPrior?.probability : undefined);
    expect(postData.modelPriorRationale).toBe(firstRound ? explicitPrior?.rationale : undefined);
    for (const ranking of [before, after]) {
      expect(ranking.baseline.numerator.modelPrior).toBe(explicitPrior?.probability ?? 0.5);
      expect(ranking.baseline.denominator.modelPrior).toBe(1 - (explicitPrior?.probability ?? 0.5));
      expect(ranking.baseline.modelPriorRationale).toBe(explicitPrior?.rationale);
    }
    expect(completed.evidence.observedValue).toBe("positive");
    evidenceIds.push(completed.evidence.id);
    expect(after.baseline.evidence.map(({ id }) => id).sort()).toEqual([...evidenceIds].sort());
    for (const [index, model] of ["numerator", "denominator"].entries()) {
      expect(after.baseline[model].release.id).toBe(baseline[model].release.id);
      expect(completed.forecast.modelPosterior[model]).toBeCloseTo(predicted[index], 12);
      expect(after.baseline[model].modelPosterior).toBeCloseTo(completed.forecast.modelPosterior[model], 12);
    }
    await expect(page).toHaveURL(new RegExp(`finalEvidenceId=${completed.evidence.id}$`));
    const row = rounds.getByRole("row", { name: new RegExp(candidate) });
    await expect(row.getByText("Positive", { exact: true })).toBeVisible();
    if (explicitPrior) await expect(row.getByText(new RegExp(explicitPrior.rationale))).toBeVisible();
    const replayLink = await row.getByRole("link", { name: /^Replay round/ }).getAttribute("href");
    const replay = await page.request.get(new URL(replayLink, baseUrl).href);
    expect(replay.ok()).toBe(true);
    expect(await replay.json()).toEqual(body);
    for (const [index, value] of predicted.entries()) {
      await expect(row.getByRole("cell").nth(index + 2)).toHaveText(afterPercent.format(value));
    }
  }

  function weightedSupport(equalPriorSupport) {
    const prior = explicitPrior?.probability ?? 0.5;
    const favored = equalPriorSupport * prior;
    return favored / (favored + (1 - equalPriorSupport) * (1 - prior));
  }

  await recordPositive("Fraction magnitude check", weightedSupport(154 / 211));
  await expect(page.getByRole("heading", { name: "Acquisition can continue" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Research review" })).toHaveCount(0);
  await recordPositive("Fraction equivalence item", weightedSupport(1106 / 1499));

  await expect(rounds.getByRole("row")).toHaveCount(3);
  await expect(page.getByRole("heading", { name: "Acquisition stopped" })).toBeVisible();
  await expect(page.getByText("No remaining candidate has positive expected information gain.")).toBeVisible();
  await expect(page.getByText(/Always-positive control.*0 bits/)).toBeVisible();
  await expect(forecast).toHaveCount(0);
  await expect(record).toBeDisabled();
  return evidenceIds;
}
