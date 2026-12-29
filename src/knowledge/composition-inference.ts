import "server-only";

import type { PoolClient } from "pg";
import type { CompiledExecution, GaussianJoint } from "./compiler-types";
import { compositionInferenceMethod, compositionLogMass, conditionCompositionJoint, weightCompositionPosteriors,
  type ObserveMixtureComponents } from "./composition-joint";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError } from "./execution-diagnostics";
import { selectGaussianMeasurements } from "./gaussian-observations";
import { datasetEvidencePin, inferenceResult, recordGaussianBindings, runConditioning, type RecordedExecution } from "./inference-engine";
import { equationVariableKey, structuralVariableKey } from "./linear-gaussian";
import { getMappingCalibration } from "./mapping-calibration-store";
import { conditionMixedJoint, splitMixedEvidence } from "./mixed-inference";
import { resolveMixedMeasurement } from "./mixed-measurements";
import type { ScientificRelease } from "./release-types";
import { compilePublishedComposition } from "./releases";
import { KnowledgeWriteError } from "./write-input";

type PublishedCompilation = Awaited<ReturnType<typeof compilePublishedComposition>>;
type CompiledComposition = PublishedCompilation["model"];
type ComposedModel = CompiledComposition & Pick<PublishedCompilation, "mixture">;
type MixtureStage = ReturnType<typeof weightCompositionPosteriors>;
type ObserveMixedMixture = (gaussian: MixtureStage, mixed: MixtureStage) => void;

export function compositionMeasurementChannels(components: CompiledComposition["components"]) {
  return {
    gaussianMeasurements: components.flatMap((component) => component.gaussianMeasurements),
    ordinalMeasurements: components.flatMap((component) => component.ordinalMeasurements ?? []),
  };
}

function conditionComposedModel(model: ComposedModel, evidence: DatasetEvidence[], observeMixture?: ObserveMixtureComponents) {
  const measurements = compositionMeasurements(model.components, evidence);
  return { ...recordGaussianBindings(evidence, measurements), output: conditionCompositionJoint(model, evidence, measurements, observeMixture) };
}
export function compositionMeasurements(components: CompiledComposition["components"], evidence: DatasetEvidence[]) {
  const calibrated = new Map<string, ReturnType<typeof selectGaussianMeasurements>[number]>();
  for (const component of components) {
    const selected = evidence.filter(({ domainId }) => domainId === component.domainId);
    if (!selected.length) continue;
    const { ordinalMeasurements } = component;
    if (ordinalMeasurements && selected.some((record) =>
      resolveMixedMeasurement(component.gaussianMeasurements, ordinalMeasurements, record).kind === "ordinal")) {
      throw new KnowledgeWriteError(422, "This operation requires Gaussian constituent evidence. Use published composition inference for ordinal evidence.");
    }
    const measurements = selectGaussianMeasurements(component, selected);
    selected.forEach(({ id }, index) => calibrated.set(id, measurements[index]));
  }
  return evidence.map(({ id }) => {
    const measurement = calibrated.get(id);
    if (!measurement) throw new KnowledgeWriteError(422, "Each observation must have a constituent measurement.");
    return measurement;
  });
}

