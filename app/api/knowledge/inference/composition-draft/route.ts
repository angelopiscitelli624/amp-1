import { evaluateCompositionDraft } from "@/src/knowledge/composition-draft";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function POST(request: Request) {
  return releaseResponse(async (client) => {
    const input: unknown = await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Request body must be valid JSON.");
    });
    return evaluateCompositionDraft(client, input);
  });
}
