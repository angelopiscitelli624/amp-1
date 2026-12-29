create table knowledge_governance.adu_revision_tenants (
    id uuid primary key default gen_random_uuid()
);

create table knowledge_governance.adu_revision_memberships (
    contributor_id text primary key,
    registration_revision integer generated always as (1) stored,
    tenant_id uuid not null references knowledge_governance.adu_revision_tenants,
    active boolean not null default true,
    foreign key (contributor_id, registration_revision)
        references knowledge_governance.contributor_credential_events (contributor_id, revision)
);

revoke all on knowledge_governance.adu_revision_tenants, knowledge_governance.adu_revision_memberships from public;

alter table scientific_knowledge.research_revision_reviews
    add column tenant_id uuid references knowledge_governance.adu_revision_tenants,
    drop constraint research_revision_reviews_slug_key,
    add constraint research_revision_reviews_slug_key unique nulls not distinct (tenant_id, slug);

-- The trusted server binds an authenticated contributor and credential revision per
-- transaction. A public reader connection cannot assert this context.
create function scientific_knowledge.research_revision_actor(hypothesis uuid default null)
returns table (id text, name text, role text, tenant_id uuid)
language sql stable security definer set search_path = pg_catalog as $$
    with scope as (
        select hypothesis is null or exists (
            select 1 from scientific_knowledge.research_hypotheses h
            join scientific_knowledge.research_questions q on q.id = h.question_id
            where h.id = hypothesis and q.slug = 'massachusetts-adu-rent-burden'
        ) as adu
    )
    select event.contributor_id, event.display_name, event.role,
        case when scope.adu then membership.tenant_id end
    from knowledge_governance.contributor_credential_events event
    cross join scope
    left join knowledge_governance.adu_revision_memberships membership on membership.contributor_id = event.contributor_id
    where has_table_privilege(session_user, 'knowledge_governance.contributor_credential_events', 'INSERT')
        and event.contributor_id = current_setting('amp.revision_contributor', true)
        and event.revision::text = current_setting('amp.revision_credential_revision', true)
        and event.kind <> 'revoke'
        and (not scope.adu or membership.active is distinct from false)
        and not exists (
            select 1 from knowledge_governance.contributor_credential_events newer
            where newer.contributor_id = event.contributor_id and newer.revision > event.revision
        )
$$;

alter table scientific_knowledge.research_revision_reviews enable row level security;
alter table scientific_knowledge.research_revision_reviews force row level security;
alter table scientific_knowledge.research_revision_candidates enable row level security;
alter table scientific_knowledge.research_revision_candidates force row level security;
alter table scientific_knowledge.research_revision_decisions enable row level security;
alter table scientific_knowledge.research_revision_decisions force row level security;

create policy research_revision_review_read on scientific_knowledge.research_revision_reviews for select using (
    tenant_id is null
    or tenant_id = (select actor.tenant_id from scientific_knowledge.research_revision_actor() actor)
    or exists (select 1 from scientific_knowledge.research_revision_candidates candidate where candidate.review_id = id)
);

create policy research_revision_review_insert on scientific_knowledge.research_revision_reviews for insert with check (
    exists (
        select 1 from scientific_knowledge.research_revision_actor(hypothesis_id) actor
        where research_revision_reviews.tenant_id is not distinct from actor.tenant_id
            and research_revision_reviews.contributor_id = actor.id and research_revision_reviews.author = actor.name
            and actor.role in ('contributor', 'administrator')
    )
);

create policy research_revision_candidate_read on scientific_knowledge.research_revision_candidates for select using (true);
create policy research_revision_candidate_insert on scientific_knowledge.research_revision_candidates for insert with check (
    exists (
        select 1 from scientific_knowledge.research_revision_reviews review
        cross join lateral scientific_knowledge.research_revision_actor(review.hypothesis_id) actor
        where review.id = research_revision_candidates.review_id and review.tenant_id is not distinct from actor.tenant_id
            and research_revision_candidates.contributor_id = actor.id and authorization_role = actor.role
            and actor.role in ('publisher', 'administrator')
    )
);

create policy research_revision_decision_read on scientific_knowledge.research_revision_decisions for select using (true);
create policy research_revision_decision_insert on scientific_knowledge.research_revision_decisions for insert with check (
    exists (
        select 1 from scientific_knowledge.research_revision_reviews review
        cross join lateral scientific_knowledge.research_revision_actor(review.hypothesis_id) actor
        where review.id = research_revision_decisions.review_id and review.tenant_id is not distinct from actor.tenant_id
            and research_revision_decisions.contributor_id = actor.id and research_revision_decisions.author = actor.name
            and authorization_role = actor.role and actor.role in ('reviewer', 'administrator')
    )
);
