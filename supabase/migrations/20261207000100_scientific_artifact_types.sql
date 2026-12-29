alter table scientific_knowledge.entities
    drop constraint entities_kind_check,
    add constraint entities_kind_check check (kind in (
        'phenomenon', 'problem', 'population', 'unit_of_analysis', 'construct', 'observed_variable',
        'mechanism', 'intervention', 'policy', 'outcome', 'scenario', 'context',
        'evidence_artifact', 'study', 'dataset', 'hypothesis', 'model', 'scientific_release'
    ));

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
        (array['observed_variable', 'model'], 'specified', array[]::text[]),
        (array['observed_variable'], 'operationalized', array['specified']),
        (array['observed_variable'], 'retired', array['specified', 'operationalized']),
        (array['model'], 'retired', array['specified']),
        (array['mechanism', 'intervention', 'policy', 'evidence_artifact', 'hypothesis'], 'proposed', array[]::text[]),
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
        (array['evidence_artifact'], 'reviewed', array['proposed']),
        (array['evidence_artifact'], 'withdrawn', array['proposed', 'reviewed']),
        (array['study'], 'planned', array[]::text[]),
        (array['study'], 'in_progress', array['planned']),
        (array['study'], 'completed', array['in_progress']),
        (array['study'], 'discontinued', array['planned', 'in_progress']),
        (array['dataset'], 'collected', array[]::text[]),
        (array['dataset'], 'curated', array['collected']),
        (array['dataset'], 'superseded', array['collected', 'curated']),
        (array['scientific_release'], 'published', array[]::text[])
    ) as states(kinds, status, predecessors)
    where entity_kind = any(states.kinds)
$$;

alter table scientific_knowledge.definition_revisions
    add column structural_model_id uuid,
    add column structural_model_revision integer,
    add column binary_model_release_id uuid references scientific_knowledge.releases (id),
    add column scientific_release_id uuid references scientific_knowledge.releases (id),
    add foreign key (domain_id, structural_model_id, structural_model_revision)
        references scientific_knowledge.structural_model_revisions,
    add constraint definition_one_artifact_record check (
        (structural_model_id is null) = (structural_model_revision is null)
        and num_nonnulls(structural_model_id, binary_model_release_id, scientific_release_id) <= 1
    );

create function scientific_knowledge.definition_artifact_record(
    model_id uuid, model_revision integer, binary_release_id uuid, release_id uuid
)
returns jsonb language sql immutable set search_path = pg_catalog as $$
    select case
        when model_id is not null then jsonb_build_object(
            'kind', 'structural_model_revision', 'id', model_id, 'revision', model_revision)
        when binary_release_id is not null then jsonb_build_object('kind', 'released_binary_model', 'id', binary_release_id)
        when release_id is not null then jsonb_build_object('kind', 'scientific_release', 'id', release_id)
    end
$$;

create function scientific_knowledge.validate_definition_artifact()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    entity_kind text;
begin
    select kind into entity_kind
    from scientific_knowledge.entities
    where (domain_id, id) = (new.domain_id, new.entity_id);

    if (entity_kind = 'model') <> (num_nonnulls(new.structural_model_id, new.binary_model_release_id) = 1)
       or (entity_kind = 'scientific_release') <> (new.scientific_release_id is not null) then
        raise exception 'A model requires a model reference and a scientific release requires a release reference. Other kinds cannot link these records.'
            using errcode = '23514', constraint = 'definition_artifact_kind';
    end if;

    if new.binary_model_release_id is not null and not exists (
        select 1 from scientific_knowledge.releases
        where id = new.binary_model_release_id and domain_id = new.domain_id
          and snapshot ?| array['binaryFactorGraph', 'measurement']
    ) then
        raise exception 'The referenced release must contain an executable binary model in this domain.'
            using errcode = '23514', constraint = 'definition_artifact_kind';
    end if;

    if new.scientific_release_id is not null and not exists (
        select 1 from scientific_knowledge.releases
        where id = new.scientific_release_id and domain_id = new.domain_id
    ) then
        raise exception 'The referenced scientific release must belong to this domain.'
            using errcode = '23514', constraint = 'definition_artifact_kind';
    end if;

    if entity_kind in ('model', 'scientific_release') and exists (
        select 1 from scientific_knowledge.definition_revisions as previous
        where (previous.domain_id, previous.entity_id) = (new.domain_id, new.entity_id)
          and (previous.structural_model_id, previous.binary_model_release_id, previous.scientific_release_id)
              is distinct from (new.structural_model_id, new.binary_model_release_id, new.scientific_release_id)
    ) then
        raise exception 'A definition must preserve its entity''s linked artifact identity.'
            using errcode = '23514', constraint = 'definition_artifact_kind';
    end if;
    return new;
end
$$;

create trigger definition_artifact_guard
before insert on scientific_knowledge.definition_revisions
for each row execute function scientific_knowledge.validate_definition_artifact();
