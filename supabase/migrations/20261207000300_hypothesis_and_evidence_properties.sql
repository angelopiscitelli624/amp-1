alter table scientific_knowledge.definition_revisions
    add column hypothesis jsonb,
    add column hypothesis_target_entity_id uuid
        generated always as ((hypothesis #>> '{target,entityId}')::uuid) stored,
    add column hypothesis_target_definition_id uuid
        generated always as ((hypothesis #>> '{target,definitionId}')::uuid) stored,
    add column hypothesis_target_revision integer
        generated always as ((hypothesis #>> '{target,revision}')::integer) stored,
    add foreign key (domain_id, hypothesis_target_entity_id, hypothesis_target_definition_id, hypothesis_target_revision)
        references scientific_knowledge.definition_revisions (domain_id, entity_id, definition_id, revision),
    add column evidence_details jsonb,
    add column dataset_evidence_id uuid references scientific_knowledge.dataset_evidence (id),
    drop constraint definition_one_evidence_record,
    add constraint definition_one_evidence_record
        check (num_nonnulls(observation_evidence_id, measurement_observation_id, dataset_evidence_id) <= 1),
    add constraint definition_hypothesis_properties check (hypothesis is null or (
        jsonb_typeof(hypothesis) = 'object'
        and hypothesis - array['prediction', 'target', 'falsificationCriterion'] = '{}'::jsonb
        and jsonb_typeof(hypothesis -> 'prediction') = 'string'
        and length(btrim(hypothesis ->> 'prediction')) between 1 and 8000
        and jsonb_typeof(hypothesis -> 'falsificationCriterion') = 'string'
        and length(btrim(hypothesis ->> 'falsificationCriterion')) between 1 and 8000
        and jsonb_typeof(hypothesis -> 'target') = 'object'
        and (hypothesis -> 'target') - array['kind', 'entityId', 'definitionId', 'revision'] = '{}'::jsonb
        and hypothesis #>> '{target,kind}' in ('observed_variable', 'outcome')
        and jsonb_typeof(hypothesis #> '{target,entityId}') = 'string'
        and jsonb_typeof(hypothesis #> '{target,definitionId}') = 'string'
        and jsonb_typeof(hypothesis #> '{target,revision}') = 'number'
        and hypothesis_target_revision > 0
    ) is true),
    add constraint definition_evidence_details check (evidence_details is null or (
        jsonb_typeof(evidence_details) = 'object'
        and evidence_details - array['scope', 'limitations'] = '{}'::jsonb
        and jsonb_typeof(evidence_details -> 'scope') = 'string'
        and length(btrim(evidence_details ->> 'scope')) between 1 and 8000
        and jsonb_typeof(evidence_details -> 'limitations') = 'string'
        and length(btrim(evidence_details ->> 'limitations')) between 1 and 8000
    ) is true);

create function scientific_knowledge.definition_evidence_record(observation_id uuid, measurement_id uuid, dataset_id uuid)
returns jsonb language sql immutable set search_path = pg_catalog as $$
    select case
        when observation_id is not null then jsonb_build_object('kind', 'observation_evidence', 'id', observation_id)
        when measurement_id is not null then jsonb_build_object('kind', 'binary_measurement_observation', 'id', measurement_id)
        when dataset_id is not null then jsonb_build_object('kind', 'dataset-derived-observation', 'id', dataset_id)
    end
$$;

create or replace function scientific_knowledge.validate_definition_lifecycle()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    entity_kind text;
    prior_status text;
    had_hypothesis boolean;
    initial_status text;
begin
    select kind into entity_kind
    from scientific_knowledge.entities
    where (domain_id, id) = (new.domain_id, new.entity_id);

    select scientific_status, hypothesis is not null into prior_status, had_hypothesis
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

    if entity_kind = 'hypothesis' and new.hypothesis is null and (new.revision = 1 or had_hypothesis) then
        raise exception 'A hypothesis requires a prediction, a measured target, and a falsification criterion.'
            using errcode = '23514', constraint = 'definition_hypothesis_properties';
    end if;
    if new.hypothesis is not null and (entity_kind <> 'hypothesis' or not exists (
        select 1 from scientific_knowledge.entities
        where domain_id = new.domain_id and id::text = new.hypothesis #>> '{target,entityId}'
          and kind = new.hypothesis #>> '{target,kind}'
    )) then
        raise exception 'Hypothesis properties require a hypothesis and a correctly typed target in its domain.'
            using errcode = '23514', constraint = 'definition_hypothesis_properties';
    end if;

    if entity_kind <> 'evidence_artifact' and
       num_nonnulls(new.observation_evidence_id, new.measurement_observation_id, new.dataset_evidence_id, new.evidence_details) > 0 then
        raise exception 'Evidence details and records may only be assigned to evidence artifacts.'
            using errcode = '23514', constraint = 'definition_evidence_artifact';
    end if;
    if entity_kind = 'evidence_artifact' and new.scientific_status = 'reviewed' and
       num_nonnulls(new.observation_evidence_id, new.measurement_observation_id, new.dataset_evidence_id) = 0 then
        raise exception 'A reviewed evidence artifact requires a linked evidence record.'
            using errcode = '23514', constraint = 'definition_evidence_artifact';
    end if;
    if new.dataset_evidence_id is not null and not exists (
        select 1 from scientific_knowledge.dataset_evidence where (id, domain_id) = (new.dataset_evidence_id, new.domain_id)
    ) then
        raise exception 'The dataset-derived observation must exist in the evidence artifact''s domain.'
            using errcode = '23514', constraint = 'definition_evidence_artifact';
    end if;
    return new;
end
$$;
