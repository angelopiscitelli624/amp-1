import { createOperationalization, listOperationalizations } from "@/src/knowledge/measurement-records";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(createOperationalization);

export function GET(request: Request) {
  const domainId = new URL(request.url).searchParams.get("domainId");
  return releaseResponse(async (client) => ({
    operationalizations: await listOperationalizations(client, uuid({ domainId }, "domainId")),
  }));
}
