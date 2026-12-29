alter table scientific_knowledge.held_out_comparisons
    drop constraint held_out_comparisons_snapshot_version_check,
    add constraint held_out_comparisons_snapshot_version_check check (
        snapshot #>> '{inputs,kind}' is not distinct from 'held-out-predictive-comparison'
        and (
            snapshot #> '{inputs,version}' is not distinct from '1'::jsonb
            or snapshot #> '{inputs,version}' is not distinct from '2'::jsonb
            or (
                snapshot #> '{inputs,version}' is not distinct from '3'::jsonb
                and jsonb_typeof(snapshot #> '{inputs,protocol,matchedCount}') is not distinct from 'object'
            )
        )
    );
