# February 2027 NYC congestion pricing forecast

The live registration is `nyc-crz-february-2027-phase-one`. It predicts the arithmetic mean of the 28 daily Manhattan Congestion Relief Zone entry counts under continued Phase 1. It uses the `crz_entries` field across all recorded crossings, hours, and classes. Entries that stay on excluded roadways remain outside the measure. The prior-year February mean is the point benchmark. [MTA feed](https://data.ny.gov/Transportation/MTA-Congestion-Relief-Zone-Vehicle-Entries-Beginni/t6yz-b64h) · [Phase 1 schedule](https://www.mta.info/document/158191#page=15)

The release pins 22 monthly extracts from [February 2025 through November 2026](nyc-congestion-pricing-training-provenance.json). The forecast adds the mean of the nine March–November 2026 year-over-year differences to the February 2026 benchmark. The Gaussian variance includes the sample variance of those monthly differences and a one-lag Bartlett adjustment for uncertainty in the fitted mean. The calculation uses month-level errors, which retain within-month dependence. The release records chronological backtest errors, assumes comparable year-over-year changes across seasons, and provides a nominal interval. Coverage across repeated forecasts remains unverified. Feed-wide detection errors and changes in policy or measurement remain outside the fitted uncertainty.

Run `node scripts/register-nyc-congestion-forecast.mjs --live` against the local knowledge app to publish or retrieve the immutable registration. The command verifies the source archive hash and reuses the registered release on repeat runs. The live registration requires publication before the start of February in New York.

## Outcome evaluation

**Live closeout status, December 24, 2026.** The registration is present and the local live evaluation index is empty. A publication-enabled preflight returned pending before fetching an outcome or writing records. The New York observation window runs through February 28, 2027. The blockers are the complete MTA extract and the dated full-window Phase 1 and feed coverage review.

Once the full month has elapsed, use the [same query](nyc-congestion-pricing-training-provenance.json) bounded to February 1 inclusive and March 1 exclusive. Ingest the returned daily JSON through `/api/knowledge/datasets` with adapter `daily-count-window-v1`, the catalog source URL, the exact bounded query, retrieval vintage, and rolling period. Keep the series `t6yz-b64h`, row `manhattan-crz`, and identity transform over the adapter's `mean-daily-count` column in `entries/day`. Preserve an exact target pin from the registration when promoting dataset evidence. The adapter verifies the calendar and interval labels before forming the monthly mean.

Record a full-window implementation check through `/api/knowledge/intervention-forecasts/implementation`. A confirmed or undetermined material policy deviation makes the observed outcome ineligible for the primary score. Publish that reason or the eligible observation through `/api/knowledge/intervention-forecasts/evaluations`. A reissued extract and a reviewed correction can supersede an evaluation while leaving its original inputs replayable.

The evaluation exposes signed and absolute errors for both forecasts and a single interval-membership result for the model. Pass the archived `comparisonInputs` to `/api/knowledge/inference/comparison/replay` to regenerate the result from stored extracts and the exact release. The synthetic end-to-end test uses a separate case domain and never supplies a live outcome. Causal evaluation remains a separate research question.

## Closeout command

```sh
node scripts/close-nyc-february-forecast.mjs
node scripts/close-nyc-february-forecast.mjs phase-one-review.json
node scripts/close-nyc-february-forecast.mjs phase-one-review.json --publish
```

The first command checks readiness. The second runs the full read-only preflight. The third uses the local knowledge write token to publish eligible evidence, records the exact MTA response with its retrieval vintage and SHA-256, and checks public replay. Ineligible and pending results return a reason without a live write. The command resolves the query from the frozen benchmark, so each retrieval keeps the registered selection and changes only the date bounds and result limit.

The review file supplies `periodStart`, `periodEnd`, an ISO `reviewedAt` timestamp, and publication slugs `reportSlug` and `evaluationSlug`. The `phase` object has checks for `rates-and-payment`, `hours`, `credits-discounts-exemptions`, `zone-boundaries`, and `tolling-continuity`. The `feed` object has checks for `crossings-and-detectors`, `vehicle-classes`, and `zone-and-excluded-roads`. Each check supplies a `status` of `none-detected`, `confirmed`, or `undetermined`, `detail` describing the finding and effective dates, and `references` containing the dates' supporting HTTPS evidence URLs. The reviewer verifies any material gaps using MTA/TBTA operational sources and feed detail. Daily counts alone cannot establish complete detector or crossing coverage. [MTA feed metadata](https://data.ny.gov/api/views/t6yz-b64h.json) · [Adopted Phase 1 schedule](https://www.mta.info/document/158191#page=11)

For a reviewed MTA reissue, choose a new `evaluationSlug` and set `supersedesEvaluationSlug` to the prior scored record from this workflow. Reuse the same implementation report when the review is identical. A corrected implementation review uses a new `reportSlug` and `supersedesReportSlug`. The original evaluation and its replay stay accessible by their exact references.
