import { compileFactorGraph, releasedVariable } from "./compiler";
import type { ObservationEvidence } from "./evidence-types";
import { housingToyKind, type ToyInference } from "./inference-types";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

// These scenario parameters are illustrative and versioned separately from the release.
const supply = "definition:64acca8f-e4f7-5b70-b935-13df70f9800a:1";
const housing = "definition:4fa6fc7d-8902-ec51-a9ff-97208c556cc6:1";
const reform = "definition:e1973e45-2f02-4e80-0258-03c9961c555c:1";
const demandHousing = "definition:7c32ea83-1f79-1377-9b31-c7e0b48ef0cb:1";
const financing = "definition:9d96365f-73b2-1fe1-8775-12b8e4b0e8cb:1";
const supplyPrior = { priorActive: 0.30, activeMeaning: "Supply constraints are present" };
const housingPrior = { priorActive: 0.40, activeMeaning: "Housing-cost burden is elevated" };
const financingPrior = { priorActive: 0.30, activeMeaning: "Financing pressure is elevated" };
const models = {
  supply: {
    id: "housing-supply-toy",
    version: 2,
    isolated: financing,
    priors: new Map([
      [supply, supplyPrior], [housing, housingPrior], [financing, financingPrior],
      [reform, { priorActive: 0.25, activeMeaning: "Permit reform scenario is active" }],
    ]),
    weights: new Map([
      ["claim:122fd333-81fb-6c20-04d5-5438e324d9ab:2", { scope: [supply, housing], whenAllActive: 3, otherwise: 1 }],
      ["claim:ec0387a6-b886-352e-b971-8ecc934c7958:1", { scope: [supply, housing, reform], whenAllActive: 0.5, otherwise: 1 }],
    ]),
  },
  demand: {
    id: "housing-demand-toy",
    version: 1,
    isolated: supply,
    priors: new Map([
      [supply, supplyPrior], [demandHousing, housingPrior],
      [financing, financingPrior],
    ]),
    weights: new Map([
      ["claim:0f2077a3-e6ad-41e9-a35c-190f8e005d07:1", { scope: [financing, demandHousing], whenAllActive: 3, otherwise: 1 }],
    ]),
  },
} as const;
export function inferHousingToy(
  release: ScientificRelease,
  evidence: ObservationEvidence[],
  likelihoodOverrides?: ReadonlyMap<string, ObservationEvidence["likelihood"]>,
): ToyInference {
  const kind = housingToyKind(release);
  if (!kind) {
    throw new KnowledgeWriteError(422, "The toy models are defined for housing supply revision 2 and demand-and-financing revision 1.");
  }

  const graph = compileFactorGraph(release);
  const model = models[kind];
  // Each release references the other model's mechanism as an isolated observation target.
  const index = release.snapshot.entities.findIndex(({ definition }) =>
    `definition:${definition.id}:${definition.revision}` === model.isolated);
  if (index < 0) throw new KnowledgeWriteError(422, "A shared observation definition is missing from the release.");
  const compiledVariables = [...graph.variables, releasedVariable(release.id, release.snapshot.entities[index], index)];
  if (compiledVariables.length !== model.priors.size || graph.factors.length !== model.weights.size) {
    throw new KnowledgeWriteError(422, "The compiled graph does not match the toy model.");
  }
  const variables = compiledVariables.map(({ id, label, source }) => {
    const prior = model.priors.get(id);
    if (!prior) {
      throw new KnowledgeWriteError(422, "A released definition does not match the toy model.");
    }
    return { id, label, source, ...prior };
  });
  const factors = graph.factors.map(({ id, label, source, participants }) => {
    const parameters = model.weights.get(id);
    if (!parameters || participants.length !== parameters.scope.length ||
        !parameters.scope.every((variableId) => participants.some((entry) => entry.variableId === variableId))) {
      throw new KnowledgeWriteError(422, "A released claim or its participants do not match the toy model.");
    }
    return { id, label, source, participants, weight: { whenAllActive: parameters.whenAllActive, otherwise: parameters.otherwise } };
  });
  const sensors = evidence.map((record) => {
    const target = record.target;
    const observed = variables.find(({ source }) => source.entityId === target.entityId &&
      source.definitionId === target.definitionId && source.revision === target.revision);
    if (!observed || record.domainId !== release.domainId || (observed.id !== supply && observed.id !== financing)) {
      throw new KnowledgeWriteError(422, "The evidence must target an exact shared supply or financing definition in the release.");
    }
    const likelihood = likelihoodOverrides?.get(record.id) ?? record.likelihood;
    return { record, observed, likelihood, scale: Math.max(likelihood.active, likelihood.inactive), predictiveMass: 0 };
  });
  if (sensors.length === 0 || new Set(evidence.map(({ id }) => id)).size !== sensors.length) {
    throw new KnowledgeWriteError(422, "Condition on one or more distinct evidence records.");
  }

  let baselineTotal = 0;
  let posteriorTotal = 0;
  const marginals = variables.map((variable) => ({ ...variable, baselineActive: 0, posteriorActive: 0 }));
  const assignments = 2 ** variables.length;
  for (let mask = 0; mask < assignments; mask += 1) {
    const active = new Set(variables.filter((_, index) => Boolean(mask & (1 << index))).map(({ id }) => id));
    let baseline = 1;
    for (const variable of variables) {
      baseline *= active.has(variable.id) ? variable.priorActive : 1 - variable.priorActive;
    }
    for (const { participants, weight } of factors) {
      baseline *= participants.every(({ variableId }) => active.has(variableId)) ? weight.whenAllActive : weight.otherwise;
    }
    let posterior = baseline;
    for (const sensor of sensors) {
      const likelihood = active.has(sensor.observed.id) ? sensor.likelihood.active : sensor.likelihood.inactive;
      sensor.predictiveMass += baseline * likelihood;
      posterior *= likelihood / sensor.scale;
    }
    baselineTotal += baseline;
    posteriorTotal += posterior;
    for (const marginal of marginals) {
      if (active.has(marginal.id)) {
        marginal.baselineActive += baseline;
        marginal.posteriorActive += posterior;
      }
    }
  }
  if (posteriorTotal === 0) {
    throw new KnowledgeWriteError(422, "The evidence outcomes cannot occur together under the toy model.");
  }
  for (const marginal of marginals) {
    marginal.baselineActive /= baselineTotal;
    marginal.posteriorActive /= posteriorTotal;
  }
  const observations = sensors.map(({ record, observed, likelihood, predictiveMass }) => ({
    id: record.slug, label: record.label, variableId: observed.id, source: observed.source,
    likelihood, probability: predictiveMass / baselineTotal, evidence: record,
  }));
  return {
    model: { id: model.id, version: model.version, method: "exact-enumeration", assignments },
    release: graph.release, compiler: graph.compiler, factors, marginals,
    observation: observations[0], observations,
    evidenceProbability: sensors.reduce((mass, { scale }) => mass * scale, posteriorTotal / baselineTotal),
    logEvidenceProbability: sensors.reduce((logMass, { scale }) => logMass + Math.log(scale), Math.log(posteriorTotal / baselineTotal)),
    likelihoodCombination: "conditional-independence",
  };
}
