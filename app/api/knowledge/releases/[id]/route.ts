import { releaseResponse } from "@/src/knowledge/release-read";
import { getRelease } from "@/src/knowledge/releases";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse((client) => getRelease(client, uuid({ id }, "id")));
}