function conditionComposedOrdinal(
  model: ComposedModel, evidence: DatasetEvidence[], channels: Pick<Parameters<typeof conditionMixedJoint>[0], "gaussianMeasurements" | "ordinalMeasurements">,
  split: ReturnType<typeof splitMixedEvidence>,
  observeGaussianStage?: (joint: GaussianJoint) => void,
  observeMixedMixture?: ObserveMixedMixture,
  observeMixture?: ObserveMixtureComponents,
) {
  const measurements = compositionMeasurements(model.components, split.gaussian);
  if (!model.mixture) return conditionMixedJoint({ ...channels, joint: model.joint }, evidence, split, measurements, observeGaussianStage);

  // Condition every coefficient quadrature node before combining its posterior and evidence weight.
  const gaussianJoints: GaussianJoint[] = [];
  const captureGaussian = observeMixedMixture ? (joint: GaussianJoint) => { gaussianJoints.push(joint); } : undefined;
  const nodes = model.mixture.map(({ joint, weight }) => ({
    result: conditionMixedJoint({ ...channels, joint }, evidence, split, measurements, captureGaussian),
    priorLogWeight: Math.log(weight),
  }));
  const mixed = weightCompositionPosteriors(nodes.map(({ result, priorLogWeight }) => ({
    joint: result.output.posterior, logWeight: priorLogWeight + result.output.evidenceScore.value,
  })));
  observeMixture?.(mixed.components);
  const { posterior, logMass } = mixed;
  const first = nodes[0].result;
  const gaussianLogWeights = nodes.map(({ result, priorLogWeight }) => {
    const { evidenceScore } = result.output;
    return priorLogWeight + (evidenceScore.kind === "log-mixed-density" ? evidenceScore.gaussianLogDensity : 0);
  });
  const gaussian = observeMixedMixture && split.gaussian.length
    ? weightCompositionPosteriors(gaussianJoints.map((joint, index) => ({ joint, logWeight: gaussianLogWeights[index] })))
    : undefined;
  if (gaussian) observeMixedMixture?.(gaussian, mixed);
  const gaussianLogDensity = split.gaussian.length ? gaussian?.logMass ?? compositionLogMass(gaussianLogWeights) : 0;
  const value = Math.min(logMass, gaussianLogDensity);
  const ordinalLogProbabilityGivenGaussian = value - gaussianLogDensity;
  if (![logMass, gaussianLogDensity, ordinalLogProbabilityGivenGaussian].every(Number.isFinite)) {
    throw new KnowledgeWriteError(422, "Ordinal composition conditioning requires a finite mixture evidence score.");
  }
  const evidenceScore = split.gaussian.length ?
    { kind: "log-mixed-density" as const, value, gaussianLogDensity, ordinalLogProbabilityGivenGaussian } :
    { kind: "log-probability" as const, value };
  return { ...first, output: { ...first.output, posterior: { kind: "ordinal-conditioned-moments" as const, ...posterior }, evidenceScore } };
}

export function selectCompositionEvidence(records: DatasetEvidence[], evidenceIds: string[]) {
  const pinned = new Map(records.map((record) => [record.id, record]));
  return evidenceIds.map((id) => {
    const record = pinned.get(id);
    if (!record) throw new KnowledgeWriteError(422, "Use pinned evidence for a selected constituent variable.");
    return record;
  });
}

export async function prepareCompositionConditioning(
  client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[],
) {
  return prepareCompiledCompositionConditioning(await compilePublishedComposition(client, release), evidenceIds);
}

function prepareCompiledCompositionConditioning(
  { model: compiled, mixture }: Pick<PublishedCompilation, "model" | "mixture">, evidenceIds: string[],
) {
  const evidence = selectCompositionEvidence(compiled.evidence, evidenceIds);
  const channels = compositionMeasurementChannels(compiled.components);
  const split = channels.ordinalMeasurements.length && evidence.length ? splitMixedEvidence(channels, evidence) : undefined;
  const usesOrdinal = Boolean(split?.ordinal.length);
  const ir: CompiledExecution<"composed-linear-gaussian" | "composed-gaussian-ordinal", ComposedModel> = {
    irVersion: 1,
    kind: usesOrdinal ? "composed-gaussian-ordinal" : "composed-linear-gaussian",
    model: { ...compiled, mixture },
    composition: { source: { releaseId: compiled.release.id, snapshotPointer: "/composition" }, manifest: compiled.composition },
  };
  return { compiled, evidence, ir, channels, split };
}

