alter table scientific_knowledge.binary_intervention_comparisons
    add column requested_by_study_id uuid unique references scientific_knowledge.binary_intervention_decisions (study_id),
    add constraint binary_intervention_comparisons_request_is_earlier check (study_id <> requested_by_study_id);
