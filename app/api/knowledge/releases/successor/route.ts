import { publishReviewSuccessor } from "@/src/knowledge/binary-review-successor";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(publishReviewSuccessor);
