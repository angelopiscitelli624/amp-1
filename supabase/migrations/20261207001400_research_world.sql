create table scientific_knowledge.research_questions (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    question text not null check (length(btrim(question)) > 0),
    scope text not null check (length(btrim(scope)) > 0),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    unique (id, domain_id)
);

create table scientific_knowledge.research_hypotheses (
    id uuid primary key default gen_random_uuid(),
    question_id uuid not null,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    domain_id uuid not null,
    entity_id uuid not null,
    definition_id uuid not null,
    definition_revision integer not null,
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    foreign key (question_id, domain_id) references scientific_knowledge.research_questions (id, domain_id),
    foreign key (domain_id, entity_id, definition_id, definition_revision)
        references scientific_knowledge.definition_revisions (domain_id, entity_id, definition_id, revision),
    unique (question_id, slug),
    unique (question_id, entity_id, definition_id, definition_revision)
);

create function scientific_knowledge.validate_research_hypothesis()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if not exists (
        select 1 from scientific_knowledge.definition_revisions
        where (domain_id, entity_id, definition_id, revision) =
              (new.domain_id, new.entity_id, new.definition_id, new.definition_revision)
          and hypothesis is not null
    ) then
        raise exception 'Research requires an exact typed hypothesis definition in the question domain.' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger validate_research_hypothesis before insert on scientific_knowledge.research_hypotheses
for each row execute function scientific_knowledge.validate_research_hypothesis();

create table scientific_knowledge.research_studies (
    id uuid primary key default gen_random_uuid(),
    question_id uuid not null references scientific_knowledge.research_questions,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    title text not null check (length(btrim(title)) > 0),
    timing text not null check (timing in ('retrospective', 'prospective', 'exploratory')),
    design text not null check (length(btrim(design)) > 0),
    population jsonb not null check (jsonb_typeof(population) = 'object'),
    evidence_collection text not null check (length(btrim(evidence_collection)) > 0),
    analysis_plan text not null check (length(btrim(analysis_plan)) > 0),
    limitations text not null check (length(btrim(limitations)) > 0),
    hypothesis_ids uuid[] not null,
    releases jsonb not null check (jsonb_typeof(releases) = 'array'),
    operationalizations jsonb not null check (jsonb_typeof(operationalizations) = 'array'),
    evidence jsonb not null check (jsonb_typeof(evidence) = 'array'),
    evaluation_id uuid references scientific_knowledge.structural_intervention_evaluations,
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    unique (question_id, slug)
);

create function scientific_knowledge.validate_research_study()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if exists (
        select 1 from unnest(new.hypothesis_ids) as pin(id)
        where not exists (
            select 1 from scientific_knowledge.research_hypotheses
            where id = pin.id and question_id = new.question_id
        )
    ) or exists (
        select 1 from jsonb_array_elements(new.releases) as pin
        where not exists (
            select 1 from scientific_knowledge.releases
            where id = (pin ->> 'id')::uuid and snapshot_sha256 = pin ->> 'snapshotSha256'
        )
    ) or exists (
        select 1 from jsonb_array_elements(new.operationalizations) as pin
        where case pin ->> 'kind'
            when 'binary' then not exists (
                select 1 from scientific_knowledge.binary_operationalizations where id = (pin ->> 'id')::uuid
            )
            when 'released-gaussian' then not exists (
                select 1 from scientific_knowledge.releases as release
                where release.id = (pin ->> 'releaseId')::uuid
                  and new.releases @> jsonb_build_array(jsonb_build_object('id', release.id))
                  and (pin ->> 'index')::integer > 0
                  and coalesce(release.snapshot -> 'gaussianMeasurements',
                               jsonb_build_array(release.snapshot -> 'gaussianMeasurement'))
                      -> ((pin ->> 'index')::integer - 1) <> 'null'::jsonb
            )
            else true
        end
    ) or exists (
        select 1 from jsonb_array_elements(new.evidence) as pin
        where case pin ->> 'kind'
            when 'dataset-derived-observation' then not exists (
                select 1 from scientific_knowledge.dataset_evidence where id = (pin ->> 'id')::uuid
            )
            when 'observation_evidence' then not exists (
                select 1 from scientific_knowledge.observation_evidence where id = (pin ->> 'id')::uuid
            )
            when 'binary_measurement_observation' then not exists (
                select 1 from scientific_knowledge.binary_measurement_observations where id = (pin ->> 'id')::uuid
            )
            else true
        end
    ) then
        raise exception 'Study pins must resolve to existing records.' using errcode = '23514';
    end if;

    if new.evaluation_id is not null and not exists (
        select 1 from scientific_knowledge.structural_intervention_evaluations as evaluation
        where evaluation.id = new.evaluation_id
          and new.timing = 'retrospective'
          and new.releases @> jsonb_build_array(jsonb_build_object('id', evaluation.first_release_id),
                                                jsonb_build_object('id', evaluation.second_release_id))
          and new.evidence @> jsonb_build_array(jsonb_build_object('id', evaluation.outcome_evidence_id,
                                      'kind', 'dataset-derived-observation', 'role', 'outcome'))
          and not exists (
              select 1 from jsonb_array_elements(evaluation.snapshot -> 'anchorEvidence') as anchor
              where not (new.evidence @> jsonb_build_array(jsonb_build_object('id', anchor ->> 'id',
                                      'kind', 'dataset-derived-observation', 'role', 'baseline')))
          )
    ) then
        raise exception 'A retrospective replay must pin its two releases, outcome, and baseline evidence.'
            using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger validate_research_study before insert on scientific_knowledge.research_studies
for each row execute function scientific_knowledge.validate_research_study();

create trigger research_questions_are_immutable
before update or delete or truncate on scientific_knowledge.research_questions
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger research_hypotheses_are_immutable
before update or delete or truncate on scientific_knowledge.research_hypotheses
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger research_studies_are_immutable
before update or delete or truncate on scientific_knowledge.research_studies
for each statement execute function scientific_knowledge.prevent_revision_change();
