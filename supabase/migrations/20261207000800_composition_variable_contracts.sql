create or replace function scientific_knowledge.validate_released_composition()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    manifest jsonb := new.snapshot -> 'composition';
    component_count integer;
    pinned_domains integer;
    mapping jsonb;
    declared jsonb;
    source_contract jsonb;
    target_contract jsonb;
    source_unit text;
    target_unit text;
    conversion_scale numeric;
begin
    if manifest is null then
        return new;
    end if;
    if manifest -> 'version' is distinct from '2'::jsonb
       or jsonb_typeof(manifest -> 'components') is distinct from 'array'
       or jsonb_typeof(manifest -> 'mappings') is distinct from 'array'
       or manifest #> '{validation,version}' is distinct from '2'::jsonb
       or new.snapshot ?| array['structuralModel', 'binaryFactorGraph', 'measurement', 'structure',
                                'structuralEvidence', 'gaussianMeasurement', 'gaussianMeasurements'] then
        raise exception 'A new composed release requires a validated version 2 manifest as its model.'
            using errcode = '23514', constraint = 'release_composition_contract';
    end if;

    component_count := jsonb_array_length(manifest -> 'components');
    select count(distinct constituent.domain_id) into pinned_domains
    from jsonb_array_elements(manifest -> 'components') as component(entry)
    join scientific_knowledge.releases as constituent
      on constituent.id = (entry #>> '{release,id}')::uuid
     and constituent.snapshot_sha256 = entry #>> '{release,snapshotSha256}'
     and constituent.snapshot ? 'structuralModel'
     and constituent.snapshot_format = 1;
    if component_count not between 2 and 8 or pinned_domains <> component_count
       or jsonb_array_length(manifest -> 'mappings') not between 1 and 64 then
        raise exception 'A composition requires exact pinned structural releases from distinct domains and explicit mappings.'
            using errcode = '23514', constraint = 'release_composition_contract';
    end if;

    for mapping in select value from jsonb_array_elements(manifest -> 'mappings')
    loop
        declared := mapping -> 'compatibility';
        select
            max(contract::text) filter (where side = 'source')::jsonb,
            max(contract::text) filter (where side = 'target')::jsonb
        into source_contract, target_contract
        from (
            select endpoint.side, equation.value -> 'contract' as contract
            from (values ('source'), ('target')) as endpoint(side)
            join jsonb_array_elements(manifest -> 'components') as component(entry)
              on entry #>> '{release,id}' = mapping #>> array[endpoint.side, 'releaseId']
             and (entry -> 'variableIds') ? (mapping #>> array[endpoint.side, 'entityId'])
            join scientific_knowledge.releases as constituent on constituent.id = (entry #>> '{release,id}')::uuid
            join lateral jsonb_array_elements(constituent.snapshot #> '{structuralModel,specification,equations}') as equation(value)
              on equation.value #>> '{variable,entityId}' = mapping #>> array[endpoint.side, 'entityId']
        ) as contracts;

        source_unit := source_contract ->> 'unit';
        target_unit := target_contract ->> 'unit';
        if source_contract is null or target_contract is null
           or source_unit is null or source_unit not in ('percent', 'fraction', 'index', 'count', 'usd')
           or target_unit is null or target_unit not in ('percent', 'fraction', 'index', 'count', 'usd')
           or source_unit is distinct from declared ->> 'sourceUnit'
           or target_unit is distinct from declared ->> 'targetUnit'
           or jsonb_typeof(declared -> 'population') is distinct from 'object'
           or source_contract -> 'population' is distinct from declared -> 'population'
           or target_contract -> 'population' is distinct from declared -> 'population'
           or jsonb_typeof(declared -> 'geography') is distinct from 'object'
           or source_contract -> 'geography' is distinct from declared -> 'geography'
           or target_contract -> 'geography' is distinct from declared -> 'geography'
           or declared ->> 'temporalResolution' is null
           or declared ->> 'temporalResolution' not in ('annual', 'quarterly', 'monthly', 'weekly', 'daily')
           or source_contract -> 'temporalResolution' is distinct from declared -> 'temporalResolution'
           or target_contract -> 'temporalResolution' is distinct from declared -> 'temporalResolution'
           or declared ->> 'unitMapping' is null or declared ->> 'unitMapping' not in ('conversion', 'affine') then
            raise exception 'The mapping must match the frozen units, population, geography, and temporal resolution of both variables.'
                using errcode = '23514', constraint = 'release_composition_contract';
        end if;

        if declared ->> 'unitMapping' = 'conversion' then
            conversion_scale := case
                when source_unit = target_unit then 1
                when source_unit = 'percent' and target_unit = 'fraction' then 0.01
                when source_unit = 'fraction' and target_unit = 'percent' then 100
            end;
            if conversion_scale is null or (mapping #> '{transformation,scale}') is distinct from to_jsonb(conversion_scale)
               or mapping #> '{transformation,offset}' is distinct from '0'::jsonb
               or mapping #> '{transformation,noiseVariance}' is distinct from '0'::jsonb then
                raise exception 'An exact unit conversion requires compatible dimensions, canonical scale, and zero offset and noise.'
                    using errcode = '23514', constraint = 'release_composition_contract';
            end if;
        end if;
    end loop;
    return new;
end
$$;
