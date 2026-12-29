create table scientific_knowledge.intervention_outcome_evaluations (
    id uuid primary key default gen_random_uuid(),
    forecast_id uuid not null references scientific_knowledge.intervention_forecast_registrations,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    supersedes_id uuid,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    unique (forecast_id, slug),
    unique (forecast_id, id),
    unique (forecast_id, supersedes_id),
    foreign key (forecast_id, supersedes_id)
        references scientific_knowledge.intervention_outcome_evaluations (forecast_id, id),
    check (supersedes_id <> id)
);

create trigger intervention_outcome_evaluations_are_immutable
before update or delete or truncate on scientific_knowledge.intervention_outcome_evaluations
for each statement execute function scientific_knowledge.prevent_revision_change();
