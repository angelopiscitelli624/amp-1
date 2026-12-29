import type { NextRequest } from "next/server";
import { publishCompositionComparison, readCompositionComparison } from "@/src/knowledge/composition-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(publishCompositionComparison);

export function GET(request: NextRequest) {
  return releaseResponse((client) => readCompositionComparison(client, slug({ slug: request.nextUrl.searchParams.get("slug") })));
}
