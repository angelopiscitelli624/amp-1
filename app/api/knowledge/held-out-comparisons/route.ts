import { releaseResponse } from "@/src/knowledge/release-read";
import {
  getSavedHeldOutComparison, listSavedHeldOutComparisons, replaySavedHeldOutComparison, saveHeldOutComparison,
} from "@/src/knowledge/saved-held-out-comparison";
import { writeHandler } from "@/src/knowledge/write-handler";
import { choice, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(saveHeldOutComparison, "publish");

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse((client) => {
    if (!query.has("id")) return listSavedHeldOutComparisons(client, uuid({ releaseId: query.get("releaseId") }, "releaseId"));
    const id = uuid({ id: query.get("id") }, "id");
    const replay = choice({ replay: query.get("replay") ?? "false" }, "replay", ["true", "false"]);
    return replay === "true" ? replaySavedHeldOutComparison(client, id) : getSavedHeldOutComparison(client, id);
  });
}
