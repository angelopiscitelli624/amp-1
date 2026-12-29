alter table scientific_knowledge.framework_claims
    add column source_domain_id uuid,
    add column source_framework_id uuid,
    add column source_framework_revision integer,
    add column claim_domain_id uuid generated always as (coalesce(source_domain_id, domain_id)) stored,
    drop constraint framework_claims_domain_id_claim_id_claim_revision_fkey,
    add foreign key (claim_domain_id, claim_id, claim_revision)
        references scientific_knowledge.claim_revisions (domain_id, claim_id, revision),
    add foreign key (source_domain_id, source_framework_id, source_framework_revision, claim_id)
        references scientific_knowledge.framework_claims (domain_id, framework_id, framework_revision, claim_id),
    add constraint framework_claim_source check (
        num_nonnulls(source_domain_id, source_framework_id, source_framework_revision) = 0 or (
            num_nonnulls(source_domain_id, source_framework_id, source_framework_revision) = 3
            and source_domain_id <> domain_id and role in ('references', 'alternative')
        )
    );

create function scientific_knowledge.validate_framework_claim_source()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if new.source_domain_id is not null and not exists (
        select 1 from scientific_knowledge.framework_claims as source
        join scientific_knowledge.framework_revisions as framework
          on (framework.domain_id, framework.framework_id, framework.revision) =
             (source.domain_id, source.framework_id, source.framework_revision)
        where (source.domain_id, source.framework_id, source.framework_revision, source.claim_id, source.claim_revision) =
              (new.source_domain_id, new.source_framework_id, new.source_framework_revision, new.claim_id, new.claim_revision)
          and source.source_domain_id is null and framework.sealed_at is not null
    ) then
        raise exception 'An external claim requires its exact revision in a sealed framework in its source domain.'
            using errcode = '23514', constraint = 'framework_claim_source';
    end if;
    return new;
end
$$;

create trigger validate_framework_claim_source
before insert on scientific_knowledge.framework_claims
for each row execute function scientific_knowledge.validate_framework_claim_source();

create or replace function scientific_knowledge.validate_framework_seal()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if exists (
        select 1
        from scientific_knowledge.framework_claims membership
        join scientific_knowledge.claim_revisions claim
          on (claim.domain_id, claim.claim_id, claim.revision) =
             (membership.claim_domain_id, membership.claim_id, membership.claim_revision)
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
          and membership.source_domain_id is null and definition.entity_id is null
    ) then
        raise exception 'Every local claim participant requires a definition in the framework composition' using errcode = '23514';
    end if;
    return new;
end
$$;

create table scientific_knowledge.framework_claim_contexts (
    domain_id uuid not null,
    framework_id uuid not null,
    framework_revision integer not null,
    claim_id uuid not null,
    entity_id uuid not null,
    role text not null check (role in ('applies_to', 'tested_by', 'supported_by', 'challenged_by', 'expresses', 'modeled_by')),
    scope text not null check (length(btrim(scope)) > 0),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    primary key (domain_id, framework_id, framework_revision, claim_id, entity_id, role),
    foreign key (domain_id, framework_id, framework_revision, claim_id) references scientific_knowledge.framework_claims,
    foreign key (domain_id, framework_id, framework_revision, entity_id) references scientific_knowledge.framework_definitions
);

create trigger framework_claim_context_guard
before insert or update or delete on scientific_knowledge.framework_claim_contexts
for each row execute function scientific_knowledge.guard_framework_component();

create function scientific_knowledge.validate_framework_claim_context()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    entity_kind text;
begin
    select kind into entity_kind from scientific_knowledge.entities
    where (domain_id, id) = (new.domain_id, new.entity_id);
    if not (case new.role
        when 'applies_to' then entity_kind in ('population', 'context', 'scenario')
        when 'tested_by' then entity_kind = 'study'
        when 'supported_by' then entity_kind = 'evidence_artifact'
        when 'challenged_by' then entity_kind = 'evidence_artifact'
        when 'expresses' then entity_kind = 'hypothesis'
        when 'modeled_by' then entity_kind = 'model'
        else false
    end) then
        raise exception 'The claim context role does not match the selected entity kind.'
            using errcode = '23514', constraint = 'framework_claim_context_kind';
    end if;
    return new;
end
$$;

create trigger validate_framework_claim_context
before insert on scientific_knowledge.framework_claim_contexts
for each row execute function scientific_knowledge.validate_framework_claim_context();
