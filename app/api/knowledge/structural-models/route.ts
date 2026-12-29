import { candidateGraph, releaseCandidate } from "@/src/knowledge/releases";
import { writeStructuralModel } from "@/src/knowledge/structural-models";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(async (client, input, provenance) =>
  writeStructuralModel(client, await candidateGraph(client, releaseCandidate(input)), input, provenance));
