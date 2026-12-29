alter table scientific_knowledge.release_activations
    add column id uuid not null default gen_random_uuid(),
    drop constraint release_activations_pkey,
    add constraint release_activations_pkey primary key (id),
    add column restored_from_id uuid references scientific_knowledge.release_activations (id),
    add column restore_source text,
    add column restore_rationale text,
    add constraint release_activations_restore_provenance check (
        (restored_from_id is null and restore_source is null and restore_rationale is null)
        or (restored_from_id is not null and restored_from_id <> id
            and restore_source is not null and btrim(restore_source) <> ''
            and restore_rationale is not null and btrim(restore_rationale) <> '')
    );

create unique index release_activations_applied_decision_key
on scientific_knowledge.release_activations (decision_evidence_id)
where restored_from_id is null;
