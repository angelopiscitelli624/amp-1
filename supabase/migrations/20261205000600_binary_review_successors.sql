create table scientific_knowledge.binary_review_successors (
    final_evidence_id uuid primary key references scientific_knowledge.binary_acquisition_reviews,
    release_id uuid not null unique references scientific_knowledge.releases
);

create trigger binary_review_successors_are_immutable
before update or delete or truncate on scientific_knowledge.binary_review_successors
for each statement execute function scientific_knowledge.prevent_revision_change();
