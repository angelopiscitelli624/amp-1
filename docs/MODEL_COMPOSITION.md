### Same-period Gaussian-to-Poisson prediction

Composition version 5 predicts one held-out count from a time-indexed Gaussian output and a Poisson v1 release in another domain. Validate and publish through the existing releases API. The following fields form the `composition` object.

| Field | Value |
| --- | --- |
| `version`, `prediction` | `5`, `"full-gaussian-extrapolation-v1"` |
| `source` | `{ release: { id, snapshotSha256 }, entityId, referencePeriod: { start, end } }` |
| `target` | `{ release: { id, snapshotSha256 }, role: "covariate", entityId, countEvidenceId }`. The count evidence ID identifies one holdout row. |
| `mapping` | `{ kind: "identity", unit, semanticCorrespondence }`. State why the two pinned definitions measure the same quantity. Validation checks the shared unit, population revision, geography, resolution, and period. |
| `dependence`, `assumptions` | `"conditionally-independent"` and the scientific rationale for treating the source state and the fitted coefficients as independent given their respective data and extending the log link over the Gaussian tails. |

In the Knowledge Workspace, open an unpublished framework revision under **Scientific releases** and choose **Include a Gaussian-to-Poisson composition**. Find each constituent’s release ID under **Publication provenance and fingerprint**. Load the two releases by ID, select the period-specific Gaussian output and Poisson holdout row, and enter the semantic correspondence and prediction assumptions. Loading a release captures its exact fingerprint. The editor displays the endpoint scopes and uses the unit of the Gaussian output for the identity mapping.

