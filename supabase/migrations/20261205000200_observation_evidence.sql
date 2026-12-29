create table scientific_knowledge.observation_evidence (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null,
    entity_id uuid not null,
    definition_id uuid not null,
    definition_revision integer not null,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    label text not null check (length(btrim(label)) > 0),
    observed_value text not null check (observed_value in ('positive', 'negative')),
    likelihood_active numeric not null check (likelihood_active between 0 and 1),
    likelihood_inactive numeric not null check (likelihood_inactive between 0 and 1),
    likelihood_rationale text not null check (length(btrim(likelihood_rationale)) > 0),
    source text not null check (length(btrim(source)) > 0),
    rationale text not null check (length(btrim(rationale)) > 0),
    author text not null check (length(btrim(author)) > 0),
    recorded_at timestamptz not null default clock_timestamp(),
    unique (domain_id, slug),
    check (likelihood_active > 0 or likelihood_inactive > 0),
    foreign key (domain_id, entity_id, definition_id, definition_revision)
        references scientific_knowledge.definition_revisions
);

create trigger observation_evidence_is_immutable
before update or delete or truncate on scientific_knowledge.observation_evidence
for each statement execute function scientific_knowledge.prevent_revision_change();
