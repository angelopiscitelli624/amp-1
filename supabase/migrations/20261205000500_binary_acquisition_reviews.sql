create table scientific_knowledge.binary_acquisition_reviews (
    final_evidence_id uuid primary key references scientific_knowledge.binary_measurement_follow_ups (observation_id),
    parent_release_id uuid not null references scientific_knowledge.releases,
    evidence_assessments jsonb not null check (jsonb_typeof(evidence_assessments) = 'array'),
    findings text not null check (btrim(findings) <> ''),
    proposal_title text not null check (btrim(proposal_title) <> ''),
    proposal_change text not null check (btrim(proposal_change) <> ''),
    author text not null check (btrim(author) <> ''),
    source text not null check (btrim(source) <> ''),
    rationale text not null check (btrim(rationale) <> ''),
    recorded_at timestamptz not null default now()
);

create trigger binary_acquisition_reviews_are_immutable
before update or delete or truncate on scientific_knowledge.binary_acquisition_reviews
for each statement execute function scientific_knowledge.prevent_revision_change();
