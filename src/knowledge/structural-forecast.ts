import { isDeepStrictEqual } from "node:util";
import { compileGaussianExecution } from "./compiler";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { gaussianPredictiveInterval95, selectGaussianMeasurements } from "./gaussian-observations";
import { linearGaussianBackend, runExecution, type RecordedExecution } from "./inference-engine";
import { projectInterventionObservation } from "./intervention-forecast";
import { structuralVariableKey } from "./linear-gaussian";
import type { ScientificRelease } from "./release-types";
import { executeStructuralConditioning, selectedStructuralEvidenceIds } from "./structural-inference";
import { checkFields, finiteNumber, KnowledgeWriteError, list, object, uuid } from "./write-input";

export function readForecastChanges(input: Record<string, unknown>) {
  const changes = list(input, "changes", (entry) => ({ entityId: uuid(entry, "entityId"), change: finiteNumber(entry, "change") }));
  if (!changes.length || !changes.some(({ change }) => change !== 0) ||
      new Set(changes.map(({ entityId }) => entityId)).size !== changes.length) {
    throw new KnowledgeWriteError(400, "Supply distinct forecast targets and at least one nonzero intervention change.");
  }
  return changes;
}

type InterventionExecutionPins = {
  version: 1;
  changes: ReturnType<typeof readForecastChanges>;
  measurement: Record<string, unknown>;
  anchor: RecordedExecution;
  reference: RecordedExecution;
  intervention: RecordedExecution;
};

type ContinuationExecutionPins = { version: 2; anchorEvidenceId: string; prediction: RecordedExecution };
export type ForecastExecutionPins = InterventionExecutionPins | ContinuationExecutionPins;

export function readForecastExecutionPins(value: unknown): ForecastExecutionPins {
  const pins = object(value);
  if (pins.version === 2) {
    checkFields(pins, ["version", "anchorEvidenceId", "prediction"], "Continuation execution pins");
    return { version: 2, anchorEvidenceId: uuid(pins, "anchorEvidenceId"), prediction: object(pins.prediction) };
  }
  checkFields(pins, ["version", "changes", "measurement", "anchor", "reference", "intervention"], "Forecast execution pins");
  if (pins.version !== 1) throw new KnowledgeWriteError(422, "The recorded forecast projection version is unavailable.");
  return { version: 1, changes: readForecastChanges(pins), measurement: object(pins.measurement),
    anchor: object(pins.anchor), reference: object(pins.reference), intervention: object(pins.intervention) };
}

export function projectStructuralScenario(
  release: ScientificRelease, evidenceIds: string[], changes: InterventionExecutionPins["changes"],
  measure: Pick<DatasetEvidence, "target" | "observation">, replay?: InterventionExecutionPins, traceVariance = false,
) {
  const specification = release.snapshot.structuralModel?.specification;
  if (specification?.timeIndexed || specification?.populationIndexed) {
    throw new KnowledgeWriteError(422, "Evidence-anchored replay requires entity-only scenario targets. Use the intervention forecast for indexed targets.");
  }
  const { evidence, execution } = executeStructuralConditioning(release, evidenceIds, replay?.anchor);
  const { measurements, posterior } = execution.output;
  const { target, observation: { rowKey, unit } } = measure;
  const outcomeIndex = evidence.findIndex((record) =>
    record.target.entityId === target.entityId && record.target.definitionId === target.definitionId &&
    record.target.revision === target.revision && record.observation.rowKey === rowKey && record.observation.unit === unit);
  if (outcomeIndex < 0) {
    throw new KnowledgeWriteError(422, "The evaluation outcome must match an anchor observation's exact measure, unit, and geographic row.");
  }
  const measurement = measurements[outcomeIndex];
  const measurementPin = { anchorEvidenceId: evidence[outcomeIndex].id, source: measurement.source };
  if (replay && !isDeepStrictEqual(replay.measurement, JSON.parse(JSON.stringify(measurementPin)))) {
    throw new KnowledgeWriteError(422, "The recorded forecast measurement does not match the released anchor binding.");
  }
  const baselineAssignments = changes.map(({ entityId }) => {
    const index = posterior.entityIds.indexOf(entityId);
    if (index < 0) throw new KnowledgeWriteError(422, "Every scenario change must refer to a variable in both releases.");
    return { entityId, value: posterior.mean[index] };
  });
  const reference = projectInterventionObservation(release, baselineAssignments, measurement, replay?.reference);
  const intervention = projectInterventionObservation(release,
    baselineAssignments.map(({ entityId, value }, index) => ({ entityId, value: value + changes[index].change })), measurement,
    replay?.intervention, traceVariance);
  const { forecast, observationMean: forecastMean, predictiveInterval95, varianceComponents } = intervention;
  const referenceMean = reference.observationMean;
  const forecastChange = forecastMean - referenceMean;
  if (!Number.isFinite(forecastChange)) {
    throw new KnowledgeWriteError(422, "The comparison requires finite forecasts.");
  }
  const forecastExecution: InterventionExecutionPins = { version: 1, changes, measurement: measurementPin,
    anchor: execution.request, reference: reference.request, intervention: intervention.request };
  if (replay && !isDeepStrictEqual(replay, JSON.parse(JSON.stringify(forecastExecution)))) {
    throw new KnowledgeWriteError(422, "The forecast execution pins do not match the regenerated execution.");
  }
  return {
    release: forecast.release, model: forecast.model, causalAssumptions: forecast.causalAssumptions,
    measurement, referenceAssignments: baselineAssignments, interventionAssignments: forecast.assignments,
    referenceMean, forecastMean, forecastChange, predictiveInterval95, varianceComponents, forecastExecution,
    ...(intervention.varianceTrace && { varianceTrace: intervention.varianceTrace }),
  };
}

