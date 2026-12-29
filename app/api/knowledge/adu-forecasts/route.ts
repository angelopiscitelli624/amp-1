import type { NextRequest } from "next/server";
import {
  listAduProspectiveForecasts, readAduProspectiveForecast, recordAduImplementation, registerAduForecast, reviewAduOutcome,
} from "@/src/knowledge/adu-prospective-forecast";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { choice, slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

const operations = { register: registerAduForecast, implementation: recordAduImplementation, review: reviewAduOutcome };

export const POST = writeHandler((client, input, provenance) =>
  operations[choice(input, "action", ["register", "implementation", "review"] as const)](client, input, provenance));

export function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams;
  return releaseResponse((client) => query.has("slug")
    ? readAduProspectiveForecast(client, slug({ slug: query.get("slug") }))
    : listAduProspectiveForecasts(client, slug({ slug: query.get("domain") ?? "housing-affordability" })));
}
