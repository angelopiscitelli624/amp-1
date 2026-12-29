### Binary measurement

An editor can publish a binary measurement model for one variable and run it against one pinned observation. New releases store `measurement.constructRef`, an exact definition of an entity with kind `construct` in the selected framework revision. Each operationalization UUID identifies an immutable observation procedure. The release freezes the procedure, prior, and likelihood calibration.

Older clients may still send `measurement.construct` with an untagged definition reference. Publication checks its semantic type and stores the canonical `constructRef`. Previously published snapshots retain their original references and fingerprints, and their compiled models and inference remain available.

| Endpoint | Input or result |
| --- | --- |
| `POST /api/knowledge/measurement/operationalizations` | Send `domainId`, `label`, `procedure`, `source`, and `rationale`. Save the returned UUID. |
| `POST /api/knowledge/releases` | Add `measurement` with `constructRef: { kind: "construct", entityId, definitionId, revision }`, `operationalizationId`, `priorActive`, and `positiveLikelihood` with `active` and `inactive` probabilities. Negative likelihoods are the complements. |
| `POST /api/knowledge/releases/validate` | Send the same measurement and framework revision to validate the construct and calibration before publication. |
| `POST /api/knowledge/measurement/observations` | Send `operationalizationId`, `observedValue` (`positive` or `negative`), `source`, and `rationale`. Save the returned evidence UUID. |
| `GET /api/knowledge/releases/{id}/compile` | Inspect the compiled prior, likelihoods, and model location in the snapshot. |
| `GET /api/knowledge/releases/{id}/inference?evidenceId={uuid}` | Run inference against the exact observation and receive the posterior with the release fingerprint and evidence record. |

`npm run test:knowledge` publishes a simulated fraction-mastery fixture and verifies that a correct answer updates a prior of 0.2 to a posterior of 2/3. It also publishes a revised calibration and replays the original pinned run.

### Directed binary structure

A release can also define one directed dependency from a second binary latent variable to the measured construct. Include `structure` in the release body with `parent` (`entityId`, `definitionId`, and `revision`), `parentPriorActive`, and `childActiveGivenParent`. The `active` and `inactive` entries give the probability that the measured construct is active for each parent state. Omit `measurement.priorActive` for this model. It is derived from the parent prior and conditional probabilities.

Compilation exposes the directed factor and its location in the release snapshot. Inference uses the same pinned evidence endpoint and returns the measured construct's `posterior` plus `posteriors` for both variables, keyed by compiled variable ID. The fraction fixture uses fraction magnitude understanding as the parent. The same correct answer updates its probability from 1/4 to 15/32 and fraction equivalence mastery from 1/5 to 2/3.

### Release-defined binary factor graphs

To publish explicit factor tables, send `binaryFactorGraph: { factors: [...] }` in the release body in place of `measurement` and `structure`. Each factor has an ordered `scope` of exact entity definition references (`entityId`, `definitionId`, and `revision`) from the framework revision. A scope of length *n* takes 2ⁿ entries. States are ordered inactive then active, with the rightmost variable changing fastest. A two-variable table lists inactive/inactive, inactive/active, active/inactive, then active/active.

- A `potential` factor takes `weights`, finite nonnegative entries with at least one positive entry. The weights need no individual normalization.
- An `observation` factor takes `operationalizationId` and `positiveLikelihood`, one probability per state assignment. Negative likelihoods are the complements. Each operationalization identifies one factor, and repeated observations with distinct evidence IDs contribute separate likelihoods.

The compiler returns executable tables and their snapshot locations under `binaryFactorGraph`. The inference endpoint accepts up to 16 distinct pinned `evidenceId` values and returns a marginal for each variable in `posteriors`. Omit evidence IDs to compute the prior marginals. Exact enumeration supports up to 12 binary variables and 64 factors. Existing measurement and directed releases compile to the same executable tables.

In **Scientific releases**, open a published binary model and select **Compile factor graph** to inspect its executable weights and likelihoods. Under **Compare binary models**, select another published release from the domain and observations from procedures shared by both releases. To set explicit priors, enter the first release’s probability and a rationale. Leave both fields blank for a 50/50 comparison of fresh evidence. Run the comparison to see support, the Bayes factor, and the evidence assumptions. **Open acquisition run** carries the completed comparison’s releases, evidence, and optional prior and rationale into the follow-up workflow.

To author a binary model, select an unpublished framework revision in **Scientific releases** and enable **Include a binary model**. Create an observation procedure or reuse one from the domain. Add potential and observation factors, select their variables in table order, and enter one weight or positive likelihood per assignment. The editor calculates the negative likelihoods. Select **Validate binary model**, then fill in the release details and publish. Editing a factor clears its validation result, and the server validates the draft again at publication.

