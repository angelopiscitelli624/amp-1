import "server-only";

import { randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { forecastIntervention, studyArms, studyModel, type StudyArm } from "./binary-intervention-model";
import { archivedComparisonKind, orderedArchivedModels, recordArchivedComparisonInputs, replayMetricContext } from "./comparison-inputs";
import { comparisonMetric, comparisonMetricContext, recordMetricContext } from "./comparison-metrics";
import { comparisonUncertainty, comparisonUncertaintyInput, hasRecordedUncertainty,
  type ComparisonUncertainty } from "./comparison-uncertainty";
import type { Provenance } from "./graph-types";
import { releasePin } from "./release-types";
import { getRelease } from "./releases";
import type { Provenance as WriteProvenance } from "./write-handler";
import { choice, KnowledgeWriteError, list, revision, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Forecast = ReturnType<typeof forecastIntervention>;
type Protocol = {
  comparison: string;
  intervention: string;
  assessmentPlan: string;
  causalAssumptions: string;
  allocation: "simulated-balanced-pairs";
  analysis: "by-assigned-arm";
  brierPairSamplingRationale?: string;
};
type Study = {
  id: string;
  releaseId: string;
  operationalizationId: string;
  title: string;
  participantCount: number;
  protocol: Protocol;
  forecast: Forecast;
  provenance: Provenance;
};
type Participant = {
  code: string;
  assignedArm: StudyArm;
  assignment: Provenance;
  implementation: ({ deliveredArm: StudyArm | "none"; implementer: string; lessonReceived: boolean | null } & Provenance) | null;
  outcome: ({ observedValue: "positive" | "negative"; scorer: string; blindedToAssignment: boolean } & Provenance) | null;
};
type ComparisonPin = {
  sourceStudyId: string;
  parentReleaseId: string;
  parentForecast: Forecast;
  receiptForecast: Record<StudyArm, number>;
  requestedByStudyId: string | null;
  requestedStudyId: string | null;
};
export const interventionStudyParticipantLimit = 32;
const comparisonDecisions = ["adopt-successor", "retain-parent", "request-more-evidence"] as const;
const interventionScoring = "binary-brier-by-assigned-arm-v1";
const brierPairMethod = "balanced-pair-mean-standard-error-v1";
type PairedBrier = { difference: number } & (
  { pairCount?: undefined; method?: undefined; standardError?: undefined } |
  { pairCount: number; method: typeof brierPairMethod; standardError: number }
);

function brierLoss(forecast: Forecast, participant: Participant) {
  const observed = participant.outcome?.observedValue === "positive" ? 1 : 0;
  return (forecast.positiveProbability[participant.assignedArm] - observed) ** 2;
}

function pairedBrierUncertainty(study: Study, participants: Participant[], parent: Forecast, difference: number, verified: boolean):
  { pairedBrier: PairedBrier; uncertaintyReport: ComparisonUncertainty } {
  const report = (evaluationSampling: NonNullable<ComparisonUncertainty["components"]["evaluationSampling"]>) =>
    comparisonUncertainty("paired-brier-score-difference", {
      evaluationSampling,
      dataSource: { status: "unavailable", reason: "The simulated cohort does not quantify population sampling or coverage uncertainty." },
    });
  const unavailable = (reason: string) => ({
    pairedBrier: { difference },
    uncertaintyReport: report({ status: "unavailable", reason }),
  });
  if (!verified) return unavailable("Both frozen forecasts and the receipt model must be verified.");
  if (study.protocol.allocation !== "simulated-balanced-pairs" || study.protocol.analysis !== "by-assigned-arm") {
    return unavailable("The recorded study design does not use balanced assignment pairs scored by assigned arm.");
  }
  if (!study.protocol.brierPairSamplingRationale?.trim()) {
    return unavailable("The frozen protocol supplies no rationale for treating the assignment pairs as independent and exchangeable.");
  }
  const pairCount = participants.length / 2;
  if (pairCount < 2) return unavailable("At least two complete assignment pairs are required for a standard error.");

  // The immutable assignment draw numbers identify the blocks as S01–S02, S03–S04, and so on.
  const pairMeans: number[] = [];
  for (let i = 0; i < participants.length; i += 2) {
    const [first, second] = participants.slice(i, i + 2);
    const code = (index: number) => `S${String(index + 1).padStart(2, "0")}`;
    if (first?.code !== code(i) || second?.code !== code(i + 1) || first.assignedArm === second.assignedArm ||
        !first.outcome?.blindedToAssignment || !second.outcome?.blindedToAssignment) {
      return unavailable("The recorded assignments do not identify complete balanced pairs with blinded outcomes.");
    }
    pairMeans.push(((brierLoss(parent, first) - brierLoss(study.forecast, first)) +
      (brierLoss(parent, second) - brierLoss(study.forecast, second))) / 2);
  }
  const centered = pairMeans.map((mean) => mean - pairMeans[0]);
  const mean = centered.reduce((sum, value) => sum + value / pairCount, 0);
  const standardError = Math.hypot(...centered.map((value) => value - mean)) / Math.sqrt(pairCount * (pairCount - 1));
  const variance = standardError ** 2;
  if (!Number.isFinite(variance) || (variance === 0 && standardError !== 0)) {
    return unavailable("The paired Brier variance is outside the supported numeric range.");
  }
  return {
    pairedBrier: { difference, pairCount, method: brierPairMethod, standardError },
    uncertaintyReport: report({
      status: "quantified", basis: "approximate-under-model",
      rationale: "Sampling variation of the mean paired loss difference across independent, exchangeable simulated assignment pairs, conditional on the frozen forecasts and balanced arm allocation.",
      quantities: [
        { kind: "variance", value: variance, unit: "(Brier-score units)²" },
        { kind: "record-reference", pointer: "/pairedBrier/standardError", representation: "paired Brier standard error" },
      ],
    }),
  };
}
export type InterventionComparisonDecision = {
  studyId: string;
  decision: typeof comparisonDecisions[number];
  successorReleaseId: string;
  parentReleaseId: string;
  selectedReleaseId: string | null;
  provenance: Provenance;
};

export async function getComparisonDecision(client: Reader, studyId: string) {
  const { rows } = await client.query<InterventionComparisonDecision>(
    `select d.study_id as "studyId", d.decision,
       successor.release_id as "successorReleaseId", parent.release_id as "parentReleaseId",
       case d.decision when 'adopt-successor' then successor.release_id when 'retain-parent' then parent.release_id end as "selectedReleaseId",
       jsonb_build_object('author', d.author, 'source', d.source, 'rationale', d.rationale, 'createdAt', d.recorded_at) as provenance
     from scientific_knowledge.binary_intervention_decisions d
     join scientific_knowledge.binary_intervention_comparisons c on c.study_id = d.study_id
     join scientific_knowledge.binary_intervention_studies successor on successor.id = c.study_id
     join scientific_knowledge.binary_intervention_studies parent on parent.id = c.source_study_id
     where d.study_id = $1`, [studyId],
  );
  return rows[0] ?? null;
}

async function getComparisonPin(client: Reader, studyId: string) {
  const { rows } = await client.query<ComparisonPin>(
    `select c.source_study_id as "sourceStudyId", s.release_id as "parentReleaseId",
       c.parent_forecast as "parentForecast", c.receipt_forecast as "receiptForecast",
       c.requested_by_study_id as "requestedByStudyId", followup.study_id as "requestedStudyId"
     from scientific_knowledge.binary_intervention_comparisons c
     join scientific_knowledge.binary_intervention_studies s on s.id = c.source_study_id
     left join scientific_knowledge.binary_intervention_comparisons followup on followup.requested_by_study_id = c.study_id
     where c.study_id = $1`, [studyId],
  );
  return rows[0] ?? null;
}

function sameForecast(frozen: Forecast, replayed: Forecast) {
  return frozen.method.kind === replayed.method.kind && frozen.method.version === replayed.method.version &&
    frozen.releaseSha256 === replayed.releaseSha256 &&
    studyArms.every((arm) => replayed.positiveProbability[arm] === frozen.positiveProbability[arm]) &&
    replayed.riskDifference === frozen.riskDifference;
}
const evidenceQuality = ["strong", "limited", "insufficient"] as const;
export type InterventionStudyReview = {
  studyId: string;
  armAssessments: { arm: StudyArm; quality: typeof evidenceQuality[number]; notes: string }[];
  deviationAssessments: { participantCode: string; notes: string }[];
  findings: string;
  proposal: { parentReleaseId: string; title: string; change: string };
  provenance: Provenance;
};

async function getStudy(client: Reader, id: string) {
  const { rows } = await client.query<Study>(
    `select id, release_id as "releaseId", operationalization_id as "operationalizationId", title,
       participant_count as "participantCount", protocol, forecast,
       jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance
     from scientific_knowledge.binary_intervention_studies where id = $1`, [id],
  );
  if (!rows[0]) throw new KnowledgeWriteError(404, "Intervention study was not found.");
  return rows[0];
}

export async function listInterventionStudies(client: Reader, frameworkId: string) {
  const { rows } = await client.query<{ id: string; title: string; releaseVersion: number }>(
    `select s.id, s.title, r.version as "releaseVersion"
     from scientific_knowledge.binary_intervention_studies s
     join scientific_knowledge.releases r on r.id = s.release_id
     where r.framework_id = $1 order by s.recorded_at desc, s.id`, [frameworkId],
  );
  return rows;
}

async function getInterventionStudyReview(client: Reader, id: string) {
  const { rows } = await client.query<InterventionStudyReview>(
    `select r.study_id as "studyId", r.arm_assessments as "armAssessments", r.deviation_assessments as "deviationAssessments",
       r.findings, jsonb_build_object('parentReleaseId', s.release_id, 'title', r.proposal_title, 'change', r.proposal_change) as proposal,
       jsonb_build_object('author', r.author, 'source', r.source, 'rationale', r.rationale, 'createdAt', r.recorded_at) as provenance
     from scientific_knowledge.binary_intervention_reviews r
     join scientific_knowledge.binary_intervention_studies s on s.id = r.study_id where r.study_id = $1`, [id],
  );
  return rows[0] ?? null;
}

export async function readInterventionStudy(client: Reader, id: string) {
  const study = await getStudy(client, id);
  const [release, { rows: participants }, comparisonPin] = await Promise.all([
    getRelease(client, study.releaseId),
    client.query<Participant>(
      `select a.participant_code as code, a.arm as "assignedArm",
         jsonb_build_object('author', a.author, 'source', a.source, 'rationale', a.rationale, 'createdAt', a.recorded_at) as assignment,
         case when i.participant_code is not null then jsonb_build_object('deliveredArm', i.delivered_arm, 'implementer', i.implementer,
           'lessonReceived', i.lesson_received, 'author', i.author, 'source', i.source, 'rationale', i.rationale, 'createdAt', i.recorded_at) end as implementation,
         case when o.participant_code is not null then jsonb_build_object('observedValue', o.observed_value, 'scorer', o.scorer,
           'blindedToAssignment', o.blinded_to_assignment,
           'author', o.author, 'source', o.source, 'rationale', o.rationale, 'createdAt', o.recorded_at) end as outcome
       from scientific_knowledge.binary_intervention_assignments a
       left join scientific_knowledge.binary_intervention_implementations i using (study_id, participant_code)
       left join scientific_knowledge.binary_intervention_outcomes o using (study_id, participant_code)
       where a.study_id = $1 order by a.participant_code`, [id],
    ),
    getComparisonPin(client, id),
  ]);
  if (study.forecast.method.kind !== "binary-randomized-root" || study.forecast.method.version !== 1) {
    throw new KnowledgeWriteError(422, "This study uses an unsupported forecasting method.");
  }
  const replayed = forecastIntervention(release, study.operationalizationId);
  const successorReplayMatches = sameForecast(study.forecast, replayed);
  const complete = participants.length === study.participantCount && participants.every(({ outcome }) => outcome !== null);
  const review = complete ? await getInterventionStudyReview(client, id) : null;
  const arms = studyArms.map((arm) => {
    const assigned = participants.filter(({ assignedArm }) => assignedArm === arm);
    const scored = assigned.filter(({ outcome }) => outcome !== null);
    const positive = scored.filter(({ outcome }) => outcome?.observedValue === "positive").length;
    const observedPositiveRate = complete ? positive / assigned.length : null;
    return {
      arm, assigned: assigned.length, implementationRecords: assigned.filter(({ implementation }) => implementation !== null).length,
      deliveredAsAssigned: assigned.filter(({ implementation }) => implementation?.deliveredArm === arm).length,
      scored: scored.length, positive, observedPositiveRate,
      observedMinusForecast: observedPositiveRate === null ? null : observedPositiveRate - study.forecast.positiveProbability[arm],
    };
  });
  const model = studyModel(release)!;
  const outcome = model.outcomes.find(({ operationalization }) => operationalization.id === study.operationalizationId)!;
  let comparison = null;
  if (comparisonPin) {
    const parent = await getRelease(client, comparisonPin.parentReleaseId);
    const parentReplay = forecastIntervention(parent, study.operationalizationId);
    const receipt = model.receipt?.conditional.weights;
    const parentReplayMatches = sameForecast(comparisonPin.parentForecast, parentReplay);
    const receiptReplayMatches = receipt?.[1] === comparisonPin.receiptForecast.comparison &&
      receipt?.[3] === comparisonPin.receiptForecast.intervention;
    const verified = parentReplayMatches && receiptReplayMatches && successorReplayMatches;
    const meanBrier = (forecast: Forecast) =>
      participants.reduce((sum, participant) => sum + brierLoss(forecast, participant), 0) / participants.length;
    const brier = complete ? { parent: meanBrier(comparisonPin.parentForecast), successor: meanBrier(study.forecast) } : null;
    const paired = brier && pairedBrierUncertainty(study, participants, comparisonPin.parentForecast, brier.parent - brier.successor, verified);
    comparison = {
      ...comparisonPin,
      canExpandCohort: study.participantCount < interventionStudyParticipantLimit,
      parent: { ...releasePin(parent), title: parent.title, version: parent.version },
      parentReplayMatches,
      receiptReplayMatches,
      arms: arms.map((arm) => ({
        ...arm,
        receiptRecorded: participants.filter(({ assignedArm, implementation }) => assignedArm === arm.arm &&
          typeof implementation?.lessonReceived === "boolean").length,
        received: participants.filter(({ assignedArm, implementation }) => assignedArm === arm.arm &&
          implementation?.lessonReceived === true).length,
      })),
      brier,
      pairedBrier: paired?.pairedBrier,
      uncertaintyReport: paired?.uncertaintyReport,
      comparisonInputs: complete && verified
        ? recordMetricContext(
          { ...recordArchivedComparisonInputs(archivedComparisonKind.binaryIntervention, study.id, interventionScoring, [parent, release]),
            ...comparisonUncertaintyInput },
          comparisonMetricContext({
            cohort: { studyId: study.id, sourceStudyId: comparisonPin.sourceStudyId, operationalizationId: study.operationalizationId,
              participantCount: study.participantCount, arms: arms.map(({ arm, assigned, scored }) => ({ arm, assigned, scored })) },
          }, {
            procedure: "paired-frozen-forecasts-on-completed-cohort-v1",
            assignment: study.protocol.allocation,
            analysis: study.protocol.analysis,
            evidenceRole: "same-blinded-outcomes-for-both-releases",
            eligibility: "complete-assigned-cohort-with-verified-frozen-forecasts-and-receipt-model",
            weighting: "equal-per-participant",
          }, {
            meanBrierScore: comparisonMetric(
              "Mean squared error of the forecast probability of a positive outcome against the observed binary response for each participant’s assigned arm.",
              interventionScoring),
            pairedBrierDifference: comparisonMetric(
              "Mean Brier score of the first listed release minus that of the second release, with both forecasts scored on the same participants by assigned arm.",
              "first-minus-second-mean-brier-score"),
          }),
        )
        : null,
      decision: complete ? await getComparisonDecision(client, id) : null,
      previousDecision: comparisonPin.requestedByStudyId ? await getComparisonDecision(client, comparisonPin.requestedByStudyId) : null,
    };
  }
  const matchesFrozenForecast = successorReplayMatches &&
    (!comparison || (comparison.parentReplayMatches && comparison.receiptReplayMatches));
  return {
    study,
    release: { id: release.id, version: release.version, title: release.title, snapshotSha256: release.snapshotSha256,
      domain: release.snapshot.domain.slug, framework: release.snapshot.framework.slug },
    outcome: outcome.operationalization,
    participants,
    review,
    comparison,
    evaluation: {
      complete, arms,
      deviations: participants.flatMap(({ code, assignedArm, implementation }) =>
        implementation && implementation.deliveredArm !== assignedArm ? [{ code, assignedArm, implementation }] : []),
      observedRiskDifference: complete ? arms[1].observedPositiveRate! - arms[0].observedPositiveRate! : null,
      replayedForecast: replayed,
      matchesFrozenForecast,
      canDecide: Boolean(comparison && complete && matchesFrozenForecast &&
        comparison.arms.every(({ assigned, receiptRecorded }) => assigned === receiptRecorded)),
    },
  };
}

export async function replayInterventionComparison(client: Reader, input: Record<string, unknown>) {
  const report = hasRecordedUncertainty(input);
  const { release, comparison } = await readInterventionStudy(client, uuid(input, "artifactId"));
  if (!comparison?.comparisonInputs || !comparison.brier) {
    throw new KnowledgeWriteError(422, "Replay requires a completed comparison study with verified frozen forecasts.");
  }
  const scores = orderedArchivedModels(input, interventionScoring, [
    { release: releasePin(comparison.parent), brier: comparison.brier.parent },
    { release: releasePin(release), brier: comparison.brier.successor },
  ]);
  const { uncertaintyVersion, ...archivedInputs } = comparison.comparisonInputs;
  const context = archivedInputs.metricContext;
  // Older inputs recorded only the mean score definition. Accept that exact context as well.
  const legacyContext = context && { ...context, metrics: { meanBrierScore: context.metrics.meanBrierScore } };
  const metricContext = isDeepStrictEqual(input.metricContext, legacyContext) ? legacyContext : context;
  const inputs = replayMetricContext(input, {
    ...archivedInputs, metricContext, ...(report && { uncertaintyVersion }), releases: scores.map((score) => score.release),
  });
  return { inputs, scores, ...(report && {
    pairedBrier: { ...comparison.pairedBrier, difference: scores[0].brier - scores[1].brier },
    uncertaintyReport: comparison.uncertaintyReport,
  }) };
}

export async function loadRequestedInterventionStudy(client: Reader, id: string) {
  const data = await readInterventionStudy(client, id);
  if (!data.evaluation.canDecide || data.comparison?.decision?.decision !== "request-more-evidence") {
    throw new KnowledgeWriteError(422, "A saved request for more evidence is required.");
  }
  return { ...data, comparison: data.comparison, request: data.comparison.decision };
}

export async function recordInterventionComparisonDecision(client: PoolClient, input: Record<string, unknown>, provenance: WriteProvenance) {
  const studyId = uuid(input, "studyId");
  const decision = choice(input, "decision", comparisonDecisions);
  const { evaluation } = await readInterventionStudy(client, studyId);
  if (!evaluation.canDecide) {
    throw new KnowledgeWriteError(422, "A decision requires a completed comparison with recorded receipt and verified forecasts for both releases.");
  }
  const { rowCount } = await client.query(
    `insert into scientific_knowledge.binary_intervention_decisions (study_id, decision, author, source, rationale)
     values ($1, $2, $3, $4, $5) on conflict (study_id) do nothing`,
    [studyId, decision, provenance.author, provenance.source, provenance.rationale],
  );
  if (!rowCount) throw new KnowledgeWriteError(409, "A decision is already recorded for this comparison study.");
  return { decision: await getComparisonDecision(client, studyId) };
}

export async function recordInterventionStudyReview(client: PoolClient, input: Record<string, unknown>, provenance: WriteProvenance) {
  const studyId = uuid(input, "studyId");
  const armAssessments = list(input, "armAssessments", (entry) => ({
    arm: choice(entry, "arm", studyArms), quality: choice(entry, "quality", evidenceQuality), notes: string(entry, "notes"),
  }));
  const deviationAssessments = list(input, "deviationAssessments", (entry) => ({
    participantCode: string(entry, "participantCode", 3), notes: string(entry, "notes"),
  }));
  const findings = string(input, "findings");
  const title = string(input, "proposalTitle", 250);
  const change = string(input, "proposalChange");
  const { evaluation } = await readInterventionStudy(client, studyId);
  if (!evaluation.complete || !evaluation.matchesFrozenForecast) {
    throw new KnowledgeWriteError(422, "Research review requires a completed study with verified frozen forecasts.");
  }
  if (armAssessments.length !== studyArms.length || new Set(armAssessments.map(({ arm }) => arm)).size !== studyArms.length) {
    throw new KnowledgeWriteError(422, "Assess the evidence in each assigned arm exactly once.");
  }
  const unassessed = new Set(evaluation.deviations.map(({ code }) => code));
  if (!deviationAssessments.every(({ participantCode }) => unassessed.delete(participantCode)) || unassessed.size) {
    throw new KnowledgeWriteError(422, "Assess each recorded implementation deviation exactly once.");
  }
  const { rowCount } = await client.query(
    `insert into scientific_knowledge.binary_intervention_reviews
       (study_id, arm_assessments, deviation_assessments, findings, proposal_title, proposal_change, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (study_id) do nothing`,
    [studyId, JSON.stringify(armAssessments), JSON.stringify(deviationAssessments), findings, title, change,
      provenance.author, provenance.source, provenance.rationale],
  );
  if (!rowCount) throw new KnowledgeWriteError(409, "A research review is already recorded for this study.");
  return { review: await getInterventionStudyReview(client, studyId) };
}

export async function freezeInterventionStudy(client: PoolClient, input: Record<string, unknown>, provenance: WriteProvenance) {
  const requestedByStudyId = "requestedByStudyId" in input ? uuid(input, "requestedByStudyId") : undefined;
  const sourceStudyId = "comparisonSourceStudyId" in input ? uuid(input, "comparisonSourceStudyId") : undefined;
  if (requestedByStudyId && sourceStudyId) throw new KnowledgeWriteError(400, "Choose one study as the starting point.");
  const requested = requestedByStudyId ? await loadRequestedInterventionStudy(client, requestedByStudyId) : null;
  if (requested?.comparison.requestedStudyId) throw new KnowledgeWriteError(409, "A study is already linked to this request.");
  const source = requested?.study ?? (sourceStudyId ? await getStudy(client, sourceStudyId) : null);
  let releaseId: string;
  let comparisonPin: Pick<ComparisonPin, "sourceStudyId" | "parentForecast" | "receiptForecast"> | undefined;
  if (requested) {
    releaseId = requested.study.releaseId;
    comparisonPin = requested.comparison;
  } else if (source) {
    const { rows } = await client.query<{ releaseId: string }>(
      `select release_id as "releaseId" from scientific_knowledge.binary_intervention_successors where study_id = $1`, [source.id],
    );
    if (!rows[0]) throw new KnowledgeWriteError(422, "Publish the source study’s successor before starting a comparison.");
    releaseId = rows[0].releaseId;
  } else {
    releaseId = uuid(input, "releaseId");
  }
  const release = await getRelease(client, releaseId);
  const operationalizationId = source?.operationalizationId ?? uuid(input, "operationalizationId");
  const count = revision(input, "participantCount");
  if (count < 2 || count > interventionStudyParticipantLimit || count % 2 !== 0) {
    throw new KnowledgeWriteError(400, `Use an even simulated enrollment of 2 to ${interventionStudyParticipantLimit} participants.`);
  }
  if (requested && count <= requested.study.participantCount) {
    throw new KnowledgeWriteError(422, "The requested study needs a larger cohort than the previous study.");
  }
  const protocol: Protocol = source ? { ...source.protocol } : {
    comparison: string(input, "comparison"), intervention: string(input, "intervention"),
    assessmentPlan: string(input, "assessmentPlan"), causalAssumptions: string(input, "causalAssumptions"),
    allocation: "simulated-balanced-pairs", analysis: "by-assigned-arm",
  };
  delete protocol.brierPairSamplingRationale;
  if (input.brierPairSamplingRationale !== undefined) {
    if (!source) throw new KnowledgeWriteError(422, "A paired Brier sampling rationale requires a comparison study.");
    protocol.brierPairSamplingRationale = string(input, "brierPairSamplingRationale", 2000);
  }
  const forecast = requested?.study.forecast ?? forecastIntervention(release, operationalizationId);
  if (source && !requested) {
    const parent = await getRelease(client, source.releaseId);
    const receipt = studyModel(release)?.receipt?.conditional.weights;
    if (!receipt || !sameForecast(source.forecast, forecastIntervention(parent, operationalizationId))) {
      throw new KnowledgeWriteError(422, "The comparison requires a replayable parent forecast and a successor with a receipt mechanism.");
    }
    comparisonPin = { sourceStudyId: source.id, parentForecast: source.forecast,
      receiptForecast: { comparison: receipt[1], intervention: receipt[3] } };
  }
  const { rows } = await client.query<{ id: string }>(
    `insert into scientific_knowledge.binary_intervention_studies
       (release_id, operationalization_id, title, participant_count, protocol, forecast, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [release.id, operationalizationId, string(input, "title", 250), count, JSON.stringify(protocol), JSON.stringify(forecast),
      provenance.author, provenance.source, provenance.rationale],
  );
  if (comparisonPin) {
    await client.query(
      `insert into scientific_knowledge.binary_intervention_comparisons
         (study_id, source_study_id, parent_forecast, receipt_forecast, requested_by_study_id)
       values ($1, $2, $3, $4, $5)`,
      [rows[0].id, comparisonPin.sourceStudyId, JSON.stringify(comparisonPin.parentForecast), JSON.stringify(comparisonPin.receiptForecast),
        requestedByStudyId ?? null],
    );
  }
  return readInterventionStudy(client, rows[0].id);
}

async function assignParticipants(client: PoolClient, study: Study, provenance: WriteProvenance) {
  const arms: StudyArm[] = [];
  // Randomize order within each pair while keeping the completed cohort balanced.
  for (let index = 0; index < study.participantCount / 2; index += 1) {
    const first = randomInt(2);
    arms.push(studyArms[first], studyArms[1 - first]);
  }
  await client.query(
    `insert into scientific_knowledge.binary_intervention_assignments (study_id, participant_code, arm, author, source, rationale)
     select $1, 'S' || lpad(draw.number::text, 2, '0'), draw.arm, $3, $4, $5
     from unnest($2::text[]) with ordinality as draw(arm, number) order by draw.number`,
    [study.id, arms, provenance.author, provenance.source, provenance.rationale],
  );
}

export async function recordInterventionStudy(client: PoolClient, input: Record<string, unknown>, provenance: WriteProvenance) {
  const id = uuid(input, "studyId");
  const action = choice(input, "action", ["assign", "implement", "score"] as const);
  if (action === "assign") {
    await assignParticipants(client, await getStudy(client, id), provenance);
  } else {
    const code = string(input, "participantCode", 3);
    const { rows } = await client.query<{ implementer: string | null }>(
      `select i.implementer from scientific_knowledge.binary_intervention_assignments a
       left join scientific_knowledge.binary_intervention_implementations i using (study_id, participant_code)
       where a.study_id = $1 and a.participant_code = $2`, [id, code],
    );
    if (!rows[0]) throw new KnowledgeWriteError(422, "Record the participant’s assignment first.");
    const provenanceValues = [provenance.author, provenance.source, provenance.rationale];
    if (action === "implement") {
      const comparison = await getComparisonPin(client, id);
      if (comparison && typeof input.lessonReceived !== "boolean") {
        throw new KnowledgeWriteError(422, "Record whether the participant received the lesson.");
      }
      await client.query(
        `insert into scientific_knowledge.binary_intervention_implementations
           (study_id, participant_code, delivered_arm, implementer, author, source, rationale, lesson_received)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, code, choice(input, "deliveredArm", [...studyArms, "none"]), string(input, "implementer", 250), ...provenanceValues,
          comparison ? input.lessonReceived : null],
      );
    } else {
      const scorer = string(input, "scorer", 250);
      const implementer = rows[0].implementer;
      if (!implementer) throw new KnowledgeWriteError(422, "Record the participant’s implementation first.");
      if (input.blindedToAssignment !== true || scorer.toLowerCase() === implementer.toLowerCase()) {
        throw new KnowledgeWriteError(422, "The outcome requires a separate scorer blinded to assignment.");
      }
      await client.query(
        `insert into scientific_knowledge.binary_intervention_outcomes
           (study_id, participant_code, observed_value, scorer, blinded_to_assignment, author, source, rationale)
         values ($1, $2, $3, $4, true, $5, $6, $7)`,
        [id, code, choice(input, "observedValue", ["positive", "negative"]), scorer, ...provenanceValues],
      );
    }
  }
  return readInterventionStudy(client, id);
}
