create table scientific_knowledge.binary_measurement_follow_ups (
    observation_id uuid primary key references scientific_knowledge.binary_measurement_observations,
    numerator_release_id uuid not null references scientific_knowledge.releases,
    denominator_release_id uuid not null references scientific_knowledge.releases,
    conditioning_evidence_ids uuid[] not null check (cardinality(conditioning_evidence_ids) > 0),
    ranking_version integer not null check (ranking_version > 0),
    check (numerator_release_id <> denominator_release_id),
    check (observation_id <> all(conditioning_evidence_ids))
);

-- Each release pair and pinned evidence set has one recorded acquisition.
create unique index binary_measurement_follow_ups_round_key
on scientific_knowledge.binary_measurement_follow_ups (
    least(numerator_release_id, denominator_release_id),
    greatest(numerator_release_id, denominator_release_id),
    conditioning_evidence_ids
);

create trigger binary_measurement_follow_ups_are_immutable
before update or delete or truncate on scientific_knowledge.binary_measurement_follow_ups
for each statement execute function scientific_knowledge.prevent_revision_change();
