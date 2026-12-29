import "server-only";

import type { PoolClient } from "pg";
import { prepareStructuralEvidence, readStructuralEvidenceSelection, validateStructuralEvidence } from "./dataset-evidence";
import { readDirectCountMeasurement } from "./direct-count";
import {
  prepareGaussianMeasurements, readIndependentGaussianMeasurement, validateGaussianChannels, validateIndependentMeasurementBinding,
} from "./gaussian-measurement";
import { completeMeasurementCoverageIssue } from "./gaussian-observations";
import type { Graph } from "./graph-types";
import type { MeasurementModelRevision, MeasurementModelSpecification } from "./measurement-model-types";
import { resolveMixedMeasurement } from "./mixed-measurements";
import { ordinalObservationIssue, readOrdinalMeasurement, resolveOrdinalMeasurement } from "./ordinal-measurement";
import type { ScientificRelease } from "./release-types";
import type { StructuralModelRevision } from "./structural-model-types";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, revision, string, uuid } from "./write-input";
import { nextRevision } from "./write-records";

type Reader = Pick<PoolClient, "query">;
type ReleaseMeasurements = Pick<ScientificRelease["snapshot"],
  "gaussianMeasurement" | "gaussianMeasurements" | "ordinalMeasurement" | "ordinalMeasurements">;

const columns = `model_id as id, domain_id as "domainId", revision, framework_id as "frameworkId",
  framework_revision as "frameworkRevision", label, specification,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at)
    || jsonb_strip_nulls(jsonb_build_object('contributorId', contributor_id)) as provenance`;

export async function getMeasurementModel(client: Reader, id: string, version: number | null, domainId?: string) {
  const { rows: [model] } = await client.query<MeasurementModelRevision>(
    `select ${columns} from scientific_knowledge.measurement_model_revisions
     where model_id = $1 and ($2::integer is null or revision = $2) and ($3::uuid is null or domain_id = $3)
     order by revision desc limit 1`, [id, version, domainId ?? null],
  );
  if (!model) throw new KnowledgeWriteError(404, "Measurement model revision was not found.");
  return model;
}

export function readMeasurementModelPin(pin: Record<string, unknown>) {
  checkFields(pin, ["id", "revision"], "Measurement model pin");
  return { id: uuid(pin, "id"), revision: revision(pin, "revision") };
}

export async function writeMeasurementModel(client: Reader, graph: Graph, input: Record<string, unknown>, provenance: Provenance) {
  const label = string(input, "label", 250);
  const fields = object(input.specification);
  checkFields(fields, ["kind", "version", "channel"], "Measurement model specification");
  const kind = choice(fields, "kind", ["linear-gaussian", "ordinal-probit", "direct-count"]);
  if (fields.version !== 1) throw new KnowledgeWriteError(400, "Use measurement model specification version 1.");
  const specification: MeasurementModelSpecification = kind === "linear-gaussian" ?
    { kind, version: 1, channel: readIndependentGaussianMeasurement(graph, fields.channel) } :
    kind === "ordinal-probit" ? { kind, version: 1, channel: readOrdinalMeasurement(graph, fields.channel) } :
      { kind, version: 1, channel: readDirectCountMeasurement(graph, fields.channel) };
  const domainId = graph.domain.id;
  let id: string | null = null;
  let version = 1;
  if (input.modelId !== undefined) {
    id = uuid(input, "modelId");
    const expected = revision(input, "expectedRevision");
    const previous = await getMeasurementModel(client, id, null, domainId);
    version = nextRevision(previous.revision, expected);
    if (previous.specification.kind !== kind) {
      throw new KnowledgeWriteError(422, "A measurement model revision must retain its measurement family.");
    }
  } else if (input.expectedRevision !== undefined) {
    throw new KnowledgeWriteError(400, "expectedRevision requires a modelId.");
  }
  const { rows: [model] } = await client.query<MeasurementModelRevision>(
    `insert into scientific_knowledge.measurement_model_revisions
       (model_id, domain_id, revision, framework_id, framework_revision, label, specification,
        author, contributor_id, source, rationale)
     values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning ${columns}`,
    [id, domainId, version, graph.framework.id, graph.framework.revision, label, JSON.stringify(specification),
      provenance.author, provenance.contributorId ?? null, provenance.source, provenance.rationale],
  );
  return model;
}

