import type { ClaimFactor, CompiledFactorGraph, FactorVariable } from "./compiler-types";
import type { HousingEvidenceScenario, ObservationEvidence } from "./evidence-types";
import type { compareHousingModelsWithMetadata } from "./model-comparison";
import type { ScientificRelease } from "./release-types";

export const housingToyFixtures = {
  supply: { framework: "supply-constraints", revision: 2 },
  demand: { framework: "demand-and-financing", revision: 1 },
} as const;

export function housingToyKind({ snapshot }: ScientificRelease) {
  if (snapshot.structuralModel || snapshot.composition || snapshot.domain.slug !== "housing-affordability") return undefined;
  return (["supply", "demand"] as const).find((kind) => {
    const fixture = housingToyFixtures[kind];
    return snapshot.framework.slug === fixture.framework && snapshot.framework.revision === fixture.revision;
  });
}

type InferenceObservation = {
  id: string;
  label: string;
  variableId: string;
  source: FactorVariable["source"];
  likelihood: { active: number; inactive: number };
  probability: number;
  evidence: ObservationEvidence;
};

export type ToyInference = {
  model: { id: "housing-supply-toy" | "housing-demand-toy"; version: 1 | 2; method: "exact-enumeration"; assignments: number };
  release: CompiledFactorGraph["release"];
  compiler: CompiledFactorGraph["compiler"];
  factors: (Pick<ClaimFactor, "id" | "label" | "source" | "participants"> & {
    weight: { whenAllActive: number; otherwise: number };
  })[];
  observation: InferenceObservation;
  observations: InferenceObservation[];
  evidenceProbability: number;
  logEvidenceProbability: number;
  likelihoodCombination: "conditional-independence";
  marginals: (Pick<FactorVariable, "id" | "label" | "source"> & {
    priorActive: number;
    activeMeaning: string;
    baselineActive: number;
    posteriorActive: number;
  })[];
};

export type ToyInferenceComparison = {
  supply: ToyInference;
  demand: ToyInference;
  modelComparison: BayesianModelComparison;
};

export type ModelSupport = {
  release: ToyInference["release"];
  model: ToyInference["model"];
  prior: number;
  evidenceProbability: number;
  logEvidenceProbability: number;
  posterior: number;
};

export type BayesianModelComparison = {
  evidenceIds: string[];
  bayesFactorSupplyOverDemand: number;
  supply: ModelSupport;
  demand: ModelSupport;
};

export type HousingModelComparisonOverview = {
  evidence: ObservationEvidence[];
  scenarios: Record<HousingEvidenceScenario, BayesianModelComparison>;
};

export type ScientificHousingComparison = ReturnType<typeof compareHousingModelsWithMetadata>;
