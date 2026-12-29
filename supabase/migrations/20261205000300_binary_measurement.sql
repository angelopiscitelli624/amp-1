create table scientific_knowledge.binary_operationalizations (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    label text not null check (length(btrim(label)) > 0),
    procedure text not null check (length(btrim(procedure)) > 0),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp()
);

create table scientific_knowledge.binary_measurement_observations (
    id uuid primary key default gen_random_uuid(),
    operationalization_id uuid not null references scientific_knowledge.binary_operationalizations,
    observed_value text not null check (observed_value in ('positive', 'negative')),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp()
);

create trigger binary_operationalizations_are_immutable
before update or delete or truncate on scientific_knowledge.binary_operationalizations
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger binary_measurement_observations_are_immutable
before update or delete or truncate on scientific_knowledge.binary_measurement_observations
for each statement execute function scientific_knowledge.prevent_revision_change();
