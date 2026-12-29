import "server-only";

import type { PoolClient } from "pg";
import { getEvidenceRecords } from "./dataset-evidence";
import { directCountObservationIssue, observedCountDefinition, readDirectCountMeasurement } from "./direct-count";
import { measurementObservationIssue } from "./gaussian-observations";
import type { Graph } from "./graph-types";
import { getMeasurementModel } from "./measurement-models";
import type { CompiledPoisson, PoissonPriorAlternative, PoissonRelease, UniformCoefficientPrior } from "./poisson-types";
import { observationCoverageIssue, samePopulation } from "./variable-contract";
import { checkFields, choice, finiteNumber, KnowledgeWriteError, list, object, revision, string, uuid } from "./write-input";

export function poissonTrainingDesignIssue(withSlope: boolean, covariates: readonly number[]) {
  if (covariates.length === 0) {
    return { code: "poisson-no-training-rows", message: "A Poisson fit requires at least one training row." };
  }
  if (withSlope && Math.max(...covariates) - Math.min(...covariates) < 1e-8) {
    return { code: "poisson-training-rank", message: "A Poisson slope requires variation in the training covariate." };
  }
}

export function readPoissonPrior(value: unknown): UniformCoefficientPrior {
  const input = object(value);
  checkFields(input, ["lower", "upper", "rationale"], "Uniform coefficient prior");
  const lower = finiteNumber(input, "lower");
  const upper = finiteNumber(input, "upper");
  if (lower < -30 || upper > 30 || upper - lower < 1e-6) {
    throw new KnowledgeWriteError(422, "Poisson prior bounds must be within [-30, 30] and at least 0.000001 apart.");
  }
  return { lower, upper, rationale: string(input, "rationale") };
}

function checkPoissonRateBounds(
  offset: number, x: number, intercept: UniformCoefficientPrior, slope?: UniformCoefficientPrior,
) {
  const { lower, upper } = slope ?? { lower: 0, upper: 0 };
  if (offset + intercept.lower + Math.min(lower * x, upper * x) < -40 ||
      offset + intercept.upper + Math.max(lower * x, upper * x) > Math.log(1e6)) {
    throw new KnowledgeWriteError(422, "The rate across the prior bounds must stay between exp(-40) and 1000000 for each row.");
  }
}

export function alternativePoissonPriors(
  { specification: { interceptPrior, covariate }, design }: CompiledPoisson["model"],
  { coefficient, prior }: PoissonPriorAlternative,
) {
  if (coefficient === "slope" && !covariate) {
    throw new KnowledgeWriteError(422, "The released model has no slope prior.");
  }
  const intercept = coefficient === "intercept" ? prior : interceptPrior;
  const slope = coefficient === "slope" ? prior : covariate?.prior;
  for (const { offset, x } of design) checkPoissonRateBounds(offset, x, intercept, slope);
  return { intercept, slope };
}

export async function preparePoissonRelease(
  client: Pick<PoolClient, "query">, graph: Graph, input: Record<string, unknown>,
): Promise<PoissonRelease | undefined> {
  if (input.poissonModel === undefined) return undefined;
  if (["composition", "structuralModel", "structuralEvidenceIds", "gaussianMeasurement", "gaussianMeasurements",
    "measurementModels", "binaryFactorGraph", "measurement", "structure"].some((key) => input[key] !== undefined)) {
    throw new KnowledgeWriteError(400, "A Poisson release takes its model, measurement pin, and evidence split in poissonModel.");
  }
  const fields = object(input.poissonModel);
  checkFields(fields, ["kind", "version", "assumptions", "measurement", "exposure", "interceptPrior", "covariate", "rows"], "Poisson model");
  if (fields.kind !== "poisson-log-linear" || fields.version !== 1) {
    throw new KnowledgeWriteError(422, "Use poisson-log-linear specification version 1.");
  }
  const pin = object(fields.measurement);
  checkFields(pin, ["id", "revision"], "Direct-count measurement pin");
  const model = await getMeasurementModel(client, uuid(pin, "id"), revision(pin, "revision"), graph.domain.id);
  if (model.specification.kind !== "direct-count" || model.specification.version !== 1) {
    throw new KnowledgeWriteError(422, "A Poisson release requires a version-1 direct-count measurement revision.");
  }
  const channel = readDirectCountMeasurement(graph, model.specification.channel);
  const measurement = { ...channel, measurementModel: { id: model.id, revision: model.revision, specificationVersion: 1 as const } };
  const exposureFields = object(fields.exposure);
  checkFields(exposureFields, ["target", "unit"], "Poisson exposure");
  const exposure = { target: observedCountDefinition(graph, exposureFields.target, "Exposure"), unit: string(exposureFields, "unit", 100) };
  const covariateFields = fields.covariate === undefined ? undefined : object(fields.covariate);
  if (covariateFields) checkFields(covariateFields, ["target", "unit", "center", "scale", "prior"], "Poisson covariate");
  const covariate = covariateFields && {
    target: observedCountDefinition(graph, covariateFields.target, "Covariate"), unit: string(covariateFields, "unit", 100),
    center: finiteNumber(covariateFields, "center"), scale: finiteNumber(covariateFields, "scale"), prior: readPoissonPrior(covariateFields.prior),
  };
  if (new Set([measurement.target.entityId, exposure.target.entityId, ...(covariate ? [covariate.target.entityId] : [])]).size !== (covariate ? 3 : 2) ||
      (covariate && covariate.scale <= 0)) {
    throw new KnowledgeWriteError(422, "Use distinct outcome and predictor definitions and a positive covariate scale.");
  }
  const manifest = list(fields, "rows", (row) => {
    checkFields(row, ["role", "countEvidenceId", "exposureEvidenceId", "covariateEvidenceId"], "Poisson evidence row");
    if (!covariate && row.covariateEvidenceId !== undefined) {
      throw new KnowledgeWriteError(400, "Covariate evidence requires a declared covariate.");
    }
    return { role: choice(row, "role", ["training", "holdout"]), count: uuid(row, "countEvidenceId"),
      exposure: uuid(row, "exposureEvidenceId"), covariate: covariate && uuid(row, "covariateEvidenceId") };
  });
  if (manifest.length > 20 || !manifest.some(({ role }) => role === "training") || !manifest.some(({ role }) => role === "holdout")) {
    throw new KnowledgeWriteError(422, "Supply up to 20 rows with at least one training and one holdout observation.");
  }
  const ids = manifest.flatMap(({ count, exposure, covariate }) => [count, exposure, ...(covariate ? [covariate] : [])]);
  if (new Set(ids).size !== ids.length) throw new KnowledgeWriteError(422, "Use each Poisson evidence record only once.");
  const evidence = new Map((await getEvidenceRecords(client, ids)).map((record) => [record.id, record]));
  const rows = manifest.map(({ role, count, exposure, covariate }) => ({ role, count: evidence.get(count)!,
    exposure: evidence.get(exposure)!, ...(covariate && { covariate: evidence.get(covariate)! }) }));
  const specification = { kind: "poisson-log-linear", version: 1, assumptions: string(fields, "assumptions"),
    measurement, exposure, interceptPrior: readPoissonPrior(fields.interceptPrior), ...(covariate && { covariate }), rows } as const;
  validatePoissonRows(graph.domain.id, specification);
  return specification;
}

