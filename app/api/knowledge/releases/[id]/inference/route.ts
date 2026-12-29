import { conditionRelease } from "@/src/knowledge/released-conditioning";
import { releaseResponse } from "@/src/knowledge/release-read";
import { getRelease } from "@/src/knowledge/releases";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse(async (client) => {
    const release = await getRelease(client, uuid({ id }, "id"));
    const query = new URL(request.url).searchParams;
    return conditionRelease(client, release, query);
  });
}
