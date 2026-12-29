alter table scientific_knowledge.binary_measurement_follow_ups
    add column model_prior_release_id uuid,
    add column model_prior_probability double precision,
    add column model_prior_rationale text,
    add constraint binary_follow_up_model_prior_check check (
        num_nonnulls(model_prior_release_id, model_prior_probability, model_prior_rationale) = 0
        or (
            num_nonnulls(model_prior_release_id, model_prior_probability, model_prior_rationale) = 3
            and model_prior_release_id in (numerator_release_id, denominator_release_id)
            and model_prior_probability > 0 and model_prior_probability < 1
            and length(btrim(model_prior_rationale)) between 1 and 2000
        )
    );
