import type { GaussianAggregation, GaussianJoint } from "./compiler-types";
import type { LinearGaussianEquation, LinearGaussianSpecification, StructuralVariableIndex } from "./structural-model-types";
import { readPopulation, readReferencePeriod } from "./variable-contract";
import { KnowledgeWriteError, uuid } from "./write-input";

export const linearGaussianVariableLimit = 64;

type IndexOptions = Pick<LinearGaussianSpecification, "timeIndexed" | "populationIndexed" | "dynamics">;

export function readStructuralVariableIndex(input: Record<string, unknown>): StructuralVariableIndex {
  return {
    entityId: uuid(input, "entityId"),
    ...(input.referencePeriod !== undefined && { referencePeriod: readReferencePeriod(input.referencePeriod) }),
    ...(input.population !== undefined && { population: readPopulation(input.population) }),
  };
}

export function structuralVariableKey({ entityId, referencePeriod, population }: StructuralVariableIndex) {
  const period = referencePeriod ? `@${referencePeriod.start}/${referencePeriod.end}` : "";
  const group = population ? `#${population.entityId}:${population.definitionId}:${population.revision}` : "";
  return entityId + period + group;
}

export function equationVariableKey(equation: LinearGaussianEquation, { timeIndexed, populationIndexed }: IndexOptions = {}) {
  return structuralVariableKey({
    entityId: equation.variable.entityId,
    referencePeriod: timeIndexed ? equation.referencePeriod : undefined,
    population: populationIndexed ? equation.contract?.population : undefined,
  });
}

type AggregationWeights = Omit<GaussianAggregation, "mean" | "contributions"> & {
  contributions: Pick<GaussianAggregation["contributions"][number], "variableId" | "weight">[];
};

export function subgroupContributions(aggregations: AggregationWeights[], joint: GaussianJoint): GaussianAggregation[] {
  const means = new Map(joint.entityIds.map((id, index) => [id, joint.mean[index]]));
  return aggregations.map(({ contributions, ...aggregation }) => ({
    ...aggregation,
    mean: means.get(aggregation.variableId)!,
    contributions: contributions.map(({ variableId, weight }) => {
      const subgroupMean = means.get(variableId)!;
      return { variableId, weight, subgroupMean, weightedMean: weight * subgroupMean };
    }),
  }));
}

export function linearGaussianMoments(
  equations: LinearGaussianEquation[], interventions?: ReadonlyMap<string, number>, indexing: IndexOptions = {},
) {
  return linearGaussianMomentsWithLoadings(equations, interventions, indexing).joint;
}

