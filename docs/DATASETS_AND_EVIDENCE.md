### Datasets and observation provenance

A dataset has a stable ID and domain-scoped slug. Each immutable version freezes the submitted source text and its UTF-8 SHA-256, source and sampling metadata, raw observations, transformation specifications, and derived observations. Raw observations keep the source token, interpreted value, unit, and one-based source line and cell position. A derived observation identifies its versioned transformation and every raw input by row key and column key within that same dataset version.

The [2024 ACS rent-burden example](examples/acs-2024-rent-burden.json) preserves the header and four rows from the U.S. Census Bureau's B25070 summary file. It includes the United States, Connecticut, Massachusetts, and Rhode Island. The percentage uses the sum of the published brackets at 30% and above divided by the total after subtracting the “not computed” count. The source margins of error are retained. The derived shares are point estimates. [Census summary file](https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/1YRData/acsdt1y2024-b25070.dat) · [Census variable definitions](https://api.census.gov/data/2024/acs/acs1/groups/B25070.html)

With the local database and Next.js running, import the bundled excerpt through the editor API.

```sh
node scripts/ingest-dataset.mjs examples/acs-2024-rent-burden.json
```

The command prints the version URL and source fingerprint. Open [the local example](http://127.0.0.1:3000/api/knowledge/datasets?domain=housing-affordability&slug=acs-2024-rent-burden&version=1) to inspect the four percentages, transformation, and source cells.

- `POST /api/knowledge/datasets` accepts the JSON shape shown in the example and uses the existing editor bearer token. Omit `expectedVersion` for a new slug. To append a version, pass the latest `expectedVersion` with the complete new source, metadata, and transformation input. A competing append to the same version returns 409.
- `GET /api/knowledge/datasets?domain=…&slug=…&version=…` retrieves the exact source and observations. Omit `version` to read the latest. Keep the version when citing or reproducing an analysis.
- The default adapter accepts UTF-8, unquoted pipe-delimited excerpts. Both adapters accept up to 500 rows and 10,000 selected numeric cells. Declare the row key, numeric columns, their units and coding, and the missing tokens in metadata. The version 1 `percent-of-total` transformation computes `100 × sum(numerator) / (total − sum(exclusions))` within each row. Missing inputs and zero denominators produce a null value with a reason.

The [dataset contracts](../src/knowledge/dataset-types.ts) define the records shared by ingestion, version storage, and evidence promotion. The [pipe-delimited adapter](../src/knowledge/pipe-delimited-observations.ts) reads stored source text and declared columns into ordered raw observations. The [ingestion pipeline](../src/knowledge/dataset-observations.ts) applies versioned transformations to those observations and attaches declared coverage. Evidence promotion binds a derived observation to an exact observed-variable definition revision.

To reproduce a derivation, retrieve an exact dataset version and submit its `sourceText`, `metadata`, and `transformations` under a fresh dataset slug. Set the top-level `sourceAdapter` to the archived `metadata.sourceFormat`. Archived pipe-delimited versions also replay with the default adapter. Compare the fingerprint and the ordered raw and derived observations with the archived version.

#### Aggregate survey observations

Set the top-level `sourceAdapter` to `survey-jsonl-v1` to ingest aggregate answers from a survey export. The [synthetic housing confidence survey](../examples/synthetic-housing-confidence-survey.json) can be submitted with the same ingestion command and promoted through the same evidence endpoint.

Each line is a JSON array. The first element is a unique cohort key named by `metadata.keyColumn`. The remaining elements follow `metadata.columns` in declaration order. Each answer is a finite JSON number, `null`, or a string exactly matching a declared missing token. The raw observation preserves the JSON token as submitted, and its source column is the one-based array position, including the cohort key. The dataset version records the adapter in `metadata.sourceFormat`.

Use aggregate counts with an explicit denominator and documentation of the survey question, collection scope, sampling, and missingness. The example contains synthetic counts and computes a cohort share from usable answers.

#### Sharing dataset evidence across structural releases

With the editor token, send `POST /api/knowledge/dataset-evidence` with `datasetId`, `datasetVersion`, `transformationSlug`, `rowKeys`, `target: { entityId, definitionId, revision }`, `source`, and `rationale`. The target must be an exact observed-variable definition in the dataset's domain. The API promotes nonmissing derived observations and returns the existing record IDs when the same observations are promoted again for that target.

For the ACS example, use dataset version 1, transformation `rent-burden-30-plus`, and row keys `0100000US`, `0400000US09`, `0400000US25`, and `0400000US44`. Define the target as the percentage of renter-occupied housing units paying at least 30% of household income in gross rent among units with a computed ratio. Read the records with `GET /api/knowledge/dataset-evidence?datasetId=…&datasetVersion=1` or inspect one via `GET /api/knowledge/dataset-evidence/{id}`. Each record contains the pinned dataset ID, version and fingerprint, the transformation, and the exact raw tokens and coordinates used in the calculation.

Use the same exact observed-variable definition for each candidate. Supply `structuralEvidenceIds` and the exact `measurementModels: [{ id, revision }]` pins in the validation and publication requests. Publication freezes the selected evidence and measurement revisions. Dataset promotion remains available for exploratory records before a measurement is selected. The ACS state observations overlap the national observation, and the derived percentages are point estimates.

#### Observation coverage

To pin evidence for a variable with an equation-level `contract`, also declare the modeled `referencePeriod: { start, end }` on its equation. Use inclusive `YYYY-MM-DD` dates. At dataset ingestion, add `metadata.observationCoverage` entries in the form `{ rowKey, transformationSlug, coverage }`. Each `coverage` declares the exact `population` definition pin, `geography: { namespace, code }`, `temporalResolution`, and `referencePeriod: { start, end }` for that derived observation. The reference period describes when the observation applies. The dataset's `collectionPeriod` describes when it was collected.

New measurement bindings require all four observation coverage fields and a pinned measurement revision with declared target coverage. If the observation has a different scope, declare `coverageMapping: { sourceCoverage, source, rationale }` on the measurement. The evidence must match that source coverage. Existing releases retain their recorded `unverifiedCoverage` exceptions and inline measurement definitions for replay.

New compositions expose only evidence with complete coverage and an exact constituent measurement model revision. A historical constituent with incomplete evidence can still supply its structural equations. Archived compositions keep their recorded evidence rules.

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
