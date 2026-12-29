create function scientific_knowledge.valid_evidence_quality_dimensions(dimensions jsonb)
returns boolean language sql immutable strict set search_path = pg_catalog as $$
    select case when jsonb_typeof(dimensions) = 'object' then (
        select array_agg(key order by key collate "C") = array[
                   'bias', 'coverage', 'measurement-validity', 'methodological-limitations',
                   'missingness', 'replicability', 'sampling-quality', 'source-reliability'
               ]
           and bool_and((
               jsonb_typeof(value) = 'object'
               and value - array['status', 'finding'] = '{}'::jsonb
               and value ->> 'status' in ('supported', 'limited', 'insufficient-evidence', 'not-applicable')
               and jsonb_typeof(value -> 'finding') = 'string'
               and length(btrim(value ->> 'finding')) between 1 and 8000
           ) is true)
        from jsonb_each(dimensions)
    ) else false end
$$;

create table scientific_knowledge.evidence_quality_revisions (
    study_id uuid not null references scientific_knowledge.research_studies,
    evidence_kind text not null check (evidence_kind in (
        'dataset-derived-observation', 'observation_evidence', 'binary_measurement_observation'
    )),
    evidence_id uuid not null,
    version integer not null check (version > 0),
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    dimensions jsonb not null check (scientific_knowledge.valid_evidence_quality_dimensions(dimensions) is true),
    author text not null check (length(btrim(author)) > 0),
    source text not null check (length(btrim(source)) > 0),
    rationale text not null check (length(btrim(rationale)) > 0),
    recorded_at timestamptz not null default clock_timestamp(),
    primary key (study_id, evidence_kind, evidence_id, version),
    foreign key (study_id, evidence_kind, evidence_id, previous_version)
        references scientific_knowledge.evidence_quality_revisions
);

create function scientific_knowledge.validate_evidence_quality_pin()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if not exists (
        select 1 from scientific_knowledge.research_studies as study
        where study.id = new.study_id
          and study.evidence @> jsonb_build_array(jsonb_build_object('kind', new.evidence_kind, 'id', new.evidence_id))
    ) then
        raise exception 'An assessment must review an exact evidence record pinned to the study.'
            using errcode = '23514', constraint = 'evidence_quality_study_pin';
    end if;
    return new;
end
$$;

create trigger validate_evidence_quality_pin before insert on scientific_knowledge.evidence_quality_revisions
for each row execute function scientific_knowledge.validate_evidence_quality_pin();

create trigger evidence_quality_is_immutable
before update or delete or truncate on scientific_knowledge.evidence_quality_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();
