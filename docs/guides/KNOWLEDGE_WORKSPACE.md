Open
the [housing graph](http://localhost:3000/api/knowledge/graph?domain=housing-affordability&framework=supply-constraints)
to see the latest sealed composition. Add `&revision=1` for its earlier composition, or set
`framework=demand-and-financing` to see the competing framework. The response includes the exact entity definitions,
claim revisions, relationships, and provenance selected by that composition. These records are an illustrative fixture.
A sealed composition is a historical framework version. Scientific release publication is separate.

### Knowledge workspace

Open a domain from the [domain list](http://localhost:3000/#domains), then choose a framework or use the domain’s
**Workspace** link. Select a record in the graph or record list to
inspect its definition, scope, connections, and provenance. Use **Compare revisions** to compare the active graph with
another framework or an earlier revision, including membership and relationship changes.

Open **Scientific releases**, select a published Poisson or linear-Gaussian release, and use **Compare holdout predictions**.
Choose a second release and enter the forecast cutoff and availability rationale for each candidate. Poisson uses the
release's frozen split. For linear-Gaussian releases, select common holdout outcomes and training evidence for each candidate.
The results show observed outcomes, predictive scores, paired totals, and variance components. Missing or failed predictions
appear on the affected rows. With a publisher credential, use **Save holdout comparison** to archive the result with a title,
source, and rationale. In either original release, open it under **Saved holdout comparisons** and use **Replay holdout comparison**
to verify that the pinned inputs reproduce the archived result.
[Held-out comparison protocol](../inference/HELD_OUT_PREDICTIVE_COMPARISON.md)

For a single released Poisson model, use **Compile Poisson model**, then **Evaluate held-out counts**. Choose **Replay prediction trace** beside a row to inspect its pinned measurement and dataset observations, log-link inputs, predictive variance, and score. [Poisson prediction trace](../inference/POISSON_COUNT_MODELS.md#prediction-trace)

Choose **Replay training-row omission** beside a held-out count to see how its prediction changes when each complete training row is omitted. The displayed differences are the full-fit values minus the refitted values. [Training-row omission](../inference/POISSON_COUNT_MODELS.md#training-row-omission)

Choose **Coefficient prior sensitivity** beside a held-out count to compare the released fit with an alternative uniform prior for one coefficient. Enter bounds and a rationale, then choose **Replay prior sensitivity**. The table reports alternative minus released changes. Open **Prior sensitivity replay request** to copy the pinned execution and alternative prior together. [Coefficient-prior sensitivity](../inference/POISSON_COUNT_MODELS.md#coefficient-prior-sensitivity)

For a released Gaussian-to-Poisson composition, choose **Compile composed model**, select any Gaussian conditioning evidence, and choose **Predict the held-out count**. Use **Replay composed prediction trace** to inspect the constituent releases, standardized Gaussian predictor, and the three sources of predictive variance. [Composed prediction trace](../MODEL_COMPOSITION.md#composed-prediction-trace)

After a composed prediction with conditioning evidence, choose **Replay Gaussian observation omission**. Each row shows the result after dropping one observation, with signed changes from the full selection in parentheses. The Poisson fit and held-out count stay fixed. [Gaussian observation omission](../MODEL_COMPOSITION.md#gaussian-observation-omission)

Choose **Replay Poisson training-row omission** after a composed prediction to refit with one Poisson training row dropped at a time. The table shows the held-out prediction and its variance components with the Gaussian predictor held fixed. [Composed training-row omission](../MODEL_COMPOSITION.md#poisson-training-row-omission)

Choose **Coefficient prior sensitivity** after a composed prediction to compare alternative uniform bounds for one Poisson coefficient. The Gaussian predictor stays fixed. The table reports signed changes in the count prediction and its variance components. [Composed coefficient-prior sensitivity](../MODEL_COMPOSITION.md#poisson-coefficient-prior-sensitivity)

For a version 4 Gaussian composition, choose **Compile composed model**, select the outcome and period and any Gaussian observations, then use **Replay affine Gaussian trace**. The trace links the selected marginal to its pinned equations, same-period mappings, and measurement evidence. [Same-period affine trace](../MODEL_COMPOSITION.md#replay-a-same-period-affine-gaussian-trace)

For fixed-coefficient v2 and v3 compositions, the same action traces an outcome by entity. The v3 trace includes the source and target scopes and the provenance for any geographic or temporal transfer. [Entity-keyed affine trace](../MODEL_COMPOSITION.md#replay-a-fixed-coefficient-v2-or-v3-affine-gaussian-trace)

For a calibrated composition that propagates fitted coefficients, choose **Compile composed model**, select an outcome and any Gaussian observations, and use **Replay calibrated uncertainty trace**. Inspect the within- and between-component variance, the pinned training pairs, and the weights used in the replay. [Calibrated affine uncertainty](../MODEL_COMPOSITION.md#replay-calibrated-affine-uncertainty)

For a composition with both measurement families, choose **Compile composed model**, select an outcome and observations from each family, and use **Replay mixed conditioning trace**. Inspect the marginal at each stage, the pinned ordinal intervals, and the joint score terms. For calibrated mixtures, expand **Quadrature weights** to compare the prior and the two conditioning stages. [Mixed composition trace](../MODEL_COMPOSITION.md#replay-mixed-conditioning-in-a-composition)

For a standalone ordinal release, choose **Compile structural model**. Under **Ordinal response trace**, select an outcome and the survey responses to condition on, then choose **Replay ordinal response trace**. The result shows the joint response probability, the latent outcome’s moments, and links to the pinned evidence and measurement revisions. [Ordinal response trace](../INFERENCE.md#replay-an-ordinal-response-trace)

Choose **Replay mixed observation omission** to drop one selected observation at a time. The table shows the resulting posterior mean and variance, with the full-selection value minus the value after omission in parentheses. For calibrated mixtures, it also shows within- and between-component variance. Expand **Omission quadrature weights** to compare the full-selection and reduced weights. [Mixed observation omission](../MODEL_COMPOSITION.md#replay-mixed-observation-omission)

From the latest framework revision, stage additions, edits, and removals for definitions and claims in one **Framework draft**.
When building a claim, you can select a definition staged for addition as a participant. When removing a definition, stage edits or removals for any claims that still use it.
Review the draft and undo individual changes as needed. The draft stays available in the same browser tab.
Enter the framework source, rationale, and editor token from `.amp-dev/knowledge-write-token`, then choose **Apply to framework**
to publish the entire draft as one revision. If the framework advances, review the draft against the latest revision before applying.

Use `?domain=<slug>&framework=<slug>&revision=<number>` to open a specific graph. Omit `revision` to open the latest.
