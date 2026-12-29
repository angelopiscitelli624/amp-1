### Research World

Open [Research World](http://localhost:3000/research) to browse research questions and their hypotheses and study registrations. Study records preserve the population, design, evidence collection method, analysis plan, limitations, and recorded date. Studies can share the same immutable evidence records.

After publishing the [Massachusetts ADU replay](http://localhost:3000/policy-lab/massachusetts-adu), run `node scripts/register-massachusetts-adu-research.mjs`. It registers the retrospective study using the replay's exact releases, operationalizations, and evidence, then prints the question URL.

`GET /api/knowledge/research` lists questions. Add `?question=<slug>` to retrieve a question with its hypotheses and studies. Send `POST` requests with the editor bearer token and include `source` and `rationale` on each request.

| `kind` | Required fields |
| --- | --- |
| `question` | `domainId`, `slug`, `question`, `scope` |
| `hypothesis` | `questionId`, `slug`, and either `definition: { entityId, definitionId, revision }` or `newDefinition: { label, description, hypothesis }`. The latter creates the typed ontology definition and links it in one transaction. |
| `study` | `questionId`, `slug`, `title`, `timing` (`retrospective`, `prospective`, or `exploratory`), `design`, `population: { description, geography, period }`, `evidenceCollection`, `analysisPlan`, `limitations`, and the pin arrays below. |

- `hypotheses` contains `{ id }` links from the study's question.
- `releases` contains `{ id, snapshotSha256 }` for published releases.
- `operationalizations` contains `{ kind: "binary", id }` or `{ kind: "released-gaussian", releaseId, index }`. The latter selects a one-based measurement position within a pinned release.
- `evidence` contains `{ kind, id, role, label }` pins. The role is `baseline`, `outcome`, or `context`. The kind identifies dataset-derived evidence, an observation evidence record, or a binary measurement observation.

Send an empty array when a study has no links of that type. To associate a study with an existing structural intervention replay, supply `evaluationId` and pin its two releases, baseline evidence, and outcome. The registration date records when the study was entered, and the ADU case is registered as retrospective.

#### Evidence-quality assessments

Research World shows the latest quality assessment next to its evidence record. Open it to inspect the finding and status of each dimension, the exact source record, and the assessment's revision history. For dataset-derived evidence, the assessment shows the pinned dataset version, source row, and transformation version.

Run `node scripts/assess-massachusetts-adu-evidence.mjs` after registering the ADU study. It records the initial review of the study's pinned 2025 ACS outcome and appends a revision documenting the denominator exclusions.

Read `GET /api/knowledge/research/evidence-quality?studyId=<id>&kind=<evidence-kind>&evidenceId=<id>` for the latest revision, or add `&version=<number>` for an exact revision. The response includes assessment history and source version details where applicable. The research question endpoint includes the latest assessment references in `evidenceQuality`.

Send an editor-authenticated `POST` to the same route with `studyId`, `evidence: { kind, id }`, `source`, `rationale`, and `dimensions`. Each dimension has a `status` (`supported`, `limited`, `insufficient-evidence`, or `not-applicable`) and a written `finding`.

The required dimension keys are `sampling-quality`, `measurement-validity`, `coverage`, `bias`, `missingness`, `replicability`, `source-reliability`, and `methodological-limitations`. Omit `expectedVersion` to create the first review for that study and evidence record. To append a revision, send the latest version as `expectedVersion` and provide all eight findings. A different evidence record has its own history.

#### Findings and disagreements

Research World shows study findings alongside their methods, populations, limitations, and pinned evidence. A recorded disagreement connects two findings from distinct studies addressing the same hypothesis. Proposed explanations have their own provenance and can coexist.

For the Massachusetts ADU example, publish both the equal-weight and standard synthetic-control comparisons using `node scripts/compare-massachusetts-adu-controls.mjs` and `node scripts/compare-massachusetts-adu-controls.mjs --synthetic`. After registering the ADU study, run `node scripts/record-massachusetts-adu-findings.mjs` to record their disagreement and print its URL. Both studies use the same 2025 Massachusetts observation and retain their respective comparison panels. Their point estimates have opposite signs, and both approximate ACS sampling intervals include zero.

The research question endpoint returns `findings`, `disagreements`, and `disagreementExplanations` alongside its registered studies. To write a record, send an editor-authenticated `POST` to `/api/knowledge/research/findings` with `source` and `rationale`.

| `kind` | Required fields |
| --- | --- |
| `finding` | `studyId`, `hypothesisId`, `slug`, `direction` (`consistent`, `inconsistent`, or `inconclusive`), `result`, `interpretation`, and `evidence` pins with `kind` and `id` from the study. An optional `comparisonId` attaches a published structural comparison and requires its full evidence panel. |
| `disagreement` | `hypothesisId`, `firstFindingId`, `secondFindingId`, `summary`. The order of the findings is interchangeable. |
| `explanation` | `disagreementId`, `slug`, `explanation`. |


#### Scientific revision

A revision review connects a disagreement and hypothesis to an exact parent release and archived structural replay. The review records the proposed change and the independent evidence needed to test it. An authorized publication creates the candidate release, the retrospective evaluation, and the publication record in one transaction. The active release stays in place until an authorized adoption or retention decision is recorded. The review shows who authorized each action, their role at the time, its rationale, and the source records. Historical records keep their original authorship.

After recording the ADU disagreement, run `node scripts/review-massachusetts-adu-successor.mjs`. The example halves the supply-to-rent-burden coefficient as a sensitivity test, replays both releases, and retains the parent because the outcome was already known and independent evidence is needed. The script prints the review URL.

Read `GET /api/knowledge/research/revisions?reviewId=<id>` for the review with its candidate and decision. Research question responses include reviews in `revisions`. Authenticated writes to the same route supply `source` and `rationale`.

For a tenant-owned ADU proposal, use an owning tenant member's bearer credential on the review GET. Before candidate publication, the public listing omits the proposal and a GET by anyone outside its tenant returns HTTP 404. After publication, the review and replay are public. Candidate publication and decisions still require the review's owning tenant and the corresponding contributor role. [ADU revision tenant boundary](CONTRIBUTOR_GOVERNANCE.md#adu-research-revision-tenants)

In an ADU deployment configured for identity introspection, use an access token from the linked provider account for authenticated revision requests. The contributor ID and role come from the app's contributor records. [Production identity for ADU revisions](CONTRIBUTOR_GOVERNANCE.md#production-identity-for-adu-revisions)

| `kind` | Required fields |
| --- | --- |
| `review` | `slug`, `disagreementId`, `hypothesisId` from the same question, `parent: { id, snapshotSha256 }`, `basisEvaluation` (the common archived replay slug), `proposal`, `evidenceNeeded`. |
| `candidate` | Publisher or administrator. Supply `reviewId`, `decision: "publish-candidate"`, `parent: { id, snapshotSha256 }`, `basisEvaluationId`, `title`, and revised linear-Gaussian `specification`. |
| `decision` | Reviewer or administrator. Supply `reviewId`, `decision` (`adopt-successor` or `retain-parent`), `candidate: { id, snapshotSha256 }`, and `evaluationId`. The pinned parent must still be active. |

With both local servers running and the ADU study, quality assessment, disagreement, and revision review recorded, run `node --test tests/research-world.test.mjs` to verify the chain.

#### Saved Gaussian holdout findings

Run the matched holdout comparison and archive its exact inputs through `POST /api/knowledge/held-out-comparisons`. Register a study with both release pins, the hypothesis targeting the measured outcome, and the training and holdout evidence records. The finding uses `evaluation: { kind: "held-out-comparison", id }` with the saved comparison ID and its training and holdout evidence pins. From a saved Workspace comparison, select **Open comparison report** to view scores, uncertainty, recorded inputs, and linked findings. The finding and review link back to that report. Each has a **Replay archived result** control.

To cite measurement reviews, include `measurementValidations: [{ id, version }]` inside the finding's `evaluation`. Each review must refer to an evaluated release and a channel used for a held-out outcome, including its recorded classroom scope where applicable. The finding displays the cited status and links to the exact review version. Replay resolves the same versions after a newer review is published.

For each scored Gaussian prediction, the report displays the 95% predictive interval on the outcome scale. It derives the bounds from the archived mean and total variance, which combines propagated state variance with outcome measurement variance. The interval is conditional on the fixed model and the training evidence.

Create a finding-based review with the denominator release as `parent`. A reviewer records `decision: "request-more-evidence"` with the evaluated numerator as `candidate` and the saved comparison ID as `evaluationId`. This records the scientific decision without applying a release activation. The review replays the saved comparison on the releases and evidence it originally evaluated.

On a disposable database and a running local app, run `node --test --test-name-pattern="fraction transfer holdout|versioned education measurements" tests/knowledge-release.test.mjs` for the reference calculations and pin rejection checks. Run `npx playwright test tests/held-out-comparison.browser.spec.mjs --grep fraction-equivalence` for the linked report, finding, decision, and replay after a successor release. [Fraction equivalence transfer protocol](../research/fraction-strategy-study-protocol.md) · [Matched Gaussian holdout](inference/HELD_OUT_PREDICTIVE_COMPARISON.md)