type StructuralForecast = ReturnType<typeof projectStructuralScenario>;
export type ArchivedStructuralForecast = Omit<StructuralForecast, "forecastExecution" | "varianceComponents" | "varianceTrace"> &
  Partial<Pick<StructuralForecast, "forecastExecution" | "varianceComponents">>;

export function projectStructuralContinuation(release: ScientificRelease, anchorId: string, replay?: ContinuationExecutionPins) {
  const ir = compileGaussianExecution(release);
  const compiled = ir.model;
  const anchor = release.snapshot.trainingEvidence?.find(({ id }) => id === anchorId);
  if (!anchor) throw new KnowledgeWriteError(422, "A continuation benchmark must be pinned in its release.");
  const [measurement] = selectGaussianMeasurements(compiled, [anchor]);
  const variable = structuralVariableKey({
    entityId: measurement.target.entityId, referencePeriod: measurement.targetReferencePeriod, population: measurement.targetPopulation,
  });
  const { request, output } = runExecution({
    method: { kind: "linear-gaussian-continuation", version: 1 }, accuracy: "exact",
    execute({ joint }) {
      const index = joint.entityIds.indexOf(variable);
      const { intercept = 0, loading = 1, variance: measurementVariance } = measurement;
      const forecastMean = intercept + loading * joint.mean[index];
      const processVariance = loading ** 2 * joint.covariance[index]?.[index];
      const { lower, upper } = gaussianPredictiveInterval95(forecastMean, processVariance + measurementVariance);
      if (![forecastMean, lower, upper].every(Number.isFinite)) {
        throw new KnowledgeWriteError(422, "The released continuation must yield a finite prediction.");
      }
      return { output: { forecastMean, predictiveInterval95: { lower, upper }, varianceComponents: { measurementVariance, processVariance } },
        bindings: [{ pin: linearGaussianBackend.evidencePin(anchor), measurement: measurement.source }] };
    },
  }, ir, { operation: "predict", configuration: { anchorEvidenceId: anchorId, measurementSource: measurement.source } }, replay?.prediction);
  const forecastExecution: ContinuationExecutionPins = { version: 2, anchorEvidenceId: anchorId, prediction: request };
  if (replay && !isDeepStrictEqual(replay, JSON.parse(JSON.stringify(forecastExecution)))) {
    throw new KnowledgeWriteError(422, "The archived continuation execution or benchmark binding does not match.");
  }
  const { structuralModel, source } = compiled;
  return { ...output, release: compiled.release, measurement, forecastExecution,
    model: { id: structuralModel.id, revision: structuralModel.revision, label: structuralModel.label, source },
    referenceMean: anchor.observation.value };
}

export type ArchivedContinuationForecast = ReturnType<typeof projectStructuralContinuation>;

export function replayStructuralForecast(release: ScientificRelease, outcome: DatasetEvidence,
  pins: InterventionExecutionPins): StructuralForecast;
export function replayStructuralForecast(release: ScientificRelease, outcome: DatasetEvidence,
  pins: ForecastExecutionPins, traceVariance?: boolean): StructuralForecast | ArchivedContinuationForecast;
export function replayStructuralForecast(release: ScientificRelease, outcome: DatasetEvidence, pins: ForecastExecutionPins, traceVariance = false) {
  if (pins.version === 2) {
    const forecast = projectStructuralContinuation(release, pins.anchorEvidenceId, pins);
    const anchor = release.snapshot.trainingEvidence?.find(({ id }) => id === pins.anchorEvidenceId);
    if (!anchor || anchor.id === outcome.id || !isDeepStrictEqual(anchor.target, outcome.target) ||
        anchor.observation.rowKey !== outcome.observation.rowKey || anchor.observation.unit !== outcome.observation.unit) {
      throw new KnowledgeWriteError(422, "Continuation replay requires a separate outcome matching the benchmark measure.");
    }
    return forecast;
  }
  const evidence = pins.anchor.evidence;
  if (!Array.isArray(evidence) || evidence.length > 64) {
    throw new KnowledgeWriteError(400, "Supply an ordered list of up to 64 forecast anchor evidence pins.");
  }
  const query = new URLSearchParams(evidence.map((pin) => ["evidenceId", uuid(object(pin), "id")]));
  const evidenceIds = selectedStructuralEvidenceIds(query);
  if (evidenceIds.includes(outcome.id)) {
    throw new KnowledgeWriteError(422, "The evaluation outcome must be separate from the forecast anchors.");
  }
  return projectStructuralScenario(release, evidenceIds, pins.changes, outcome, pins, traceVariance);
}
