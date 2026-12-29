import { entityDefinitionReference, executableEntityDefinitionReference } from "./definition-reference";
import type { Graph } from "./graph-types";
import { equationVariableKey, structuralVariableKey } from "./linear-gaussian";
import type { GaussianMeasurement, MeasurementChannel, StructuralModelRevision } from "./structural-model-types";
import {
  observationCoverageIssue, readObservationCoverage, readPopulation, readReferencePeriod, samePopulation,
  type MeasurementCoverage, type ObservationCoverage,
} from "./variable-contract";
import { checkFields, finiteNumber, KnowledgeWriteError, list, object, string, uuid } from "./write-input";

type Equation = StructuralModelRevision["specification"]["equations"][number];
type MeasurementTarget = Pick<MeasurementChannel, "target" | "observationTarget" | "targetReferencePeriod" | "targetPopulation">;

function equationCoverage(equation: Equation): ObservationCoverage | undefined {
  const { contract, referencePeriod } = equation;
  if (!contract || !referencePeriod) return undefined;
  const { population, geography, temporalResolution } = contract;
  return { population, geography, temporalResolution, referencePeriod };
}

function measurementCoverage(target: ObservationCoverage | undefined, input: Record<string, unknown>): MeasurementCoverage | undefined {
  if (!target) {
    if (input.coverageMapping !== undefined || input.unverifiedCoverage !== undefined) {
      throw new KnowledgeWriteError(422, "Measurement coverage requires a target variable contract and reference period.");
    }
    return undefined;
  }
  const coverage: MeasurementCoverage = { version: 1, target };
  if (input.coverageMapping !== undefined) {
    const mapping = object(input.coverageMapping);
    checkFields(mapping, ["sourceCoverage", "source", "rationale"], "Measurement coverage mapping");
    coverage.mapping = { sourceCoverage: readObservationCoverage(mapping.sourceCoverage),
      source: string(mapping, "source", 2_000), rationale: string(mapping, "rationale") };
  }
  if (input.unverifiedCoverage !== undefined) {
    const unverified = object(input.unverifiedCoverage);
    checkFields(unverified, ["evidenceIds", "source", "rationale"], "Unverified measurement coverage");
    if (!Array.isArray(unverified.evidenceIds) || unverified.evidenceIds.length < 1 || unverified.evidenceIds.length > 100) {
      throw new KnowledgeWriteError(400, "Specify 1 to 100 evidence IDs for unverified coverage.");
    }
    const evidenceIds = unverified.evidenceIds.map((id) => uuid({ id }, "id"));
    if (new Set(evidenceIds).size !== evidenceIds.length) {
      throw new KnowledgeWriteError(400, "Unverified coverage evidence IDs must be distinct.");
    }
    coverage.unverified = { evidenceIds, source: string(unverified, "source", 2_000), rationale: string(unverified, "rationale") };
  }
  return coverage;
}

const channelFields = ["target", "targetReferencePeriod", "targetPopulation", "observationTarget",
  "unit", "assumptions", "contextRowKey", "coverageMapping", "unverifiedCoverage"];
const measurementFields = ["target", "targetReferencePeriod", "targetPopulation", "observationTarget", "unit", "variance",
  "assumptions", "intercept", "loading", "contextRowKey", "coverageMapping", "unverifiedCoverage"];
export const independentMeasurementFields = [...channelFields, "targetCoverage", "intercept", "loading"];

function readMeasurementTarget(graph: Graph, input: Record<string, unknown>): MeasurementTarget {
  const target = executableEntityDefinitionReference(graph, input.target, "The measurement target");
  const observationTarget = input.observationTarget === undefined ? undefined :
    executableEntityDefinitionReference(graph, input.observationTarget, "The observation target");
  const targetReferencePeriod = input.targetReferencePeriod === undefined ? undefined : readReferencePeriod(input.targetReferencePeriod);
  const targetPopulation = input.targetPopulation === undefined ? undefined : readPopulation(input.targetPopulation);
  return { target, ...(observationTarget && { observationTarget }), ...(targetReferencePeriod && { targetReferencePeriod }),
    ...(targetPopulation && { targetPopulation }) };
}

function hasObservedDefinition(graph: Graph, { observationTarget, target }: MeasurementTarget) {
  return graph.entities.some(({ id, kind }) => id === (observationTarget ?? target).entityId && kind === "observed_variable");
}

