import { readBinaryFollowUp, recordBinaryFollowUp } from "@/src/knowledge/binary-follow-up";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(recordBinaryFollowUp);

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse((client) => readBinaryFollowUp(client, uuid({ followUpEvidenceId: query.get("followUpEvidenceId") }, "followUpEvidenceId")));
}
