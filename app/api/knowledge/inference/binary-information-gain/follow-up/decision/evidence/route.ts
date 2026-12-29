import { recordRequestedSuccessorEvidence } from "@/src/knowledge/binary-follow-up";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(recordRequestedSuccessorEvidence);
