create table scientific_knowledge.adu_deliberation_comments (
    id uuid primary key,
    parent_id uuid references scientific_knowledge.adu_deliberation_comments,
    display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
    body text not null check (char_length(btrim(body)) between 1 and 4000),
    citations jsonb not null check ((jsonb_typeof(citations) = 'array' and jsonb_array_length(citations) between 1 and 12) is true),
    posted_at timestamptz not null default clock_timestamp(),
    check (parent_id is distinct from id)
);

create index adu_deliberation_newest
    on scientific_knowledge.adu_deliberation_comments (posted_at desc, id desc);
