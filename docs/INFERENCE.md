### Scientific execution contracts

Use release-defined binary factor graphs or linear-Gaussian structural models for new studies. Both run through `runInference` and return a versioned method, compiler, release reference, ordered evidence, posterior, and evidence score. The posterior carries binary state probabilities or Gaussian means and covariance. Binary scores are natural-log probabilities. A zero-probability model in a comparison has a null log probability and null marginals. Gaussian scores are natural-log densities in the released measurement units.

| Artifact | Pinning rule |
| --- | --- |
| Model | Use the published release UUID and snapshot SHA-256. The release freezes the graph, executable factors or structural model revision, and measurement specifications. |
| Binary measurement | Use immutable observation UUIDs. Each observation names the exact operationalization UUID frozen in the release. Compile from the release's copy of the procedure. |
| Gaussian measurement and dataset | Use the calibration and evidence IDs frozen in each release. The evidence identifies an exact dataset version and source SHA-256, target definition revision, transformation, and source cells. |
| Forecast | Use the archived registration UUID. Its snapshot preserves the ordered model release references, anchor evidence, scenario, outcome definition, predictions, and scoring rule. An amendment creates a new registration linked to its predecessor. Reviews use the archived predictions and pin the outcome evidence. |

The binary and structural model comparison endpoints return an `inputs` record. Keep this JSON with any reported result and send it as the body of `POST /api/knowledge/inference/comparison/replay` to reproduce the comparison. Replay verifies the two release fingerprints and uses the recorded evidence order and scoring rule. It takes the prior from the record, including the rationale for equal default weights. A specified probability belongs to a release UUID, so swapping the two release pins reverses the Bayes factor and swaps model support while preserving the original prior and its rationale.

Version 1 binary comparison scores the joint evidence mass relative to each model's unconditioned partition. Version 1 Gaussian comparison scores the joint evidence density by sequential conditioning under matching released measurement calibrations. Both use the ordered numerator-to-denominator likelihood ratio and update model odds with the recorded prior. Keep the scoring version when archiving a comparison.

Structural retrospective evaluations and prospective outcome reviews expose `comparisonInputs` in the evaluation snapshot. Submit them to the same replay endpoint. Version 2 pins each candidate's `forecastExecution`, including the ordered anchor conditioning request, the exact released measurement binding, scenario changes, and the reference and intervention execution requests. Prospective evaluations take those pins from the original registration.

Version 2 replay conditions each original release on its pinned anchor evidence and re-derives the scenario assignments. It verifies the execution identities and released measurement binding, regenerates the predictive mean, interval, and variance components, and checks them against the archived summary before scoring the pinned outcome. Version 1 archives and registrations without forecast execution pins retain summary-based scoring replay. Both versions check release fingerprints and outcome evidence, including the dataset version and source fingerprint. Retrospective replay reports observed minus predicted. Prospective replay also reports absolute error and membership in the nominal 95% predictive interval. Forecast scoring compares predictions without model-prior weighting.

New shared model-support and forecast-score records include `metricContext` in their comparison inputs. Its independent version identifies the metadata contract.

| Field | Meaning |
| --- | --- |
| `metrics` | Each metric identifies the quantity it measures and a versioned calculation method. Model-support entries describe joint log evidence, relative evidence, and posterior model probabilities. Forecast-score entries describe signed error and, for prospective evaluations, absolute error and single-outcome interval membership. |
| `scope` | The metrics inherit the recorded evidence scope and the candidate release pins in the enclosing inputs. For datasets, scope includes the observed definition revision, dataset fingerprint and version, geography and period when structured coverage exists, row, unit, and transformation. For binary observations, scope identifies the operationalization and recorded response. A null coverage field indicates unrecorded structured coverage. |
| `validation` | Model-support records describe the shared-evidence eligibility procedure and identify predictive validation as unperformed. Forecast-score records identify the retrospective or prospective outcome procedure and the checks performed by the recorded replay version. |

