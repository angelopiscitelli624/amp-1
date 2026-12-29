create function scientific_knowledge.release_snapshot_sha256(graph jsonb)
returns text language sql immutable strict set search_path = pg_catalog as $$
    select encode(sha256(convert_to(graph::text, 'UTF8')), 'hex')
$$;

create table scientific_knowledge.releases (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null,
    framework_id uuid not null,
    framework_revision integer not null,
    version integer not null check (version > 0),
    previous_release_id uuid,
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    title text not null check (length(btrim(title)) > 0),
    published_at timestamptz not null default now(),
    author text not null,
    source text not null,
    rationale text not null,
    snapshot_format integer not null default 1 check (snapshot_format > 0),
    snapshot jsonb not null,
    snapshot_sha256 text generated always as (scientific_knowledge.release_snapshot_sha256(snapshot)) stored,
    validation jsonb not null,
    unique (domain_id, framework_id, version),
    unique (domain_id, framework_id, framework_revision),
    unique (domain_id, framework_id, id, version),
    foreign key (domain_id, framework_id, framework_revision)
        references scientific_knowledge.framework_revisions,
    foreign key (domain_id, framework_id, previous_release_id, previous_version)
        references scientific_knowledge.releases (domain_id, framework_id, id, version),
    check ((version = 1) = (previous_release_id is null)),
    check ((
        snapshot #>> '{domain,id}' = domain_id::text
        and snapshot #>> '{framework,id}' = framework_id::text
        and snapshot #> '{framework,revision}' = to_jsonb(framework_revision)
        and jsonb_typeof(snapshot -> 'entities') = 'array'
        and jsonb_typeof(snapshot -> 'claims') = 'array'
        and jsonb_typeof(snapshot -> 'claimEntities') = 'array'
        and jsonb_typeof(snapshot -> 'claimLinks') = 'array'
        and validation -> 'valid' = 'true'::jsonb
    ) is true)
);

create trigger releases_are_immutable
before update or delete or truncate on scientific_knowledge.releases
for each statement execute function scientific_knowledge.prevent_revision_change();
