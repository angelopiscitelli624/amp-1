create table scientific_knowledge.causal_panel_protocols (
    id uuid primary key default gen_random_uuid(),
    slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    case_slug text not null check (case_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    evidence_kind text not null check (evidence_kind in ('observed', 'fixture')),
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    author text not null,
    source text not null,
    rationale text not null,
    created_at timestamptz not null default clock_timestamp()
);

create trigger causal_panel_protocols_are_immutable
before update or delete or truncate on scientific_knowledge.causal_panel_protocols
for each statement execute function scientific_knowledge.prevent_revision_change();

alter table scientific_knowledge.causal_intervention_evaluations
    alter column replay_id drop not null,
    add column panel_protocol_id uuid references scientific_knowledge.causal_panel_protocols,
    add column supersedes_id uuid unique references scientific_knowledge.causal_intervention_evaluations,
    add constraint causal_evaluation_basis check (
        (replay_id is not null and panel_protocol_id is null and supersedes_id is null
            and snapshot ->> 'version' is not distinct from '1')
        or (replay_id is null and panel_protocol_id is not null
            and snapshot ->> 'version' is not distinct from '2')
    ),
    add constraint causal_evaluation_no_self_revision check (id <> supersedes_id);

create index causal_evaluation_panel_protocol_idx
on scientific_knowledge.causal_intervention_evaluations (panel_protocol_id);

