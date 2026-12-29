alter table scientific_knowledge.framework_definitions
    add column source_domain_id uuid,
    add column source_framework_id uuid,
    add column source_framework_revision integer,
    add column entity_domain_id uuid generated always as (coalesce(source_domain_id, domain_id)) stored,
    drop constraint framework_definitions_domain_id_entity_id_definition_id_de_fkey,
    add foreign key (entity_domain_id, entity_id, definition_id, definition_revision)
        references scientific_knowledge.definition_revisions (domain_id, entity_id, definition_id, revision),
    add foreign key (source_domain_id, source_framework_id, source_framework_revision, entity_id)
        references scientific_knowledge.framework_definitions (domain_id, framework_id, framework_revision, entity_id),
    add constraint framework_definition_source check (
        num_nonnulls(source_domain_id, source_framework_id, source_framework_revision) = 0 or (
            num_nonnulls(source_domain_id, source_framework_id, source_framework_revision) = 3
            and source_domain_id <> domain_id and role = 'references'
        )
    );

create function scientific_knowledge.validate_framework_definition_source()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if new.source_domain_id is not null and not exists (
        select 1 from scientific_knowledge.framework_definitions as source
        join scientific_knowledge.framework_revisions as framework
          on (framework.domain_id, framework.framework_id, framework.revision) =
             (source.domain_id, source.framework_id, source.framework_revision)
        where (source.domain_id, source.framework_id, source.framework_revision, source.entity_id,
               source.definition_id, source.definition_revision) =
              (new.source_domain_id, new.source_framework_id, new.source_framework_revision, new.entity_id,
               new.definition_id, new.definition_revision)
          and source.source_domain_id is null and framework.sealed_at is not null
    ) then
        raise exception 'An external entity requires its exact definition in a sealed framework in its owning domain.'
            using errcode = '23514', constraint = 'framework_definition_source';
    end if;
    return new;
end
$$;

create trigger validate_framework_definition_source
before insert on scientific_knowledge.framework_definitions
for each row execute function scientific_knowledge.validate_framework_definition_source();

create function scientific_knowledge.framework_source_reference(source_domain uuid, source_framework uuid, source_revision integer)
returns jsonb language sql stable strict set search_path = pg_catalog as $$
    select jsonb_build_object(
        'domainId', domain.id, 'frameworkId', framework.id, 'revision', source_revision,
        'domainSlug', domain.slug, 'frameworkSlug', framework.slug
    )
    from scientific_knowledge.domains as domain
    join scientific_knowledge.frameworks as framework on framework.domain_id = domain.id
    where (domain.id, framework.id) = (source_domain, source_framework)
$$;

create or replace function scientific_knowledge.validate_framework_claim_context()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    entity_kind text;
begin
    select entity.kind into entity_kind
    from scientific_knowledge.framework_definitions as member
    join scientific_knowledge.entities as entity
      on (entity.domain_id, entity.id) = (member.entity_domain_id, member.entity_id)
    where (member.domain_id, member.framework_id, member.framework_revision, member.entity_id) =
          (new.domain_id, new.framework_id, new.framework_revision, new.entity_id);
    if not coalesce((case new.role
        when 'applies_to' then entity_kind in ('population', 'context', 'scenario')
        when 'tested_by' then entity_kind = 'study'
        when 'supported_by' then entity_kind = 'evidence_artifact'
        when 'challenged_by' then entity_kind = 'evidence_artifact'
        when 'expresses' then entity_kind = 'hypothesis'
        when 'modeled_by' then entity_kind = 'model'
        else false
    end), false) then
        raise exception 'The claim context role does not match the selected entity kind.'
            using errcode = '23514', constraint = 'framework_claim_context_kind';
    end if;
    return new;
end
$$;
