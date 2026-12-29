import type { CompiledLinearGaussian } from "./compiler-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError } from "./execution-diagnostics";
import type { GaussianMeasurement, MeasurementChannel } from "./structural-model-types";
import { observationCoverageIssue } from "./variable-contract";
import { KnowledgeWriteError } from "./write-input";

export type GaussianMeasurements = {
  gaussianMeasurement?: GaussianMeasurement | null;
  gaussianMeasurements?: GaussianMeasurement[] | null;
};

export function gaussianPredictiveInterval95(mean: number, variance: number) {
  const radius = 1.959963984540054 * Math.sqrt(variance);
  return { lower: mean - radius, upper: mean + radius, radius };
}

export function measurementSignature(measurement: GaussianMeasurement) {
  const { target, targetReferencePeriod, targetPopulation, intercept = 0, loading = 1, variance, unit, contextRowKey, coverage } = measurement;
  return JSON.stringify([target.entityId, target.definitionId, target.revision, intercept, loading, variance, unit, contextRowKey,
    coverage?.version, coverage?.target, coverage?.mapping?.sourceCoverage, ...(targetReferencePeriod ? [targetReferencePeriod] : []),
    ...(targetPopulation ? [targetPopulation] : [])]);
}

type ObservationBinding = Pick<MeasurementChannel, "target" | "observationTarget" | "unit" | "contextRowKey" | "coverage">;

function matchesObservation({ target, observationTarget, unit }: ObservationBinding, record: DatasetEvidence) {
  const reference = observationTarget ?? target;
  return reference.entityId === record.target.entityId && reference.definitionId === record.target.definitionId &&
    reference.revision === record.target.revision && unit === record.observation.unit;
}

export function measurementObservationIssue(measurement: ObservationBinding, record: DatasetEvidence) {
  if (!matchesObservation(measurement, record)) return "must match a released measurement definition, revision, and unit.";
  if (measurement.contextRowKey && measurement.contextRowKey !== record.observation.rowKey) {
    return "must use its released context row key.";
  }
  const { coverage } = measurement;
  if (!coverage) return;
  if (coverage.version !== 1) return "requires a supported measurement coverage version.";
  if (!record.observation.coverage && coverage.unverified?.evidenceIds.includes(record.id)) return;
  return observationCoverageIssue(coverage.mapping?.sourceCoverage ?? coverage.target, record.observation.coverage);
}

export function completeMeasurementCoverageIssue(measurement: MeasurementChannel, record: DatasetEvidence) {
  if (!record.observation.coverage) return "must declare complete observation coverage, including population, geography, resolution, and reference period.";
  if (!measurement.coverage) return "must use a measurement model with declared target coverage.";
  return measurementObservationIssue(measurement, record);
}

export function findGaussianMeasurement(model: GaussianMeasurements, record: DatasetEvidence) {
  const measurements = model.gaussianMeasurements ?? (model.gaussianMeasurement ? [model.gaussianMeasurement] : []);
  return measurements.find((measurement) => !measurementObservationIssue(measurement, record));
}

export function selectGaussianMeasurements(
  model: Pick<CompiledLinearGaussian, "gaussianMeasurement" | "gaussianMeasurements">, evidence: DatasetEvidence[],
) {
  const measurements = model.gaussianMeasurements ?? (model.gaussianMeasurement ? [model.gaussianMeasurement] : []);
  if (!measurements.length) {
    throw new ExecutionError({
      stage: "evidence", code: "missing-gaussian-measurement", message: "The release has no Gaussian measurement model.",
    });
  }
  if (!evidence.length || evidence.length > measurements.length) {
    throw new KnowledgeWriteError(400, "Select at most one observation per released Gaussian measurement.");
  }
  const used = new Set<typeof measurements[number]>();
  const geographicRows = new Set<string>();
  const selected = evidence.map((record) => {
    const candidates = measurements.filter((candidate) => matchesObservation(candidate, record));
    if (!candidates.length) {
      throw new ExecutionError({
        stage: "evidence", code: "unmatched-gaussian-measurement", evidenceId: record.id,
        message: "The observation must match a released measurement definition, revision, and unit.",
      });
    }
    const measurement = candidates.find((candidate) => !measurementObservationIssue(candidate, record));
    if (!measurement) {
      throw new ExecutionError({
        stage: "evidence", code: "incompatible-gaussian-coverage", evidenceId: record.id, source: candidates[0].source,
        message: `The observation ${measurementObservationIssue(candidates[0], record)}`,
      });
    }
    if (used.has(measurement)) {
      throw new KnowledgeWriteError(400, "Select at most one observation per released Gaussian measurement.");
    }
    used.add(measurement);
    if (!measurement.contextRowKey && !measurement.targetPopulation) {
      geographicRows.add(record.observation.rowKey);
    }
    return measurement;
  });
  if (geographicRows.size > 1) {
    throw new ExecutionError({
      stage: "evidence", code: "mixed-gaussian-geographies",
      message: "Select observations for one geographic row plus any declared context observations.",
    });
  }
  return selected;
}