The logical metric names are stable across result formats. For example, binary `logBayesFactor` describes `bayesFactor.logValue`, and `modelPosteriors` describes the two per-release `modelPosterior` values. Mixed log evidence also exposes a Gaussian marginal density and an ordinal probability conditional on the Gaussian observations. The evidence scope labels the observations used by each channel.

Replay reconstructs the context from pinned evidence and rejects differences in a supplied context. Version 1 inputs that predate the field replay with their original response shape, including when an archived comparison is checked for an exact match. Forecast replay evaluates each candidate against one observed outcome per score record. An interval-membership result describes that observation.

#### Comparison uncertainty

New comparison inputs pin `uncertaintyVersion: 1`. An `uncertaintyReport` identifies its target and reports measurement, posterior, parameter, process, structural, model-selection, construct, data-source, and predictive uncertainty separately. Each quantified component identifies its basis and supplies a quantity or a JSON Pointer into the comparison result. Unavailable components contain a reason. A quantified variance can be exactly zero, as under the direct-count measurement assumption.

| Record | Report location and interpretation |
| --- | --- |
| Binary, Gaussian, and mixed model support | The result-level report references released measurement calibrations, within-release posteriors, and model probabilities within the recorded pair. These probabilities describe model choice under the recorded priors. |
| Held-out prediction | Each candidate prediction reports its variance components and its total predictive variance in squared outcome units. Poisson separates expected conditional count variation from coefficient uncertainty. Gaussian propagates the conditioned state variance and adds released measurement variance. |
| Paired holdout difference | Grouped holdouts estimate evaluation-sampling variance and standard error for the paired total when independent, exchangeable geographic groups with a common schedule and complete predictions are justified. The report gives a reason when the estimate is unavailable. |
| Forecast score | Each forecast in the inputs reports its recorded nominal interval, measurement variance when archived, and projected structural disturbance variance when recorded in the generating forecast. Version 2 replay regenerates these quantities from the pinned execution. Version 1 replay checks that fully specified variances reproduce the stored interval. |

Predictive totals and intervals may already include several components. Treat them as summaries of those components. Replay respects the version recorded in each input and preserves the shapes of older archived results.

#### Fit and calibration diagnostics

New numerical diagnostic records use the shared metric context and uncertainty report. The metadata distinguishes training fit, held-out prediction, and tuning.

| Workflow | Scope and interpretation |
| --- | --- |
| Affine mapping calibration | Training and validation pair pins accompany RMSE, mean error, Student's t prediction intervals, and their coverage count. The uncertainty report identifies coefficient standard errors and covariance, residual variance, and prediction intervals separately. |
| Composed baseline–successor evaluation | Both releases use the same held-out pairs. The record identifies RMSE, mean log density, and interval membership. Each candidate reports residual variance, coefficient variance at the fixed predictors when propagated, and predictive intervals. |
| ADU control comparisons | The record distinguishes in-sample pre-policy fit and leave-one-pre-policy-year-out ridge tuning. New equal-weight panel records also define the trend-adjusted estimate, its nominal Student-t prediction-based interval, and the estimates for each control in the recorded order. The trend interval combines residual gap variation and uncertainty in extrapolating the pre-policy trend. The ACS sampling interval records survey error conditional on the comparison design. The forecast benchmarks record the signed treatment-estimate-minus-forecast difference and whether the pinned forecast change falls within that ACS interval, including either endpoint. Placebo ranks are descriptive comparisons, and causal identification has its own design review. |
| Poisson holdout diagnostics | Observed and expected zero counts and squared standardized residuals describe the frozen holdout. Approximate predictive summaries distinguish conditional count and coefficient variation under the direct-count measurement assumption. |

These records explicitly mark sampling uncertainty of evaluation diagnostics as unavailable. An individual outcome's prediction interval and a validation coverage count apply to different targets. Older snapshots retain their stored diagnostics, and replay of older inputs retains the original result shape.

Open **Metric scope, validation, and uncertainty** in the comparison workspace or in an outcome or fit report to see the pinned evidence, metric methods, and component-level uncertainty. Open **Calibration report** beside a compiled affine fit to inspect its exact calibration revision. Published composed comparisons have a read-only report at `/knowledge/comparison-reports?slug=<comparison-slug>`.

