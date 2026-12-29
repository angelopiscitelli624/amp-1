alter table scientific_knowledge.release_activations
    alter column decision_evidence_id drop not null,
    add column intervention_study_id uuid references scientific_knowledge.binary_intervention_decisions (study_id),
    add constraint release_activations_one_decision
        check (num_nonnulls(decision_evidence_id, intervention_study_id) = 1);

create unique index release_activations_intervention_decision_key
on scientific_knowledge.release_activations (intervention_study_id)
where restored_from_id is null;
