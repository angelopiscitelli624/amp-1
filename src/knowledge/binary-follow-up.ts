import "server-only";

import type { PoolClient } from "pg";
import { binaryGraphLimits } from "./binary-factor-types";
import { binaryInformationGainMethod, rankBinaryObservations } from "./binary-information-gain";
import { getBinaryComparisonInputs } from "./binary-model-comparison";
import { createMeasurementObservation, getMeasurementObservation } from "./measurement-records";
import type { BinaryMeasurementObservation } from "./measurement-types";
import { orientModelPrior, parseModelPrior, recordModelPrior, type ModelPrior, type StoredModelPrior } from "./model-prior";
import type { Provenance } from "./write-handler";
import { choice, KnowledgeWriteError, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Pins = Awaited<ReturnType<typeof getBinaryComparisonInputs>>;
type Ranking = ReturnType<typeof rankBinaryObservations>;
type RoundPins = {
  numeratorReleaseId: string;
  denominatorReleaseId: string;
  evidenceIds: string[];
};
type RequestedEvidence = { requestEvidenceId: string; scorer: string };
type StoredRound = RoundPins & {
  observationId: string; version: number; requestedEvidence: RequestedEvidence | null; modelPrior: StoredModelPrior | null;
};

const storedRoundFields = `f.observation_id as "observationId", f.numerator_release_id as "numeratorReleaseId",
  f.denominator_release_id as "denominatorReleaseId", to_jsonb(f.conditioning_evidence_ids) as "evidenceIds",
  f.ranking_version as version,
  case when f.model_prior_release_id is not null then
    jsonb_build_object('releaseId', f.model_prior_release_id, 'probability', f.model_prior_probability, 'rationale', f.model_prior_rationale)
  end as "modelPrior",
  case when req.observation_id is not null then
    jsonb_build_object('requestEvidenceId', req.request_evidence_id, 'scorer', req.scorer)
  end as "requestedEvidence"`;

async function completedProcedures(client: Reader, { numerator, denominator, evidence }: Pins) {
  const result = await client.query<{ id: string }>(
    `select observation_id as id from scientific_knowledge.binary_measurement_follow_ups
     where observation_id = any($1::uuid[])
       and least(numerator_release_id, denominator_release_id) = least($2::uuid, $3::uuid)
       and greatest(numerator_release_id, denominator_release_id) = greatest($2::uuid, $3::uuid)`,
    [evidence.map(({ id }) => id), numerator.id, denominator.id],
  );
  const recorded = new Set(result.rows.map(({ id }) => id));
  return new Set(evidence.filter(({ id }) => recorded.has(id)).map(({ operationalizationId }) => operationalizationId));
}

export async function rankPinnedBinaryObservations(client: Reader, pins: Pins, reopenedProcedureId?: string) {
  const evidence = [...pins.evidence].sort((left, right) => left.id.localeCompare(right.id, "en"));
  const completed = await completedProcedures(client, pins);
  if (reopenedProcedureId) completed.delete(reopenedProcedureId);
  return rankBinaryObservations(pins.numerator, pins.denominator, evidence, completed, pins.modelPrior);
}

function pinnedQuery(round: RoundPins) {
  const query = new URLSearchParams({ numeratorReleaseId: round.numeratorReleaseId, denominatorReleaseId: round.denominatorReleaseId });
  for (const id of round.evidenceIds) query.append("evidenceId", id);
  return query;
}

function selectForecast(ranking: Ranking, operationalizationId: string, value: BinaryMeasurementObservation["observedValue"],
  requested = false) {
  const candidate = requested
    ? ranking.candidates.find((item) => item.operationalizationId === operationalizationId)
    : ranking.candidates[0];
  if (candidate?.operationalizationId !== operationalizationId) {
    throw new KnowledgeWriteError(422, requested ? "The requested procedure must be shared by both releases."
      : "The follow-up must record the highest-ranked remaining candidate.");
  }
  const forecast = candidate.outcomes.find((outcome) => outcome.value === value);
  if (!forecast?.modelPosterior) {
    throw new KnowledgeWriteError(422, "The recorded outcome has zero predicted probability.");
  }
  return { candidate, forecast: { ...forecast, modelPosterior: forecast.modelPosterior } };
}

async function completeRound(client: Reader, pins: Pins, before: Ranking, record: BinaryMeasurementObservation,
  selection: ReturnType<typeof selectForecast>, requestedEvidence?: RequestedEvidence | null) {
  const after = await rankPinnedBinaryObservations(client, { ...pins, evidence: [...pins.evidence, record] });
  return { before, completed: { evidence: record, ...selection, ...(requestedEvidence && { requestedEvidence }) }, after };
}

async function insertFollowUp(
  client: PoolClient, round: RoundPins, record: BinaryMeasurementObservation, version: number, prior?: ModelPrior,
) {
  const recorded = recordModelPrior(round.numeratorReleaseId, round.denominatorReleaseId, prior);
  const stored = recorded.kind === "specified" ? recorded : null;
  await client.query(
    `insert into scientific_knowledge.binary_measurement_follow_ups
       (observation_id, numerator_release_id, denominator_release_id, conditioning_evidence_ids, ranking_version,
        model_prior_release_id, model_prior_probability, model_prior_rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [record.id, round.numeratorReleaseId, round.denominatorReleaseId, [...round.evidenceIds].sort(), version,
      stored?.releaseId ?? null, stored?.probability ?? null, stored?.rationale ?? null],
  );
}

export async function recordBinaryFollowUp(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  if (!Array.isArray(input.evidenceIds) || input.evidenceIds.length < 1 || input.evidenceIds.length >= binaryGraphLimits.observations) {
    throw new KnowledgeWriteError(400, `Provide 1 to ${binaryGraphLimits.observations - 1} conditioning evidence IDs.`);
  }
  const round = {
    numeratorReleaseId: uuid(input, "numeratorReleaseId"),
    denominatorReleaseId: uuid(input, "denominatorReleaseId"),
    evidenceIds: input.evidenceIds.map((evidenceId) => uuid({ evidenceId }, "evidenceId")).sort(),
  };
  const operationalizationId = uuid(input, "operationalizationId");
  const observedValue = choice(input, "observedValue", ["positive", "negative"] as const);
  const modelPrior = parseModelPrior(input.numeratorModelPrior, input.modelPriorRationale);
  const pins = await getBinaryComparisonInputs(client, pinnedQuery(round), { modelPrior });
  const before = await rankPinnedBinaryObservations(client, pins);
  if (!before.canAcquire) {
    throw new KnowledgeWriteError(422, "No remaining candidate has positive expected information gain.");
  }
  const selection = selectForecast(before, operationalizationId, observedValue);
  const record = await createMeasurementObservation(client, { operationalizationId, observedValue }, provenance);
  await insertFollowUp(client, round, record, before.method.version, pins.modelPrior);
  return completeRound(client, pins, before, record, selection);
}

type History = Awaited<ReturnType<typeof readBinaryAcquisitionHistory>>;

function requestPins(history: History) {
  return {
    round: { numeratorReleaseId: history.releases.numerator.id, denominatorReleaseId: history.releases.denominator.id,
      evidenceIds: history.finalEvidenceIds },
    operationalizationId: history.rounds.at(-1)!.evidence.operationalizationId,
  };
}

export async function readRequestedSuccessorEvidence(client: Reader, history: History) {
  const { rows } = await client.query<{ observationId: string }>(
    `select observation_id as "observationId" from scientific_knowledge.binary_successor_requested_evidence
     where request_evidence_id = $1`, [history.finalEvidenceId],
  );
  if (rows[0]) return { observationId: rows[0].observationId, candidate: null };
  if (history.finalEvidenceIds.length >= binaryGraphLimits.observations) return { candidate: null };
  const { round, operationalizationId } = requestPins(history);
  const pins = await getBinaryComparisonInputs(client, pinnedQuery(round));
  const before = await rankPinnedBinaryObservations(client, pins, operationalizationId);
  return { candidate: before.candidates.find((item) => item.operationalizationId === operationalizationId) ?? null };
}

export async function recordRequestedSuccessorEvidence(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const requestEvidenceId = uuid(input, "requestEvidenceId");
  const scorer = string(input, "scorer", 250);
  const observedValue = choice(input, "observedValue", ["positive", "negative"] as const);
  const { rowCount } = await client.query(
    `select 1 from scientific_knowledge.binary_successor_decisions
     where test_final_evidence_id = $1 and decision = 'request-more-evidence'`, [requestEvidenceId],
  );
  if (!rowCount) throw new KnowledgeWriteError(422, "A saved request for more evidence is required.");
  const history = await readBinaryAcquisitionHistory(client, requestEvidenceId);
  if (history.finalEvidenceIds.length >= binaryGraphLimits.observations) {
    throw new KnowledgeWriteError(422, "The run has reached the pinned evidence limit.");
  }
  const { round, operationalizationId } = requestPins(history);
  const pins = await getBinaryComparisonInputs(client, pinnedQuery(round));
  const before = await rankPinnedBinaryObservations(client, pins, operationalizationId);
  const selection = selectForecast(before, operationalizationId, observedValue, true);
  const record = await createMeasurementObservation(client, { operationalizationId, observedValue }, provenance);
  await insertFollowUp(client, round, record, before.method.version, pins.modelPrior);
  await client.query(
    `insert into scientific_knowledge.binary_successor_requested_evidence (request_evidence_id, observation_id, scorer)
     values ($1, $2, $3)`, [requestEvidenceId, record.id, scorer],
  );
  return completeRound(client, pins, before, record, selection, { requestEvidenceId, scorer });
}

export async function readBinaryFollowUp(client: Reader, id: string) {
  const result = await client.query<StoredRound>(
    `select ${storedRoundFields}
     from scientific_knowledge.binary_measurement_follow_ups f
     left join scientific_knowledge.binary_successor_requested_evidence req on req.observation_id = f.observation_id
     where f.observation_id = $1`, [id],
  );
  const round = result.rows[0];
  if (!round) throw new KnowledgeWriteError(404, "Binary measurement follow-up was not found.");
  return replayRound(client, round);
}

async function replayRound(client: Reader, round: StoredRound) {
  if (round.version !== binaryInformationGainMethod.version) {
    throw new KnowledgeWriteError(422, "This follow-up uses an unsupported ranking version.");
  }
  const [pins, record] = await Promise.all([
    getBinaryComparisonInputs(client, pinnedQuery(round), {
      replay: true, modelPrior: round.modelPrior ? orientModelPrior(round.modelPrior, round.numeratorReleaseId) : undefined,
    }),
    getMeasurementObservation(client, round.observationId),
  ]);
  const before = await rankPinnedBinaryObservations(client, pins, round.requestedEvidence ? record.operationalizationId : undefined);
  const selection = selectForecast(before, record.operationalizationId, record.observedValue, Boolean(round.requestedEvidence));
  return completeRound(client, pins, before, record, selection, round.requestedEvidence);
}

export async function readBinaryFollowUpSuccessor(client: Reader, round: RoundPins) {
  const { rows } = await client.query<{ id: string }>(
    `select observation_id as id from scientific_knowledge.binary_measurement_follow_ups
     where least(numerator_release_id, denominator_release_id) = least($1::uuid, $2::uuid)
       and greatest(numerator_release_id, denominator_release_id) = greatest($1::uuid, $2::uuid)
       and conditioning_evidence_ids = $3::uuid[]`,
    [round.numeratorReleaseId, round.denominatorReleaseId, [...round.evidenceIds].sort()],
  );
  return rows[0]?.id;
}

export async function readBinaryAcquisitionHistory(client: Reader, finalEvidenceId: string) {
  const { rows } = await client.query<StoredRound>(
    `with recursive ancestry as (
       select * from scientific_knowledge.binary_measurement_follow_ups where observation_id = $1
       union
       select prior.* from scientific_knowledge.binary_measurement_follow_ups prior
       join ancestry later on prior.observation_id = any(later.conditioning_evidence_ids)
         and least(prior.numerator_release_id, prior.denominator_release_id) =
             least(later.numerator_release_id, later.denominator_release_id)
         and greatest(prior.numerator_release_id, prior.denominator_release_id) =
             greatest(later.numerator_release_id, later.denominator_release_id)
     )
     select ${storedRoundFields} from ancestry f
     join scientific_knowledge.binary_measurement_observations o on o.id = f.observation_id
     left join scientific_knowledge.binary_successor_requested_evidence req on req.observation_id = f.observation_id
     order by o.recorded_at, f.observation_id`, [finalEvidenceId],
  );
  const byId = new Map(rows.map((round) => [round.observationId, round]));
  const final = byId.get(finalEvidenceId);
  if (!final) throw new KnowledgeWriteError(404, "Binary measurement follow-up was not found.");
  const finalNumeratorReleaseId = final.numeratorReleaseId;

  const ordered: StoredRound[] = [];
  const visited = new Set<string>();
  function appendRound(round: StoredRound) {
    if (visited.has(round.observationId)) return;
    visited.add(round.observationId);
    // Visit dependencies first even if record timestamps tie or the system clock moved.
    for (const id of round.evidenceIds) {
      const previous = byId.get(id);
      if (previous) appendRound(previous);
    }
    ordered.push(round);
  }
  rows.forEach(appendRound);
  const replayed = await Promise.all(ordered.map((round) => replayRound(client, round)));
  const finalRanking = replayed[ordered.indexOf(final)].after;
  const { numerator, denominator, evidence } = finalRanking.baseline;

  function alignSupport(weights: { numerator: number; denominator: number }, numeratorReleaseId: string) {
    if (numeratorReleaseId === finalNumeratorReleaseId) return weights;
    return { numerator: weights.denominator, denominator: weights.numerator };
  }
  function modelSupport(ranking: Ranking) {
    const { numerator, denominator } = ranking.baseline;
    return alignSupport({ numerator: numerator.modelPosterior, denominator: denominator.modelPosterior }, numerator.release.id);
  }
  function summarizeCandidate({ operationalizationId, label, informationGainBits }: Ranking["candidates"][number]) {
    return { operationalizationId, label, informationGainBits };
  }

  const remainingCandidates = finalRanking.candidates.map(summarizeCandidate);
  let reason: "no-remaining-candidates" | "no-positive-information-gain" | "evidence-limit-reached" | null = null;
  if (!finalRanking.canAcquire) {
    reason = remainingCandidates.length ? "no-positive-information-gain" : "no-remaining-candidates";
  } else if (evidence.length >= binaryGraphLimits.observations) {
    reason = "evidence-limit-reached";
  }
  const top = finalRanking.candidates[0];
  return {
    finalEvidenceId,
    releases: { numerator: numerator.release, denominator: denominator.release },
    rounds: replayed.map(({ before, completed, after }, index) => ({
      round: index + 1,
      conditioningEvidenceIds: ordered[index].evidenceIds,
      evidence: completed.evidence,
      ...(completed.requestedEvidence && { requestedEvidence: completed.requestedEvidence }),
      ...(before.baseline.modelPriorRationale !== undefined && {
        modelPriors: alignSupport({ numerator: before.baseline.numerator.modelPrior, denominator: before.baseline.denominator.modelPrior },
          ordered[index].numeratorReleaseId),
        modelPriorRationale: before.baseline.modelPriorRationale,
      }),
      candidate: summarizeCandidate(completed.candidate),
      forecastModelSupport: alignSupport(completed.forecast.modelPosterior, ordered[index].numeratorReleaseId),
      modelSupportBefore: modelSupport(before),
      modelSupportAfter: modelSupport(after),
    })),
    finalEvidenceIds: evidence.map(({ id }) => id),
    nextCandidate: reason === null && top ? { ...summarizeCandidate(top), procedure: top.procedure, outcomes: top.outcomes } : null,
    stopping: { stopped: reason !== null, reason, remainingCandidates },
  };
}
