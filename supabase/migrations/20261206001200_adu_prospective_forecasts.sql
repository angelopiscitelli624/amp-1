create table scientific_knowledge.adu_prospective_forecasts (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    first_release_id uuid not null references scientific_knowledge.releases,
    second_release_id uuid not null references scientific_knowledge.releases,
    supersedes_id uuid unique references scientific_knowledge.adu_prospective_forecasts,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    check (first_release_id <> second_release_id)
);

create table scientific_knowledge.adu_implementation_reports (
    id uuid primary key default gen_random_uuid(),
    forecast_id uuid not null references scientific_knowledge.adu_prospective_forecasts,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    unique (forecast_id, slug)
);

create table scientific_knowledge.adu_outcome_reviews (
    id uuid primary key default gen_random_uuid(),
    forecast_id uuid not null unique references scientific_knowledge.adu_prospective_forecasts,
    outcome_evidence_id uuid not null references scientific_knowledge.dataset_evidence,
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp()
);

create trigger adu_prospective_forecasts_are_immutable
before update or delete or truncate on scientific_knowledge.adu_prospective_forecasts
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger adu_implementation_reports_are_immutable
before update or delete or truncate on scientific_knowledge.adu_implementation_reports
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger adu_outcome_reviews_are_immutable
before update or delete or truncate on scientific_knowledge.adu_outcome_reviews
for each statement execute function scientific_knowledge.prevent_revision_change();
