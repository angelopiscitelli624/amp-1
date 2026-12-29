import { getBinaryComparisonOptions } from "@/src/knowledge/binary-model-comparison";
import { getHeldOutComparisonOptions } from "@/src/knowledge/held-out-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";
import { getStructuralComparisonOptions } from "@/src/knowledge/structural-comparison-options";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const family = new URL(request.url).searchParams.get("family");
  return releaseResponse((client) => {
    const releaseId = uuid({ id }, "id");
    if (family === "holdout") return getHeldOutComparisonOptions(client, releaseId);
    if (family === "structural") return getStructuralComparisonOptions(client, releaseId);
    return getBinaryComparisonOptions(client, releaseId);
  });
}
