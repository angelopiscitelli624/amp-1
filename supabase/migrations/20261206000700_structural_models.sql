create table scientific_knowledge.structural_models (
    id uuid primary key default gen_random_uuid(),
    domain_id uuid not null references scientific_knowledge.domains,
    unique (domain_id, id)
);

create table scientific_knowledge.structural_model_revisions (
    domain_id uuid not null,
    model_id uuid not null,
    revision integer not null check (revision > 0),
    previous_revision integer generated always as (nullif(revision - 1, 0)) stored,
    framework_id uuid not null,
    framework_revision integer not null,
    label text not null check (length(btrim(label)) > 0),
    specification jsonb not null check ((
        specification ->> 'kind' = 'linear-gaussian'
        and jsonb_typeof(specification -> 'equations') = 'array'
        and jsonb_typeof(specification -> 'assumptions') = 'string'
    ) is true),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    primary key (domain_id, model_id, revision),
    unique (model_id, revision),
    foreign key (domain_id, model_id) references scientific_knowledge.structural_models (domain_id, id),
    foreign key (domain_id, model_id, previous_revision) references scientific_knowledge.structural_model_revisions,
    foreign key (domain_id, framework_id, framework_revision) references scientific_knowledge.framework_revisions
);

create trigger structural_models_are_immutable
before update or delete or truncate on scientific_knowledge.structural_models
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger structural_model_revisions_are_immutable
before update or delete or truncate on scientific_knowledge.structural_model_revisions
for each statement execute function scientific_knowledge.prevent_revision_change();

alter table scientific_knowledge.releases
    add column structural_model_id uuid
        generated always as ((snapshot #>> '{structuralModel,id}')::uuid) stored,
    add column structural_model_revision integer
        generated always as ((snapshot #>> '{structuralModel,revision}')::integer) stored,
    add foreign key (domain_id, structural_model_id, structural_model_revision)
        references scientific_knowledge.structural_model_revisions,
    add constraint structural_release_pins_model check ((
        not (snapshot ? 'structuralModel') or (
            structural_model_id is not null and structural_model_revision is not null
            and snapshot #>> '{structuralModel,specification,kind}' = 'linear-gaussian'
            and not (snapshot ?| array['measurement', 'structure', 'binaryFactorGraph'])
        )
    ) is true);
