import type { NextRequest } from "next/server";
import { listDatasetEvidence, writeDatasetEvidence } from "@/src/knowledge/dataset-evidence";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { KnowledgeWriteError, revision, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeDatasetEvidence);

export function GET(request: NextRequest) {
  return releaseResponse(async (client) => {
    const params = Object.fromEntries(request.nextUrl.searchParams);
    if (!/^[1-9][0-9]*$/.test(params.datasetVersion ?? "")) {
      throw new KnowledgeWriteError(400, "Specify the positive dataset version.");
    }
    return { records: await listDatasetEvidence(client, uuid(params, "datasetId"),
      revision({ datasetVersion: Number(params.datasetVersion) }, "datasetVersion")) };
  });
}
