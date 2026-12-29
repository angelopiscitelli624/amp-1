import "server-only";

import type { PoolClient } from "pg";
import { entityDefinitionReference, executableEntityDefinitionReference, readEntityDefinitionReference } from "./definition-reference";
import type { Graph } from "./graph-types";
import { equationVariableKey, linearGaussianMoments, linearGaussianVariableLimit,
  readStructuralVariableIndex, structuralVariableKey } from "./linear-gaussian";
import type { LinearGaussianCausalAssumptions, LinearGaussianSpecification, StructuralModelRevision } from "./structural-model-types";
import { readReferencePeriod, readVariableContract } from "./variable-contract";
import type { Provenance } from "./write-handler";
import { checkFields, choice, finiteNumber, KnowledgeWriteError, list, object, revision, string, uuid } from "./write-input";
import { nextRevision } from "./write-records";

type Reader = Pick<PoolClient, "query">;
const columns = `
  model_id as id, domain_id as "domainId", revision, framework_id as "frameworkId",
  framework_revision as "frameworkRevision", label, specification,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance
`;

function populationChildren(graph: Graph) {
  const localPopulations = new Set(graph.entities.filter((entity) => entity.kind === "population" && !entity.sourceFramework)
    .map(({ id }) => id));
  const children = new Map<string, Set<string>>();
  for (const { fromEntityId, target, kind, status } of graph.entityRelationships ?? []) {
    if (kind !== "subtype_of" || status === "withdrawn" || target.frameworkId !== graph.framework.id ||
        target.frameworkRevision !== graph.framework.revision || !localPopulations.has(target.entityId) ||
        !localPopulations.has(fromEntityId)) continue;
    const members = children.get(target.entityId) ?? new Set<string>();
    members.add(fromEntityId);
    children.set(target.entityId, members);
  }
  return children;
}

function modelPopulationIds(graph: Graph, specification: LinearGaussianSpecification, children: ReturnType<typeof populationChildren>) {
  if (!specification.population) throw new KnowledgeWriteError(422, "A population-indexed model requires a model population.");
  const root = executableEntityDefinitionReference(graph, specification.population, "The model population");
  const populations = new Set([root.entityId]);
  for (const id of populations) {
    for (const child of children.get(id) ?? []) populations.add(child);
  }
  return populations;
}

export function validateStructuralDefinitions(graph: Graph, specification: LinearGaussianSpecification) {
  const kinds = new Map(graph.entities.map(({ id, kind }) => [id, kind]));
  const children = specification.populationIndexed ? populationChildren(graph) : undefined;
  const populations = children && modelPopulationIds(graph, specification, children);
  for (const { variable, contract, aggregation, parents } of specification.equations) {
    executableEntityDefinitionReference(graph, variable, "A structural variable");
    const kind = kinds.get(variable.entityId);
    if (kind !== "construct" && kind !== "observed_variable") {
      throw new KnowledgeWriteError(422, "Structural variables must reference constructs or observed variables.");
    }
    if (contract) {
      const population = entityDefinitionReference(graph, contract.population, "The variable contract population");
      if (kinds.get(population.entityId) !== "population") {
        throw new KnowledgeWriteError(422, "A variable contract population must reference a population definition.");
      }
      if (populations && !populations.has(population.entityId)) {
        throw new KnowledgeWriteError(422, "Each equation must use the model population or a subgroup linked by subtype_of in the selected framework revision.");
      }
      const subgroups = children?.get(population.entityId);
      if (aggregation && parents.some(({ population }) => !population || !subgroups?.has(population.entityId))) {
        throw new KnowledgeWriteError(422, "Each weighted contributor must be a direct subgroup of the aggregate population in the selected framework revision.");
      }
    }
  }
  for (const kind of ["population", "context"] as const) {
    const reference = specification[kind];
    if (!reference) continue;
    entityDefinitionReference(graph, reference, `The model ${kind}`);
    if (kinds.get(reference.entityId) !== kind) {
      throw new KnowledgeWriteError(422, `The model ${kind} must reference a ${kind} definition.`);
    }
  }
  if (specification.causalAssumptions) {
    const eligible = new Set(specification.equations.filter(({ aggregation }) => !aggregation)
      .map((equation) => equationVariableKey(equation, specification)));
    const targets = specification.causalAssumptions.interventionTargets.map(structuralVariableKey);
    if (new Set(targets).size !== targets.length || targets.some((id) => !eligible.has(id))) {
      throw new KnowledgeWriteError(422, "Each intervention target must identify a distinct nonaggregate variable with its exact model period and population when indexed.");
    }
  }
}

function readCausalAssumptions(value: unknown): LinearGaussianCausalAssumptions {
  const input = object(value);
  checkFields(input, ["causalDirection", "disturbanceIndependence", "nonTargetInvariance", "interventionTargets"], "Causal assumptions");
  const interventionTargets = list(input, "interventionTargets", (entry) => {
    checkFields(entry, ["entityId", "referencePeriod", "population", "rationale"], "Intervention target");
    return { ...readStructuralVariableIndex(entry), rationale: string(entry, "rationale") };
  });
  return {
    causalDirection: string(input, "causalDirection"),
    disturbanceIndependence: string(input, "disturbanceIndependence"),
    nonTargetInvariance: string(input, "nonTargetInvariance"),
    interventionTargets,
  };
}

