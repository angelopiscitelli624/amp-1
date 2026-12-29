import "server-only";

import type { PoolClient } from "pg";
import { getEvidence, getHousingEvidence } from "./evidence";
import { housingEvidenceScenarios } from "./evidence-types";
import { housingToyKind } from "./inference-types";
import { getHousingComparisonReleases } from "./model-comparison";
import { getRelease } from "./releases";
import { KnowledgeWriteError, uuid } from "./write-input";

export async function getHousingJointInputs(client: Pick<PoolClient, "query">, query: URLSearchParams, requirePins = false) {
  const pins = ["supplyReleaseId", "demandReleaseId", "supplyEvidenceId", "financingEvidenceId"] as const;
  if (!requirePins && !pins.some((key) => query.has(key))) {
    const [releases, evidence] = await Promise.all([
      getHousingComparisonReleases(client),
      getHousingEvidence(client, new URLSearchParams({ scenario: "both" })),
    ]);
    return { releases, evidence };
  }

  const [supplyReleaseId, demandReleaseId, supplyEvidenceId, financingEvidenceId] = pins.map((key) =>
    uuid({ [key]: query.get(key) }, key));
  const [supply, demand, supplyEvidence, financingEvidence] = await Promise.all([
    getRelease(client, supplyReleaseId), getRelease(client, demandReleaseId),
    getEvidence(client, supplyEvidenceId), getEvidence(client, financingEvidenceId),
  ]);
  if (housingToyKind(supply) !== "supply" || housingToyKind(demand) !== "demand" ||
      supplyEvidence.slug !== housingEvidenceScenarios.both[0] || financingEvidence.slug !== housingEvidenceScenarios.both[1]) {
    throw new KnowledgeWriteError(422, "Choose the two published housing fixtures and their stored supply and financing signals.");
  }
  return { releases: { supply, demand }, evidence: [supplyEvidence, financingEvidence] };
}
