### Scientific revision

A revision review connects a disagreement and hypothesis to an exact parent release and archived structural replay. The review records the proposed change and the independent evidence needed to test it. An authorized publication creates the candidate release, the retrospective evaluation, and the publication record in one transaction. The active release stays in place until an authorized adoption or retention decision is recorded. The review shows who authorized each action, their role at the time, its rationale, and the source records. Historical records keep their original authorship.

### Scientific releases

Select a framework revision in the workspace and open **Scientific releases**. Select **Validate revision** to see whether the graph is ready to publish. A passing graph has a problem, at least one hypothesized claim that the framework proposes or adopts, and resolvable claim participants and links. The check covers graph composition. Evidence assessment and authorization for inference are separate.

Enter a release title, source, rationale, and editor token to publish. Each framework has its own sequence of release numbers. A successor links to the previous release and must select a newer framework revision. Published releases store the selected graph, validation results, publication provenance, and the SHA-256 of the stored PostgreSQL JSONB snapshot text. Select an entry in **Published releases** to open its frozen graph or retrieve its JSON.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/knowledge/releases/validate?domain=…&framework=…&revision=…` | Preview validation for an exact sealed framework revision. |
| `POST /api/knowledge/releases` | Publish an exact revision. Send `domain`, `framework`, integer `revision`, `title`, `source`, and `rationale` with the editor bearer token. The server validates again before publication. |
| `GET /api/knowledge/releases?domain=…&framework=…` | List a framework’s published releases, newest first. |
| `GET /api/knowledge/releases/{id}` | Retrieve a release by its persistent UUID, including its stored snapshot. |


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

Structural retrospective evaluations and prospective ADU outcome reviews expose `snapshot.comparisonInputs`. Submit it to the same replay endpoint to reproduce the ordered forecast scores from the archived means, predictive intervals, and observed outcome. Replay checks both release fingerprints and the exact outcome evidence, including its dataset version and source fingerprint. Retrospective replay reports observed minus predicted. Prospective replay also reports absolute error and whether the observed value falls within the frozen 95% predictive interval. The scenario and forecast-generation inputs are in the original evaluation or registration. Forecast scoring compares predictions without model-prior weighting.

Completed binary intervention comparisons with verified forecasts expose `comparison.comparisonInputs`. The replay endpoint recomputes each model's mean Brier score against the recorded outcomes using the frozen probabilities for each participant's assigned arm.

ADU comparison-group analyses expose `snapshot.comparisonInputs`. The replay endpoint recomputes difference-in-differences, synthetic control, or augmented synthetic control from the archived annual evidence panel, its sampling errors, and the control geography order. It returns the estimate, diagnostics, and forecast comparisons. Both study replay records pin the archive UUID, scoring rule, and two release fingerprints. Reverse the `releases` array to reverse the model results while keeping the original cohort or control panel fixed.

Published binary measurement and directed-binary shorthand still compile into the exact factor backend. Their release inference endpoint retains its original response by default. Add `format=scientific-v1` to request the shared result shape. The illustrative housing toy endpoints retain their existing fixture-specific contracts. The release-pinned binary study workflow, structural retrospective evaluations, and prospective ADU registrations remain the authoritative paths for their existing study artifacts and retain their domain-specific scoring rules.
