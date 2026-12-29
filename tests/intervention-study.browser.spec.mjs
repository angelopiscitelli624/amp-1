import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const origin = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3000";
const studyPath = "/api/knowledge/intervention-studies";
const recordsPath = `${studyPath}/records`;
const reviewPath = `${studyPath}/review`;
const successorPath = `${studyPath}/successor`;
const decisionPath = `${studyPath}/decision`;
const comparisonReplayPath = "/api/knowledge/inference/comparison/replay";
test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL, actionTimeout: 15_000, navigationTimeout: 20_000 });

test("freezes and replays a fraction-mastery intervention study after a release change", async ({ page, request }) => {
  test.setTimeout(120_000);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  async function post(path, data, status = 201) {
    const response = await request.post(new URL(path, origin).href, {
      headers: { Authorization: `Bearer ${token}` },
      data: { source: "Simulated fraction-mastery intervention fixture", rationale: "Verify the release-pinned trial workflow.", ...data },
    });
    expect(response.status(), `POST ${path}: ${await response.text()}`).toBe(status);
    return response.json();
  }
  const write = (resource, data) => post(`/api/knowledge/${resource}`, data);
  const domain = await write("domains", { slug: `fraction-browser-${randomUUID()}`, name: "Fraction mastery browser fixture" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "fraction-mastery", name: "Fraction mastery" });
  async function definition(entityKind, label, description) {
    const { entityId, definitionId } = await write("definitions", { domainId: domain.id, entityKind, label, description });
    return { entityId, definitionId, revision: 1 };
  }
  const teaching = await definition("intervention", "Guided number-line practice", "The assigned teaching intervention.");
  const transfer = await definition("problem", "Fraction transfer", "Applies a magnitude strategy to an unfamiliar fraction.");
  const claim = await write("claims", {
    domainId: domain.id, status: "hypothesized", scope: "Simulated balanced assignment.",
    proposition: "Guided number-line practice improves transfer to an unfamiliar fraction.",
    participants: [{ entityId: teaching.entityId, role: "intervention" }, { entityId: transfer.entityId, role: "problem" }],
  });
  const assessment = await write("measurement/operationalizations", {
    domainId: domain.id, label: "Independently scored transfer item",
    procedure: "Ask the simulated learner to place 5/8 on an unfamiliar number line. A blinded scorer marks correct placement positive.",
  });
  const composition = { frameworkId: framework.id,
    definitions: [teaching, transfer].map((entry) => ({ ...entry, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: 1, role: "proposes" }], claimLinks: [] };
  async function publish(expectedRevision, title, interventionMastery) {
    const { revision } = await write("membership", { ...composition, expectedRevision });
    return write("releases", { domain: domain.slug, framework: framework.slug, revision, title, binaryFactorGraph: {
      factors: [
        { kind: "potential", scope: [teaching], weights: [0.5, 0.5] },
        { kind: "potential", scope: [teaching, transfer], weights: [0.75, 0.25, 1 - interventionMastery, interventionMastery] },
        { kind: "observation", scope: [transfer], operationalizationId: assessment.id, positiveLikelihood: [0.1, 0.9] },
      ],
    } });
  }
  const parent = await publish(1, "Fraction transfer intervention model", 0.75);
  const scientificReleases = new URL("/knowledge", origin);
  scientificReleases.search = new URLSearchParams({ domain: domain.slug, framework: framework.slug, view: "releases" }).toString();
  await page.goto(scientificReleases.href, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Intervention studies" }).click();
  const setup = page.getByRole("region", { name: "Freeze a simulated study" });
  const title = "Fraction mastery number-line teaching study";
  const assumptions = "Assignment is randomized. The released model assumes no interference and assumes the same scoring likelihoods in both arms.";
  async function freezeStandardStudy(studyTitle) {
    await setup.getByLabel("Study title").fill(studyTitle);
    await setup.getByLabel("Intervention protocol").fill("Deliver a ten-minute guided number-line lesson.");
    await setup.getByLabel("Comparison protocol").fill("Deliver ten minutes of standard fraction practice.");
    await setup.getByRole("combobox", { name: "Outcome procedure" }).selectOption({ label: assessment.label });
    await setup.getByLabel("Assessment plan").fill("Score one unseen transfer item immediately after practice. Keep assignment hidden from the scorer.");
    await setup.getByLabel("Causal assumptions").fill(assumptions);
    await setup.getByLabel("Source", { exact: true }).fill("Simulated fraction-mastery trial protocol");
    await setup.getByLabel("Protocol rationale").fill("Freeze a test of guided practice before assignment.");
    await setup.getByLabel("Editor token").fill(token);
    const [response] = await Promise.all([
      page.waitForResponse((result) => result.request().method() === "POST" && new URL(result.url()).pathname === studyPath),
      setup.getByRole("button", { name: "Freeze protocol and forecasts" }).click(),
    ]);
    expect(response.status()).toBe(201);
    return response.json();
  }
  const frozen = await freezeStandardStudy(title);
  expect(frozen.participants).toEqual([]);
  const studyId = frozen.study.id;
  expect(frozen.study.forecast.releaseSha256).toBe(parent.snapshotSha256);
  // P(positive) = 0.1 × P(inactive) + 0.9 × P(active), with 0.25 and 0.75 transfer mastery.
  expect(frozen.study.forecast.positiveProbability.comparison).toBeCloseTo(0.3, 12);
  expect(frozen.study.forecast.positiveProbability.intervention).toBeCloseTo(0.7, 12);
  expect(frozen.study.forecast.riskDifference).toBeCloseTo(0.4, 12);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const frozenProtocol = page.getByRole("region", { name: "Frozen protocol" });
  await expect(frozenProtocol.getByText(assumptions)).toBeVisible();
  await expect(page.getByRole("region", { name: "Study arm results" }).getByRole("row", { name: "Comparison 30% 0 0 0 Pending Pending" })).toBeVisible();
  const review = page.getByRole("region", { name: "Study research review" });
  await expect(review).toHaveCount(0);
  const findings = "Comparison scored 50% against 30% forecast and intervention scored 100% against 70%. The observed 50-point contrast exceeded the 40-point forecast by 10 points.";
  const proposalTitle = "Fraction transfer with explicit lesson delivery";
  const proposalChange = "Represent assignment and lesson receipt separately. Estimate transfer using a larger simulated study before changing the released likelihoods.";
  const armAssessments = [
    { arm: "comparison", quality: "limited", notes: "Both outcomes were independently scored, but two simulated observations give little precision." },
    { arm: "intervention", quality: "limited", notes: "Both assigned participants were scored by a blinded assessor. Only one received the guided lesson." },
  ];
  const reviewInput = { studyId, armAssessments, findings, proposalTitle, proposalChange };
  await post(reviewPath, { ...reviewInput, deviationAssessments: [] }, 422);
  await post(recordsPath, { studyId, action: "score", participantCode: "S01", scorer: "Blinded scorer",
    blindedToAssignment: true, observedValue: "positive" }, 422);

  const records = page.getByRole("region", { name: "Study records" });
  await records.getByRole("button", { name: "Generate simulated assignment" }).click();
  async function save(group, button, source, rationale) {
    await group.getByLabel("Source", { exact: true }).fill(source);
    await group.getByLabel("Record rationale").fill(rationale);
    await group.getByLabel("Editor token").fill(token);
    const [response] = await Promise.all([
      page.waitForResponse((item) => item.request().method() === "POST" && new URL(item.url()).pathname === recordsPath),
      group.getByRole("button", { name: button }).click(),
    ]);
    expect(response.status()).toBe(201);
    return response.json();
  }
  const assigned = await save(records.getByRole("group", { name: "Simulated assignment" }), "Record assignment",
    "Simulated enrollment", "Assign all four participants in balanced pairs.");
  for (const arm of ["comparison", "intervention"]) {
    expect(assigned.participants.filter(({ assignedArm }) => assignedArm === arm)).toHaveLength(2);
  }
  await post(recordsPath, { studyId, action: "assign" }, 409);
  await post(recordsPath, { studyId, action: "score", participantCode: "S01", scorer: "Blinded scorer",
    blindedToAssignment: true, observedValue: "positive" }, 422);

  const firstComparison = assigned.participants.find(({ assignedArm }) => assignedArm === "comparison").code;
  const firstIntervention = assigned.participants.find(({ assignedArm }) => assignedArm === "intervention").code;
  const implementer = "Simulated classroom instructor";
  const scorer = "Independent simulated assessor";
  const report = page.getByRole("region", { name: "Study arm results" });
  let completed;
  for (const { code, assignedArm } of assigned.participants) {
    await records.getByRole("button", { name: `Record implementation for ${code}` }).click();
    const implementation = records.getByRole("group", { name: `Implementation for ${code}` });
    const missedPractice = code === firstIntervention;
    await implementation.getByRole("combobox", { name: "Delivered arm" }).selectOption(missedPractice ? "none" : assignedArm);
    await implementation.getByLabel("Implementer").fill(implementer);
    await save(implementation, "Save implementation", "Simulated lesson log",
      missedPractice ? "The participant missed the assigned guided lesson." : "Delivered the assigned ten-minute lesson.");
    if (code === "S01") await post(recordsPath, { studyId, action: "score", participantCode: code, scorer: implementer,
      blindedToAssignment: true, observedValue: "positive" }, 422);
    await records.getByRole("button", { name: `Record outcome for ${code}` }).click();
    const scoring = records.getByRole("group", { name: `Independent outcome for ${code}` });
    await scoring.getByRole("combobox", { name: "Scored outcome" }).selectOption(code === firstComparison ? "negative" : "positive");
    await scoring.getByLabel("Independent scorer").fill(scorer);
    await scoring.getByRole("checkbox", { name: "Scorer was blinded to assignment" }).check();
    completed = await save(scoring, "Save independent outcome", "Simulated blind scoring sheet", "Applied the frozen number-line answer key.");
  }
  expect(completed.study).toEqual(frozen.study);
  expect(completed.participants.every(({ outcome }) => outcome.scorer === scorer && outcome.blindedToAssignment)).toBe(true);
  expect(completed.evaluation.complete).toBe(true);
  expect(completed.evaluation.observedRiskDifference).toBe(0.5);
  await expect(report.getByRole("row", { name: "Comparison 30% 2 2 2 1/2 (50%) +20 pp" })).toBeVisible();
  await expect(report.getByRole("row", { name: "Intervention 70% 2 1 2 2/2 (100%) +30 pp" })).toBeVisible();

  const revised = await publish(2, "Revised fraction transfer intervention model", 0.5);
  expect(revised.snapshotSha256).not.toBe(parent.snapshotSha256);
  await page.getByRole("link", { name: "Scientific releases" }).click();
  const current = page.getByRole("region", { name: "Release 2 · Revised fraction transfer intervention model" });
  await current.getByRole("link", { name: "Intervention studies" }).click();
  await page.getByRole("region", { name: "Frozen studies" }).getByRole("link", { name: `${title} · Release 1` }).click();
  await expect(frozenProtocol.getByRole("link", { name: "Release 1 · Fraction transfer intervention model" })).toBeVisible();
  await expect(report.getByRole("row", { name: "Intervention 70% 2 1 2 2/2 (100%) +30 pp" })).toBeVisible();
  const replayUrl = new URL(await page.getByRole("link", { name: "Replay JSON" }).getAttribute("href"), origin).href;
  const replayResponse = await page.request.get(replayUrl);
  expect(replayResponse.status()).toBe(200);
  const replay = await replayResponse.json();
  expect(replay).toEqual(completed);
  expect(replay.evaluation.replayedForecast).toEqual(frozen.study.forecast);
  expect(replay.evaluation.matchesFrozenForecast).toBe(true);

  const deviation = review.getByRole("group", { name: `Deviation for ${firstIntervention}` });
  await expect(deviation.getByText("Assigned Intervention · Delivered Neither arm")).toBeVisible();
  await expect(deviation.getByText("The participant missed the assigned guided lesson.")).toBeVisible();
  const notes = "Keep this participant in the intervention arm for the assigned-arm contrast. The positive score cannot establish that the missed lesson helped.";
  const deviationAssessments = [{ participantCode: firstIntervention, notes }];
  await post(reviewPath, { ...reviewInput, deviationAssessments: [] }, 422);
  await post(reviewPath, { ...reviewInput, armAssessments: armAssessments.slice(1), deviationAssessments }, 422);
  for (const assessment of armAssessments) {
    const label = assessment.arm === "comparison" ? "Comparison evidence" : "Intervention evidence";
    const group = review.getByRole("group", { name: label });
    await group.getByText("Scoring records").click();
    await expect(group.getByText(new RegExp(`${scorer} · Blinded to assignment`))).toHaveCount(2);
    await group.getByRole("combobox", { name: "Evidence quality" }).selectOption(assessment.quality);
    await group.getByLabel("Evidence assessment").fill(assessment.notes);
  }
  await deviation.getByLabel("Deviation assessment").fill(notes);
  await review.getByLabel("Findings from the arm forecasts").fill(findings);
  await review.getByLabel("Proposal title").fill(proposalTitle);
  await review.getByLabel("Proposed model change").fill(proposalChange);
  const reviewSource = "Fraction mastery simulated study review";
  const reviewRationale = "Explain the forecast differences and the missed lesson before a successor is considered.";
  await review.getByLabel("Review source").fill(reviewSource);
  await review.getByLabel("Review rationale").fill(reviewRationale);
  await review.getByLabel("Editor token").fill(token);
  const [reviewResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === reviewPath),
    review.getByRole("button", { name: "Save study research review" }).click(),
  ]);
  expect(reviewResponse.status()).toBe(201);
  const saved = (await reviewResponse.json()).review;
  expect(saved).toEqual({
    studyId, armAssessments, deviationAssessments, findings,
    proposal: { parentReleaseId: parent.id, title: proposalTitle, change: proposalChange },
    provenance: { author: expect.any(String), createdAt: expect.any(String), source: reviewSource, rationale: reviewRationale },
  });
  await expect(review.getByRole("status")).toHaveText("Study research review recorded.");
  await post(reviewPath, { ...reviewInput, deviationAssessments }, 409);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(review.getByText(findings, { exact: true })).toBeVisible();
  await expect(review.getByText(notes, { exact: true })).toBeVisible();
  for (const assessment of armAssessments) await expect(review.getByText(assessment.notes, { exact: true })).toBeVisible();
  await expect(review.getByText(proposalTitle, { exact: true })).toBeVisible();
  await expect(review.getByRole("link", { name: "Release 1 · Fraction transfer intervention model" }))
    .toHaveAttribute("href", `/api/knowledge/releases/${parent.id}`);
  const reviewedReplay = await page.request.get(replayUrl);
  expect(reviewedReplay.status()).toBe(200);
  expect(await reviewedReplay.json()).toEqual({ ...completed, review: saved });

  await review.getByRole("link", { name: "Open successor workspace" }).click();
  const editor = page.getByRole("region", { name: "Author study successor" });
  await expect(editor.getByText("Pinned parent · Release 1 · Fraction transfer intervention model")).toBeVisible();
  await expect(editor.getByLabel("Release title")).toHaveValue(proposalTitle);
  await editor.getByLabel("Receipt variable name").fill("Guided lesson receipt");
  await editor.getByLabel("Receipt definition").fill("The participant received the guided number-line lesson.");
  await editor.getByLabel("Receipt probability in the comparison arm").fill("0.1");
  await editor.getByLabel("Receipt probability in the intervention arm").fill("0.8");
  await expect(editor.getByLabel("Active outcome probability without receipt")).toHaveValue("0.25");
  await expect(editor.getByLabel("Active outcome probability with receipt")).toHaveValue("0.75");
  await editor.getByLabel("Source").fill("Fraction mastery simulated study review");
  await editor.getByLabel("Rationale").fill("Use illustrative receipt probabilities to separate assignment from delivered practice.");
  await editor.getByLabel("Editor token").fill(token);
  const [publishResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === successorPath),
    editor.getByRole("button", { name: "Publish study successor" }).click(),
  ]);
  expect(publishResponse.status()).toBe(201);
  const published = await publishResponse.json();
  expect(published.successor.version).toBe(3);
  expect(published.successor.previousReleaseId).toBe(revised.id);
  const { entities, binaryFactorGraph } = published.successor.snapshot;
  const receipt = entities.find(({ definition }) => definition.label === "Guided lesson receipt");
  expect(receipt.kind).toBe("mechanism");
  expect(receipt.id).not.toBe(teaching.entityId);
  const [assignment, receiptGivenAssignment, outcomeGivenReceipt, scoring] = binaryFactorGraph.factors;
  expect(assignment).toEqual(parent.snapshot.binaryFactorGraph.factors[0]);
  expect(receiptGivenAssignment.scope.map(({ entityId }) => entityId)).toEqual([teaching.entityId, receipt.id]);
  expect(receiptGivenAssignment.weights[1]).toBe(0.1);
  expect(receiptGivenAssignment.weights[3]).toBe(0.8);
  expect(outcomeGivenReceipt.scope.map(({ entityId }) => entityId)).toEqual([receipt.id, transfer.entityId]);
  expect(outcomeGivenReceipt.weights).toEqual([0.75, 0.25, 0.25, 0.75]);
  expect(scoring).toEqual(parent.snapshot.binaryFactorGraph.factors[2]);
  expect(published.comparison.parent).toEqual(frozen.study.forecast);
  // P(positive | assignment) = P(positive | no receipt) + P(receipt | assignment) × (0.70 - 0.30).
  expect(published.comparison.successor.positiveProbability.comparison).toBeCloseTo(0.30 + 0.1 * 0.40, 12);
  expect(published.comparison.successor.positiveProbability.intervention).toBeCloseTo(0.30 + 0.8 * 0.40, 12);
  const forecasts = page.getByRole("region", { name: "Pinned parent and successor forecasts" });
  await expect(forecasts.getByRole("row", { name: "Comparison 30% 34% +4 pp" })).toBeVisible();
  await expect(forecasts.getByRole("row", { name: "Intervention 70% 62% -8 pp" })).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(forecasts.getByRole("row", { name: "Comparison 30% 34% +4 pp" })).toBeVisible();
  const forecastResponse = await page.request.get(new URL(await page.getByRole("link", { name: "Arm forecast JSON" }).getAttribute("href"), origin).href);
  expect(forecastResponse.status()).toBe(200);
  const replayedForecast = await forecastResponse.json();
  expect(replayedForecast.parent.id).toBe(parent.id);
  expect(replayedForecast.comparison).toEqual(published.comparison);
  const originalStudy = await page.request.get(replayUrl);
  expect(await originalStudy.json()).toEqual({ ...completed, review: saved });

  await page.getByRole("link", { name: "Start fresh comparison study" }).click();
  const freshSetup = page.getByRole("region", { name: "Freeze a comparison study" });
  await expect(freshSetup.getByText("Pinned parent · Release 1 · Fraction transfer intervention model")).toBeVisible();
  const freshTitle = "Fraction mastery fresh lesson-receipt comparison";
  await freshSetup.getByLabel("Study title").fill(freshTitle);
  const samplingRationale = "Treat the two simulated assignment pairs as independent, exchangeable replicates with a shared outcome pattern within each pair.";
  await freshSetup.getByLabel("Paired Brier sampling rationale").fill(samplingRationale);
  await freshSetup.getByLabel("Source", { exact: true }).fill("Fresh simulated fraction-mastery protocol");
  await freshSetup.getByLabel("Protocol rationale").fill("Compare the pinned releases on a new balanced cohort.");
  await freshSetup.getByLabel("Editor token").fill(token);
  const [freshResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === studyPath),
    freshSetup.getByRole("button", { name: "Freeze protocol and forecasts" }).click(),
  ]);
  expect(freshResponse.status()).toBe(201);
  const fresh = await freshResponse.json();
  expect(fresh.study.id).not.toBe(studyId);
  expect(fresh.study.protocol).toEqual({ ...frozen.study.protocol, brierPairSamplingRationale: samplingRationale });
  expect(fresh.study.operationalizationId).toBe(assessment.id);
  expect(fresh.study.releaseId).toBe(published.successor.id);
  expect(fresh.study.forecast).toEqual(published.comparison.successor);
  expect(fresh.comparison.parentReleaseId).toBe(parent.id);
  expect(fresh.comparison.parentForecast).toEqual(published.comparison.parent);
  expect(fresh.comparison.receiptForecast).toEqual({ comparison: 0.1, intervention: 0.8 });
  expect(fresh.participants).toEqual([]);
  const freshResults = page.getByRole("region", { name: "Comparison study arm results" });
  const studyDecision = page.getByRole("region", { name: "Study comparison decision" });
  await expect(freshResults.getByRole("row", { name: "Comparison 30% 34% Pending (0/0 scored) 10% Pending" })).toBeVisible();
  await expect(studyDecision).toHaveCount(0);
  await post(decisionPath, { studyId: fresh.study.id, decision: "adopt-successor" }, 422);
  await post(decisionPath, { studyId, decision: "adopt-successor" }, 422);
  await records.getByRole("button", { name: "Generate simulated assignment" }).click();
  const freshAssigned = await save(records.getByRole("group", { name: "Simulated assignment" }), "Record assignment",
    "Fresh simulated enrollment", "Assign a new balanced cohort.");
  await post(recordsPath, { studyId: fresh.study.id, action: "implement", participantCode: "S01",
    deliveredArm: "comparison", implementer }, 422);
  const recipients = ["comparison", "intervention"].map((arm) => freshAssigned.participants.find(({ assignedArm }) => assignedArm === arm).code);
  let freshCompleted;
  for (const { code, assignedArm } of freshAssigned.participants) {
    const received = recipients.includes(code);
    await records.getByRole("button", { name: `Record implementation for ${code}` }).click();
    const implementation = records.getByRole("group", { name: `Implementation for ${code}` });
    await implementation.getByRole("combobox", { name: "Delivered arm" })
      .selectOption(received ? "intervention" : assignedArm === "comparison" ? "comparison" : "none");
    await implementation.getByRole("combobox", { name: "Received the lesson" }).selectOption(received ? "yes" : "no");
    await implementation.getByLabel("Implementer").fill(implementer);
    await save(implementation, "Save implementation", "Fresh simulated lesson log",
      received ? "Recorded receipt of guided practice." : "Recorded absence of guided practice.");
    await records.getByRole("button", { name: `Record outcome for ${code}` }).click();
    const scoring = records.getByRole("group", { name: `Independent outcome for ${code}` });
    await scoring.getByRole("combobox", { name: "Scored outcome" }).selectOption(received ? "positive" : "negative");
    await scoring.getByLabel("Independent scorer").fill(scorer);
    await scoring.getByRole("checkbox", { name: "Scorer was blinded to assignment" }).check();
    freshCompleted = await save(scoring, "Save independent outcome", "Fresh blinded score sheet", "Scored using the frozen answer key.");
  }
  expect(freshCompleted.participants.every(({ code, implementation, outcome }) =>
    implementation.lessonReceived === recipients.includes(code) && outcome.blindedToAssignment)).toBe(true);
  expect(freshCompleted.comparison.brier.parent).toBeCloseTo(0.29, 12);
  expect(freshCompleted.comparison.brier.successor).toBeCloseTo(0.27, 12);
  const { pairedBrier, uncertaintyReport } = freshCompleted.comparison;
  expect(pairedBrier).toMatchObject({ pairCount: 2, method: "balanced-pair-mean-standard-error-v1" });
  expect(pairedBrier.difference).toBeCloseTo(0.02, 12);
  // With both first-pair outcomes positive and both second-pair outcomes negative,
  // the two mean loss differences from the frozen forecasts are 0 and 0.04.
  expect(pairedBrier.standardError).toBeCloseTo(0.02, 12);
  expect(uncertaintyReport.target).toBe("paired-brier-score-difference");
  expect(uncertaintyReport.components.evaluationSampling.status).toBe("quantified");
  expect(uncertaintyReport.components.evaluationSampling.quantities[0].value).toBeCloseTo(0.0004, 12);
  expect(uncertaintyReport.components.measurement.status).toBe("unavailable");
  await expect(freshResults.getByRole("row", { name: "Comparison 30% 34% 1/2 (50%) 10% 1/2 recorded" })).toBeVisible();
  await expect(freshResults.getByRole("row", { name: "Intervention 70% 62% 1/2 (50%) 80% 1/2 recorded" })).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Both pinned releases reproduce the frozen forecasts.")).toBeVisible();
  await expect(page.getByText(/Parent 0\.290 · Successor 0\.270/)).toBeVisible();
  const freshReplay = await page.request.get(new URL(await page.getByRole("link", { name: "Replay JSON" }).getAttribute("href"), origin).href);
  await expect(page.getByText(/Paired standard error 0\.02 across 2 assignment pairs/)).toBeVisible();
  await page.getByText("Metric scope, validation, and uncertainty", { exact: true }).click();
  await expect(page.getByText(/Variance 0\.0004/)).toBeVisible();
  expect(await freshReplay.json()).toEqual(freshCompleted);
  async function replayScores(data, status = 200) {
    const response = await request.post(new URL(comparisonReplayPath, origin).href, { data });
    expect(response.status(), await response.text()).toBe(status);
    return response.json();
  }
  const inputs = freshCompleted.comparison.comparisonInputs;
  const { uncertaintyVersion, ...legacyMetricInputs } = inputs;
  expect(uncertaintyVersion).toBe(1);
  const { metricContext, ...legacyInputs } = legacyMetricInputs;
  expect(legacyInputs).toEqual({
    kind: "binary-intervention-comparison", version: 1, artifactId: fresh.study.id,
    scoring: "binary-brier-by-assigned-arm-v1",
    releases: [parent, published.successor].map(({ id, snapshotSha256 }) => ({ id, snapshotSha256 })),
  });
  expect(metricContext).toMatchObject({
    version: 1,
    scope: { cohort: { studyId: fresh.study.id, operationalizationId: fresh.study.operationalizationId, participantCount: 4,
      arms: [{ arm: "comparison", assigned: 2, scored: 2 }, { arm: "intervention", assigned: 2, scored: 2 }] } },
    validation: { procedure: "paired-frozen-forecasts-on-completed-cohort-v1", analysis: "by-assigned-arm" },
    metrics: {
      meanBrierScore: { target: expect.stringContaining("assigned arm"),
        method: { id: "binary-brier-by-assigned-arm-v1", version: 1 } },
      pairedBrierDifference: { target: expect.stringContaining("first listed release minus that of the second release"),
        method: { id: "first-minus-second-mean-brier-score", version: 1 } },
    },
  });
  await expect(page.getByText("Paired brier difference", { exact: true })).toBeVisible();
  const scores = inputs.releases.map((release, index) => ({
    release, brier: index === 0 ? freshCompleted.comparison.brier.parent : freshCompleted.comparison.brier.successor,
  }));
  const replayedComparison = { inputs, scores, pairedBrier, uncertaintyReport };
  expect(await replayScores(inputs)).toEqual(replayedComparison);
  expect(await replayScores(legacyMetricInputs)).toEqual({ inputs: legacyMetricInputs, scores });
  const meanOnlyInputs = structuredClone(legacyMetricInputs);
  delete meanOnlyInputs.metricContext.metrics.pairedBrierDifference;
  expect(await replayScores(meanOnlyInputs)).toEqual({ inputs: meanOnlyInputs, scores });
  const meanOnlyWithUncertainty = { ...meanOnlyInputs, uncertaintyVersion };
  expect(await replayScores(meanOnlyWithUncertainty)).toEqual({ ...replayedComparison, inputs: meanOnlyWithUncertainty });
  expect(await replayScores(legacyInputs)).toEqual({ inputs: legacyInputs, scores });
  await replayScores({ ...inputs, uncertaintyVersion: 2 }, 422);
  const changed = structuredClone(inputs);
  changed.metricContext.scope.cohort.participantCount++;
  await replayScores(changed, 422);
  const changedMethod = structuredClone(inputs);
  changedMethod.metricContext.metrics.pairedBrierDifference.method.id = "second-minus-first-mean-brier-score";
  await replayScores(changedMethod, 422);
  await replayScores({ ...inputs, artifactId: studyId }, 422);
  const decision = studyDecision.getByRole("combobox", { name: "Decision", exact: true });
  for (const label of ["Adopt successor", "Retain pinned parent", "Request more evidence"]) {
    await expect(decision.getByRole("option", { name: label, exact: true })).toHaveCount(1);
  }
  const decisionSource = "Fraction mastery fresh comparison review";
  const decisionRationale = "Request a larger independently scored cohort. Both arms scored 50% across four simulated participants.";
  await decision.selectOption("request-more-evidence");
  await studyDecision.getByLabel("Decision source").fill(decisionSource);
  await studyDecision.getByLabel("Decision rationale").fill(decisionRationale);
  await studyDecision.getByLabel("Editor token").fill(token);
  const [decisionResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === decisionPath),
    studyDecision.getByRole("button", { name: "Save study decision" }).click(),
  ]);
  expect(decisionResponse.status()).toBe(201);
  const savedDecision = (await decisionResponse.json()).decision;
  expect(savedDecision).toEqual({
    studyId: fresh.study.id, decision: "request-more-evidence", successorReleaseId: published.successor.id,
    parentReleaseId: parent.id, selectedReleaseId: null,
    provenance: { author: expect.any(String), createdAt: expect.any(String), source: decisionSource, rationale: decisionRationale },
  });
  await expect(studyDecision.getByRole("status")).toHaveText("Study comparison decision recorded.");
  await post(decisionPath, { studyId: fresh.study.id, decision: "adopt-successor" }, 409);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(studyDecision.getByRole("heading", { name: "Request more evidence" })).toBeVisible();
  await expect(studyDecision.getByText(decisionRationale)).toBeVisible();
  await studyDecision.getByText("Decision provenance", { exact: true }).click();
  await expect(studyDecision.getByText(decisionSource, { exact: false })).toBeVisible();
  const decidedReplay = await page.request.get(freshReplay.url());
  expect(await decidedReplay.json()).toEqual({
    ...freshCompleted, comparison: { ...freshCompleted.comparison, decision: savedDecision },
  });
  await studyDecision.getByRole("link", { name: "Start requested study" }).click();
  const requestedSetup = page.getByRole("region", { name: "Freeze the requested study" });
  await expect(requestedSetup.getByLabel("Planned simulated participants")).toHaveValue("8");
  await expect(page.getByText(decisionRationale, { exact: true })).toBeVisible();
  const requestedTitle = "Fraction mastery larger independently scored cohort";
  const requestedInput = { requestedByStudyId: fresh.study.id, title: requestedTitle, participantCount: 8 };
  await post(studyPath, { ...requestedInput, participantCount: 4 }, 422);
  await post(studyPath, { ...requestedInput, requestedByStudyId: studyId }, 422);
  await requestedSetup.getByLabel("Study title").fill(requestedTitle);
  await requestedSetup.getByLabel("Source", { exact: true }).fill("Requested simulated cohort");
  await requestedSetup.getByLabel("Protocol rationale").fill("Evaluate both frozen models on eight new participants.");
  await requestedSetup.getByLabel("Editor token").fill(token);
  const [requestedResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === studyPath),
    requestedSetup.getByRole("button", { name: "Freeze protocol and forecasts" }).click(),
  ]);
  expect(requestedResponse.status()).toBe(201);
  const requested = await requestedResponse.json();
  expect(requested.study.id).not.toBe(fresh.study.id);
  expect(requested.study.releaseId).toBe(fresh.study.releaseId);
  expect(requested.study.forecast).toEqual(fresh.study.forecast);
  expect(requested.study.protocol).toEqual(frozen.study.protocol);
  expect(requested.comparison.parentReleaseId).toBe(fresh.comparison.parentReleaseId);
  expect(requested.comparison.parentForecast).toEqual(fresh.comparison.parentForecast);
  expect(requested.comparison.receiptForecast).toEqual(fresh.comparison.receiptForecast);
  expect(requested.comparison.previousDecision).toEqual(savedDecision);
  expect(requested.participants).toEqual([]);
  await post(studyPath, requestedInput, 409);

  const largerStudyId = requested.study.id;
  const largerAssigned = await post(recordsPath, { studyId: largerStudyId, action: "assign" });
  for (const arm of ["comparison", "intervention"]) {
    const group = largerAssigned.participants.filter(({ assignedArm }) => assignedArm === arm);
    expect(group).toHaveLength(4);
    for (const [index, { code }] of group.entries()) {
      const received = arm === "comparison" ? index === 0 : index < 3;
      const positive = arm === "comparison" ? index === 2 : index !== 2;
      await post(recordsPath, { studyId: largerStudyId, action: "implement", participantCode: code,
        deliveredArm: received ? "intervention" : arm === "comparison" ? "comparison" : "none",
        implementer, lessonReceived: received });
      await post(recordsPath, { studyId: largerStudyId, action: "score", participantCode: code, scorer: "Independent follow-up assessor",
        blindedToAssignment: true, observedValue: positive ? "positive" : "negative" });
    }
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(freshResults.getByRole("row", { name: "Comparison 30% 34% 1/4 (25%) 10% 1/4 recorded" })).toBeVisible();
  await expect(freshResults.getByRole("row", { name: "Intervention 70% 62% 3/4 (75%) 80% 3/4 recorded" })).toBeVisible();
  await expect(page.getByText(/Parent 0\.190 · Successor 0\.200/)).toBeVisible();
  const revisit = page.getByRole("region", { name: "Revisit study comparison decision" });
  await expect(revisit.getByText(decisionRationale)).toBeVisible();
  await revisit.getByRole("combobox", { name: "Decision", exact: true }).selectOption("retain-parent");
  const revisedDecision = "Retain the pinned parent. Its Brier score was 0.190 against the successor’s 0.200 on the larger simulated cohort.";
  await revisit.getByLabel("Decision rationale").fill(revisedDecision);
  await revisit.getByLabel("Decision source").fill("Requested cohort review");
  await revisit.getByLabel("Editor token").fill(token);
  await revisit.getByRole("button", { name: "Save study decision" }).click();
  await expect(revisit.getByRole("heading", { name: "Retain pinned parent" })).toBeVisible();
  await revisit.getByRole("link", { name: "Open previous decision" }).click();
  await expect(studyDecision.getByRole("heading", { name: "Request more evidence" })).toBeVisible();
  await expect(studyDecision.getByText(decisionRationale)).toBeVisible();
  await studyDecision.getByRole("link", { name: "Open requested study" }).click();
  await expect(revisit.getByText(revisedDecision)).toBeVisible();
  const requestedReplay = await page.request.get(new URL(await page.getByRole("link", { name: "Replay JSON" }).getAttribute("href"), origin).href);
  const replayedRequest = await requestedReplay.json();
  await expect(page.getByText(/Paired standard error unavailable/)).toBeVisible();
  expect(replayedRequest.comparison.pairedBrier.standardError).toBeUndefined();
  expect(replayedRequest.comparison.uncertaintyReport.components.evaluationSampling).toMatchObject({
    status: "unavailable", reason: expect.stringContaining("supplies no rationale"),
  });
  expect(replayedRequest.comparison.decision.selectedReleaseId).toBe(parent.id);
  expect(replayedRequest.comparison.requestedByStudyId).toBe(fresh.study.id);
  expect(replayedRequest.comparison.previousDecision).toEqual(savedDecision);
  expect(await (await page.request.get(replayUrl)).json()).toEqual({ ...completed, review: saved });

  const activationPath = "/api/knowledge/releases/activate";
  await post(activationPath, { interventionStudyId: fresh.study.id }, 422);
  await expect(revisit.getByRole("link", { name: "Apply in Scientific releases" })).toBeVisible();
  await revisit.getByRole("link", { name: "Apply in Scientific releases" }).click();
  const publications = page.getByRole("region", { name: "Published releases" });
  const active = publications.getByRole("status").filter({ hasText: "Active release" });
  await expect(active.getByText("Release 2 · Revised fraction transfer intervention model", { exact: true })).toBeVisible();
  const apply = publications.getByRole("region", { name: "Retain pinned parent" });
  await expect(apply.getByText(revisedDecision)).toBeVisible();
  await apply.getByLabel("Editor token").fill(token);
  const [activationResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === activationPath),
    apply.getByRole("button", { name: "Apply saved decision" }).click(),
  ]);
  expect(activationResponse.status()).toBe(201);
  const activated = await activationResponse.json();
  expect(activated.active).toEqual({ releaseId: parent.id, decisionEvidenceId: null, interventionStudyId: largerStudyId });
  expect(activated.activations[0]).toMatchObject({ ...activated.active, decision: "retain-parent" });
  await expect(apply.getByRole("status")).toHaveText("Decision applied.");
  await page.goto(scientificReleases.href, { waitUntil: "domcontentloaded" });
  const activeTitle = "Release 1 · Fraction transfer intervention model";
  await expect(active.getByText(activeTitle, { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: activeTitle })).toBeVisible();
  const history = page.getByRole("region", { name: "Active release history" });
  await history.getByRole("row", { name: /^Retain parent Release 1/ }).getByRole("link", { name: "View supporting run" }).click();
  await expect(revisit.getByText(revisedDecision)).toBeVisible();
  expect((await (await page.request.get(requestedReplay.url())).json()).study.forecast).toEqual(requested.study.forecast);

  await revisit.getByRole("link", { name: "Apply in Scientific releases" }).click();
  await publications.getByRole("button", { name: /Release 2 · Revised fraction transfer intervention model/ }).click();
  await current.getByRole("link", { name: "Start a study with Release 2" }).click();
  await expect(setup.getByText("Release 2 · Revised fraction transfer intervention model", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Scientific releases" }).click();
  await publications.getByRole("button", { name: /Release 2 · Revised fraction transfer intervention model/ }).click();
  await current.getByRole("link", { name: "Intervention studies", exact: true }).click();
  await expect(setup.getByText(activeTitle, { exact: true })).toBeVisible();
  const newTitle = "Fresh fraction-mastery study on the retained parent";
  const newStudy = await freezeStandardStudy(newTitle);
  expect(newStudy.study.id).not.toBe(studyId);
  expect(newStudy.study.releaseId).toBe(parent.id);
  expect(newStudy.study.forecast).toEqual(frozen.study.forecast);
  await expect(page.getByRole("heading", { name: newTitle })).toBeVisible();
  await expect(frozenProtocol.getByRole("link", { name: activeTitle })).toBeVisible();

  const later = await publish(published.successor.frameworkRevision, "Later fraction-transfer release", 0.9);
  expect(later.previousReleaseId).toBe(published.successor.id);
  expect(await replayScores(inputs)).toEqual(replayedComparison);
  const reversed = { ...inputs, releases: [...inputs.releases].reverse() };
  expect(await replayScores(reversed)).toEqual({ inputs: reversed, scores: [...scores].reverse(),
    pairedBrier: { ...pairedBrier, difference: -pairedBrier.difference }, uncertaintyReport });
  await replayScores({ ...inputs, releases: [inputs.releases[0], { id: later.id, snapshotSha256: later.snapshotSha256 }] }, 422);

  for (const participantCount of [2, 4]) {
    const uniformlyScored = await post(studyPath, { comparisonSourceStudyId: studyId,
      title: `Uniformly scored cohort with ${participantCount} participants`, participantCount,
      brierPairSamplingRationale: "Simulated assignment pairs are treated as independent and exchangeable." });
    const uniformStudyId = uniformlyScored.study.id;
    const assigned = await post(recordsPath, { studyId: uniformStudyId, action: "assign" });
    let uniformResult;
    for (const { code, assignedArm } of assigned.participants) {
      await post(recordsPath, { studyId: uniformStudyId, action: "implement", participantCode: code,
        deliveredArm: assignedArm, implementer, lessonReceived: assignedArm === "intervention" });
      uniformResult = await post(recordsPath, { studyId: uniformStudyId, action: "score", participantCode: code,
        scorer, blindedToAssignment: true, observedValue: "positive" });
    }
    const component = uniformResult.comparison.uncertaintyReport.components.evaluationSampling;
    if (participantCount === 2) {
      expect(component).toMatchObject({ status: "unavailable", reason: expect.stringContaining("At least two") });
      expect(uniformResult.comparison.pairedBrier.standardError).toBeUndefined();
    } else {
      expect(component.status).toBe("quantified");
      expect(component.quantities[0].value).toBe(0);
      expect(uniformResult.comparison.pairedBrier.standardError).toBe(0);
    }
  }
});
