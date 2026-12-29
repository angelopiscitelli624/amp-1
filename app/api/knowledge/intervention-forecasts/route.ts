import type { NextRequest } from "next/server";
import {
  listInterventionForecasts, readInterventionForecast, registerInterventionForecast,
} from "@/src/knowledge/intervention-forecast-protocol";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(registerInterventionForecast);

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const domain = params.get("domain");
  return releaseResponse((client) => params.has("slug")
    ? readInterventionForecast(client, slug({ slug: params.get("slug") }))
    : listInterventionForecasts(client, domain === null ? undefined : slug({ domain }, "domain")));
}
