import { getHousingEvidence } from "@/src/knowledge/evidence";
import type { ObservationEvidence } from "@/src/knowledge/evidence-types";
import type { HousingModelComparisonOverview } from "@/src/knowledge/inference-types";
import { compareHousingModels, compareHousingModelsWithMetadata, getHousingComparisonReleases } from "@/src/knowledge/model-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";

export const runtime = "nodejs";

export function GET(request: Request) {
  return releaseResponse(async (client): Promise<HousingModelComparisonOverview> => {
    const scientific = new URL(request.url).searchParams.get("format") === "scientific-v1";
    const [releases, evidence] = await Promise.all([
      getHousingComparisonReleases(client),
      getHousingEvidence(client, new URLSearchParams({ scenario: "both" })),
    ]);
    const [supply, financing] = evidence;
    const summarize = (selected: ObservationEvidence[]) => {
      if (!scientific) return compareHousingModels(releases, selected).modelComparison;
      const { modelComparison, inputs, uncertaintyReport } = compareHousingModelsWithMetadata(releases, selected);
      return { ...modelComparison, inputs, uncertaintyReport };
    };
    return {
      evidence,
      scenarios: {
        supply: summarize([supply]),
        financing: summarize([financing]),
        both: summarize(evidence),
      },
    };
  });
}
