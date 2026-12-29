import { createEvidence } from "@/src/knowledge/evidence";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(createEvidence);
