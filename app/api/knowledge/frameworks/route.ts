import { writeHandler } from "@/src/knowledge/write-handler";
import { createFramework } from "@/src/knowledge/write-records";

export const runtime = "nodejs";
export const POST = writeHandler(createFramework);
