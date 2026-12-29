create table scientific_knowledge.measurement_validation_revisions (
    validation_id uuid not null,
    version integer not null check (version > 0),
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    release_id uuid not null references scientific_knowledge.releases,
    observation_entity_id uuid not null,
    use_slug text not null,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    published_at timestamptz not null default clock_timestamp(),
    primary key (validation_id, version),
    unique (release_id, observation_entity_id, use_slug, version),
    foreign key (validation_id, previous_version)
        references scientific_knowledge.measurement_validation_revisions
);

create trigger measurement_validations_are_immutable
before update or delete or truncate on scientific_knowledge.measurement_validation_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();
