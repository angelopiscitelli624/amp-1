-- A starter framework and its Research World question share a slug within the domain.
-- Keep the question visible in the framework rationale using the existing provenance field.
create temporary table browse_frameworks (
    domain_slug text not null,
    slug text primary key,
    name text not null,
    question text not null,
    scope text not null
) on commit drop;

insert into browse_frameworks values
    ('cognition-and-decision-making', 'frequency-framing-and-risk', 'Frequency framing and risk judgments',
     'Do natural frequencies improve adults’ accuracy on diagnostic probability problems compared with equivalent percentages?',
     'Randomly assign adults to equivalent written problems. Measure the percentage of correct posterior probability estimates and record numeracy before assignment.'),
    ('cognition-and-decision-making', 'interruptions-and-task-resumption', 'Interruptions and task resumption',
     'Does leaving a brief resumption note reduce the time and errors involved in restarting interrupted work?',
     'Compare note-taking with no note in a randomized crossover study of adults completing standardized data-entry tasks. Measure restart latency and errors in the next two minutes.'),
    ('education-and-learning', 'retrieval-practice-and-retention', 'Retrieval practice and retention',
     'Does low-stakes retrieval practice improve four-week retention of biology vocabulary compared with the same amount of rereading?',
     'Compare ninth-grade classrooms assigned to equal practice time and the same vocabulary. Use a common delayed assessment administered four weeks later.'),
    ('education-and-learning', 'worked-examples-and-transfer', 'Worked examples and algebra transfer',
     'Do partially completed examples improve transfer to unfamiliar linear equations compared with independent practice?',
     'Compare matched instructional time in introductory algebra. Assess accuracy on unfamiliar equations one week later and examine variation by baseline proficiency.'),
    ('public-health', 'vaccination-appointment-reminders', 'Vaccination appointment reminders',
     'Does a text reminder with a scheduling link increase influenza vaccination within 30 days compared with a reminder that gives a phone number?',
     'Compare randomly assigned outreach messages among eligible primary-care patients who have opted in to texting. Use documented vaccination as the outcome.'),
    ('public-health', 'heat-alerts-and-emergency-visits', 'Heat alerts and emergency visits',
     'How do heat-related emergency visits among adults aged 65 and over differ on days just above and below local heat alert thresholds?',
     'Compare summer days near the alert threshold in jurisdictions with stable rules. Examine alert issuance and other threshold-triggered responses before attributing any difference to alerts.'),
    ('mental-health-and-wellbeing', 'sleep-regularity-and-mood', 'Sleep regularity and mood',
     'Does week-to-week variation in bedtime improve prediction of next-week depressive symptoms beyond average sleep duration?',
     'Follow adult shift workers for eight weeks using daily sleep diaries and weekly symptom measures. Compare predictive performance on workers held out of model fitting.'),
    ('mental-health-and-wellbeing', 'social-contact-and-loneliness', 'Social contact and loneliness',
     'Does offering a weekly peer phone call reduce reported loneliness over twelve weeks for older adults living alone?',
     'Compare an offer of scheduled peer calls with usual services through randomized assignment. Assess change on the same loneliness scale in both groups.'),
    ('economy-and-labor', 'scheduling-notice-and-turnover', 'Scheduling notice and turnover',
     'How does voluntary six-month turnover change at retail stores that begin posting shifts two weeks in advance?',
     'Compare monthly turnover before and after implementation with comparable stores that have yet to adopt the practice. Check preexisting trends and concurrent pay changes.'),
    ('economy-and-labor', 'training-and-wage-growth', 'Training access and wage growth',
     'Do eligible applicants offered an oversubscribed sector training place by lottery earn more over the following year?',
     'Compare applicants by lottery assignment and measure total earnings in the 12 months after the draw. Report effects of the offer separately from estimates for participation.'),
    ('housing-affordability', 'vacancy-and-rent-growth', 'Rental vacancies and rent growth',
     'Do neighborhood vacancy rates improve forecasts of rent growth over the next four quarters once recent rents and new completions are known?',
     'Use quarterly observations for urban rental markets. Compare forecast errors on future quarters and account for changes in the mix of units advertised.'),
    ('housing-affordability', 'rental-assistance-and-stability', 'Rental assistance and housing stability',
     'How does eviction filing risk over the following six months differ for rental assistance applicants just above and below an eligibility cutoff?',
     'Study applicants near a fixed income cutoff. Check whether applicants could manipulate reported income and whether other benefits change at the same cutoff.'),
    ('transportation-and-mobility', 'bus-priority-and-reliability', 'Bus priority and travel reliability',
     'How does the 90th-percentile rush-hour bus travel time change after a corridor introduces dedicated bus lanes?',
     'Compare vehicle location records across treated and similar untreated corridors for comparable weekdays before and after installation. Record changes in service frequency and road work.'),
    ('transportation-and-mobility', 'fare-capping-and-cost', 'Fare capping and rider costs',
     'How much does weekly fare capping change out-of-pocket transit spending for riders who previously paid per trip?',
     'Follow anonymized fare accounts across implementation. Separate mechanical savings at fixed trip counts from changes associated with travel behavior, and compare riders by baseline trip frequency.'),
    ('climate-and-environment', 'street-shade-and-heat-exposure', 'Street shade and pedestrian heat',
     'How much lower is afternoon pedestrian heat exposure on shaded sidewalk segments compared with nearby exposed segments during heat waves?',
     'Take paired readings of the Universal Thermal Climate Index at pedestrian height on the same blocks and times. Document wind, paving materials, and shade sources.'),
    ('climate-and-environment', 'green-infrastructure-and-runoff', 'Green infrastructure and stormwater',
     'Do curbside rain gardens reduce peak stormwater discharge during heavy rain compared with similar streets without rain gardens?',
     'Measure event-level discharge at comparable drainage outlets before and after installation. Compare storms of similar intensity and account for antecedent rainfall and soil moisture.'),
    ('energy-and-infrastructure', 'demand-response-and-peak-load', 'Demand response and peak electricity load',
     'Does a same-day demand-response notice lower household electricity demand between 5 and 8 p.m. on extreme heat days?',
     'Randomize notices among enrolled households with interval meters. Compare total energy use during the target window and check for rebound later that evening.'),
    ('energy-and-infrastructure', 'water-leak-detection-and-loss', 'Water leak detection and distribution losses',
     'Does continuous acoustic monitoring shorten the time from leak detection to repair and reduce estimated water loss?',
     'Compare similar metered service zones before and after staggered installation. Measure time from alert to confirmed repair and changes in minimum nighttime flow.'),
    ('governance-and-institutions', 'permitting-transparency-and-delay', 'Permit status transparency and delays',
     'Does adding online status tracking reduce repeat inquiries and permit processing times for small residential projects?',
     'Compare offices that introduce a status tracker with comparable offices before rollout. Track inquiries per application and median days to decision, accounting for staffing and case mix.'),
    ('governance-and-institutions', 'participatory-budgeting-and-representation', 'Participatory budgeting and representation',
     'Does adding in-person voting to online participatory budgeting increase participation in neighborhoods with low broadband adoption?',
     'Compare participation per eligible adult across matched neighborhoods with and without new in-person voting sites. Record preexisting turnout and concurrent outreach.'),
    ('culture-and-social-behavior', 'peer-norms-and-cooperation', 'Peer norms and cooperation',
     'Does showing verified local participation rates increase enrollment in a voluntary neighborhood cleanup compared with a logistics-only invitation?',
     'Randomly assign invitation versions by block. Compare actual enrollment and attendance within one month and record prior cleanup participation.'),
    ('culture-and-social-behavior', 'cross-group-contact-and-trust', 'Cross-group contact and trust',
     'Do repeated cooperative activities with people from another neighborhood increase willingness to work together again?',
     'Randomly offer comparable multiweek activities with mixed- or single-neighborhood teams. Measure enrollment in a later joint activity and self-reported trust.'),
    ('technology-and-society', 'field-prediction-of-ai-reliability', 'Predicting AI agent reliability in the field',
     'Do monitored field-trial scores predict successful completion of multi-step office tasks better than static benchmark scores?',
     'Compare forecasts from both sources against independently scored completion and human intervention rates on held-out, authorized office tasks.'),
    ('technology-and-society', 'digital-service-access-and-completion', 'Digital service access and completion',
     'Does offering a save-and-resume option improve completion of public benefit applications started on mobile devices?',
     'Randomly assign the feature among eligible mobile applicants. Compare submission within 14 days and examine differences by connection quality and application length.');

