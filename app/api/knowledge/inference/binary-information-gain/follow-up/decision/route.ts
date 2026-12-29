import { recordBinarySuccessorDecision } from "@/src/knowledge/binary-successor-decision";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(recordBinarySuccessorDecision);
