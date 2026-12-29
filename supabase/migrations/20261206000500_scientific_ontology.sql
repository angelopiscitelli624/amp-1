alter table scientific_knowledge.entities
    drop constraint entities_kind_check,
    add constraint entities_kind_check check (kind in (
        'phenomenon', 'problem', 'population', 'unit_of_analysis', 'construct', 'observed_variable',
        'mechanism', 'intervention', 'policy', 'outcome', 'scenario', 'context',
        'evidence_artifact', 'study', 'dataset'
    ));

create trigger entity_identity_is_immutable
before update or delete on scientific_knowledge.entities
for each row execute function scientific_knowledge.prevent_revision_change();

-- Membership pins the source definition and both framework revisions. An
-- external target must already belong to a sealed composition.
create table scientific_knowledge.framework_entity_relationships (
    domain_id uuid not null,
    framework_id uuid not null,
    framework_revision integer not null,
    from_entity_id uuid not null,
    to_domain_id uuid not null,
    to_framework_id uuid not null,
    to_framework_revision integer not null,
    to_entity_id uuid not null,
    kind text not null check (kind in (
        'associated_with', 'subtype_of', 'corresponds_to', 'depends_on',
        'predicts', 'mediates', 'moderates', 'causes'
    )),
    scientific_role text not null check (scientific_role in (
        'conceptual', 'hypothesis', 'model_assumption', 'empirical_finding'
    )),
    status text not null check (status in ('proposed', 'supported', 'contested', 'withdrawn')),
    scope text not null check (length(btrim(scope)) > 0),
    correspondence text check (correspondence in (
        'conceptually_similar', 'partially_overlapping', 'operationally_comparable',
        'structurally_compatible', 'contradictory', 'shared_lineage'
    )),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp(),
    primary key (domain_id, framework_id, framework_revision, from_entity_id,
                 to_domain_id, to_framework_id, to_framework_revision, to_entity_id, kind),
    foreign key (domain_id, framework_id, framework_revision, from_entity_id)
        references scientific_knowledge.framework_definitions,
    foreign key (to_domain_id, to_framework_id, to_framework_revision, to_entity_id)
        references scientific_knowledge.framework_definitions,
    check (to_framework_id <> framework_id or (
        to_domain_id = domain_id and to_framework_revision = framework_revision and from_entity_id <> to_entity_id
    )),
    check ((kind = 'corresponds_to') = (correspondence is not null)),
    check (kind <> 'corresponds_to' or to_framework_id <> framework_id),
    check (kind <> 'causes' or scientific_role <> 'conceptual')
);

create unique index framework_entity_association_pair
    on scientific_knowledge.framework_entity_relationships (
        domain_id, framework_id, framework_revision,
        least(from_entity_id, to_entity_id), greatest(from_entity_id, to_entity_id)
    )
    where kind = 'associated_with' and to_framework_id = framework_id;

create trigger framework_entity_relationship_guard
before insert or update or delete on scientific_knowledge.framework_entity_relationships
for each row execute function scientific_knowledge.guard_framework_component();

create function scientific_knowledge.validate_entity_relationship()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if new.to_framework_id <> new.framework_id and not exists (
        select 1 from scientific_knowledge.framework_revisions
        where (domain_id, framework_id, revision) =
              (new.to_domain_id, new.to_framework_id, new.to_framework_revision)
          and sealed_at is not null
    ) then
        raise exception 'External relationship targets require a sealed framework revision' using errcode = '23514';
    end if;
    if new.kind = 'subtype_of' and (
        select kind from scientific_knowledge.entities where id = new.from_entity_id
    ) <> (
        select kind from scientific_knowledge.entities where id = new.to_entity_id
    ) then
        raise exception 'Taxonomy requires entities of the same semantic kind' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger validate_entity_relationship
before insert on scientific_knowledge.framework_entity_relationships
for each row execute function scientific_knowledge.validate_entity_relationship();
