import { compareCompiledBinaryReleases, compileBinaryRelease, type BinaryFollowUpFactor } from "./binary-model-comparison";
import { entropyBits } from "./entropy";
import type { BinaryMeasurementObservation } from "./measurement-types";
import type { ModelPrior } from "./model-prior";
import type { ScientificRelease } from "./release-types";

const values = ["positive", "negative"] as const;
export const binaryInformationGainMethod = { kind: "expected-model-entropy-reduction", version: 1 } as const;

function predict(factor: BinaryFollowUpFactor) {
  const stateProbabilities = factor.posteriorScopeProbabilities;
  if (!stateProbabilities) return null;
  const [positive, negative] = values.map((value) => factor.weightsByOutcome[value].reduce(
    (probability, likelihood, index) => probability + likelihood * stateProbabilities[index], 0,
  ));
  const total = positive + negative;
  return { positive: positive / total, negative: negative / total };
}

export function rankBinaryObservations(
  numeratorRelease: ScientificRelease, denominatorRelease: ScientificRelease, evidence: BinaryMeasurementObservation[],
  completed: ReadonlySet<string> = new Set(), modelPrior?: ModelPrior,
) {
  const numerator = compileBinaryRelease(numeratorRelease);
  const denominator = compileBinaryRelease(denominatorRelease);
  const { binaryFactorGraph, measurement } = numeratorRelease.snapshot;
  const procedures = new Map(binaryFactorGraph?.factors.flatMap((factor) => factor.kind === "observation"
    ? [[factor.operationalization.id, factor.operationalization.procedure] as const] : []));
  if (measurement) procedures.set(measurement.operationalization.id, measurement.operationalization.procedure);
  const denominatorIds = new Set(denominator.binaryFactorGraph.factors.flatMap((factor) =>
    factor.kind === "observation" ? [factor.operationalizationId] : [],
  ));
  const sharedIds = new Set(numerator.binaryFactorGraph.factors.flatMap((factor) =>
    factor.kind === "observation" && denominatorIds.has(factor.operationalizationId) && !completed.has(factor.operationalizationId)
      ? [factor.operationalizationId] : [],
  ));
  const { comparison: baseline, numeratorFollowUps, denominatorFollowUps } =
    compareCompiledBinaryReleases(numerator, denominator, evidence, { followUpIds: sharedIds, modelPrior });
  const weights = { numerator: baseline.numerator.modelPosterior, denominator: baseline.denominator.modelPosterior };
  const baselineEntropyBits = entropyBits([weights.numerator, weights.denominator]);

  const candidates = Array.from(sharedIds, (operationalizationId) => {
    const numeratorFactor = numeratorFollowUps.get(operationalizationId)!;
    const denominatorFactor = denominatorFollowUps.get(operationalizationId)!;
    const predictions = { numerator: predict(numeratorFactor), denominator: predict(denominatorFactor) };
    const outcomes = values.map((value) => {
      const probabilityByModel = { numerator: predictions.numerator?.[value] ?? null, denominator: predictions.denominator?.[value] ?? null };
      const numeratorMass = weights.numerator * (probabilityByModel.numerator ?? 0);
      const denominatorMass = weights.denominator * (probabilityByModel.denominator ?? 0);
      const probability = numeratorMass + denominatorMass;
      const modelPosterior = probability === 0 ? null : probabilityByModel.numerator === probabilityByModel.denominator ? weights :
        { numerator: numeratorMass / probability, denominator: denominatorMass / probability };
      return { value, probabilityByModel, probability, modelPosterior };
    });
    const expectedEntropyBits = outcomes.reduce((bits, { probability, modelPosterior }) =>
      modelPosterior ? bits + probability * entropyBits([modelPosterior.numerator, modelPosterior.denominator]) : bits, 0,
    );
    const informationGainBits = predictions.numerator?.positive === predictions.denominator?.positive ? 0 :
      Math.max(0, baselineEntropyBits - expectedEntropyBits);
    return {
      operationalizationId, label: numeratorFactor.label, procedure: procedures.get(operationalizationId)!,
      factors: { numerator: numeratorFactor, denominator: denominatorFactor },
      outcomes, expectedEntropyBits, informationGainBits,
    };
  }).sort((left, right) => right.informationGainBits - left.informationGainBits ||
    left.label.localeCompare(right.label, "en") || left.operationalizationId.localeCompare(right.operationalizationId, "en"));

  const canAcquire = candidates.length > 0 && candidates[0].informationGainBits > 0;
  return { method: binaryInformationGainMethod, baseline, baselineEntropyBits, candidates, canAcquire };
}
