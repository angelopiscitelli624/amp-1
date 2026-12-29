import { rankPinnedBinaryObservations } from "@/src/knowledge/binary-follow-up";
import { getBinaryComparisonInputs } from "@/src/knowledge/binary-model-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";

export const runtime = "nodejs";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client) => {
    const pins = await getBinaryComparisonInputs(client, query);
    return rankPinnedBinaryObservations(client, pins);
  });
}
