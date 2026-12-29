alter table scientific_knowledge.research_findings
    add column evaluation_basis jsonb,
    add column outcome_evaluation_id uuid references scientific_knowledge.intervention_outcome_evaluations,
    add column causal_evaluation_id uuid references scientific_knowledge.causal_intervention_evaluations,
    add column supersedes_id uuid unique references scientific_knowledge.research_findings,
    add column evidence_needed text,
    drop constraint research_findings_evidence_check,
    add constraint research_finding_policy_evidence check (
      jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) <= 500 and
      (jsonb_array_length(evidence) >= 1 or causal_evaluation_id is not null)
    ),
    add constraint research_finding_evaluation_basis check (
      (evaluation_basis is null and outcome_evaluation_id is null and causal_evaluation_id is null
       and supersedes_id is null and evidence_needed is null)
      or (jsonb_typeof(evaluation_basis) is not distinct from 'object' and comparison_id is null
          and num_nonnulls(outcome_evaluation_id, causal_evaluation_id) = 1
          and (evaluation_basis ->> 'id')::uuid is not distinct from coalesce(outcome_evaluation_id, causal_evaluation_id))
    );

alter table scientific_knowledge.research_revision_reviews
    alter column disagreement_id drop not null,
    alter column basis_evaluation_id drop not null,
    add column finding_id uuid references scientific_knowledge.research_findings,
    add constraint research_revision_basis check (
      (disagreement_id is not null and basis_evaluation_id is not null and finding_id is null)
      or (disagreement_id is null and finding_id is not null)
    );

alter table scientific_knowledge.research_revision_candidates
    alter column evaluation_id drop not null,
    add column policy_evaluation_id uuid unique,
    add column policy_evaluation jsonb,
    add unique (review_id, release_id, policy_evaluation_id),
    add constraint research_candidate_evaluation check (
      (evaluation_id is not null and policy_evaluation_id is null and policy_evaluation is null)
      or (evaluation_id is null and policy_evaluation_id is not null
          and jsonb_typeof(policy_evaluation) is not distinct from 'object')
    );

alter table scientific_knowledge.research_revision_decisions
    alter column evaluation_id drop not null,
    add column policy_evaluation_id uuid,
    add foreign key (review_id, candidate_release_id, policy_evaluation_id)
        references scientific_knowledge.research_revision_candidates (review_id, release_id, policy_evaluation_id),
    add constraint research_decision_evaluation check (num_nonnulls(evaluation_id, policy_evaluation_id) = 1);

create index research_revision_finding_idx on scientific_knowledge.research_revision_reviews (finding_id)
where finding_id is not null;
