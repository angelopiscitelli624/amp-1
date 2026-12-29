import { loadInterventionSuccessor, publishInterventionSuccessor } from "@/src/knowledge/binary-intervention-successor";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(publishInterventionSuccessor);

export function GET(request: Request) {
  const studyId = new URL(request.url).searchParams.get("studyId");
  return releaseResponse(async (client) => {
    const { study, release, successor, comparison } = await loadInterventionSuccessor(client, uuid({ studyId }, "studyId"));
    return { studyId: study.id, parent: release, successor, comparison };
  });
}
