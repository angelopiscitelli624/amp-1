import { recordBinaryAcquisitionReview } from "@/src/knowledge/binary-acquisition-review";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(recordBinaryAcquisitionReview);