export async function prepareReleaseMeasurements(
  client: Reader, graph: Graph, model: StructuralModelRevision | undefined, input: Record<string, unknown>,
): Promise<ReleaseMeasurements> {
  if (input.measurementModels === undefined) return prepareGaussianMeasurements(graph, model, input);
  if (!model || input.gaussianMeasurement !== undefined || input.gaussianMeasurements !== undefined) {
    throw new KnowledgeWriteError(400, "Pin measurement models for a linear-Gaussian release without inline measurements.");
  }
  const pins = list(input, "measurementModels", readMeasurementModelPin);
  if (pins.length < 1 || pins.length > 64 || new Set(pins.map(({ id }) => id)).size !== pins.length) {
    throw new KnowledgeWriteError(400, "Supply 1 to 64 distinct measurement model pins.");
  }
  const measurements = await Promise.all(pins.map(async ({ id, revision }) => {
    const { specification } = await getMeasurementModel(client, id, revision, graph.domain.id);
    if (specification.kind === "direct-count") {
      throw new KnowledgeWriteError(422, "Linear-Gaussian releases do not support direct-count measurements.");
    }
    validateIndependentMeasurementBinding(graph, model, specification.channel);
    return { specification, measurementModel: { id, revision, specificationVersion: specification.version } };
  }));
  const ordinalMeasurements = measurements.flatMap(({ specification, measurementModel }) =>
    specification.kind === "ordinal-probit" ? [{ ...specification.channel, measurementModel }] : []);
  const gaussianMeasurements = measurements.flatMap(({ specification, measurementModel }) =>
    specification.kind === "linear-gaussian" ? [{ ...specification.channel, measurementModel }] : []);
  if (gaussianMeasurements.length) {
    validateGaussianChannels(gaussianMeasurements);
    return { gaussianMeasurements, ...(ordinalMeasurements.length > 0 && { ordinalMeasurements }) };
  }
  return ordinalMeasurements.length === 1 ? { ordinalMeasurement: ordinalMeasurements[0] } : { ordinalMeasurements };
}

async function validateReleaseEvidence(
  client: Reader, model: StructuralModelRevision | undefined, evidenceIds: unknown, measurements: ReleaseMeasurements,
) {
  const { gaussianMeasurement, gaussianMeasurements, ordinalMeasurement, ordinalMeasurements } = measurements;
  if (ordinalMeasurements) {
    const evidence = await readStructuralEvidenceSelection(client, model, evidenceIds);
    if (!evidence || !model) return undefined;
    const gaussianEvidence = [];
    for (const record of evidence) {
      if (record.domainId !== model.domainId) {
        throw new KnowledgeWriteError(422, gaussianMeasurements ?
          "Mixed measurement evidence must belong to the release domain." : "Ordinal evidence must belong to the release domain.");
      }
      if (gaussianMeasurements) {
        const match = resolveMixedMeasurement(gaussianMeasurements, ordinalMeasurements, record);
        if (match.issue) throw new KnowledgeWriteError(422, `Evidence ${record.id} ${match.issue}`);
        if (match.kind === "gaussian") gaussianEvidence.push(record);
      } else {
        const { issue } = resolveOrdinalMeasurement(ordinalMeasurements, record);
        if (issue) throw new KnowledgeWriteError(422, `Evidence ${record.id} ${issue}`);
      }
    }
    if (gaussianMeasurements && gaussianEvidence.length) validateStructuralEvidence(model, gaussianEvidence, gaussianMeasurements);
    return evidence;
  }
  const channels = ordinalMeasurement ? [ordinalMeasurement] : gaussianMeasurements ?? (gaussianMeasurement ? [gaussianMeasurement] : []);
  const evidence = await prepareStructuralEvidence(client, model, evidenceIds, channels);
  if (ordinalMeasurement) {
    for (const record of evidence ?? []) {
      const issue = ordinalObservationIssue(ordinalMeasurement, record);
      if (issue) throw new KnowledgeWriteError(422, `Evidence ${record.id} ${issue}`);
    }
  }
  return evidence;
}

export async function prepareReleaseEvidence(
  client: Reader, model: StructuralModelRevision | undefined, evidenceIds: unknown, measurements: ReleaseMeasurements,
) {
  const evidence = await validateReleaseEvidence(client, model, evidenceIds, measurements);
  const gaussian = measurements.gaussianMeasurements ?? (measurements.gaussianMeasurement ? [measurements.gaussianMeasurement] : []);
  const ordinal = measurements.ordinalMeasurements ?? (measurements.ordinalMeasurement ? [measurements.ordinalMeasurement] : []);
  const observedVariables = new Set([...gaussian, ...ordinal].map(({ observationTarget, target }) => (observationTarget ?? target).entityId));
  for (const record of evidence ?? []) {
    if (!observedVariables.has(record.target.entityId)) continue;
    const match = resolveMixedMeasurement(gaussian, ordinal, record);
    if (!match.kind) throw new KnowledgeWriteError(422, `Evidence ${record.id} ${match.issue}`);
    if (!("measurementModel" in match.channel)) {
      throw new KnowledgeWriteError(422, `Evidence ${record.id} must bind to an exact measurement model revision. Supply measurementModels.`);
    }
    const issue = completeMeasurementCoverageIssue(match.channel, record);
    if (issue) throw new KnowledgeWriteError(422, `Evidence ${record.id} ${issue}`);
  }
  return evidence;
}
