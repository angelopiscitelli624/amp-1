alter table scientific_knowledge.adu_prospective_forecasts
    rename to intervention_forecast_registrations;

alter table scientific_knowledge.intervention_forecast_registrations
    alter column second_release_id drop not null,
    add column program text not null default 'massachusetts-adu',
    add constraint intervention_forecast_registration_program check (
        (program = 'massachusetts-adu' and second_release_id is not null)
        or (program = 'general' and jsonb_typeof(snapshot -> 'protocol') is not distinct from 'object')
    );

-- Existing implementation and outcome review foreign keys follow the renamed table.
alter trigger adu_prospective_forecasts_are_immutable on scientific_knowledge.intervention_forecast_registrations
    rename to intervention_forecast_registrations_are_immutable;
