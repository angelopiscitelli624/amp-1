import { getMeasurementValidation } from "@/src/knowledge/measurement-validations";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError, revision, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const version = new URL(request.url).searchParams.get("version") ?? "";
  return releaseResponse((client) => {
    if (!/^[1-9][0-9]*$/.test(version)) throw new KnowledgeWriteError(400, "Specify an exact positive measurement validation version.");
    return getMeasurementValidation(client, uuid({ id }, "id"), revision({ version: Number(version) }, "version"));
  });
}
