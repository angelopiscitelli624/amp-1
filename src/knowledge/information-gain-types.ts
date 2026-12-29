import type { ObservationEvidence } from "./evidence-types";
import type { BayesianModelComparison, ToyInference } from "./inference-types";

type ModelProbabilities = Record<"supply" | "demand", number>;

export type HousingInformationGain = {
  version: 1;
  method: "expected-model-entropy-reduction";
  baseline: BayesianModelComparison;
  evidence: ObservationEvidence[];
  baselineEntropyBits: number;
  candidates: {
    id: string;
    label: string;
    calibration: { evidenceId: string | null; positiveLikelihood: ObservationEvidence["likelihood"]; rationale: string };
    targets: Record<"supply" | "demand", { source: ToyInference["marginals"][number]["source"]; posteriorActive: number }>;
    outcomes: {
      value: "positive" | "negative";
      probabilityByModel: ModelProbabilities;
      probability: number;
      modelPosterior: ModelProbabilities | null;
    }[];
    expectedEntropyBits: number;
    informationGainBits: number;
  }[];
};

export type HousingFollowUp = {
  before: BayesianModelComparison;
  completed: { candidate: HousingInformationGain["candidates"][number]; evidenceId: string };
  after: HousingInformationGain;
};
