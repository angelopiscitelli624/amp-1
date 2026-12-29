import { executeIntervention, forecastIntervention } from "@/src/knowledge/intervention-forecast";
import { releaseResponse } from "@/src/knowledge/release-read";
import { getRelease } from "@/src/knowledge/releases";
import { KnowledgeWriteError, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse(async (client) => {
    const query = new URL(request.url).searchParams;
    const recordExecution = query.size === 1 && query.get("format") === "execution-v1";
    if (query.size > 0 && !recordExecution) {
      throw new KnowledgeWriteError(400, "Send intervention assignments in the request body.");
    }
    const body: unknown = await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Request body must be valid JSON.");
    });
    const release = await getRelease(client, uuid({ id }, "id"));
    return recordExecution ? executeIntervention(release, body).execution : forecastIntervention(release, body);
  });
}
