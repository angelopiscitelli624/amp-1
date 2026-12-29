create table scientific_knowledge.held_out_comparisons (
    id uuid primary key,
    title text not null check (length(btrim(title)) between 1 and 200),
    snapshot jsonb not null check (
        snapshot #>> '{inputs,kind}' is not distinct from 'held-out-predictive-comparison'
        and snapshot #> '{inputs,version}' is not distinct from '1'::jsonb
    ),
    numerator_release_id uuid generated always as ((snapshot #>> '{inputs,plan,numerator,release,id}')::uuid) stored
        not null references scientific_knowledge.releases (id),
    denominator_release_id uuid generated always as ((snapshot #>> '{inputs,plan,denominator,release,id}')::uuid) stored
        not null references scientific_knowledge.releases (id),
    author text not null,
    contributor_id text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    check (numerator_release_id <> denominator_release_id)
);

create index held_out_comparisons_numerator on scientific_knowledge.held_out_comparisons (numerator_release_id);
create index held_out_comparisons_denominator on scientific_knowledge.held_out_comparisons (denominator_release_id);

create trigger held_out_comparisons_are_immutable
before update or delete or truncate on scientific_knowledge.held_out_comparisons
for each statement execute function scientific_knowledge.prevent_revision_change();
