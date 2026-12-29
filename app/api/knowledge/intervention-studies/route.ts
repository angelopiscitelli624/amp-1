import { freezeInterventionStudy, readInterventionStudy } from "@/src/knowledge/binary-intervention-study";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(freezeInterventionStudy);

export function GET(request: Request) {
  const studyId = new URL(request.url).searchParams.get("studyId");
  return releaseResponse((client) => readInterventionStudy(client, uuid({ studyId }, "studyId")));
}