function measurementEquation(
  graph: Graph, model: StructuralModelRevision, measurement: MeasurementTarget, allowsUnverified: boolean,
) {
  const { target, targetReferencePeriod, targetPopulation } = measurement;
  const { equations, timeIndexed, populationIndexed } = model.specification;
  if (Boolean(targetReferencePeriod) !== Boolean(timeIndexed)) {
    throw new KnowledgeWriteError(422, "A measurement must specify its target reference period exactly when the model is time-indexed.");
  }
  if (Boolean(targetPopulation) !== Boolean(populationIndexed)) {
    throw new KnowledgeWriteError(422, "A measurement must pin its target population exactly when the model is population-indexed.");
  }
  if ((timeIndexed || populationIndexed) && allowsUnverified) {
    throw new KnowledgeWriteError(422, "Indexed measurements require evidence with structured coverage.");
  }
  const key = structuralVariableKey({ entityId: target.entityId, referencePeriod: targetReferencePeriod, population: targetPopulation });
  const equation = equations.find((entry) => equationVariableKey(entry, model.specification) === key);
  if (!equation || equation.variable.definitionId !== target.definitionId || equation.variable.revision !== target.revision ||
      !hasObservedDefinition(graph, measurement)) {
    throw new KnowledgeWriteError(422, "Gaussian measurement requires an observed-variable definition and a target in the structural model.");
  }
  return equation;
}

function readVarianceAndLoading(input: Record<string, unknown>) {
  const variance = finiteNumber(input, "variance");
  if (variance <= 0) throw new KnowledgeWriteError(400, "Gaussian measurement variance must be positive.");
  const loading = input.loading === undefined ? undefined : finiteNumber(input, "loading");
  if (loading === 0) throw new KnowledgeWriteError(400, "Gaussian measurement loading must be nonzero.");
  return { variance, loading };
}

function validatePopulationCoverage(targetPopulation: MeasurementTarget["targetPopulation"], coverage?: MeasurementCoverage) {
  if (targetPopulation && !coverage) {
    throw new KnowledgeWriteError(422, "A population-indexed measurement requires a target equation with a reference period.");
  }
  if (targetPopulation && coverage?.mapping && !samePopulation(targetPopulation, coverage.mapping.sourceCoverage.population)) {
    throw new KnowledgeWriteError(422, "A population-indexed measurement must use evidence for its target population.");
  }
}

function prepareMeasurement(
  graph: Graph, model: StructuralModelRevision, value: unknown,
): GaussianMeasurement {
  const input = object(value);
  checkFields(input, measurementFields, "Gaussian measurement");
  const target = readMeasurementTarget(graph, input);
  const equation = measurementEquation(graph, model, target, input.unverifiedCoverage !== undefined);
  const { variance, loading } = readVarianceAndLoading(input);
  const coverage = measurementCoverage(equationCoverage(equation), input);
  validatePopulationCoverage(target.targetPopulation, coverage);
  return { ...target, unit: string(input, "unit", 100), variance, assumptions: string(input, "assumptions"),
    ...(coverage && { coverage }),
    ...(loading !== undefined && { loading }),
    ...(input.intercept !== undefined && { intercept: finiteNumber(input, "intercept") }),
    ...(input.contextRowKey !== undefined && { contextRowKey: string(input, "contextRowKey", 250) }) };
}

export function readIndependentGaussianMeasurement(graph: Graph, value: unknown) {
  const input = object(value);
  checkFields(input, [...measurementFields, "targetCoverage"], "Gaussian measurement model channel");
  const target = readMeasurementTarget(graph, input);
  if (!hasObservedDefinition(graph, target)) {
    throw new KnowledgeWriteError(422, "Gaussian measurement requires an observed-variable definition.");
  }
  const { variance, loading } = readVarianceAndLoading(input);
  return { ...readIndependentMeasurementScope(graph, target, input), variance,
    intercept: input.intercept === undefined ? 0 : finiteNumber(input, "intercept"), loading: loading ?? 1 };
}

export function readIndependentMeasurementChannel(graph: Graph, input: Record<string, unknown>) {
  const target = readMeasurementTarget(graph, input);
  if (!hasObservedDefinition(graph, target)) {
    throw new KnowledgeWriteError(422, "A measurement channel requires an observed-variable definition.");
  }
  return readIndependentMeasurementScope(graph, target, input);
}

