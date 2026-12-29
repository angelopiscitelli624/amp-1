create table scientific_knowledge.calibration_attempt_revisions (
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    version integer not null check (version > 0),
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and
        snapshot ->> 'status' is not distinct from 'insufficient-evidence'),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    primary key (slug, version),
    foreign key (slug, previous_version) references scientific_knowledge.calibration_attempt_revisions
);

create trigger calibration_attempts_are_immutable
before update or delete or truncate on scientific_knowledge.calibration_attempt_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();
