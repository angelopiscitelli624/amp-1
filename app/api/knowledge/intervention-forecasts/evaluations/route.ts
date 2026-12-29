import type { NextRequest } from "next/server";
import {
  listInterventionEvaluations, publishInterventionEvaluation, readInterventionEvaluation,
} from "@/src/knowledge/intervention-outcome-evaluation";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(publishInterventionEvaluation);

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  return releaseResponse((client) => {
    const forecastSlug = params.has("forecastSlug") ? slug({ forecastSlug: params.get("forecastSlug") }, "forecastSlug") : undefined;
    if (params.has("slug")) return readInterventionEvaluation(client, slug({ forecastSlug }, "forecastSlug"),
      slug({ slug: params.get("slug") }));
    return listInterventionEvaluations(client, {
      forecastSlug, domain: params.has("domain") ? slug({ domain: params.get("domain") }, "domain") : undefined,
    });
  });
}
