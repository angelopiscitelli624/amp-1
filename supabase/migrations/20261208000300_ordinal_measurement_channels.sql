create or replace function scientific_knowledge.validate_release_measurement_models()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if new.snapshot ? 'ordinalMeasurement' and (
        jsonb_typeof(new.snapshot -> 'ordinalMeasurement') <> 'object'
        or not (new.snapshot -> 'ordinalMeasurement' ? 'measurementModel')
        or not (new.snapshot ? 'structuralModel')
        or new.snapshot ?| array['gaussianMeasurement', 'gaussianMeasurements', 'ordinalMeasurements', 'composition']
    ) then
        raise exception 'An ordinal release requires one pinned ordinal channel.' using errcode = '23514';
    end if;

    if new.snapshot ? 'ordinalMeasurements' then
        if jsonb_typeof(new.snapshot -> 'ordinalMeasurements') <> 'array'
            or not (new.snapshot ? 'structuralModel')
            or new.snapshot ?| array['gaussianMeasurement', 'gaussianMeasurements', 'composition'] then
            raise exception 'An ordinal release requires a structural model and pinned ordinal channels.' using errcode = '23514';
        end if;
        if jsonb_array_length(new.snapshot -> 'ordinalMeasurements') not between 2 and 64 then
            raise exception 'An ordinal release requires 2 to 64 pinned ordinal channels.' using errcode = '23514';
        end if;
    end if;

    if exists (
        select 1
        from (
            select channel, 'linear-gaussian' as kind
            from jsonb_array_elements(coalesce(new.snapshot -> 'gaussianMeasurements', '[]'::jsonb)) as channels(channel)
            where channel ? 'measurementModel'
            union all
            select new.snapshot -> 'ordinalMeasurement', 'ordinal-probit'
            where new.snapshot ? 'ordinalMeasurement'
            union all
            select channel, 'ordinal-probit'
            from jsonb_array_elements(coalesce(new.snapshot -> 'ordinalMeasurements', '[]'::jsonb)) as channels(channel)
        ) as channels
        where not exists (
            select 1 from scientific_knowledge.measurement_model_revisions as model
            where model.domain_id = new.domain_id
              and model.specification ->> 'kind' = channels.kind
              and (channel -> 'measurementModel') = jsonb_build_object(
                  'id', model.model_id, 'revision', model.revision, 'specificationVersion', model.specification -> 'version')
              and (channel - 'measurementModel') = model.specification -> 'channel'
        )
    ) then
        raise exception 'Release measurements must match the pinned measurement model revisions.' using errcode = '23514';
    end if;
    return new;
end
$$;

drop trigger release_measurement_models_match on scientific_knowledge.releases;
create trigger release_measurement_models_match
before insert on scientific_knowledge.releases
for each row when (jsonb_typeof(new.snapshot -> 'gaussianMeasurements') = 'array'
    or new.snapshot ?| array['ordinalMeasurement', 'ordinalMeasurements'])
execute function scientific_knowledge.validate_release_measurement_models();
