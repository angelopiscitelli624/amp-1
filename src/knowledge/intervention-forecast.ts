import { compileGaussianExecution } from "./compiler";
import type { ArtifactLocation, CompiledLinearGaussian } from "./compiler-types";
import { ExecutionError } from "./execution-diagnostics";
import { gaussianPredictiveInterval95 } from "./gaussian-observations";
import { runExecution, type InterventionOperation, type RecordedExecution } from "./inference-engine";
import { equationVariableKey, linearGaussianMomentsWithLoadings, readStructuralVariableIndex, structuralVariableKey,
  subgroupContributions } from "./linear-gaussian";
import type { ScientificRelease } from "./release-types";
import type { FixedInterventionAssignment, GaussianMeasurement, LinearGaussianSpecification } from "./structural-model-types";
import { checkFields, finiteNumber, KnowledgeWriteError, list, object } from "./write-input";

export function readInterventionAssignments(input: Record<string, unknown>): FixedInterventionAssignment[] {
  return list(input, "assignments", (entry) => {
    checkFields(entry, ["entityId", "referencePeriod", "population", "value"], "Intervention assignment");
    return { ...readStructuralVariableIndex(entry), value: finiteNumber(entry, "value") };
  });
}

function traceLaggedEffects(
  specification: LinearGaussianSpecification, releaseId: string, variableIds: string[], meanChanges: number[],
  interventions: ReadonlyMap<string, number>,
) {
  const changes = new Map(variableIds.map((id, index) => [id, meanChanges[index]]));
  return specification.equations.flatMap((equation, equationIndex) => {
    const targetVariableId = equationVariableKey(equation, specification);
    // A fixed intervention cuts the incoming dependencies of the target equation.
    if (interventions.has(targetVariableId)) return [];
    return equation.parents.flatMap((parent, parentIndex) => {
      if (!equation.referencePeriod || !parent.referencePeriod || parent.referencePeriod.end >= equation.referencePeriod.start) return [];
      const sourceVariableId = structuralVariableKey(parent);
      const sourceMeanChange = changes.get(sourceVariableId)!;
      const contribution = parent.coefficient * sourceMeanChange;
      const source = { releaseId, snapshotPointer: `/structuralModel/specification/equations/${equationIndex}/parents/${parentIndex}` };
      if (!Number.isFinite(contribution)) {
        throw new ExecutionError({
          stage: "numerical", code: "non-finite-lagged-contribution", source, message: "Lagged contributions must be finite.",
        });
      }
      return [{
        sourceVariableId, targetVariableId, sourceMeanChange, coefficient: parent.coefficient, contribution,
        source,
      }];
    });
  });
}

export const hardInterventionBackend = {
  method: { kind: "linear-gaussian-hard-intervention", version: 1 } as const,
  accuracy: "exact" as const,
  execute(compiled: CompiledLinearGaussian, { configuration: { assignments } }: InterventionOperation) {
    const interventions = new Map(assignments.map((assignment) => [structuralVariableKey(assignment), assignment.value]));
    const baseline = compiled.joint;
    const { specification } = compiled.structuralModel;
    const { joint: intervened, loadings } = linearGaussianMomentsWithLoadings(specification.equations, interventions, specification);
    const meanChanges = intervened.mean.map((mean, index) => mean - baseline.mean[index]);
    if (!meanChanges.every(Number.isFinite)) {
      throw new ExecutionError({
        stage: "numerical", code: "non-finite-intervention-change", source: compiled.source,
        message: "The intervention must yield finite changes from the baseline means.",
      });
    }
    const aggregateEffects = compiled.aggregations && subgroupContributions(compiled.aggregations, {
      ...baseline, mean: meanChanges,
    }).map(({ mean, contributions, ...aggregation }) => ({
      ...aggregation,
      meanChange: mean,
      contributions: contributions.map(({ variableId, weight, subgroupMean, weightedMean }) => ({
        variableId, weight, subgroupMeanChange: subgroupMean, weightedMeanChange: weightedMean,
      })),
    }));
    return {
      bindings: [],
      output: {
        baseline,
        intervened,
        disturbanceLoadings: loadings,
        meanChanges,
        ...(aggregateEffects && { aggregateEffects }),
        ...(specification.dynamics === "lagged" && {
          laggedEffects: traceLaggedEffects(specification, compiled.release.id, baseline.entityIds, meanChanges, interventions),
        }),
      },
    };
  },
};

export function requireDeclaredInterventionTargets(
  causalAssumptions: NonNullable<LinearGaussianSpecification["causalAssumptions"]>, assignedTargets: ReadonlySet<string>,
) {
  const targets = new Set(causalAssumptions.interventionTargets.map(structuralVariableKey));
  if ([...assignedTargets].some((id) => !targets.has(id))) {
    throw new KnowledgeWriteError(422, "Every assignment must use a target declared in the released causal assumptions.");
  }
}

