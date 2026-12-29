import { releaseResponse } from "@/src/knowledge/release-read";
import {
  getSavedMixedComparison, listSavedMixedComparisons, replaySavedMixedComparison, saveMixedCompositionComparison,
} from "@/src/knowledge/saved-mixed-composition-comparison";
import { writeHandler } from "@/src/knowledge/write-handler";
import { choice, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(saveMixedCompositionComparison, "publish");

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse((client) => {
    if (!query.has("id")) return listSavedMixedComparisons(client, uuid({ releaseId: query.get("releaseId") }, "releaseId"));
    const id = uuid({ id: query.get("id") }, "id");
    const replay = choice({ replay: query.get("replay") ?? "false" }, "replay", ["true", "false"]);
    return replay === "true" ? replaySavedMixedComparison(client, id) : getSavedMixedComparison(client, id);
  });
}
