import type { NextRequest } from "next/server";
import { getCalibrationAttempt } from "@/src/knowledge/calibration-attempt-store";
import { recordCalibrationFeasibility } from "@/src/knowledge/calibration-attempts";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { KnowledgeWriteError, revision, slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(recordCalibrationFeasibility);

export function GET(request: NextRequest) {
  return releaseResponse((client) => {
    const params = request.nextUrl.searchParams;
    const value = params.get("version");
    if (value !== null && !/^[1-9][0-9]*$/.test(value)) {
      throw new KnowledgeWriteError(400, "Specify a positive calibration attempt version.");
    }
    return getCalibrationAttempt(client, slug({ slug: params.get("slug") }),
      value === null ? undefined : revision({ version: Number(value) }, "version"));
  });
}