function readSpecification(value: unknown): LinearGaussianSpecification {
  const input = object(value);
  checkFields(input, ["kind", "assumptions", "equations", "population", "context", "causalAssumptions",
    "timeIndexed", "populationIndexed", "dynamics"], "Specification");
  const kind = choice(input, "kind", ["linear-gaussian"] as const);
  const assumptions = string(input, "assumptions");
  for (const key of ["timeIndexed", "populationIndexed"] as const) {
    if (input[key] !== undefined && input[key] !== true) {
      throw new KnowledgeWriteError(400, `${key} must be true when supplied.`);
    }
  }
  if (!Array.isArray(input.equations) || input.equations.length < 1 || input.equations.length > linearGaussianVariableLimit) {
    throw new KnowledgeWriteError(400, `A linear-Gaussian model requires 1 to ${linearGaussianVariableLimit} equations.`);
  }
  const equations = list(input, "equations", (equation) => {
    checkFields(equation, ["variable", "intercept", "noiseVariance", "parents", "contract", "referencePeriod", "aggregation"], "Equation");
    if (equation.referencePeriod !== undefined && equation.contract === undefined) {
      throw new KnowledgeWriteError(400, "A reference period requires an equation variable contract.");
    }
    const noiseVariance = finiteNumber(equation, "noiseVariance");
    const aggregation = equation.aggregation === undefined ? undefined : object(equation.aggregation);
    if (aggregation) checkFields(aggregation, ["kind", "weightBasis", "source", "rationale"], "Subgroup aggregation");
    if (!aggregation && noiseVariance <= 0) throw new KnowledgeWriteError(400, "noiseVariance must be positive.");
    const parents = list(equation, "parents", (parent) => {
      checkFields(parent, ["entityId", "coefficient", "referencePeriod", "population"], "Parent");
      return { ...readStructuralVariableIndex(parent), coefficient: finiteNumber(parent, "coefficient") };
    });
    return { variable: readEntityDefinitionReference(equation.variable),
      intercept: finiteNumber(equation, "intercept"), noiseVariance, parents,
      ...(aggregation && { aggregation: {
        kind: choice(aggregation, "kind", ["weighted-mean"] as const),
        weightBasis: string(aggregation, "weightBasis"),
        source: string(aggregation, "source"),
        rationale: string(aggregation, "rationale"),
      } }),
      ...("contract" in equation && { contract: readVariableContract(equation.contract) }),
      ...(equation.referencePeriod !== undefined && { referencePeriod: readReferencePeriod(equation.referencePeriod) }) };
  });
  return { kind, assumptions, equations,
    ...(input.timeIndexed === true && { timeIndexed: true as const }),
    ...(input.populationIndexed === true && { populationIndexed: true as const }),
    ...(input.dynamics !== undefined && { dynamics: choice(input, "dynamics", ["lagged"] as const) }),
    ...("causalAssumptions" in input && { causalAssumptions: readCausalAssumptions(input.causalAssumptions) }),
    ...("population" in input && { population: readEntityDefinitionReference(input.population) }),
    ...("context" in input && { context: readEntityDefinitionReference(input.context) }),
  };
}

export async function getStructuralModel(client: Reader, id: string, version: number | null) {
  const { rows: [model] } = await client.query<StructuralModelRevision>(
    `select ${columns} from scientific_knowledge.structural_model_revisions
     where model_id = $1 and ($2::integer is null or revision = $2)
     order by revision desc limit 1`,
    [id, version],
  );
  if (!model) throw new KnowledgeWriteError(404, "Structural model revision was not found.");
  return model;
}

export async function writeStructuralModel(
  client: PoolClient, graph: Graph, input: Record<string, unknown>, provenance: Provenance,
) {
  const domainId = graph.domain.id;
  const label = string(input, "label", 250);
  const specification = readSpecification(input.specification);
  validateStructuralDefinitions(graph, specification);
  linearGaussianMoments(specification.equations, undefined, specification);

  let id: string;
  let version = 1;
  if ("modelId" in input) {
    const expected = revision(input, "expectedRevision");
    const previous = await getStructuralModel(client, uuid(input, "modelId"), null);
    if (previous.domainId !== domainId) {
      throw new KnowledgeWriteError(422, "The structural model belongs to a different domain.");
    }
    id = previous.id;
    version = nextRevision(previous.revision, expected);
  } else {
    if ("expectedRevision" in input) throw new KnowledgeWriteError(400, "expectedRevision requires a modelId.");
    const { rows } = await client.query<{ id: string }>(
      "insert into scientific_knowledge.structural_models (domain_id) values ($1) returning id", [domainId],
    );
    id = rows[0].id;
  }
  const { rows } = await client.query<StructuralModelRevision>(
    `insert into scientific_knowledge.structural_model_revisions
       (domain_id, model_id, revision, framework_id, framework_revision, label, specification, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning ${columns}`,
    [domainId, id, version, graph.framework.id, graph.framework.revision, label, JSON.stringify(specification),
      provenance.author, provenance.source, provenance.rationale],
  );
  return rows[0];
}

export async function prepareStructuralRelease(client: Reader, graph: Graph, input: Record<string, unknown>) {
  if (input.structuralModel === undefined) return undefined;
  if (input.binaryFactorGraph !== undefined || input.measurement !== undefined || input.structure !== undefined) {
    throw new KnowledgeWriteError(400, "Choose one model family per release.");
  }
  const pin = object(input.structuralModel);
  const model = await getStructuralModel(client, uuid(pin, "id"), revision(pin, "revision"));
  if (model.domainId !== graph.domain.id) {
    throw new KnowledgeWriteError(422, "The structural model belongs to a different domain.");
  }
  validateStructuralDefinitions(graph, model.specification);
  linearGaussianMoments(model.specification.equations, undefined, model.specification);
  return model;
}
