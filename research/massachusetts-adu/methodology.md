#### Comparison group and pre-policy trends

The follow-up compares Massachusetts with an equal-weight average of New Jersey and Pennsylvania. The comparison states are in the Northeast and had no comparable statewide by-right ADU reform taking effect in 2025. Local zoning and concurrent housing policies can differ. The analysis uses the same ACS B25070 measure for every state and preserves the case's original Massachusetts 2024 and 2025 evidence IDs. [New Jersey State Policy Lab](https://policylab.rutgers.edu/publication/new-jersey-accessory-dwelling-unit-adu-laws-affordable-housing-tools-for-the-nations-densest-state/) · [Pennsylvania legislative record](https://www.palegis.us/legislation/bills/2025/hb2186)

| ACS year | Massachusetts | New Jersey | Pennsylvania | MA minus comparison mean |
| --- | ---: | ---: | ---: | ---: |
| 2021 | 51.61% | 51.53% | 47.93% | +1.88 pp |
| 2022 | 53.41% | 52.15% | 48.58% | +3.05 pp |
| 2023 | 53.01% | 51.09% | 49.27% | +2.83 pp |
| 2024 | 52.38% | 52.23% | 49.38% | +1.57 pp |
| 2025 | 52.49% | 52.94% | 48.78% | +1.64 pp |

