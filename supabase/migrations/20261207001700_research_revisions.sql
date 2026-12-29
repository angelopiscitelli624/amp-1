create table scientific_knowledge.research_revision_reviews (
    id uuid primary key default gen_random_uuid(),
    disagreement_id uuid not null references scientific_knowledge.research_disagreements,
    hypothesis_id uuid not null references scientific_knowledge.research_hypotheses,
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    basis_evaluation_id uuid not null references scientific_knowledge.structural_intervention_evaluations,
    parent_release_id uuid not null references scientific_knowledge.releases,
    proposal text not null check (btrim(proposal) <> ''),
    evidence_needed text not null check (btrim(evidence_needed) <> ''),
    author text not null,
    source text not null,
    rationale text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    unique (id, parent_release_id)
);

create table scientific_knowledge.research_revision_candidates (
    review_id uuid primary key references scientific_knowledge.research_revision_reviews,
    release_id uuid not null unique references scientific_knowledge.releases,
    evaluation_id uuid not null unique references scientific_knowledge.structural_intervention_evaluations,
    unique (review_id, release_id, evaluation_id)
);

create table scientific_knowledge.research_revision_decisions (
    review_id uuid primary key,
    parent_release_id uuid not null,
    candidate_release_id uuid not null,
    evaluation_id uuid not null,
    decision text not null check (decision in ('adopt-successor', 'retain-parent')),
    selected_release_id uuid generated always as (
        case when decision = 'adopt-successor' then candidate_release_id else parent_release_id end
    ) stored,
    author text not null,
    source text not null,
    rationale text not null check (btrim(rationale) <> ''),
    recorded_at timestamptz not null default clock_timestamp(),
    foreign key (review_id, parent_release_id) references scientific_knowledge.research_revision_reviews (id, parent_release_id),
    foreign key (review_id, candidate_release_id, evaluation_id)
        references scientific_knowledge.research_revision_candidates (review_id, release_id, evaluation_id),
    unique (review_id, selected_release_id)
);

alter table scientific_knowledge.release_activations
    add column research_review_id uuid,
    add foreign key (research_review_id, release_id)
        references scientific_knowledge.research_revision_decisions (review_id, selected_release_id),
    drop constraint release_activations_one_decision,
    add constraint release_activations_one_decision
        check (num_nonnulls(decision_evidence_id, intervention_study_id, research_review_id) = 1);

create unique index release_activations_research_decision_key
on scientific_knowledge.release_activations (research_review_id)
where restored_from_id is null;

create trigger research_revision_reviews_are_immutable
before update or delete or truncate on scientific_knowledge.research_revision_reviews
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger research_revision_candidates_are_immutable
before update or delete or truncate on scientific_knowledge.research_revision_candidates
for each statement execute function scientific_knowledge.prevent_revision_change();

create trigger research_revision_decisions_are_immutable
before update or delete or truncate on scientific_knowledge.research_revision_decisions
for each statement execute function scientific_knowledge.prevent_revision_change();
