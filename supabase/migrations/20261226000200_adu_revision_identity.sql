create table knowledge_governance.adu_revision_identities (
    id uuid primary key default gen_random_uuid(),
    contributor_id text not null references knowledge_governance.adu_revision_memberships,
    issuer text not null check (issuer like 'https://%'),
    subject text not null check (length(subject) between 1 and 255 and subject = btrim(subject)),
    linked_at timestamptz not null default clock_timestamp(),
    linked_by text not null default session_user check (length(btrim(linked_by)) > 0),
    link_reason text not null check (length(btrim(link_reason)) > 0),
    revoked_at timestamptz,
    revoked_by text,
    revoke_reason text,
    unique (issuer, subject),
    check (num_nonnulls(revoked_at, revoked_by, revoke_reason) in (0, 3)),
    check (revoked_at >= linked_at and length(btrim(revoked_by)) > 0 and length(btrim(revoke_reason)) > 0)
);

create unique index adu_revision_identity_active_contributor
    on knowledge_governance.adu_revision_identities (contributor_id) where revoked_at is null;
create index adu_revision_identity_history on knowledge_governance.adu_revision_identities (contributor_id);

revoke all on knowledge_governance.adu_revision_identities from public;

create function knowledge_governance.revoke_adu_revision_identity()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if old.revoked_at is not null or new.revoked_at is null
        or (new.id, new.contributor_id, new.issuer, new.subject, new.linked_at, new.linked_by, new.link_reason)
            is distinct from (old.id, old.contributor_id, old.issuer, old.subject, old.linked_at, old.linked_by, old.link_reason)
    then
        raise exception 'An ADU identity binding can only be revoked once.' using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger adu_revision_identity_revoke_only
before update on knowledge_governance.adu_revision_identities
for each row execute function knowledge_governance.revoke_adu_revision_identity();

create trigger adu_revision_identity_keep_history
before delete or truncate on knowledge_governance.adu_revision_identities
for each statement execute function scientific_knowledge.prevent_revision_change();

-- Only the server checks the token at the provider and calls this resolver.
create function scientific_knowledge.resolve_adu_revision_identity(provider_issuer text, provider_subject text)
returns table (id text, name text, role text, revision integer, binding_id uuid)
language sql stable security definer set search_path = pg_catalog as $$
    select event.contributor_id, event.display_name, event.role, event.revision, binding.id
    from knowledge_governance.adu_revision_identities binding
    join knowledge_governance.adu_revision_memberships membership using (contributor_id)
    cross join lateral (
        select credential.* from knowledge_governance.contributor_credential_events credential
        where credential.contributor_id = binding.contributor_id
        order by credential.revision desc limit 1
    ) event
    where has_table_privilege(session_user, 'knowledge_governance.contributor_credential_events', 'INSERT')
        and binding.issuer = provider_issuer and binding.subject = provider_subject and binding.revoked_at is null
        and membership.active and event.kind <> 'revoke'
$$;

-- Recheck the binding in the same statements that enforce tenant access.
create or replace function scientific_knowledge.research_revision_actor(hypothesis uuid default null)
returns table (id text, name text, role text, tenant_id uuid)
language sql stable security definer set search_path = pg_catalog as $$
    with scope as (
        select hypothesis is null or exists (
            select 1 from scientific_knowledge.research_hypotheses h
            join scientific_knowledge.research_questions q on q.id = h.question_id
            where h.id = hypothesis and q.slug = 'massachusetts-adu-rent-burden'
        ) as adu,
        nullif(current_setting('amp.revision_identity_binding', true), '')::uuid as binding_id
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
        and case
            when scope.binding_id is not null then scope.adu and membership.active and exists (
                select 1 from knowledge_governance.adu_revision_identities binding
                where binding.id = scope.binding_id and binding.contributor_id = event.contributor_id
                    and binding.revoked_at is null
            )
            when scope.adu then membership.active is distinct from false
                and current_setting('amp.revision_identity_required', true) is distinct from 'on'
                and not exists (
                    select 1 from knowledge_governance.adu_revision_identities binding
                    where binding.contributor_id = event.contributor_id
                )
            else true
        end
        and not exists (
            select 1 from knowledge_governance.contributor_credential_events newer
            where newer.contributor_id = event.contributor_id and newer.revision > event.revision
        )
$$;