Select **Validate composition**. Changing either endpoint or the written assumptions clears the validation. After validation passes, supply the release title, publication provenance and authorized credential, then publish. The server revalidates the submitted manifest before freezing it. The published release can be compiled and used in the [matched holdout comparison](inference/HELD_OUT_PREDICTIVE_COMPARISON.md#compare-a-gaussian-to-poisson-prediction-with-an-intercept-only-baseline).

The Poisson fit uses the original training rows and bounded coefficient priors. Prediction uses the selected row's observed exposure, the Gaussian covariate distribution, and the released center and scale. The held-out count enters its predictive score. All observed rows retain the Poisson v1 bounds at publication. The extrapolation applies to the distribution of the mapped predictor.

Use `GET /api/knowledge/releases/{id}/compile` to inspect the pins and endpoint pointers. On the inference endpoint, optional repeated `evidenceId` parameters condition the source on its released Gaussian measurements. The prediction reports the expected count, total variance, zero probability, and log predictive mass. Variance separates expected Poisson noise, variation due to the predictor conditional on the coefficients, and variation in the conditional mean across the coefficient posterior.

Rate moments integrate the Gaussian analytically at each coefficient node. Count probabilities use quadrature over the full standard normal with a tangent change of variable. Success requires two consecutive refinements within `1e-7` on the monitored log integrals, subject to the recorded node budgets. Request `format=execution-v1` and send the returned `request` to `POST /api/knowledge/inference/execution/replay` to reproduce it.

#### Composed prediction trace

In the Knowledge Workspace, compile the published composition, select any pinned Gaussian conditioning evidence for the run, and choose **Predict the held-out count**. Choose **Replay composed prediction trace** to inspect the exact execution. With no observations selected the prediction uses the released Gaussian prior. The matched holdout comparison applies its own forecast-cutoff eligibility checks.

For API replay, POST the execution envelope's `request` to `/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-prediction-v1`. The response adds `trace` version 1 to the ordinary replay envelope. The trace identifies the period-specific equation, conditioning measurements and source transformations, constituent release pins, identity mapping, and target measurement and evidence roles. The held-out exposure enters the prediction, the archived covariate substantiates compatibility, and the realized count enters the score. The predictive covariate is the Gaussian distribution standardized by the released center and scale.

For coefficients $\theta$ and the independent mapped predictor $X$ under their respective posteriors, total predictive variance is $\mathbb E[\lambda] + \operatorname{Var}_\theta(\mathbb E_X[\lambda\mid\theta]) + \mathbb E_\theta[\operatorname{Var}_X(\lambda\mid\theta)]$. The terms give conditional count variation, coefficient uncertainty, and propagated Gaussian predictor uncertainty, respectively. The direct-count channel assumes zero reporting-error variance. The trace reports these components conditional on the released specification. Individual conditioning-evidence contributions and causal effects are unestimated.

#### Gaussian observation omission

After predicting with one or more Gaussian observations, choose **Replay Gaussian observation omission** in the Knowledge Workspace. The diagnostic replays the full selection, then removes each selected Gaussian observation in turn and propagates the resulting predictor distribution through the same composed prediction method. Omitting the only observation uses the released Gaussian prior. The Poisson training rows and priors, mapping, exposure, and holdout count stay fixed.

The trace reports the Gaussian mean and variance, the holdout's predictive mean and variance, the Gaussian predictor's contribution to predictive variance, and the realized count's log predictive mass. Signed changes are the full-selection values minus the values after omission. Each change measures sensitivity to the omitted observation given the remaining evidence.

Post the original execution envelope's `request` to `/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-observation-omission-v1`. Replay validates the composition, constituent, execution, and evidence pins before evaluating any omission. The version 1 `trace` identifies each omitted measurement binding and the retained evidence IDs in execution order. An omission that fails numerically reports its reason. A run without conditioning evidence returns HTTP 422 for this diagnostic.

#### Poisson training-row omission

After predicting the held-out count, choose **Replay Poisson training-row omission** in the Knowledge Workspace. Each refit drops one complete training row, including its count, exposure, and covariate. The Gaussian predictor distribution, identity mapping, Poisson coefficient priors, and held-out count and exposure stay fixed. The diagnostic works with either the released Gaussian prior or a distribution conditioned on selected observations.

The trace reports the refitted predictive mean, total variance, conditional count variance, coefficient variance, propagated Gaussian predictor variance, and log predictive mass. Signed changes are the full-fit values minus the refit values. Each row links its omitted evidence and gives a reason if the remaining design lacks rank or the refit fails numerically.

Post the original execution envelope's `request` to `/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-training-row-omission-v1`. The composition already pins the holdout. Replay verifies the original composition, constituent, method, and evidence pins before refitting. The response adds a version 1 `trace` with the fixed predictor moments and priors, omitted evidence pins and snapshot pointers, retained training count IDs, and refit diagnostics.

#### Poisson coefficient-prior sensitivity

After predicting the held-out count in the Knowledge Workspace, choose **Coefficient prior sensitivity**. Select the Poisson intercept or slope, enter alternative uniform bounds and a rationale, then choose **Replay prior sensitivity**. The diagnostic refits the Poisson coefficients while keeping the Gaussian predictor distribution, mapping, training rows, exposure, and holdout fixed. It works with either the released Gaussian prior or a Gaussian conditioned on selected observations.

The table reports predictive mean, variance, log predictive mass, and the three variance components under each prior. Changes are alternative minus released. Changing a coefficient prior can change how much Gaussian predictor uncertainty propagates even with the predictor distribution held fixed. The diagnostic uses the released bounds on rates for the constituent's archived rows and the composed prediction's full-Gaussian quadrature and numerical limits.

Submit `{ version: 1, execution, countEvidenceId, coefficient, prior: { lower, upper, rationale } }` to `POST /api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-coefficient-prior-sensitivity-v1`. Use the original composed envelope's `request` as `execution` and the composition's pinned holdout count ID as `countEvidenceId`. Replay verifies the composition, constituent, and evidence pins. It returns the original execution and a version 1 trace with the fixed Gaussian moments, released priors, alternative predictions, changes, and refit diagnostics. Copy `trace.inputs` from **Prior sensitivity replay request** to repeat the diagnostic.

### Compatibility diagnostics

Composition validation and publication retain the HTTP status and human-readable `error` message. An incompatibility also includes a `compatibilityDiagnostic` with a `category`, stable `code`, and a zero-based JSON Pointer `path` into the composition manifest. Categories distinguish manifest input, release pins, semantics, scope, mathematical compatibility, and calibration. For example, version 5 reports `scope`, `period-mismatch`, and `/composition/source/referencePeriod` when the source and covariate periods differ. For a Gaussian affine mapping that requests coefficient uncertainty without a calibration, the category and code are `calibration` and `missing-calibration`.

The Workspace displays the diagnostic alongside the message. Validation stops at the first failed check. Correct the indicated input and validate again.

### Cross-domain Gaussian composition

Publish a composition with `POST /api/knowledge/releases` on a sealed framework revision. Include `composition` in the release body with the following fields. The same body can be checked with `POST /api/knowledge/releases/validate`.

| Field | Content |
| --- | --- |
| `version` | `2` for shared scopes, `3` for explicit endpoint scopes, or `4` for same-period indexed endpoints. |
| `components` | Two to eight entries, one per domain. Each supplies `release: { id, snapshotSha256 }` and the selected `variableIds` (versions 2 and 3) or period-specific `variables` (version 4). Select each variable's parents from the same release as well. |
| `mappings` | Explicit links with `source` and `target` pins in the form `{ releaseId, entityId }`. Version 4 also requires `referencePeriod` at both endpoints. The two variables must come from different constituent releases. Each target must be a root variable and have a single mapping. |
| `mappings[].transformation` | `{ scale, offset, noiseVariance }`. The target equation becomes offset plus scale times source, with independent Gaussian mapping noise. Zero noise variance represents an exact transform. |
| `mappings[].compatibility` | `sourceUnit`, `targetUnit`, `unitMapping`, `population`, `semanticCorrespondence`, and `interpretation`, plus the scope fields for the manifest version. The units and scopes must match the variable contracts in the pinned releases. |
| `assumptions` | The assumptions introduced by combining the components. |

Each mapped variable needs an equation-level `contract: { unit, population, geography, temporalResolution }` in its standalone Gaussian release. Use `percent`, `fraction`, `count`, `index`, or `usd` as the unit code. Supply an exact population definition pin `{ entityId, definitionId, revision }` selected in both component frameworks. A shared population can be included as a cross-domain reference. Geography uses `{ namespace, code }` and temporal resolution uses `annual`, `quarterly`, `monthly`, `weekly`, or `daily`. In version 2, `compatibility.geography` and `compatibility.temporalResolution` must match both endpoints.

Use `unitMapping: "conversion"` for exact conversions. For example, percent to fraction requires a scale of 0.01, zero offset, and zero noise. Use `unitMapping: "affine"` for a declared scientific relationship such as an employment rate informing a housing index. Both modes check the endpoint units and scope. The semantic correspondence and interpretation remain scientific assumptions.

Validation and publication verify every component release fingerprint, then check the structural families before compiling the components. Joint execution requires a standalone linear-Gaussian structural model in every component. Gaussian and ordinal measurement channels can both accompany that model. An unsupported combination returns HTTP 422 with a mathematical incompatibility message identifying each release ID and its structural family.

Publication also checks variable selection, root mappings, and acyclicity. The manifest and validation results are frozen in the composed release. Compilation uses the pinned snapshots and traces each variable and equation to its original release, with the mapping recorded for each replaced equation.

Open `GET /api/knowledge/releases/{id}/compile` to inspect the joint mean and covariance, equations, constituent releases, and eligible evidence. Use `GET /api/knowledge/releases/{id}/inference` for the joint prior, or pass one or more `evidenceId` parameters to condition on the constituents' pinned dataset observations. The Workspace shows the constituent links, initial moments, and inference links after compilation.

The integration fixture maps a synthetic labor release's employment rate to a housing release's labor input. Conditioning on labor data changes the rent-burden estimate and uncertainty. Published version 1 and version 2 compositions retain their original validation and replay rules.

#### Replay a fixed-coefficient v2 or v3 affine Gaussian trace

Compile the released composition in the Knowledge Workspace. Under **Affine Gaussian trace**, select an outcome and any pinned Gaussian observations, then choose **Replay affine Gaussian trace**. The trace shows the selected marginal before and after conditioning, the constituent equations and their covariances with the outcome, and the prior variance propagated through each upstream mapping. Leaving the evidence selection empty traces the joint prior.

For API replay, post the execution envelope's `request` to `/api/knowledge/inference/execution/replay?diagnostic=affine-gaussian-v1&variableId=<entity-id>`. Use the exact entity key from `output.posterior.entityIds`. The response adds a version 1 trace to the ordinary replay envelope. For a v3 scope transfer, the trace includes the pinned source and target scopes and any geographic and temporal mapping provenance. Measurement bindings and data transformations resolve from the recorded release and observations.

#### Compose time-indexed releases

In version 4, each component selects `variables` such as `{ "entityId": "<employment UUID>", "referencePeriod": { "start": "2024-01-01", "end": "2024-12-31" } }`. Each mapping endpoint adds its constituent `releaseId` to the same object. Select every parent equation with its own period. Both endpoints of a mapping must share exact dates and the version 2 unit and scope contract. Draft outcomes and scenario inputs use the same period-specific endpoint format.

For example, a two-year labor and housing composition can map 2024 employment to the 2024 housing input and repeat the mapping for 2025. Each target keeps its own affine coefficients and independent residual variance. Cross-year dependence within a constituent follows its pinned parent equations. Evidence conditions the joint through the selected period's released measurement channel.

Version 4 accepts time-indexed constituents without population indexing. Existing calibration artifacts identify endpoints only by entity and release. For version 4, supply the transformation parameters and their assumptions explicitly.

##### Replay a same-period affine Gaussian trace

Compile a published version 4 composition in the Knowledge Workspace. In **Same-period affine Gaussian trace**, select the outcome and period, choose any pinned Gaussian conditioning evidence, and select **Replay affine Gaussian trace**. Leaving the evidence selection empty traces the joint prior.

For API replay, request `format=execution-v1` from the release inference endpoint and POST its `request` to `/api/knowledge/inference/execution/replay?diagnostic=indexed-affine-gaussian-v1&variableId=<encoded-variable-key>`. Use the exact period-indexed key from `output.posterior.entityIds`, such as `<entity-id>@2024-01-01/2024-12-31`. This diagnostic supports fixed-coefficient v4 executions with Gaussian conditioning. The response adds `trace` version 1 to the ordinary replay envelope.

The trace reports the selected marginal before and after joint conditioning, its covariance with upstream variables, the effective equations and same-period mappings, and the exact evidence and measurement bindings. In the joint prior, each mapped input's variance is the source variance multiplied by the squared scale plus the independent mapping residual variance. The conditioned moments come from replay of the full joint covariance. The prior variance split describes the unconditioned mapping, and the prior-to-conditioned change summarizes the selected evidence jointly.

#### Condition on Gaussian and ordinal evidence

Select the modeled targets of any Gaussian or ordinal channels you want to use. The compiler carries each eligible ordinal channel and its source pointer under the constituent's `ordinalMeasurements`. Each observation must already be pinned in its constituent release and match a selected channel's definition, unit, and coverage. A population used for measurement coverage may be an exact cross-domain reference in the constituent framework.

Pass the pinned observations as repeated `evidenceId` parameters to the usual inference endpoint. Gaussian evidence updates the composed joint before ordinal intervals are integrated, including the dependence introduced by the affine mappings. With both evidence families selected, `log-mixed-density` reports the Gaussian log density and the ordinal log probability conditional on the Gaussian evidence. When coefficient uncertainty is enabled, inference conditions each quadrature node before reweighting and combining its posterior moments.

Add `format=execution-v1` to record the composition manifest, ordered evidence bindings, and numerical method. Replay the returned request at `POST /api/knowledge/inference/execution/replay`. Executions using ordinal evidence record approximate accuracy. Gaussian-only requests retain their existing response and replay formats. Ordinal evidence conditioning is available on published compositions; draft scenario forecasts use Gaussian evidence.

##### Replay mixed conditioning in a composition

Compile a published composition in the Knowledge Workspace. In **Mixed Gaussian and ordinal trace**, choose an outcome and at least one pinned observation from each measurement family. Select **Replay mixed conditioning trace**. The trace supports fixed coefficients and calibrated affine coefficient mixtures.

For API replay, submit the recorded execution envelope's `request` to `POST /api/knowledge/inference/execution/replay?diagnostic=mixed-composition-conditioning-v1&variableId=<encoded-variable-key>`. Use the exact outcome key from `output.posterior.entityIds`. The response adds a version 1 trace to the ordinary replay envelope.

The trace reports outcome means and variances after the Gaussian update and after conditioning on the ordinal responses. Each response links its selected category and latent response interval to the pinned measurement and dataset evidence. The joint log score adds the Gaussian log density and the joint ordinal log probability conditional on the Gaussian evidence. The reported ordinal update describes the change from conditioning on those responses together.

For a calibrated mixture, `trace.coefficientMixture` links the fitted mapping and its training pairs. It shows each slope's prior weight, its weight after Gaussian evidence, and its weight after both measurement families. The Gaussian stage weights each node by its Gaussian likelihood. The ordinal stage also incorporates the joint conditional probability of the selected responses at that node. At each stage, total outcome variance is the weighted mean of the component variances plus the weighted variance of the component means. The mapping residual variance stays fixed at the released estimate.

##### Replay mixed observation omission

In the Workspace, select an outcome and at least one Gaussian and one ordinal observation for a fixed-coefficient or calibrated affine composition. Choose **Replay mixed observation omission**. The diagnostic reproduces the full posterior, then drops each selected observation in turn and conditions on the remaining evidence with the same release, mapping, and measurements. If the remaining observations belong to a single family, the replay uses that family's existing conditioning method.

Each row reports the posterior mean and variance after omission. The signed changes subtract the reduced values from the full-selection values. These changes measure sensitivity to the omitted observation given the remaining evidence.

For affine mixtures that propagate coefficient uncertainty, replay uses the same pinned calibration and quadrature nodes. It reconditions each node on the retained evidence and normalizes the resulting weights. The table shows within- and between-component variance and their signed changes. Expand **Omission quadrature weights** to compare the prior, full-selection, and reduced weights. The trace records the calibration, node order, and component moments for the full selection and each available omission.

Submit the original mixed execution envelope's `request` to `POST /api/knowledge/inference/execution/replay?diagnostic=mixed-composition-observation-omission-v1&variableId=<encoded-variable-key>`. Use the exact outcome key from `output.posterior.entityIds`. Replay verifies the original pins and adds a version 1 trace with the omitted measurement bindings, retained evidence IDs, and numerical unavailability reasons where applicable.

#### Compare composed models on mixed evidence

Open a published release in the Knowledge Workspace and use **Compare composed releases**. The picker lists candidates that share compatible pinned Gaussian and ordinal evidence. After running a comparison, expand **Recorded comparison inputs** to inspect the release fingerprints, evidence order, and model prior. **Replay comparison** submits those inputs and displays the reproduced result.

With a credential that has publication permission, select **Save comparison** and enter a title, source, and rationale. **Saved comparisons** on either compared release reopens the immutable result and provenance. Replaying a saved comparison recomputes it from the stored inputs and checks the result against the saved snapshot, including after a candidate has a successor.

Call `GET /api/knowledge/inference/structural-model-comparison` with two composed release IDs in `numeratorReleaseId` and `denominatorReleaseId`. Supply a shared ordered list of `evidenceId` values with at least one Gaussian observation and one ordinal response. Each release must pin the same dataset evidence and use equivalent measurement calibrations for it, including the ordinal categories and thresholds. The compositions can use different mappings and propagate coefficient uncertainty.

The response reports each conditioned result, the difference in joint log evidence scores, the Bayes factor, and model support under the supplied or default equal priors. These scores measure relative support for the specified models under the shared evidence and measurement assumptions. Send the response's `inputs` to `POST /api/knowledge/inference/comparison/replay`. Replay checks both release fingerprints and resolves the ordered evidence IDs from their pinned constituent snapshots.

#### Fit one affine mapping

Use `POST /api/knowledge/mapping-calibrations` with the editor bearer token and the following fields.

| Field | Value |
| --- | --- |
| `sourceEndpoint`, `targetEndpoint` | Each supplies `{ release: { id, snapshotSha256 }, entityId }`. Select observed variables with contracts in distinct constituent releases. The target equation must be a root. |
| `training`, `validation` | Arrays of `{ sourceEvidenceId, targetEvidenceId }`. Supply at least three training pairs and one held-out pair. |
| `source`, `rationale` | Document the data selection, pairing, and scientific basis for the affine relationship. |
| `calibrationId`, `expectedVersion` | Omit for a new fit. Supply both to publish a successor to the current fit. |

The first method uses ordinary least squares with an intercept. Each observation must match its endpoint definition and unit. Each pair must share the same population, geography, temporal resolution, and reference period. Pair periods must be disjoint and validation must use held-out dataset versions and source excerpts. The fit assumes independent, constant-variance residuals and treats the observed predictor as measured without error. The API reports when the submitted evidence cannot identify a usable fit.

The immutable artifact stores the paired evidence and source cells, fitted offset and scale, residual variance, coefficient standard errors, training RMSE, and held-out RMSE and mean residual (observed minus predicted). Method version 2 also records the offset–scale covariance and the individual 95% Student's t prediction intervals in `snapshot.diagnostics.validationPrediction95`. Each interval conditions on the held-out predictor and accounts for the fitted mean's uncertainty and residual variation under the ordinary least-squares assumptions. The artifact records both evidence IDs, the prediction and observation, whether the observation fell inside the interval, and the total coverage count. Read an exact artifact at `GET /api/knowledge/mapping-calibrations/{id}?version=N`. Reuse the recorded pair IDs and endpoint pins to refit the same data. Publish a successor to add the diagnostics to an archived fit.

Add `calibration: { id, version }` to an affine manifest mapping and copy the artifact's `offset`, `scale`, and `noiseVariance` into `transformation`. Validation, draft execution, and publication verify that the exact artifact matches both endpoint release pins and all three values. Compiled factors and the Workspace link to the fit and report its diagnostics. By default, joint inference uses the point estimates and propagates the fitted residual variance.

New calibration snapshots and composed holdout comparisons include shared metric context and uncertainty reports for these diagnostics. See [fit and calibration diagnostics](INFERENCE.md#fit-and-calibration-diagnostics).

#### Record an insufficient-evidence calibration attempt

Add `attempt: { slug, expectedVersion? }` to a mapping calibration request to retain an evidence-related failure. The API verifies the input pins and responds with `201` and `{ status: "insufficient-evidence", attempt }` if the evidence fails the fitting checks. The immutable attempt stores the estimator version, candidate endpoint releases, ordered training and validation pair IDs, candidate observations and dataset fingerprints, any prior calibration version, and the reason. A successful run returns the normal calibration artifact. Fit requests without an attempt slug retain the existing error responses.

Use editor-authorized `POST /api/knowledge/calibration-attempts` for a feasibility review when no eligible fit can be run. Submit a `slug`, a `design` with `parameter`, `predictor`, `outcome`, `population`, `geography`, inclusive `referencePeriod` and `method`, and the pins in `releases`, `evidenceIds` and optional `measurementValidations`. The `reason` supplies a `code`, `detail` and `neededEvidence`. Supported review codes include `missing-outcome-observations`, `missing-predictor-observations`, `incompatible-evidence`, `insufficient-pairs`, and `unidentified-response`.

Both workflows append a revision when given the current `expectedVersion` for the attempt slug. Read the current revision at `GET /api/knowledge/calibration-attempts?slug=…` or include `version=N` to read an exact historic revision. The record carries no fitted parameters.

#### Propagate fitted coefficients through a composition

Set `coefficientUncertainty: "gaussian-quadrature-v1"` on one affine mapping pinned to a method-version-2 calibration. The option is supported in draft execution and published releases. It approximates the fitted offset and slope with a joint normal distribution using their estimated covariance, independent of the input and model disturbances. The fitted residual variance is fixed. Centering the offset at the training input mean allows exact integration over the centered offset and 25-point Gauss–Hermite integration over the slope.

Evidence conditions each Gaussian component and reweights it by its likelihood. Inference returns the resulting mixture's joint mean and covariance with the method `gauss-hermite-coefficient-mixture`. Evidence scores are approximate marginal log densities. Highly concentrated evidence may be poorly resolved by the fixed quadrature rule. Draft intervals use a normal approximation from the resulting moments and carry the label `moment-matched-normal`. The separate held-out Student's t intervals account for residual variance estimation when the predictor is fixed.

##### Replay calibrated affine uncertainty

Compile a published composition that propagates fitted coefficients. In **Calibrated affine Gaussian uncertainty trace**, choose an outcome and optional pinned Gaussian observations, then select **Replay calibrated uncertainty trace**. Leaving the evidence selection empty uses the prior mixture weights. The trace links the pinned calibration revision, its training pairs, and the evidence used for conditioning.

POST the `request` from the release's `format=execution-v1` envelope to `/api/knowledge/inference/execution/replay?diagnostic=calibrated-affine-gaussian-v1&variableId=<encoded-variable-key>`. The response adds a version 1 trace to the replay envelope for a Gaussian-only coefficient mixture. It records each slope, prior and replayed weights, and the selected outcome's component mean and variance.

The total variance is the sum of the weighted mean of the component variances and the weighted variance of the component means. Centered-offset uncertainty is integrated within each component. The fitted mapping residual variance is fixed in the likelihood. The two terms describe the replayed mixture under the released assumptions.

#### Compare a composed release with its successor

Submit `slug`, `baseline: { id, snapshotSha256 }`, `successor: { id, snapshotSha256 }`, and `validationCalibration: { id, version }` to `POST /api/knowledge/composition-comparisons` with editor authorization and publication provenance. The successor must directly follow the baseline. Both releases must map the same pinned constituent endpoints from an unmapped root to the scored affine target. The validation calibration supplies a common set of observation pairs. Reused training observations, dataset excerpts, and overlapping training periods are rejected for either fit.

Scoring fixes the source variable at each held-out predictor and assesses its paired observed target against the composition's Gaussian predictive distribution. It reports RMSE, mean marginal log predictive density, and 95% interval coverage. The log-density score rewards sharp predictions that assign probability density to the observed outcomes. The score uses the model's fixed residual variance and the coefficient-uncertainty setting frozen in each release.

Read an immutable record at `GET /api/knowledge/composition-comparisons?slug=…`. Send its `snapshot.inputs` to `POST /api/knowledge/inference/comparison/replay`. Replay verifies the release fingerprints, both fit versions, the scoring rule, and the ordered source and outcome observation pins and dataset fingerprints. Run `node scripts/compare-massachusetts-adu-calibrations.mjs <calibration-id> 2` to publish or retrieve the Massachusetts rent comparison and verify replay.

#### Mappings across geographic or temporal scopes

With manifest version 3, put `{ geography, temporalResolution }` in both `compatibility.sourceScope` and `compatibility.targetScope`. Each must match its own variable's pinned contract. Add `compatibility.geographyMapping: { source, rationale }` when geography changes and `compatibility.temporalMapping: { source, rationale }` when temporal resolution changes. Use a calibration reference or citation for `source` and explain the transfer for `rationale`. A mapping can change one or both axes. The exact population pin is shared across the endpoints in every case.

For example, a quarterly regional employment rate can inform an annual local housing input through a calibrated affine relationship. Use `unitMapping: "affine"` and supply the scale, offset, and residual noise variance for the joint transfer. The model applies that equation to the pinned variable distribution. Geographic crosswalks and time-series aggregation would require separate data preparation. Publication freezes both endpoint scopes, the declared provenance, and the coefficients. The compiled Workspace view shows the scopes and their provenance alongside the original release references.

#### Draft execution and scenario comparison

Open **Scientific releases → Draft composition scenarios** in the Workspace and paste a JSON request. The same request runs through `POST /api/knowledge/inference/composition-draft`. A run validates a version 2, 3, or 4 composition and executes it without creating a scientific release or a saved draft. Copy the returned `inputs` from the API to replay the same analysis after component releases advance.

| Request field | Content |
| --- | --- |
| `composition` | A version 2, 3, or 4 manifest, including constituent release IDs and snapshot fingerprints. |
| `evidenceIds` | Optional pinned dataset evidence IDs. The baseline and each scenario condition on the same observations. Omit for prior predictive forecasts. |
| `outcomes` | Optional array of `{ variable: { releaseId, entityId }, observationEntityId? }`. Use a selected housing variable to forecast its modeled value. Supply its pinned measurement's observation entity ID to forecast a future observation with measurement noise. |
| `scenarios` | Optional array of `{ id, label, assumptions, inputs }`. Each entry in `inputs` supplies `{ variable: { releaseId, entityId }, unit, mean, variance? }`. |

To compare labor assumptions, use the selected employment rate as an input in each scenario and set its `mean` in `percent`. Set `variance` to a positive number to vary uncertainty as well. Omitting `variance` keeps the baseline value. Each input must be an unmapped root with the exact unit in its pinned variable contract. The scenario changes that root's Gaussian distribution before conditioning. The mapping, downstream equations, and evidence stay fixed across runs.

The Workspace shows the baseline and scenario means, variances, 95% predictive intervals, and changes from baseline. The API also returns the full joint posterior, evidence scores, and the pinned variable, equation, and measurement provenance.
