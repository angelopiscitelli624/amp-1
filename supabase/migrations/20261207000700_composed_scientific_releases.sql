create function scientific_knowledge.validate_released_composition()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    manifest jsonb := new.snapshot -> 'composition';
    component_count integer;
    pinned_domains integer;
begin
    if manifest is null then
        return new;
    end if;
    if manifest -> 'version' is distinct from '1'::jsonb
       or jsonb_typeof(manifest -> 'components') is distinct from 'array'
       or jsonb_typeof(manifest -> 'mappings') is distinct from 'array'
       or manifest #> '{validation,version}' is distinct from '1'::jsonb
       or new.snapshot ?| array['structuralModel', 'binaryFactorGraph', 'measurement', 'structure',
                                'structuralEvidence', 'gaussianMeasurement', 'gaussianMeasurements'] then
        raise exception 'A composed release requires a validated version 1 manifest as its model.' using errcode = '23514';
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
            using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger release_composition_guard
before insert on scientific_knowledge.releases
for each row execute function scientific_knowledge.validate_released_composition();
