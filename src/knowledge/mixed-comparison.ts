import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { comparisonScoring, recordComparisonInputs } from "./comparison-inputs";
import { modelSupportUncertainty } from "./comparison-uncertainty";
import { compositionConditioningResult, executePreparedCompositionConditioning, prepareCompositionConditioning } from "./composition-inference";
import { executeMixedConditioning, prepareMixedConditioning } from "./mixed-inference";
import { modelSupportFromLogBayesFactor, type ModelPrior } from "./model-prior";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

type Reader = Pick<PoolClient, "query">;

async function prepareCandidate(client: Reader, release: ScientificRelease, evidenceIds: string[]) {
  if (release.snapshot.composition) {
    const prepared = await prepareCompositionConditioning(client, release, evidenceIds);
    return { records: prepared.evidence, split: prepared.split,
      condition: () => compositionConditioningResult(executePreparedCompositionConditioning(prepared)) };
  }
  const prepared = prepareMixedConditioning(release, evidenceIds);
  return { records: prepared.records, split: prepared.split, condition: () => executeMixedConditioning(prepared).result };
}

export async function compareMixedReleases(
  client: Reader, numerator: ScientificRelease, denominator: ScientificRelease, evidenceIds: string[], modelPrior?: ModelPrior,
) {
  if (numerator.id === denominator.id) throw new KnowledgeWriteError(400, "Specify two distinct release IDs.");
  if (Boolean(numerator.snapshot.composition) !== Boolean(denominator.snapshot.composition)) {
    throw new KnowledgeWriteError(422, "Compare composed releases with another composed release.");
  }
  const left = await prepareCandidate(client, numerator, evidenceIds);
  const right = await prepareCandidate(client, denominator, evidenceIds);
  if (!isDeepStrictEqual(left.records, right.records)) {
    throw new KnowledgeWriteError(422, "Compare mixed releases using the same pinned dataset evidence.");
  }
  if (!isDeepStrictEqual(left.split?.signatures, right.split?.signatures)) {
    throw new KnowledgeWriteError(422, "Compare mixed releases using the same measurement calibrations.");
  }
  if (!left.split?.gaussian.length || !left.split.ordinal.length) {
    throw new KnowledgeWriteError(400, "Select at least one Gaussian and one ordinal observation for mixed comparison.");
  }
  const first = left.condition();
  const second = right.condition();
  const logBayesFactor = first.evidenceScore.value - second.evidenceScore.value;
  if (!Number.isFinite(logBayesFactor)) {
    throw new KnowledgeWriteError(422, "The mixed log Bayes factor is outside the supported numeric range.");
  }
  const bayesFactor = Math.exp(logBayesFactor);
  return {
    inputs: recordComparisonInputs(comparisonScoring.mixed, first.release, second.release, left.records, modelPrior,
      new Set(left.split.ordinal.map(({ id }) => id))),
    ...modelSupportUncertainty("mixed", { numerator: true, denominator: true }),
    evidenceIds,
    numerator: first,
    denominator: second,
    comparison: {
      logBayesFactor,
      bayesFactor: Number.isFinite(bayesFactor) ? bayesFactor : null,
      ...modelSupportFromLogBayesFactor(logBayesFactor, modelPrior),
    },
  };
}
