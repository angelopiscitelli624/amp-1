import { writeHandler } from "@/src/knowledge/write-handler";
import { createDomain } from "@/src/knowledge/write-records";

export const runtime = "nodejs";
export const POST = writeHandler(createDomain);
