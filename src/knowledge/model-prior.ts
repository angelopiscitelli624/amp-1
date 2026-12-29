import { KnowledgeWriteError, string } from "./write-input";

export type ModelPrior = { numerator: number; rationale: string; reversed?: boolean };
export type StoredModelPrior = { releaseId: string; probability: number; rationale: string };

export const equalModelPriorRationale = "Equal model weight by default.";

export function recordModelPrior(numeratorReleaseId: string, denominatorReleaseId: string, prior?: ModelPrior) {
  return prior ? {
    kind: "specified" as const,
    releaseId: prior.reversed ? denominatorReleaseId : numeratorReleaseId,
    probability: prior.numerator,
    rationale: prior.rationale,
  } : { kind: "equal-default" as const, probability: 0.5, rationale: equalModelPriorRationale };
}

export function orientModelPrior(prior: StoredModelPrior, numeratorReleaseId: string): ModelPrior {
  // Keep the original probability so reversing a very small prior does not round it away.
  return { numerator: prior.probability, rationale: prior.rationale, reversed: prior.releaseId !== numeratorReleaseId };
}

export function readModelPrior(query: URLSearchParams): ModelPrior | undefined {
  const probabilities = query.getAll("numeratorModelPrior");
  const rationales = query.getAll("modelPriorRationale");
  if (probabilities.length === 0 && rationales.length === 0) return undefined;
  if (probabilities.length !== 1 || rationales.length !== 1) {
    throw new KnowledgeWriteError(400, "Supply exactly one numeratorModelPrior and one modelPriorRationale together.");
  }
  const raw = probabilities[0].trim();
  const numerator = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ? Number(raw) : NaN;
  return parseModelPrior(numerator, rationales[0]);
}

export function parseModelPrior(numerator: unknown, rationale: unknown): ModelPrior | undefined {
  if (numerator === undefined && rationale === undefined) return undefined;
  if (numerator === undefined || rationale === undefined) {
    throw new KnowledgeWriteError(400, "Supply numeratorModelPrior and modelPriorRationale together.");
  }
  if (typeof numerator !== "number" || !(numerator > 0 && numerator < 1)) {
    throw new KnowledgeWriteError(400, "numeratorModelPrior must be a probability strictly between 0 and 1.");
  }
  return { numerator, rationale: string({ modelPriorRationale: rationale }, "modelPriorRationale", 2_000) };
}

export function modelSupportFromLogBayesFactor(logBayesFactor: number, prior?: ModelPrior) {
  const probability = prior?.numerator ?? 0.5;
  const logPriorOdds = Math.log(probability) - Math.log1p(-probability);
  const logPosteriorOdds = logBayesFactor + (prior?.reversed ? -logPriorOdds : logPriorOdds);
  const posteriorTail = Math.exp(-Math.abs(logPosteriorOdds));
  const largerPosterior = 1 / (1 + posteriorTail);
  const smallerPosterior = posteriorTail / (1 + posteriorTail);
  return {
    modelPriors: prior?.reversed
      ? { numerator: 1 - probability, denominator: probability }
      : { numerator: probability, denominator: 1 - probability },
    ...(prior && { modelPriorRationale: prior.rationale }),
    modelPosteriors: {
      numerator: logPosteriorOdds >= 0 ? largerPosterior : smallerPosterior,
      denominator: logPosteriorOdds >= 0 ? smallerPosterior : largerPosterior,
    },
  };
}
