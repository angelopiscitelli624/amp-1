import { checkRankingVersion, getHousingFinancingRound, storePositiveFollowUp, topFollowUpCandidate } from "@/src/knowledge/housing-follow-up";
import { getHousingJointInputs } from "@/src/knowledge/housing-joint-inputs";
import { rankHousingObservations } from "@/src/knowledge/information-gain";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";

export const POST = writeHandler(async (client, _input, provenance) => {
  const { releases, evidence } = await getHousingJointInputs(client, new URLSearchParams());
  const candidate = topFollowUpCandidate(rankHousingObservations(releases, evidence), "financing");
  const [supply, financing] = evidence;
  const decision = new URLSearchParams({
    version: "1", supplyReleaseId: releases.supply.id, demandReleaseId: releases.demand.id,
    supplyEvidenceId: supply.id, financingEvidenceId: financing.id,
  });
  return storePositiveFollowUp(client, "financing", financing, candidate, provenance,
    `/api/knowledge/inference/information-gain?${decision}`);
});

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client) => {
    checkRankingVersion(query);
    return (await getHousingFinancingRound(client, query)).result;
  });
}
