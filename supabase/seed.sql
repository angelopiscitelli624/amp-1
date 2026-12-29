-- Fictional working example. These claims illustrate competing hypotheses.
-- Namespaced deterministic IDs make fixture references stable across resets.
create function pg_temp.housing_id(key text)
returns uuid language sql immutable as $$
    select md5('amp-1/fixture/housing/' || key)::uuid
$$;

insert into scientific_knowledge.domains (id, slug, name)
values (pg_temp.housing_id('domain'), 'housing-affordability', 'Housing affordability');

insert into scientific_knowledge.frameworks (id, domain_id, slug)
select pg_temp.housing_id(slug), pg_temp.housing_id('domain'), slug
from (values ('supply-constraints'), ('demand-and-financing')) as frameworks(slug);

insert into scientific_knowledge.framework_revisions
    (domain_id, framework_id, revision, name, author, source, rationale)
select pg_temp.housing_id('domain'), pg_temp.housing_id(slug), revision, name,
       'Cognition Architecture', 'Housing affordability demo fixture', rationale
from (values
    ('supply-constraints', 1, 'Supply constraints', 'Demonstrate a supply-centered explanation.'),
    ('supply-constraints', 2, 'Supply constraints', 'Clarify the scope of the supply claim.'),
    ('demand-and-financing', 1, 'Demand and financing', 'Demonstrate a competing explanation.')
) as frameworks(slug, revision, name, rationale);

insert into scientific_knowledge.entities (id, domain_id, kind)
select pg_temp.housing_id(key), pg_temp.housing_id('domain'), kind
from (values
    ('problem', 'problem'),
    ('supply-mechanism', 'mechanism'),
    ('financing-mechanism', 'mechanism'),
    ('intervention', 'intervention')
) as entities(key, kind);

insert into scientific_knowledge.definitions (id, domain_id, entity_id)
select pg_temp.housing_id(key), pg_temp.housing_id('domain'), pg_temp.housing_id(entity)
from (values
    ('supply-problem-definition', 'problem'),
    ('financing-problem-definition', 'problem'),
    ('supply-mechanism-definition', 'supply-mechanism'),
    ('financing-mechanism-definition', 'financing-mechanism'),
    ('intervention-definition', 'intervention')
) as definitions(key, entity);

insert into scientific_knowledge.definition_revisions
    (domain_id, entity_id, definition_id, revision, label, description, author, source, rationale)
select definitions.domain_id, definitions.entity_id, definitions.id, 1, label, description,
       'Cognition Architecture', 'Housing affordability demo fixture', 'Provide an illustrative working definition.'
from (values
    ('supply-problem-definition', 'Housing affordability', 'The burden of housing costs relative to household income, viewed through the availability of housing.'),
    ('financing-problem-definition', 'Housing affordability', 'The burden of housing costs relative to household resources, accounting for households’ ability to finance them.'),
    ('supply-mechanism-definition', 'Constrained supply response', 'Slow additions to the housing stock as demand changes.'),
    ('financing-mechanism-definition', 'Changing financing conditions', 'Changes in borrowing costs and access to credit.'),
    ('intervention-definition', 'Permit reform proposal', 'A hypothetical change to allow more homes to be permitted.')
) as fixture(key, label, description)
join scientific_knowledge.definitions as definitions on definitions.id = pg_temp.housing_id(fixture.key);

insert into scientific_knowledge.claims (id, domain_id)
select pg_temp.housing_id(key), pg_temp.housing_id('domain')
from (values ('supply-claim'), ('financing-claim'), ('intervention-claim')) as claims(key);

insert into scientific_knowledge.claim_revisions
    (domain_id, claim_id, revision, proposition, scope, status, author, source, rationale)
select pg_temp.housing_id('domain'), pg_temp.housing_id(key), revision, proposition, scope,
       'hypothesized', 'Cognition Architecture', 'Housing affordability demo fixture', rationale
from (values
    ('supply-claim', 1, 'Constraints on new housing supply are the dominant driver of rising housing-cost burdens.',
     'Illustrative metropolitan housing market over a multi-year period.', 'Represent the supply-centered hypothesis.'),
    ('supply-claim', 2, 'Constraints on new housing supply are the dominant driver of rising housing-cost burdens.',
     'Illustrative metropolitan rental market over a multi-year period.', 'Narrow the scope to the rental market.'),
    ('financing-claim', 1, 'Changes in demand and financing are the dominant driver of rising housing-cost burdens.',
     'Illustrative metropolitan housing market over a multi-year period.', 'Represent an alternative to the supply-centered hypothesis.'),
    ('intervention-claim', 1, 'Permit reform could ease long-run housing-cost burdens by allowing supply to expand.',
     'Illustrative metropolitan rental market where permit restrictions bind.', 'Represent an intervention hypothesis for further study.')
) as claims(key, revision, proposition, scope, rationale);

insert into scientific_knowledge.claim_entities (domain_id, claim_id, claim_revision, entity_id, role)
select claim.domain_id, claim.claim_id, claim.revision, pg_temp.housing_id(entity), role
from (values
    ('supply-claim', 'problem', 'problem'),
    ('supply-claim', 'supply-mechanism', 'mechanism'),
    ('financing-claim', 'problem', 'problem'),
    ('financing-claim', 'financing-mechanism', 'mechanism'),
    ('intervention-claim', 'problem', 'problem'),
    ('intervention-claim', 'supply-mechanism', 'mechanism'),
    ('intervention-claim', 'intervention', 'intervention')
) as participants(claim_key, entity, role)
join scientific_knowledge.claim_revisions as claim on claim.claim_id = pg_temp.housing_id(participants.claim_key);

