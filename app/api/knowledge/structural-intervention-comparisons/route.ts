import type { NextRequest } from "next/server";
import { releaseResponse } from "@/src/knowledge/release-read";
import {
  readStructuralInterventionComparison, writeStructuralInterventionComparison,
} from "@/src/knowledge/structural-intervention-comparison";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeStructuralInterventionComparison);

export function GET(request: NextRequest) {
  return releaseResponse((client) =>
    readStructuralInterventionComparison(client, slug({ slug: request.nextUrl.searchParams.get("slug") })));
}
