import { getHousingEvidence } from "@/src/knowledge/evidence";
import { compareHeldOut } from "@/src/knowledge/held-out-comparison";
import { compareHousingModels, compareHousingModelsWithMetadata, getHousingComparisonReleases } from "@/src/knowledge/model-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function POST(request: Request) {
  return releaseResponse(async (client) => {
    const plan: unknown = await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Expected a JSON holdout comparison plan.");
    });
    return compareHeldOut(client, plan);
  });
}

export function GET(request: Request) {
  return releaseResponse(async (client) => {
    const query = new URL(request.url).searchParams;
    const [releases, evidence] = await Promise.all([
      getHousingComparisonReleases(client),
      getHousingEvidence(client, query),
    ]);
    return query.get("format") === "scientific-v1"
      ? compareHousingModelsWithMetadata(releases, evidence) : compareHousingModels(releases, evidence);
  });
}
