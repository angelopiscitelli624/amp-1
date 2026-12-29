alter table scientific_knowledge.structural_scenario_revisions
    add column contributor_id text,
    add column authorization_role text,
    add constraint scenario_publication_attribution check (
        contributor_id is not null and authorization_role is not null and authorization_role = 'administrator'
    ) not valid;

alter table scientific_knowledge.release_activations
    add column contributor_id text,
    add column authorization_role text,
    add constraint release_restoration_attribution check (
        restored_from_id is null or (
            contributor_id is not null and authorization_role is not null and authorization_role = 'administrator'
        )
    ) not valid;

create schema knowledge_governance;
revoke all on schema knowledge_governance from public;

-- The latest event for a contributor is their current credential state.
create table knowledge_governance.contributor_credential_events (
    event_id uuid primary key default gen_random_uuid(),
    contributor_id text not null check (contributor_id ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
    revision integer not null check (revision > 0),
    previous_revision integer generated always as (nullif(revision - 1, 0)) stored,
    display_name text not null check (length(btrim(display_name)) between 1 and 60),
    role text not null check (role in ('contributor', 'publisher', 'reviewer', 'administrator')),
    kind text not null check (kind in ('register', 'rotate-token', 'change-role', 'revoke')),
    token_digest bytea not null check (octet_length(token_digest) = 32),
    actor_id text not null,
    actor_name text not null,
    actor_role text not null check (actor_role in ('administrator', 'bootstrap')),
    source text not null check (length(btrim(source)) > 0),
    rationale text not null check (length(btrim(rationale)) > 0),
    recorded_at timestamptz not null default clock_timestamp(),
    unique (contributor_id, revision),
    foreign key (contributor_id, previous_revision)
        references knowledge_governance.contributor_credential_events (contributor_id, revision),
    check ((revision = 1) = (kind = 'register')),
    check (actor_role <> 'bootstrap' or kind = 'register')
);

create index credential_event_token_lookup on knowledge_governance.contributor_credential_events (token_digest);
create index credential_event_history on knowledge_governance.contributor_credential_events (recorded_at desc, event_id desc);

revoke all on knowledge_governance.contributor_credential_events from public;
create trigger credential_events_are_immutable
before update or delete or truncate on knowledge_governance.contributor_credential_events
for each statement execute function scientific_knowledge.prevent_revision_change();
