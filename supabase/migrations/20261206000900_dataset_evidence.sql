create table scientific_knowledge.dataset_evidence (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null,
    dataset_id uuid not null,
    dataset_version integer not null,
    row_key text not null,
    transformation_slug text not null,
    entity_id uuid not null,
    definition_id uuid not null,
    definition_revision integer not null,
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    foreign key (dataset_id, dataset_version) references scientific_knowledge.dataset_versions,
    foreign key (domain_id, entity_id, definition_id, definition_revision)
        references scientific_knowledge.definition_revisions,
    unique (dataset_id, dataset_version, transformation_slug, row_key, entity_id, definition_id, definition_revision)
);

create function scientific_knowledge.validate_dataset_evidence()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if not exists (
        select 1 from scientific_knowledge.entities
        where (domain_id, id, kind) = (new.domain_id, new.entity_id, 'observed_variable')
    ) then
        raise exception 'Dataset evidence requires an observed-variable definition.' using errcode = '23514';
    end if;
    if not exists (
        select 1 from scientific_knowledge.datasets as dataset
        join scientific_knowledge.dataset_versions as version on version.dataset_id = dataset.id
        cross join lateral jsonb_array_elements(version.derived_observations) as observation
        where (dataset.id, dataset.domain_id, version.version) = (new.dataset_id, new.domain_id, new.dataset_version)
          and observation ->> 'rowKey' = new.row_key
          and observation ->> 'transformationSlug' = new.transformation_slug
          and jsonb_typeof(observation -> 'value') = 'number'
    ) then
        raise exception 'Dataset evidence requires a nonmissing observation from the selected dataset version and domain.'
            using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger validate_dataset_evidence
before insert on scientific_knowledge.dataset_evidence
for each row execute function scientific_knowledge.validate_dataset_evidence();

create trigger dataset_evidence_is_immutable
before update or delete or truncate on scientific_knowledge.dataset_evidence
for each statement execute function scientific_knowledge.prevent_revision_change();

create view scientific_knowledge.dataset_evidence_records as
select evidence.id, evidence.domain_id as "domainId", 'dataset-derived-observation'::text as kind,
       jsonb_build_object('entityId', evidence.entity_id, 'definitionId', evidence.definition_id,
           'revision', evidence.definition_revision) as target,
       jsonb_build_object('id', dataset.id, 'domain', domain.slug, 'slug', dataset.slug, 'version', version.version,
           'sourceSha256', version.source_sha256, 'sourceUrl', version.metadata ->> 'sourceUrl',
           'sourceRelease', version.metadata ->> 'sourceRelease',
           'collectionPeriod', version.metadata ->> 'collectionPeriod', 'limitations', version.metadata ->> 'limitations') as dataset,
       observation as observation, transformation as transformation, source_cells.cells as "sourceCells",
       jsonb_build_object('author', evidence.author, 'source', evidence.source, 'rationale', evidence.rationale,
           'createdAt', evidence.recorded_at) as provenance
from scientific_knowledge.dataset_evidence as evidence
join scientific_knowledge.datasets as dataset on dataset.id = evidence.dataset_id
join scientific_knowledge.domains as domain on domain.id = evidence.domain_id
join scientific_knowledge.dataset_versions as version
  on (version.dataset_id, version.version) = (evidence.dataset_id, evidence.dataset_version)
join lateral jsonb_array_elements(version.derived_observations) as observation
  on (observation ->> 'rowKey', observation ->> 'transformationSlug') = (evidence.row_key, evidence.transformation_slug)
join lateral jsonb_array_elements(version.transformations) as transformation
  on (transformation ->> 'slug', transformation -> 'version') =
     (evidence.transformation_slug, observation -> 'transformationVersion')
cross join lateral (
    select jsonb_agg(raw.cell order by inputs.ordinality) as cells
    from jsonb_array_elements(observation -> 'inputs') with ordinality as inputs(pin, ordinality)
    join jsonb_array_elements(version.raw_observations) as raw(cell)
      on (raw.cell ->> 'rowKey', raw.cell ->> 'columnKey') = (inputs.pin ->> 'rowKey', inputs.pin ->> 'columnKey')
) as source_cells;
