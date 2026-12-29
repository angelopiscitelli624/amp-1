import "server-only";

import type { PoolClient } from "pg";
import { createEvidence, getEvidence, getEvidenceBySlug } from "./evidence";
import type { ObservationEvidence } from "./evidence-types";
import { getHousingJointInputs } from "./housing-joint-inputs";
import { rankHousingObservations } from "./information-gain";
import type { HousingFollowUp, HousingInformationGain } from "./information-gain-types";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, uuid } from "./write-input";

type Kind = "financing" | "supply";
type Reader = Pick<PoolClient, "query">;
type Candidate = HousingFollowUp["completed"]["candidate"];

const slugs = { financing: "positive-financing-pressure-follow-up", supply: "positive-supply-constraint-follow-up" };
const labels = { financing: "financing-pressure", supply: "supply-constraint" };

export function topFollowUpCandidate(ranking: HousingInformationGain, kind: Kind) {
  const candidate = ranking.candidates[0];
  if (candidate?.id !== `repeat-${kind}-signal`) {
    throw new KnowledgeWriteError(422, `The ${kind} follow-up must be the highest-ranked candidate.`);
  }
  return candidate;
}

export function storePositiveFollowUp(client: PoolClient, kind: Kind, calibration: ObservationEvidence, candidate: Candidate,
  provenance: Provenance, forecastUrl: string) {
  return createEvidence(client, {
    domainId: calibration.domainId, target: calibration.target, slug: slugs[kind],
    label: `Simulated positive ${labels[kind]} follow-up`, observedValue: "positive",
    likelihood: candidate.calibration.positiveLikelihood, likelihoodRationale: candidate.calibration.rationale,
  }, { ...provenance, source: `${provenance.source} · ${forecastUrl}` });
}

export async function readPositiveFollowUp(client: Reader, kind: Kind, calibration: ObservationEvidence, candidate: Candidate,
  query: URLSearchParams, pin: string) {
  const followUp = query.has(pin) ? await getEvidence(client, uuid({ [pin]: query.get(pin) }, pin)) :
    await getEvidenceBySlug(client, calibration.domainId, slugs[kind]);
  const { active, inactive } = candidate.calibration.positiveLikelihood;
  if (followUp.slug !== slugs[kind] || followUp.observedValue !== "positive" ||
      followUp.domainId !== calibration.domainId || followUp.target.entityId !== calibration.target.entityId ||
      followUp.target.definitionId !== calibration.target.definitionId || followUp.target.revision !== calibration.target.revision ||
      followUp.likelihood.active !== active || followUp.likelihood.inactive !== inactive) {
    throw new KnowledgeWriteError(422, `The stored follow-up must match the positive ${kind} candidate and its calibration.`);
  }
  return { kind, record: followUp };
}

export function checkRankingVersion(query: URLSearchParams) {
  if (query.has("version") && query.get("version") !== "1") {
    throw new KnowledgeWriteError(400, "Choose information gain version 1.");
  }
}

export async function getHousingFinancingRound(client: Reader, query: URLSearchParams) {
  const { releases, evidence } = await getHousingJointInputs(client, query, query.has("followUpEvidenceId"));
  const original = rankHousingObservations(releases, evidence);
  const candidate = topFollowUpCandidate(original, "financing");
  const financing = await readPositiveFollowUp(client, "financing", evidence[1], candidate, query, "followUpEvidenceId");
  const result: HousingFollowUp = {
    before: original.baseline, completed: { candidate, evidenceId: financing.record.id },
    after: rankHousingObservations(releases, evidence, [financing]),
  };
  return { releases, evidence, financing, result };
}

export async function completeHousingSupplyRound(client: Reader, query: URLSearchParams, {
  releases, evidence, financing, result,
}: Awaited<ReturnType<typeof getHousingFinancingRound>>): Promise<HousingFollowUp> {
  const candidate = topFollowUpCandidate(result.after, "supply");
  const supply = await readPositiveFollowUp(client, "supply", evidence[0], candidate, query, "supplyFollowUpEvidenceId");
  return {
    before: result.after.baseline, completed: { candidate, evidenceId: supply.record.id },
    after: rankHousingObservations(releases, evidence, [financing, supply]),
  };
}
