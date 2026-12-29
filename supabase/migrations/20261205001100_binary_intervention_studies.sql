create table scientific_knowledge.binary_intervention_studies (
    id uuid primary key default gen_random_uuid(),
    release_id uuid not null references scientific_knowledge.releases,
    operationalization_id uuid not null references scientific_knowledge.binary_operationalizations,
    title text not null check (btrim(title) <> ''),
    participant_count integer not null check (participant_count between 2 and 32 and participant_count % 2 = 0),
    protocol jsonb not null check (jsonb_typeof(protocol) = 'object'),
    forecast jsonb not null check (jsonb_typeof(forecast) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp()
);

create index binary_intervention_studies_release_idx on scientific_knowledge.binary_intervention_studies (release_id);

create table scientific_knowledge.binary_intervention_assignments (
    study_id uuid not null references scientific_knowledge.binary_intervention_studies,
    participant_code text not null,
    arm text not null check (arm in ('intervention', 'comparison')),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    primary key (study_id, participant_code)
);

create table scientific_knowledge.binary_intervention_implementations (
    study_id uuid not null,
    participant_code text not null,
    delivered_arm text not null check (delivered_arm in ('intervention', 'comparison', 'none')),
    implementer text not null check (btrim(implementer) <> ''),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    primary key (study_id, participant_code),
    foreign key (study_id, participant_code) references scientific_knowledge.binary_intervention_assignments
);

create table scientific_knowledge.binary_intervention_outcomes (
    study_id uuid not null,
    participant_code text not null,
    observed_value text not null check (observed_value in ('positive', 'negative')),
    scorer text not null check (btrim(scorer) <> ''),
    blinded_to_assignment boolean not null check (blinded_to_assignment),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    primary key (study_id, participant_code),
    foreign key (study_id, participant_code) references scientific_knowledge.binary_intervention_implementations
);

create trigger binary_intervention_studies_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_studies
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger binary_intervention_assignments_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_assignments
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger binary_intervention_implementations_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_implementations
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger binary_intervention_outcomes_are_immutable
before update or delete or truncate on scientific_knowledge.binary_intervention_outcomes
for each statement execute function scientific_knowledge.prevent_revision_change();
