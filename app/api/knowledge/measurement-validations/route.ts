import type { NextRequest } from "next/server";
import { listMeasurementValidations, publishMeasurementValidation } from "@/src/knowledge/measurement-validations";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(publishMeasurementValidation);

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  return releaseResponse(async (client) => ({
    validations: await listMeasurementValidations(client, [uuid({ releaseId: params.get("releaseId") }, "releaseId")],
      params.has("use") ? slug({ use: params.get("use") }, "use") : undefined),
  }));
}
