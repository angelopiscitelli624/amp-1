import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const questionSlug = "massachusetts-adu-rent-burden";
const evaluationSlug = "massachusetts-adu-2025-replay";
const studySlug = "2025-retrospective-replay";

async function request(path, query, body, allowMissing = false) {
  const url = new URL(`/api/knowledge/${path}`, base);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "Massachusetts ADU retrospective policy replay",
        rationale: "Record the research question and study design with the original replay's model and evidence pins.",
        ...body,
      }),
    }),
  });
  if (allowMissing && response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const evaluation = await request("structural-intervention-evaluations", { slug: evaluationSlug }, undefined, true);
if (!evaluation) {
  throw new Error("Publish the Massachusetts ADU replay with scripts/evaluate-massachusetts-adu.mjs first.");
}

const existing = await request("research", { question: questionSlug }, undefined, true);
if (!existing?.studies.some(({ slug }) => slug === studySlug)) {
  const { anchorEvidence, outcome, forecasts, design, limitations } = evaluation.snapshot;
  const target = { ...outcome.target, kind: "observed_variable" };
  const question = existing?.question ?? await request("research", null, {
    kind: "question", domainId: outcome.domainId, slug: questionSlug,
    question: "How did Massachusetts renter cost burden change in the first year of ADU reform, and how did that change compare with the housing models’ forecasts?",
    scope: "Compare the 2024 and 2025 statewide ACS rent-burden estimates and replay the two models under the published ADU supply scenario.",
  });

  const hypotheses = await Promise.all([
    {
      slug: "statewide-decline",
      label: "Statewide rent burden declined",
      prediction: "The 2025 statewide ACS rent-burden estimate is lower than the comparable 2024 estimate.",
      falsificationCriterion: "The 2025 estimate is equal to or higher than the 2024 estimate.",
    },
    {
      slug: "supply-led-forecast-error",
      label: "Smaller supply-led forecast error",
      prediction: "The supply-led scenario forecast is closer to the 2025 statewide ACS estimate than the financing-led scenario forecast.",
      falsificationCriterion: "The supply-led forecast's absolute error is equal to or greater than the financing-led forecast's absolute error.",
    },
  ].map(async ({ slug, label, prediction, falsificationCriterion }) => {
    return existing?.hypotheses.find((hypothesis) => hypothesis.slug === slug) ?? request("research", null, {
      kind: "hypothesis", questionId: question.id, slug,
      newDefinition: {
        label, description: "A retrospective hypothesis about the statewide observation and published replay.",
        hypothesis: { target, prediction, falsificationCriterion },
      },
    });
  }));

  const releases = forecasts.map(({ release: { id, snapshotSha256 } }) => ({ id, snapshotSha256 }));
  const operationalizations = (await Promise.all(releases.map(async ({ id }) => {
    const { snapshot } = await request(`releases/${id}`);
    const measurements = snapshot.gaussianMeasurements ?? (snapshot.gaussianMeasurement ? [snapshot.gaussianMeasurement] : []);
    return measurements.map((_, index) => ({ kind: "released-gaussian", releaseId: id, index: index + 1 }));
  }))).flat();
  const baselineLabels = {
    "rent-burden-30-plus": "2024 ACS Massachusetts rent burden",
    "recent-housing-stock-share": "2024 ACS Massachusetts recent housing stock",
    "annual-30-year-rate": "2024 Freddie Mac 30-year mortgage rate",
  };
  const evidence = [
    ...anchorEvidence.map(({ id, observation }) => ({
      id, kind: "dataset-derived-observation", role: "baseline",
      label: baselineLabels[observation.transformationSlug] ?? observation.transformationSlug,
    })),
    { id: outcome.id, kind: "dataset-derived-observation", role: "outcome", label: "2025 ACS Massachusetts rent burden" },
  ];

  await request("research", null, {
    kind: "study", questionId: question.id, slug: studySlug, title: "2025 Massachusetts ADU retrospective replay",
    timing: "retrospective", design, limitations,
    population: {
      description: "Renter-occupied units with a computed ratio of gross rent to household income.",
      geography: "Statewide Massachusetts ACS outcome, including Boston. The policy applies in Massachusetts municipalities covered by the Zoning Act.",
      period: "2024 annual baseline and 2025 annual outcome",
    },
    evidenceCollection: "Use the original pinned ACS and mortgage-rate baseline records and the held-out 2025 ACS rent-burden record.",
    analysisPlan: "Compare the 2024 and 2025 statewide estimates. Compare both replay forecasts against the same 2025 outcome using absolute error and inspect their predictive intervals. Interpret the comparison as predictive performance under an assumed supply change.",
    hypotheses: hypotheses.map(({ id }) => ({ id })), releases, operationalizations, evidence, evaluationId: evaluation.id,
  });
}

console.log(new URL(`/research?question=${questionSlug}`, base).href);