function validatePoissonRows(domainId: string, model: PoissonRelease) {
  function reject(message: string): never {
    throw new KnowledgeWriteError(422, message);
  }
  const trainingX = new Set<number>();
  const scopes = model.rows.map(({ count, exposure, covariate, role }) => {
    const scope = count.observation.coverage;
    const issue = directCountObservationIssue(model.measurement, count);
    if (issue || !scope) reject(`Count evidence ${count.id} ${issue ?? "requires exact coverage."}`);
    const predictors = [[exposure, model.exposure], ...(covariate && model.covariate ? [[covariate, model.covariate] as const] : [])] as const;
    for (const [record, spec] of predictors) {
      if (record.domainId !== domainId || measurementObservationIssue(spec, record) ||
          observationCoverageIssue(scope, record.observation.coverage) || record.observation.rowKey !== count.observation.rowKey ||
          record.dataset.id !== count.dataset.id || record.dataset.version !== count.dataset.version) {
        reject(`Predictor evidence ${record.id} must match the row, dataset version, scope, definition, and unit.`);
      }
      if (record.sourceCells.some((cell) => count.sourceCells.some((outcome) =>
        cell.sourceLine === outcome.sourceLine && cell.sourceColumn === outcome.sourceColumn))) {
        reject(`Predictor evidence ${record.id} must not reuse the outcome source cell.`);
      }
    }
    if (count.domainId !== domainId || count.observation.value > 100_000 || exposure.observation.value < 1e-6 ||
        exposure.observation.value > 1e9) reject("Poisson rows must be local with counts at most 100000 and exposures in [0.000001, 1000000000].");
    const x = covariate && model.covariate ? (covariate.observation.value - model.covariate.center) / model.covariate.scale : 0;
    if (!Number.isFinite(x) || Math.abs(x) > 4) reject("The transformed covariate must be within [-4, 4].");
    checkPoissonRateBounds(Math.log(exposure.observation.value), x, model.interceptPrior, model.covariate?.prior);
    if (role === "training") trainingX.add(x);
    return { ...scope, role };
  });
  const trainingIssue = poissonTrainingDesignIssue(Boolean(model.covariate), [...trainingX]);
  if (trainingIssue) reject(trainingIssue.message);
  const first = scopes[0];
  if (scopes.some((scope) => !samePopulation(first.population, scope.population) ||
      first.geography.namespace !== scope.geography.namespace || first.temporalResolution !== scope.temporalResolution)) {
    reject("Poisson rows must share a population definition, geography namespace, and reporting resolution.");
  }
  for (const [index, scope] of scopes.entries()) {
    if (scopes.slice(0, index).some((other) => scope.geography.code === other.geography.code &&
      scope.referencePeriod.start <= other.referencePeriod.end && other.referencePeriod.start <= scope.referencePeriod.end)) {
      reject("Poisson outcome rows must not have overlapping reporting periods in the same geography.");
    }
    if (scope.role === "holdout" && scopes.some((other) => other.role === "training" &&
      scope.referencePeriod.start <= other.referencePeriod.end)) reject("Holdout periods must follow all training periods.");
  }
}