Completed binary intervention comparisons with verified forecasts expose `comparison.comparisonInputs`. The Brier metric context defines each model's mean squared probability error and the signed first-minus-second difference. Both use the same cohort, scoring operationalization, and paired validation procedure. Replay uses the frozen probabilities for the assigned arms and follows the release order in the replay request.

The paired Brier uncertainty report treats the original balanced assignment pair as the sampling unit. Set `brierPairSamplingRationale` when freezing a comparison study to record why the simulated pairs can be treated as independent and exchangeable. With that rationale, verified forecasts, and at least two complete balanced pairs with blinded outcomes, replay averages the two participants' paired loss differences within each block. The estimated variance of the grand mean is the sample variance of those block means divided by the number of pairs. The report exposes the standard error, records a quantified zero when the block means agree, and explains when the estimate is unavailable. The estimate is conditional on the frozen forecasts and the simulated design. A fresh or requested cohort records its own sampling rationale.

The uncertainty schema version in `comparisonInputs` requests the paired difference and its shared component report. Earlier inputs replay with their original result shape and metadata, including inputs with only the mean Brier definition or with no metric context.

New causal assessment snapshots record metric context separately for the pinned survey observation and its sampling error, each model's fixed-scenario predictions, each archived treatment contrast and conditional sampling interval, and the identification review.

#### Replay archived affine calibrations and causal assessments

Send the archive's `comparisonInputs` to `POST /api/knowledge/inference/comparison/replay`, or choose **Replay archived result** in its report. The endpoint returns the canonical `inputs`, the recomputed `snapshot`, and a `matches` flag comparing the full result with the stored snapshot.

- An `affine-calibration` input names an exact calibration ID and revision. Replay loads both pinned releases and the original ordered training and validation pairs, checks eligibility, fits the affine mapping, and recomputes its diagnostics. Method v1 retains the coefficient and error results it originally recorded. Method v2 also recomputes covariance and the held-out prediction intervals.
- A `causal-assessment` input names the immutable assessment ID. Replay recomputes both scenario predictions from the frozen releases and execution pins, or from the archived assignments and measurement binding for older scenarios. It rebuilds the survey panels and sampling errors from the pinned evidence, refits each treatment contrast, and repeats the identification classification using the recorded review judgments. The published estimand and interpretation remain part of the record.

Replay leaves the archived snapshots intact and retains the presence or absence of their original metric and uncertainty fields.

ADU comparison-group analyses expose `snapshot.comparisonInputs`. The replay endpoint recomputes difference-in-differences, synthetic control, or augmented synthetic control from the archived annual evidence panel, its sampling errors, and the control geography order. It returns the estimate, diagnostics, and forecast comparisons. It checks supplied diagnostic metadata against the archived metadata and preserves the earlier result shape when legacy inputs omit it. Both study replay records pin the archive UUID, scoring rule, and two release fingerprints. Reverse the `releases` array to reverse the model results while keeping the original cohort or control panel fixed.

Published binary measurement and directed-binary shorthand still compile into the exact factor backend. Their release inference endpoint retains its original response by default. Add `format=scientific-v1` to request the shared result shape. The release-pinned binary study workflow, structural retrospective evaluations, and prospective ADU registrations retain their domain-specific scoring rules.

#### Illustrative housing model comparison

The default housing comparison and overview responses retain the original fixtures and result shape. Request `GET /api/knowledge/inference/comparison?scenario=both&format=scientific-v1` for the full result with shared metadata and uncertainty. The same format on `GET /api/knowledge/inference/model-comparison` includes an input record and report for each of the three scenarios.

Use **Replay pinned comparison** in the housing inference workspace or submit the returned `inputs` to `POST /api/knowledge/inference/comparison/replay`. Housing comparison inputs pin both release fingerprints in their supply and demand roles, the model and compiler versions, the fixture's variable priors and factor weights, the ordered simulated observations and their conditional likelihoods, and equal prior model weights. Replay loads the pinned releases and observations by ID and verifies the recorded inputs against the supported fixture configuration. Earlier default responses retain their original fields and scores.