update scientific_knowledge.claim_revisions
set sealed_at = now()
where domain_id = pg_temp.housing_id('domain');

insert into scientific_knowledge.framework_definitions
    (domain_id, framework_id, framework_revision, entity_id, definition_id, definition_revision, role)
select framework.domain_id, framework.framework_id, framework.revision,
       definition.entity_id, definition.definition_id, definition.revision, membership.role
from (values
    ('supply-constraints', 'supply-problem-definition', 'adopts'),
    ('supply-constraints', 'supply-mechanism-definition', 'adopts'),
    ('supply-constraints', 'financing-mechanism-definition', 'references'),
    ('supply-constraints', 'intervention-definition', 'references'),
    ('demand-and-financing', 'financing-problem-definition', 'adopts'),
    ('demand-and-financing', 'financing-mechanism-definition', 'adopts'),
    ('demand-and-financing', 'supply-mechanism-definition', 'references')
) as membership(framework, definition, role)
join scientific_knowledge.framework_revisions as framework
  on framework.framework_id = pg_temp.housing_id(membership.framework)
join scientific_knowledge.definition_revisions as definition
  on definition.definition_id = pg_temp.housing_id(membership.definition);

insert into scientific_knowledge.framework_claims
    (domain_id, framework_id, framework_revision, claim_id, claim_revision, role)
select pg_temp.housing_id('domain'), pg_temp.housing_id(framework), framework_revision,
       pg_temp.housing_id(claim), claim_revision, role
from (values
    ('supply-constraints', 1, 'supply-claim', 1, 'proposes'),
    ('supply-constraints', 1, 'financing-claim', 1, 'alternative'),
    ('supply-constraints', 1, 'intervention-claim', 1, 'proposes'),
    ('supply-constraints', 2, 'supply-claim', 2, 'proposes'),
    ('supply-constraints', 2, 'financing-claim', 1, 'alternative'),
    ('supply-constraints', 2, 'intervention-claim', 1, 'proposes'),
    ('demand-and-financing', 1, 'supply-claim', 1, 'alternative'),
    ('demand-and-financing', 1, 'financing-claim', 1, 'proposes')
) as membership(framework, framework_revision, claim, claim_revision, role);

insert into scientific_knowledge.framework_claim_links
    (domain_id, framework_id, framework_revision, from_claim_id, to_claim_id, kind, author, source, rationale)
select pg_temp.housing_id('domain'), pg_temp.housing_id(framework), revision,
       case when kind = 'contradicts' then least(pg_temp.housing_id(source_claim), pg_temp.housing_id(target_claim))
            else pg_temp.housing_id(source_claim) end,
       case when kind = 'contradicts' then greatest(pg_temp.housing_id(source_claim), pg_temp.housing_id(target_claim))
            else pg_temp.housing_id(target_claim) end,
       kind, 'Cognition Architecture', 'Housing affordability demo fixture', rationale
from (values
    ('supply-constraints', 1, 'supply-claim', 'financing-claim', 'contradicts', 'The claims propose different dominant drivers for the same scope.'),
    ('supply-constraints', 1, 'intervention-claim', 'supply-claim', 'derives_from', 'The proposed intervention is motivated by the supply explanation.'),
    ('supply-constraints', 2, 'financing-claim', 'supply-claim', 'challenges', 'The broader competing account challenges the narrowed account where the scopes overlap.'),
    ('supply-constraints', 2, 'intervention-claim', 'supply-claim', 'derives_from', 'The proposed intervention is motivated by the narrower supply explanation.'),
    ('demand-and-financing', 1, 'supply-claim', 'financing-claim', 'contradicts', 'The claims propose different dominant drivers for the same scope.')
) as links(framework, revision, source_claim, target_claim, kind, rationale);

update scientific_knowledge.framework_revisions
set sealed_at = now()
where domain_id = pg_temp.housing_id('domain');

insert into scientific_knowledge.observation_evidence (
    domain_id, entity_id, definition_id, definition_revision, slug, label, observed_value,
    likelihood_active, likelihood_inactive, likelihood_rationale, source, rationale, author
) values (
    pg_temp.housing_id('domain'), pg_temp.housing_id('supply-mechanism'),
    pg_temp.housing_id('supply-mechanism-definition'), 1, 'positive-supply-constraint-signal',
    'Simulated positive signal of supply constraints', 'positive', 0.8, 0.2,
    'Assume a simulated indicator reports positive in 80% of active cases and 20% of inactive cases.',
    'Housing affordability demo fixture',
    'Use one simulated indicator to compare how the published housing frameworks update.',
    'Cognition Architecture'
), (
    pg_temp.housing_id('domain'), pg_temp.housing_id('financing-mechanism'),
    pg_temp.housing_id('financing-mechanism-definition'), 1, 'positive-financing-pressure-signal',
    'Simulated positive signal of financing pressure', 'positive', 0.75, 0.25,
    'Assume a simulated financing indicator reports positive in 75% of active cases and 25% of inactive cases.',
    'Housing affordability demo fixture',
    'Compare each simulated indicator on its own and jointly across the same two published frameworks.',
    'Cognition Architecture'
);

drop function pg_temp.housing_id(text);