export function executePreparedCompositionConditioning(
  { compiled, evidence, ir, channels, split }: Awaited<ReturnType<typeof prepareCompositionConditioning>>, replay?: RecordedExecution,
  { observeMixture, observeGaussianStage, observeMixedMixture }: {
    observeMixture?: ObserveMixtureComponents; observeGaussianStage?: (joint: GaussianJoint) => void;
    observeMixedMixture?: ObserveMixedMixture;
  } = {},
) {
  const { mixture } = ir.model;
  if (split?.ordinal.length) {
    const execution = runConditioning({
      method: { kind: mixture ? "composed-gauss-hermite-ordinal-mixture" : "composed-gaussian-then-ordinal", version: 1 },
      accuracy: "approximate",
      evidencePin: datasetEvidencePin,
      condition: (model: ComposedModel, records: DatasetEvidence[]) =>
        conditionComposedOrdinal(model, records, channels, split, observeGaussianStage, observeMixedMixture, observeMixture),
    }, ir, evidence, replay);
    return { compiled, evidence, execution };
  }
  const execution = runConditioning({
    method: compositionInferenceMethod(ir.model),
    accuracy: mixture ? "approximate" : "exact",
    evidencePin: datasetEvidencePin,
    condition: (model: ComposedModel, records: DatasetEvidence[]) => conditionComposedModel(model, records, observeMixture),
  }, ir, evidence, replay);
  return { compiled, evidence, execution };
}

export async function executeCompositionConditioning(
  client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[], replay?: RecordedExecution,
) {
  return executePreparedCompositionConditioning(await prepareCompositionConditioning(client, release, evidenceIds), replay);
}

async function traceAffineCalibration(client: Pick<PoolClient, "query">, factor: CompiledComposition["factors"][number]) {
  if (!factor.calibration || !factor.coefficientUncertainty) {
    throw new KnowledgeWriteError(422, "Coefficient mixture tracing requires a pinned affine calibration.");
  }
  const { id, version, snapshot } = await getMappingCalibration(client, factor.calibration);
  return {
    mapping: { source: factor.mappingSource, equation: factor.equation, coefficientUncertainty: factor.coefficientUncertainty,
      fixedResidualVariance: snapshot.estimates.noiseVariance },
    calibration: { id, version, method: snapshot.method, estimates: snapshot.estimates,
      training: snapshot.training.map(({ source, target }) => ({ source: datasetEvidencePin(source), target: datasetEvidencePin(target) })) },
  };
}

function traceMixtureVariance(parts: ReadonlyArray<{ weight: number; mean: number; variance: number }>, mean: number, total: number) {
  return {
    withinComponent: parts.reduce((sum, part) => sum + part.weight * part.variance, 0),
    betweenComponent: parts.reduce((sum, part) => sum + part.weight * (part.mean - mean) ** 2, 0),
    total,
  };
}

function traceMixtureStage(
  conditioned: Parameters<ObserveMixtureComponents>[0], posterior: GaussianJoint,
  moments: (joint: GaussianJoint) => { mean: number; variance: number },
) {
  const { mean, variance } = moments(posterior);
  const components = conditioned.map(({ weight, joint }) => ({ weight, ...moments(joint) }));
  return { variance: traceMixtureVariance(components, mean, variance), components };
}

export async function replayCalibratedAffineTrace(
  client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[], replay: RecordedExecution, variableId: string,
) {
  const prepared = await prepareCompositionConditioning(client, release, evidenceIds);
  const { compiled, evidence, ir } = prepared;
  const mixture = ir.model.mixture;
  const factor = compiled.factors.find(({ coefficientUncertainty }) => coefficientUncertainty);
  const index = compiled.joint.entityIds.indexOf(variableId);
  const outcome = compiled.variables.find(({ variableId: id, source }) => (id ?? source.entityId) === variableId);
  if (ir.kind !== "composed-linear-gaussian" || !mixture || !factor?.calibration || !factor.coefficientUncertainty) {
    throw new KnowledgeWriteError(422, "The calibrated affine trace requires propagated coefficient uncertainty and Gaussian conditioning.");
  }
  if (index < 0 || !outcome) {
    throw new KnowledgeWriteError(422, "Select an outcome from the composed execution.");
  }
  let components: { slope: number; priorWeight: number; weight: number; mean: number; variance: number }[] = [];
  const { execution } = executePreparedCompositionConditioning(prepared, replay, { observeMixture: (conditioned) => {
    components = conditioned.map(({ weight, joint }, node) => ({
      slope: mixture[node].slope, priorWeight: mixture[node].weight, weight,
      mean: joint.mean[index], variance: joint.covariance[index][index],
    }));
  } });
  const { posterior } = execution.output;
  const mean = posterior.mean[index];
  const provenance = await traceAffineCalibration(client, factor);
  return { ...execution, trace: {
    kind: "calibrated-affine-gaussian" as const, version: 1 as const,
    outcome: { ...outcome, variableId, mean, variance: posterior.covariance[index][index] },
    variance: traceMixtureVariance(components, mean, posterior.covariance[index][index]),
    components,
    ...provenance,
    constituents: compiled.composition.components.map(({ release: pin }) => pin),
    assumptions: compiled.composition.assumptions,
    conditioning: execution.bindings.map((binding, row) => ({ ...binding,
      transformation: evidence[row].transformation, sourceCells: evidence[row].sourceCells })),
  } };
}

