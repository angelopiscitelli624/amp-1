import { getEvidence } from "@/src/knowledge/evidence";
import { releaseResponse } from "@/src/knowledge/release-read";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse((client) => getEvidence(client, uuid({ id }, "id")));
}
