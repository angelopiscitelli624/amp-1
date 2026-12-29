import { compareMixedReleases } from "@/src/knowledge/mixed-comparison";
import { hasMixedMeasurementChannels } from "@/src/knowledge/mixed-measurements";
import { readModelPrior } from "@/src/knowledge/model-prior";
import { releaseResponse } from "@/src/knowledge/release-read";
import { getRelease } from "@/src/knowledge/releases";
import { compareStructuralReleases, selectedStructuralEvidenceIds } from "@/src/knowledge/structural-inference";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client) => {
    const evidenceIds = selectedStructuralEvidenceIds(query);
    const modelPrior = readModelPrior(query);
    const [numerator, denominator] = await Promise.all(["numeratorReleaseId", "denominatorReleaseId"].map(
      (key) => getRelease(client, uuid({ [key]: query.get(key) }, key)),
    ));
    return numerator.snapshot.composition || denominator.snapshot.composition ||
      hasMixedMeasurementChannels(numerator.snapshot) || hasMixedMeasurementChannels(denominator.snapshot) ?
      compareMixedReleases(client, numerator, denominator, evidenceIds, modelPrior) :
      compareStructuralReleases(numerator, denominator, evidenceIds, modelPrior);
  });
}