export async function replayFixedAffineTrace(
  client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[], replay: RecordedExecution, variableId: string,
  kind: "affine-gaussian" | "indexed-affine-gaussian",
) {
  const prepared = await prepareCompositionConditioning(client, release, evidenceIds);
  const { compiled, evidence } = prepared;
  const { composition, joint } = compiled;
  const indexed = kind === "indexed-affine-gaussian";
  const compatibleVersion = indexed ? composition.version === 4 : composition.version === 2 || composition.version === 3;
  if (!compatibleVersion || prepared.ir.kind !== "composed-linear-gaussian" || prepared.ir.model.mixture) {
    throw new KnowledgeWriteError(422, `The affine trace requires a version ${indexed ? "4" : "2 or 3"} composition with fixed coefficients and Gaussian conditioning.`);
  }
  const { execution } = executePreparedCompositionConditioning(prepared, replay);
  const { posterior } = execution.output;
  const variables = new Map(compiled.variables.map((variable) => [variable.variableId ?? variable.source.entityId, variable]));
  const outcome = variables.get(variableId);
  if (!outcome) {
    throw new KnowledgeWriteError(422, `Select an exact ${indexed ? "period-indexed " : ""}variable from the composed execution.`);
  }
  const variableKey = (variable: Parameters<typeof structuralVariableKey>[0]) =>
    indexed ? structuralVariableKey(variable) : variable.entityId;
  const factors = new Map(compiled.factors.map((factor) =>
    [equationVariableKey(factor.equation, indexed ? { timeIndexed: true } : {}), factor]));
  const mappings = new Map(composition.mappings.map((mapping) => [variableKey(mapping.target), mapping]));
  const selected = new Set<string>();
  function visit(id: string) {
    if (selected.has(id)) return;
    selected.add(id);
    for (const parent of factors.get(id)!.equation.parents) visit(variableKey(parent));
  }
  visit(variableId);
  const marginal = (moments: typeof joint, id: string) => {
    const index = moments.entityIds.indexOf(id);
    return { mean: moments.mean[index], variance: moments.covariance[index][index] };
  };
  const covarianceWithOutcome = (moments: typeof joint, id: string) =>
    moments.covariance[moments.entityIds.indexOf(variableId)][moments.entityIds.indexOf(id)];
  const equations = [...factors].filter(([id]) => selected.has(id)).map(([id, factor]) => {
    const mapping = mappings.get(id);
    const prior = marginal(joint, id);
    return { variableId: id, label: variables.get(id)?.label, equation: factor.equation, source: factor.source,
      prior, posterior: marginal(posterior, id),
      covarianceWithOutcome: { prior: covarianceWithOutcome(joint, id), posterior: covarianceWithOutcome(posterior, id) },
      ...(mapping && { mapping: { ...mapping, sourceLocation: factor.mappingSource,
        priorVariance: { propagated: mapping.transformation.scale ** 2 * marginal(joint, variableKey(mapping.source)).variance,
          residual: mapping.transformation.noiseVariance, total: prior.variance } } }),
    };
  });
  const before = marginal(joint, variableId);
  const after = marginal(posterior, variableId);
  return { ...execution, trace: {
    kind, version: 1 as const,
    outcome: { ...outcome, variableId, prior: before, posterior: after,
      change: { mean: after.mean - before.mean, variance: after.variance - before.variance } },
    constituents: composition.components.map(({ release: pin }) => pin),
    assumptions: composition.assumptions,
    equations,
    conditioning: execution.bindings.map((binding, index) => ({ ...binding,
      transformation: evidence[index].transformation, sourceCells: evidence[index].sourceCells })),
  } };
}

