# Cognition Architecture — Development Roadmap

Generalized Scientific Execution v1 has scoped acceptance for Slices 1–5 and 7, plus engineering acceptance for the shared policy lifecycle in Slice 6. The open work is hosted verification, empirical evaluation in education and NYC, and readiness on the intended deployment. [Implemented scope and limits](DEVELOPMENT_STATUS.md) · [Verification history](docs/VERIFICATION.md)

## Work in order

1. **Run the hosted baseline** as soon as the repository has a Git remote with CI.
2. **Qualify evidence in parallel** for the fraction-equivalence study and the NYC road-speed assessment. Both can proceed independently, as can local regression work.
3. **Close the February 2027 forecast** once the full observation window and the eligibility review are available.
4. **Start deployment rehearsals** once the target environment and provider are available. Verify the applicable identity, isolation, and privacy controls before external enrollment or sensitive collection.

## Slice 0 — Repository Reliability & Baseline

**Open · Hosted CI.** Run the existing baseline workflow from a clean hosted checkout once the remote is available. Close with a passing run and retained logs and browser reports. The workflow covers locked dependency installation, database provisioning and verification, lint, type checking, the build, and both test suites. [CI workflow](.github/workflows/phase-0.yml) · [Baseline runbook](docs/DEVELOPMENT.md#reproduce-the-phase-0-baseline) · [Local verification](docs/VERIFICATION.md#2026-12-26-slice-0-current-tree-baseline)

## Study beyond civic policy

**Open · Empirical feasibility and evaluation.** Start with a custodian’s score-free timing projection or attestation, blank extract schema, form map, and replay permissions. Confirm an eligible independent source and validate the measures for the intended use. If the source qualifies, freeze the cohort, cutoff, and both candidate releases before examining independent outcomes.

Close with a matched evaluation, a finding and review that state the limits of the result, and replay from the exact evidence, measurement, and release versions. The synthetic browser workflow provides the engineering baseline. Revisit study selection if timing, measurement, or archive permissions fail. [Study protocol and source assessment](research/fraction-strategy-study-protocol.md) · [Score-free intake preflight](research/fraction-strategy-study-protocol.md#run-the-score-free-intake-preflight) · [Fixture verification](docs/VERIFICATION.md#2026-12-27-fraction-equivalence-browser-workflow)

## Slice 6 — Domain-Neutral Policy Lifecycle

The shared lifecycle has engineering acceptance for the demonstrated ADU and NYC workflows. Two independent NYC closeouts remain open. [Engineering exit review](docs/VERIFICATION.md#slice-6--shared-policy-lifecycle)

### Live NYC road-speed causal assessment

**Waiting on authorized evidence.** Obtain an authorized NPMRDS passenger-vehicle export, verify the directed road inventory and donor coverage, and confirm rights to retain and publish the exact replay aggregates and coverage artifacts. Freeze the design before submitting the panel.

Close with an observed assessment linked from the NYC report and publicly replayable from the archived inputs. An assessment that withholds the effect can satisfy the gate when it documents the failed identification conditions. [Access, intake, and replay protocol](research/nyc-congestion-pricing-causal.md)

### Live February 2027 NYC forecast

**Waiting on the observation window.** After February 28 in New York, obtain the complete MTA outcome extract and verify Phase 1 and feed coverage for the full month. A partial or delayed feed keeps the evaluation pending.

Close with a publicly replayable observed score against the frozen forecast and prior-year benchmark, or a final ineligibility record with the evidence and reason. [Outcome protocol and closeout command](research/nyc-congestion-pricing-forecast.md)

## Slice 8 — Operational Governance and Execution

**Open · Target deployment required.** Use the existing local rehearsals to prepare the deployed checks. Retain run records for each applicable gate. [Deployment acceptance checklist](docs/DEVELOPMENT.md#verify-the-target-deployment) · [Local governance and operations](DEVELOPMENT_STATUS.md#governance-and-operations)

| Gate | What remains |
| --- | --- |
| Identity and tenant isolation | Stage the live provider and verify sign-in, role separation, revocation, recovery with preserved attribution, tenant isolation, and anonymous replay. |
| Participant privacy | Define a study’s purpose, instrument, consent, and retention policy. Deploy and verify access, export, expiry, purge, withdrawal, and erasure before collection. |
| Execution operations | Measure representative workload on the intended deployment. Set limits and concurrency budgets and verify observability, recovery, and pinned replay. |
| Deployment and recovery | Rehearse clean migrations, environment separation, secrets rotation, rollback, and backup and restore. Verify historical replay and reconcile post-backup erasures before serving restored participant data. |

## Deferred and case-driven work

Prioritize new model families, multilevel scope, instruments, composition mappings, or broader comparison, uncertainty, and trace methods when a study supplies a concrete need and a way to verify it. Maintain the fraction-equivalence and ADU workflows as regressions. [Current scientific limits](DEVELOPMENT_STATUS.md#execution-comparison-and-uncertainty)

Durable jobs, distributed or GPU execution, and service extraction depend on measured workload or operational needs. General participant assessment depends on evidence and instrument contracts and deployed privacy controls. Automated discovery, universal connectors, and autonomous policy selection remain deferred.

## Slices 1–5 — Accepted v1 foundations

Slices 1–5 cover the scoped execution contracts, evidence and measurement, Poisson execution, comparison and uncertainty, and composition. [Acceptance evidence for Slices 1–5](docs/VERIFICATION.md#slice-1-verification)

### Slice 7 — Explanation & Scientific Traceability

Accepted for representative released results. Extend trace coverage as new cases define their requirements and reference checks. [Exit review and method limits](docs/VERIFICATION.md#slice-7-exit-review)

## Acceptance across slices

Preserve immutable scientific releases and exact replay while evolving shared contracts. Record implementation scope in the development assessment and scoped acceptance evidence in verification. [Development acceptance checklist](docs/DEVELOPMENT.md#verify-a-scientific-workflow-change)
