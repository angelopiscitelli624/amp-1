import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const questionSlug = "massachusetts-adu-rent-burden";
const hypothesisSlug = "lower-comparison-adjusted-rent-burden";
const research = "/api/knowledge/research";
const findingsPath = `${research}/findings`;
const source = "Published Massachusetts ADU retrospective comparisons";

async function request(path, body) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source, ...body }),
    }),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const detail = await request(`${research}?question=${questionSlug}`);
const basis = detail.studies.find(({ slug }) => slug === "2025-retrospective-replay");
if (!basis) throw new Error("Register the Massachusetts ADU replay with scripts/register-massachusetts-adu-research.mjs first.");

const analyses = [
  {
    slug: "massachusetts-adu-2025-comparison",
    method: "annual-rent-burden-difference-in-differences-v1",
    title: "Equal-weight difference-in-differences",
    design: "Compare the 2024-to-2025 change in Massachusetts with the equal-weight change in New Jersey and Pennsylvania.",
    limitations: "State-specific shocks and pre-policy trends can affect the contrast. The approximate ACS sampling interval excludes uncertainty about the comparison benchmark.",
    positive: true,
  },
  {
    slug: "massachusetts-adu-2025-synthetic-control",
    method: "annual-rent-burden-synthetic-control-v1",
    title: "Standard synthetic control",
    design: "Fit nonnegative donor weights to the pre-policy Massachusetts rent-burden series, then subtract the synthetic share from the held-out 2025 Massachusetts estimate.",
    limitations: "The fitted synthetic control puts all weight on New Jersey. The conditional ACS sampling interval excludes uncertainty about the fitted weights and counterfactual.",
    positive: false,
  },
];

const comparisons = await Promise.all(analyses.map(async (analysis) => {
  const record = await request(`/api/knowledge/structural-intervention-comparisons?slug=${analysis.slug}`);
  const { snapshot } = record;
  if (record.evaluationId !== basis.evaluationId || snapshot.method !== analysis.method ||
      snapshot.panel.at(-1).treated.evidence.id !== basis.evidence.find(({ role }) => role === "outcome")?.id ||
      !(analysis.positive ? snapshot.estimate > 0 : snapshot.estimate < 0) ||
      !(snapshot.samplingInterval95.lower <= 0 && snapshot.samplingInterval95.upper >= 0)) {
    throw new Error(`The archived comparison does not match this demonstration: ${analysis.slug}`);
  }
  return { analysis, record };
}));

const hypothesis = detail.hypotheses.find(({ slug }) => slug === hypothesisSlug) ?? await request(research, {
  kind: "hypothesis", questionId: detail.question.id, slug: hypothesisSlug,
  newDefinition: {
    label: "Lower comparison-adjusted Massachusetts rent burden",
    description: "A directional prediction for the 2025 statewide outcome relative to each study's comparison benchmark.",
    hypothesis: {
      target: { kind: "observed_variable", ...comparisons[0].record.snapshot.panel.at(-1).treated.evidence.target },
      prediction: "The 2025 Massachusetts rent-burden estimate is below its comparison-based benchmark.",
      falsificationCriterion: "A nonnegative comparison-adjusted point estimate runs against the predicted direction. Interpret its uncertainty separately.",
    },
  },
  rationale: "Use a shared directional prediction to compare the two archived methods.",
});

const findings = await Promise.all(comparisons.map(async ({ analysis, record }) => {
  const { snapshot } = record;
  const donorNames = snapshot.controls.map(({ label }) => label);
  const evidence = snapshot.panel.flatMap(({ year, treated, controls }, index) => [
    { id: treated.evidence.id, kind: treated.evidence.kind, role: index === snapshot.panel.length - 1 ? "outcome" : "baseline",
      label: `${year} Massachusetts rent burden` },
    ...controls.map(({ evidence }, donor) => ({
      id: evidence.id, kind: evidence.kind, role: "context", label: `${year} ${donorNames[donor]} rent burden`,
    })),
  ]);
  const study = detail.studies.find(({ slug }) => slug === analysis.slug) ?? await request(research, {
    kind: "study", questionId: detail.question.id, slug: analysis.slug, title: analysis.title, timing: "retrospective",
    design: analysis.design,
    population: {
      description: "Renter-occupied housing units with a computed gross rent-to-household income ratio in the ACS B25070 universe.",
      geography: `Massachusetts statewide, including Boston. Comparison states: ${donorNames.join(", ")}.`,
      period: `Annual ACS estimates for ${snapshot.panel.map(({ year }) => year).join(", ")}.`,
    },
    evidenceCollection: "Use the exact Massachusetts and comparator ACS observations from the archived study panel.",
    analysisPlan: snapshot.estimationAssumptions,
    limitations: `${analysis.limitations} Statewide 2025 coverage includes Boston and January before the reform took effect.`,
    hypotheses: [{ id: hypothesis.id }],
    releases: snapshot.forecasts.map(({ release: { id, snapshotSha256 } }) => ({ id, snapshotSha256 })),
    operationalizations: [], evidence,
    rationale: "Register the published retrospective analysis with its original donor panel and methods.",
  });
  return detail.findings.find(({ studyId, hypothesisId, slug }) =>
    studyId === study.id && hypothesisId === hypothesis.id && slug === "2025-comparison") ?? request(findingsPath, {
    kind: "finding", studyId: study.id, hypothesisId: hypothesis.id, slug: "2025-comparison",
    direction: analysis.positive ? "inconsistent" : "consistent",
    result: `The comparison-adjusted point estimate is ${analysis.positive ? "above" : "below"} zero.`,
    interpretation: "The approximate 95% ACS sampling interval includes zero. The direction of the policy effect remains uncertain.",
    evidence: evidence.map(({ kind, id }) => ({ kind, id })), comparisonId: record.id,
    rationale: "Record the direction and uncertainty of the archived point estimate against the shared prediction.",
  });
}));

const disagreement = detail.disagreements.find(({ firstFindingId, secondFindingId }) =>
  findings.every(({ id }) => id === firstFindingId || id === secondFindingId)) ?? await request(findingsPath, {
  kind: "disagreement", hypothesisId: hypothesis.id, firstFindingId: findings[0].id, secondFindingId: findings[1].id,
  summary: "The two studies report opposite directions for the comparison-adjusted 2025 Massachusetts outcome. Both approximate sampling intervals include zero.",
  rationale: "Record the directional disagreement between methods that share the same Massachusetts outcome.",
});

for (const { slug, explanation } of [
  {
    slug: "comparison-construction",
    explanation: "The methods build different benchmarks. Difference-in-differences uses changes in two equally weighted states, while synthetic control uses pre-policy levels and places all fitted weight on New Jersey. The archived synthetic-control sensitivity check reverses the point-estimate sign when New Jersey is omitted, which suggests that donor choice can help explain the disagreement.",
  },
  {
    slug: "sampling-imprecision",
    explanation: "The sign difference may reflect sampling variation. Both approximate ACS intervals span zero, and the intervals capture sampling uncertainty under the respective comparison assumptions. Statewide coverage and a single post-policy year further limit interpretation of either direction.",
  },
]) {
  if (detail.disagreementExplanations.some((entry) => entry.disagreementId === disagreement.id && entry.slug === slug)) continue;
  await request(findingsPath, { kind: "explanation", disagreementId: disagreement.id, slug, explanation,
    rationale: "Preserve a possible explanation for the disagreement between the two published analyses." });
}

console.log(new URL(`/research?question=${questionSlug}#disagreement-${disagreement.id}`, base).href);
