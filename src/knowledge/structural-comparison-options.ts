import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { compositionMeasurementChannels } from "./composition-inference";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { findGaussianMeasurement, measurementSignature, type GaussianMeasurements } from "./gaussian-observations";
import type { OrdinalMeasurement } from "./measurement-model-types";
import { hasMixedMeasurementChannels, mixedMeasurementSignature, mixedObservationSourceKeys, resolveMixedMeasurement } from "./mixed-measurements";
import type { ScientificRelease } from "./release-types";
import { compilePublishedComposition, getRelease } from "./releases";
import { KnowledgeWriteError } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Candidate = { id: string; title: string; version: number; frameworkName: string };
type ComposedEvidenceOption = {
  record: DatasetEvidence; ordinal: boolean; label?: string; contextual: boolean; channelId?: string;
};
type ComparisonOptions = { releases: (Candidate & { evidenceIds: string[] })[]; evidence?: ComposedEvidenceOption[] };

async function composedEvidence(client: Reader, release: ScientificRelease, sharedIds?: ReadonlySet<string>) {
  const { model } = await compilePublishedComposition(client, release);
  const { gaussianMeasurements, ordinalMeasurements } = compositionMeasurementChannels(model.components);
  return model.evidence.flatMap((record) => {
    if (sharedIds && !sharedIds.has(record.id)) return [];
    const match = resolveMixedMeasurement(gaussianMeasurements, ordinalMeasurements, record);
    if (!match.kind) return [];
    const ordinal = match.kind === "ordinal";
    const option: ComposedEvidenceOption = match.kind === "ordinal" ? {
      record, ordinal, contextual: false,
      label: match.channel.categories.find(({ code }) => code === record.observation.value)?.label,
    } : {
      record, ordinal, contextual: Boolean(match.channel.contextRowKey || match.channel.targetPopulation),
      channelId: match.channel.source.snapshotPointer,
    };
    return [{ option, signature: mixedMeasurementSignature(match), sourceKeys: mixedObservationSourceKeys(record) }];
  });
}

async function getComposedComparisonOptions(client: Reader, release: ScientificRelease): Promise<ComparisonOptions> {
  const evidence = await composedEvidence(client, release);
  const gaussianIds = evidence.filter(({ option }) => !option.ordinal).map(({ option }) => option.record.id);
  const ordinalIds = evidence.filter(({ option }) => option.ordinal).map(({ option }) => option.record.id);
  if (!gaussianIds.length || !ordinalIds.length) return { releases: [] };

  // Screen constituent pins before compiling candidates. Compilation checks variable selection and channel scope.
  const { rows } = await client.query<Candidate>(
    `select candidate.id, candidate.title, candidate.version, candidate.snapshot #>> '{framework,name}' as "frameworkName"
     from scientific_knowledge.releases as candidate
     where candidate.id <> $1 and candidate.snapshot_format = 1 and candidate.snapshot ? 'composition'
       and exists (
         select 1 from jsonb_array_elements(candidate.snapshot #> '{composition,components}') as component
         join scientific_knowledge.releases as constituent on constituent.id = (component #>> '{release,id}')::uuid
         cross join lateral jsonb_array_elements(constituent.snapshot -> 'structuralEvidence') as record
         having bool_or(record ->> 'id' = any($2::text[])) and bool_or(record ->> 'id' = any($3::text[]))
       )
     order by "frameworkName", candidate.version desc, candidate.id`, [release.id, gaussianIds, ordinalIds],
  );
  const releases: ComparisonOptions["releases"] = [];
  const usedIds = new Set<string>();
  const source = new Map(evidence.map((entry) => [entry.option.record.id, entry]));
  const sourceIds = new Set(source.keys());
  for (const candidate of rows) {
    const records = await composedEvidence(client, await getRelease(client, candidate.id), sourceIds);
    const shared = records.filter(({ option: { record }, signature }) => {
      const other = source.get(record.id);
      return other?.signature === signature && isDeepStrictEqual(record, other?.option.record);
    });
    const evidenceIds = shared.filter(({ option, sourceKeys }) => shared.some((partner) =>
      option.ordinal !== partner.option.ordinal && !partner.sourceKeys.some((key) => sourceKeys.includes(key)),
    )).map(({ option }) => option.record.id);
    if (evidenceIds.length) {
      releases.push({ ...candidate, evidenceIds });
      evidenceIds.forEach((id) => usedIds.add(id));
    }
  }
  return { releases, evidence: evidence.map(({ option }) => option).filter(({ record }) => usedIds.has(record.id)) };
}

