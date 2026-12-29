import "server-only";

import type { PoolClient } from "pg";
import { binaryGraphLimits } from "./binary-factor-types";
import { constructDefinitionReference, executableEntityDefinitionReference } from "./definition-reference";
import type { Graph } from "./graph-types";
import type {
  BinaryMeasurementObservation, BinaryOperationalization, ReleasedBinaryMeasurement, ReleasedBinaryStructure,
} from "./measurement-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, object, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;

const operationalizationFields = `id, domain_id as "domainId", label, procedure,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance`;
const observationFields = `id, operationalization_id as "operationalizationId", observed_value as "observedValue",
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance`;

export async function getOperationalizations(client: Reader, domainId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, BinaryOperationalization>();
  const result = await client.query<BinaryOperationalization>(
    `select ${operationalizationFields} from scientific_knowledge.binary_operationalizations
     where domain_id = $1 and id = any($2::uuid[])`, [domainId, ids],
  );
  return new Map(result.rows.map((record) => [record.id, record]));
}

export async function listOperationalizations(client: Reader, domainId: string) {
  const result = await client.query<BinaryOperationalization>(
    `select ${operationalizationFields} from scientific_knowledge.binary_operationalizations
     where domain_id = $1 order by label, id`, [domainId],
  );
  return result.rows;
}

export async function createOperationalization(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const result = await client.query<BinaryOperationalization>(
    `insert into scientific_knowledge.binary_operationalizations (domain_id, label, procedure, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6) returning ${operationalizationFields}`,
    [uuid(input, "domainId"), string(input, "label", 250), string(input, "procedure"),
      provenance.author, provenance.source, provenance.rationale],
  );
  return result.rows[0];
}

export async function createMeasurementObservation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const result = await client.query<BinaryMeasurementObservation>(
    `insert into scientific_knowledge.binary_measurement_observations
       (operationalization_id, observed_value, author, source, rationale)
     values ($1, $2, $3, $4, $5) returning ${observationFields}`,
    [uuid(input, "operationalizationId"), choice(input, "observedValue", ["positive", "negative"]),
      provenance.author, provenance.source, provenance.rationale],
  );
  return result.rows[0];
}

export async function getMeasurementObservation(client: Reader, id: string) {
  const result = await client.query<BinaryMeasurementObservation>(
    `select ${observationFields} from scientific_knowledge.binary_measurement_observations where id = $1`, [id],
  );
  if (!result.rows[0]) throw new KnowledgeWriteError(404, "Measurement observation was not found.");
  return result.rows[0];
}

export async function listMeasurementObservations(client: Reader, operationalizationIds: string[]) {
  if (!operationalizationIds.length) return [];
  const result = await client.query<BinaryMeasurementObservation>(
    `select ${observationFields} from scientific_knowledge.binary_measurement_observations
     where operationalization_id = any($1::uuid[]) order by recorded_at desc, id`, [operationalizationIds],
  );
  return result.rows;
}

export function getPinnedMeasurementEvidence(client: Reader, query: URLSearchParams, minimum = 0) {
  const evidenceIds = query.getAll("evidenceId");
  if (evidenceIds.length < minimum || evidenceIds.length > binaryGraphLimits.observations || query.has("scenario")) {
    const count = minimum ? `${minimum} to ${binaryGraphLimits.observations}` : `up to ${binaryGraphLimits.observations}`;
    throw new KnowledgeWriteError(400, `Specify ${count} pinned measurement evidence IDs.`);
  }
  const ids = evidenceIds.map((evidenceId) => uuid({ evidenceId }, "evidenceId"));
  if (new Set(ids).size !== ids.length) throw new KnowledgeWriteError(400, "Evidence IDs must be distinct.");
  return Promise.all(ids.map((id) => getMeasurementObservation(client, id)));
}

function probability(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new KnowledgeWriteError(400, `${key} must be a probability between 0 and 1.`);
  }
  return value;
}

export async function prepareReleasedMeasurement(client: Reader, graph: Graph, value: unknown, structureValue: unknown) {
  const input = object(value);
  if (("construct" in input) === ("constructRef" in input)) {
    throw new KnowledgeWriteError(400, "Supply exactly one measurement construct reference.");
  }
  const target = object(input.constructRef ?? input.construct);
  if ("constructRef" in input || "kind" in target) choice(target, "kind", ["construct"]);
  checkFields(target, ["kind", "entityId", "definitionId", "revision"], "Measurement construct reference");
  const constructRef = constructDefinitionReference(graph, target);
  const likelihood = object(input.positiveLikelihood);
  const model: ReleasedBinaryMeasurement["model"] = {
    kind: "binary", positiveLikelihood: { active: probability(likelihood, "active"), inactive: probability(likelihood, "inactive") },
  };
  let structure: ReleasedBinaryStructure | undefined;
  if (structureValue === undefined) {
    model.priorActive = probability(input, "priorActive");
  } else {
    if (input.priorActive !== undefined) {
      throw new KnowledgeWriteError(400, "The directed model derives the measured construct's prior from its parent.");
    }
    const fields = object(structureValue);
    const parent = executableEntityDefinitionReference(graph, fields.parent, "The structural parent");
    if (parent.entityId === constructRef.entityId) {
      throw new KnowledgeWriteError(422, "The structural parent and measured construct must be distinct.");
    }
    const conditional = object(fields.childActiveGivenParent);
    structure = {
      kind: "directed-binary", parent, child: constructRef, parentPriorActive: probability(fields, "parentPriorActive"),
      childActiveGivenParent: { active: probability(conditional, "active"), inactive: probability(conditional, "inactive") },
    };
  }

  const id = uuid(input, "operationalizationId");
  const operationalization = (await getOperationalizations(client, graph.domain.id, [id])).get(id);
  if (!operationalization) {
    throw new KnowledgeWriteError(422, "The measurement operationalization must belong to the selected domain.");
  }
  return { measurement: { constructRef, operationalization, model }, ...(structure && { structure }) };
}
