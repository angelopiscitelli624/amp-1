alter table scientific_knowledge.domains
    add column author text,
    add column source text,
    add column rationale text,
    add column created_at timestamptz,
    add constraint domain_provenance_complete
        check (num_nonnulls(author, source, rationale, created_at) in (0, 4));

create index definition_revision_history
    on scientific_knowledge.definition_revisions (domain_id, definition_id, revision desc);
