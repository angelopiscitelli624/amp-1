create table scientific_knowledge.mixed_composition_comparisons (
    id uuid primary key,
    title text not null check (length(btrim(title)) between 1 and 200),
    snapshot jsonb not null check (
        snapshot #>> '{inputs,scoring}' is not distinct from 'mixed-joint-log-density-shared-calibration-v1'
    ),
    numerator_release_id uuid generated always as ((snapshot #>> '{inputs,releases,numerator,id}')::uuid) stored
        not null references scientific_knowledge.releases (id),
    denominator_release_id uuid generated always as ((snapshot #>> '{inputs,releases,denominator,id}')::uuid) stored
        not null references scientific_knowledge.releases (id),
    author text not null,
    contributor_id text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    check (numerator_release_id <> denominator_release_id)
);

create index mixed_composition_comparisons_numerator on scientific_knowledge.mixed_composition_comparisons (numerator_release_id);
create index mixed_composition_comparisons_denominator on scientific_knowledge.mixed_composition_comparisons (denominator_release_id);

create trigger mixed_composition_comparisons_are_immutable
before update or delete or truncate on scientific_knowledge.mixed_composition_comparisons
for each statement execute function scientific_knowledge.prevent_revision_change();
