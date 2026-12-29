import "server-only";

import type { PoolClient } from "pg";
import type { GaussianJoint } from "./compiler-types";
import { compositionMeasurements, selectCompositionEvidence } from "./composition-inference";
import { compileCompositionJoint, compositionInferenceMethod, conditionCompositionJoint } from "./composition-joint";
import { gaussianMeasurementVariableId } from "./inference-engine";
import { equationVariableKey, structuralVariableKey, linearGaussianVariableLimit } from "./linear-gaussian";
import { readCompositionManifest, readCompositionVariable } from "./model-composition";
import { resolveComposition } from "./releases";
import { compositionEvidenceCoverageVersion } from "./model-composition-types";
import { KnowledgeWriteError, checkFields, finiteNumber, list, object, slug, string, uuid } from "./write-input";

type AssembledComposition = Awaited<ReturnType<typeof resolveComposition>>;
type Factor = AssembledComposition["factors"][number];
type ComponentMeasurement = AssembledComposition["components"][number]["gaussianMeasurements"][number];
type VariablePin = ReturnType<typeof readCompositionVariable>;

function draftInputs(value: unknown) {
  const input = object(value);
  checkFields(input, ["composition", "evidenceIds", "outcomes", "scenarios"], "Composition draft");
  const composition = readCompositionManifest(input.composition);
  const rawEvidence = input.evidenceIds === undefined ? [] : input.evidenceIds;
  if (!Array.isArray(rawEvidence) || rawEvidence.length > linearGaussianVariableLimit) {
    throw new KnowledgeWriteError(400, "Supply up to 64 pinned evidence IDs.");
  }
  const evidenceIds = rawEvidence.map((id) => uuid({ id }, "id"));
  if (new Set(evidenceIds).size !== evidenceIds.length) {
    throw new KnowledgeWriteError(400, "Evidence IDs must be distinct.");
  }
  const outcomes = input.outcomes === undefined ? [] : list(input, "outcomes", (outcome) => {
    checkFields(outcome, ["variable", "observationEntityId"], "Forecast outcome");
    return {
      variable: readCompositionVariable(outcome.variable, composition.version === 4),
      ...(outcome.observationEntityId !== undefined && { observationEntityId: uuid(outcome, "observationEntityId") }),
    };
  });
  if (outcomes.length > 16 || new Set(outcomes.map(({ variable, observationEntityId }) =>
    `${variable.releaseId}/${structuralVariableKey(variable)}/${observationEntityId ?? ""}`)).size !== outcomes.length) {
    throw new KnowledgeWriteError(400, "Supply up to 16 distinct forecast outcomes.");
  }
  const scenarios = input.scenarios === undefined ? [] : list(input, "scenarios", (scenario) => {
    checkFields(scenario, ["id", "label", "assumptions", "inputs"], "Scenario");
    const inputs = list(scenario, "inputs", (entry) => {
      checkFields(entry, ["variable", "unit", "mean", "variance"], "Scenario input");
      const variance = entry.variance === undefined ? undefined : finiteNumber(entry, "variance");
      if (variance !== undefined && variance <= 0) throw new KnowledgeWriteError(400, "Scenario variance must be positive.");
      return {
        variable: readCompositionVariable(entry.variable, composition.version === 4), unit: string(entry, "unit", 100), mean: finiteNumber(entry, "mean"),
        ...(variance !== undefined && { variance }),
      };
    });
    if (!inputs.length || inputs.length > linearGaussianVariableLimit ||
        new Set(inputs.map(({ variable }) => structuralVariableKey(variable))).size !== inputs.length) {
      throw new KnowledgeWriteError(400, "Each scenario must change one or more distinct input variables.");
    }
    return { id: slug(scenario, "id"), label: string(scenario, "label", 250), assumptions: string(scenario, "assumptions"), inputs };
  });
  if (scenarios.length > 8 || new Set(scenarios.map(({ id }) => id)).size !== scenarios.length) {
    throw new KnowledgeWriteError(400, "Supply up to eight scenarios with distinct IDs.");
  }
  return { composition, evidenceIds, outcomes, scenarios };
}

function resolveFactor(factors: ReadonlyMap<string, Factor>, pin: VariablePin) {
  const factor = factors.get(structuralVariableKey(pin));
  if (!factor || factor.source.releaseId !== pin.releaseId) {
    throw new KnowledgeWriteError(422, "Each scenario input and outcome must pin a selected constituent variable.");
  }
  return factor;
}

