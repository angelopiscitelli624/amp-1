import "server-only";

import type { PoolClient } from "pg";
import { conditionComposition, executeCompositionConditioning } from "./composition-inference";
import { getHousingEvidence } from "./evidence";
import { predictGaussianPoisson } from "./gaussian-poisson-composition";
import { inferHousingToy } from "./inference";
import type { RecordedExecution } from "./inference-engine";
import { conditionReleasedBinary } from "./measurement-inference";
import { conditionMixedRelease } from "./mixed-inference";
import { conditionOrdinalRelease } from "./ordinal-inference";
import { executePoissonRelease } from "./poisson-inference";
import type { ScientificRelease } from "./release-types";
import { conditionStructuralRelease, executeStructuralConditioning, selectedStructuralEvidenceIds } from "./structural-inference";
import { KnowledgeWriteError } from "./write-input";

export async function conditionRelease(
  client: Pick<PoolClient, "query">, release: ScientificRelease, query: URLSearchParams, replay?: RecordedExecution,
) {
  const recordExecution = query.get("format") === "execution-v1";
  if (release.snapshot.poissonModel) {
    const { run, result } = executePoissonRelease(release, query, replay);
    return recordExecution ? run : result;
  }
  if (release.snapshot.composition) {
    const evidenceIds = selectedStructuralEvidenceIds(query, 0);
    if (release.snapshot.composition.version === 5) return predictGaussianPoisson(client, release, evidenceIds, recordExecution, replay);
    return recordExecution ? (await executeCompositionConditioning(client, release, evidenceIds, replay)).execution :
      conditionComposition(client, release, evidenceIds);
  }
  if (release.snapshot.structuralModel) {
    if (release.snapshot.gaussianMeasurements && release.snapshot.ordinalMeasurements) {
      return conditionMixedRelease(release, selectedStructuralEvidenceIds(query), recordExecution, replay);
    }
    if (release.snapshot.ordinalMeasurement || release.snapshot.ordinalMeasurements) {
      return conditionOrdinalRelease(release, selectedStructuralEvidenceIds(query), recordExecution, replay);
    }
    if (!release.snapshot.gaussianMeasurement && !release.snapshot.gaussianMeasurements) {
      throw new KnowledgeWriteError(422, "The release has no Gaussian measurement model.");
    }
    const evidenceIds = selectedStructuralEvidenceIds(query);
    return recordExecution ? executeStructuralConditioning(release, evidenceIds, replay).execution :
      conditionStructuralRelease(release, evidenceIds);
  }
  if (release.snapshot.binaryFactorGraph || release.snapshot.measurement) {
    return conditionReleasedBinary(client, release, query, replay);
  }
  if (recordExecution) {
    throw new KnowledgeWriteError(422, "Execution records require a released binary or linear-Gaussian model.");
  }
  return inferHousingToy(release, await getHousingEvidence(client, query));
}
