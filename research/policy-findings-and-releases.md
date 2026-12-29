# Policy findings and reviewed releases

A policy evaluation can be registered as a research finding against a question, study, and hypothesis. The Massachusetts ADU workflow retains its archived structural comparisons and disagreement-based review. A single finding with an exact structural comparison can also initiate a review. NYC continuation findings cite a scored outcome and its registered forecast. NYC road-speed findings cite a causal panel assessment, including its source manifest, uncertainty, and identification status.

## Evidence and provenance

Use the existing research endpoints to register the question, hypothesis, and study. A predictive study pins the exact releases evaluated and includes the pinned outcome and benchmark evidence. A causal panel study uses the panel assessment as its evidence basis. The record keeps the protocol and aggregate panel fingerprints and the identification result. An uncertain causal result supports an inconclusive finding with a stated evidence need. A speed outcome does not authorize a revision to an entry-count model.

Publish via `POST /api/knowledge/research/findings` with `kind: "finding"` and an `evaluation` pin. A predictive pin uses `kind: "predictive-outcome"` with the evaluation ID, evaluation slug, forecast slug, and outcome slug. A causal pin uses `kind: "causal-panel"` with the evaluation ID and slug. Findings validate the study's case, hypothesis, exact measure, releases, and evidence before saving the resolved evaluation and its fingerprint. To record a reissued evaluation, register a study with the revised evidence and publish a new finding using `supersedesId`. Fixture findings stay in their fixture research domain.

## Release review and replay

A contributor proposes a change through `POST /api/knowledge/research/revisions`, supplying a finding or an existing ADU disagreement, the exact parent release, the proposal, and what evidence would distinguish the models. A publisher authorizes candidate publication against the frozen basis evaluation. The candidate retains the parent's measurement and training evidence. Its continuation comparison applies both releases to the same archived observed outcome and seasonal benchmark. The result is recorded as retrospective sensitivity because the outcome was available when the candidate was proposed. Improved predictive performance requires independent holdout evidence.

A reviewer can record retention or adoption using the exact candidate release and evaluation. The active-parent guard checks for intervening release changes, and records activation through the existing release decision path. The review page exposes the linked finding, original evidence, candidate evaluation, and contributor attribution.

The archived finding and review replay inputs use `POST /api/knowledge/inference/comparison/replay`. Replay reconstructs the original evaluation and candidate comparison, checks stored fingerprints and scores, and returns the archived decision. Synthetic verification uses release and assessment fixtures in isolated research scopes. The live February 2027 entry outcome and the licensed NYC road-speed panel remain pending.
