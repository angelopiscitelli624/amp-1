create function scientific_knowledge.validate_released_measurement_construct()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    target jsonb := new.snapshot #> '{measurement,constructRef}';
begin
    if not (new.snapshot ? 'measurement') then
        return new;
    end if;

    if jsonb_typeof(target) is distinct from 'object'
       or target ->> 'kind' is distinct from 'construct'
       or (new.snapshot -> 'measurement') ? 'construct'
       or not exists (
           select 1
           from scientific_knowledge.framework_definitions as member
           join scientific_knowledge.entities as entity
             on (entity.domain_id, entity.id) = (member.domain_id, member.entity_id)
           where (member.domain_id, member.framework_id, member.framework_revision) =
                 (new.domain_id, new.framework_id, new.framework_revision)
             and entity.kind = 'construct'
             and member.entity_id::text = target ->> 'entityId'
             and member.definition_id::text = target ->> 'definitionId'
             and to_jsonb(member.definition_revision) = target -> 'revision'
       )
       or not exists (
           select 1 from jsonb_array_elements(new.snapshot -> 'entities') as frozen(entity)
           where entity ->> 'kind' = 'construct'
             and entity ->> 'id' = target ->> 'entityId'
             and entity #>> '{definition,id}' = target ->> 'definitionId'
             and entity #> '{definition,revision}' = target -> 'revision'
       ) then
        raise exception 'The released measurement must pin a typed construct definition in the framework snapshot.'
            using errcode = '23514', constraint = 'release_measurement_construct';
    end if;

    if new.snapshot ? 'structure' and new.snapshot #> '{structure,child}' is distinct from target then
        raise exception 'The directed structure must pin the same typed construct as the measurement.'
            using errcode = '23514', constraint = 'release_measurement_construct';
    end if;
    return new;
end
$$;

-- Existing releases are immutable. The new requirement applies only at publication.
create trigger release_measurement_construct_guard
before insert on scientific_knowledge.releases
for each row execute function scientific_knowledge.validate_released_measurement_construct();
