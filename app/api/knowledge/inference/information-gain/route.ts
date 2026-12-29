import { getHousingJointInputs } from "@/src/knowledge/housing-joint-inputs";
import { rankHousingObservations } from "@/src/knowledge/information-gain";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client) => {
    if (query.has("version") && query.get("version") !== "1") {
      throw new KnowledgeWriteError(400, "Choose information gain version 1.");
    }
    const { releases, evidence } = await getHousingJointInputs(client, query);
    return rankHousingObservations(releases, evidence);
  });
}
