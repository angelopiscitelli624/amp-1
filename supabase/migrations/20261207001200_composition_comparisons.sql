create table scientific_knowledge.composition_comparisons (
    id uuid primary key default gen_random_uuid(),
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp()
);

create trigger composition_comparisons_are_immutable
before update or delete or truncate on scientific_knowledge.composition_comparisons
for each statement execute function scientific_knowledge.prevent_revision_change();
