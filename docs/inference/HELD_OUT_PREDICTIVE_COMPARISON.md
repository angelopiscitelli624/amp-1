# Slice 4 decision — Matched held-out predictive comparison

**Status** — Accepted 2026-12-20. The initial Slice 4 comparison is implemented for Poisson and linear-Gaussian releases.

## Decision

Start Slice 4 with a versioned held-out predictive comparison record for two immutable releases. Both candidates predict the same observed outcomes under a frozen evaluation protocol. Each family supplies its predictive scores through its own adapter. The shared record verifies comparability, preserves the individual scores and diagnostics, and uses the existing comparison replay endpoint and execution records. [Execution and comparison contracts](../INFERENCE.md#scientific-execution-contracts)

The [Poisson permit comparison](POISSON_COUNT_MODELS.md#acceptance-and-limits) supplies the first fixture. Use the released intercept-only and prior-year-rate models with their common training and holdout rows. Exercise the same record with two linear-Gaussian releases predicting a continuous outcome under the same observation definition and measurement protocol. Each fixture compares candidates within its own outcome and scoring protocol.

## Protocol and results

- Freeze the prediction target and observed definition revision, population, geography, reporting period, units, measurement semantics, ordered holdout evidence, and training/holdout assignment before scoring. Require matching holdout records and measurement semantics in v1. Allow model-specific predictors when each was available at the forecast cutoff and derived independently of the held-out outcomes. Verify that each prediction was conditioned on training evidence only. Record candidate-specific training evidence, priors, and frozen preprocessing so the evaluation can be repeated.
- Use sums of pointwise log posterior predictive **masses** for count outcomes and log predictive **densities** for continuous outcomes, with the scoring rule, outcome scale, and aggregation pinned. A predictive density is comparable across candidates when the observation definition, measurement scale, and units match. Evaluate every row under both candidates. Give each row equal weight in v1 and preserve individual contributions, totals, paired score differences, and the evaluated row count. Show missing or failed predictions explicitly. Withhold a paired aggregate when any required outcome lacks a comparable prediction.
- Preserve per-candidate predictive uncertainty in its original units. For Poisson, retain conditional count variation, coefficient uncertainty, and the direct-count assumption separately. For Gaussian predictions, retain measurement error and the propagated uncertainty supported by the execution. Identify unavailable components explicitly and carry numerical diagnostics separately from scientific uncertainty. A paired score difference describes this holdout. Claims about performance beyond it require a validation design that accounts for temporal or geographic dependence.
- Record both release fingerprints, the exact candidate execution requests or equivalent verified prediction inputs, the ordered holdout evidence pins, and the scoring implementation version. Replay under the same versions and verify the pins before recomputing the scores. Preserve ties or conflicting row-level results so analysis can report them alongside the aggregate.

## Run and replay

Submit a plan to `POST /api/knowledge/inference/comparison`. The existing GET route retains its original behavior.

| Plan field | Required value |
| --- | --- |
| `forecastCutoff` | A `YYYY-MM-DD` date after the training reporting periods have ended and before every holdout reporting period begins. Training reporting periods may end on the cutoff date. |
| `holdoutEvidenceIds` | The exact ordered list of dataset evidence IDs to score for both releases. For Poisson, use the order frozen in both releases. |
| `numerator`, `denominator` | Each candidate supplies a `release` with `id` and `snapshotSha256`, plus an `availabilityRationale` stating how training data, predictors, model parameters, and preprocessing were frozen at the cutoff and kept independent of the holdout outcomes. |
| `trainingEvidenceIds` in a candidate | Required for linear-Gaussian conditioning. Poisson uses the training assignment embedded in the release. |
| `preOutcomeRelease` in a candidate | Optional. Supply the exact earlier release pin with `id` and `snapshotSha256` for both candidates to verify frozen standalone Gaussian models before scoring. |
| `validation` | Optional. Use `{"kind":"grouped-geography"}` for descriptive geographic groups. Add `samplingRationale` to explain why the groups can be treated as independent and exchangeable, conditional on the frozen fits and reporting periods. |

The service checks complete observation coverage, reporting periods, available structured collection periods, and overlap in identifiable source cells. The availability rationale is a scientific declaration. Dataset snapshots do not generally establish historical availability or reveal how source-supplied predictors or fixed parameters were constructed.

The response records each outcome pin with its measurement protocol and each candidate's exact conditioning request. Release pins preserve model parameters, priors, measurement revisions, and preprocessing. Gaussian scores use each outcome's marginal predictive distribution given the training evidence. The variance is the sum of the projected posterior variance and measurement variance. Coefficient uncertainty is unavailable for the fixed-coefficient Gaussian backend. Poisson uses the released posterior predictive mass and retains count variation, coefficient variance, and zero measurement variance under the direct-count assumption.

Each row reports both predictions and their numerator-minus-denominator log score difference. Failed or missing predictions carry diagnostics. A candidate total requires a prediction for every row, and the paired difference requires both candidates to cover every row. Differences describe predictive performance on the supplied holdout.

### Verify pre-outcome Gaussian releases

Publish each pre-outcome release with its structural model, measurement models, model-fitting provenance where applicable, and only the ordered conditioning evidence. Record the two release pins in the preregistered protocol. When the outcome evidence is eligible, publish a later evaluation release in the same framework for each candidate. Its only addition to the executable evidence selection is the requested holdout evidence.

Submit the evaluation release as `release` and the recorded frozen release as `preOutcomeRelease` for each candidate. Before scoring, the service checks exact model and measurement revisions, unchanged fitting provenance, ordered conditioning evidence, and the selected additions. The returned plan retains both earlier pins and repeats the verification on save and replay. Study records establish when the candidate specifications were frozen and when outcomes were accessed. The service verifies the pinned releases and their agreement. [Fraction study protocol](../../research/fraction-strategy-study-protocol.md#preregister-and-evaluate)

The Workspace result and archived report show each model's frozen and evaluation releases together under **Pre-outcome release provenance**. The report displays each recorded snapshot fingerprint beside its link to the exact release record.

#### Freeze the cutoff and cohort with the releases

When publishing both frozen releases, supply the same `holdoutRegistration` with `forecastCutoff`, the score-free `timing` projection, and an ordered `outcomes` array of `{ rowKey, coverage }`. Use one declared outcome per score-free evaluation key. Each coverage record pins the population definition, geography, temporal resolution, and reference period. The score-free checker validates the selected date and cohort. The release stores the cutoff, timing summary, and declared outcome scopes. Keep detailed timing rows with the study records and use only approved public outcome keys in the registration.

The `timing` field also accepts a score-free custodian attestation. The outcomes must match its approved keys in order. The frozen timing summary retains the attestation reference and aggregate quality counts. [Attestation input](../../research/fraction-strategy-study-protocol.md#check-aggregate-custodian-timing)

Submit the registered releases as both candidates' `preOutcomeRelease` pins. Before scoring and again on replay, the service checks that the registrations agree, the plan uses the exact registered cutoff, and the selected rows match the registered order and coverage. The existing model, measurement, and conditioning evidence checks still apply. [Score-free timing format](../../research/fraction-strategy-study-protocol.md#check-score-free-timing-locally)

The saved Workspace result and archived report show the registered cutoff, eligible date range with both endpoints marked, study time zone, timing source, and ordered outcome scopes under **Frozen holdout registration**. For custodian attestations, they also show the attestation reference and the counts of unresolved missing keys, unresolved duplicate keys, and records excluded for timing. The report reads this registration from the archived comparison’s exact frozen release pin.

### Geographic groups and paired uncertainty

Grouped validation retains the same cutoff, executions, and equal-weighted paired total. It assigns each outcome to its pinned geography and sums the paired differences within each geography. Dependence across rows within a group is allowed. Group membership follows the ordered evidence pins and is recorded in version 2 comparison inputs alongside the uncertainty method. The workspace displays the contributing row count and paired total for each group.

The linear-Gaussian fixture uses separate latent states for three geographies and one observed index definition. Exact time-indexed measurement channels bind the index to the corresponding geography and year. The fixture independently computes each predictive log density and the paired sampling variance from two holdout years per geography. It also checks that a duplicate binding for the same geography is rejected and that the saved result replays after a successor release.

With a recorded sampling rationale, a complete set of predictions, at least two groups, a common reporting-period schedule, and distinct identifiable outcome source cells across groups, the report estimates the evaluation-sampling variance of the paired total as the number of groups times the sample variance of their paired totals. The standard error is its square root. This describes variability across comparable samples with the same number of geographic groups, conditional on the frozen executions and periods. Refitting, shifts in reporting periods, and dependence between geographies require separate validation designs. An observed zero reflects equal group differences in the sample. Without the stated design conditions, the report gives a reason the estimate is unavailable and retains all computable scores.

Submit the returned `inputs` object to `POST /api/knowledge/inference/comparison/replay`. Replay checks the release fingerprints, backend identities, execution evidence, ordered holdout pins, scoring version, and any recorded group membership and method before recomputing. Version 1 and 2 archives retain their original result shapes. A successor release does not change the original inputs.

### Compare a Gaussian-to-Poisson prediction with an intercept-only baseline

Open a published version 5 composition and choose **Compare holdout predictions**. Select an intercept-only Poisson baseline from the domain of the composition’s Poisson constituent. The candidates must pin the same count measurement revision, held-out count and exposure, and training counts and exposures. The comparison scores only the row selected by the composition.

For the same API workflow, submit the version 5 release as the `numerator` and the baseline as the `denominator` to `POST /api/knowledge/inference/comparison`. Set `holdoutEvidenceIds` to the single count evidence ID in the composition. The numerator can include an ordered `gaussianConditioningEvidenceIds` list for released source measurements. Supply the cutoff and both availability rationales. Grouped validation applies to the multi-row comparison protocols.

The outcome period must start after the cutoff. Training evidence and any selected Gaussian observations need both a reference period and a recorded collection period ending by the cutoff. The held-out exposure also needs a collection period ending by the cutoff. It can describe planned exposure during the outcome period. Forecast inputs that reuse the held-out outcome or its identifiable source cells are rejected. The recorded holdout covariate verifies the mapping scope. The prediction uses the Gaussian state in its place.

Version 3 comparison inputs record the shared exposure and its availability, mapping and source model assumptions, Gaussian measurement bindings, release fingerprints and both execution requests. The signed difference is the composed log predictive mass minus the baseline log predictive mass for the selected count. The result labels conditional count, coefficient and Gaussian predictor variance separately. A numerical failure on either side withholds the difference and carries the original diagnostic. Save and replay through the existing holdout archive.

## Save and reopen

Publishers can save a result from the workspace with a title, source, and rationale. The archive records the authenticated publisher and uses the same replay implementation to recompute the submitted inputs before storing an immutable result. The archive keeps the original release order, scores, uncertainty, and diagnostics.

| Request | Result |
| --- | --- |
| `POST /api/knowledge/held-out-comparisons` | Save using `id`, `title`, the exact recorded `inputs`, `source`, and `rationale`. Retrying an identical save under the same ID and contributor returns the original archive entry. |
| `GET /api/knowledge/held-out-comparisons?releaseId=<release-id>` | List saved comparisons involving either side of the original pair. |
| `GET /api/knowledge/held-out-comparisons?id=<saved-id>` | Open the saved result and publication provenance. |
| `GET /api/knowledge/held-out-comparisons?id=<saved-id>&replay=true` | Recompute from the saved inputs and report whether the full result matches the archived snapshot. |

After publishing a successor, reopen either original release from **Scientific releases** and select the comparison under **Saved holdout comparisons**.

## Alternatives and follow-up

The existing [model-support comparisons](../../src/knowledge/mixed-comparison.ts) use marginal evidence and model priors to answer a posterior-support question. They retain their scoring and replay semantics. The [observed-minus-forecast and interval-coverage records](../../src/knowledge/forecast-score-comparison.ts) remain available for point error and calibration questions. Held-out log scores use the assigned predictive distribution, which fits the initial count and continuous examples. Retain metric types and their scientific purposes as the comparison contract grows.

Revisit admissible comparisons when a case demonstrates an explicit, validated mapping between target scopes, measurements, or units. Repeated training and evaluation splits, unequal geographic panels, and dependent geographic or temporal blocks require distinct sampling procedures.
