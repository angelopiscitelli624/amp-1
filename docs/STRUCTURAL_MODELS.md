#### Sharing dataset evidence across structural releases

With the editor token, send `POST /api/knowledge/dataset-evidence` with `datasetId`, `datasetVersion`, `transformationSlug`, `rowKeys`, `target: { entityId, definitionId, revision }`, `source`, and `rationale`. The target must be an exact observed-variable definition in the dataset's domain. The API promotes nonmissing derived observations and returns the existing record IDs when the same observations are promoted again for that target.

For the ACS example, use dataset version 1, transformation `rent-burden-30-plus`, and row keys `0100000US`, `0400000US09`, `0400000US25`, and `0400000US44`. Define the target as the percentage of renter-occupied housing units paying at least 30% of household income in gross rent among units with a computed ratio. Read the records with `GET /api/knowledge/dataset-evidence?datasetId=…&datasetVersion=1` or inspect one via `GET /api/knowledge/dataset-evidence/{id}`. Each record contains the pinned dataset ID, version and fingerprint, the transformation, and the exact raw tokens and coordinates used in the calculation.

Use the same target definition in the competing model equations. In **Scientific releases**, enter the same **Dataset evidence IDs** when publishing each model, or send `structuralEvidenceIds` in the validation and publication requests. Compatibility checks use the exact definition revision. A release freezes the selected evidence and exposes it separately from the compiled model's joint distribution. The ACS state observations overlap the national observation, and the derived percentages are point estimates.


### Linear-Gaussian structural models

Structural models have a stable ID and immutable revisions. Each revision records the sealed composition used to author it, the exact definitions it uses, and its provenance. A release in the same domain can select that revision when its framework composition contains the same variable, population, and context definitions.

1. Use the editor bearer token with `POST /api/knowledge/structural-models`. Send `domain` and `framework` slugs, the sealed framework `revision`, `label`, `source`, `rationale`, and a `specification` with `kind: "linear-gaussian"`, `assumptions`, and `equations`. You can also pin `population` and `context` definitions. To append a revision, include the returned `modelId` (the response's `id`) and `expectedRevision` with the new specification.
2. Give every variable one equation with `variable: { entityId, definitionId, revision }`, a finite `intercept`, a positive finite `noiseVariance`, and `parents: [{ entityId, coefficient }]`. Variables reference a construct or an observed variable. A root has an empty parent list. Each parent refers to another equation's variable by entity ID. Optional population and context pins use the same reference shape as `variable`.
3. Retrieve the exact artifact via `GET /api/knowledge/structural-models/{id}?revision=N`. Select it in **Scientific releases**, or send `structuralModel: { id, revision }` with the normal release body. Use the same pin with `POST /api/knowledge/releases/validate` to check compatibility before publishing. Each release selects one model family. Competing frameworks can share the exact variable definitions and publish different structural models.
4. Open the release and select **Compile structural model**, or call `GET /api/knowledge/releases/{id}/compile`. The result includes the frozen equations and the implied joint means and covariance. The `joint.entityIds` array specifies the order of the means and both covariance axes.

This model family supports up to 64 variables in an acyclic graph with fixed coefficients and independent zero-mean Gaussian residuals. Compilation gives the unconditional joint distribution.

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

#### Housing supply and financing observations

Run `node scripts/compare-acs-housing-models.mjs --with-indicators` to ingest the two source excerpts, publish successor releases with the same structural equations, and compare the models using three evidence records per geography.

- The supply indicator is the share of all housing units built in 2020 or later. The calculation uses the 2024 ACS estimates for the same geography as each pinned rent-burden record. [Census table B25034](https://data.census.gov/table/ACSDT1Y2024.B25034)
- The financing indicator is the 2024 national average 30-year fixed mortgage rate of 6.72%. Every geographic run uses this same national context record. [Freddie Mac 2024 PMMS archive](https://www.freddiemac.com/pmms/archive?year=2024)

The `gaussianMeasurements` array pins each calibration. Each observation equals `intercept + loading × target` plus independent Gaussian measurement error. An optional `observationTarget` identifies a published proxy distinct from the structural variable it informs. Omitted intercepts and loadings default to zero and one. Select at most one record per channel. Non-context observations must share a row key. A channel with an explicit `contextRowKey` can use that record in each separate geographic run. Joint inference scores each new observation conditional on those already used.

The example uses a 4% recent-stock share and a 6% mortgage rate as the zero-pressure reference points. The supply loading is −2 percentage points per standardized unit with a 1-point error SD. The financing loading is +1 with a 0.5-point error SD. These inputs are proxy calibrations chosen for illustration. The rent-burden error SD remains 2 points. The national and state records overlap, and the comparisons are each interpreted separately.

#### Measurement validation

Use `POST /api/knowledge/measurement-validations` with the editor bearer token to publish a review of one released Gaussian observation channel for a stated use. The review is a versioned artifact independent of the model release and its structural validation.

| Field | Content |
| --- | --- |
| `release` | The exact release pin `{ id, snapshotSha256 }`. |
| `measurementModel` or `observationEntityId` | Choose one selector. Use the exact released measurement pin `{ id, revision }` to distinguish channels that share an observed entity. Use `observationEntityId` when it identifies one channel in the release, using the measurement's `observationTarget` when declared. |
| `intendedUse` | A `slug`, target `quantity` and `unit`, `population`, `geography`, and inclusive `referencePeriod: { start, end }` with ISO dates. |
| `proxyEvidenceIds`, `referenceEvidenceIds` | One or more compatible observation IDs frozen in the release and optional distinct dataset evidence IDs for a comparison measure. |
| `findings` | One finding each for `construct`, `population`, `geography`, `temporal`, and `criterion`. Each specifies `dimension`, `status`, `rationale`, and `sources: [{ label, url }]`. Use `supported`, `mismatch`, or `insufficient-evidence` as the finding status. |
| `conclusion`, `source`, `rationale` | The review conclusion and publication provenance. |
| `validationId`, `expectedVersion` | Omit when publishing the first review. Supply both to revise the same released observation channel and intended-use slug. |

The server derives `unsupported` from any recorded mismatch, `insufficient-evidence` from an unresolved finding without a mismatch, and `supported` when every finding is supported. Findings are authored scientific judgments with citations. The artifact freezes the measurement, evidence, intended scope, and review provenance. Read an exact version at `GET /api/knowledge/measurement-validations/{id}?version=N` or list current versions at `GET /api/knowledge/measurement-validations?releaseId=…` with optional `use`. The Massachusetts ADU case displays its review under **Evidence and limitations**.