function readIndependentMeasurementScope(graph: Graph, target: MeasurementTarget, input: Record<string, unknown>): MeasurementChannel {
  const targetCoverage = input.targetCoverage === undefined ? undefined : readObservationCoverage(input.targetCoverage);
  const coverage = measurementCoverage(targetCoverage, input);
  if (target.targetPopulation) executableEntityDefinitionReference(graph, target.targetPopulation, "Measurement population");
  const populations = [target.targetPopulation, targetCoverage?.population, coverage?.mapping?.sourceCoverage.population];
  for (const population of populations) {
    if (!population) continue;
    const reference = entityDefinitionReference(graph, population, "Measurement population");
    if (!graph.entities.some(({ id, kind }) => id === reference.entityId && kind === "population")) {
      throw new KnowledgeWriteError(422, "Measurement coverage requires an exact population definition.");
    }
  }
  if ((target.targetPopulation || target.targetReferencePeriod) && (!coverage || coverage.unverified)) {
    throw new KnowledgeWriteError(422, "Indexed measurements require explicit target and observation coverage.");
  }
  if (target.targetPopulation && targetCoverage && !samePopulation(target.targetPopulation, targetCoverage.population)) {
    throw new KnowledgeWriteError(422, "Measurement coverage must pin the indexed target population.");
  }
  if (target.targetReferencePeriod && targetCoverage &&
      (target.targetReferencePeriod.start !== targetCoverage.referencePeriod.start ||
        target.targetReferencePeriod.end !== targetCoverage.referencePeriod.end)) {
    throw new KnowledgeWriteError(422, "Measurement coverage must match the indexed target reference period.");
  }
  validatePopulationCoverage(target.targetPopulation, coverage);
  return { ...target, unit: string(input, "unit", 100), assumptions: string(input, "assumptions"),
    ...(coverage && { coverage }),
    ...(input.contextRowKey !== undefined && { contextRowKey: string(input, "contextRowKey", 250) }) };
}

export function validateIndependentMeasurementBinding(graph: Graph, model: StructuralModelRevision, channel: MeasurementChannel) {
  const input = readMeasurementTarget(graph, channel);
  const expected = equationCoverage(measurementEquation(graph, model, input, Boolean(channel.coverage?.unverified)));
  const actual = channel.coverage?.target;
  if (expected ? observationCoverageIssue(expected, actual) : actual) {
    throw new KnowledgeWriteError(422, "Measurement model coverage must match the structural target equation.");
  }
}

export function prepareGaussianMeasurements(
  graph: Graph, model: StructuralModelRevision | undefined, input: Record<string, unknown>,
) {
  if (input.gaussianMeasurement === undefined && input.gaussianMeasurements === undefined) return {};
  if (!model) throw new KnowledgeWriteError(400, "Gaussian measurement requires a linear-Gaussian structural model.");
  if (input.gaussianMeasurement !== undefined) {
    if (input.gaussianMeasurements !== undefined) {
      throw new KnowledgeWriteError(400, "Supply gaussianMeasurement or gaussianMeasurements.");
    }
    return { gaussianMeasurement: prepareMeasurement(graph, model, input.gaussianMeasurement) };
  }
  const gaussianMeasurements = list(input, "gaussianMeasurements", (entry) => prepareMeasurement(graph, model, entry));
  validateGaussianChannels(gaussianMeasurements);
  return { gaussianMeasurements };
}

export function validateGaussianChannels(gaussianMeasurements: GaussianMeasurement[]) {
  const channelsByTarget = new Map<string, GaussianMeasurement[]>();
  const ambiguous = gaussianMeasurements.some((channel) => {
    const { target, observationTarget, targetReferencePeriod, targetPopulation, coverage } = channel;
    const observedCoverage = coverage?.mapping?.sourceCoverage ?? coverage?.target;
    const key = structuralVariableKey({
      entityId: (observationTarget ?? target).entityId,
      referencePeriod: targetReferencePeriod && observedCoverage?.referencePeriod,
      population: targetPopulation,
    });
    const previous = channelsByTarget.get(key) ?? [];
    channelsByTarget.set(key, [...previous, channel]);
    // Only exact indexed bindings can identify different geographic rows for the same target.
    return previous.some((other) => {
      if (!targetReferencePeriod || !coverage || coverage.mapping || coverage.unverified ||
          !other.targetReferencePeriod || !other.coverage || other.coverage.mapping || other.coverage.unverified) return true;
      const left = coverage.target.geography;
      const right = other.coverage.target.geography;
      return left.namespace === right.namespace && left.code === right.code;
    });
  });
  if (gaussianMeasurements.length < 1 || gaussianMeasurements.length > 64 || ambiguous) {
    throw new KnowledgeWriteError(400, "Supply 1 to 64 distinct Gaussian observation channels by variable, indexed period, indexed population, and exact indexed geography.");
  }
}
