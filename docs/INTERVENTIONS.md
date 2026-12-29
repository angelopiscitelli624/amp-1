#### Causal assumptions and intervention forecasts

To enable forecasts, add `causalAssumptions` to the model `specification` when saving a revision. Supply the following fields. The release freezes these declarations alongside the equations.

| Field | Scientific commitment |
| --- | --- |
| `causalDirection` | Why the parent directions can be interpreted as causal in the model's population and context. |
| `disturbanceIndependence` | Why disturbances can be treated as mutually independent, including the assumption about unmodeled shared causes. |
| `nonTargetInvariance` | Why the other equations and disturbances can be held fixed when a target equation is replaced. |
| `interventionTargets` | A list of `{ entityId, rationale }` entries declaring which equation variables may be set directly and why. |

After compiling a published causal model in the Knowledge Workspace, enter fixed values for one or more declared targets and choose **Forecast intervention**. The API accepts the same scenario through `POST /api/knowledge/releases/{id}/intervention-forecast` with `{ assignments: [{ entityId, value }] }`. Each assignment replaces that variable's equation with a constant, removing its incoming dependencies and residual variance. Outgoing effects propagate through the other equations.

The response identifies the exact release and model revision, includes the frozen assumptions, and returns the baseline and intervened means and covariance matrices with matching variable order. `meanChanges` subtracts the model's natural baseline means from the scenario means. These forecasts depend on the declared assumptions. Observation conditioning, parameter fitting, and recorded intervention outcomes use separate workflows.

#### Versioned structural scenarios

Use `POST /api/knowledge/structural-scenarios` with the editor bearer token to publish a scenario. Supply `label`, `source`, `rationale`, the exact `release: { id, snapshotSha256 }`, and `conditions: { policy, market }`. Each condition contains `assumptions` and an `assignments` array of fixed intervention values. For time- and population-indexed releases, each assignment supplies `entityId`, `referencePeriod: { start, end }`, `population: { entityId, definitionId, revision }`, and `value`. The two arrays together must name at least one distinct released intervention target.

- Include `scenarioId` and `expectedVersion` in a publication to append a revision against the same model release.
- List revision references through `GET /api/knowledge/structural-scenarios?releaseId={releaseId}`. Read a frozen record through `GET /api/knowledge/structural-scenarios/{id}?version={version}`. Add `&replay=true` to rerun its assignments against the pinned release and check the result against the archived forecast.
- Compare two exact versions on the same release through `GET /api/knowledge/structural-scenarios/compare?referenceId={id}&referenceVersion={version}&alternativeId={id}&alternativeVersion={version}`. The comparison returns alternative minus reference for each indexed outcome, the forecast variance in each scenario, and weighted subgroup contributions to the aggregate difference.

Run `node --test tests/temporal-model.test.mjs` against the app with the Massachusetts ADU replay available to verify comparisons across Boston, the covered municipalities, and the state. The fixture uses illustrative policy and financing assignments and model coefficients.

