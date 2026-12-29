-- Keep the original guard for all existing Gaussian manifest versions.
drop trigger release_composition_guard on scientific_knowledge.releases;
create trigger release_composition_guard before insert on scientific_knowledge.releases
for each row when ((new.snapshot #> '{composition,version}') is distinct from '5'::jsonb)
execute function scientific_knowledge.validate_released_composition();

create function scientific_knowledge.validate_gaussian_poisson_composition()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
    m jsonb := new.snapshot -> 'composition';
begin
    if new.snapshot ?| array['structuralModel','poissonModel','binaryFactorGraph','measurement','structure',
                             'structuralEvidence','gaussianMeasurements','gaussianMeasurement','ordinalMeasurements','ordinalMeasurement']
       or not exists (
        select 1 from scientific_knowledge.releases g
        join scientific_knowledge.releases p on p.domain_id <> g.domain_id
        cross join lateral jsonb_array_elements(g.snapshot #> '{structuralModel,specification,equations}') with ordinality as eq(e,n)
        cross join lateral jsonb_array_elements(p.snapshot #> '{poissonModel,rows}') with ordinality as r(v,n)
        where g.id = (m #>> '{source,release,id}')::uuid and p.id = (m #>> '{target,release,id}')::uuid
          and g.snapshot_sha256 = m #>> '{source,release,snapshotSha256}' and p.snapshot_sha256 = m #>> '{target,release,snapshotSha256}'
          and g.snapshot_format = 1 and p.snapshot_format = 1
          and g.snapshot #>> '{structuralModel,specification,kind}' = 'linear-gaussian'
          and g.snapshot #> '{structuralModel,specification,timeIndexed}' = 'true'::jsonb
          and g.snapshot #> '{structuralModel,specification,populationIndexed}' is distinct from 'true'::jsonb
          and p.snapshot #>> '{poissonModel,kind}' = 'poisson-log-linear' and p.snapshot #> '{poissonModel,version}' = '1'::jsonb
          and m ->> 'prediction' = 'full-gaussian-extrapolation-v1' and m ->> 'dependence' = 'conditionally-independent'
          and m #>> '{mapping,kind}' = 'identity' and m #>> '{mapping,semanticCorrespondence}' ~ '[^[:space:]]'
          and m ->> 'assumptions' ~ '[^[:space:]]'
          and e #>> '{variable,entityId}' = m #>> '{source,entityId}' and e -> 'referencePeriod' = m #> '{source,referencePeriod}'
          and p.snapshot #>> '{poissonModel,covariate,target,entityId}' = m #>> '{target,entityId}'
          and m #>> '{target,role}' = 'covariate' and v ->> 'role' = 'holdout' and v #>> '{count,id}' = m #>> '{target,countEvidenceId}'
          and e #>> '{contract,unit}' = m #>> '{mapping,unit}' and p.snapshot #>> '{poissonModel,covariate,unit}' = m #>> '{mapping,unit}'
          and ((e -> 'contract') - 'unit') || jsonb_build_object('referencePeriod', e -> 'referencePeriod') = v #> '{covariate,observation,coverage}'
          and m #> '{validation,version}' = '5'::jsonb
          and m #>> '{validation,sourceEquation}' = '/structuralModel/specification/equations/' || (eq.n - 1)::text
          and m #>> '{validation,targetRow}' = '/poissonModel/rows/' || (r.n - 1)::text
          and m #>> '{validation,exposureEvidenceId}' = v #>> '{exposure,id}'
          and m #>> '{validation,covariateEvidenceId}' = v #>> '{covariate,id}'
    ) then
        raise exception 'Invalid pinned Gaussian-to-Poisson prediction contract.'
            using errcode = '23514', constraint = 'release_composition_contract';
    end if;
    return new;
end
$$;

create trigger release_gaussian_poisson_guard before insert on scientific_knowledge.releases
for each row when (new.snapshot #> '{composition,version}' = '5'::jsonb)
execute function scientific_knowledge.validate_gaussian_poisson_composition();
