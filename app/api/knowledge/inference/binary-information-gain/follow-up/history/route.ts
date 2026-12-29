import { readBinaryAcquisitionHistory } from "@/src/knowledge/binary-follow-up";
import { readCompletedSuccessorTest } from "@/src/knowledge/binary-successor-decision";
import { releaseResponse } from "@/src/knowledge/release-read";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function GET(request: Request) {
  const finalEvidenceId = new URL(request.url).searchParams.get("finalEvidenceId");
  return releaseResponse(async (client) => {
    const history = await readBinaryAcquisitionHistory(client, uuid({ finalEvidenceId }, "finalEvidenceId"));
    const successorTest = await readCompletedSuccessorTest(client, history);
    return successorTest ? { ...history, successorTest } : history;
  });
}
