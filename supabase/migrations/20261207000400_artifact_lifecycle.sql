create or replace function scientific_knowledge.definition_lifecycle(entity_kind text)
returns table (status text, predecessors text[])
language sql immutable set search_path = pg_catalog as $$
    select states.status, states.predecessors
    from (values
        (array['problem', 'phenomenon'], 'identified', array[]::text[]),
        (array['problem'], 'under_investigation', array['identified']),
        (array['problem'], 'resolved', array['under_investigation']),
        (array['phenomenon'], 'documented', array['identified']),
        (array['population', 'unit_of_analysis', 'scenario', 'context', 'outcome'], 'defined', array[]::text[]),
        (array['population', 'unit_of_analysis', 'scenario', 'context'], 'retired', array['defined']),
        (array['outcome'], 'observed', array['defined']),
        (array['outcome'], 'retired', array['defined', 'observed']),
        (array['construct'], 'candidate', array[]::text[]),
        (array['construct'], 'proposed', array['candidate']),
        (array['construct'], 'operationalized', array['proposed']),
        (array['construct'], 'empirically_supported', array['operationalized']),
        (array['construct'], 'validated', array['empirically_supported']),
        (array['construct'], 'released', array['validated']),
        (array['construct'], 'deprecated', array[
            'candidate', 'proposed', 'operationalized', 'empirically_supported', 'validated', 'released'
        ]),
        (array['observed_variable'], 'specified', array[]::text[]),
        (array['observed_variable'], 'operationalized', array['specified']),
        (array['observed_variable'], 'retired', array['specified', 'operationalized']),
        (array['model'], 'specified', array[]::text[]),
        (array['mechanism', 'intervention', 'policy'], 'proposed', array[]::text[]),
        (array['evidence_artifact', 'hypothesis'], 'proposed', array[]::text[]),
        (array['mechanism'], 'supported', array['proposed', 'contested']),
        (array['mechanism'], 'contested', array['proposed', 'supported']),
        (array['mechanism'], 'withdrawn', array['proposed', 'supported', 'contested']),
        (array['intervention'], 'implemented', array['proposed']),
        (array['intervention'], 'evaluated', array['implemented', 'discontinued']),
        (array['intervention'], 'discontinued', array['implemented', 'evaluated']),
        (array['intervention', 'hypothesis'], 'withdrawn', array['proposed']),
        (array['policy'], 'enacted', array['proposed']),
        (array['policy'], 'repealed', array['enacted']),
        (array['policy'], 'withdrawn', array['proposed']),
        (array['evidence_artifact'], 'reviewed', array['proposed', 'in_revision']),
        (array['evidence_artifact'], 'withdrawn', array['proposed', 'reviewed']),
        (array['study'], 'planned', array[]::text[]),
        (array['study'], 'in_progress', array['planned']),
        (array['study'], 'completed', array['in_progress']),
        (array['study'], 'discontinued', array['planned', 'in_progress']),
        (array['dataset'], 'collected', array[]::text[]),
        (array['dataset'], 'curated', array['collected']),
        (array['dataset'], 'superseded', array['collected', 'curated']),
        (array['hypothesis'], 'validated', array['proposed', 'in_revision']),
        (array['evidence_artifact'], 'validated', array['reviewed']),
        (array['model'], 'validated', array['specified', 'in_revision']),
        (array['hypothesis', 'evidence_artifact', 'model'], 'in_revision', array['validated', 'sealed']),
        (array['hypothesis', 'evidence_artifact', 'model'], 'sealed', array['validated']),
        (array['hypothesis'], 'retired', array['proposed', 'validated', 'sealed', 'in_revision']),
        (array['evidence_artifact'], 'retired', array['proposed', 'reviewed', 'validated', 'sealed', 'in_revision']),
        (array['model'], 'retired', array['specified', 'validated', 'sealed', 'in_revision']),
        (array['scientific_release'], 'published', array[]::text[]),
        (array['scientific_release'], 'retired', array['published'])
    ) as states(kinds, status, predecessors)
    where entity_kind = any(states.kinds)
$$;

create function scientific_knowledge.validate_artifact_transition()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    entity_kind text;
    previous scientific_knowledge.definition_revisions%rowtype;
    revision_metadata text[] := array['revision', 'scientific_status', 'author', 'source', 'rationale', 'created_at'];
