import { compareCompiledBinaryReleases, compileBinaryRelease, getBinaryComparisonInputs } from "@/src/knowledge/binary-model-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";

export const runtime = "nodejs";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client) => {
    const { evidence, numerator, denominator, modelPrior } = await getBinaryComparisonInputs(client, query);
    return compareCompiledBinaryReleases(compileBinaryRelease(numerator), compileBinaryRelease(denominator), evidence, { modelPrior }).comparison;
  });
}
