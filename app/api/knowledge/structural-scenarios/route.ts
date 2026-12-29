import { releaseResponse } from "@/src/knowledge/release-read";
import { listStructuralScenarios, publishStructuralScenario } from "@/src/knowledge/structural-scenarios";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(publishStructuralScenario);

export function GET(request: Request) {
  const releaseId = new URL(request.url).searchParams.get("releaseId");
  return releaseResponse((client) => listStructuralScenarios(client, uuid({ releaseId }, "releaseId")));
}
