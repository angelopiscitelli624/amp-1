create table scientific_knowledge.binary_intervention_comparisons (
    study_id uuid primary key references scientific_knowledge.binary_intervention_studies,
    source_study_id uuid not null references scientific_knowledge.binary_intervention_successors (study_id),
    parent_forecast jsonb not null check (jsonb_typeof(parent_forecast) = 'object'),
    receipt_forecast jsonb not null check (jsonb_typeof(receipt_forecast) = 'object'),
    check (study_id <> source_study_id)
);

alter table scientific_knowledge.binary_intervention_implementations add column lesson_received boolean;

create trigger binary_intervention_comparisons_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_comparisons
for each statement execute function scientific_knowledge.prevent_revision_change();
