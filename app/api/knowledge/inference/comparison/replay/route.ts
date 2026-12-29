import { replayComparison } from "@/src/knowledge/comparison-replay";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function POST(request: Request) {
  return releaseResponse(async (client) => {
    const inputs: unknown = await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Expected JSON comparison inputs.");
    });
    const query = new URL(request.url).searchParams;
    return replayComparison(client, inputs, query.get("trace") === "forecast-score" ? query : undefined);
  });
}
