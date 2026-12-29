import { type NextRequest } from "next/server";
import { prepareReleaseEvidence, prepareReleaseMeasurements } from "@/src/knowledge/measurement-models";
import { preparePoissonRelease } from "@/src/knowledge/poisson-release";
import { releaseResponse } from "@/src/knowledge/release-read";
import { candidateGraph, prepareBinaryRelease, prepareReleaseComposition, releaseCandidate, validateRelease } from "@/src/knowledge/releases";
import { prepareStructuralRelease } from "@/src/knowledge/structural-models";
import { KnowledgeWriteError, object } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  return releaseResponse(async (client) => {
    const value = params.get("revision") ?? "";
    if (!/^[1-9][0-9]*$/.test(value)) {
      throw new KnowledgeWriteError(400, "Specify the positive framework revision to validate.");
    }
    const candidate = releaseCandidate({
      domain: params.get("domain"), framework: params.get("framework"), revision: Number(value),
    });
    const graph = await candidateGraph(client, candidate);
    return { candidate, validation: await validateRelease(client, graph) };
  });
}

export function POST(request: Request) {
  return releaseResponse(async (client) => {
    const input = object(await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Request body must be valid JSON.");
    }));
    const candidate = releaseCandidate(input);
    const graph = await candidateGraph(client, candidate);
    const validation = await validateRelease(client, graph);
    if (!validation.valid) return { candidate, validation };
    const composition = await prepareReleaseComposition(client, input);
    if (composition) return { candidate, validation, composition };
    const poisson = await preparePoissonRelease(client, graph, input);
    if (poisson) return { candidate, validation, modelKind: poisson.kind, rowCount: poisson.rows.length };
    const structuralModel = await prepareStructuralRelease(client, graph, input);
    const measurements = await prepareReleaseMeasurements(client, graph, structuralModel, input);
    const structuralEvidence = await prepareReleaseEvidence(client, structuralModel, input.structuralEvidenceIds, measurements);
    if (structuralModel) {
      return { candidate, validation, equationCount: structuralModel.specification.equations.length,
        ...(structuralEvidence && { evidenceCount: structuralEvidence.length }) };
    }
    const binary = await prepareBinaryRelease(client, graph, input);
    if (binary.binaryFactorGraph) return { candidate, validation, factorCount: binary.binaryFactorGraph.factors.length };
    if (binary.measurement) return { candidate, validation, constructRef: binary.measurement.constructRef };
    throw new KnowledgeWriteError(400, "Supply a model to validate.");
  });
}