function forecast(joint: GaussianJoint, index: number, measurement?: ComponentMeasurement) {
  const { intercept = 0, loading = 1, variance: observationVariance = 0 } = measurement ?? {};
  const mean = intercept + loading * joint.mean[index];
  const variance = loading ** 2 * joint.covariance[index][index] + observationVariance;
  const radius = 1.959963984540054 * Math.sqrt(variance);
  if (![mean - radius, mean + radius].every(Number.isFinite)) {
    throw new KnowledgeWriteError(422, "A scenario must yield finite forecast intervals.");
  }
  return { mean, variance, predictiveInterval95: { lower: mean - radius, upper: mean + radius } };
}

export async function evaluateCompositionDraft(client: Pick<PoolClient, "query">, value: unknown) {
  const inputs = draftInputs(value);
  const compiled = await resolveComposition(client, inputs.composition, compositionEvidenceCoverageVersion);
  const indexing = inputs.composition.version === 4 ? { timeIndexed: true as const } : {};
  const factors = new Map(compiled.factors.map((factor) => [equationVariableKey(factor.equation, indexing), factor]));
  const indexByVariable = new Map(compiled.joint.entityIds.map((id, index) => [id, index]));
  const evidence = selectCompositionEvidence(compiled.evidence, inputs.evidenceIds);
  const measurements = compositionMeasurements(compiled.components, evidence);
  const forecasts = inputs.outcomes.map((outcome) => {
    const factor = resolveFactor(factors, outcome.variable);
    const index = indexByVariable.get(structuralVariableKey(outcome.variable))!;
    let measurement: ComponentMeasurement | undefined;
    if (outcome.observationEntityId) {
      measurement = compiled.components.find(({ release }) => release.id === outcome.variable.releaseId)?.gaussianMeasurements
        .find((channel) => gaussianMeasurementVariableId(channel) === structuralVariableKey(outcome.variable) &&
          (channel.observationTarget ?? channel.target).entityId === outcome.observationEntityId);
      if (!measurement) throw new KnowledgeWriteError(422, "The forecast observation must match a pinned measurement of its variable.");
    }
    const unit = measurement?.unit ?? factor.equation.contract?.unit;
    return { ...outcome, index, measurement, unit };
  });
  const run = (distribution: ReturnType<typeof compileCompositionJoint>) => {
    const { posterior, evidenceScore } = conditionCompositionJoint(distribution, evidence, measurements);
    return { posterior, evidenceScore, forecasts: forecasts.map(({ index, measurement, unit, ...outcome }) => ({
      ...outcome, unit, variableSource: factors.get(structuralVariableKey(outcome.variable))!.source,
      ...(measurement && { measurementSource: measurement.source }),
      ...(distribution.mixture && { intervalMethod: "moment-matched-normal" as const }),
      ...forecast(posterior, index, measurement),
    })) };
  };

  const baseline = run(compiled);
  const scenarios = inputs.scenarios.map(({ id, inputs: overrides }) => {
    const overridesByVariable = new Map(overrides.map((override) => {
      const { equation } = resolveFactor(factors, override.variable);
      if (equation.parents.length || !equation.contract || equation.contract.unit !== override.unit) {
        throw new KnowledgeWriteError(422, `Scenario "${id}" requires unmapped root inputs with their pinned units.`);
      }
      return [structuralVariableKey(override.variable), override] as const;
    }));
    const scenarioFactors = compiled.factors.map((factor) => {
      const { equation } = factor;
      const override = overridesByVariable.get(equationVariableKey(equation, indexing));
      return override ? { ...factor, equation: { ...equation, intercept: override.mean,
        noiseVariance: override.variance ?? equation.noiseVariance } } : factor;
    });
    const result = run(compileCompositionJoint(scenarioFactors, indexing));
    return { id, ...result, forecasts: result.forecasts.map((estimate, index) => {
      const meanChange = estimate.mean - baseline.forecasts[index].mean;
      const varianceChange = estimate.variance - baseline.forecasts[index].variance;
      if (!Number.isFinite(meanChange) || !Number.isFinite(varianceChange)) {
        throw new KnowledgeWriteError(422, "Scenario changes from baseline must be finite.");
      }
      return { ...estimate, meanChange, varianceChange };
    }) };
  });

  return {
    kind: "composition-draft", method: compositionInferenceMethod(compiled), inputs, validation: compiled.validation,
    variables: compiled.variables, factors: compiled.factors, evidence, measurements, baseline, scenarios,
  };
}
