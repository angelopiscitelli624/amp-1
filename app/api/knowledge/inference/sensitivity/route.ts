import { getHousingJointInputs } from "@/src/knowledge/housing-joint-inputs";
import { compareHousingModels, housingSensitivityMetricContext } from "@/src/knowledge/model-comparison";
import { releaseResponse } from "@/src/knowledge/release-read";
import type { ModelSensitivity, ScientificModelSensitivity } from "@/src/knowledge/sensitivity-types";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
const tieTolerance = 1e-12;

function probability(query: URLSearchParams, key: string, fallback: number) {
  const value = query.get(key);
  if (value === null) return fallback;
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || number < 0 || number > 1) {
    throw new KnowledgeWriteError(400, `${key} must be a number from 0 to 1.`);
  }
  return number;
}

function favored(value: number, threshold: number) {
  if (Math.abs(value - threshold) < tieTolerance) return "tie";
  return value > threshold ? "supply" : "demand";
}

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse(async (client): Promise<ModelSensitivity | ScientificModelSensitivity> => {
    const { releases, evidence: records } = await getHousingJointInputs(client, query);
    const [supply, financing] = records;
    const inputs = {
      supplyPrior: probability(query, "supplyPrior", 0.5),
      supplyActive: probability(query, "supplyActive", supply.likelihood.active),
      supplyInactive: probability(query, "supplyInactive", supply.likelihood.inactive),
      financingActive: probability(query, "financingActive", financing.likelihood.active),
      financingInactive: probability(query, "financingInactive", financing.likelihood.inactive),
    };
    if ((inputs.supplyActive === 0 && inputs.supplyInactive === 0) ||
        (inputs.financingActive === 0 && inputs.financingInactive === 0)) {
      throw new KnowledgeWriteError(422, "Each recorded outcome must be possible in at least one state.");
    }
    const likelihoodOverrides = new Map([
      [supply.id, { active: inputs.supplyActive, inactive: inputs.supplyInactive }],
      [financing.id, { active: inputs.financingActive, inactive: inputs.financingInactive }],
    ]);
    const { modelComparison: comparison } = compareHousingModels(releases, records, {
      supplyPrior: inputs.supplyPrior, likelihoodOverrides,
    });
    const breakEvenSupplyPrior = 1 / (1 + comparison.bayesFactorSupplyOverDemand);
    const result: ModelSensitivity = {
      inputs, evidence: { supply, financing }, comparison, breakEvenSupplyPrior,
      evidenceFavors: favored(comparison.bayesFactorSupplyOverDemand, 1),
      posteriorFavors: favored(comparison.supply.posterior, 0.5),
    };
    return query.get("format") === "scientific-v1"
      ? { ...result, metricContext: housingSensitivityMetricContext(result, tieTolerance) } : result;
  });
}
