import { type NextRequest } from "next/server";
import { releaseResponse } from "@/src/knowledge/release-read";
import { listReleasesWithActive } from "@/src/knowledge/release-activation";
import { publishRelease, releaseScope } from "@/src/knowledge/releases";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(publishRelease);

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  return releaseResponse((client) => listReleasesWithActive(client, releaseScope({
      domain: params.get("domain"), framework: params.get("framework"),
  })));
}
