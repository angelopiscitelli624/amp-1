create table scientific_knowledge.binary_intervention_decisions (
    study_id uuid primary key references scientific_knowledge.binary_intervention_comparisons,
    decision text not null check (decision in ('adopt-successor', 'retain-parent', 'request-more-evidence')),
    author text not null check (btrim(author) <> ''),
    source text not null check (btrim(source) <> ''),
    rationale text not null check (btrim(rationale) <> ''),
    recorded_at timestamptz not null default clock_timestamp()
);

create trigger binary_intervention_decisions_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_decisions
for each statement execute function scientific_knowledge.prevent_revision_change();
