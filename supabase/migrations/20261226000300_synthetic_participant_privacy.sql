create schema participant_privacy;
revoke all on schema participant_privacy from public;

create table participant_privacy.synthetic_records (
    contributor_id text primary key,
    registration_revision integer generated always as (1) stored,
    purpose text not null check (purpose = 'synthetic-participant-privacy-v1'),
    notice_version smallint not null check (notice_version = 1),
    consented_at timestamptz not null,
    expires_at timestamptz not null check (expires_at = consented_at + interval '168 hours'),
    rating smallint check (rating between 1 and 5),
    recorded_at timestamptz,
    check ((rating is null) = (recorded_at is null)),
    check (recorded_at >= consented_at and recorded_at < expires_at),
    foreign key (contributor_id, registration_revision)
        references knowledge_governance.contributor_credential_events (contributor_id, revision)
);

create index synthetic_participant_expiry on participant_privacy.synthetic_records (expires_at, contributor_id);
revoke all on participant_privacy.synthetic_records from public;

-- The trusted application writer invokes this operation after bearer authentication.
-- The reader and writer have no privileges on the underlying participant table.
create function knowledge_governance.synthetic_participant_action(
    principal_id text, principal_revision integer, requested_purpose text, action text,
    accepted_notice integer, agreed boolean, score integer
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
    actor_role text;
    current_record participant_privacy.synthetic_records%rowtype;
    at_time timestamptz;
    affected_count integer;
begin
    -- Serialize self-service actions, including consent for a currently absent record.
    perform pg_advisory_xact_lock(hashtextextended(principal_id, 8103));
    select credential.role into actor_role
    from knowledge_governance.contributor_credential_events credential
    where credential.contributor_id = principal_id and credential.revision = principal_revision and credential.kind <> 'revoke'
        and not exists (
            select 1 from knowledge_governance.contributor_credential_events newer
            where newer.contributor_id = principal_id and newer.revision > principal_revision
        );
    if actor_role is null then
        return jsonb_build_object('outcome', 'unauthorized');
    end if;
    if requested_purpose is distinct from 'synthetic-participant-privacy-v1' then
        return jsonb_build_object('outcome', 'purpose-mismatch');
    end if;

    if action = 'purge' then
        if actor_role <> 'administrator' then
            return jsonb_build_object('outcome', 'forbidden');
        end if;
        with expired as (
            select contributor_id from participant_privacy.synthetic_records
            where expires_at <= statement_timestamp()
            order by expires_at, contributor_id
            limit 100 for update skip locked
        )
        delete from participant_privacy.synthetic_records r using expired
        where r.contributor_id = expired.contributor_id;
        get diagnostics affected_count = row_count;
        return jsonb_build_object('outcome', 'ok', 'result', jsonb_build_object('purged', affected_count));
    end if;

    at_time := clock_timestamp();
    case action
    when 'consent' then
        if accepted_notice is distinct from 1 or agreed is distinct from true then
            return jsonb_build_object('outcome', 'invalid-consent');
        end if;
        insert into participant_privacy.synthetic_records as r (contributor_id, purpose, notice_version, consented_at, expires_at)
        values (principal_id, requested_purpose, accepted_notice, at_time, at_time + interval '168 hours')
        on conflict (contributor_id) do update set
            consented_at = excluded.consented_at, expires_at = excluded.expires_at, rating = null, recorded_at = null
        where r.expires_at <= at_time;
        select * into current_record from participant_privacy.synthetic_records where contributor_id = principal_id;
    when 'record' then
        if score is null or score not between 1 and 5 then
            return jsonb_build_object('outcome', 'invalid-rating');
        end if;
        update participant_privacy.synthetic_records
        set rating = score, recorded_at = at_time
        where contributor_id = principal_id and expires_at > at_time
        returning * into current_record;
        if not found then
            return jsonb_build_object('outcome', 'consent-required');
        end if;
    when 'read', 'export' then
        select * into current_record from participant_privacy.synthetic_records
        where contributor_id = principal_id and expires_at > at_time;
        if not found then
            return jsonb_build_object('outcome', 'not-found');
        end if;
    when 'withdraw', 'delete' then
        delete from participant_privacy.synthetic_records where contributor_id = principal_id;
        return jsonb_build_object('outcome', 'ok', 'result', jsonb_build_object('erased', true));
    else
        return jsonb_build_object('outcome', 'invalid-action');
    end case;

    return jsonb_build_object('outcome', 'ok', 'result', jsonb_build_object(
        'formatVersion', 1, 'purpose', current_record.purpose, 'noticeVersion', current_record.notice_version,
        'consentedAt', current_record.consented_at, 'expiresAt', current_record.expires_at,
        'record', case when current_record.rating is not null then
            jsonb_build_object('rating', current_record.rating, 'recordedAt', current_record.recorded_at)
        end
    ));
end
$$;

revoke all on function knowledge_governance.synthetic_participant_action(text, integer, text, text, integer, boolean, integer) from public;
