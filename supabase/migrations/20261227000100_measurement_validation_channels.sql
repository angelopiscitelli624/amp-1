-- The release-local snapshot pointer distinguishes channels that share an observation entity.
create unique index measurement_validations_release_channel_use_version_key
    on scientific_knowledge.measurement_validation_revisions
        (release_id, observation_entity_id, (coalesce(snapshot #>> '{measurement,source,snapshotPointer}', '')), use_slug, version);

alter table scientific_knowledge.measurement_validation_revisions
    drop constraint measurement_validation_revisi_release_id_observation_entity_key;
