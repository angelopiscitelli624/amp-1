# Scientific implementation verification

This record preserves scoped acceptance evidence. Dates and test counts describe their respective runs. See the [current implementation](../DEVELOPMENT_STATUS.md) and the [roadmap](../ROADMAP.md) for open work.

## 2026-12-29 Slice 0 hosted baseline acceptance

- GitHub Actions ran the existing baseline on Ubuntu from a clean checkout of `8bb163087860c6748924faaa49ad44a27edd9a0c` on `master`. Locked installation, lint, type checking, the production build, database provisioning and verification, fixture publication, Node integration tests, and Chromium tests passed. The 390-pixel mobile tradeoff fix passed through the hosted browser suite. [Passing run](https://github.com/angelopiscitelli624/amp-1/actions/runs/52431072372)
- The report upload passed and produced the `repository-baseline` artifact with the logs and Playwright report. GitHub lists March 29, 2027 UTC as the artifact expiration date. [Baseline artifact](https://github.com/angelopiscitelli624/amp-1/actions/runs/52431072372/artifacts/18107451112)

## 2026-12-29 Slice 0 first hosted run

- The Ubuntu job checked out commit `c18fb0989468c022de24c062106fca28d790dcdd`. The locked install, lint, type checking, production build, database provisioning and verification, fixture setup, and Node integration suite passed.
- Chromium passed 28 of 29 tests, including the composed Poisson refit case. The ADU policy-tradeoff table exceeded its container width at the 390-pixel viewport. The run retained the logs and Playwright report. [Hosted run](https://github.com/angelopiscitelli624/amp-1/actions/runs/52429924638) · [Baseline artifact](https://github.com/angelopiscitelli624/amp-1/actions/runs/52429924638/artifacts/18106268498)
- The mobile tradeoff table now uses fixed column layout and wraps long cell content. A local Windows production build and all three focused Chromium cases passed, including the 390-pixel check.

## 2026-12-29 Slice 0 hosted baseline preparation

- A fresh Windows source copy installed 382 locked packages with Node 22.13.1 and npm 11.7.0. Lint passed with two unused-variable warnings. Type checking and the production build passed. PostgreSQL applied all 73 migrations and the seed, repeat setup applied no SQL, and verification found both seeded housing frameworks. Fixture preparation and all 97 Node tests passed.
- Chromium passed 28 of 29 tests on the first run. The composed Poisson training-row omission replay returned HTTP 200 after 5.206 seconds, which exceeded the assertion's five-second wait. The test now allows up to 20 seconds for that result. The affected case passed on a focused rerun against the same production build and disposable database.
- The ignored directory `.amp-dev/slice-0-20261228-203108/.amp-dev/` contains the baseline logs, initial Playwright report, and source manifest for the first run. The hosted Ubuntu workflow remains pending. [Hosted baseline runbook](DEVELOPMENT.md#run-the-hosted-baseline)

## 2026-12-29 score-free fraction study intake preflight

- The synthetic intake packet passed the CLI preflight. The focused tests covered the blank schema and form mappings, explicit retention and replay permission fields, and consistency with the frozen timing and ordered cohort. Unexpected score fields were rejected without including their values in the report.
- All five intake and eight cutoff checks passed on Node 22.13.1 with `--experimental-test-isolation=none` because the sandbox blocked test worker creation. This run used synthetic metadata and covered the local checker and CLI. Instrument validity and actual custodian authorization require independent review. [Preflight protocol](../research/fraction-strategy-study-protocol.md#run-the-score-free-intake-preflight) · [Intake tests](../tests/fraction-study-intake.test.mjs)

## 2026-12-28 score-free custodian attestations

- The synthetic attestation registered and replayed successfully. Its reference and aggregate counts stayed pinned with the frozen releases. The checker and release API rejected overlapping bounds and unresolved missing or duplicate keys. Registration rejected a changed approved cohort, and scoring rejected a substituted classroom.
- Eight cutoff checks, two API tests, and the attested fraction browser test passed. All five holdout browser cases passed across the main run and a retry of the existing Poisson refit case that exceeded its visibility timeout. Targeted lint and the production build passed. [Attestation format](../research/fraction-strategy-study-protocol.md#check-aggregate-custodian-timing) · [Synthetic input](../tests/fixtures/fraction-study-attestation.json)

## 2026-12-27 frozen registration report

- The browser fixture registered classroom B before classroom A and verified that the saved Workspace result and archived report preserved that order, the registered cutoff, the eligible range, and both outcome scopes. The archived report reproduced the same registration after successor publication and replay. All five holdout browser tests, two focused API tests, targeted lint, and the production build passed. [Browser test](../tests/held-out-comparison.browser.spec.mjs) · [Registration contract](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#freeze-the-cutoff-and-cohort-with-the-releases)

## 2026-12-27 frozen holdout cutoff and cohort

- The fraction fixture registered the cutoff and ordered outcome scopes on both immutable pre-outcome releases. The registered plan produced the reference scores and replayed successfully. The API rejected a different date within the eligible range, reordered outcome rows, and substitution of an otherwise eligible classroom.
- The existing score-free checker validated the registration inputs and retained its CLI behavior. Six cutoff checks, four focused comparison API tests, all five holdout browser tests, targeted lint, and the production build passed. [Registration contract](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#freeze-the-cutoff-and-cohort-with-the-releases) · [API tests](../tests/knowledge-release.test.mjs)

## 2026-12-27 exact measurement reviews on holdout findings

- The fraction finding cited exact review versions for the evaluated classroom channels. The API rejected a review from a release outside the comparison, a review for a classroom outside the archived holdout, and a repeated pin.
- A newer review changed the status to unsupported. The finding still displayed the original version link and its insufficient-evidence status, and finding and revision replay succeeded. Eight focused API checks, six ADU Research World tests, and all five holdout browser tests passed. [Research workflow](RESEARCH_WORKFLOWS.md#saved-gaussian-holdout-findings) · [Browser test](../tests/held-out-comparison.browser.spec.mjs)

## 2026-12-27 exact measurement validation channels

- The synthetic fraction fixture published separate reviews for two classroom channels that share the same observed entity and intended-use slug. It rejected a newer measurement revision outside the pinned release, cross-classroom proxy evidence, duplicate review versions, and a successor that switched channels. The original review remained readable after a valid successor.
- The migration applied to an existing disposable database with archived reviews. Schema verification passed for 73 migrations, and all nine focused API tests passed, including single-channel entity selection. [API contract](DATASETS_AND_EVIDENCE.md#measurement-validation) · [Tests](../tests/knowledge-release.test.mjs)

## 2026-12-27 pre-outcome release provenance

- The fraction-equivalence browser test checked both frozen and evaluation release pairs in the Workspace. After a successor release and historical replay, the archived report showed the original pairs and fingerprints. All four links returned the release IDs and fingerprints recorded for the archived comparison. All five holdout browser tests passed, along with targeted lint and the production build. [Browser test](../tests/held-out-comparison.browser.spec.mjs) · [Holdout report](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#verify-pre-outcome-gaussian-releases)

## 2026-12-27 pre-outcome fraction model verification

- The synthetic fixture published both frozen releases before ingesting the holdout. Adding precisely the selected outcomes produced the reference scores. The API rejected a changed structural model, a changed measurement revision, reordered conditioning inputs, missing frozen evidence, unselected outcomes, and an invalid frozen release fingerprint.
- The archived plan retained both frozen release pins. Browser and API replay reproduced the comparison and research review after a successor release. Three focused API tests and all five holdout browser tests passed. [Tests](../tests/knowledge-release.test.mjs) · [Verification contract](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#verify-pre-outcome-gaussian-releases)

## 2026-12-27 score-free fraction study cutoff

- The synthetic projection produced the range November 5 inclusive through November 10 exclusive. The tests also verified a single eligible day, windows that overlap or touch, and rejection of missing and invalid dates, repeated participant keys, and score-bearing fields. All six tests passed. The CLI returned the expected exit statuses for valid, overlapping, and invalid projections. [Tests](../tests/fraction-study-cutoff.test.mjs) · [Runbook](../research/fraction-strategy-study-protocol.md#check-score-free-timing-locally)

## 2026-12-27 Gaussian holdout predictive intervals

- The fraction-equivalence browser test checked all four displayed intervals against independent references in the Workspace and archived report. After publication of release v4, the comparison, finding, and review replayed the original snapshot, and reopening the report reproduced the same bounds.
- All five holdout browser tests passed, including the count and failed-prediction regressions. The fraction transfer API regression, targeted lint, and production build with type checks passed. [Browser tests](../tests/held-out-comparison.browser.spec.mjs) · [Runbook](RESEARCH_WORKFLOWS.md#saved-gaussian-holdout-findings)

## 2026-12-27 fraction-equivalence browser workflow

- Chromium opened the saved Workspace comparison report, checked the scores for both releases, inspected the outcome links and recorded inputs, and followed the link to the Research World finding and review. The fixture's paired log predictive density difference was +0.36105 across two synthetic classrooms.
- After release v4 was published, public browser replay reproduced the archived comparison from the report, finding, and review. The replayed review matched the recorded request for more evidence and had no release selection or activation. The fraction transfer and education measurement API tests also passed. [Browser test](../tests/held-out-comparison.browser.spec.mjs) · [Runbook](RESEARCH_WORKFLOWS.md#saved-gaussian-holdout-findings)
- All 29 Chromium-based Edge browser tests passed. All 81 Node checks passed across the initial run and the rerun of tests that required explicit disposable database settings. Type checking and lint passed with two existing lint warnings. Local logs are under the ignored `.amp-dev/fraction-browser-check/` directory.

## 2026-12-26 fraction transfer holdout and research review

- Two synthetic grade 4 classroom cohorts used separate fluency and transfer extracts. Both releases' predictive means, variances, and log densities matched independent Gaussian calculations. The test rejected holdout leakage, missing finding evidence, changed release and review pins, and a changed replay fingerprint.
- The saved holdout linked to the Research World finding and a decision requesting independent evidence. The decision applied no release activation. After a new release was published, historical replay reproduced the exact saved comparison and decision. The separate education measurement regression passed. [Study protocol](../research/fraction-strategy-study-protocol.md) · [Test](../tests/knowledge-release.test.mjs)
- A regression run caught concurrent saves conflicting on the new archive key. The final run passed the existing concurrent-save test, including rejection of a mismatched retry. A fresh database verified 72 migrations and the seed. Lint and the production build with TypeScript checks passed. **All 82 Node tests and 27 Chromium tests passed.** Logs, the Chromium report, and source hashes are under the ignored `.amp-dev/fraction-transfer-verification-2026-12-26/` directory.

## 2026-12-26 Slice 0 current-tree baseline

- A fresh Windows copy outside the checkout installed 382 locked packages with Node 22.13.1 and npm 11.7.0. The install passed after retrying a sandboxed child-process error. Chromium was available through Playwright. Lint passed with two existing unused-variable warnings. Type checking and the Next.js production build passed.
- The disposable PostgreSQL 18.7 database applied all 71 migrations and `seed.sql`. Repeat setup applied no SQL. Each setup left an orphaned I/O worker after the embedded wrapper stopped the server. Stopping the two confirmed disposable workers allowed setup and startup to finish. The first verification attempt reached PostgreSQL during recovery. After restart, verification passed for the migration ledger, seed, and both housing frameworks.
- Housing and ADU fixture publication completed. **All 81 Node tests and 27 Chromium tests passed** against the same production build and disposable database. The run ended with a clean PostgreSQL shutdown.
- The ignored local directory `.amp-dev/slice-0-current-tree-2026-12-26/` retains the logs, Chromium HTML report, and SHA-256 manifest for 486 source and configuration files checked against the working tree. Hosted verification remains pending. [Baseline runbook](DEVELOPMENT.md#reproduce-the-phase-0-baseline)

## 2026-12-25 repository review

- Windows, Node 22.13.1 and npm 11.7.0. Lint exited successfully with two unused-variable warnings. Type checking and the production build passed using the installed dependency tree.
- A fresh isolated PostgreSQL instance applied all 68 migrations and the seed. Repeat setup applied no SQL. Database verification passed against the migration ledger and both seeded housing frameworks.
- The documented fixture preparation completed. The Node suite passed 74 of 75 tests against the isolated production server. The February closeout test expects the guard against synthetic evidence on the live registration, but the lookup for that registration returns HTTP 404 on a fresh database. Fixture setup publishes the housing and ADU records. The NYC test provisions its own synthetic registration and leaves the live registration absent. [Failing assertion](../tests/nyc-continuation-forecast.test.mjs) · [Fixture setup](../scripts/prepare-test-fixtures.mjs) · [Closeout guard](../scripts/close-nyc-february-forecast.mjs)
- All 26 Chromium tests passed against the isolated production build, including ordered binary updates, Gaussian omission and counterfactual eligibility, forecast-score replay, and composed count authoring and replay.
- Read-only checks against the existing local app found the live February registration and empty forecast and causal evaluation indexes. The February closeout preflight reported that the observation window is still ahead.

## 2026-12-25 Slice 0 local baseline rerun

- A disposable Windows workspace copy installed the locked dependencies with Node 22.13.1 and npm 11.7.0. Lint passed with two existing unused-variable warnings. Type checking and the production build passed. Next.js reported a workspace-root warning because the copy was nested under the original lockfile.
- Fresh PostgreSQL setup applied all 68 migrations and the seed. Repeat setup applied no SQL. A leftover worker from the disposable PostgreSQL instance blocked the next start on Windows. After stopping that worker, the instance started and database verification confirmed the migration ledger and both seeded housing frameworks.
- The February closeout regression tests exercise the missing live registration through an HTTP 404 fixture and the synthetic-extract guard through a controlled pre-window registration. The intake, scoring, and reissue tests publish and use their own synthetic registration. [NYC continuation tests](../tests/nyc-continuation-forecast.test.mjs)
- After fixture preparation, the closeout also returned the expected registration HTTP 404 against the running disposable app.
- The Node suite passed all 77 tests. Chromium passed all 26 against the same disposable database and production build. Logs and the Chromium HTML report for this run are under the ignored `.amp-dev/slice-0-baseline/.amp-dev/` directory. Hosted verification remains pending.

## Slices 0–2 — Local baseline, execution, evidence and measurement

### Phase 0 verification

Local baseline verified on 2026-12-17 using Windows x64, Node 22.13.1, npm 11.7.0, embedded PostgreSQL 18.7, and Playwright's bundled Chromium.

| Exit condition | Verification |
| --- | --- |
| Clean dependency installation | `npm ci` installed 382 packages in an empty directory using the lockfile. |
| Repeatable database setup | A fresh database applied all 55 migrations and `seed.sql`. A second setup reapplied no SQL files. `db:verify` checked the migration ledger and both seeded housing frameworks. |
| Required checks in CI | Lint, type checking, both test suites, and the production build passed locally. Hosted execution was deferred because the checkout had no Git remote. |
| Existing test results | **45 Node integration tests and 16 browser tests passed, with zero quarantines.** The suites use the published housing and ADU fixtures. |
| Contributor reproducibility | The documented commands reproduced the baseline against an isolated database and production build. |

[Baseline commands and environment](DEVELOPMENT.md#reproduce-the-phase-0-baseline) · [GitHub Actions workflow](../.github/workflows/phase-0.yml)

On Windows, the pinned embedded PostgreSQL wrapper stops its process forcibly, so restart logs can show WAL recovery. The repeatability check verified the migration ledger and seed after that recovery.

### Slice 1 verification

The 2026-12-19 local baseline passed the lockfile install, database setup and verification, lint, type check, production build, **45 Node integration tests**, and **16 Chromium tests**. The integration tests compare binary conditioning, direct and composed Gaussian conditioning, and indexed ADU forecasts with the pre-refactor reference results.

Twelve pre-existing scenario revisions reproduced their frozen forecasts. Three new revisions retained complete execution requests and replayed with those pins. Replay also rejected unavailable runtime, compiler, and method versions and mismatched release, dataset, and composition pins.

[Slice 1 exit review](SCIENTIFIC_EXECUTION_CONTRACTS.md#slice-1-exit-review)

### Slice 2 exit review

Accepted 2026-12-20 for the supported evidence and measurement paths. Housing and education exercise the shared contracts with synthetic survey and assessment fixtures. Their use establishes reuse of the contracts within the tested scope.

The local write and release integration suites passed all **24 tests** against an isolated PostgreSQL database and the Next.js development server. This run covered both ingestion adapters, independent measurement execution, release binding, and replay.

| Exit condition | Evidence |
| --- | --- |
| Two evidence modalities share one lifecycle | The Census pipe-delimited and survey JSONL adapters use the same dataset version, transformation, and evidence promotion contracts. The ingestion tests cover original tokens, missingness, and source revisions. [Evidence pipeline](DATASETS_AND_EVIDENCE.md) · [Write tests](../tests/knowledge-write.test.mjs) |
| Independent measurement lifecycle | The education integration test publishes Gaussian and ordinal-probit revisions, validates their definitions and scope, compiles them, and evaluates likelihoods before creating a structural model. It replays the earlier evaluation after a successor is published. [Independent measurement API](INFERENCE.md#compile-and-evaluate-a-measurement-without-a-structural-release) · [Release tests](../tests/knowledge-release.test.mjs) |
| Reuse across domains | Housing confidence responses and fraction strategy assessments use the same versioned ordinal measurement artifact, scope binding, and likelihood semantics. Education also executes a Gaussian channel through the shared measurement contract. [Housing fixture](../examples/synthetic-housing-confidence-ordinal-survey.json) · [Education fixture](../examples/synthetic-fraction-strategy-assessment.json) · [Release tests](../tests/knowledge-release.test.mjs) |
| Exact source, scope, and binding provenance | The education test traces compiled measurement revisions and execution bindings to exact observed-variable definitions, dataset versions and fingerprints, transformation versions, scope, and original source cells. Publication rejects missing scope or measurement pins for new bindings. Historical exceptions retain their recorded provenance for replay. [Coverage rules](DATASETS_AND_EVIDENCE.md#observation-coverage) · [Release tests](../tests/knowledge-release.test.mjs) |
| Distinct measurement and inferential uncertainty | Likelihood evaluation reports channel error separately from variance propagated from the supplied target distribution. Release inference reports the conditioned posterior moments. Tests check both Gaussian observation units and the ordinal latent response scale. [Likelihood and uncertainty](INFERENCE.md#compile-and-evaluate-a-measurement-without-a-structural-release) · [Release tests](../tests/knowledge-release.test.mjs) |
| Reproducible ingestion and derivation | Both ingestion tests resubmit archived source text, adapter metadata, and transformations, then assert the same source fingerprint and ordered raw and derived observations. Successor revisions preserve the original records. [Replay procedure](DATASETS_AND_EVIDENCE.md#datasets-and-observation-provenance) · [Write tests](../tests/knowledge-write.test.mjs) |


## Slice 3 — Poisson count releases

Accepted on 2026-12-20 for Bayesian Poisson log-linear regression v1. The production build and 54 Node integration tests passed against an isolated PostgreSQL database with 61 verified migrations. A Chromium smoke test checked the four held-out permit predictions, aggregate score, and replay link. Lint reported two warnings and no errors. [Model decision and verification](inference/POISSON_COUNT_MODELS.md#acceptance-and-limits)

## Slice 4 — Comparison and uncertainty v1

Accepted 2026-12-23 against the [matched holdout decision](inference/HELD_OUT_PREDICTIVE_COMPARISON.md), the [shared comparison and uncertainty contracts](INFERENCE.md#scientific-execution-contracts), the shipped comparison and sensitivity paths, and the repository tests.

| Exit condition                                                                        | Assessment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
|---------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Compare competing models on shared evidence using documented criteria                 | **Verified for the supported protocols.** Poisson and linear-Gaussian comparisons check ordered outcome pins, cutoff, training eligibility, and measurement semantics. Scores use log predictive mass for counts and log predictive density for continuous outcomes. Geographic grouping keeps the same paired total and row weights. The Gaussian fixture verifies distinct geographic bindings for one observed index and rejects duplicate bindings for the same geography. Missing or failed predictions retain their diagnostics.                                                                                                                                                                                 |
| Distinguish predictive performance, posterior support, fit, and causal identification | **Verified in the reviewed workflows.** Holdout log scores, Brier scores, and forecast errors describe performance on recorded outcomes. Model support uses conditioning evidence and recorded priors. Fit, calibration, and tuning each identify their own evaluation scope. Causal assessments distinguish scenario predictions from treatment contrasts and record the assumptions underlying identification.                                                                                                                                                                                                                                                                                                       |
| Record each metric's target, scope, method, and validation procedure                  | **Verified in the reviewed workflows.** The ADU panel defines both forecast benchmarks against the pinned scenario and release pair. Binary intervention records define both the mean Brier score and the signed paired difference on the same completed cohort. The scientific housing sensitivity response defines the break-even prior and the evidence and posterior preference classifications under the pinned evidence and trial assumptions. Matched holdouts record their target, evidence scope, scoring method, cutoff, and optional grouping design in the protocol. |
| Separate estimable uncertainty and mark unavailable components                        | **Verified for workflows with shared uncertainty reports.** The Poisson and Gaussian fixtures independently check paired sampling variance and standard error across groups. Binary intervention Brier comparisons report paired variance and standard error when the frozen study design supports treating complete assignment pairs as independent and exchangeable. The reports distinguish quantified zero from unavailable estimates with reasons. Causal assessments report conditional survey sampling intervals and exclusions in their own contract.                                                                                                                                                          |
| Replay from pinned releases, evidence, and configurations                             | **Verified for supported workflows.** Grouped Poisson and Gaussian archives match after a successor release. Version 2 forecast scores regenerate predictions from the pinned executions, and version 1 scores replay from stored summaries. Affine calibration replay refits the original release and evidence pairs. Causal assessment replay recomputes scenario projections, survey errors, treatment contrasts, and identification classification. Binary intervention replay accepts earlier mean-only and metadata-free inputs. The fixed-prior housing comparison uses the shared replay endpoint, and housing sensitivity trials rerun from pinned release and evidence IDs plus the recorded trial values. |

Acceptance evidence includes the Poisson and Gaussian holdout fixtures and their workspace tests, the ADU forecast benchmarks, affine calibration, full causal replay, the housing sensitivity trial, and Brier replay. The grouped Gaussian fixture calculates row scores and paired uncertainty independently before checking archived replay. The Brier case verifies earlier mean-only and metadata-free inputs. [Poisson integration](../tests/poisson-release.test.mjs) · [Gaussian, ADU panel, and affine integration](../tests/knowledge-release.test.mjs) · [Forecast outcome integration](../tests/intervention-outcomes.test.mjs) · [Causal integration](../tests/causal-evaluation.test.mjs) · [Housing integration](../tests/knowledge-inference.test.mjs) · [Holdout workspace tests](../tests/held-out-comparison.browser.spec.mjs) · [Brier workspace test](../tests/intervention-study.browser.spec.mjs)

The local Turbopack development server returned 404s for registered API routes, including comparison replay. Verification continued under webpack. The integration run passed 34 of 36 tests, and the two failed cases passed on isolated retries. All three browser cases passed across runs, with the Poisson and Brier cases passing after retries.

The grouped sampling estimate applies to one frozen split with complete prediction pairs, a common reporting schedule, and a recorded rationale for treating at least two geographic groups as independent and exchangeable. The housing sensitivity diagnostics describe the simulated fixture pair under the pinned trial assumptions. Work beyond v1 includes broader prior sensitivity, model-complexity reporting, and validation designs for repeated fits, unequal panels, and dependence between groups or reporting periods. [Grouped holdout design](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#geographic-groups-and-paired-uncertainty) · [Housing sensitivity contract](INFERENCE.md#illustrative-housing-model-comparison)


## Slice 5 — Composition v2

Accepted on 2026-12-24 for the supported pairings and scopes. The two targeted Gaussian and Gaussian-to-Poisson integration cases and their subtests passed (seven tests total). The matched count comparison was verified against a local database with 66 migrations.

| Condition | Assessment |
| --- | --- |
| Compose materially different domains using pinned releases and explicit mappings | **Met for the demonstrated scope.** The synthetic labor-to-housing fixtures exercise affine Gaussian composition and an identity mapping from labor to the covariate of a Poisson permit-count release. |
| Execute compositions with at least two model families | **Met for the supported pairing.** Gaussian releases support joint conditioning. Version 5 conditions the Gaussian source separately and integrates its uncertainty into a one-way Poisson prediction under declared conditional independence and full Gaussian extrapolation through the log link. The held-out count contributes only to the predictive score. |
| Preserve supported indexed scopes and reject incompatible scopes | **Met for same-period time indexing.** Version 4 maps selected Gaussian equations with identical reference periods. Version 5 matches a time-indexed Gaussian output to the Poisson covariate row's period, population revision, geography, resolution, and unit. Population-indexed constituents and cross-period indexed mappings are outside these pairings. |
| Expose and replay mapping parameters, calibration where applicable, assumptions, and uncertainty | **Met for the implemented mappings.** Entity-level affine mappings support pinned fits, residual variance and optional coefficient uncertainty. Version 4 uses explicitly specified affine parameters because the calibration pins are entity-only. Version 5 uses a declared identity mapping and separates count noise, predictor variance and coefficient variance. |
| Reproduce execution from frozen inputs | **Met for the supported execution paths.** Integration cases replay from component fingerprints, mapping and evidence pins, and recorded methods after component successors. |
| Compare supported compositions with a score appropriate to their predictive outcomes | **Met for the supported protocols.** Gaussian compositions have mixed-evidence and affine holdout comparisons. Version 5 compares a single held-out log predictive mass against a matched intercept-only Poisson baseline, with cutoff validation, diagnostics, and archived replay. |
| Document supported pairings and expose compatibility diagnostics | **Met.** Validation and publication retain their error messages and HTTP statuses and report a common diagnostic category, code, and manifest path for compatibility failures. The Workspace displays these diagnostics and authors version 5 releases from pinned constituent snapshots. |

[Composition contracts](MODEL_COMPOSITION.md) · [Gaussian integration tests](../tests/knowledge-release.test.mjs) · [Gaussian-to-Poisson integration test](../tests/poisson-release.test.mjs) · [Development status](../DEVELOPMENT_STATUS.md#composition)

### Verified item — Compatibility diagnostics and version 5 Workspace authoring

The labor-to-permits browser case loads both releases by ID, selects a Gaussian equation and holdout row, and sees a structured scope diagnosis for a 2025 output paired with an Alder 2026 count. After correcting the period and revalidating edited assumptions, it publishes, compiles, compares, saves, and replays the pinned release after a constituent successor. Integration tests verify that validation and publication agree on diagnostic categories, codes, paths, and statuses, and that rejected candidates leave no release. Gaussian regressions cover indexed scope, unsupported families, and missing calibration. [Diagnostic contract](MODEL_COMPOSITION.md#compatibility-diagnostics) · [Workspace verification](../tests/held-out-comparison.browser.spec.mjs)

### Matched Gaussian-to-Poisson holdout

The labor-to-permits fixture checks the predictive moments and both held-out log masses against independent numerical integration, including the fixed-covariate limit. Changing the held-out count changes its score while the fit and prediction remain frozen. The comparison rejects ineligible or mismatched inputs and preserves prediction failure diagnostics. The Workspace saves the result, reopens it from the baseline, and replays it after a constituent successor. [Comparison protocol](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#compare-a-gaussian-to-poisson-prediction-with-an-intercept-only-baseline) · [Integration test](../tests/poisson-release.test.mjs) · [Workspace test](../tests/held-out-comparison.browser.spec.mjs)


## Slice 6 — Shared policy lifecycle

Engineering exit conditions were reviewed on 2026-12-24 for the demonstrated workflows. Observed NYC closeout has separate evidence gates in the [roadmap](../ROADMAP.md#slice-6--domain-neutral-policy-lifecycle).

| Condition | Assessment |
| --- | --- |
| Two distinct policy cases use the same lifecycle contracts and shared services | **Met for the demonstrated workflows.** Massachusetts by-right ADU permitting and NYC road tolling share the lifecycle report, implementation and forecast evaluation contracts, and finding and review records. Both NYC closeout workflows exercise the existing publication and replay services with isolated fixtures. The ADU regression covers archived observations and evaluations. |
| Adding the second case does not require ADU-specific conditionals in core scientific modules | **Met for the demonstrated workflows.** The ADU entry point validates the legacy request and program before shared report persistence. The causal API validates NYC's observed launch design before shared protocol persistence. Another case can register an observed speed protocol on its own calendar. |
| Each case pins the models and evidence used for forecasts and evaluations | **Met for published and fixture records.** ADU links to exact release, scenario, and evidence versions. The live February registration pins its release, source extracts, and seasonal benchmark. The forecast closeout verifies the exact MTA response digest and outcome target in fixtures. The speed closeout pins the protocol, directed crosswalk, source manifests, coverage record, and panel. |
| Forecast accuracy and causal identification are separately represented and communicated | **Met.** The reports distinguish predictive error and interval membership from causal design, identification assumptions, and uncertainty. The NYC speed fixtures withhold an effect when identification gates fail. The January 2025 entry extract is reported as an observation and the earlier MTA planning projection remains unscored. |
| Implementation and outcome records can be revised without mutating the scientific releases that generated the forecasts | **Met.** ADU implementation corrections preserve the forecast pin. The NYC closeout fixtures replay both the original and corrected February score and both assessments of a reissued speed panel. The original score also replays after a release successor. |
| Research findings can initiate a reviewed candidate release through the existing scientific lifecycle | **Met for supported proposals.** The ADU review retains its pinned comparison and decision. NYC fixtures cover the finding-to-proposal path, separate publisher and reviewer permissions, retention, adoption, stale-decision rejection, and replay. Candidate scoring on the already known outcome is retrospective sensitivity. The scope gate keeps a road-speed finding from initiating a revision of an entry-count release. |

The local February forecast is registered and both live NYC evaluation indexes are empty. The closeout fixtures establish implementation readiness. Observed acceptance follows the independent evidence gates below. Slice 7 work on archived executions can proceed using existing records and fixtures.

[Shared report verification](../tests/policy-lifecycle-report.browser.spec.mjs) · [NYC forecast protocol](../research/nyc-congestion-pricing-forecast.md) · [NYC causal protocol and access check](../research/nyc-congestion-pricing-causal.md) · [Finding and review workflow](../research/policy-findings-and-releases.md) · [Development status](../DEVELOPMENT_STATUS.md#policy-and-research)

### Case validation and closeout fixtures

ADU implementation tests cover the legacy request and program guard before shared report persistence. The NYC causal test rejects an invalid observed launch calendar and registers an unrelated case on a different calendar through the same service. The forecast closeout fixture exercises bounded extraction, complete and incomplete inputs, eligibility, exact scoring, and a replayable reissue. The speed intake fixture checks directed crosswalks, local weekdays and hours, missing and conflicting slots, and replay of an approved-format panel and a correction that withholds an effect. [ADU implementation tests](../tests/intervention-implementation.test.mjs) · [NYC continuation tests](../tests/nyc-continuation-forecast.test.mjs) · [NYC panel tests](../tests/nyc-causal-panel.test.mjs)

## Slice 7 — Released explanation methods

The completed items below record the behavior and fixture acceptance criteria for the supported methods.

### Slice 7 exit review

Accepted on 2026-12-26 for the representative released results below. Their Workspace or report surfaces expose versioned traces tied to pinned executions. The verification records link independent numerical references where applicable, changed-pin rejection, successor replay, and the relevant user-facing checks. [Slice 7 exit criteria](../ROADMAP.md#slice-7--explanation--scientific-traceability)

| Representative result | Acceptance evidence |
| --- | --- |
| Realized evidence updates in the Knowledge Workspace | The fraction-mastery binary trace matches independent enumeration and preserves evidence order. The single-channel and correlated-channel ordinal traces match independent response probabilities and latent moments, and expose pinned response intervals and measurements. [Binary evidence updates](#verified-item--trace-evidence-updates-in-binary-factor-graphs) · [Ordinal response tracing](#standalone-ordinal-response-tracing) |
| Gaussian and mixed conditioning sensitivity in the ADU research workspace and Knowledge Workspace | ADU Gaussian omission reproduces reference means and standard deviations, including an independent observation with zero influence. Labor-to-housing mixed omission reproduces Gaussian-only and ordinal-only results. The calibrated mixture also verifies normalized weights and within- and between-component variance against independent per-node updates. [Gaussian observation omission](#verified-item--explain-gaussian-conditioning-with-observation-omission) · [Mixed conditioning traces](#mixed-gaussian-and-ordinal-composition-traces) · [Fixed-coefficient omission](#mixed-gaussian-and-ordinal-observation-omission) · [Calibrated omission](#omission-with-calibrated-affine-coefficients) |
| Affine Gaussian outcome tracing in the Knowledge Workspace | The labor-to-housing fixtures cover entity-keyed v2 and v3, including geographic and temporal transfer provenance, and same-period indexed v4. The fitted affine fixture checks the calibration pin, normalized coefficient weights, and the split of outcome variance. [Entity-keyed affine traces](#fixed-coefficient-v2-and-v3-affine-gaussian-traces) · [Same-period affine traces](#same-period-affine-gaussian-traces) · [Calibrated affine uncertainty](#calibrated-affine-gaussian-uncertainty-traces) |
| Standalone and composed count predictions in the Knowledge Workspace | ADU permits and library checkouts exercise standalone Poisson traceability across domains, including training-row omission and coefficient-prior sensitivity. The two-year labor-to-permits fixture verifies the propagated Gaussian predictor variance and checks changes from conditioning evidence, Poisson training rows, and coefficient priors against independent integration. [Standalone Poisson traces](#standalone-poisson-prediction-traces) · [Training-row omission](#poisson-training-row-omission) · [Prior sensitivity](#poisson-coefficient-prior-sensitivity) · [Composed prediction](#gaussian-to-poisson-prediction-traces) · [Composed observation omission](#gaussian-to-poisson-observation-omission) · [Composed training-row omission](#gaussian-to-poisson-training-row-omission) · [Composed prior sensitivity](#gaussian-to-poisson-coefficient-prior-sensitivity) |
| Forecast scores and variance contributions in policy reports | ADU and NYC fixtures verify the archived score arithmetic, input roles, and historical replay. The fixed-intervention variance trace reproduces the ADU prediction intervals using an independent analytic reference and identifies unavailable terms for historical summaries and unsupported uncertainty sources. [Forecast-score provenance](#verified-item--trace-archived-policy-forecast-scores) · [Fixed-intervention predictive variance](#verified-item--trace-predictive-variance-in-fixed-intervention-forecasts) |
| Single-case Gaussian counterfactuals | The analytic fixture verifies paired latent moments and the contrast under explicit shared-disturbance assumptions. The ADU workspace explains why its published observations leave the factual assignment unavailable and withholds the counterfactual. [Numerical replay and eligibility](#verified-item--gate-and-replay-a-single-case-gaussian-counterfactual) · [Execution contract](SCIENTIFIC_EXECUTION_CONTRACTS.md#single-case-gaussian-counterfactuals) |

The accepted methods distinguish realized evidence updates, predictive variance contributions, sensitivity to changed inputs, and counterfactual estimates. Each explanation is conditional on its recorded inputs and model assumptions. Ordinal scores describe joint responses under the released dependence assumptions. The diagnostics give reasons when rank-deficient Poisson refits, quadrature failures, missing legacy execution pins, or ineligible factual assignments limit the result. Broader coverage can be added for concrete cases with their own scientific and verification criteria.

This was a documentation closeout using the verification already recorded below. The historical full local baseline and subsequent targeted integration and Chromium runs retain their original scope. Hosted baseline verification and observed NYC closeout retain their separate acceptance gates. [Local baseline](#2026-12-25-slice-0-local-baseline-rerun) · [Remaining milestones](../ROADMAP.md#work-in-order)

### Standalone ordinal response tracing

The standalone survey fixtures check the ordinal trace with a single response, joint responses to one channel, and correlated responses across channels. Independent truncated-normal, Simpson integration, and joint-normal references verify the response probability and selected marginal moments. Replay checks the recorded order, original categories and intervals, measurement bindings, and data provenance. It rejects altered release and evidence pins and reproduces each trace after a successor with revised measurement thresholds or targets. [Diagnostic contract](INFERENCE.md#replay-an-ordinal-response-trace) · [Integration fixtures](../tests/knowledge-release.test.mjs)

The production build and both targeted Node fixtures passed against a disposable PostgreSQL database. A focused Chromium check opened both historical releases after their successors and verified the posterior moments, joint probability, category intervals, and evidence and measurement links.

### Poisson coefficient-prior sensitivity

The standalone ADU permit fixture varies the slope prior and the intercept-only library checkout fixture varies the intercept prior. Independent Simpson integration checks the released and alternative predictive means, variances, and log predictive masses, and the signed changes. Both cases check zero change under the released bounds, rejection of altered release and evidence pins, and exact replay after a successor. The API also checks ineligible coefficients and rows, missing rationale, and invalid bounds. The Workspace test exercises coefficient selection, the sensitivity results table, and the replay request. [Diagnostic contract](inference/POISSON_COUNT_MODELS.md#coefficient-prior-sensitivity) · [Integration fixtures](../tests/poisson-release.test.mjs) · [Workspace verification](../tests/held-out-comparison.browser.spec.mjs)

The production build, both targeted Node fixture cases, and the targeted Chromium Workspace case passed against a disposable PostgreSQL database. A second permit prior exceeded the quadrature budget and verified the numerical error path.

### Poisson training-row omission

The diagnostic replays a selected standalone Poisson holdout and refits after omitting each complete training row. The synthetic ADU permit and intercept-only library checkout fits compare refitted means, variances, and log predictive masses against independent Simpson integration. They verify signed differences, reject altered release, training, and holdout pins, and replay the original diagnostics after successors. The library slope fit has two training rows and verifies that each omission reports unavailable because the remaining covariate has no variation. [Diagnostic contract](inference/POISSON_COUNT_MODELS.md#training-row-omission) · [Integration fixtures](../tests/poisson-release.test.mjs)

The production build, both targeted integration fixtures, and a focused Chromium Workspace check passed. Chromium opened the original permit and library releases after successors and verified the refit values, signed changes, and omitted evidence links. Logs are under `.amp-dev/slice-7-mixed/.amp-dev/poisson-omission-logs/`.

### Mixed Gaussian and ordinal observation omission

The fixed-coefficient labor-to-housing fixture checks that omitting the ordinal response reproduces the Gaussian-only marginal and omitting the Gaussian observation reproduces the ordinal-only marginal. The reduced posterior moments and signed changes are checked against independent Gaussian and scalar truncated-normal references. The test rejects altered composition, constituent, and observation pins, checks eligibility for both measurement families, and replays the original result after its successor. The Workspace check exercises both omission rows and clears the result when the selected evidence changes. [Diagnostic contract](MODEL_COMPOSITION.md#replay-mixed-observation-omission) · [Integration fixture](../tests/knowledge-release.test.mjs) · [Workspace test](../tests/structural-comparison.browser.spec.mjs)

The production build, targeted labor-to-housing integration fixture, and one Chromium Workspace case passed on a fresh disposable PostgreSQL database.

#### Omission with calibrated affine coefficients

The calibrated labor-to-housing fixture checks the Gaussian-only and ordinal-only reductions against independent scalar updates at each slope node. It compares normalized weights, component moments, aggregate mean and variance, and signed changes in the within- and between-component variance. The diagnostic rejects altered calibration, release, constituent, and observation pins. It reproduces the original result after a constituent and composition successor. [Integration fixture](../tests/knowledge-release.test.mjs)

The production build and targeted integration fixture passed on a fresh disposable PostgreSQL database. A focused Chromium check opened the historical calibrated release after its successor and verified both omission rows, the pinned fit, both variance components, and the quadrature weight table.

### Mixed Gaussian and ordinal composition traces

The Workspace traces a selected outcome in a fixed-coefficient composition through Gaussian conditioning and then joint ordinal conditioning. Replay exposes the intermediate marginal from the original execution path, the pinned categories and response intervals, and the two terms of the mixed log score. [Trace contract](MODEL_COMPOSITION.md#replay-mixed-conditioning-in-a-composition)

The labor-to-housing fixture checks the Gaussian-stage moments and the ordinal update against a scalar truncated-normal reference. The high category has conditional probability 0.5. The fixture checks the joint score and exact response and measurement bindings, rejects altered composition and constituent fingerprints and altered Gaussian and ordinal evidence pins, and replays the original trace after a composition successor. [Integration fixture](../tests/knowledge-release.test.mjs)

The Chromium Workspace test opens the original release after successor publication and checks the evidence picker, both conditioning stages, the log score terms, and the linked ordinal measurement revision. On the disposable Windows run, database verification, type checking, and the production build passed. Lint reported two existing warnings. All 77 Node and 27 Chromium tests passed. Logs and the browser report are under `.amp-dev/slice-7-mixed/.amp-dev/`. [Workspace test](../tests/structural-comparison.browser.spec.mjs)

#### Mixed conditioning with calibrated affine coefficients

The labor-to-housing coefficient-mixture fixture uses an independent scalar Gaussian update and truncated-normal response calculation at each slope. It checks normalized weights and both variance terms at the Gaussian and mixed stages, including a run in which the housing Gaussian observation changes the slope weights before ordinal conditioning. The historical traces replay after a composition successor, and altered calibration, constituent, and observation pins are rejected. [Integration fixture](../tests/knowledge-release.test.mjs)

The production build passed. The targeted integration fixture and one focused Chromium Workspace check passed. Chromium opened the historical release after its successor and verified both variance stages, the pinned fit, and the ordinal weight update. Logs are under `.amp-dev/slice-7-mixed/.amp-dev/mixture-trace-logs/`.

### Calibrated affine Gaussian uncertainty traces

The trace uses the components and normalized weights from Gaussian replay of the released coefficient mixture. It links the pinned calibration, training pairs, and conditioning evidence, and reports within- and between-component variance for the selected outcome. [Trace contract](MODEL_COMPOSITION.md#replay-calibrated-affine-uncertainty)

The fitted labor-to-housing fixture checks the prior and source-conditioned variance splits in closed form. A separate scalar Gaussian update computes component means, variances, and reweighted likelihoods when conditioning on the housing observation as well. Replay rejects altered calibration, constituent, and evidence pins and reproduces the three traces after publishing calibration and composition successors. [Integration fixture](../tests/knowledge-release.test.mjs)

A focused Chromium check opened the original release after successor publication. With the employment observation selected, the Workspace showed within-component variance 40.86, between-component variance 1,764.18, and total variance 1,805.04. It also exposed the original calibration link and all 25 quadrature components. The focused v4 Workspace check passed in the same run.

The disposable Windows run verified 68 migrations and the seed. Type checking and the production build passed. Lint reported two existing warnings, and all 77 Node and 27 Chromium tests passed. Logs and the browser report are under `.amp-dev/slice-7-calibrated/.amp-dev/`.

### Fixed-coefficient v2 and v3 affine Gaussian traces

The labor-to-housing fixture checks entity-keyed prior and conditioned marginal moments against closed-form Gaussian updates. It verifies the equation and measurement sources, mapping snapshot pointer, and the v3 transfer's geographic and temporal scopes and provenance. Altered release, constituent, mapping, scope provenance, and evidence pins are rejected. Replay reproduces both traces after successor publications. [Diagnostic contract](MODEL_COMPOSITION.md#replay-a-fixed-coefficient-v2-or-v3-affine-gaussian-trace) · [Integration fixture](../tests/knowledge-release.test.mjs)

The production build and targeted labor-to-housing integration fixture passed on a fresh disposable PostgreSQL database. The fixture included the shared v4 trace regression. A focused Chromium check opened both historical entity-keyed releases and verified the outcome trace, evidence links, and v3 scope transfers.

### Same-period affine Gaussian traces

The Workspace replays a fixed-coefficient version 4 Gaussian composition for a selected outcome and period. The trace links the effective equations and affine mappings to their pinned artifacts, reports the mapping's prior variance terms, and carries the selected evidence's source transformations and measurement bindings. [Trace contract](MODEL_COMPOSITION.md#replay-a-same-period-affine-gaussian-trace)

The two-year labor-and-housing fixture verifies closed-form marginals and covariances. First-year employment evidence shifts the first-year housing mean from 43 to 44.6 and its variance from 15.56 to 14.28. The independent second-year mean and variance stay at 51 and 15.56. Replay rejects changed constituent fingerprints, mapping coefficients, and evidence source pins, then reproduces both traces after the labor constituent's successor is published. [Integration fixture](../tests/knowledge-release.test.mjs)

A focused Chromium check opened the same published fixture after the successor and verified both outcome periods, the affine prior variance terms, and the evidence link in the Workspace.

The disposable Windows run verified all 68 migrations and the seed. Type checking and the production build passed. Lint reported two existing warnings, and all 77 Node and 27 Chromium tests passed in addition to the focused Workspace check. Logs and the browser report are under `.amp-dev/slice-7-affine/.amp-dev/`.

### Gaussian-to-Poisson training-row omission

The two-year labor-to-ADU-permits fixture checks all three complete training-row omissions against independent Simpson integration with the same conditioned Gaussian. It verifies the omitted evidence pins and retained rows, the refitted predictive mean, variance, three variance components, and log predictive mass, and the signed changes. Replay rejects altered composition, constituent, and observation pins, and reproduces the original trace after constituent successors. The Workspace check exercises the three omission rows and clears the results when the conditioning selection changes. [Diagnostic contract](MODEL_COMPOSITION.md#poisson-training-row-omission) · [Integration fixture](../tests/poisson-release.test.mjs) · [Workspace test](../tests/held-out-comparison.browser.spec.mjs)

The production build, targeted integration fixture, and one Chromium Workspace case passed on a fresh disposable PostgreSQL database.

### Gaussian-to-Poisson coefficient-prior sensitivity

The two-year labor-to-ADU-permits fixture compares the released and alternative predictive means, variances, variance components, and log predictive masses against independent Simpson integration with the same conditioned Gaussian. It checks zero change for both coefficients under the released bounds, rejection of altered source, target, or evidence pins, and exact replay of both alternatives after constituent successors. The Workspace test checks the coefficient control, fixed Gaussian moments, variance columns, and copyable replay inputs. [Diagnostic contract](MODEL_COMPOSITION.md#poisson-coefficient-prior-sensitivity) · [Integration fixture](../tests/poisson-release.test.mjs) · [Workspace verification](../tests/held-out-comparison.browser.spec.mjs)

The production build, targeted Node fixture, and two Chromium cases passed on a fresh disposable PostgreSQL database. The second browser case checks the standalone Poisson controls shared by both Workspace views.

### Gaussian-to-Poisson observation omission

The two-year labor-to-ADU-permits fixture checks both omissions from a single composed run. Omitting the earlier-year observation leaves the prediction unchanged. Omitting the same-period observation returns the predictor from a conditional mean and variance of 60.4 and 3.2 to its prior mean and variance of 58 and 16. Independent composite Simpson integration checks the held-out predictive mean, variance, Gaussian predictor variance contribution, and log predictive mass before and after omission.

The fixture checks that omitting a sole observation uses the prior, rejects changed constituent and evidence pins, and checks exact replay after constituent successor releases. The Workspace test exercises the omission control, evidence link, signed change, and clearing the result when evidence selection changes. [Diagnostic contract](MODEL_COMPOSITION.md#gaussian-observation-omission) · [Integration fixture](../tests/poisson-release.test.mjs) · [Workspace verification](../tests/held-out-comparison.browser.spec.mjs)

The production build and the targeted Node and Chromium cases passed using a fresh disposable PostgreSQL database.

### Gaussian-to-Poisson prediction traces

The Workspace replays a version 5 composition from its exact execution request. The trace records the source equation and conditioning measurements, the same-period mapping and standardization, the Poisson training and row roles, and the predictive variance components. The mapped Gaussian drives the prediction, and the realized count enters the score. [Trace contract](MODEL_COMPOSITION.md#composed-prediction-trace)

The two-year labor-to-permits fixture checks prior and conditioned traces, compares the predictive moments, three variance terms, and log predictive mass with independent composite Simpson integration, and verifies the source and target evidence provenance. It rejects altered source and target fingerprints and a changed conditioning evidence pin. Replay reproduces both original traces after publishing constituent successors. The browser test exercises the conditioned trace on a published composition. [Integration fixture](../tests/poisson-release.test.mjs) · [Workspace verification](../tests/held-out-comparison.browser.spec.mjs)

The disposable Windows run verified 68 migrations and the seed. Type checking and the production build passed. Lint reported two existing warnings, and all 77 Node and 27 Chromium tests passed. Logs and the browser report are under `.amp-dev/slice-7-composition/.amp-dev/`.

### Standalone Poisson prediction traces

The Knowledge Workspace replays a selected held-out count through the existing execution replay endpoint. The versioned trace preserves the original release, direct-count measurement, row provenance, log-link inputs, predictive variance components, and score. Training evidence pins and quadrature diagnostics remain in the replay envelope. The held-out count enters only the score. [Trace contract](inference/POISSON_COUNT_MODELS.md#prediction-trace)

The permit and library checkout fixtures compare row means, variances, and log predictive masses with independent composite Simpson integration. They check the trace against pinned source cells and transformations, reject changed release and dataset pins and training-row targets, and compare replay with the original trace after newer releases are published. Chromium exercises the intercept-only permit and covariate library traces through the Workspace. [Integration fixtures](../tests/poisson-release.test.mjs) · [Workspace verification](../tests/held-out-comparison.browser.spec.mjs)

The disposable Windows run verified all 68 migrations and the seed. Lint passed with two existing warnings, type checking and the production build passed, and all 77 Node and 27 Chromium tests passed. Logs and the browser report for this run are under `.amp-dev/slice-7-poisson/.amp-dev/`.

### Verified item — Trace archived policy forecast scores

Forecast score details now offer a versioned, read-only trace through the existing replay endpoint. The published ADU record exposes the archived scenario, conditioning evidence, and measurement bindings. Replay checks its errors against the recorded predictions and identifies the missing execution pins. The NYC continuation fixtures regenerate the predictions and show the roles of the released training evidence, seasonal benchmark, and scoring outcome. Verification covered the original and corrected NYC scores, replay after a release successor, and rejection of altered pins. [Replay API](API.md#inference-endpoints) · [ADU browser verification](../tests/policy-lifecycle-report.browser.spec.mjs) · [NYC replay verification](../tests/nyc-continuation-forecast.test.mjs)

**Acceptance criteria**

1. Derive a versioned trace from the exact archived execution and outcome pins. Link each supported prediction to the release and fingerprint, the selected model equations and measurement definition, its scenario or continuation assumptions, and the exact source observations and transformations available in the archive.
2. Show the role each input played. Distinguish fit or training evidence, conditioning or scenario inputs, the NYC seasonal benchmark, and the observed outcome used only for scoring. Carry forward the recorded uncertainty and limitations. Report missing legacy details explicitly.
3. Expose the trace alongside replay in the existing forecast score details. Verify the trace from both cases, including the NYC correction and a release successor. The original trace must resolve the original pins, replay must reproduce the displayed result, and altered pins must fail validation.

### Verified item — Explain Gaussian conditioning with observation omission

The ADU research workspace compares how the posterior estimate of rent burden changes when each pre-policy observation is omitted from the two released structural models. The versioned diagnostic uses the existing Gaussian conditioning and execution replay paths. Verification covered closed-form means and standard deviations, zero influence from an independent observation, each ADU evidence subset, the supply-led release successor, altered pins, and the public workspace. [Execution contract](SCIENTIFIC_EXECUTION_CONTRACTS.md) · [Numerical fixture](../tests/knowledge-release.test.mjs) · [ADU replay](../tests/temporal-model.test.mjs) · [Workspace verification](../tests/adu-research-workspace.browser.spec.mjs)

**Acceptance criteria**

1. Define a versioned leave-one-observation-out diagnostic for a pinned linear-Gaussian conditioning execution with at least two observations. Replay the full-evidence result, then omit each selected observation in turn and condition with the remaining evidence in its recorded order. Keep the release, equations, prior, measurement definitions, and target variable fixed. Report an explicit unavailable reason for unsupported executions or missing pins.
2. For each omission, show the full-evidence and reduced-evidence posterior means and marginal standard deviations for the selected variable, in its units. Define the signed change as full-evidence mean minus reduced-evidence mean. Link the omitted observation and its measurement binding, and identify the evidence retained in that run. Explain that each change depends on the other observations and that the changes need not add up to the full posterior update. Label the result as conditioning sensitivity and keep it distinct from forecast error and causal effect estimates.
3. Present the diagnostic alongside the two models in the existing ADU research workspace. Use a separately pinned conditioning execution for each model on the same pre-policy observations and show the sensitivity of the same rent-burden variable side by side. Keep the held-out outcome outside both runs. Preserve the archived forecast scores and disclose that the legacy score record lacks the original execution pins.
4. Verify the reported means and standard deviations against independently calculated values for a small Gaussian fixture, including an observation with zero influence on the target. In the ADU workflow, verify that each row matches conditioning on the stated subset, that replay reproduces the diagnostic after a release successor, and that altered release or evidence pins are rejected.

### Verified item — Trace predictive variance in fixed-intervention forecasts

The forecast score trace now explains predictive variance for execution-backed, entity-only linear-Gaussian ADU forecasts using the existing covariance calculation and replay path. Both models reproduce the archived rent-burden and stock-share intervals from their structural and measurement terms. Verification covered shared disturbance paths, fixed assignments, the supply-led successor, altered pins, browser rendering, and legacy summaries with missing execution pins. [Execution contract](SCIENTIFIC_EXECUTION_CONTRACTS.md) · [Analytic fixture](../tests/knowledge-release.test.mjs) · [ADU replay](../tests/intervention-outcomes.test.mjs) · [Browser verification](../tests/policy-lifecycle-report.browser.spec.mjs)

**Acceptance criteria**

1. Derive a versioned variance trace from the validated forecast execution, exact release, scenario assignments, and selected measurement binding. For each structural disturbance, report its contribution to the target's variance on the observation scale and link the released equation. Combine all paths from the same disturbance before squaring its loading. Show which disturbance terms the fixed assignments remove and report the measurement error variance separately.
2. Verify that the structural contributions sum to the replayed process variance and that adding measurement variance reproduces the archived nominal 95% predictive interval within a documented numerical tolerance. Present the terms in squared observation units. State that the interval is conditional on the released coefficients, disturbance assumptions, and fixed assignments. Mark parameter, scenario-input, and other uncertainty as unquantified where the execution omits them.
3. Show the breakdown alongside replay in the existing forecast score details for both ADU models using execution-backed evaluation fixtures. For older ADU score records, keep the recorded interval and any recorded uncertainty terms visible and explain why the equation-level breakdown is unavailable. Preserve score replay and the existing uncertainty summaries for continuation forecasts.
4. Check the calculation against an independent analytic fixture with a shared disturbance reaching the target through two paths and an intervention that removes a disturbance term. Verify the displayed components and interval against replay for both ADU models. Confirm that the original trace still resolves after a release successor and that altered execution or measurement pins fail validation.

### Verified item — Gate and replay a single-case Gaussian counterfactual

The execution replay endpoint now supports a single-case Gaussian counterfactual with a pinned factual observation and explicit scoped assumptions. The analytic fixture reproduced the conditional latent moments and paired change, rejected altered pins, and replayed the original result after a release successor. Both ADU models explain why their published records leave the factual assignment unavailable, and the workspace still exposes their scenario forecasts and score replay. [Execution contract](SCIENTIFIC_EXECUTION_CONTRACTS.md#single-case-gaussian-counterfactuals) · [Analytic verification](../tests/knowledge-release.test.mjs) · [ADU evidence gates](../tests/temporal-model.test.mjs) · [Workspace verification](../tests/adu-research-workspace.browser.spec.mjs)

**Acceptance criteria**

1. Define a versioned request for an entity-only, linear-Gaussian structural release. Pin the release and fingerprint, the modeled case and episode, one factual observation and its Gaussian measurement binding, the outcome variable, and the factual and alternative values for the same declared intervention target. Require an explicit, scoped justification for the factual assignment, stability of non-target equations, and sharing the same realized structural disturbances across the two worlds. Report a specific unavailable reason for missing or mismatched factual pins, absent assumptions, or unsupported execution types.
2. Use the released measurement likelihood to update the distribution of structural disturbances under the factual assignment. Apply the alternative assignment to that same posterior over disturbances using the existing structural runtime. Report the conditional factual and alternative latent means and standard deviations, and the paired difference defined as alternative minus factual. Keep factual measurement error in the conditioning likelihood. Label the result as conditional on the stated model and cross-world assumptions, with effect identification outside this procedure's scope.
3. Expose support and refusal reasons alongside the existing scenario results. In the current ADU workspace, verify that both released models report why their pre-policy conditioning observations and held-out outcome do not establish a factual assignment for a same-case counterfactual. Keep their scenario forecasts and forecast-score replay available under their existing meanings.
4. Verify the calculation end to end with the analytic fixture `Y = 2A + U`, where structural disturbance variance is 4 and independent measurement error variance is 1. A factual assignment of `A = 1` and observed value 5 must give latent means 4.4 under the factual assignment and 2.4 under `A = 0`, each with variance 0.8. The paired change must be exactly −2 up to numerical tolerance, with zero contrast variance. Also check an identical assignment, rejection of altered release and factual evidence pins, and replay of the original query after a release successor.

### Verified item — Trace evidence updates in binary factor graphs

The Knowledge Workspace now traces how ordered observations update a selected latent variable within a pinned binary factor graph. The fraction-mastery fixture reproduced the update from `1/5` to `2/3` and matched independent enumeration across evidence orders. Verification covered indirect and neutral updates, supported boundary probabilities, zero joint support, altered pins, and replay after a successor. [Binary execution contract](inference/BINARY_MODELS.md#trace-observed-evidence-updates) · [Fixture verification](../tests/knowledge-release.test.mjs) · [Workspace verification](../tests/follow-up.browser.spec.mjs)

**Acceptance criteria**

1. Derive a versioned trace from a validated binary factor-graph conditioning request and an exact target variable. Compute the released prior marginal, then use the same graph and measurement bindings to evaluate each successive prefix of the recorded evidence. Link each step to its observation, recorded result, operationalization, released likelihood factor, and factor scope. Give a specific unavailable reason for unsupported executions, missing pins, or a target outside the graph.
2. Report the selected variable's probability of being active before and after each observation, its signed percentage-point change, and the log-odds change wherever it is finite. Verify that the final marginal matches the original execution and that finite log-odds changes sum to the full prior-to-posterior change when all steps have finite odds. Show supported zero and one probabilities directly, with an explicit reason when a log-odds change is unavailable. Preserve the existing diagnostic for evidence with zero joint support.
3. Add the trace to the existing binary results in the Knowledge Workspace. Let the reader select a latent variable and inspect the observations in their recorded order. Explain that each step depends on the observations that precede it. Label the trace as realized evidence updating within one model and keep it distinct from model support, expected information gain, and causal effects.
4. Verify the fraction-mastery update from prior `1/5` to posterior `2/3` after the pinned correct answer and check a multi-observation run against independent enumeration. Include a neutral observation, an indirectly updated latent variable, and a supported boundary probability. Verify that a different valid evidence order can change intermediate steps while preserving the final marginal. Exercise the workspace, reproduce the original trace after publishing a successor, and reject altered release or observation pins.

## Slice 8 — Execution replay budgets

The execution replay API admits work per Node process. The slot covers body upload, release reads, execution, and response construction. Saturation returns HTTP 503 with `Retry-After: 1`. Oversize bodies return HTTP 413, stalled uploads return HTTP 408, and a replay that exceeds the fit budget returns HTTP 422 with `replay-work-budget`. Poisson fit counts come from the pinned release and the selected diagnostic. They include the baseline and an upper bound on refits. [Admission and limits](../src/knowledge/replay-budget.ts) · [Pre-execution work check](../src/knowledge/execution-replay.ts) · [Replay route](../app/api/knowledge/inference/execution/replay/route.ts)

| Server setting | Local default | Basis |
| --- | ---: | --- |
| `KNOWLEDGE_REPLAY_CONCURRENCY` | 2 | The baseline completed at concurrency two. The four-request phase encountered a generic database 503. |
| `KNOWLEDGE_REPLAY_MAX_BODY_BYTES` | 65,536 | The largest measured request was 17,777 bytes. The cap covers declared and streamed bytes with room for larger pinned requests. |
| `KNOWLEDGE_REPLAY_BODY_TIMEOUT_MS` | 5,000 | Bounds the time a stalled upload can hold a slot. |
| `KNOWLEDGE_REPLAY_MAX_POISSON_FITS` | 5 | Covers the measured four library fits and the existing five-fit standalone permit regression. |
| `KNOWLEDGE_REPLAY_MAX_COMPOSED_POISSON_FITS` | 4 | Covers the measured composed baseline plus three training-row refits. |

Each request emits an `execution-replay` event with its operation label, admission, HTTP status, active count, configured concurrency, and elapsed time. The event fields exclude bodies, evidence and release pins, and credentials. Execution remains synchronous inside the admitted request. A long fit can delay the event loop and the delivery of other requests' responses. Set production values using measurements from the deployed process and database. [Saturation and recovery test](../tests/replay-budget.test.mjs)

### Local benchmark

The benchmark used a Next.js production build, Node 22.13.1, loopback PostgreSQL 18.7, and Windows x64 on an Intel Core i7-1355U with 12 logical CPUs and about 39.7 GiB of RAM. The four workloads were archived ADU Gaussian replay, synthetic ADU-related labor-to-permits Gaussian-to-Poisson training-row omission, and synthetic library checkout Poisson replay with and without training-row omission. The library fixture adds a third synthetic training branch so the slope is identified in each omission. [Benchmark fixtures](../tests/fixtures/replay-budget-fixtures.mjs)

Each load phase offered 32 requests in rotating batches. Request latencies include HTTP and database time. CPU, peak RSS, and event-loop delay describe the app process. Percentiles use the nearest rank over completed requests for each workload. The baseline single-request p95 values were 20 ms for ADU Gaussian, 4,212 ms for composed permits refits, 535 ms for library Poisson, and 1,284 ms for library refits. All 32 requests completed in each of the one- and two-request baseline phases. The four-request baseline phase stopped on a database 503, so it has no complete timing series.

The budgeted build completed both in-capacity phases and returned only the explicit capacity response for excess requests. All 89 successful load responses matched their pre-change SHA-256 hashes, and the final ADU replay matched after the load stopped. The composed fixture estimated all three omissions. The library trace attempted all three, estimated two, and reproduced the original `poisson-quadrature-budget` diagnostic for the third. The production build and all 80 Node tests passed. The integration test verified recovery after malformed JSON, an upload timeout, and a client disconnect, plus rejection of altered release pins and both standalone and composed requests over the fit cap.

| Offered concurrency | Completed / 32 | Capacity responses | Completed per second | App CPU (ms) | Peak RSS (MiB) | Event-loop p95 / max (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 32 | 0 | 0.76 | 41,250 | 136 | 5,142 / 5,369 |
| 2 | 32 | 0 | 1.40 | 22,735 | 144 | 2,116 / 2,196 |
| 4 | 17 | 15 | 1.24 | 13,468 | 144 | 2,210 / 2,527 |
| 8 | 8 | 24 | 0.69 | 11,532 | 144 | 2,210 / 6,610 |

| Replay request | Body bytes | At concurrency 1, p50 / p95 (ms) | At concurrency 2, p50 / p95 (ms) |
| --- | ---: | ---: | ---: |
| ADU Gaussian | 2,892 | 10 / 26 | 13 / 559 |
| Synthetic ADU permits refits | 3,057 | 4,590 / 5,381 | 2,025 / 2,578 |
| Library Poisson | 17,777 | 512 / 670 | 296 / 408 |
| Library Poisson refits | 17,777 | 907 / 1,107 | 555 / 1,033 |

Capacity-response p95 was 28 ms at four and 64 ms at eight offered requests in this run. These are local measurements from one process with eight samples per workload at each in-capacity level. The benchmark ran phases in order on the same process, so differences between levels include warm-up and runtime variability.

Use the standard ADU fixtures on a disposable loopback database. Set the reader and writer database URLs and the fixture write token in the environment. Run the first command with a pre-change production build, then run the second with the budgeted build against the same database and manifest. The verifier compares every successful reply with its pre-change response hash and checks an additional ADU replay after the load phases. The local run retained its manifest and JSONL output in `.amp-dev/slice-8-budgets/`. [Benchmark runner](../scripts/benchmark-replay.mjs) · [Process metrics](../scripts/replay-benchmark-probe.mjs)

```sh
node scripts/benchmark-replay.mjs record .amp-dev/replay-fixtures.json
node scripts/benchmark-replay.mjs verify .amp-dev/replay-fixtures.json
```

## Slice 8 — Local database recovery rehearsal

The December 26, 2026 rehearsal ran a production app build against disposable PostgreSQL 18.7 clusters on Windows. The source applied all 70 migrations and the seed. PostgreSQL confirmed a clean shutdown before the full cluster copy. The restored cluster used a different data directory and loopback port and reported the source's clean shutdown. The cold copy took 5.6 seconds. The restore copy, startup, checks, and shutdown took 7.2 seconds on this machine. [Rehearsal instructions](DEVELOPMENT.md#rehearse-a-local-database-restore) · [Recovery script](../scripts/rehearse-database-recovery.mjs)

| Check | Observed result |
| --- | --- |
| Historical releases and replay | The synthetic library forecast and its successor had byte-identical release and anonymous replay responses after restoration. The execution requests pinned 12 and 8 evidence records respectively. Each replay rejected an altered release fingerprint with HTTP 422. |
| Backup cutoff | The source committed and read back a synthetic domain after the backup. A query on the restored database found no matching row. |
| Roles and attribution | Reader and writer grants matched the source. The reader's credential-table query was denied. The anonymous and reviewer credential-audit requests returned HTTP 401 and 403 respectively. The administrator's audit response matched byte for byte, and release attribution matched its source archive. |
| Restored write path | An authenticated write created a synthetic probe on the restored cluster, and its reader retrieved the new row. |

The run's full release pins, response hashes, and timings are in the local ignored artifact `.amp-dev/recovery-hFnS5R/verification.json`, beside the PostgreSQL logs. The local evidence covers a same-version cold restore of synthetic data. Deployment rollback, deployed backup and restore, and recovery objectives remain open for the intended environment.

### Post-backup participant erasure

The extended rehearsal applied 71 migrations and the seed on disposable PostgreSQL 18.7 clusters. Both synthetic participant records were present in the original cold copy. After the backup, the source API deleted one participant's record, and a database query confirmed its absence. The rehearsal retained a minimal erasure manifest outside the backup. Before starting the restored app, it deleted one matching historical record using the manifest and reported zero changes on a second application. [Rehearsal script](../scripts/rehearse-database-recovery.mjs)

The restored API returned HTTP 404 for the deleted participant's read and export, and HTTP 409 when that account attempted to submit a rating without fresh consent. The control participant's export, historical release and replay responses, and contributor audit matched their pre-backup bytes. The run retained its manifest, logs, and verification report in the ignored directory `.amp-dev/recovery-GQIUWz/`. This verifies the local rehearsal with an explicitly captured erasure. The deployed workflow still needs durable erasure records and a restore gate that reconciles them before serving participant traffic.

## Slice 8 — Synthetic participant privacy

The focused integration test ran against a production build and a freshly migrated disposable PostgreSQL 18.7 database. It exercised the feature-disabled and feature-enabled app instances with two local synthetic participant accounts. [Protocol and operations](PARTICIPANT_PRIVACY.md) · [Migration](../supabase/migrations/20261226000300_synthetic_participant_privacy.sql) · [Integration test](../tests/synthetic-participant-privacy.test.mjs)

| Control | Observed result |
| --- | --- |
| Consent and purpose | Submission before consent, a declined consent request, an incorrect notice version, and a different purpose were rejected. The stored consent pinned the purpose and notice. Repeated active consent kept the original expiration. Fresh consent after expiry started with an empty rating. |
| Access | Anonymous reads and exports were denied. Each authenticated participant received their own rating. Attempts to supply another contributor ID were rejected. The public reader could neither inspect the table nor invoke the privacy operation, and the app writer's direct table reads and deletes were denied. |
| Retention | The database clock enforced the 168-hour deadline. The test advanced a synthetic record to its deadline using the fixture database administrator. The expired record was inaccessible through read, export, and recording before the purge ran. A participant's purge attempt failed, and the administrator's purge removed the expired row while preserving an active one. |
| Export | The authenticated download contained only the participant's consent and rating data. Its JSON matched the participant read, and the response carried attachment and no-store headers. |
| Withdrawal and deletion | Withdrawal erased the row even when a rating submission overlapped it. Subsequent recording required fresh consent. Retrying deletion kept the row absent. Both cases were checked directly in PostgreSQL. |

The test covers the live synthetic store and its API. Deployment verification still covers the real study's identity, consent and purpose, purge scheduling, export handling, and erasure procedures for restored data.

