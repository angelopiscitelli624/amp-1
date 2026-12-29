export type ObservationEvidence = {
  id: string;
  domainId: string;
  slug: string;
  kind: "simulated-binary-observation";
  label: string;
  observedValue: "positive" | "negative";
  target: { entityId: string; definitionId: string; revision: number };
  likelihood: { active: number; inactive: number };
  likelihoodRationale: string;
  provenance: { author: string; source: string; rationale: string; createdAt: string };
};
export const housingEvidenceScenarios = {
  supply: ["positive-supply-constraint-signal"],
  financing: ["positive-financing-pressure-signal"],
  both: ["positive-supply-constraint-signal", "positive-financing-pressure-signal"],
} as const;

export type HousingEvidenceScenario = keyof typeof housingEvidenceScenarios;

