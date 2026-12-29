import { randomUUID } from "node:crypto";

const fluencyPeriod = { start: "2025-10-06", end: "2025-10-12" };
const transferPeriod = { start: "2025-11-03", end: "2025-11-09" };
export const fractionCohorts = [
  { code: "classroom-a", fluency: 2, transfer: 1 },
  { code: "classroom-b", fluency: -1, transfer: -0.5 },
];
const pin = ({ id, snapshotSha256 }) => ({ id, snapshotSha256 });

export function fractionMeasurementReviewInput(release, record) {
  const { measurementModel } = release.snapshot.gaussianMeasurements.find((channel) =>
    channel.observationTarget.entityId === record.target.entityId && channel.contextRowKey === record.observation.rowKey);
  return {
    release: pin(release), measurementModel: { id: measurementModel.id, revision: measurementModel.revision },
    intendedUse: { slug: `synthetic-fraction-${record.transformation.slug}`, quantity: record.transformation.label,
      unit: record.observation.unit, population: "Simulated grade 4 classroom cohorts", geography: "Fictional district",
      referencePeriod: record.observation.coverage.referencePeriod },
    proxyEvidenceIds: [record.id],
    findings: ["construct", "population", "geography", "temporal", "criterion"].map((dimension) => ({
      dimension, status: "insufficient-evidence", rationale: "Synthetic evidence exercises the channel binding.",
      sources: [{ label: "Fraction transfer fixture", url: record.dataset.sourceUrl }],
    })),
    conclusion: "This synthetic review records channel and evidence provenance.",
  };
}

