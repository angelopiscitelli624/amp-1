import "server-only";

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ingestDatasetObservations } from "./dataset-observations";
import type { DatasetVersion } from "./dataset-types";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, revision, slug, string } from "./write-input";
import { nextRevision } from "./write-records";

type Reader = Pick<PoolClient, "query">;

const versionFields = `
  dataset_id as "datasetId", version, previous_version as "previousVersion", label,
  source_text as "sourceText", source_sha256 as "sourceSha256", metadata,
  raw_observations as "rawObservations", transformations, derived_observations as "derivedObservations",
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance
`;

export function lockForecastSource(client: Reader, source: string) {
  return client.query("select pg_advisory_xact_lock(hashtextextended('knowledge-forecast-source:' || $1, 0))", [source]);
}

export async function verifiedRollingEvidence(client: Reader, evidence: DatasetEvidence) {
  const { dataset } = evidence;
  const version = await getDatasetVersion(client, dataset.domain, dataset.slug, dataset.version);
  const window = version.metadata.rollingWindow;
  if (!window || version.metadata.sourceFormat !== "daily-count-window-v1" ||
      version.datasetId !== dataset.id || version.sourceSha256 !== dataset.sourceSha256 ||
      createHash("sha256").update(version.sourceText).digest("hex") !== dataset.sourceSha256) {
    throw new KnowledgeWriteError(422, "The rolling evidence must pin the original bounded daily-count extract.");
  }
  const derived = ingestDatasetObservations({ ...version, sourceAdapter: version.metadata.sourceFormat }).derivedObservations
    .find(({ rowKey, transformationSlug }) => rowKey === evidence.observation.rowKey && transformationSlug === evidence.transformation.slug);
  if (!derived || derived.value !== evidence.observation.value || derived.unit !== evidence.observation.unit) {
    throw new KnowledgeWriteError(422, "Reaggregating the daily counts does not reproduce the pinned observation.");
  }
  return { window, version };
}

export async function getDatasetVersion(client: Reader, domain: string, dataset: string, version: number | null) {
  const { rows } = await client.query<DatasetVersion>(
    `select ${versionFields}
     from scientific_knowledge.dataset_versions
     where dataset_id = (
       select dataset.id from scientific_knowledge.datasets as dataset
       join scientific_knowledge.domains as domain on domain.id = dataset.domain_id
       where domain.slug = $1 and dataset.slug = $2
     ) and ($3::integer is null or version = $3)
     order by version desc limit 1`,
    [domain, dataset, version],
  );
  if (!rows[0]) throw new KnowledgeWriteError(404, "Dataset version was not found.");
  return { domain, slug: dataset, ...rows[0] };
}

export async function writeDatasetVersion(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const domain = slug(input, "domain");
  const dataset = slug(input);
  const label = string(input, "label", 250);
  const observations = ingestDatasetObservations(input);
  await lockForecastSource(client, observations.metadata.sourceUrl);
  if (observations.metadata.rollingWindow) await lockForecastSource(client, observations.metadata.rollingWindow.series);
  const coverage = observations.metadata.observationCoverage;
  if (coverage?.length) {
    const { rowCount } = await client.query(
      `select 1 from jsonb_to_recordset($1::jsonb) as pin("entityId" uuid, "definitionId" uuid, revision integer)
       where not exists (
         select 1 from scientific_knowledge.definition_revisions as definition
         join scientific_knowledge.entities as entity
           on (entity.domain_id, entity.id) = (definition.domain_id, definition.entity_id)
         where (definition.entity_id, definition.definition_id, definition.revision, entity.kind) =
           (pin."entityId", pin."definitionId", pin.revision, 'population')
       ) limit 1`,
      [JSON.stringify(coverage.map((entry) => entry.coverage.population))],
    );
    if (rowCount) throw new KnowledgeWriteError(422, "Observation coverage must pin an exact population definition revision.");
  }
  let id: string;
  let version = 1;
  if ("expectedVersion" in input) {
    const expected = revision(input, "expectedVersion");
    const { rows: [previous] } = await client.query<{ id: string; version: number }>(
      `select dataset.id, versions.version
       from scientific_knowledge.datasets as dataset
       join scientific_knowledge.domains as domain on domain.id = dataset.domain_id
       join scientific_knowledge.dataset_versions as versions on versions.dataset_id = dataset.id
       where domain.slug = $1 and dataset.slug = $2
       order by versions.version desc limit 1`,
      [domain, dataset],
    );
    version = nextRevision(previous?.version, expected);
    id = previous.id;
  } else {
    const { rows } = await client.query<{ id: string }>(
      `insert into scientific_knowledge.datasets (domain_id, slug)
       select id, $2 from scientific_knowledge.domains where slug = $1 returning id`,
      [domain, dataset],
    );
    if (!rows[0]) throw new KnowledgeWriteError(404, "Dataset domain was not found.");
    id = rows[0].id;
  }

  const { sourceText, metadata, rawObservations, transformations, derivedObservations } = observations;
  const { rows } = await client.query<DatasetVersion>(
    `insert into scientific_knowledge.dataset_versions
       (dataset_id, version, label, source_text, metadata, raw_observations, transformations, derived_observations,
        author, source, rationale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning ${versionFields}`,
    [id, version, label, sourceText, JSON.stringify(metadata), JSON.stringify(rawObservations),
      JSON.stringify(transformations), JSON.stringify(derivedObservations), provenance.author, provenance.source, provenance.rationale],
  );
  return { domain, slug: dataset, ...rows[0] };
}