The 2024-to-2025 difference-in-differences estimate is **+0.07 percentage points** with an approximate **95% sampling interval of −2.02 to +2.16 pp**. It uses ACS bracket margins of error, a delta-method calculation for the share, and approximate independence across brackets, states, and annual estimates. The interval covers survey sampling under those assumptions. [ACS uncertainty methods](https://www2.census.gov/programs-surveys/acs/tech_docs/accuracy/2021_ACS_Accuracy_Document_Worked_Examples.pdf)

The 2021–2024 gap slope was **−0.12 pp per year** with a 95% interval of **−1.78 to +1.54**. The gap varied appreciably before the policy. Extrapolating its fitted pre-policy trend gives **−0.41 pp** with a prediction-based sensitivity interval of **−6.28 to +5.46 pp**. Using New Jersey alone gives **−0.59 pp** and using Pennsylvania alone gives **+0.73 pp**. With four pre-policy years, one post-policy year, and a statewide outcome that includes Boston, the effect's direction remains uncertain.

The unchanged supply-led and financing-led forecasts project **−0.15 pp** and **−0.05 pp**, respectively. Both lie inside the empirical sampling interval. These are scenario changes relative to each model's fixed-pressure reference. The difference-in-differences estimate instead uses the comparison states' observed changes to define the counterfactual.

Run `node scripts/compare-massachusetts-adu-controls.mjs` after creating the original evaluation. The companion record preserves the annual evidence pins, ACS source cells used for uncertainty, both release fingerprints, and the comparison results. [Local comparison record](http://127.0.0.1:3000/api/knowledge/structural-intervention-comparisons?slug=massachusetts-adu-2025-comparison)

#### Synthetic control and placebo tests

The synthetic control starts with the Census Northeast and Midwest. It excludes the other New England states and Iowa for statewide ADU reforms and excludes New York for the Plus One ADU program and New York City's zoning changes. The remaining 13 donors are Illinois, Indiana, Kansas, Michigan, Minnesota, Missouri, Nebraska, New Jersey, North Dakota, Ohio, Pennsylvania, South Dakota, and Wisconsin. Local policies and market conditions can still differ. [Census regions](https://www.census.gov/data/tools/survey-explorer/geo.html) · [State policy review](https://www.mercatus.org/research/policy-briefs/taxonomy-state-accessory-dwelling-unit-laws-2025) · [New Hampshire H.B. 577](https://gc.nh.gov/bill_Status/pdf.aspx?id=14531&q=billVersion) · [Iowa S.F. 592](https://www.legis.iowa.gov/legislation/billTracking/billHistory?billName=SF592&enhanced=false&ga=91) · [New York State's Plus One program](https://hcr.ny.gov/adu) · [New York City zoning changes](https://www.nyc.gov/site/hpd/services-and-information/plus-one-adu.page)

The fit minimizes squared gaps in the 2019 and 2021–2024 ACS rent-burden shares, with nonnegative donor weights that sum to one and equal weight for each pre-policy year. It gives New Jersey **100%** of the weight. The fit uses five annual observations because the Census Bureau did not publish a standard 2020 ACS 1-year estimate. The 2025 outcome is held out of the fit. [B25070 source excerpt](examples/acs-adu-synthetic-panel.json) · [2019 ACS B25070](https://www2.census.gov/programs-surveys/acs/summary_file/2019/prototype/1YRData/acsdt1y2019-b25070.dat) · [2020 Census release guidance](https://www.census.gov/data/developers/data-sets/acs-1year/2020.html)

| ACS year | Massachusetts | Synthetic Massachusetts | Gap |
| --- | ---: | ---: | ---: |
| 2019 | 48.84% | 48.95% | −0.11 pp |
| 2021 | 51.61% | 51.53% | +0.08 pp |
| 2022 | 53.41% | 52.15% | +1.27 pp |
| 2023 | 53.01% | 51.09% | +1.92 pp |
| 2024 | 52.38% | 52.23% | +0.14 pp |
| 2025 | 52.49% | 52.94% | **−0.44 pp** |

Pre-policy root mean squared prediction error (RMSPE) is **1.03 pp**. The **−0.44 pp** 2025 gap has an approximate 95% ACS sampling interval of **−2.29 to +1.40 pp**, conditional on the fitted weights. The interval excludes uncertainty about the counterfactual and the weights. Refitting without New Jersey reverses the sign to **+0.80 pp** and increases the pre-policy RMSPE to **1.74 pp**.

In the time placebo, fitting through 2023 and holding out 2024 gives a **+0.14 pp** gap before the effective date. The law was signed in 2024, so this placebo can include anticipation. In the state placebos, each donor is refitted using the other 12 donor states. Eleven of 13 have a larger absolute 2025 gap. Massachusetts has a post-to-pre RMSPE ratio of **0.43**. Ten of 11 donors with pre-policy RMSPE within twice Massachusetts's have a larger ratio, for a descriptive rank fraction of **11/12** including Massachusetts. The placebo ranks are diagnostics for this screened pool. [Synthetic control method](https://pubs.aeaweb.org/doi/10.1257/jel.20191450)

The synthetic-control estimate is **0.29 pp below** the pinned supply-led forecast change of **−0.15 pp** and **0.39 pp below** the pinned financing-led change of **−0.05 pp**. Both fall inside the conditional sampling interval. The placebo results, single-donor fit, and one post-policy year leave the direction of the policy effect uncertain and provide little basis for distinguishing the forecasts.

Run `node scripts/compare-massachusetts-adu-controls.mjs --synthetic` after creating the original evaluation. The immutable comparison uses method `annual-rent-burden-synthetic-control-v1` and stores the annual dataset evidence and source cells, diagnostics, and both original release fingerprints. [Local synthetic-control record](http://127.0.0.1:3000/api/knowledge/structural-intervention-comparisons?slug=massachusetts-adu-2025-synthetic-control)

#### Ridge-augmented synthetic control

The ridge fit uses the same states, annual ACS evidence, and forecast releases as the synthetic control. It adjusts the original weights to reduce pre-policy imbalance and penalizes squared departures from those weights. The adjusted weights can be negative and still sum to one. The script chooses the finite penalty multiplier with the lowest leave-one-pre-year-out RMSPE, recalculating both the original weights and ridge adjustment within each fold. It tries multipliers between 0.001 and 1,000 in powers of ten, scaled by the mean squared length of the donor-centered annual outcome vectors. The unaugmented fit is scored on the same folds for comparison. [Ridge-augmented synthetic control method](https://doi.org/10.1080/01621459.2021.1929245)

| Diagnostic | All 13 donors | Without New Jersey |
| --- | ---: | ---: |
| Selected ridge multiplier | 10 | 0.1 |
| Largest signed weight | New Jersey, 100.6% | Michigan, 103.3% |
| Total absolute negative weight | 2.6% | 27.3% |
| Unaugmented pre-policy RMSPE | 1.03 pp | 1.74 pp |
| Augmented pre-policy RMSPE | 0.90 pp | 0.34 pp |
| Augmented held-out pre-year RMSPE | 0.97 pp | 0.74 pp |
| 2024 time placebo gap | −1.86 pp | −0.96 pp |
| 2025 synthetic rent burden | 53.20% | 52.89% |
| 2025 Massachusetts minus synthetic gap | **−0.70 pp** | **−0.40 pp** |
| Approximate 95% ACS sampling interval | −2.55 to +1.15 pp | −2.34 to +1.54 pp |

Removing New Jersey preserves the negative point estimate and moves the largest weight to Michigan. The greater negative weight in that refit indicates more extrapolation. The held-out 2024 gaps exceed the corresponding 2025 gaps in magnitude. For each time placebo the fit and penalty selection use years through 2023. The law was signed in 2024, so anticipation may affect this check.

Each state placebo independently refits the base weights and retunes the ridge penalty using the remaining donors, with Massachusetts excluded. Absolute gaps are at least as large in 8 of 13 placebos with the full pool and in 10 of 12 without New Jersey. Among placebos with pre-policy RMSPE within twice that of Massachusetts, 11 of 13 and 9 of 9, respectively, have at least as large a post-to-pre RMSPE ratio. These ranks describe the screened pools. The sampling intervals condition on the fitted weights and cover approximate ACS sampling error.

The full-pool estimate is **0.55 pp below** the pinned supply-led forecast change (−0.15 pp) and **0.65 pp below** the financing-led forecast change (−0.05 pp). Without New Jersey those differences are **0.25 pp** and **0.35 pp**, respectively. Both forecast changes are inside both sampling intervals. The time and state placebo results limit how much the negative point estimates tell us about the policy effect or either forecast.

Run `node scripts/compare-massachusetts-adu-controls.mjs --augmented` to replay both fits. Each immutable record stores its signed weights, tuning folds, placebo diagnostics, and original evidence and forecast pins. [Full-pool record](http://127.0.0.1:3000/api/knowledge/structural-intervention-comparisons?slug=massachusetts-adu-2025-augmented-synthetic-control) · [Record without New Jersey](http://127.0.0.1:3000/api/knowledge/structural-intervention-comparisons?slug=massachusetts-adu-2025-augmented-synthetic-control-without-new-jersey)