function mixedTraceOutcome({ compiled, split }: Awaited<ReturnType<typeof prepareCompositionConditioning>>, variableId: string) {
  if (!split?.gaussian.length || !split.ordinal.length) {
    throw new KnowledgeWriteError(422, "The mixed composition trace requires both Gaussian and ordinal evidence.");
  }
  const index = compiled.joint.entityIds.indexOf(variableId);
  const outcome = compiled.variables.find(({ variableId: id, source }) => (id ?? source.entityId) === variableId);
  if (index < 0 || !outcome) {
    throw new KnowledgeWriteError(422, "Select an outcome from the composed execution.");
  }
  const moments = (joint: GaussianJoint) => ({ mean: joint.mean[index], variance: joint.covariance[index][index] });
  const factor = compiled.factors.find(({ equation }) =>
    equationVariableKey(equation, compiled.composition.version === 4 ? { timeIndexed: true } : {}) === variableId);
  return { outcome: { ...outcome, variableId, equation: factor?.source }, moments, split };
}

export async function replayMixedCompositionTrace(
  client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[], replay: RecordedExecution, variableId: string,
) {
  const prepared = await prepareCompositionConditioning(client, release, evidenceIds);
  const { compiled, evidence, ir } = prepared;
  const { outcome, moments, split } = mixedTraceOutcome(prepared, variableId);
  let afterGaussian: ReturnType<typeof moments> | undefined;
  const mixture = ir.model.mixture;
  const stages: { gaussian?: MixtureStage; mixed?: MixtureStage } = {};
  const { execution } = executePreparedCompositionConditioning(prepared, replay, {
    observeGaussianStage: (joint) => { afterGaussian = moments(joint); },
    ...(mixture && { observeMixedMixture: (gaussian, mixed) => {
      stages.gaussian = gaussian;
      stages.mixed = mixed;
      afterGaussian = moments(gaussian.posterior);
    } }),
  });
  const { output } = execution;
  if (!afterGaussian || !("responses" in output) || output.evidenceScore.kind !== "log-mixed-density") {
    throw new KnowledgeWriteError(422, "The replay did not yield both mixed conditioning stages.");
  }
  const afterOrdinal = moments(output.posterior);
  let coefficientMixture;
  if (mixture) {
    const calibrated = compiled.factors.find(({ coefficientUncertainty }) => coefficientUncertainty);
    if (!calibrated || !stages.gaussian || !stages.mixed) {
      throw new KnowledgeWriteError(422, "The replay did not yield both coefficient mixture stages.");
    }
    const gaussian = traceMixtureStage(stages.gaussian.components, stages.gaussian.posterior, moments);
    const ordinal = traceMixtureStage(stages.mixed.components, stages.mixed.posterior, moments);
    coefficientMixture = {
      ...await traceAffineCalibration(client, calibrated),
      afterGaussian: gaussian.variance,
      afterOrdinal: ordinal.variance,
      components: mixture.map(({ slope, weight }, node) => ({
        slope, priorWeight: weight, afterGaussian: gaussian.components[node], afterOrdinal: ordinal.components[node],
      })),
    };
  }
  return { ...execution, trace: {
    kind: "mixed-composition-conditioning" as const, version: 1 as const,
    outcome: { ...outcome, afterGaussian, afterOrdinal,
      ordinalChange: { mean: afterOrdinal.mean - afterGaussian.mean, variance: afterOrdinal.variance - afterGaussian.variance } },
    score: output.evidenceScore,
    ...(coefficientMixture && { coefficientMixture }),
    ordinalResponses: output.responses.map((response, row) => ({ ...response, evidenceId: split.ordinal[row].id })),
    constituents: compiled.composition.components.map(({ release: pin }) => pin),
    assumptions: compiled.composition.assumptions,
    conditioning: execution.bindings.map((binding, row) => ({ ...binding,
      transformation: evidence[row].transformation, sourceCells: evidence[row].sourceCells })),
  } };
}

