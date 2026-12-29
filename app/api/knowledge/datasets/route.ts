import type { NextRequest } from "next/server";
import { getDatasetVersion, writeDatasetVersion } from "@/src/knowledge/datasets";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { KnowledgeWriteError, revision, slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeDatasetVersion);

export function GET(request: NextRequest) {
  return releaseResponse((client) => {
    const params = Object.fromEntries(request.nextUrl.searchParams);
    const value = params.version;
    if (value !== undefined && !/^[1-9][0-9]*$/.test(value)) {
      throw new KnowledgeWriteError(400, "Specify a positive dataset version.");
    }
    return getDatasetVersion(client, slug(params, "domain"), slug(params),
      value === undefined ? null : revision({ version: Number(value) }, "version"));
  });
}
