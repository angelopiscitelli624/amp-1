create table scientific_knowledge.binary_intervention_reviews (
    study_id uuid primary key references scientific_knowledge.binary_intervention_studies,
    arm_assessments jsonb not null check (jsonb_typeof(arm_assessments) = 'array' and jsonb_array_length(arm_assessments) = 2),
    deviation_assessments jsonb not null check (jsonb_typeof(deviation_assessments) = 'array'),
    findings text not null check (btrim(findings) <> ''),
    proposal_title text not null check (btrim(proposal_title) <> ''),
    proposal_change text not null check (btrim(proposal_change) <> ''),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp()
);

create trigger binary_intervention_reviews_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_reviews
for each statement execute function scientific_knowledge.prevent_revision_change();
