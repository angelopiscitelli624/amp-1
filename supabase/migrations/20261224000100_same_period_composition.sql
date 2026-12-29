create or replace function scientific_knowledge.validate_released_composition()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    manifest jsonb := new.snapshot -> 'composition';
    manifest_version jsonb := manifest -> 'version';
    component_count integer;
    pinned_domains integer;
    mapping jsonb;
    declared jsonb;
    source_contract jsonb;
    target_contract jsonb;
    source_unit text;
    target_unit text;
    conversion_scale numeric;
    scope_axis text;
    bridge_key text;
    bridge jsonb;
    scope_changes boolean;
begin
    if manifest is null then
        return new;
    end if;
    if manifest_version is null or manifest_version not in ('2'::jsonb, '3'::jsonb, '4'::jsonb)
       or jsonb_typeof(manifest -> 'components') is distinct from 'array'
       or jsonb_typeof(manifest -> 'mappings') is distinct from 'array'
       or manifest #> '{validation,version}' is distinct from manifest_version
       or new.snapshot ?| array['structuralModel', 'binaryFactorGraph', 'measurement', 'structure',
                                'structuralEvidence', 'gaussianMeasurement', 'gaussianMeasurements'] then
        raise exception 'A new composed release requires a validated version 2, 3 or 4 manifest as its model.'
            using errcode = '23514', constraint = 'release_composition_contract';
    end if;

    component_count := jsonb_array_length(manifest -> 'components');
    select count(distinct constituent.domain_id) into pinned_domains
    from jsonb_array_elements(manifest -> 'components') as component(entry)
    join scientific_knowledge.releases as constituent
      on constituent.id = (entry #>> '{release,id}')::uuid
     and constituent.snapshot_sha256 = entry #>> '{release,snapshotSha256}'
     and constituent.snapshot ? 'structuralModel'
     and constituent.snapshot_format = 1
     and (manifest_version <> '4'::jsonb or (
         constituent.snapshot #>> '{structuralModel,specification,kind}' = 'linear-gaussian'
         and constituent.snapshot #> '{structuralModel,specification,timeIndexed}' = 'true'::jsonb
         and constituent.snapshot #> '{structuralModel,specification,populationIndexed}' is distinct from 'true'::jsonb));
    if component_count not between 2 and 8 or pinned_domains <> component_count
       or jsonb_array_length(manifest -> 'mappings') not between 1 and 64 then
        raise exception 'A composition requires exact pinned structural releases from distinct domains and explicit mappings.'
            using errcode = '23514', constraint = 'release_composition_contract';
    end if;

    for mapping in select value from jsonb_array_elements(manifest -> 'mappings')
    loop
        if manifest_version = '4'::jsonb and (
            jsonb_typeof(mapping #> '{source,referencePeriod}') is distinct from 'object'
            or mapping #> '{source,referencePeriod}' is distinct from mapping #> '{target,referencePeriod}'
            or mapping ?| array['calibration', 'coefficientUncertainty']) then
            raise exception 'Indexed mappings require explicit same-period endpoints and period-specific parameters.'
                using errcode = '23514', constraint = 'release_composition_contract';
        end if;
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
             and case when manifest_version = '4'::jsonb then
                 (entry -> 'variables') @> jsonb_build_array((mapping -> endpoint.side) - 'releaseId')
                 else (entry -> 'variableIds') ? (mapping #>> array[endpoint.side, 'entityId']) end
            join scientific_knowledge.releases as constituent on constituent.id = (entry #>> '{release,id}')::uuid
            join lateral jsonb_array_elements(constituent.snapshot #> '{structuralModel,specification,equations}') as equation(value)
              on equation.value #>> '{variable,entityId}' = mapping #>> array[endpoint.side, 'entityId']
             and (manifest_version <> '4'::jsonb or equation.value -> 'referencePeriod' = mapping #> array[endpoint.side, 'referencePeriod'])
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
           or declared ->> 'unitMapping' is null or declared ->> 'unitMapping' not in ('conversion', 'affine') then
            raise exception 'The mapping must match the frozen units and population of both variables.'
                using errcode = '23514', constraint = 'release_composition_contract';
        end if;

        if manifest_version in ('2'::jsonb, '4'::jsonb) then
            if declared ?| array['sourceScope', 'targetScope', 'geographyMapping', 'temporalMapping']
               or jsonb_typeof(declared -> 'geography') is distinct from 'object'
               or source_contract -> 'geography' is distinct from declared -> 'geography'
               or target_contract -> 'geography' is distinct from declared -> 'geography'
               or declared ->> 'temporalResolution' is null
               or declared ->> 'temporalResolution' not in ('annual', 'quarterly', 'monthly', 'weekly', 'daily')
               or source_contract -> 'temporalResolution' is distinct from declared -> 'temporalResolution'
               or target_contract -> 'temporalResolution' is distinct from declared -> 'temporalResolution' then
                raise exception 'A shared-scope mapping must use the same frozen geography and temporal resolution.'
                    using errcode = '23514', constraint = 'release_composition_contract';
            end if;
        else
            if declared ?| array['geography', 'temporalResolution']
               or declared -> 'sourceScope' is distinct from (source_contract - array['unit', 'population'])
               or declared -> 'targetScope' is distinct from (target_contract - array['unit', 'population']) then
                raise exception 'Each mapping endpoint scope must match the selected variable contract.'
                    using errcode = '23514', constraint = 'release_composition_contract';
            end if;
            if jsonb_typeof(mapping #> '{transformation,scale}') is distinct from 'number'
               or jsonb_typeof(mapping #> '{transformation,offset}') is distinct from 'number'
               or jsonb_typeof(mapping #> '{transformation,noiseVariance}') is distinct from 'number'
               or mapping #> '{transformation,scale}' = '0'::jsonb
               or mapping #> '{transformation,noiseVariance}' < '0'::jsonb then
                raise exception 'A mapping requires nonzero scale and nonnegative noise variance.'
                    using errcode = '23514', constraint = 'release_composition_contract';
            end if;
            for scope_axis, bridge_key in values ('geography', 'geographyMapping'), ('temporalResolution', 'temporalMapping')
            loop
                scope_changes := (source_contract -> scope_axis) is distinct from (target_contract -> scope_axis);
                bridge := declared -> bridge_key;
                if (not scope_changes and bridge is not null)
                   or (scope_changes and (
                       declared ->> 'unitMapping' <> 'affine'
                       or jsonb_typeof(bridge) is distinct from 'object'
                       or (bridge - array['source', 'rationale']) is distinct from '{}'::jsonb
                       or jsonb_typeof(bridge -> 'source') is distinct from 'string'
                       or jsonb_typeof(bridge -> 'rationale') is distinct from 'string'
                       or bridge ->> 'source' !~ '[^[:space:]]'
                       or bridge ->> 'rationale' !~ '[^[:space:]]'
                       or length(bridge ->> 'source') > 2000
                       or length(bridge ->> 'rationale') > 8000)) then
                    raise exception 'Each changed scope requires a sourced affine mapping and rationale.'
                        using errcode = '23514', constraint = 'release_composition_contract';
                end if;
            end loop;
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
