create table scientific_knowledge.structural_intervention_evaluations (
    id uuid primary key default gen_random_uuid(),
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    first_release_id uuid not null references scientific_knowledge.releases,
    second_release_id uuid not null references scientific_knowledge.releases,
    outcome_evidence_id uuid not null references scientific_knowledge.dataset_evidence,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    check (first_release_id <> second_release_id)
);

create trigger structural_intervention_evaluations_are_immutable
before update or delete or truncate on scientific_knowledge.structural_intervention_evaluations
for each statement execute function scientific_knowledge.prevent_revision_change();
