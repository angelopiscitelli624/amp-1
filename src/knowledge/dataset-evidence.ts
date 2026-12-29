import "server-only";

import type { PoolClient } from "pg";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { readEntityDefinitionReference } from "./definition-reference";
import { measurementObservationIssue } from "./gaussian-observations";
import { equationVariableKey, structuralVariableKey } from "./linear-gaussian";
import type { MeasurementChannel, StructuralModelRevision } from "./structural-model-types";
import { observationCoverageIssue } from "./variable-contract";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, revision, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;

export async function getEvidenceRecords(client: Reader, ids: string[]) {
  const { rows } = await client.query<DatasetEvidence>(
    `select * from scientific_knowledge.dataset_evidence_records
     where id = any($1::uuid[]) order by array_position($1::uuid[], id)`,
    [ids],
  );
  if (rows.length !== ids.length) throw new KnowledgeWriteError(404, "Dataset evidence record was not found.");
  return rows;
}

export async function getDatasetEvidence(client: Reader, id: string) {
  const [record] = await getEvidenceRecords(client, [id]);
  return record;
}

export async function listDatasetEvidence(client: Reader, datasetId: string, datasetVersion: number) {
  const { rows } = await client.query<DatasetEvidence>(
    `select * from scientific_knowledge.dataset_evidence_records
     where id in (
       select id from scientific_knowledge.dataset_evidence where (dataset_id, dataset_version) = ($1, $2)
     ) order by observation ->> 'rowKey', id`,
    [datasetId, datasetVersion],
  );
  return rows;
}

export async function writeDatasetEvidence(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const datasetId = uuid(input, "datasetId");
  const datasetVersion = revision(input, "datasetVersion");
  const transformationSlug = slug(input, "transformationSlug");
  const target = readEntityDefinitionReference(input.target);
  if (!Array.isArray(input.rowKeys) || input.rowKeys.length < 1 || input.rowKeys.length > 100) {
    throw new KnowledgeWriteError(400, "Supply 1 to 100 row keys.");
  }
  const rowKeys = input.rowKeys.map((rowKey) => string({ rowKey }, "rowKey", 250));
  if (new Set(rowKeys).size !== rowKeys.length) throw new KnowledgeWriteError(400, "Row keys must be distinct.");
  const { rows: [dataset] } = await client.query<{ domainId: string }>(
    `select domain_id as "domainId" from scientific_knowledge.datasets
     join scientific_knowledge.dataset_versions on dataset_id = datasets.id
     where (datasets.id, version) = ($1, $2)`,
    [datasetId, datasetVersion],
  );
  if (!dataset) throw new KnowledgeWriteError(404, "Dataset version was not found.");
  const keys = [dataset.domainId, datasetId, datasetVersion, target.entityId, target.definitionId, target.revision,
    transformationSlug, rowKeys];
  await client.query(
    `insert into scientific_knowledge.dataset_evidence
       (domain_id, dataset_id, dataset_version, entity_id, definition_id, definition_revision,
        transformation_slug, row_key, author, source, rationale)
     select $1, $2, $3, $4, $5, $6, $7, row_key, $9, $10, $11 from unnest($8::text[]) as rows(row_key)
     order by row_key
     on conflict (dataset_id, dataset_version, transformation_slug, row_key, entity_id, definition_id, definition_revision)
     do nothing`,
    [...keys, provenance.author, provenance.source, provenance.rationale],
  );
  const { rows } = await client.query<DatasetEvidence>(
    `select * from scientific_knowledge.dataset_evidence_records where id in (
       select id from scientific_knowledge.dataset_evidence
       where (domain_id, dataset_id, dataset_version, entity_id, definition_id, definition_revision, transformation_slug)
             = ($1, $2, $3, $4, $5, $6, $7)
         and row_key = any($8::text[])
     ) order by array_position($8::text[], observation ->> 'rowKey')`,
    keys,
  );
  return { records: rows };
}

export async function readStructuralEvidenceSelection(client: Reader, model: StructuralModelRevision | undefined, value: unknown) {
  if (value === undefined) return undefined;
  if (!model) throw new KnowledgeWriteError(400, "Dataset evidence selection requires a linear-Gaussian structural model.");
  if (!Array.isArray(value) || value.length > 100) {
    throw new KnowledgeWriteError(400, "Supply up to 100 structural evidence IDs.");
  }
  const ids = value.map((id) => uuid({ id }, "id"));
  if (new Set(ids).size !== ids.length) throw new KnowledgeWriteError(400, "Structural evidence IDs must be distinct.");
  if (ids.length === 0) return undefined;
  return getEvidenceRecords(client, ids);
}

export async function prepareStructuralEvidence(
  client: Reader, model: StructuralModelRevision | undefined, value: unknown, measurements: MeasurementChannel[] = [],
) {
  const records = await readStructuralEvidenceSelection(client, model, value);
  if (!records || !model) return undefined;
  validateStructuralEvidence(model, records, measurements);
  return records;
}

export function validateStructuralEvidence(model: StructuralModelRevision, records: DatasetEvidence[], measurements: MeasurementChannel[]) {
  const definitions = [...model.specification.equations.map(({ variable }) => variable),
    ...measurements.map(({ target, observationTarget }) => observationTarget ?? target)];
  const variables = new Map(definitions.map((reference) => [reference.entityId, reference]));
  if (records.some(({ domainId, target }) => {
    const variable = variables.get(target.entityId);
    return domainId !== model.domainId || !variable ||
      variable.definitionId !== target.definitionId || variable.revision !== target.revision;
  })) {
    throw new KnowledgeWriteError(422, "Each evidence record must refer to an exact observed-variable definition used by the model or its measurements.");
  }
  const { timeIndexed, populationIndexed } = model.specification;
  const equations = new Map(model.specification.equations.map((equation) => [equationVariableKey(equation, model.specification), equation]));
  const measurementsByObservation = new Map(measurements.map((measurement) =>
    [(measurement.observationTarget ?? measurement.target).entityId, measurement]));
  for (const record of records) {
    if (timeIndexed || populationIndexed) {
      if (measurementsByObservation.has(record.target.entityId)) {
        if (measurements.every((measurement) => measurementObservationIssue(measurement, record))) {
          throw new KnowledgeWriteError(422, `Evidence ${record.id} must match a released measurement's coverage, including its population and reference period.`);
        }
      } else {
        const { coverage, unit } = record.observation;
        const equation = equations.get(structuralVariableKey({
          entityId: record.target.entityId,
          referencePeriod: timeIndexed ? coverage?.referencePeriod : undefined,
          population: populationIndexed ? coverage?.population : undefined,
        }));
        if (!equation?.contract || !equation.referencePeriod || unit !== equation.contract.unit ||
            observationCoverageIssue({ ...equation.contract, referencePeriod: equation.referencePeriod }, coverage)) {
          throw new KnowledgeWriteError(422, `Evidence ${record.id} must match a structural variable's unit, coverage, and reference period.`);
        }
      }
      continue;
    }
    const measurement = measurementsByObservation.get(record.target.entityId);
    const equation = equations.get(measurement?.target.entityId ?? record.target.entityId);
    if (!equation?.contract) continue;
    if (!equation.referencePeriod) {
      throw new KnowledgeWriteError(422, "Pinning evidence for a variable with a scope contract requires its equation reference period.");
    }
    const issue = measurement ? measurementObservationIssue(measurement, record) :
      observationCoverageIssue({ ...equation.contract, referencePeriod: equation.referencePeriod }, record.observation.coverage);
    if (issue) throw new KnowledgeWriteError(422, `Evidence ${record.id} ${issue}`);
  }
}
