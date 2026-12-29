alter table scientific_knowledge.measurement_model_revisions
    drop constraint measurement_model_revisions_specification_check,
    add constraint measurement_model_revisions_specification_check check ((
        specification ->> 'kind' in ('linear-gaussian', 'ordinal-probit', 'direct-count')
        and specification -> 'version' = '1'::jsonb
        and jsonb_typeof(specification -> 'channel') = 'object'
    ) is true);

create function scientific_knowledge.validate_poisson_release()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    model jsonb := new.snapshot -> 'poissonModel';
begin
    if new.snapshot ?| array['composition', 'structuralModel', 'structuralEvidence', 'binaryFactorGraph', 'structure',
            'measurement', 'gaussianMeasurement', 'gaussianMeasurements', 'ordinalMeasurement', 'ordinalMeasurements']
       or (model ->> 'kind' = 'poisson-log-linear' and model -> 'version' = '1'::jsonb
           and jsonb_typeof(model -> 'rows') = 'array') is not true then
        raise exception 'A Poisson release requires one supported model and a frozen evidence split.' using errcode = '23514';
    end if;
    if not exists (
        select 1 from scientific_knowledge.measurement_model_revisions as revision
        where revision.domain_id = new.domain_id
          and revision.specification ->> 'kind' = 'direct-count'
          and model #> '{measurement,measurementModel}' = jsonb_build_object(
              'id', revision.model_id, 'revision', revision.revision, 'specificationVersion', revision.specification -> 'version')
          and (model -> 'measurement') - 'measurementModel' = revision.specification -> 'channel'
    ) then
        raise exception 'Poisson releases must match a pinned direct-count revision.' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger release_poisson_model_matches
before insert on scientific_knowledge.releases
for each row when (new.snapshot ? 'poissonModel') execute function scientific_knowledge.validate_poisson_release();
