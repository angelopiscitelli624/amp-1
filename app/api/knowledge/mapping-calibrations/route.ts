import { fitMappingCalibration } from "@/src/knowledge/mapping-calibration";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(fitMappingCalibration);