with new_frameworks as (
    insert into scientific_knowledge.frameworks (domain_id, slug)
    select (select id from scientific_knowledge.domains where slug = starter.domain_slug), starter.slug
    from browse_frameworks as starter
    returning id, domain_id, slug
)
insert into scientific_knowledge.framework_revisions
    (domain_id, framework_id, revision, name, author, source, rationale)
select framework.domain_id, framework.id, 1, starter.name,
       'Cognition Architecture', 'Local browsing catalog', starter.question
from new_frameworks as framework
join browse_frameworks as starter using (slug);

update scientific_knowledge.framework_revisions as revision
set sealed_at = now()
from scientific_knowledge.frameworks as framework
join browse_frameworks as starter using (slug)
join scientific_knowledge.domains as domain on domain.slug = starter.domain_slug and domain.id = framework.domain_id
where (revision.domain_id, revision.framework_id, revision.revision) = (domain.id, framework.id, 1);

insert into scientific_knowledge.research_questions
    (domain_id, slug, question, scope, author, source, rationale)
select domain.id, starter.slug, starter.question, starter.scope,
       'Cognition Architecture', 'Local browsing catalog', 'Frame an open empirical question for ' || starter.name || '.'
from browse_frameworks as starter
join scientific_knowledge.domains as domain on domain.slug = starter.domain_slug;
