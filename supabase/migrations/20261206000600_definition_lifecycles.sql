alter table scientific_knowledge.definition_revisions
    add column scientific_status text,
    add column observation_evidence_id uuid references scientific_knowledge.observation_evidence,
    add column measurement_observation_id uuid references scientific_knowledge.binary_measurement_observations,
    add constraint definition_one_evidence_record
        check (num_nonnulls(observation_evidence_id, measurement_observation_id) <= 1);

-- An empty predecessor list identifies the first state for a definition.
create function scientific_knowledge.definition_lifecycle(entity_kind text)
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
        (array['mechanism', 'intervention', 'policy', 'evidence_artifact'], 'proposed', array[]::text[]),
        (array['mechanism'], 'supported', array['proposed', 'contested']),
        (array['mechanism'], 'contested', array['proposed', 'supported']),
        (array['mechanism'], 'withdrawn', array['proposed', 'supported', 'contested']),
        (array['intervention'], 'implemented', array['proposed']),
        (array['intervention'], 'evaluated', array['implemented', 'discontinued']),
        (array['intervention'], 'discontinued', array['implemented', 'evaluated']),
        (array['intervention'], 'withdrawn', array['proposed']),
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
        (array['dataset'], 'superseded', array['collected', 'curated'])
    ) as states(kinds, status, predecessors)
    where entity_kind = any(states.kinds)
$$;

create function scientific_knowledge.validate_definition_lifecycle()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    entity_kind text;
    prior_status text;
    initial_status text;
begin
    select kind into entity_kind
    from scientific_knowledge.entities
    where (domain_id, id) = (new.domain_id, new.entity_id);

    select scientific_status into prior_status
    from scientific_knowledge.definition_revisions
    where (domain_id, entity_id, definition_id, revision) =
          (new.domain_id, new.entity_id, new.definition_id, new.revision - 1);
    if new.revision > 1 and not found then
        raise exception 'A definition revision requires the preceding revision.'
            using errcode = '23514', constraint = 'definition_scientific_status';
    end if;

    select status into initial_status from scientific_knowledge.definition_lifecycle(entity_kind)
    where cardinality(predecessors) = 0;
    new.scientific_status := coalesce(new.scientific_status, prior_status, initial_status);

    if not exists (
        select 1 from scientific_knowledge.definition_lifecycle(entity_kind) as lifecycle
        where lifecycle.status = new.scientific_status
          and (lifecycle.status = coalesce(prior_status, initial_status)
               or prior_status = any(lifecycle.predecessors))
    ) then
        raise exception 'Scientific status is invalid for this entity kind or prior definition revision.'
            using errcode = '23514', constraint = 'definition_scientific_status';
    end if;

    if entity_kind <> 'evidence_artifact' and
       num_nonnulls(new.observation_evidence_id, new.measurement_observation_id) > 0 then
        raise exception 'Evidence records may only be linked to evidence artifacts.'
            using errcode = '23514', constraint = 'definition_evidence_artifact';
    end if;
    if entity_kind = 'evidence_artifact' and new.scientific_status = 'reviewed' and
       num_nonnulls(new.observation_evidence_id, new.measurement_observation_id) = 0 then
        raise exception 'A reviewed evidence artifact requires a linked evidence record.'
            using errcode = '23514', constraint = 'definition_evidence_artifact';
    end if;
    return new;
end
$$;

create trigger definition_lifecycle_guard
before insert on scientific_knowledge.definition_revisions
for each row execute function scientific_knowledge.validate_definition_lifecycle();
