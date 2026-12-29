import "server-only";

import type { PoolClient } from "pg";
import { binaryGraphLimits, type ReleasedBinaryFactor } from "./binary-factor-types";
import { executableEntityDefinitionReference } from "./definition-reference";
import type { Graph } from "./graph-types";
import { getOperationalizations } from "./measurement-records";
import { choice, KnowledgeWriteError, list, object, uuid } from "./write-input";

function factorTable(value: unknown, scopeSize: number, max: number): number[] {
  if (!Array.isArray(value) || value.length !== 2 ** scopeSize ||
      value.some((weight) => typeof weight !== "number" || !Number.isFinite(weight) || weight < 0 || weight > max)) {
    throw new KnowledgeWriteError(400, `A factor table must contain ${2 ** scopeSize} finite weights in range.`);
  }
  return value;
}

export async function prepareBinaryFactorGraph(client: Pick<PoolClient, "query">, graph: Graph, value: unknown) {
  const input = object(value);
  if (!Array.isArray(input.factors) || input.factors.length < 1 || input.factors.length > binaryGraphLimits.factors) {
    throw new KnowledgeWriteError(400, `A binary factor graph requires 1 to ${binaryGraphLimits.factors} factors.`);
  }
  const factors = list(input, "factors", (factor) => {
    if (!Array.isArray(factor.scope) || factor.scope.length < 1 || factor.scope.length > binaryGraphLimits.variables) {
      throw new KnowledgeWriteError(400, `A factor scope requires 1 to ${binaryGraphLimits.variables} constructs.`);
    }
    const scope = factor.scope.map((entry) => executableEntityDefinitionReference(graph, entry, "A factor variable"));
    if (new Set(scope.map(({ entityId }) => entityId)).size !== scope.length) {
      throw new KnowledgeWriteError(422, "Each construct may appear only once in a factor scope.");
    }
    const kind = choice(factor, "kind", ["potential", "observation"] as const);
    if (kind === "potential") {
      const weights = factorTable(factor.weights, scope.length, Number.MAX_VALUE);
      if (weights.every((weight) => weight === 0)) {
        throw new KnowledgeWriteError(422, "A potential must assign positive weight to at least one state.");
      }
      return { kind, scope, weights };
    }
    return { kind, scope, operationalizationId: uuid(factor, "operationalizationId"),
      positiveLikelihood: factorTable(factor.positiveLikelihood, scope.length, 1) };
  });
  const variables = new Set(factors.flatMap(({ scope }) => scope.map(({ entityId }) => entityId)));
  if (variables.size > binaryGraphLimits.variables) {
    throw new KnowledgeWriteError(422, `Exact binary inference supports up to ${binaryGraphLimits.variables} variables.`);
  }
  const observationIds = factors.flatMap((factor) => factor.kind === "observation" ? [factor.operationalizationId] : []);
  if (new Set(observationIds).size !== observationIds.length) {
    throw new KnowledgeWriteError(422, "An operationalization may identify only one observation factor per graph.");
  }
  const operationalizations = await getOperationalizations(client, graph.domain.id, observationIds);
  return { factors: factors.map((factor): ReleasedBinaryFactor => {
    if (factor.kind === "potential") return factor;
    const { operationalizationId, ...definition } = factor;
    const operationalization = operationalizations.get(operationalizationId);
    if (!operationalization) {
      throw new KnowledgeWriteError(422, "Each observation factor must use an operationalization from the selected domain.");
    }
    return { ...definition, operationalization };
  }) };
}