export async function prepareFractionTransferFixture(write, evaluationCohorts = fractionCohorts, timing) {
  const domain = await write("domains", { slug: `fraction-transfer-${randomUUID()}`, name: "Fraction equivalence transfer fixture" });
  const framework = await write("frameworks", { domainId: domain.id, slug: "fraction-transfer", name: "Fraction equivalence transfer" });
  const scope = { domain: domain.slug, framework: framework.slug };
  async function define(entityKind, label) {
    const { entityId, definitionId, revision } = await write("definitions", {
      domainId: domain.id, entityKind, label, description: label,
    });
    return { entityId, definitionId, revision };
  }
  const problem = await define("problem", "Predict fraction equivalence across novel representations");
  const population = await define("population", "Simulated grade 4 classroom cohorts in one district");
  const fluency = await define("observed_variable", "Early procedural fluency index");
  const transfer = await define("observed_variable", "Later fraction equivalence transfer index");
  const cohortStates = await Promise.all(fractionCohorts.map(async ({ code }) => ({
    fluency: await define("construct", `Early fluency state for ${code}`),
    transfer: await define("construct", `Later transfer state for ${code}`),
  })));
  const claim = await write("claims", { domainId: domain.id, status: "hypothesized",
    proposition: "Earlier procedural fluency is predictive of later fraction equivalence transfer.",
    scope: "Synthetic classroom cohorts.", participants: [{ entityId: problem.entityId, role: "problem" }] });
  const seal = (expectedRevision) => write("membership", { frameworkId: framework.id, expectedRevision,
    definitions: [problem, population, fluency, transfer, ...cohortStates.flatMap(Object.values)]
      .map((definition) => ({ ...definition, role: "adopts" })),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] });
  await seal(1);

  const channels = [
    { key: "fluency", target: fluency, period: fluencyPeriod, variance: 1, label: "Early fluency" },
    { key: "transfer", target: transfer, period: transferPeriod, variance: 0.5, label: "Independent transfer" },
  ];
  function coverage(cohort, referencePeriod) {
    return { population, geography: { namespace: "synthetic-classroom", code: cohort.code },
      temporalResolution: "weekly", referencePeriod };
  }
  async function prepareEvidence({ key, target, label, period }) {
    const dataset = await write("datasets", {
      domain: domain.slug, slug: key, label, sourceAdapter: "survey-jsonl-v1",
      sourceText: fractionCohorts.map((cohort) => JSON.stringify([cohort.code, cohort[key]])).join("\n") + "\n",
      metadata: {
        sourceUrl: `https://example.org/amp-fixtures/fraction-transfer/${key}`, sourceRelease: "Synthetic fraction transfer v1",
        sourceSelection: "One synthetic cohort score per classroom on a distinct assessment form.",
        collectionPeriod: `${period.start} through ${period.end} (simulated)`, samplingMethod: "Fixed synthetic cohort values.",
        population: "Simulated grade 4 cohorts", geographicScope: "One fictional district",
        limitations: "Engineering fixture with illustrative calibration and no participant data.", missingness: "No missing responses.",
        keyColumn: "classroom", columns: [{ key, label, unit: "index", coding: "Centered cohort score" }], missingTokens: [],
        observationCoverage: fractionCohorts.map((cohort) => ({ rowKey: cohort.code, transformationSlug: key,
          coverage: coverage(cohort, period), collectionPeriod: period })),
      },
      transformations: [{ kind: "identity", version: 1, slug: key, label, rationale: "Retain the centered index.", column: key }],
    });
    const { records } = await write("dataset-evidence", { target, datasetId: dataset.datasetId,
      datasetVersion: dataset.version, rowKeys: fractionCohorts.map(({ code }) => code), transformationSlug: key });
    return fractionCohorts.map(({ code }) => records.find(({ observation }) => observation.rowKey === code));
  }
  function prepareMeasurements({ key, target, label, period, variance }) {
    return Promise.all(fractionCohorts.map(async (cohort, index) => {
      const { id, revision } = await write("measurement-models", { ...scope, revision: 2, label: `${label} · ${cohort.code}`,
        specification: { kind: "linear-gaussian", version: 1, channel: {
          target: cohortStates[index][key], observationTarget: target, targetReferencePeriod: period,
          contextRowKey: cohort.code, targetCoverage: coverage(cohort, period), unit: "index", intercept: 0, loading: 1,
          variance, assumptions: "Illustrative fixed independent Gaussian cohort measurement error." } } });
      return { id, revision };
    }));
  }
  const [fluencyChannel, transferChannel] = channels;
  const training = await prepareEvidence(fluencyChannel);
  const measurementModels = (await Promise.all(channels.map(prepareMeasurements))).flat();

  async function prepareModel(revision, coefficient, title) {
    const equations = fractionCohorts.flatMap((cohort, index) => channels.map(({ key, period }) => {
      const { referencePeriod, ...contractScope } = coverage(cohort, period);
      const states = cohortStates[index];
      return { variable: states[key], intercept: 0, referencePeriod, contract: { ...contractScope, unit: "index" },
        noiseVariance: key === "fluency" ? 2 : 2 - coefficient ** 2 * 2,
        parents: key === "transfer" && coefficient !== 0 ?
          [{ entityId: states.fluency.entityId, referencePeriod: fluencyPeriod, coefficient }] : [] };
    }));
    const model = await write("structural-models", { ...scope, revision, label: title, specification: {
      kind: "linear-gaussian", assumptions: "Centered states with a shared marginal transfer variance of two and fixed independent disturbances.",
      timeIndexed: true, dynamics: "lagged", population, equations,
    } });
    return { id: model.id, revision: model.revision };
  }
  const baselineTitle = "Task-specific fraction fluency baseline";
  const candidateTitle = "Shared fraction proficiency candidate";
  const trainingEvidenceIds = training.map(({ id }) => id);
  const holdoutRegistration = {
    forecastCutoff: fluencyPeriod.end,
    timing: timing ?? {
      studyTimeZone: "America/New_York",
      fitting: [{ studyKey: "synthetic-development", availableDate: fluencyPeriod.start }],
      evaluation: evaluationCohorts.map(({ code }) => ({
        studyKey: code, baselineDate: fluencyPeriod.end, predictorsAvailableDate: fluencyPeriod.end, delayedDate: transferPeriod.start,
      })),
    },
    outcomes: evaluationCohorts.map((cohort) => ({ rowKey: cohort.code, coverage: coverage(cohort, transferPeriod) })),
  };
  const baselineModel = await prepareModel(2, 0, baselineTitle);
  const frozenBaseline = await write("releases", { ...scope, revision: 2, title: `Pre-outcome ${baselineTitle}`,
    structuralModel: baselineModel, structuralEvidenceIds: trainingEvidenceIds, measurementModels, holdoutRegistration });
  await seal(2);
  const candidateModel = await prepareModel(3, 0.5, candidateTitle);
  const frozenCandidate = await write("releases", { ...scope, revision: 3, title: `Pre-outcome ${candidateTitle}`,
    structuralModel: candidateModel, structuralEvidenceIds: trainingEvidenceIds, measurementModels, holdoutRegistration });

  const holdout = await prepareEvidence(transferChannel);
  const holdoutEvidenceIds = evaluationCohorts.map(({ code }) => holdout.find(({ observation }) => observation.rowKey === code).id);
  const structuralEvidenceIds = [...trainingEvidenceIds, ...holdoutEvidenceIds];
  function publishEvaluation(revision, structuralModel, title, overrides = {}) {
    return write("releases", { ...scope, revision, title, structuralModel, structuralEvidenceIds, measurementModels, ...overrides });
  }
  await seal(3);
  const baseline = await publishEvaluation(4, baselineModel, baselineTitle);
  await seal(4);
  const candidate = await publishEvaluation(5, candidateModel, candidateTitle);
  const availabilityRationale = "Use only fluency collected by the cutoff, fixed coefficients and prespecified preprocessing.";
  const plan = { forecastCutoff: fluencyPeriod.end, holdoutEvidenceIds,
    numerator: { release: pin(candidate), preOutcomeRelease: pin(frozenCandidate), trainingEvidenceIds, availabilityRationale },
    denominator: { release: pin(baseline), preOutcomeRelease: pin(frozenBaseline), trainingEvidenceIds, availabilityRationale } };

  async function publish(revision, coefficient, title) {
    return publishEvaluation(revision, await prepareModel(revision, coefficient, title), title);
  }
  return { domain, scope, transfer, training, holdout, baseline, candidate, frozenBaseline, frozenCandidate,
    baselineModel, candidateModel, measurementModels, plan, seal, publish, publishEvaluation };
}

