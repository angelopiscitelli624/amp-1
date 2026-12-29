alter table scientific_knowledge.adu_implementation_reports
    rename to intervention_implementation_reports;

alter table scientific_knowledge.intervention_implementation_reports
    add column supersedes_id uuid,
    add unique (forecast_id, id),
    add unique (forecast_id, supersedes_id),
    add foreign key (forecast_id, supersedes_id)
        references scientific_knowledge.intervention_implementation_reports (forecast_id, id),
    add check (supersedes_id <> id),
    add check (supersedes_id is null or snapshot ->> 'version' is not distinct from '1');

alter trigger adu_implementation_reports_are_immutable on scientific_knowledge.intervention_implementation_reports
    rename to intervention_implementation_reports_are_immutable;