begin
    select kind into entity_kind
    from scientific_knowledge.entities
    where (domain_id, id) = (new.domain_id, new.entity_id);
    if entity_kind not in ('hypothesis', 'evidence_artifact', 'model', 'scientific_release') then
        return new;
    end if;

    if new.scientific_status = 'validated' then
        if entity_kind = 'hypothesis' and new.hypothesis is null then
            raise exception 'Validation requires a measurable prediction and falsification criterion.'
                using errcode = '23514', constraint = 'artifact_validation';
        end if;
        if entity_kind = 'evidence_artifact' and (
            new.evidence_details is null or
            num_nonnulls(new.observation_evidence_id, new.measurement_observation_id, new.dataset_evidence_id) = 0
        ) then
            raise exception 'Evidence validation requires a linked record, scope, and limitations.'
                using errcode = '23514', constraint = 'artifact_validation';
        end if;
    end if;

    if new.scientific_status in ('validated', 'sealed', 'retired') then
        select * into previous from scientific_knowledge.definition_revisions
        where (domain_id, entity_id, definition_id, revision) =
              (new.domain_id, new.entity_id, new.definition_id, new.revision - 1);
        if found and (new.scientific_status in ('sealed', 'retired') or previous.scientific_status = new.scientific_status)
           and (to_jsonb(new) - revision_metadata) <> (to_jsonb(previous) - revision_metadata) then
            raise exception 'This lifecycle transition must preserve artifact content. Request revision before changing validated or sealed content.'
                using errcode = '23514', constraint = 'artifact_content_locked';
        end if;
    end if;

    if new.scientific_status = 'retired' then
        perform pg_advisory_xact_lock(hashtextextended('artifact-retirement:' || new.definition_id, 0));
    end if;
    return new;
end
$$;

create trigger artifact_transition_guard
after insert on scientific_knowledge.definition_revisions
for each row execute function scientific_knowledge.validate_artifact_transition();

create function scientific_knowledge.artifact_adoptions(selected_domain uuid, selected_framework uuid, selected_revision integer)
returns table (definition_id uuid, label text)
language sql stable set search_path = pg_catalog as $$
    select member.definition_id, definition.label
    from scientific_knowledge.framework_definitions as member
    join scientific_knowledge.entities as entity
      on (entity.domain_id, entity.id) = (member.domain_id, member.entity_id)
    join scientific_knowledge.definition_revisions as definition
      on (definition.domain_id, definition.entity_id, definition.definition_id, definition.revision) =
         (member.domain_id, member.entity_id, member.definition_id, member.definition_revision)
    where (member.domain_id, member.framework_id, member.framework_revision) = (selected_domain, selected_framework, selected_revision)
      and member.role = 'adopts'
      and entity.kind in ('hypothesis', 'evidence_artifact', 'model', 'scientific_release')
$$;

create function scientific_knowledge.retired_artifact_adoptions(selected_domain uuid, selected_framework uuid, selected_revision integer)
returns table (label text)
language sql stable set search_path = pg_catalog as $$
    select adoption.label
    from scientific_knowledge.artifact_adoptions(selected_domain, selected_framework, selected_revision) as adoption
    where exists (
        select 1 from scientific_knowledge.definition_revisions
        where domain_id = selected_domain and definition_id = adoption.definition_id and scientific_status = 'retired'
    )
    order by adoption.label, adoption.definition_id
$$;

create function scientific_knowledge.guard_artifact_adoptions()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    adopted_id uuid;
    retired_label text;
    selected_revision integer;
begin
    if tg_table_name = 'framework_revisions' then
        selected_revision := new.revision;
    else
        selected_revision := new.framework_revision;
    end if;

    for adopted_id in
        select definition_id from scientific_knowledge.artifact_adoptions(new.domain_id, new.framework_id, selected_revision)
        order by definition_id
    loop
        perform pg_advisory_xact_lock(hashtextextended('artifact-retirement:' || adopted_id, 0));
    end loop;

    select label into retired_label
    from scientific_knowledge.retired_artifact_adoptions(new.domain_id, new.framework_id, selected_revision)
    limit 1;
    if found then
        raise exception 'Retired artifact "%" can only be included as a reference.', retired_label
            using errcode = '23514', constraint = 'artifact_retirement_adoption';
    end if;
    return new;
end
$$;

create trigger framework_artifact_adoption_guard
before update on scientific_knowledge.framework_revisions
for each row when (old.sealed_at is null and new.sealed_at is not null)
execute function scientific_knowledge.guard_artifact_adoptions();

create trigger release_artifact_adoption_guard
before insert on scientific_knowledge.releases
for each row execute function scientific_knowledge.guard_artifact_adoptions();
