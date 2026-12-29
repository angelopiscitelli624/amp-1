create table scientific_knowledge.research_findings (
    id uuid primary key default gen_random_uuid(),
    study_id uuid not null references scientific_knowledge.research_studies,
    hypothesis_id uuid not null references scientific_knowledge.research_hypotheses,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    direction text not null check (direction in ('consistent', 'inconsistent', 'inconclusive')),
    result text not null check (length(btrim(result)) > 0),
    interpretation text not null check (length(btrim(interpretation)) > 0),
    evidence jsonb not null check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) between 1 and 500),
    comparison_id uuid references scientific_knowledge.structural_intervention_comparisons,
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    unique (study_id, hypothesis_id, slug),
    unique (id, hypothesis_id)
);

create function scientific_knowledge.validate_research_finding()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if not exists (
        select 1 from scientific_knowledge.research_studies as study
        where study.id = new.study_id and new.hypothesis_id = any(study.hypothesis_ids)
          and study.evidence @> new.evidence
    ) or exists (
        select 1 from jsonb_array_elements(new.evidence) as pin
        where jsonb_typeof(pin) <> 'object' or pin ->> 'id' is null or pin ->> 'kind' is null
           or pin - array['id', 'kind'] <> '{}'::jsonb
    ) then
        raise exception 'A finding must use a hypothesis and exact evidence records pinned to its study.'
            using errcode = '23514', constraint = 'research_finding_study_pins';
    end if;

    if new.comparison_id is not null and not exists (
        select 1 from scientific_knowledge.structural_intervention_comparisons as comparison
        where comparison.id = new.comparison_id
          and not exists (
              select 1 from jsonb_array_elements(comparison.snapshot -> 'panel') as period
              cross join lateral jsonb_array_elements(
                  jsonb_build_array(period -> 'treated') || (period -> 'controls')
              ) as observation
              where not new.evidence @> jsonb_build_array(jsonb_build_object(
                  'kind', 'dataset-derived-observation', 'id', observation #>> '{evidence,id}'
              ))
          )
    ) then
        raise exception 'A finding linked to an archived comparison must pin its full evidence panel.'
            using errcode = '23514', constraint = 'research_finding_study_pins';
    end if;
    return new;
end
$$;

create trigger validate_research_finding before insert on scientific_knowledge.research_findings
for each row execute function scientific_knowledge.validate_research_finding();

create table scientific_knowledge.research_disagreements (
    id uuid primary key default gen_random_uuid(),
    hypothesis_id uuid not null,
    first_finding_id uuid not null,
    second_finding_id uuid not null,
    summary text not null check (length(btrim(summary)) > 0),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    foreign key (first_finding_id, hypothesis_id) references scientific_knowledge.research_findings (id, hypothesis_id),
    foreign key (second_finding_id, hypothesis_id) references scientific_knowledge.research_findings (id, hypothesis_id),
    check (first_finding_id < second_finding_id),
    unique (first_finding_id, second_finding_id)
);

create function scientific_knowledge.validate_research_disagreement()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if exists (
        select 1 from scientific_knowledge.research_findings as first
        join scientific_knowledge.research_findings as second on second.study_id = first.study_id
        where first.id = new.first_finding_id and second.id = new.second_finding_id
    ) then
        raise exception 'A disagreement must compare findings from distinct studies.'
            using errcode = '23514', constraint = 'research_disagreement_studies';
    end if;
    return new;
end
$$;

create trigger validate_research_disagreement before insert on scientific_knowledge.research_disagreements
for each row execute function scientific_knowledge.validate_research_disagreement();

create table scientific_knowledge.research_disagreement_explanations (
    id uuid primary key default gen_random_uuid(),
    disagreement_id uuid not null references scientific_knowledge.research_disagreements,
    slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    explanation text not null check (length(btrim(explanation)) > 0),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    unique (disagreement_id, slug)
);

create trigger research_findings_are_immutable
before update or delete or truncate on scientific_knowledge.research_findings
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger research_disagreements_are_immutable
before update or delete or truncate on scientific_knowledge.research_disagreements
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger research_disagreement_explanations_are_immutable
before update or delete or truncate on scientific_knowledge.research_disagreement_explanations
for each statement execute function scientific_knowledge.prevent_revision_change();
