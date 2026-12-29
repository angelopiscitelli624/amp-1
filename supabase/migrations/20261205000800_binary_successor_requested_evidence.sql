create table scientific_knowledge.binary_successor_requested_evidence (
    request_evidence_id uuid primary key references scientific_knowledge.binary_successor_decisions (test_final_evidence_id),
    observation_id uuid not null unique references scientific_knowledge.binary_measurement_follow_ups,
    scorer text not null check (btrim(scorer) <> ''),
    check (request_evidence_id <> observation_id)
);

create trigger binary_successor_requested_evidence_are_immutable
before update or delete or truncate on scientific_knowledge.binary_successor_requested_evidence
for each statement execute function scientific_knowledge.prevent_revision_change();
