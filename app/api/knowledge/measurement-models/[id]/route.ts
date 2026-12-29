import { getMeasurementModel } from "@/src/knowledge/measurement-models";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError, revision, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse((client) => {
    const value = new URL(request.url).searchParams.get("revision");
    if (value !== null && !/^[1-9][0-9]*$/.test(value)) {
      throw new KnowledgeWriteError(400, "Revision must be a positive integer.");
    }
    return getMeasurementModel(client, uuid({ id }, "id"), value === null ? null : revision({ revision: Number(value) }, "revision"));
  });
}
