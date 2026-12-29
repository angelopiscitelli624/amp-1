import { writeMeasurementModel } from "@/src/knowledge/measurement-models";
import { candidateGraph, releaseCandidate } from "@/src/knowledge/releases";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(async (client, input, provenance) =>
  writeMeasurementModel(client, await candidateGraph(client, releaseCandidate(input)), input, provenance), "publish");