To publish the example comparisons for the [ADU workspace](http://127.0.0.1:3000/policy-lab/massachusetts-adu/workspace#archive), run `node scripts/register-massachusetts-adu-scenarios.mjs` after the ADU replay is available. The script reuses its published model and scenario versions on subsequent runs. The workspace opens with the policy comparison under neutral financing. **Compare financing conditions** holds ADU exposure fixed across versions 1 and 2. **Compare mixed financing** compares version 1 with version 3, which assumes easier financing in Boston and tighter financing in covered municipalities. The tradeoff table flags each period with a statewide decrease and a subgroup increase at the displayed precision. The annual paths and statewide weights are illustrative.


#### Reusable intervention forecast protocols

New ADU registrations use the shared intervention protocol. The case page exposes the frozen population, intervention, comparison condition, geographic scope, horizon, scenario, model assumptions, expected outcomes, and scoring rule. Earlier ADU registrations remain readable through the ADU endpoint with their original snapshots.

Read `GET /api/knowledge/intervention-forecasts` to list protocol registrations. Use `?domain=<slug>` to filter the list or `?slug=<registration-slug>` to retrieve the frozen protocol and its predictions. The general endpoint accepts editor-authenticated registration requests with the following fields.

| Field | Contents |
| --- | --- |
| `slug`, `source`, `rationale` | Registration identity and attribution. |
| `population`, `geography`, `intervention`, `comparisonCondition` | The population and geographic scope, the modeled intervention, and its reference condition. |
| `timeHorizon` | `{ start, end }` as dates in YYYY-MM-DD format. Register while the horizon is open or in the future. |
| `releases`, `anchorEvidenceIds` | One or two published linear-Gaussian release pins `{ id, snapshotSha256 }` and the exact shared baseline evidence IDs. |
| `scenario` | `{ changes: [{ entityId, change }], assumptions, sourceUrl }`. The procedure uses the conditioned baseline as the reference and applies the fixed changes for the intervention forecast. |
| `outcomes` | One to sixteen entries `{ slug, anchorEvidenceId, measure, collectionPeriod, sourceUrl }`. Each anchor fixes the outcome's definition revision, geographic row, unit, and transformation. The expected sources must be registered before import. |
| `scoring` | `absolute-error-and-95-percent-coverage-v1`. |
| `supersedesSlug` | Optional predecessor in the same program and domain with the same horizon and outcome identities. An amendment records a new snapshot. |

After publishing the ADU replay, run `node scripts/register-massachusetts-adu-protocol.mjs` to create the verification registrations and print their URLs. The example records an ADU registration and its clarification, and exercises the shared API with one release and two outcomes. Run `node --test tests/intervention-protocol.test.mjs` against the running app to verify the frozen inputs. Reporting and outcome review continue through the ADU endpoint.

#### Structured implementation reports

Each report copies the plan from its exact forecast registration and stores implementation, measurements, unknowns, deviations, and coverage gaps in separate fields. A correction links back to the earlier report on the same registration, and both remain readable. Historical context has its own report kind. ADU outcome reviews use current implementation reports and preserve the exact reports selected at publication. Older text reports remain readable.

Use `GET /api/knowledge/intervention-forecasts/implementation?forecastSlug=<slug>` for the report history or add `&reportSlug=<slug>` for an exact report. Send an editor-authenticated `POST` to the same route with `forecastSlug`, `slug`, `source`, `rationale`, the report's `sourceUrl`, `periodStart`, `periodEnd`, `implementation`, and the fields below. The ADU editor uses the same format through its `implementation` action.

| Field | Contents |
| --- | --- |
| `kind` | `implementation` or `historical-context`. Historical context predates the frozen forecast horizon. |
| `measurements` | Entries with `measure`, numeric `value`, `unit`, `precision` (`reported` or `approximate`), `coverage`, and `sourceUrl`. |
| `unknowns` | Entries with `item` and `reason`. |
| `deviations` | Entries with `assumption`, `status` (`confirmed`, `none-detected`, or `undetermined`), and `explanation`. |
| `coverageGaps` | Entries with `dimension` (`population`, `geography`, or `time`), `excluded`, and `implication`. |
| `supersedesSlug` | Optional earlier report slug of the same kind and forecast registration. |

Use empty arrays for sections with no entries. Run `node scripts/record-massachusetts-adu-implementation.mjs` after publishing the ADU replay. It records the archived first-year rollout as historical context for an illustrative prospective plan and appends a clarification about survey coverage. Run `node --test tests/intervention-implementation.test.mjs` with the implementation and protocol verification records in place.

#### Reusable outcome evaluations

A published evaluation scores the frozen forecasts against one shared evidence record per observed outcome. The target definition revision, geographic row, unit, transformation recipe, source, and measurement period must match the registered outcome. The source must have been imported after registration. Each missing outcome remains visible with its predicted values and an explicit reason. Scores are reported in each outcome’s own units. The evaluation also preserves the evidence coverage, reported gaps, and implementation reports selected at publication.

Use `GET /api/knowledge/intervention-forecasts/evaluations?forecastSlug=<slug>` for the evaluation history or add `&slug=<evaluation-slug>` for an exact record. An editor-authenticated `POST` to the same route takes `forecastSlug`, `slug`, `source`, `rationale`, `limitations`, and `outcomes`. Supply each registered outcome exactly once.

| Status | Outcome fields |
| --- | --- |
| `observed` | `outcome` slug, `status`, `evidenceId`, and `coverageGaps`. |
| `missing` | `outcome` slug, `status`, `reason` (`not-yet-available`, `not-collected`, or `ineligible`), `detail`, and `coverageGaps`. |

`coverageGaps` is an array of `{ dimension, detail }` entries. The supported dimensions are `population`, `geography`, and `time`. Use an empty array when no gaps have been recorded. An optional `supersedesSlug` links a new evaluation to its predecessor on the same forecast registration. The original evidence, scores, and report pins remain readable. A scored outcome’s `comparisonInputs` can be sent to the existing comparison replay endpoint.

Run `node scripts/evaluate-massachusetts-adu-outcomes.mjs` after publishing the ADU replay. It exercises two archived ADU model releases with synthetic, versioned rent-burden and stock outcomes and an explicitly missing mortgage-rate outcome. It then reissues the synthetic stock observation and publishes a linked evaluation. The script prints the public evaluation URL. Run `node --test tests/intervention-outcomes.test.mjs` to verify both versions. The fixture measures software behavior and uses synthetic follow-up values.

#### Causal evaluation of archived comparison designs

A causal assessment pins the retrospective structural replay and compares archived quasi-experimental designs that share its exact observed outcome and release pins. It displays each model’s predictions under intervention and comparison with their predictive intervals. The observed survey estimate and the design-based treatment contrasts remain independently inspectable. The latter retain their conditional sampling intervals, the comparison states, and the sources of uncertainty outside those intervals.

Publish the ADU equal-weight and standard synthetic-control comparisons, then run `node scripts/evaluate-massachusetts-adu-causal.mjs`. It uses the archived 2025 outcome and prints the assessment URL. The two designs give opposite point-estimate directions. Both sampling intervals include zero, and the assessment describes comparison validity, geographic exposure, anticipation and spillovers, and concurrent changes. Run `node --test tests/causal-evaluation.test.mjs` against the running app to verify the pins and replay both contrasts.

Use `GET /api/knowledge/causal-evaluations` to list records, `?replaySlug=<slug>` to filter by replay, or `?slug=<slug>` to read an exact assessment. An editor-authenticated `POST` takes `slug`, `replaySlug`, `source`, `rationale`, `interpretation`, `estimand: { population, intervention, comparison, outcome }`, and `comparisons`. Each comparison supplies its archive `slug` and `identificationAssumptions` with keys `comparability`, `exposure`, `interference`, and `confounding`. Each key gives a `status` (`supported`, `limited`, or `unverified`) and a `rationale`. The server takes the estimated contrast and sampling interval from the pinned comparison. Predictive score records stay in the outcome evaluation workflow.


### Release-pinned intervention studies

Open a published intervention model in **Scientific releases**, then choose **Intervention studies** to start from the framework’s active release. To start from another published model, open its snapshot and choose **Start a study with Release N**. Freezing the protocol pins the release shown on the form. The supported model has a binary intervention construct with a unary balanced assignment prior, a normalized directed path to the latent outcome, and a scoring likelihood on the latent outcome. The path can go through a binary receipt mechanism. In the model, inactive assignment means comparison and active assignment means intervention. The forecast averages the scoring likelihood over the released outcome probabilities under each assignment.

Freeze the arm protocols, assessment plan, causal assumptions, planned simulated enrollment, and forecasts before generating balanced randomized assignments. Record each participant’s delivered arm, including deviations, and then a binary outcome from a separate scorer who was blinded to assignment. The study shows delivery as recorded and calculates observed rates by **assigned arm** after all participants have outcomes. Study outcomes stay with the trial and its scoring procedure.

After publishing another release, open the earlier study from **Frozen studies**. Its forecast replay uses the original release UUID and snapshot fingerprint, and **Replay JSON** includes the protocol, provenance, and all study records. The fraction-mastery browser fixture checks frozen rates of 30% and 70%, observed rates of 1/2 and 2/2, and replay after publishing a changed intervention model.

After all participants have scored outcomes, use **Study research review**. The evaluation shows the observed minus frozen forecast rate for each assigned arm. Inspect its scoring records, rate the evidence quality, and assess each recorded delivery deviation. Save findings and a successor proposal linked to the release that supplied the frozen forecasts. The review reopens with the study and appears in **Replay JSON**.

From a saved review, select **Open successor workspace**. Define the receipt mechanism, enter receipt probabilities for each assignment arm, and specify how receipt changes the latent outcome probability. Publication creates a new release based on the pinned parent and retains its scoring procedure. **Study arm forecast comparison** shows both arm forecasts from the saved study beside those from the published successor. Receipt probabilities are model inputs supplied by the author.

From the published successor’s forecast comparison, select **Start fresh comparison study**. The new study carries forward the source protocol and scoring procedure and freezes both release fingerprints, both arm-outcome forecasts, and the successor’s receipt forecasts before assignment. Record lesson receipt separately from assigned arm and delivered activity, then enter the blinded scorer’s outcomes. The completed study reports observed receipt, observed positive rates by assigned arm, and the mean Brier score for each model on the same outcomes. **Replay JSON** includes both release pins and the study records.

After the comparison is complete, use **Study comparison decision** to record adoption of the successor, retention of the pinned parent, or a request for more evidence. The study keeps the decision, rationale, provenance, and original release pair together in the workspace and **Replay JSON**.

From a saved **Request more evidence** decision, choose **Start requested study** and freeze a larger, even-sized simulated cohort. It keeps the prior study’s release pair, forecasts, and protocol. Record fresh lesson receipt and independently scored outcomes, then use **Revisit study comparison decision**. The revised decision is saved with the new cohort, and the original request and follow-up link are available in both study histories.

From a saved intervention **Adopt successor** or **Retain pinned parent** decision, choose **Apply in Scientific releases**, then **Apply saved decision**. This selects the release from the frozen pair as the framework’s active release. Active release history links back to the supporting intervention study.
