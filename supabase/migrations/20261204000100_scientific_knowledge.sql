create schema scientific_knowledge;
revoke all on schema scientific_knowledge from public;

create table scientific_knowledge.domains (
    id uuid primary key default gen_random_uuid(),
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    name text not null
);

create table scientific_knowledge.frameworks (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    unique (domain_id, slug),
    unique (domain_id, id)
);

create table scientific_knowledge.framework_revisions (
    domain_id uuid not null,
    framework_id uuid not null,
    revision integer not null check (revision > 0),
    name text not null,
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default now(),
    sealed_at timestamptz,
    primary key (domain_id, framework_id, revision),
    foreign key (domain_id, framework_id) references scientific_knowledge.frameworks (domain_id, id)
);

create table scientific_knowledge.entities (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    kind text not null check (kind in ('problem', 'mechanism', 'intervention')),
    unique (domain_id, id)
);

create table scientific_knowledge.definitions (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null,
    entity_id uuid not null,
    unique (domain_id, entity_id, id),
    foreign key (domain_id, entity_id) references scientific_knowledge.entities (domain_id, id)
);

create table scientific_knowledge.definition_revisions (
    domain_id uuid not null,
    entity_id uuid not null,
    definition_id uuid not null,
    revision integer not null check (revision > 0),
    label text not null,
    description text not null,
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default now(),
    primary key (domain_id, entity_id, definition_id, revision),
    foreign key (domain_id, entity_id, definition_id)
        references scientific_knowledge.definitions (domain_id, entity_id, id)
);

create table scientific_knowledge.claims (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    unique (domain_id, id)
);

create table scientific_knowledge.claim_revisions (
    domain_id uuid not null,
    claim_id uuid not null,
    revision integer not null check (revision > 0),
    proposition text not null,
    scope text not null,
    status text not null check (status in ('hypothesized', 'withdrawn')),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default now(),
    sealed_at timestamptz,
    primary key (domain_id, claim_id, revision),
    foreign key (domain_id, claim_id) references scientific_knowledge.claims (domain_id, id)
);

create table scientific_knowledge.framework_definitions (
    domain_id uuid not null,
    framework_id uuid not null,
    framework_revision integer not null,
    entity_id uuid not null,
    definition_id uuid not null,
    definition_revision integer not null,
    role text not null check (role in ('adopts', 'references')),
    primary key (domain_id, framework_id, framework_revision, entity_id),
    foreign key (domain_id, framework_id, framework_revision) references scientific_knowledge.framework_revisions,
    foreign key (domain_id, entity_id, definition_id, definition_revision) references scientific_knowledge.definition_revisions
);

create table scientific_knowledge.framework_claims (
    domain_id uuid not null,
    framework_id uuid not null,
    framework_revision integer not null,
    claim_id uuid not null,
    claim_revision integer not null,
    role text not null check (role in ('proposes', 'adopts', 'references', 'alternative')),
    primary key (domain_id, framework_id, framework_revision, claim_id),
    foreign key (domain_id, framework_id, framework_revision) references scientific_knowledge.framework_revisions,
    foreign key (domain_id, claim_id, claim_revision) references scientific_knowledge.claim_revisions
);

-- A participation edge runs from an exact claim revision to an entity. The
-- framework selects which definition of that entity to display in its graph.
create table scientific_knowledge.claim_entities (
    domain_id uuid not null,
    claim_id uuid not null,
    claim_revision integer not null,
    entity_id uuid not null,
    role text not null check (role in ('problem', 'mechanism', 'intervention')),
    primary key (domain_id, claim_id, claim_revision, entity_id),
    foreign key (domain_id, claim_id, claim_revision) references scientific_knowledge.claim_revisions,
    foreign key (domain_id, entity_id) references scientific_knowledge.entities (domain_id, id)
);

-- Supports, challenges, and derives_from are directed. Contradicts is symmetric
-- and stored once, with the lesser UUID first.
create table scientific_knowledge.framework_claim_links (
    domain_id uuid not null,
    framework_id uuid not null,
    framework_revision integer not null,
    from_claim_id uuid not null,
    to_claim_id uuid not null,
    kind text not null check (kind in ('supports', 'challenges', 'contradicts', 'derives_from')),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default now(),
    check (from_claim_id <> to_claim_id),
    check (kind <> 'contradicts' or from_claim_id < to_claim_id),
    primary key (domain_id, framework_id, framework_revision, from_claim_id, to_claim_id, kind),
    foreign key (domain_id, framework_id, framework_revision, from_claim_id) references scientific_knowledge.framework_claims,
    foreign key (domain_id, framework_id, framework_revision, to_claim_id) references scientific_knowledge.framework_claims
);