Add `format=scientific-v1` to `GET /api/knowledge/inference/sensitivity` to include `metricContext` in the usual response. Its scope records the release fingerprints, the two stored signals, and the effective trial prior and likelihoods. The definitions identify the prior that equalizes posterior model probabilities, the evidence preference from the Bayes factor, and the posterior preference at the trial prior. The comparison thresholds are 1 and 0.5 respectively, with ties at absolute distances strictly below `1e-12`. These are diagnostics on simulated conditioning evidence. To reproduce a trial, reuse the two release IDs, the two evidence IDs, and the five values in `inputs`. The default response keeps its original shape.

Exact enumeration gives within-model marginal probabilities and posterior weights for the two compared models. The uncertainty report identifies these and the assumed observation likelihoods separately from unavailable components. The comparison conditions on simulated signals and records that it has no held-out predictive validation.

#### Shared inference and the ACS comparison

In the Knowledge Workspace, open a published structural release with Gaussian measurements and pinned evidence. In **Compare structural models**, choose a second release and shared observations. Enter the first release’s prior probability and a rationale, or leave both fields blank for 50/50. The results show each model’s prior and posterior support alongside the Bayes factor.

The inference interface returns the algorithm and version, compiled release identity, exact evidence, a family-specific `posterior`, and an `evidenceScore`. The binary backend returns state marginals and log probability mass. The linear-Gaussian backend returns a joint mean and covariance and a log density in the stated observation unit. These scores can be compared between models of the same observation event under a common observation model.

For a new structural release with pinned Gaussian evidence, publish the measurement model and include its exact `measurementModels` pin in release validation and publication. The channel declares the target definition, coverage, unit, variance, and assumptions. Existing inline `gaussianMeasurement` definitions remain available on historical releases.

#### Bayesian Poisson count predictions

