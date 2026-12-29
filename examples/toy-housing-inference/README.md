### Toy housing inference

Open the published housing supply framework revision 2 and select **Run toy inference**. The result is also available at `GET /api/knowledge/releases/{id}/inference`.

Model v1 starts with independent binary priors of 30% for constrained supply, 40% for housing affordability pressure, and 25% for permit reform. The supply claim has weight 3 when both participants are active. The reform claim has weight 0.5 when all three participants are active. Both factors have weight 1 otherwise. The observed positive supply-constraint signal has likelihood 0.8 when constrained supply is active and 0.2 otherwise. These are toy assumptions for the demonstration.

The engine enumerates the binary assignments, multiplies the prior masses and factor weights, then normalizes. Applying evidence adds its likelihood multipliers before normalizing again. The API returns the exact release identity and fingerprint, model version, and original snapshot pointers for the variables, factors, and observation targets.

Select **Compare inference** on the housing workspace to compare published supply revision 2 with published demand-and-financing revision 1. Both use the same released supply definition, 30% base prior for supply constraints, and observation likelihoods. The demand model adds a 30% financing prior and uses 40% for its own housing-cost burden definition. Its released claim gets weight 3 when financing pressure and housing-cost burden are both elevated, and 1 otherwise. The supply indicator is isolated in this model, so the supply signal updates that indicator while the financing and housing-cost probabilities remain at baseline.

The **Evidence scenario** selector runs supply only, financing only, or both. The financing signal has likelihood 0.75 when financing pressure is elevated and 0.25 otherwise. Supply toy model v2 adds an isolated financing indicator from the published snapshot with a 30% prior. The demand model already has an isolated supply indicator. Each model can therefore update both mechanisms with evidence while housing-cost burden responds through its own released claim factors. For the joint run, the two signals are treated as independent conditional on their target states, so their likelihoods multiply.

Every run reads immutable evidence records. Each stores the simulated outcome, exact target definition revision, source, recording provenance, and likelihood rationale. **Rerun from this evidence** pins all selected record IDs. Each posterior result carries its release fingerprint and target pointers alongside those IDs.

`GET /api/knowledge/inference/comparison` and `GET /api/knowledge/releases/{id}/inference` default to supply only. Use `?scenario=financing` or `?scenario=both` to select the other seeded cases. Alternatively, pass up to four distinct `evidenceId=<uuid>` parameters to pin exact records. Multiple records can measure the same target and are treated as independent readings given its state. Retrieve a record at `GET /api/knowledge/evidence/{id}`. To record a separate simulated observation, send `POST /api/knowledge/evidence` with the editor bearer token and `domainId`, `slug`, `label`, `observedValue` (`positive` or `negative`), `target` (`entityId`, `definitionId`, `revision`), `likelihood` (`active`, `inactive`), `likelihoodRationale`, `source`, and `rationale`. The likelihood weights apply to the observed value under each state.

Run `npm run test:inference` after publishing both fixture revisions. The tests compare both results against hand-calculated masses and store a separate neutral observation to verify that reruns use the selected record.

### Bayesian model comparison

The **Bayesian model comparison** table starts both toy models at 50% prior support. It multiplies each model's prior by its probability of the selected evidence and normalizes across the two models. The Bayes factor divides the supply model's evidence probability by the demand model's. The joint case uses each model's marginalized joint evidence probability.

`GET /api/knowledge/inference/model-comparison` returns all three seeded cases, with the evidence record IDs, exact release fingerprints, and toy model versions. The existing `/api/knowledge/inference/comparison` response also includes `modelComparison` for the selected scenario or pinned evidence IDs. These results reflect the published toy models and simulated likelihoods.

### Joint-evidence sensitivity

In **Compare inference**, vary the supply model prior and each signal's likelihood under its active and inactive states. The demand prior is the complement of the supply prior. The Bayes factor describes which model the joint evidence favors at equal priors. The break-even supply prior is `1 / (1 + Bayes factor)`. Below that value the demand model has greater posterior support, and above it the supply model does. **Neutral supply signal** and **Neutral financing signal** assign equal likelihoods to both states for the chosen signal, starting at equal model priors.

`GET /api/knowledge/inference/sensitivity` accepts `supplyPrior`, `supplyActive`, `supplyInactive`, `financingActive`, and `financingInactive` as probabilities from 0 to 1. Unspecified fields use even prior support or the stored likelihoods. **Pinned sensitivity JSON** includes those inputs plus both release IDs and evidence record IDs in the URL. Overrides apply only to the run, and the response includes both the original records and the effective inputs.

### Expected information gain

In **Compare inference**, the ranking starts at the model posterior after both stored signals with equal initial model priors. Each candidate is a hypothetical binary measurement independent of the previous readings given its target state. The model’s current target-state posterior and the candidate’s active and inactive likelihoods determine the probability of each outcome. The score in bits is current model entropy minus the probability-weighted model entropy after each possible outcome.

`GET /api/knowledge/inference/information-gain` returns the ranking, the outcome probabilities and resulting model support, and the released definition behind each prediction. Repeat candidates use their corresponding stored signal calibrations. The housing-cost burden check uses toy likelihoods of 0.9 when active and 0.1 when inactive, and a fair-coin control provides a zero-gain check. **Pinned ranking JSON** includes the method version, both release IDs, and both evidence IDs. Candidate outcomes are hypothetical and add no evidence records.

To record the simulated positive financing follow-up, send `POST /api/knowledge/inference/information-gain/follow-up` with the editor bearer token and a JSON body containing `source` and `rationale`. The server verifies the financing follow-up is ranked first, takes its calibration from the ranking, and records a separate immutable observation with a link back to the original ranking. A repeat write returns `409` and leaves the recorded observation available at the same ID.

`GET /api/knowledge/inference/information-gain/follow-up` returns the original model support, the completed candidate and its forecast, and the updated support and ranking. The updated ranking omits the completed candidate. In **Compare inference**, switch between the original two signals and the completed follow-up. **Pinned follow-up JSON** carries both release IDs, all three evidence IDs, and the method version.

For round two, `POST /api/knowledge/inference/information-gain/follow-up/supply` accepts the editor bearer token and a JSON body with `source`, `rationale`, `supplyReleaseId`, `demandReleaseId`, `supplyEvidenceId`, `financingEvidenceId`, and `followUpEvidenceId` from the pinned financing round. It verifies the supply follow-up is now ranked first and stores the positive outcome with a link back to that pinned forecast. The `GET` at the same path returns the before-and-after support and remaining candidates. To replay it, pass the same pins and the new `supplyFollowUpEvidenceId` as query parameters. The workspace offers a view for each round.
