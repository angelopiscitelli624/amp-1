export const aduScenarioDefaults = { uptake: 1_600, financingShift: 0 };
export type AduScenarioInputs = typeof aduScenarioDefaults;

export const aduScenarioLimits = {
  uptake: { min: 0, max: 4_000, step: 100 },
  financingShift: { min: -2, max: 2, step: 0.25 },
};

export type AduScenario = {
  observed: number;
  stock: { recent: number; total: number };
  models: {
    releaseId: string;
    label: string;
    referenceMean: number;
    pinnedMean: number;
    recentStockResponse: number;
    financingResponse: number;
    predictionRadius: number;
  }[];
};

export function projectAduScenario(scenario: AduScenario, uptake: number, financingShift: number) {
  const { recent, total } = scenario.stock;
  const stockShareChange = 100 * ((recent + uptake) / (total + uptake) - recent / total);
  return scenario.models.map((model) => {
    const mean = model.referenceMean + stockShareChange * model.recentStockResponse + financingShift * model.financingResponse;
    return {
      ...model,
      mean,
      lower: mean - model.predictionRadius,
      upper: mean + model.predictionRadius,
      changeFromPinned: mean - model.pinnedMean,
      gapFromObserved: mean - scenario.observed,
    };
  });
}
