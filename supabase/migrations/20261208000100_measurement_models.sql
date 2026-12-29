create table scientific_knowledge.measurement_model_revisions (
    model_id uuid not null default gen_random_uuid(),
    domain_id uuid not null,
    revision integer not null check (revision > 0),
    previous_revision integer generated always as (nullif(revision - 1, 0)) stored,
    framework_id uuid not null,
    framework_revision integer not null,
    label text not null check (length(btrim(label)) > 0),
    specification jsonb not null check ((
        specification ->> 'kind' = 'linear-gaussian'
        and specification -> 'version' = '1'::jsonb
        and jsonb_typeof(specification -> 'channel') = 'object'
    ) is true),
    author text not null,
    contributor_id text,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    primary key (domain_id, model_id, revision),
    unique (model_id, revision),
    foreign key (domain_id, model_id, previous_revision)
        references scientific_knowledge.measurement_model_revisions (domain_id, model_id, revision),
    foreign key (domain_id, framework_id, framework_revision)
        references scientific_knowledge.framework_revisions
);

create trigger measurement_model_revisions_are_immutable
before update or delete or truncate on scientific_knowledge.measurement_model_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();

create function scientific_knowledge.validate_release_measurement_models()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if exists (
        select 1
        from jsonb_array_elements(new.snapshot -> 'gaussianMeasurements') as channels(channel)
        where channel ? 'measurementModel'
          and not exists (
              select 1 from scientific_knowledge.measurement_model_revisions as model
              where model.domain_id = new.domain_id
                and (channel -> 'measurementModel') = jsonb_build_object(
                    'id', model.model_id, 'revision', model.revision, 'specificationVersion', model.specification -> 'version')
                and (channel - 'measurementModel') = model.specification -> 'channel'
          )
    ) then
        raise exception 'Release measurements must match the pinned measurement model revisions.' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger release_measurement_models_match
before insert on scientific_knowledge.releases
for each row when (jsonb_typeof(new.snapshot -> 'gaussianMeasurements') = 'array')
execute function scientific_knowledge.validate_release_measurement_models();