export async function getStructuralComparisonOptions(client: Reader, id: string): Promise<ComparisonOptions> {
  const release = await getRelease(client, id);
  if (release.snapshot.composition?.version === 5) return { releases: [] };
  if (release.snapshot.composition) return getComposedComparisonOptions(client, release);
  if (!release.snapshot.structuralModel) {
    throw new KnowledgeWriteError(422, "Select a released linear-Gaussian structural model.");
  }
  const snapshot = release.snapshot;
  const mixed = hasMixedMeasurementChannels(snapshot);
  if (!mixed && (snapshot.ordinalMeasurements || snapshot.ordinalMeasurement)) return { releases: [] };
  const evidence = new Map((snapshot.structuralEvidence ?? []).flatMap((record) => {
    if (mixed) {
      const match = resolveMixedMeasurement(snapshot.gaussianMeasurements ?? [], snapshot.ordinalMeasurements ?? [], record);
      const signature = mixedMeasurementSignature(match);
      return signature ? [[record.id, { record, signature, family: match.kind }] as const] : [];
    }
    const measurement = findGaussianMeasurement(snapshot, record);
    return measurement ? [[record.id, { record, signature: measurementSignature(measurement), family: "gaussian" as const }] as const] : [];
  }));
  if (!evidence.size) return { releases: [] };

  const { rows } = await client.query<GaussianMeasurements & {
    id: string; title: string; version: number; frameworkName: string; evidenceIds: string[];
    ordinalMeasurements: OrdinalMeasurement[] | null;
    sharedEvidence: DatasetEvidence[] | null;
  }>(
    `select id, title, version, snapshot #>> '{framework,name}' as "frameworkName",
       snapshot -> 'gaussianMeasurement' as "gaussianMeasurement",
       snapshot -> 'gaussianMeasurements' as "gaussianMeasurements",
       snapshot -> 'ordinalMeasurements' as "ordinalMeasurements",
       shared.ids as "evidenceIds", shared.records as "sharedEvidence"
     from scientific_knowledge.releases
     join lateral (
       select array_agg(record ->> 'id') as ids,
         case when $4::boolean then jsonb_agg(record) end as records
       from jsonb_array_elements(coalesce(snapshot -> 'structuralEvidence', '[]'::jsonb)) as record
       where record ->> 'id' = any($3::text[])
     ) as shared on shared.ids is not null
     where domain_id = $1 and id <> $2 and snapshot_format = 1 and snapshot ? 'structuralModel'
       and not (snapshot ? 'ordinalMeasurement')
       and (snapshot ? 'ordinalMeasurements') = $4
     order by "frameworkName", version desc, id`, [release.domainId, release.id, [...evidence.keys()], mixed],
  );
  const releases = rows.flatMap(({ id, title, version, frameworkName, evidenceIds, sharedEvidence, ...measurements }) => {
    const candidateEvidence = new Map(sharedEvidence?.map((record) => [record.id, record]));
    const compatibleIds = evidenceIds.filter((evidenceId) => {
      const { record, signature } = evidence.get(evidenceId)!;
      if (mixed) {
        if (!isDeepStrictEqual(record, candidateEvidence.get(evidenceId))) return false;
        const match = resolveMixedMeasurement(measurements.gaussianMeasurements ?? [], measurements.ordinalMeasurements ?? [], record);
        return mixedMeasurementSignature(match) === signature;
      }
      const measurement = findGaussianMeasurement(measurements, record);
      return measurement && measurementSignature(measurement) === signature;
    });
    if (mixed && new Set(compatibleIds.map((evidenceId) => evidence.get(evidenceId)?.family)).size !== 2) return [];
    return compatibleIds.length ? [{ id, title, version, frameworkName, evidenceIds: compatibleIds }] : [];
  });
  return { releases };
}
