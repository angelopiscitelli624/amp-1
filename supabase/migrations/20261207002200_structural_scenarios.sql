create table scientific_knowledge.structural_scenario_revisions (
    scenario_id uuid not null,
    version integer not null check (version > 0),
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    release_id uuid not null references scientific_knowledge.releases,
    label text not null check (length(btrim(label)) > 0),
    snapshot jsonb not null check ((
        snapshot -> 'format' = '1'::jsonb
        and snapshot #>> '{release,id}' = release_id::text
        and jsonb_typeof(snapshot #> '{conditions,policy}') = 'object'
        and jsonb_typeof(snapshot #> '{conditions,market}') = 'object'
        and jsonb_typeof(snapshot -> 'forecast') = 'object'
    ) is true),
    author text not null,
    source text not null,
    rationale text not null,
    published_at timestamptz not null default clock_timestamp(),
    primary key (scenario_id, version),
    unique (scenario_id, version, release_id),
    foreign key (scenario_id, previous_version, release_id)
        references scientific_knowledge.structural_scenario_revisions (scenario_id, version, release_id)
);

create index structural_scenarios_by_release
    on scientific_knowledge.structural_scenario_revisions (release_id, published_at desc, scenario_id, version);

create trigger structural_scenarios_are_immutable
before update or delete or truncate on scientific_knowledge.structural_scenario_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();