To record an initial observation, open a published binary release and expand **Record initial evidence**. Select one of its published procedures, enter the observed outcome, source, and rationale, and submit with the editor token. The stored observation appears immediately under **Compatible evidence** when the second release uses the same procedure.

### Binary factor graph model comparison

Use `GET /api/knowledge/inference/binary-model-comparison?numeratorReleaseId={uuid}&denominatorReleaseId={uuid}&evidenceId={uuid}`. Supply two distinct release IDs and one to 16 distinct pinned observations that both releases can score. The Bayes factor is the numerator release's joint evidence probability divided by the denominator release's. Each model's evidence probability divides its evidence-weighted partition by its prior partition, so changing the scale of a potential without changing its relative weights leaves the score unchanged. The response includes model support, latent posteriors, release fingerprints, and the prior joint state probabilities and likelihood table for each observed factor.

For explicit model priors, include both `numeratorModelPrior=0.75` and a URL-encoded `modelPriorRationale`. The denominator prior is the complement. The response echoes the rationale and applies the prior odds to the Bayes factor to obtain posterior model support. Requests without these parameters use equal priors.

In the fraction-mastery fixture, increasing the magnitude-understanding prior from 0.25 to 0.75 raises the mastery prior from 0.20 to 0.40. The correct-answer likelihood is 0.80 with mastery and 0.10 otherwise in both releases. The marginal probability of the same correct answer is therefore 0.38 in the numerator and 0.24 in the denominator, yielding a Bayes factor of 19/12. If only the denominator assigns zero probability, `bayesFactor.infinite` is `true`; a release with zero evidence probability has `null` latent posteriors.

### Trace observed evidence updates

Post the `request` from a release-defined binary factor graph's `format=execution-v1` conditioning response to `/api/knowledge/inference/execution/replay?diagnostic=binary-evidence-update-v1&variableId=<compiled-variable-id>`. Use at least one pinned observation and select a variable from the released graph. The response includes the replayed execution and a version 1 `trace` that links each observed result to its released likelihood factor and scope.

The trace starts at the prior and reports the active-state probability before and after each observation in request order. It reports the signed change in percentage points and the change in natural log odds when both states have positive probability before and after the update. Every step conditions on the preceding observations. A different order can change individual steps while reproducing the final posterior within numerical precision. Zero joint support retains the conditioning error.

In the Knowledge Workspace, run **Compare binary models** and select **Trace evidence updates** for a latent variable within one release. Model support and acquisition forecasts remain in their existing views.

### Binary factor graph information gain

Use `GET /api/knowledge/inference/binary-information-gain` with the same release IDs and pinned evidence parameters as model comparison. Each operationalization present in both releases is a candidate for a fresh reading. Readings are conditionally independent given the graph state. The endpoint uses each model's posterior joint state probabilities over the candidate's factor scope to forecast both outcomes. It ranks candidates by the current model entropy minus the probability-weighted model entropy after the possible outcomes, in bits.

The ranking endpoint accepts the same optional model prior and rationale. Its baseline comparison records those inputs and the ranking uses the resulting posterior model weights. Comparisons and rankings that include a follow-up recorded with explicit priors inherit the saved prior and rationale for that release pair, including when the release order is reversed. Requests with conflicting saved or supplied priors or rationales return `422`.

With the original pinned correct answer, the fraction fixture ranks the fraction magnitude check first at about 0.08802 bits, a fresh reading of the original assessment item second at about 0.01115 bits, and an always-positive control last at 0 bits.

### Acquiring a binary follow-up

Send an editor-authorized `POST /api/knowledge/inference/binary-information-gain/follow-up` with `numeratorReleaseId`, `denominatorReleaseId`, `evidenceIds` containing one to 15 pinned observations, the top candidate's `operationalizationId`, the measured `observedValue` (`positive` or `negative`), `source`, and `rationale`. The server checks the candidate against the pinned ranking and records a single acquisition per release pair and evidence set. The response includes the original ranking, the recorded outcome and its forecast, and the updated ranking with completed acquisitions removed. A duplicate write for the same round returns `409`.

To record a round with explicit priors, also send a numeric `numeratorModelPrior` and a text `modelPriorRationale` in the JSON body. Later rounds inherit them from the pinned follow-up evidence and can omit both fields. A round without a supplied or inherited prior uses equal priors.

