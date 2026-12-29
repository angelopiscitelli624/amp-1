import type { DatasetEvidence } from "./dataset-evidence-types";
import { executableEntityDefinitionReference } from "./definition-reference";
import { measurementObservationIssue } from "./gaussian-observations";
import type { Graph } from "./graph-types";
import type { EntityDefinitionReference } from "./ontology-types";
import { observationCoverageIssue, readObservationCoverage, type ObservationCoverage } from "./variable-contract";
import { checkFields, KnowledgeWriteError, object, string } from "./write-input";

export type DirectCountMeasurement = {
  target: EntityDefinitionReference;
  unit: string;
  assumptions: string;
  coverages: ObservationCoverage[];
};

export function countValue(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function observedCountDefinition(graph: Graph, value: unknown, label: string) {
  const reference = executableEntityDefinitionReference(graph, value, label);
  if (!graph.entities.some(({ id, kind }) => id === reference.entityId && kind === "observed_variable")) {
    throw new KnowledgeWriteError(422, `${label} requires an observed-variable definition.`);
  }
  return reference;
}

export function readDirectCountMeasurement(graph: Graph, value: unknown): DirectCountMeasurement {
  const input = object(value);
  checkFields(input, ["target", "unit", "assumptions", "coverages"], "Direct-count measurement channel");
  const target = observedCountDefinition(graph, input.target, "The count target");
  if (!Array.isArray(input.coverages) || input.coverages.length < 1 || input.coverages.length > 32) {
    throw new KnowledgeWriteError(400, "Supply 1 to 32 exact count coverages.");
  }
  const coverages = input.coverages.map((value) => {
    const coverage = readObservationCoverage(value);
    const population = executableEntityDefinitionReference(graph, coverage.population, "The count population");
    if (!graph.entities.some(({ id, kind }) => id === population.entityId && kind === "population")) {
      throw new KnowledgeWriteError(422, "Count coverage requires a population definition.");
    }
    return coverage;
  });
  if (coverages.some((coverage, index) => coverages.slice(0, index).some((other) => !observationCoverageIssue(other, coverage)))) {
    throw new KnowledgeWriteError(400, "Count coverages must be distinct.");
  }
  return { target, unit: string(input, "unit", 100), assumptions: string(input, "assumptions"), coverages };
}

export function directCountObservationIssue(channel: DirectCountMeasurement, record: DatasetEvidence) {
  const issue = measurementObservationIssue(channel, record);
  if (issue) return issue;
  if (!channel.coverages.some((coverage) => !observationCoverageIssue(coverage, record.observation.coverage))) {
    return "must match a declared direct-count coverage.";
  }
  if (record.transformation.kind !== "identity" || !countValue(record.observation.value)) {
    return "must preserve an original nonnegative integer count.";
  }
}