Poisson releases fit exposure-adjusted count models on immutable training evidence and score them on a later held-out reporting period. The direct-count measurement binds recorded counts to exact definitions and coverage. See the [publication, execution, and replay workflow](inference/POISSON_COUNT_MODELS.md#author-run-and-replay).

#### Independently versioned measurement models

Publish a Gaussian measurement model through `POST /api/knowledge/measurement-models` with publisher credentials. Supply `domain`, `framework`, and `revision` for a sealed framework revision containing the exact variable definitions, along with `label`, `source`, `rationale`, and `specification: { kind: "linear-gaussian", version: 1, channel }`. The framework selects scientific definitions for validation. A structural model is only needed when binding the channel to a release.

The channel pins the structural `target` and, when they differ, the observed-variable `observationTarget`. Give its observation `unit`, positive residual `variance` in squared observation units, and `assumptions`. The model is `observation = intercept + loading × target + error` with independent, zero-mean Gaussian error. The version records the intercept and loading explicitly, with defaults of 0 and 1.

For a structural target with a scoped equation and reference period, supply `targetCoverage` matching its exact population, geography, temporal resolution, and period. Indexed targets also require the corresponding `targetReferencePeriod` or `targetPopulation`. The channel accepts a declared `coverageMapping`, and unindexed targets can cite the specific observations permitted under an `unverifiedCoverage` exception.

Use `GET /api/knowledge/measurement-models/{id}?revision=1` to retrieve an exact revision. To append a revision, submit a complete new specification with the same `modelId` and the latest `expectedRevision`. A measurement model's revision is independent of the specification format version and of any structural model revision.

To use the channel, include `measurementModels: [{ id, revision }]` with a structural model pin in release validation and publication. The ordered pins take the place of inline Gaussian measurements. Publication freezes each channel and its exact measurement-model revision in the release. The compiler checks compatibility against the released structural equations. Compiled measurement sources and execution bindings expose the revision pin alongside the snapshot pointer. Both forms use the same Gaussian conditioning and dataset-evidence rules.

#### Compile and evaluate a measurement without a structural release

Call `GET /api/knowledge/measurement-models/{id}/compile?revision=N` with an exact revision. The versioned executable representation contains the measurement source pin, target and observation definitions, scope, coefficients, normal error variance, and ordinal category intervals where applicable. Compilation needs the measurement revision alone. The likelihood endpoint below uses this representation.

Send `POST /api/knowledge/measurement-models/{id}/likelihood` with `revision`, `evidenceId`, and a finite `targetValue`. This read-only operation checks the exact observed-variable definition, unit, and complete observation scope against the pinned measurement revision. The response includes the full measurement revision and evidence, with the exact dataset version and fingerprint, transformation version, original source cells, and observation scope. `coverageStatus` is `matched` for accepted evidence. Resubmit `inputs` to the same model URL to repeat the evaluation after successor revisions.

`likelihood` is the Gaussian log density or ordinal log category probability at the supplied target value. Optionally supply a nonnegative `targetVariance` to integrate over a Gaussian target distribution centered at that value. `predictiveScore` reports the resulting log score. The response reports measurement error variance separately from the propagated target variance (`loading² × targetVariance`) and gives their sum as the predictive variance. Ordinal variances are on the latent response scale, with measurement error fixed at one. With no supplied target variance, the predictive score equals the conditional likelihood. The endpoint uses the caller's target assumptions and performs no posterior inference.

The [synthetic fraction strategy assessment](../examples/synthetic-fraction-strategy-assessment.json) exercises both families in education. The integration fixture authors and evaluates both revisions before creating a structural model, checks scoped provenance back to the archived source, then binds the same revisions into a release and verifies mixed conditioning and execution replay.

#### Ordinal survey responses

Use `specification: { kind: "ordinal-probit", version: 1, channel }` to publish an ordinal measurement through the same endpoint. The channel pins the latent `target` and survey item `observationTarget`, including their exact definition revisions. It records the response-code `unit`, measurement `assumptions`, and an ordered `categories` array of distinct integer codes and labels. For example, the [synthetic housing confidence survey](../examples/synthetic-housing-confidence-ordinal-survey.json) orders its codes as `30` (not confident), `10` (somewhat confident), and `20` (very confident). Array order determines the category order.

Provide one strictly increasing finite threshold between each pair of adjacent categories. The model thresholds a latent response equal to `intercept + loading × target + error`, with independent standard normal error, a positive loading, and defaults of zero intercept and unit loading. With thresholds `[-2, 2]`, the three categories observe the latent response below −2, between −2 and 2, or above 2. Use the same target coverage fields as for a Gaussian channel when the structural equation is scoped.

Ingest original numeric response codes using the survey adapter and an `identity` transformation for each item. Promote nonmissing responses as dataset evidence for the corresponding item definition. Include their IDs in `structuralEvidenceIds` and pin the ordinal model revisions in `measurementModels` at release publication. A release accepts up to 64 ordinal channels. Each pinned response must match exactly one channel by item definition, unit, and coverage. The compiler returns the ordered channels in `ordinalMeasurements` with their release and model revision provenance. Single-channel releases retain `ordinalMeasurement`.

Select up to 64 pinned responses with repeated `evidenceId` parameters on `GET /api/knowledge/releases/{id}/inference`. Select each source item once. Different items from the same survey row can be conditioned together. The joint model assumes independent standard normal response errors conditional on the structural latent targets and models dependence among those targets through the Gaussian prior covariance. The result lists category intervals and channel provenance in request order under `responses` and reports the log joint predictive probability and conditional mean and covariance of the structural variables. The posterior has kind `ordinal-conditioned-moments`. Add `format=execution-v1` and replay the returned request through the existing execution replay endpoint.

##### Replay an ordinal response trace

In the Knowledge Workspace, compile a standalone ordinal structural release. Under **Ordinal response trace**, select a latent outcome and one or more pinned responses, then choose **Replay ordinal response trace**. The trace links each category code and latent response interval to its stored survey evidence and exact measurement revision. It also reports the selected outcome's prior and posterior moments, its pinned structural equation, and the joint response probability under the released prior.

For API replay, submit the execution envelope's `request` to `POST /api/knowledge/inference/execution/replay?diagnostic=ordinal-response-v1&variableId=<encoded-variable-key>`. Use the exact key from `output.posterior.entityIds`. The version 1 trace preserves the recorded response order and includes source cells, transformations, and the measurement channel parameters and assumptions. It reuses the ordinal method recorded in the execution. The joint probability accounts for dependence between responses through the released latent variables. Its log remains available when the probability is below the numerical range.

##### Supported ordinal integration methods

Single-channel releases retain the `ordinal-probit-interval` and `ordinal-probit-joint` methods and their replay formats. For multi-channel executions with up to two independent latent directions, `ordinal-probit-channels` retains its quadrature over ±12 prior standard deviations.

Executions with three or more independent latent directions use `ordinal-probit-response-integration` within the same 64-response limit. This method factors the joint Gaussian response covariance, including the independent unit error of each item, then integrates the joint threshold event by sequential truncated-normal importance sampling. Four deterministically scrambled and shifted Halton sequences provide estimates of the log probability and conditional moments. The method increases the sample count up to 16,384 points per sequence and returns a numerical diagnostic if the estimates fail its agreement or effective-sample checks. It reports approximate accuracy. The versioned method identity and ordered evidence pins reproduce the same execution on replay.

#### Mixed Gaussian and ordinal channels

Include both kinds of exact measurement-model revision in one `measurementModels` array when validating or publishing a structural release. The compiler exposes `gaussianMeasurements` and `ordinalMeasurements` with their respective snapshot pointers. Each pinned observation must identify exactly one channel by definition, revision, unit, and coverage. Distinct items from a single source row can share an execution. A single source cell cannot contribute to both families in that execution.

Select the pinned observations with repeated `evidenceId` parameters. The `gaussian-then-ordinal` method applies the exact Gaussian update before integrating the ordinal category events under the updated joint. This assumes the channel errors are independent conditional on the modeled latent variables. For mixed evidence, the `log-mixed-density` score is the sum of `gaussianLogDensity` and `ordinalLogProbabilityGivenGaussian`. The returned moments describe the posterior given both kinds of evidence. Selecting only one family returns its own score kind.

Add `format=execution-v1` to record each binding in request order and replay through the existing execution replay endpoint. Gaussian-only selections from mixed releases report exact accuracy. Selections with ordinal responses report approximate accuracy and use the ordinal solver's existing convergence checks.

Compare two mixed releases through `GET /api/knowledge/inference/structural-model-comparison` or **Compare structural models** in the Knowledge Workspace. Supply the numerator and denominator release IDs and the ordered `evidenceId` list, with at least one observation from each family. Both releases must pin the same evidence and resolve it to equivalent Gaussian calibrations and ordinal categories and thresholds.

The comparison uses the difference of the two joint mixed log scores as the log Bayes factor. The result includes both posterior summaries and model support under the recorded prior odds. Replay the returned `inputs` through `POST /api/knowledge/inference/comparison/replay`. The replay uses the pinned release fingerprints, evidence IDs in order, prior odds, and the versioned `mixed-joint-log-density-shared-calibration-v1` scoring rule.

### Factor graph compiler

Open a published release and select **Compile factor graph**. The factor and variable lists link back to the frozen claim and definition in the snapshot inspector. The same graph is available at `GET /api/knowledge/releases/{id}/compile`. Compilation reads the selected immutable release by UUID and returns its snapshot fingerprint.

Compiler v1 uses a binary indicator for each definition that participates in a hypothesized claim the framework proposes or adopts. Those claims become factors with a constant potential of 1 for every assignment. These neutral potentials exercise the graph structure without supplying scientific parameters. The compiled JSON records a release ID, exact artifact ID and revision, and a JSON Pointer relative to `snapshot` for each variable, factor, and participation edge. Competing claims and claim-to-claim links remain in the source snapshot.
