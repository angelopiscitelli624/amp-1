alter table scientific_knowledge.held_out_comparisons
    add unique (id, numerator_release_id, denominator_release_id);

alter table scientific_knowledge.research_findings
    add column holdout_comparison_id uuid references scientific_knowledge.held_out_comparisons,
    drop constraint research_finding_evaluation_basis,
    add constraint research_finding_evaluation_basis check (
      (evaluation_basis is null and num_nonnulls(outcome_evaluation_id, causal_evaluation_id, holdout_comparison_id) = 0
       and supersedes_id is null and evidence_needed is null)
      or (jsonb_typeof(evaluation_basis) is not distinct from 'object' and comparison_id is null
          and num_nonnulls(outcome_evaluation_id, causal_evaluation_id, holdout_comparison_id) = 1
          and (evaluation_basis ->> 'id')::uuid is not distinct from
              coalesce(outcome_evaluation_id, causal_evaluation_id, holdout_comparison_id)
          and (holdout_comparison_id is null or (
              evaluation_basis ->> 'kind' is not distinct from 'held-out-comparison' and supersedes_id is null)))
    );

create index research_findings_holdout_idx on scientific_knowledge.research_findings (holdout_comparison_id)
    where holdout_comparison_id is not null;

alter table scientific_knowledge.research_revision_decisions
    add column holdout_comparison_id uuid,
    drop constraint research_revision_decisions_decision_check,
    drop constraint research_decision_evaluation,
    add constraint research_decision_evaluation check (
      num_nonnulls(evaluation_id, policy_evaluation_id, holdout_comparison_id) = 1
      and ((holdout_comparison_id is not null and decision = 'request-more-evidence')
        or (holdout_comparison_id is null and decision in ('adopt-successor', 'retain-parent')))
    ),
    add foreign key (holdout_comparison_id, candidate_release_id, parent_release_id)
        references scientific_knowledge.held_out_comparisons (id, numerator_release_id, denominator_release_id);
