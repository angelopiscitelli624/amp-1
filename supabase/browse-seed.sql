-- Initial research categories for the local browsing database.
insert into scientific_knowledge.domains (slug, name, author, source, rationale, created_at)
select slug, name, 'Cognition Architecture', 'Local browsing catalog', rationale, now()
from (values
    ('cognition-and-decision-making', 'Cognition and decision-making', 'Study how people perceive, reason, and make decisions under uncertainty.'),
    ('education-and-learning', 'Education and learning', 'Study how people acquire skills and how educational settings affect learning.'),
    ('public-health', 'Public health', 'Study population health, its determinants, and the outcomes of health interventions.'),
    ('mental-health-and-wellbeing', 'Mental health and wellbeing', 'Study mental health and wellbeing across individuals, communities, and institutions.'),
    ('economy-and-labor', 'Economy and labor', 'Study work, wages, productivity, and the distribution of economic opportunity.'),
    ('housing-affordability', 'Housing affordability', 'Study housing costs, access, and the forces shaping housing markets.'),
    ('transportation-and-mobility', 'Transportation and mobility', 'Study access to destinations, travel choices, network performance, and transport policy.'),
    ('climate-and-environment', 'Climate and environment', 'Study environmental change, human exposure, and responses to climate risks.'),
    ('energy-and-infrastructure', 'Energy and infrastructure', 'Study how essential systems provide reliable services and adapt to changing demand.'),
    ('governance-and-institutions', 'Governance and institutions', 'Study how institutions make decisions, implement policy, and earn public trust.'),
    ('culture-and-social-behavior', 'Culture and social behavior', 'Study how values, norms, and social relationships shape collective behavior.'),
    ('technology-and-society', 'Technology and society', 'Study technology adoption, reliability, and its effects on people and institutions.')
) as domains(slug, name, rationale)
on conflict (slug) do nothing;
