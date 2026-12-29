import { createMeasurementObservation } from "@/src/knowledge/measurement-records";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(createMeasurementObservation);
