import type { NextRequest } from "next/server";
import { releaseResponse } from "@/src/knowledge/release-read";
import {
  readStructuralInterventionEvaluation, writeStructuralInterventionEvaluation,
} from "@/src/knowledge/structural-intervention-evaluation";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeStructuralInterventionEvaluation);

export function GET(request: NextRequest) {
  return releaseResponse((client) =>
    readStructuralInterventionEvaluation(client, slug({ slug: request.nextUrl.searchParams.get("slug") })));
}
