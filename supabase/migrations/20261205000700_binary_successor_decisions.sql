create table scientific_knowledge.binary_successor_decisions (
    test_final_evidence_id uuid primary key references scientific_knowledge.binary_measurement_follow_ups (observation_id),
    review_final_evidence_id uuid not null references scientific_knowledge.binary_review_successors (final_evidence_id),
    decision text not null check (decision in ('adopt-successor', 'retain-parent', 'request-more-evidence')),
    author text not null check (btrim(author) <> ''),
    source text not null check (btrim(source) <> ''),
    rationale text not null check (btrim(rationale) <> ''),
    recorded_at timestamptz not null default now(),
    check (test_final_evidence_id <> review_final_evidence_id)
);

create trigger binary_successor_decisions_are_immutable
before update or delete or truncate on scientific_knowledge.binary_successor_decisions
for each statement execute function scientific_knowledge.prevent_revision_change();
