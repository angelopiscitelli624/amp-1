import "server-only";

import type { ReleasedBinaryFactor } from "./binary-factor-types";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

export const studyArms = ["comparison", "intervention"] as const;
export type StudyArm = typeof studyArms[number];
type ObservationFactor = Extract<ReleasedBinaryFactor, { kind: "observation" }>;

export function studyModel(release: ScientificRelease) {
  const factors = release.snapshot.binaryFactorGraph?.factors ?? [];
  const potentials = factors.filter((factor) => factor.kind === "potential");
  const prior = potentials.find(({ scope }) => scope.length === 1);
  const assignment = release.snapshot.entities.find(({ id }) => id === prior?.scope[0].entityId);
  if (!prior || assignment?.kind !== "intervention" || prior.weights[0] !== 0.5 || prior.weights[1] !== 0.5 ||
      (potentials.length !== 2 && potentials.length !== 3)) return null;

  const conditionals = potentials.filter(({ scope, weights }) => scope.length === 2 &&
    Math.abs(weights[0] + weights[1] - 1) <= 1e-12 && Math.abs(weights[2] + weights[3] - 1) <= 1e-12);
  const initial = conditionals.find(({ scope }) => scope[0].entityId === assignment.id);
  if (!initial || conditionals.length !== potentials.length - 1) return null;
  const terminal = conditionals.find(({ scope }) => scope[0].entityId === initial.scope[1].entityId);
  const receipt = terminal && release.snapshot.entities.find(({ id }) => id === initial.scope[1].entityId);
  if (conditionals.length === 2 && (receipt?.kind !== "mechanism" || !terminal || terminal.scope[1].entityId === assignment.id)) return null;
  const conditional = terminal ?? initial;
  const outcomes = factors.filter((factor): factor is ObservationFactor =>
    factor.kind === "observation" && factor.scope.length === 1 && factor.scope[0].entityId === conditional.scope[1].entityId,
  );
  if (!outcomes.length || factors.length !== potentials.length + outcomes.length) return null;
  return { prior, assignment, conditional, outcomes, receipt: receipt ? { entity: receipt, conditional: initial } : null };
}

export function forecastIntervention(release: ScientificRelease, operationalizationId: string) {
  const model = studyModel(release);
  const outcome = model?.outcomes.find(({ operationalization }) => operationalization.id === operationalizationId);
  if (!model || !outcome) {
    throw new KnowledgeWriteError(422, "The study requires a balanced assignment root, a directed path to the outcome, and its scoring procedure.");
  }
  const [inactive, active] = outcome.positiveLikelihood;
  const outcomePositive = [0, 2].map((index) =>
    model.conditional.weights[index] * inactive + model.conditional.weights[index + 1] * active);
  const receiptWeights = model.receipt?.conditional.weights;
  const [comparison, intervention] = receiptWeights ? [0, 2].map((index) =>
    receiptWeights[index] * outcomePositive[0] + receiptWeights[index + 1] * outcomePositive[1]) : outcomePositive;
  return {
    method: { kind: "binary-randomized-root", version: 1 } as const,
    releaseSha256: release.snapshotSha256,
    positiveProbability: { comparison, intervention },
    riskDifference: intervention - comparison,
  };
}
