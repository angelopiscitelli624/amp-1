import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { readReleasePin } from "./comparison-inputs";
import { compiledReleaseReference, compileLinearGaussian, compilePoissonExecution } from "./compiler";
import { CompositionCompatibilityError, withCompositionDiagnostic } from "./composition-diagnostics";
import { ExecutionError } from "./execution-diagnostics";
import { completeMeasurementCoverageIssue, selectGaussianMeasurements } from "./gaussian-observations";
import { conditionGaussianJoint, datasetEvidencePin, inferenceResult, prepareConditioning, recordGaussianBindings,
  type RecordedExecution } from "./inference-engine";
import { equationVariableKey, structuralVariableKey } from "./linear-gaussian";
import type { GaussianPoissonManifest, PublishedGaussianPoisson } from "./model-composition-types";
import { gaussianPredictorLimits, integratePoisson } from "./poisson-quadrature";
import { alternativePoissonPriors, poissonTrainingDesignIssue } from "./poisson-release";
import type { PoissonPriorAlternative, UniformCoefficientPrior } from "./poisson-types";
import type { ScientificRelease } from "./release-types";
import { getCompositionConstituent } from "./releases";
import { observationCoverageMismatch, readReferencePeriod } from "./variable-contract";
import { checkFields, choice, KnowledgeWriteError, object, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
const method = { kind: "gaussian-poisson-predictive-quadrature", version: 1, ...gaussianPredictorLimits } as const;

export function readGaussianPoisson(input: Record<string, unknown>): GaussianPoissonManifest {
  checkFields(input, ["version", "prediction", "dependence", "source", "target", "mapping", "assumptions"], "Gaussian-to-Poisson composition");
  const source = object(input.source);
  const target = object(input.target);
  const mapping = object(input.mapping);
  checkFields(source, ["release", "entityId", "referencePeriod"], "Gaussian output");
  checkFields(target, ["release", "role", "entityId", "countEvidenceId"], "Poisson prediction input");
  checkFields(mapping, ["kind", "unit", "semanticCorrespondence"], "Quantity mapping");
  const targetId = uuid(target, "entityId");
  if (target.role !== "covariate") throw new CompositionCompatibilityError({
    category: "mathematical", code: "unsupported-target-role", path: "/composition/target/role",
  }, `Poisson endpoint ${targetId}: only the holdout covariate can receive a Gaussian output.`);
  const readPin = (value: unknown, side: "source" | "target") => withCompositionDiagnostic({
    category: "pin", code: "invalid-release-pin", path: `/composition/${side}/release`,
  }, () => readReleasePin(object(value)));
  return { version: 5, prediction: choice(input, "prediction", ["full-gaussian-extrapolation-v1"]),
    dependence: choice(input, "dependence", ["conditionally-independent"]), assumptions: string(input, "assumptions"),
    source: { release: readPin(source.release, "source"), entityId: uuid(source, "entityId"),
      referencePeriod: withCompositionDiagnostic({ category: "scope", code: "invalid-period", path: "/composition/source/referencePeriod" },
        () => readReferencePeriod(source.referencePeriod)) },
    target: { release: readPin(target.release, "target"), role: "covariate", entityId: targetId, countEvidenceId: uuid(target, "countEvidenceId") },
    mapping: { kind: choice(mapping, "kind", ["identity"]), unit: string(mapping, "unit", 100),
      semanticCorrespondence: withCompositionDiagnostic({
        category: "semantic", code: "missing-correspondence", path: "/composition/mapping/semanticCorrespondence",
      }, () => string(mapping, "semanticCorrespondence")) } };
}

async function resolvePrediction(client: Reader, manifest: GaussianPoissonManifest) {
  const { source, target, mapping } = manifest;
  const [left, right] = await Promise.all([source.release, target.release].map(async (pin, index) => {
    const path = index === 0 ? "/composition/source/release" : "/composition/target/release";
    const release = await getCompositionConstituent(client, pin.id, path);
    if (release.snapshotSha256 !== pin.snapshotSha256) {
      throw new CompositionCompatibilityError({ category: "pin", code: "fingerprint-mismatch", path },
        "The pinned release snapshot fingerprint does not match.");
    }
    return release;
  }));
  const key = structuralVariableKey(source);
  const sourceName = `${left.id}/${key}`;
  const targetName = `${right.id}/${target.entityId} (row ${target.countEvidenceId})`;
  const spec = left.snapshot.structuralModel?.specification;
  if (spec?.kind !== "linear-gaussian" || !spec.timeIndexed || spec.populationIndexed) {
    throw new CompositionCompatibilityError(spec?.kind !== "linear-gaussian"
      ? { category: "mathematical", code: "unsupported-source-family", path: "/composition/source/release" }
      : { category: "scope", code: "unsupported-source-index", path: "/composition/source/release" },
    `Source ${sourceName} requires a time-indexed linear-Gaussian output without population indexing.`);
  }
  if (left.domainId === right.domainId || right.snapshot.poissonModel?.kind !== "poisson-log-linear") {
    throw new CompositionCompatibilityError({ category: "mathematical",
      code: right.snapshot.poissonModel?.kind !== "poisson-log-linear" ? "unsupported-target-family" : "same-domain",
      path: "/composition/target/release" }, `Target ${targetName} requires a Poisson release in a distinct domain.`);
  }
  const gaussian = compileLinearGaussian(left);
  const poisson = compilePoissonExecution(right).model;
  const { covariate, rows } = poisson.specification;
  if (!covariate || covariate.target.entityId !== target.entityId) throw new CompositionCompatibilityError({
    category: "semantic", code: "covariate-mismatch", path: "/composition/target/entityId",
  }, `Target ${targetName} must pin the released Poisson covariate.`);
  const index = rows.findIndex(({ count, role }) => role === "holdout" && count.id === target.countEvidenceId);
  const row = rows[index];
  if (!row?.covariate) throw new CompositionCompatibilityError({
    category: "scope", code: "holdout-row-required", path: "/composition/target/countEvidenceId",
  }, `Target ${targetName} requires a pinned holdout row with covariate evidence.`);
  const position = spec.equations.findIndex((equation) => equationVariableKey(equation, spec) === key);
  const equation = spec.equations[position];
  if (!equation?.contract || !equation.referencePeriod) throw new CompositionCompatibilityError({
    category: "scope", code: "source-equation-required", path: "/composition/source",
  }, `Source ${sourceName} requires a released equation and scope contract.`);
  if (equation.contract.unit !== mapping.unit || covariate.unit !== mapping.unit) throw new CompositionCompatibilityError({
    category: "semantic", code: "unit-mismatch", path: "/composition/mapping/unit",
  }, `Identity mapping ${sourceName} to ${targetName} requires identical released units.`);
  const issue = observationCoverageMismatch({ ...equation.contract, referencePeriod: equation.referencePeriod }, row.covariate.observation.coverage);
  if (issue) throw new CompositionCompatibilityError({
    category: "scope", code: issue.code,
    path: issue.code === "period-mismatch" ? "/composition/source/referencePeriod" : "/composition/target/countEvidenceId",
  }, `Scope mismatch: target ${targetName} ${issue.message}`);
  const validation = { version: 5 as const, sourceEquation: `/structuralModel/specification/equations/${position}`,
    targetRow: `/poissonModel/rows/${index}`, exposureEvidenceId: row.exposure.id, covariateEvidenceId: row.covariate.id,
    trainingEvidenceIds: rows.filter(({ role }) => role === "training").flatMap((r) => [r.count.id, r.exposure.id, r.covariate!.id]) };
  return { gaussian, poisson, targetDomainId: right.domainId, sourceAssumptions: spec.assumptions,
    covariate, covariateEvidence: row.covariate, row, offset: poisson.design[index].offset, key, validation };
}

export async function prepareGaussianPoisson(client: Reader, manifest: GaussianPoissonManifest): Promise<PublishedGaussianPoisson> {
  const { validation } = await resolvePrediction(client, manifest);
  return { ...manifest, validation };
}

export async function compileGaussianPoisson(client: Reader, release: ScientificRelease) {
  const manifest = release.snapshot.composition;
  if (manifest?.version !== 5 || !release.validation.valid || release.snapshotFormat !== 1) {
    throw new KnowledgeWriteError(422, "Select a validated Gaussian-to-Poisson composition.");
  }
  const resolved = await resolvePrediction(client, manifest);
  if (!isDeepStrictEqual(resolved.validation, manifest.validation)) {
    throw new CompositionCompatibilityError({ category: "pin", code: "recorded-binding-mismatch", path: "/composition/validation" },
      "The recorded prediction endpoints or evidence differ from the pinned component snapshots.");
  }
  const model = { compiler: { mode: "gaussian-poisson-prediction", version: 1 } as const, release: compiledReleaseReference(release),
    predictionContract: manifest, exposure: resolved.row.exposure.observation.value, covariate: resolved.covariate,
    interceptPrior: resolved.poisson.specification.interceptPrior,
    evidence: resolved.gaussian.structuralEvidence ?? [] };
  return { resolved, model, ir: { kind: "gaussian-poisson-prediction", irVersion: 1 as const, model,
    composition: { source: { releaseId: release.id, snapshotPointer: "/composition" }, manifest } } };
}

function standardizeGaussianPredictor(mean: number, variance: number, { center, scale }: { center: number; scale: number }) {
  return { mean: (mean - center) / scale, variance: variance / scale ** 2 };
}

function integrateGaussianPoisson(
  { poisson, row, offset, covariate }: Awaited<ReturnType<typeof resolvePrediction>>,
  mean: number, variance: number,
  { priors = { intercept: poisson.specification.interceptPrior, slope: covariate.prior },
    training = poisson.design.filter(({ role }) => role === "training") }: {
    priors?: { intercept: UniformCoefficientPrior; slope?: UniformCoefficientPrior };
    training?: typeof poisson.design;
  } = {},
) {
  const { mean: x, variance: xVariance } = standardizeGaussianPredictor(mean, variance, covariate);
  if (!Number.isFinite(x) || !Number.isFinite(xVariance) || xVariance < 0) {
    throw new ExecutionError({ stage: "numerical", code: "nonfinite-standardized-predictor",
      message: "The extrapolated standardized Gaussian moments must be finite." });
  }
  return integratePoisson(priors.intercept, priors.slope, training,
    [{ x, xVariance, count: row.count.observation.value, offset }]);
}

export function prepareGaussianPoissonConditioning({ resolved, model, ir }: Awaited<ReturnType<typeof compileGaussianPoisson>>,
  evidenceIds: string[], replay?: RecordedExecution) {
  const { gaussian, poisson, row, key } = resolved;
  const evidence = evidenceIds.map((id) => {
    const record = model.evidence.find((entry) => entry.id === id);
    if (!record) throw new KnowledgeWriteError(422, `Gaussian prediction evidence ${id} is not pinned by the source release.`);
    return record;
  });
  const channels = evidence.length ? selectGaussianMeasurements(gaussian, evidence) : [];
  for (const [index, channel] of channels.entries()) {
    const issue = completeMeasurementCoverageIssue(channel, evidence[index]);
    if (issue) throw new KnowledgeWriteError(422, `Gaussian observation ${evidence[index].id} ${issue}`);
  }
  const bindingResult = recordGaussianBindings(evidence, channels);
  return { evidence, bindings: bindingResult.bindings, execution: prepareConditioning({ method, accuracy: "approximate", evidencePin: datasetEvidencePin,
    condition: () => {
      const { posterior, evidenceScore } = conditionGaussianJoint(gaussian.joint, evidence, channels);
      const i = posterior.entityIds.indexOf(key);
      const mean = posterior.mean[i];
      const variance = posterior.covariance[i][i];
      const fit = integrateGaussianPoisson(resolved, mean, variance);
      return { ...bindingResult, diagnostics: fit.diagnostics, output: {
        posterior: { kind: "gaussian-covariate-and-poisson-coefficients", mean, variance, coefficients: fit.coefficients },
        evidenceScore: { kind: "log-gaussian-density-poisson-mass" as const, value: evidenceScore.value + fit.logTrainingEvidence,
          gaussianLogDensity: evidenceScore.value, poissonLogTrainingMass: fit.logTrainingEvidence },
        prediction: { ...fit.predictions[0], countEvidenceId: row.count.id, observedCount: row.count.observation.value,
          unit: poisson.specification.measurement.unit, exposure: model.exposure, coverage: row.count.observation.coverage },
        integration: fit.integration } };
    } }, ir, evidence, replay) };
}

async function executeGaussianPoisson(client: Reader, release: ScientificRelease, evidenceIds: string[], replay?: RecordedExecution) {
  const compiled = await compileGaussianPoisson(client, release);
  const { execution, evidence } = prepareGaussianPoissonConditioning(compiled, evidenceIds, replay);
  return { compiled, evidence, run: execution.run() };
}

export async function predictGaussianPoisson(client: Reader, release: ScientificRelease, evidenceIds: string[],
  recorded: boolean, replay?: RecordedExecution) {
  const { compiled: { model }, run } = await executeGaussianPoisson(client, release, evidenceIds, replay);
  return recorded ? run : { ...inferenceResult(method, model, run.request.evidence, run.output), diagnostics: run.diagnostics,
    predictionContract: model.predictionContract };
}

export type GaussianPoissonExecution = Awaited<ReturnType<typeof executeGaussianPoisson>>["run"];

function predictionEstimates({ mean, variance, logPredictiveMass, conditionalCountVariance, coefficientVariance, predictorVariance }:
  ReturnType<typeof integrateGaussianPoisson>["predictions"][number]) {
  return { mean, variance, logPredictiveMass, conditionalCountVariance, coefficientVariance, predictorVariance: predictorVariance ?? 0 };
}

function predictionChange(left: ReturnType<typeof predictionEstimates>, right: ReturnType<typeof predictionEstimates>) {
  return { mean: left.mean - right.mean, variance: left.variance - right.variance,
    logPredictiveMass: left.logPredictiveMass - right.logPredictiveMass,
    conditionalCountVariance: left.conditionalCountVariance - right.conditionalCountVariance,
    coefficientVariance: left.coefficientVariance - right.coefficientVariance,
    predictorVariance: left.predictorVariance - right.predictorVariance };
}

export async function replayGaussianPoissonPriorSensitivity(
  client: Reader, release: ScientificRelease, evidenceIds: string[], request: RecordedExecution, countEvidenceId: string,
  { coefficient, prior }: PoissonPriorAlternative,
) {
  const { compiled: { resolved, model }, run } = await executeGaussianPoisson(client, release, evidenceIds, request);
  const { posterior: { mean, variance }, prediction } = run.output;
  if (countEvidenceId !== prediction.countEvidenceId) {
    throw new KnowledgeWriteError(422, "Select the holdout count pinned by the composed prediction.");
  }
  const { poisson, covariate } = resolved;
  const priors = alternativePoissonPriors(poisson, { coefficient, prior });
  const fit = integrateGaussianPoisson(resolved, mean, variance, { priors });
  const baseline = predictionEstimates(prediction);
  const alternative = predictionEstimates(fit.predictions[0]);
  return { ...run, trace: {
    kind: "gaussian-poisson-coefficient-prior-sensitivity" as const, version: 1 as const,
    inputs: { version: 1 as const, execution: run.request, countEvidenceId, coefficient, prior },
    unit: prediction.unit,
    predictor: { mean, variance, unit: model.predictionContract.mapping.unit,
      standardized: standardizeGaussianPredictor(mean, variance, covariate) },
    releasedPriors: { intercept: poisson.specification.interceptPrior, slope: covariate.prior },
    baseline, alternative,
    change: predictionChange(alternative, baseline),
    diagnostics: fit.diagnostics, integration: fit.integration,
  } };
}

export async function replayGaussianPoissonTrainingOmission(
  client: Reader, release: ScientificRelease, evidenceIds: string[], request: RecordedExecution,
) {
  const { compiled: { resolved, model }, run } = await executeGaussianPoisson(client, release, evidenceIds, request);
  const { posterior: { mean, variance }, prediction } = run.output;
  const { poisson, covariate } = resolved;
  const training = poisson.specification.rows.flatMap((row, index) =>
    row.role === "training" ? [{ row, index, design: poisson.design[index] }] : []);
  const baseline = predictionEstimates(prediction);
  const omissions = training.map(({ row, index }) => {
    const omitted = { rowKey: row.count.observation.rowKey, bindings: (["count", "exposure", "covariate"] as const).map((role) => ({
      role, ...predictionInput(row[role]!, `/poissonModel/rows/${index}/${role}`),
    })) };
    const retained = training.filter((entry) => entry.index !== index);
    const retainedCountEvidenceIds = retained.map(({ row }) => row.count.id);
    const entry = { omitted, retainedCountEvidenceIds };
    const issue = poissonTrainingDesignIssue(true, retained.map(({ design }) => design.x));
    if (issue) return { ...entry, status: "unavailable" as const, reason: issue };
    try {
      const fit = integrateGaussianPoisson(resolved, mean, variance, { training: retained.map(({ design }) => design) });
      const refit = predictionEstimates(fit.predictions[0]);
      return { ...entry, status: "estimated" as const, refit, change: predictionChange(baseline, refit),
        diagnostics: fit.diagnostics, integration: fit.integration };
    } catch (error) {
      if (!(error instanceof ExecutionError) || error.diagnostic.stage !== "numerical") throw error;
      return { ...entry, status: "unavailable" as const, reason: { code: error.diagnostic.code, message: error.message } };
    }
  });
  return { ...run, trace: {
    kind: "gaussian-poisson-training-row-omission" as const, version: 1 as const,
    predictor: { mean, variance, unit: model.predictionContract.mapping.unit,
      standardized: standardizeGaussianPredictor(mean, variance, covariate) },
    priors: { intercept: poisson.specification.interceptPrior, slope: covariate.prior },
    baseline, omissions,
  } };
}

function omissionEstimates({ posterior, prediction }: GaussianPoissonExecution["output"]) {
  return {
    gaussianMean: posterior.mean, gaussianVariance: posterior.variance,
    mean: prediction.mean, variance: prediction.variance, predictorVariance: prediction.predictorVariance ?? 0,
    logPredictiveMass: prediction.logPredictiveMass,
  };
}

export async function replayGaussianPoissonOmission(client: Reader, release: ScientificRelease, evidenceIds: string[], request: RecordedExecution) {
  const { compiled, run } = await executeGaussianPoisson(client, release, evidenceIds, request);
  if (!evidenceIds.length) throw new KnowledgeWriteError(422, "Observation omission requires at least one pinned Gaussian observation.");

  const baseline = omissionEstimates(run.output);
  const omissions = run.bindings.map((omitted, index) => {
    const retainedEvidenceIds = evidenceIds.filter((_, position) => position !== index);
    try {
      const reduced = prepareGaussianPoissonConditioning(compiled, retainedEvidenceIds).execution.run();
      const without = omissionEstimates(reduced.output);
      const change = {
        gaussianMean: baseline.gaussianMean - without.gaussianMean,
        gaussianVariance: baseline.gaussianVariance - without.gaussianVariance,
        mean: baseline.mean - without.mean, variance: baseline.variance - without.variance,
        predictorVariance: baseline.predictorVariance - without.predictorVariance,
        logPredictiveMass: baseline.logPredictiveMass - without.logPredictiveMass,
      };
      return { omitted, retainedEvidenceIds, status: "estimated" as const, without, change, diagnostics: reduced.diagnostics };
    } catch (error) {
      if (!(error instanceof ExecutionError) || error.diagnostic.stage !== "numerical") throw error;
      return { omitted, retainedEvidenceIds, status: "unavailable" as const,
        reason: { code: error.diagnostic.code, message: error.message } };
    }
  });
  return { ...run, trace: { kind: "gaussian-poisson-observation-omission" as const, version: 1 as const, baseline, omissions } };
}

function predictionInput(record: Parameters<typeof datasetEvidencePin>[0], snapshotPointer: string) {
  return { pin: datasetEvidencePin(record), transformation: record.transformation, sourceCells: record.sourceCells, snapshotPointer };
}

export async function replayGaussianPoissonPrediction(client: Reader, release: ScientificRelease, evidenceIds: string[], request: RecordedExecution) {
  const { compiled, evidence, run } = await executeGaussianPoisson(client, release, evidenceIds, request);
  const { resolved: { poisson, covariate, covariateEvidence, row, offset, key, sourceAssumptions },
    model: { predictionContract: manifest } } = compiled;
  const { mean, variance } = run.output.posterior;
  const { interceptPrior, measurement, assumptions } = poisson.specification;
  return { ...run, trace: {
    kind: "gaussian-poisson-prediction" as const, version: 1 as const,
    source: { ...manifest.source, variableKey: key, equationPointer: manifest.validation.sourceEquation, assumptions: sourceAssumptions,
      gaussian: { mean, variance },
      conditioning: run.bindings.map((binding, index) => ({ ...binding,
        transformation: evidence[index].transformation, sourceCells: evidence[index].sourceCells })) },
    mapping: { ...manifest.mapping, dependence: manifest.dependence, extrapolation: manifest.prediction, assumptions: manifest.assumptions,
      center: covariate.center, scale: covariate.scale, standardized: standardizeGaussianPredictor(mean, variance, covariate) },
    target: { release: manifest.target.release, modelSource: poisson.source, assumptions,
      measurement: { source: poisson.measurementSource, assumptions: measurement.assumptions, variance: 0 },
      scoringOutcome: predictionInput(row.count, `${manifest.validation.targetRow}/count`),
      exposure: predictionInput(row.exposure, `${manifest.validation.targetRow}/exposure`),
      compatibilityCovariate: predictionInput(covariateEvidence, `${manifest.validation.targetRow}/covariate`),
      offset,
      trainingEvidenceIds: manifest.validation.trainingEvidenceIds,
      priors: { intercept: interceptPrior, slope: covariate.prior } },
    unavailable: { attribution: "Individual conditioning-evidence and causal effects are unestimated.",
      structuralUncertainty: "Variance is conditional on the released equations, identity mapping, likelihood and priors." },
  } };
}
