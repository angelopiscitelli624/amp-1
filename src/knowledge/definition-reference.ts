import type { Graph } from "./graph-types";
import type { ConstructReference, EntityDefinitionReference } from "./ontology-types";
import { KnowledgeWriteError, object, revision, uuid } from "./write-input";

export function readEntityDefinitionReference(value: unknown): EntityDefinitionReference {
  const definition = object(value);
  return { entityId: uuid(definition, "entityId"), definitionId: uuid(definition, "definitionId"),
    revision: revision(definition, "revision") };
}

function resolveEntityDefinition(graph: Graph, value: unknown, label: string) {
  const reference = readEntityDefinitionReference(value);
  const entity = graph.entities.find((entry) => entry.id === reference.entityId &&
    entry.definition.id === reference.definitionId && entry.definition.revision === reference.revision);
  if (!entity) {
    throw new KnowledgeWriteError(422, `${label} must identify an exact definition in the selected framework revision.`);
  }
  return { reference, entity };
}

export function entityDefinitionReference(graph: Graph, value: unknown, label: string): EntityDefinitionReference {
  return resolveEntityDefinition(graph, value, label).reference;
}

export function executableEntityDefinitionReference(graph: Graph, value: unknown, label: string): EntityDefinitionReference {
  const { reference, entity } = resolveEntityDefinition(graph, value, label);
  if (entity.sourceFramework) {
    throw new KnowledgeWriteError(422, `${label} must belong to the model's domain. External entities are references.`);
  }
  return reference;
}

export function constructDefinitionReference(graph: Graph, value: unknown): ConstructReference {
  const { reference, entity } = resolveEntityDefinition(graph, value, "The measurement construct");
  if (entity.kind !== "construct" || entity.sourceFramework) {
    throw new KnowledgeWriteError(422, "The measurement target must be a construct from the model's domain in the selected framework revision.");
  }
  return { kind: "construct", ...reference };
}
