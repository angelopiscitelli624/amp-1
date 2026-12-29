create table scientific_knowledge.binary_intervention_successors (
    study_id uuid primary key references scientific_knowledge.binary_intervention_reviews,
    release_id uuid not null unique references scientific_knowledge.releases
);

create trigger binary_intervention_successors_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_successors
for each statement execute function scientific_knowledge.prevent_revision_change();
