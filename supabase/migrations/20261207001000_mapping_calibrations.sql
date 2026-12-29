create table scientific_knowledge.mapping_calibration_revisions (
    calibration_id uuid not null,
    version integer not null check (version > 0),
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    published_at timestamptz not null default clock_timestamp(),
    primary key (calibration_id, version),
    foreign key (calibration_id, previous_version)
        references scientific_knowledge.mapping_calibration_revisions
);

create trigger mapping_calibrations_are_immutable
before update or delete or truncate on scientific_knowledge.mapping_calibration_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();
