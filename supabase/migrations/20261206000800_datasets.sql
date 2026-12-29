create function scientific_knowledge.dataset_source_sha256(source_text text)
returns text language sql immutable strict set search_path = pg_catalog as $$
    select encode(sha256(convert_to(source_text, 'UTF8')), 'hex')
$$;

create table scientific_knowledge.datasets (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    unique (domain_id, slug)
);

create table scientific_knowledge.dataset_versions (
    dataset_id uuid not null references scientific_knowledge.datasets,
    version integer not null check (version > 0),
    previous_version integer generated always as (nullif(version - 1, 0)) stored,
    label text not null check (length(btrim(label)) > 0),
    source_text text not null check (length(source_text) between 1 and 250000),
    source_sha256 text generated always as (scientific_knowledge.dataset_source_sha256(source_text)) stored,
    metadata jsonb not null check (jsonb_typeof(metadata) = 'object'),
    raw_observations jsonb not null check (jsonb_typeof(raw_observations) = 'array'),
    transformations jsonb not null check (jsonb_typeof(transformations) = 'array'),
    derived_observations jsonb not null check (jsonb_typeof(derived_observations) = 'array'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    primary key (dataset_id, version),
    foreign key (dataset_id, previous_version) references scientific_knowledge.dataset_versions
);

create trigger datasets_are_immutable
before update or delete or truncate on scientific_knowledge.datasets
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger dataset_versions_are_immutable
before update or delete or truncate on scientific_knowledge.dataset_versions
for each statement execute function scientific_knowledge.prevent_revision_change();
