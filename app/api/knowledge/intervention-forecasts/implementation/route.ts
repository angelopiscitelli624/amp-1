import type { NextRequest } from "next/server";
import { readForecastImplementation, recordForecastImplementation } from "@/src/knowledge/intervention-implementation";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler((client, input, provenance) => recordForecastImplementation(client, input, provenance));

export function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams;
  return releaseResponse((client) => readForecastImplementation(client,
    slug({ forecastSlug: query.get("forecastSlug") }, "forecastSlug"),
    query.has("reportSlug") ? slug({ reportSlug: query.get("reportSlug") }, "reportSlug") : undefined));
}
