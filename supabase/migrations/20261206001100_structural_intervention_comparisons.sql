create table scientific_knowledge.structural_intervention_comparisons (
    id uuid primary key default gen_random_uuid(),
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    evaluation_id uuid not null references scientific_knowledge.structural_intervention_evaluations,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp()
);

create trigger structural_intervention_comparisons_are_immutable
before update or delete or truncate on scientific_knowledge.structural_intervention_comparisons
for each statement execute function scientific_knowledge.prevent_revision_change();
