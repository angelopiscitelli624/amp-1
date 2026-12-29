create or replace function scientific_knowledge.validate_release_measurement_models()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    ordinal_count integer;
    gaussian_count integer := 0;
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
            or new.snapshot ?| array['gaussianMeasurement', 'composition'] then
            raise exception 'An ordinal release requires a structural model and pinned ordinal channels.' using errcode = '23514';
        end if;
        ordinal_count := jsonb_array_length(new.snapshot -> 'ordinalMeasurements');
        if new.snapshot ? 'gaussianMeasurements' then
            if jsonb_typeof(new.snapshot -> 'gaussianMeasurements') <> 'array' then
                raise exception 'Mixed releases require pinned Gaussian channels.' using errcode = '23514';
            end if;
            gaussian_count := jsonb_array_length(new.snapshot -> 'gaussianMeasurements');
            if gaussian_count = 0 or exists (
                select 1 from jsonb_array_elements(new.snapshot -> 'gaussianMeasurements') as channels(channel)
                where not (channel ? 'measurementModel')
            ) then
                raise exception 'Mixed releases require pinned Gaussian channels.' using errcode = '23514';
            end if;
        end if;
        if ordinal_count = 0 or ordinal_count + gaussian_count not between 2 and 64 then
            raise exception 'A release requires 2 to 64 pinned measurement channels.' using errcode = '23514';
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
