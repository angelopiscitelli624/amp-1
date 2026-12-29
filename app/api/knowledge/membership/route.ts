import { writeHandler } from "@/src/knowledge/write-handler";
import { updateMembership } from "@/src/knowledge/write-membership";

export const runtime = "nodejs";
export const POST = writeHandler(updateMembership);
