import { evaluateMeasurementLikelihood } from "@/src/knowledge/measurement-likelihood";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse(async (client) => {
    const body: unknown = await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Expected JSON measurement likelihood inputs.");
    });
    return evaluateMeasurementLikelihood(client, uuid({ id }, "id"), body);
  });
}
