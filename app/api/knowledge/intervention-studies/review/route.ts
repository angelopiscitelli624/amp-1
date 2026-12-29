import { recordInterventionStudyReview } from "@/src/knowledge/binary-intervention-study";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(recordInterventionStudyReview);
