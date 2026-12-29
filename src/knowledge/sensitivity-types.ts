import type { ObservationEvidence } from "./evidence-types";
import type { BayesianModelComparison } from "./inference-types";
import type { housingSensitivityMetricContext } from "./model-comparison";

export type SensitivityInputs = {
  supplyPrior: number;
  supplyActive: number;
  supplyInactive: number;
  financingActive: number;
  financingInactive: number;
};

export type ModelSensitivity = {
  inputs: SensitivityInputs;
  evidence: { supply: ObservationEvidence; financing: ObservationEvidence };
  comparison: BayesianModelComparison;
  breakEvenSupplyPrior: number;
  evidenceFavors: "supply" | "demand" | "tie";
  posteriorFavors: "supply" | "demand" | "tie";
};

export type ScientificModelSensitivity = ModelSensitivity & { metricContext: ReturnType<typeof housingSensitivityMetricContext> };
