-- Preserve historical author names and snapshot hashes. Only new writes carry a contributor ID.
alter table scientific_knowledge.research_studies add column contributor_id text;
alter table scientific_knowledge.claim_revisions add column contributor_id text;
alter table scientific_knowledge.releases add column contributor_id text;
