import { releaseResponse } from "@/src/knowledge/release-read";
import { getStructuralScenario, replayStructuralScenario } from "@/src/knowledge/structural-scenarios";
import { choice, revision, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  return releaseResponse((client) => {
    const pin = { id: uuid({ id }, "id"), version: revision({ version: Number(query.get("version")) }, "version") };
    const replay = choice({ replay: query.get("replay") ?? "false" }, "replay", ["true", "false"]);
    return replay === "true" ? replayStructuralScenario(client, pin) : getStructuralScenario(client, pin);
  });
}
