import type { NextRequest } from "next/server";
import { authenticateResearchRevisionContributor } from "@/src/knowledge/adu-revision-identity";
import { readContributorResearchRevision, readResearchRevision, researchRevisionPermission, writeResearchRevision } from "@/src/knowledge/research-revisions";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeResearchRevision, researchRevisionPermission, { authenticate: authenticateResearchRevisionContributor });

export function GET(request: NextRequest) {
  return releaseResponse(async (client) => {
    const id = uuid({ reviewId: request.nextUrl.searchParams.get("reviewId") }, "reviewId");
    if (request.headers.has("authorization")) {
      return readContributorResearchRevision(id, await authenticateResearchRevisionContributor(request));
    }
    return readResearchRevision(client, id);
  });
}
