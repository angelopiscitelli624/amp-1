import { restoreActiveRelease } from "@/src/knowledge/release-activation";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(restoreActiveRelease);
