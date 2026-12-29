-- Existing records keep their original authors and have no verified contributor ID.
alter table scientific_knowledge.adu_deliberation_comments add column contributor_id text;
alter table scientific_knowledge.research_findings add column contributor_id text;
alter table scientific_knowledge.research_disagreements add column contributor_id text;
alter table scientific_knowledge.research_disagreement_explanations add column contributor_id text;
alter table scientific_knowledge.research_revision_reviews add column contributor_id text;
alter table scientific_knowledge.research_revision_candidates add column contributor_id text;
alter table scientific_knowledge.research_revision_decisions add column contributor_id text;