create function scientific_knowledge.prevent_revision_change()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    raise exception 'Scientific revisions cannot be modified or deleted' using errcode = '23514';
end
$$;

create trigger definition_revisions_are_immutable
before update or delete on scientific_knowledge.definition_revisions
for each row execute function scientific_knowledge.prevent_revision_change();

-- Revisions with component rows are assembled unsealed, then sealed once.
-- The graph API only reads sealed compositions.
create function scientific_knowledge.guard_seal()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if tg_op = 'INSERT' then
        if new.sealed_at is null then
            return new;
        end if;
    elsif tg_op = 'UPDATE' then
        if old.sealed_at is null and new.sealed_at is not null
           and (to_jsonb(new) - 'sealed_at') = (to_jsonb(old) - 'sealed_at') then
            return new;
        end if;
    end if;
    raise exception 'Scientific revisions can only be sealed once' using errcode = '23514';
end
$$;

create trigger claim_revision_seal
before insert or update or delete on scientific_knowledge.claim_revisions
for each row execute function scientific_knowledge.guard_seal();

create trigger framework_revision_seal
before insert or update or delete on scientific_knowledge.framework_revisions
for each row execute function scientific_knowledge.guard_seal();

create function scientific_knowledge.guard_claim_entity()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    parent_sealed_at timestamptz;
begin
    if tg_op <> 'INSERT' then
        raise exception 'Claim participants are append-only' using errcode = '23514';
    end if;
    select sealed_at into parent_sealed_at
    from scientific_knowledge.claim_revisions
    where (domain_id, claim_id, revision) = (new.domain_id, new.claim_id, new.claim_revision)
    for update;
    if parent_sealed_at is not null then
        raise exception 'Claim revision is sealed' using errcode = '23514';
    end if;
    if not exists (
        select 1 from scientific_knowledge.entities
        where (domain_id, id, kind) = (new.domain_id, new.entity_id, new.role)
    ) then
        raise exception 'Claim participant role must match its entity kind' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger claim_entity_guard
before insert or update or delete on scientific_knowledge.claim_entities
for each row execute function scientific_knowledge.guard_claim_entity();

create function scientific_knowledge.guard_framework_component()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    parent_sealed_at timestamptz;
begin
    if tg_op <> 'INSERT' then
        raise exception 'Framework components are append-only' using errcode = '23514';
    end if;
    select sealed_at into parent_sealed_at
    from scientific_knowledge.framework_revisions
    where (domain_id, framework_id, revision) = (new.domain_id, new.framework_id, new.framework_revision)
    for update;
    if parent_sealed_at is not null then
        raise exception 'Framework revision is sealed' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger framework_definition_guard
before insert or update or delete on scientific_knowledge.framework_definitions
for each row execute function scientific_knowledge.guard_framework_component();

create trigger framework_claim_guard
before insert or update or delete on scientific_knowledge.framework_claims
for each row execute function scientific_knowledge.guard_framework_component();

create trigger framework_link_guard
before insert or update or delete on scientific_knowledge.framework_claim_links
for each row execute function scientific_knowledge.guard_framework_component();

create function scientific_knowledge.validate_framework_seal()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if exists (
        select 1
        from scientific_knowledge.framework_claims membership
        join scientific_knowledge.claim_revisions claim
          on (claim.domain_id, claim.claim_id, claim.revision) =
             (membership.domain_id, membership.claim_id, membership.claim_revision)
        where (membership.domain_id, membership.framework_id, membership.framework_revision) =
              (new.domain_id, new.framework_id, new.revision)
          and claim.sealed_at is null
    ) then
        raise exception 'Framework composition requires sealed claim revisions' using errcode = '23514';
    end if;
    if exists (
        select 1
        from scientific_knowledge.framework_claims membership
        join scientific_knowledge.claim_entities participation
          using (domain_id, claim_id, claim_revision)
        left join scientific_knowledge.framework_definitions definition
          using (domain_id, framework_id, framework_revision, entity_id)
        where (membership.domain_id, membership.framework_id, membership.framework_revision) =
              (new.domain_id, new.framework_id, new.revision)
          and definition.entity_id is null
    ) then
        raise exception 'Every claim participant requires a definition in the framework composition' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger validate_framework_seal
before update on scientific_knowledge.framework_revisions
for each row when (old.sealed_at is null and new.sealed_at is not null)
execute function scientific_knowledge.validate_framework_seal();