export async function prepareFractionTransferStudy(write, evaluationCohorts, timing) {
  const fixture = await prepareFractionTransferFixture(write, evaluationCohorts, timing);
  const { domain, transfer, baseline, candidate, training, holdout } = fixture;
  const question = await write("research", { kind: "question", domainId: domain.id, slug: domain.slug,
    question: "Does early procedural fluency improve forecasts of later fraction-equivalence transfer?",
    scope: "Synthetic grade 4 classroom cohorts." });
  const hypothesis = await write("research", { kind: "hypothesis", questionId: question.id, slug: "shared-proficiency",
    newDefinition: { label: "Shared fraction proficiency", description: "Fluency informs future transfer predictions.",
      hypothesis: { target: { kind: "observed_variable", ...transfer },
        prediction: "The shared-proficiency release has the higher paired log predictive density.",
        falsificationCriterion: "Its paired score advantage is zero or negative." } } });
  const evidence = [...training, ...holdout].map(({ id, transformation }) => ({
    id, kind: "dataset-derived-observation", role: transformation.slug === "transfer" ? "outcome" : "baseline",
    label: transformation.label,
  }));
  const study = await write("research", { kind: "study", questionId: question.id, slug: "fixture-protocol",
    title: "Synthetic fraction equivalence transfer", timing: "retrospective",
    design: "Matched later transfer holdout under two fixed synthetic Gaussian models with equal marginal transfer priors.",
    population: { description: "Two simulated grade 4 classrooms", geography: "Fictional district", period: "October–November 2025" },
    evidenceCollection: "Distinct earlier fluency and later transfer assessment extracts.",
    analysisPlan: "Sum paired log predictive densities and request independent evidence before considering adoption.",
    limitations: "Fixed synthetic scores and illustrative measurement variance. The contrast neither validates the instrument nor estimates an instructional effect.",
    hypotheses: [{ id: hypothesis.id }], releases: [pin(candidate), pin(baseline)], operationalizations: [], evidence });

  function findingInput(saved, measurementReviews = []) {
    return { kind: "finding", studyId: study.id, hypothesisId: hypothesis.id, slug: "fraction-transfer-score",
      direction: "consistent",
      result: `The candidate's summed log predictive density was ${saved.snapshot.comparison.difference.toFixed(3)} higher across two synthetic classrooms.`,
      interpretation: "The result verifies paired predictive scoring. The parameters and classroom scores were constructed for the fixture.",
      evaluation: { kind: "held-out-comparison", id: saved.id,
        ...(measurementReviews.length && { measurementValidations: measurementReviews.map(({ id, version }) => ({ id, version })) }) },
      evidence: evidence.map(({ id, kind }) => ({ id, kind })) };
  }

  function reviewInput(findingId) {
    return { kind: "review", slug: domain.slug, findingId, hypothesisId: hypothesis.id, parent: pin(baseline),
      proposal: "Review the predictive value of the fluency link.", evidenceNeeded: "An authorized independent assessment with validated forms." };
  }

  function decisionInput(reviewId, evaluationId) {
    return { kind: "decision", reviewId, decision: "request-more-evidence", candidate: pin(candidate), evaluationId };
  }

  return { ...fixture, question, findingInput, reviewInput, decisionInput };
}