A ranking reports `canAcquire: false` when every remaining candidate has zero expected information gain or the candidate list is empty. A follow-up write in that state returns `422` before creating an observation. Replay remains available for recorded rounds.

Replay a recorded acquisition with `GET /api/knowledge/inference/binary-information-gain/follow-up?followUpEvidenceId={uuid}`. Replay uses the stored prior and rationale, with equal priors for older records. To start a later round, include the recorded evidence UUID with the original pins.

Replay the acquisition history with `GET /api/knowledge/inference/binary-information-gain/follow-up/history?finalEvidenceId={uuid}`. Pass the evidence UUID created by the final acquisition. The endpoint follows the recorded conditioning evidence for the release pair and replays the linked rounds in acquisition order. Each round reports its pins, candidate, recorded outcome, forecast, and model support before and after. The response also gives the final evidence IDs, remaining candidates, and the stopping reason. A history that can still acquire another observation reports `stopped: false` and a null reason.

In the Knowledge Workspace, open **Acquisition history** and enter the final evidence ID. You can reopen a loaded run with `/knowledge?view=history&finalEvidenceId={uuid}`.

For a fresh run, open **Start an acquisition run** in the same view. It starts from the framework’s active release. Select a second release and compatible evidence, or use **Enter pinned IDs** to specify a different release pair. Before selecting **Load forecast**, you can set the first release’s prior probability and enter a **Model prior rationale**. The second release receives the remaining probability. Leave both fields blank to start a new run at 50/50. The forecast displays the priors used, and recorded rounds show the saved rationale in acquisition history.

The history view shows the highest-ranked follow-up and forecasts support for both releases after each possible outcome. Record a measured outcome with its source, rationale, and editor token. Saving opens the updated history. The form is disabled after acquisition stops or when that round already has a recorded follow-up.

The fraction-mastery fixture records a positive magnitude check and a positive repeat assessment. Support for the higher-magnitude-prior release rises from 19/31 to 154/211 after the first round and to 1106/1499 after the second. Acquisition stops with only the always-positive control remaining at 0 bits.

After acquisition stops, open **Research review** in the run history. Inspect the procedure and provenance for each pinned observation, then record a quality rating and notes for each one. Summarize what the evidence taught you and propose a successor by choosing a compared release as its parent and describing the model change. An editor saves one review per completed run. Reopening the history shows the saved assessments, findings, and proposal alongside the replay.

From the saved review, select **Author successor release**. Scientific releases opens with the proposal title, the proposed change, and editable copies of the parent model’s factors. Validate the edited model and publish it with provenance. Publication creates a new framework revision from the parent’s composition and links the release to the review. **Run comparison** uses the parent and every observation pinned by the reviewed run. Reopen the published model and comparison inputs through **Open successor release** on the review.

Select **Test successor with follow-up evidence** to start acquisition with the successor, its parent, and the review’s pinned observations. Candidates must use a procedure shared by both releases. The acquisition view shows the highest-ranked shared procedure, its scoring instructions, and forecast support for each outcome. Recording a result adds fresh evidence to this release pair and opens its replayable history.

When the successor test finishes, use **Successor decision** in its acquisition history to adopt the successor, retain the parent, or request more evidence. Record the rationale and source with the decision. The saved decision is linked to the test’s final evidence and the originating research review. Reopening the run or its **History JSON** shows the decision with the replay.

A saved **Request more evidence** opens **Requested follow-up evidence** with the last tested procedure and a forecast conditioned on the whole run. Collect a fresh attempt and record its outcome, independent scorer, source, and scoring rationale. Saving opens the updated test, where **Revisit successor decision** records a new decision alongside the original request. The forecast assumes the attempts are independent given the model’s latent state.

For **Adopt successor** or **Retain parent**, follow **Apply in Scientific releases** from the saved decision and select **Apply saved decision**. Adoption makes the successor active for its framework. Retention keeps or restores the parent as active. Scientific releases marks the active release and links to the decision that selected it. Before any decision is applied, the latest ordinary publication is active. Review-derived successors remain candidates until adopted, and an applied decision pins the active release until another decision is applied.

Opening **Scientific releases** starts the comparison from the active release. Selecting another published release changes the comparison’s starting model. Existing comparison and acquisition links carry their original release and evidence IDs for replay.

**Active release history** lists applied decisions newest first for the selected framework. Each entry shows the release the decision selected, who applied it, and when. **View supporting run** opens the pinned acquisition history and the decision’s rationale.

Use **Restore release** on a history entry to make its release active again. Enter a restoration rationale and source, then select **Restore as active**. This adds a new history entry linked to the selected entry’s supporting run and keeps the original decision in the history.
