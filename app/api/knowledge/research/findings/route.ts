import type { NextRequest } from "next/server";
import { readResearchFinding, withFindingReplay, writeStudyFinding } from "@/src/knowledge/research-findings";
import { releaseResponse } from "@/src/knowledge/release-read";
import { uuid } from "@/src/knowledge/write-input";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(writeStudyFinding, "publish");

export function GET(request: NextRequest) {
  return releaseResponse(async (client) => withFindingReplay(
    await readResearchFinding(client, uuid({ findingId: request.nextUrl.searchParams.get("findingId") }, "findingId"))));
}
