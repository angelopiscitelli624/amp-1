alter table scientific_knowledge.research_revision_candidates
    add column authorization_role text check (authorization_role in ('publisher', 'administrator'));

alter table scientific_knowledge.research_revision_decisions
    add column authorization_role text check (authorization_role in ('reviewer', 'administrator'));

-- Historical records keep their original authors. Require an authenticated
-- authorization on future inserts without rewriting those records.
create function scientific_knowledge.require_revision_authorization()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
    if new.authorization_role is null or nullif(btrim(new.contributor_id), '') is null then
        raise exception 'Scientific revision actions require a recorded contributor and authorization role.'
            using errcode = '23514';
    end if;
    return new;
end
$$;

create trigger research_candidate_requires_authorization
before insert on scientific_knowledge.research_revision_candidates
for each row execute function scientific_knowledge.require_revision_authorization();

create trigger research_decision_requires_authorization
before insert on scientific_knowledge.research_revision_decisions
for each row execute function scientific_knowledge.require_revision_authorization();