export function linearGaussianMomentsWithLoadings(
  equations: LinearGaussianEquation[], interventions?: ReadonlyMap<string, number>, indexing: IndexOptions = {},
) {
  if (equations.length < 1 || equations.length > linearGaussianVariableLimit) {
    throw new KnowledgeWriteError(422, `A structural model must define between 1 and ${linearGaussianVariableLimit} variables.`);
  }
  const { timeIndexed, populationIndexed, dynamics } = indexing;
  if (dynamics && !timeIndexed) {
    throw new KnowledgeWriteError(422, "Lagged dynamics require a time-indexed model.");
  }
  for (const { contract, referencePeriod, parents } of equations) {
    if (timeIndexed && (!contract || !referencePeriod || parents.some((parent) => !parent.referencePeriod))) {
      throw new KnowledgeWriteError(422, "Each time-indexed equation requires a contract and reference period, and every parent must identify its period.");
    }
    if (!timeIndexed && parents.some((parent) => parent.referencePeriod)) {
      throw new KnowledgeWriteError(422, "Parent reference periods require a time-indexed model.");
    }
    if (populationIndexed && (!contract || parents.some((parent) => !parent.population))) {
      throw new KnowledgeWriteError(422, "Each population-indexed equation requires a population contract, and every parent must pin its population.");
    }
    if (!populationIndexed && parents.some((parent) => parent.population)) {
      throw new KnowledgeWriteError(422, "Parent population pins require a population-indexed model.");
    }
    if (dynamics === "lagged" && referencePeriod && parents.some(({ referencePeriod: earlier }) => earlier &&
        earlier.end >= referencePeriod.start && (earlier.start !== referencePeriod.start || earlier.end !== referencePeriod.end))) {
      throw new KnowledgeWriteError(422, "A dynamic dependency must use the same reference period or a strictly earlier nonoverlapping period.");
    }
  }
  const byId = new Map(equations.map((equation) => [equationVariableKey(equation, indexing), equation]));
  if (byId.size !== equations.length) {
    throw new KnowledgeWriteError(422, "Each structural variable must have exactly one equation.");
  }
  for (const equation of equations) {
    const { aggregation, variable, contract, referencePeriod, parents } = equation;
    if (!aggregation) continue;
    if (!populationIndexed || !contract || equation.intercept !== 0 || equation.noiseVariance !== 0 || parents.length < 2) {
      throw new KnowledgeWriteError(422, "A weighted subgroup mean requires population indexing, at least two subgroups, and zero intercept and residual variance.");
    }
    const weightSum = parents.reduce((sum, { coefficient }) => sum + coefficient, 0);
    if (!parents.every(({ coefficient }) => Number.isFinite(coefficient) && coefficient >= 0) || Math.abs(weightSum - 1) > 1e-10) {
      throw new KnowledgeWriteError(422, "Subgroup weights must be nonnegative and sum to one.");
    }
    const populations = new Set(parents.map(({ population }) => population?.entityId));
    if (populations.size !== parents.length || populations.has(contract.population.entityId)) {
      throw new KnowledgeWriteError(422, "A weighted mean must use distinct populations other than its own.");
    }
    for (const parent of parents) {
      const subgroup = byId.get(structuralVariableKey(parent));
      if (!subgroup?.contract || subgroup.variable.entityId !== variable.entityId ||
          subgroup.contract.unit !== contract.unit || subgroup.contract.temporalResolution !== contract.temporalResolution ||
          subgroup.referencePeriod?.start !== referencePeriod?.start || subgroup.referencePeriod?.end !== referencePeriod?.end) {
        throw new KnowledgeWriteError(422, "Each weighted subgroup must use the aggregate's variable, unit, and reference period at the same temporal resolution.");
      }
    }
  }
  for (const id of interventions?.keys() ?? []) {
    const equation = byId.get(id);
    if (!equation || equation.aggregation) {
      throw new KnowledgeWriteError(422, "Every fixed assignment must identify a nonaggregate structural variable.");
    }
  }

  const order: LinearGaussianEquation[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(entityId: string) {
    if (visited.has(entityId)) return;
    if (visiting.has(entityId)) throw new KnowledgeWriteError(422, "Structural equations must be acyclic.");
    const equation = byId.get(entityId);
    if (!equation) throw new KnowledgeWriteError(422, "Every parent must have an equation in the same model.");
    if (new Set(equation.parents.map(structuralVariableKey)).size !== equation.parents.length) {
      throw new KnowledgeWriteError(422, "A parent may appear only once per structural equation.");
    }
    visiting.add(entityId);
    for (const parent of equation.parents) visit(structuralVariableKey(parent));
    visiting.delete(entityId);
    visited.add(entityId);
    order.push(equation);
  }
  for (const entityId of byId.keys()) visit(entityId);

  const entityIds = order.map((equation) => equationVariableKey(equation, indexing));
  const indices = new Map(entityIds.map((id, index) => [id, index]));
  const mean: number[] = [];
  const loadings: number[][] = [];
  for (const [index, equation] of order.entries()) {
    const row = Array<number>(order.length).fill(0);
    const fixedValue = interventions?.get(entityIds[index]);
    if (fixedValue !== undefined) {
      // A fixed assignment replaces the entire equation, including its disturbance.
      mean.push(fixedValue);
      loadings.push(row);
      continue;
    }
    let expected = equation.intercept;
    // Express each variable as a weighted sum of independent standard normal errors.
    row[index] = Math.sqrt(equation.noiseVariance);
    for (const dependency of equation.parents) {
      const parent = indices.get(structuralVariableKey(dependency))!;
      expected += dependency.coefficient * mean[parent];
      for (let error = 0; error <= parent; error++) row[error] += dependency.coefficient * loadings[parent][error];
    }
    mean.push(expected);
    loadings.push(row);
  }
  const covariance = loadings.map((row) =>
    loadings.map((other) => row.reduce((sum, weight, column) => sum + weight * other[column], 0)));
  if (!mean.every(Number.isFinite) || covariance.some((row, index) =>
    !row.every(Number.isFinite) || (!interventions?.has(entityIds[index]) && !order[index].aggregation && row[index] <= 0))) {
    throw new KnowledgeWriteError(422, "The model must yield finite moments with positive variances for unfixed, nonaggregate variables.");
  }
  return { joint: { entityIds, mean, covariance }, loadings };
}