export async function replayMixedCompositionOmission(
  client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[], replay: RecordedExecution, variableId: string,
) {
  const published = await compilePublishedComposition(client, release);
  const prepared = prepareCompiledCompositionConditioning(published, evidenceIds);
  const { outcome, moments, split } = mixedTraceOutcome(prepared, variableId);
  const { mixture } = published;
  const calibrated = prepared.compiled.factors.find(({ coefficientUncertainty }) => coefficientUncertainty);
  function run(selection: typeof prepared, recorded?: RecordedExecution) {
    let components: Parameters<ObserveMixtureComponents>[0] | undefined;
    const { execution } = executePreparedCompositionConditioning(selection, recorded, {
      observeMixture: (conditioned) => { components = conditioned; },
    });
    const { posterior } = execution.output;
    if (mixture && !components) throw new KnowledgeWriteError(422, "The replay did not yield coefficient mixture weights.");
    return { execution, marginal: moments(posterior), stage: components && traceMixtureStage(components, posterior, moments) };
  }
  const { execution, marginal: baseline, stage: baselineStage } = run(prepared, replay);
  const coefficientMixture = mixture && calibrated && baselineStage && {
    ...await traceAffineCalibration(client, calibrated),
    nodes: mixture.map(({ slope, weight }) => ({ slope, priorWeight: weight })),
    baseline: baselineStage,
  };
  const gaussianIds = new Set(split.gaussian.map(({ id }) => id));
  const conditioning = execution.bindings.map((binding, index) => ({
    ...binding, transformation: prepared.evidence[index].transformation, sourceCells: prepared.evidence[index].sourceCells,
  }));
  const omissions = conditioning.map((omitted, index) => {
    const retainedEvidenceIds = evidenceIds.filter((_, position) => position !== index);
    const kind = gaussianIds.has(omitted.pin.id) ? "gaussian" as const : "ordinal" as const;
    const entry = { omitted, kind, retainedEvidenceIds };
    try {
      const { execution: reduced, marginal: without, stage } =
        run(prepareCompiledCompositionConditioning(published, retainedEvidenceIds));
      return { ...entry, status: "estimated" as const, without,
        change: { mean: baseline.mean - without.mean, variance: baseline.variance - without.variance },
        ...(baselineStage && stage && { coefficientMixture: { ...stage, change: {
          withinComponent: baselineStage.variance.withinComponent - stage.variance.withinComponent,
          betweenComponent: baselineStage.variance.betweenComponent - stage.variance.betweenComponent,
        } } }),
        diagnostics: reduced.diagnostics };
    } catch (error) {
      if (!(error instanceof ExecutionError) || error.diagnostic.stage !== "numerical") throw error;
      return { ...entry, status: "unavailable" as const, reason: { code: error.diagnostic.code, message: error.message } };
    }
  });
  return { ...execution, trace: {
    kind: "mixed-composition-observation-omission" as const, version: 1 as const,
    outcome, baseline, omissions, conditioning, assumptions: prepared.compiled.composition.assumptions,
    ...(coefficientMixture && { coefficientMixture }),
  } };
}

export function compositionConditioningResult(
  { compiled, evidence, execution: { request, output } }: ReturnType<typeof executePreparedCompositionConditioning>,
) {
  const { kind, version } = request.identity.method;
  return { ...inferenceResult({ kind, version }, compiled, evidence, output),
    variables: compiled.variables, prior: compiled.joint };
}

export async function conditionComposition(client: Pick<PoolClient, "query">, release: ScientificRelease, evidenceIds: string[]) {
  return compositionConditioningResult(await executeCompositionConditioning(client, release, evidenceIds));
}
