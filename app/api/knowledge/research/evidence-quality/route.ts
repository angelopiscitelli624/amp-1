import type { NextRequest } from "next/server";
import { readEvidenceQuality, readEvidenceQualitySelector, writeEvidenceQuality } from "@/src/knowledge/evidence-quality";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(writeEvidenceQuality);

export function GET(request: NextRequest) {
  return releaseResponse((client) => {
    const { version, ...pin } = readEvidenceQualitySelector(request.nextUrl.searchParams);
    return readEvidenceQuality(client, pin, version);
  });
}
