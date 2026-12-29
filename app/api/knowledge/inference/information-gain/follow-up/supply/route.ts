import { checkRankingVersion, completeHousingSupplyRound, getHousingFinancingRound, storePositiveFollowUp, topFollowUpCandidate } from "@/src/knowledge/housing-follow-up";
import type { HousingFollowUp } from "@/src/knowledge/information-gain-types";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

const firstRoundPins = ["supplyReleaseId", "demandReleaseId", "supplyEvidenceId", "financingEvidenceId", "followUpEvidenceId"] as const;

export const POST = writeHandler(async (client, input, provenance) => {
  const pins = new URLSearchParams({ version: "1" });
  for (const key of firstRoundPins) pins.set(key, uuid(input, key));
  const { evidence, result } = await getHousingFinancingRound(client, pins);
  const candidate = topFollowUpCandidate(result.after, "supply");
  return storePositiveFollowUp(client, "supply", evidence[0], candidate, provenance,
    `/api/knowledge/inference/information-gain/follow-up?${pins}`);
});

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client): Promise<HousingFollowUp> => {
    checkRankingVersion(query);
    const pinned = query.has("supplyFollowUpEvidenceId") || firstRoundPins.some((key) => query.has(key));
    if (pinned) {
      for (const key of [...firstRoundPins, "supplyFollowUpEvidenceId"]) uuid({ [key]: query.get(key) }, key);
    }
    return completeHousingSupplyRound(client, query, await getHousingFinancingRound(client, query));
  });
}
