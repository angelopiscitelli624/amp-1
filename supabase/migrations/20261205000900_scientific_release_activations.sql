create table scientific_knowledge.release_activations (
    decision_evidence_id uuid primary key references scientific_knowledge.binary_successor_decisions (test_final_evidence_id),
    domain_id uuid not null,
    framework_id uuid not null,
    release_id uuid not null,
    release_version integer not null,
    activation_number integer not null check (activation_number > 0),
    author text not null check (btrim(author) <> ''),
    applied_at timestamptz not null default clock_timestamp(),
    unique (framework_id, activation_number),
    foreign key (domain_id, framework_id, release_id, release_version)
        references scientific_knowledge.releases (domain_id, framework_id, id, version)
);

create trigger release_activations_are_immutable
before update or delete or truncate on scientific_knowledge.release_activations
for each statement execute function scientific_knowledge.prevent_revision_change();