export function executeIntervention(release: ScientificRelease, value: unknown, replay?: RecordedExecution) {
  const structuralModel = release.snapshot.structuralModel;
  const causalAssumptions = structuralModel?.specification.causalAssumptions;
  if (!structuralModel || !causalAssumptions) {
    throw new KnowledgeWriteError(422, "Intervention forecasts require a released linear-Gaussian model with causal assumptions.");
  }
  const input = object(value);
  checkFields(input, ["assignments"], "Intervention forecast");
  const assignments = readInterventionAssignments(input);
  const assignedTargets = new Set(assignments.map(structuralVariableKey));
  if (assignments.length === 0 || assignedTargets.size !== assignments.length) {
    throw new KnowledgeWriteError(400, "Supply at least one assignment, with each target assigned once.");
  }
  requireDeclaredInterventionTargets(causalAssumptions, assignedTargets);

  const ir = compileGaussianExecution(release);
  const execution = runExecution(hardInterventionBackend, ir, {
    operation: "intervene", configuration: { assignments },
  } satisfies InterventionOperation, replay);
  const { disturbanceLoadings, ...output } = execution.output;
  return { execution: { ...execution, output }, compiled: ir.model, structuralModel, causalAssumptions, disturbanceLoadings };
}

export function forecastIntervention(release: ScientificRelease, value: unknown, archivedMethod?: typeof hardInterventionBackend.method) {
  const method = hardInterventionBackend.method;
  if (archivedMethod && (archivedMethod.kind !== method.kind || archivedMethod.version !== method.version)) {
    throw new KnowledgeWriteError(409, "The archived intervention forecast method is unavailable.");
  }
  return interventionForecastResponse(executeIntervention(release, value));
}

export function interventionForecastResponse({
  execution: { request, output }, compiled, structuralModel, causalAssumptions,
}: ReturnType<typeof executeIntervention>) {
  const { kind, version } = request.identity.method;
  return {
    method: { kind, version },
    release: compiled.release,
    model: { id: structuralModel.id, revision: structuralModel.revision, label: structuralModel.label, source: compiled.source },
    causalAssumptions,
    variables: compiled.variables,
    assignments: request.configuration.assignments,
    ...output,
  };
}

function traceObservationVariance(
  executed: ReturnType<typeof executeIntervention>, targetIndex: number,
  { unit, source, loading = 1, variance }: GaussianMeasurement & { source?: ArtifactLocation },
  observationMean: number, processVariance: number, predictiveInterval95: { lower: number; upper: number },
) {
  if (!source) throw new KnowledgeWriteError(422, "The variance trace requires a pinned Gaussian measurement binding.");
  const { request, output } = executed.execution;
  const { specification } = executed.structuralModel;
  const { entityIds } = output.intervened;
  const fixed = new Set(request.configuration.assignments.map(structuralVariableKey));
  const byVariable = new Map(entityIds.map((id, index) => [id, executed.disturbanceLoadings[targetIndex][index]]));
  const disturbances = specification.equations.map((equation, index) => {
    const variableId = equationVariableKey(equation, specification);
    // The covariance solver has already combined all paths from each standardized disturbance.
    const observationLoading = loading * byVariable.get(variableId)!;
    return {
      variableId, observationLoading, variance: observationLoading ** 2, fixed: fixed.has(variableId),
      source: { releaseId: request.release.id, snapshotPointer: `/structuralModel/specification/equations/${index}` },
    };
  });
  const tracedProcessVariance = disturbances.reduce((sum, term) => sum + term.variance, 0);
  const totalVariance = tracedProcessVariance + variance;
  const { lower, upper } = gaussianPredictiveInterval95(observationMean, totalVariance);
  const tolerance = 1e-10;
  const agrees = (actual: number, expected: number) => Number.isFinite(actual) &&
    Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(actual), Math.abs(expected));
  if (!agrees(tracedProcessVariance, processVariance) || !agrees(lower, predictiveInterval95.lower) ||
      !agrees(upper, predictiveInterval95.upper)) {
    throw new KnowledgeWriteError(422, "The variance trace does not reproduce the replayed process variance and predictive interval.");
  }
  return {
    status: "available" as const, kind: "fixed-intervention-predictive-variance" as const, version: 1 as const,
    targetVariableId: entityIds[targetIndex], unit, measurement: { source, variance }, disturbances,
    processVariance: tracedProcessVariance, totalVariance, predictiveInterval95: { lower, upper },
    unquantified: ["model coefficients", "scenario inputs and conditioning estimates", "model structure and data-source uncertainty"],
  };
}

export function projectInterventionObservation(
  release: ScientificRelease, assignments: FixedInterventionAssignment[], measurement: GaussianMeasurement & { source?: ArtifactLocation },
  replay?: RecordedExecution, traceVariance = false,
) {
  const executed = executeIntervention(release, { assignments }, replay);
  const forecast = interventionForecastResponse(executed);
  const index = forecast.intervened.entityIds.indexOf(structuralVariableKey({
    entityId: measurement.target.entityId, referencePeriod: measurement.targetReferencePeriod, population: measurement.targetPopulation,
  }));
  if (index < 0) throw new KnowledgeWriteError(422, "The measurement must target a variable in the forecast.");
  const { intercept = 0, loading = 1, variance } = measurement;
  const observationMean = intercept + loading * forecast.intervened.mean[index];
  const processVariance = loading ** 2 * forecast.intervened.covariance[index]?.[index];
  const { lower, upper, radius } = gaussianPredictiveInterval95(observationMean, processVariance + variance);
  if (![lower, upper].every(Number.isFinite)) {
    throw new KnowledgeWriteError(422, "The intervention must yield a finite predictive interval for the observation.");
  }
  const predictiveInterval95 = { lower, upper };
  return {
    forecast, request: executed.execution.request, observationMean, radius,
    predictiveInterval95, varianceComponents: { measurementVariance: variance, processVariance },
    ...(traceVariance && { varianceTrace: traceObservationVariance(executed, index, measurement, observationMean, processVariance, predictiveInterval95) }),
  };
}
