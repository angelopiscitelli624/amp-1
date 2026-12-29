alter table scientific_knowledge.measurement_model_revisions
    drop constraint measurement_model_revisions_specification_check,
    add constraint measurement_model_revisions_specification_check check ((
        specification ->> 'kind' in ('linear-gaussian', 'ordinal-probit')
        and specification -> 'version' = '1'::jsonb
        and jsonb_typeof(specification -> 'channel') = 'object'
    ) is true);

create or replace function scientific_knowledge.validate_release_measurement_models()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if new.snapshot ? 'ordinalMeasurement' and (
        jsonb_typeof(new.snapshot -> 'ordinalMeasurement') <> 'object'
        or not (new.snapshot -> 'ordinalMeasurement' ? 'measurementModel')
        or not (new.snapshot ? 'structuralModel')
        or new.snapshot ?| array['gaussianMeasurement', 'gaussianMeasurements', 'composition']
    ) then
        raise exception 'An ordinal release requires one pinned ordinal channel.' using errcode = '23514';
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
for each row when (jsonb_typeof(new.snapshot -> 'gaussianMeasurements') = 'array' or new.snapshot ? 'ordinalMeasurement')
execute function scientific_knowledge.validate_release_measurement_models();
