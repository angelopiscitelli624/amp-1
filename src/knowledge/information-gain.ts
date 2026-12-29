import "server-only";

import type { ObservationEvidence } from "./evidence-types";
import { entropyBits } from "./entropy";
import type { HousingInformationGain } from "./information-gain-types";
import type { ToyInference } from "./inference-types";
import { compareHousingModels } from "./model-comparison";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

function entropy({ supply, demand }: { supply: number; demand: number }) {
  return entropyBits([supply, demand]);
}

export function rankHousingObservations(
  releases: Record<"supply" | "demand", ScientificRelease>, evidence: ObservationEvidence[],
  followUps: { kind: "supply" | "financing"; record: ObservationEvidence }[] = [],
): HousingInformationGain {
  const conditionedOn = [...evidence, ...followUps.map(({ record }) => record)];
  const { supply, demand, modelComparison: baseline } = compareHousingModels(releases, conditionedOn);
  const weights = { supply: baseline.supply.posterior, demand: baseline.demand.posterior };
  const baselineEntropyBits = entropy(weights);

  function burdenEntity(release: ScientificRelease) {
    const entity = release.snapshot.entities.find(({ kind }) => kind === "problem");
    if (!entity) throw new KnowledgeWriteError(422, "The released housing burden definition is missing.");
    return entity.id;
  }

  function target(model: ToyInference, entityId: string) {
    const marginal = model.marginals.find(({ source }) => source.entityId === entityId);
    if (!marginal) throw new KnowledgeWriteError(422, "A candidate observation target is missing from the toy model.");
    return { source: marginal.source, posteriorActive: marginal.posteriorActive };
  }

  const burdenTargets = { supply: burdenEntity(releases.supply), demand: burdenEntity(releases.demand) };
  const candidates = [
    ...(["supply", "financing"] as const).map((kind, index) => ({
      kind,
      id: `repeat-${kind}-signal`,
      label: kind === "supply" ? "Repeat supply-constraint signal" : "Repeat financing-pressure signal",
      evidenceId: evidence[index].id,
      positiveLikelihood: evidence[index].likelihood,
      rationale: "Use the stored signal calibration for a fresh, conditionally independent reading.",
      entities: { supply: evidence[index].target.entityId, demand: evidence[index].target.entityId },
    })).filter(({ kind }) => !followUps.some((followUp) => followUp.kind === kind)),
    {
      id: "housing-cost-burden-check", label: "Housing-cost burden check", evidenceId: null,
      positiveLikelihood: { active: 0.9, inactive: 0.1 },
      rationale: "Illustrative high-accuracy reading of each framework’s released burden definition.",
      entities: burdenTargets,
    },
    {
      id: "uninformative-control", label: "Uninformative control", evidenceId: null,
      positiveLikelihood: { active: 0.5, inactive: 0.5 },
      rationale: "A fair coin produces the same outcome probabilities in both states.",
      entities: burdenTargets,
    },
  ].map(({ id, label, evidenceId, positiveLikelihood, rationale, entities }) => {
    const targets = { supply: target(supply, entities.supply), demand: target(demand, entities.demand) };
    const predictPositive = (active: number) =>
      positiveLikelihood.inactive + (positiveLikelihood.active - positiveLikelihood.inactive) * active;
    const positive = { supply: predictPositive(targets.supply.posteriorActive), demand: predictPositive(targets.demand.posteriorActive) };
    const outcomes = (["positive", "negative"] as const).map((value) => {
      const probabilityByModel = value === "positive" ? positive : { supply: 1 - positive.supply, demand: 1 - positive.demand };
      const mass = { supply: weights.supply * probabilityByModel.supply, demand: weights.demand * probabilityByModel.demand };
      const probability = mass.supply + mass.demand;
      const modelPosterior = probability === 0 ? null : probabilityByModel.supply === probabilityByModel.demand ? weights :
        { supply: mass.supply / probability, demand: mass.demand / probability };
      return { value, probabilityByModel, probability, modelPosterior };
    });
    const expectedEntropyBits = outcomes.reduce((bits, { probability, modelPosterior }) =>
      modelPosterior ? bits + probability * entropy(modelPosterior) : bits, 0);
    return {
      id, label, calibration: { evidenceId, positiveLikelihood, rationale }, targets, outcomes, expectedEntropyBits,
      informationGainBits: positive.supply === positive.demand ? 0 : Math.max(0, baselineEntropyBits - expectedEntropyBits),
    };
  }).sort((left, right) => right.informationGainBits - left.informationGainBits || left.id.localeCompare(right.id));

  return { version: 1, method: "expected-model-entropy-reduction", baseline, evidence: conditionedOn, baselineEntropyBits, candidates };
}
