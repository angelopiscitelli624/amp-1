# Scientific Execution Contracts

**Status:** Slice 1 is in progress. Released binary, direct linear-Gaussian, and published composition conditioning and linear-Gaussian intervention forecasts use the shared internal contract. The current API and release formats are the compatibility baseline.

## 1. Current execution paths

| Path | Existing implementation | Compatibility requirement |
| --- | --- | --- |
| Released binary models | [Compiler](../src/knowledge/compiler.ts) lowers binary measurements, directed binary structure, and factor tables into executable factors. [Exact enumeration](../src/knowledge/binary-factor-inference.ts) evaluates the tables in log space. | Preserve variable and factor scope ordering, state ordering, likelihood semantics, limits, and existing response formats. |
| Linear-Gaussian models | [Compiler](../src/knowledge/compiler.ts) constructs the joint moments from the released equations. [Structural inference](../src/knowledge/structural-inference.ts) selects pinned dataset evidence, and [the inference engine](../src/knowledge/inference-engine.ts) conditions the joint. | Preserve ordered variables and observations, calibration defaults, coverage rules, covariance, subgroup contributions, and predictive-density semantics. |
| Composed linear-Gaussian models | [Release compilation](../src/knowledge/releases.ts) resolves constituent pins. [Composition inference](../src/knowledge/composition-inference.ts) conditions the resulting joint or supported mixture. | Preserve constituent and mapping pins and the existing method distinction between joint and mixture. |
| Graph-only releases and the historical housing toy | The compiler exposes graph-derived claim factors of weight one. [The housing toy](../src/knowledge/inference.ts) adds separate, versioned demonstration parameters for particular framework revisions. | Keep graph-only inspection and the existing toy behavior. A conceptual edge carries executable meaning only through a declared model. |

The binary and Gaussian paths already share a method, compiler, release, posterior, and evidence-score envelope. The [release inference route](../app/api/knowledge/releases/%5Bid%5D/inference/route.ts) still selects paths by snapshot fields and transports evidence differently for each one. Move shared orchestration into the existing compiler and inference modules as the adapters are migrated.

## 2. Specification and release boundary

- **Scientific model specification.** Identify the family and specification format. Preserve each variable's exact definition revision, value domain, role, and applicable scope. Keep priors, structural relationships, parameters, constraints, assumptions, and provenance in the released scientific inputs. Binary factors and Gaussian equations retain their family-specific meaning. Convert existing fields to this internal view through a format-1 release adapter.
- **Measurement specification.** Identify the observed response or operationalization, the modeled variable or factor scope, the observation distribution, and its source. Binary measurements bind an operationalization ID and ordered response likelihoods to an exact variable scope. Gaussian measurements bind an observed definition, units and coverage to a modeled target using the released intercept, loading, and residual variance. Retain the historical binary prior and Gaussian defaults where those releases rely on them. Keep a calibration pin when the release supplies one, or a snapshot pointer to the frozen parameters. Slice 2 owns independent publication of measurement models.
- **Immutable release.** The published snapshot remains the authority for frozen scientific inputs. Reuse the existing `ReleasePin` of release ID and stored fingerprint and carry the snapshot format. Resolve source pointers against that verified snapshot. A compiled artifact, run selection, posterior, or new diagnostic never updates the release.

## 3. Compilation and dispatch

Use a versioned outer IR with family-specific payloads. The binary payload retains ordered variable IDs, state order, compiled factors, and observation likelihood tables. The Gaussian payload retains ordered indexed variables, equations, joint moments, calibrated measurement channels, and supported aggregation metadata. Carry `ArtifactLocation` pointers with existing definition and evidence references. A claim factor remains in the graph-inspection view. Only declared factors and measurements enter the binary executable payload.

| Field | Contract |
| --- | --- |
| `irVersion`, `compiler` | IR schema version and compiler ID/version. Record the existing compiler mode where it matters to old callers. |
| `release`, `snapshotFormat` | Exact release pin and format. Include constituent release and mapping provenance for compositions. |
| `kind`, `model` | A discriminant and a matching family-specific compiled payload. Use an explicit inspection-only case for a graph without an executable model. |
| Sources and measurements | Ordered variable-to-definition links, snapshot pointers for equations or factors, and identifiable measurement channels. A compiled measurement channel can advertise accepted input kinds and released scope constraints. |

The compiler accepts a resolved, validated release. The compiler backend checks the family and supported snapshot format, lowers the model, and verifies the IR's payload invariants. Examples include factor table dimensions and scope order, Gaussian variable index uniqueness, finite moments, and known measurement targets. Published composition resolution may read pinned constituents before compilation. The pure family compiler takes those resolved inputs. Any defaults come from the selected release adapter and compiler version.

Start with a typed dispatch table for the two existing families. Reuse the existing checks and algorithms. The table advertises supported IR versions, operations, input kinds, exact methods, and resource limits. A release-specific check determines whether the advertised operation is available for that release.

| Execution path | Initial capability and constraints |
| --- | --- |
| Binary factor graph | Exact conditioning by enumeration. Existing bounds are 12 variables, 64 factors, and 16 observations. Each input binds to a frozen operationalization. |
| Linear-Gaussian | Exact conditioning under the released Gaussian model. The structural variable limit is 64. The existing direct conditioning path requires at least one observation and at most one per released measurement. Its existing hard-intervention operation requires released causal assumptions and explicitly permitted targets. |
| Composed linear-Gaussian | Keep existing joint and mixture dispatch, constituent evidence rules, and support for an empty evidence selection. Composition remains a released specification with its own compatibility checks. |
| Inspection and historical toy | Graph inspection compiles for display. Toy execution stays on its explicit compatibility path with the demo model ID/version and parameters identified separately from the release. |

Classify by validated release semantics before selecting a backend. Preserve existing precedence for valid composition and structural releases. For execution, an unknown family, format, method, or unsupported operation produces a typed failure before numerical work. The backend accepts a validated, family-matched IR and operation inputs. It returns a family-specific output and diagnostics through the orchestration layer, which attaches the recorded execution identity. Exactness describes the algorithm under the released model and still permits ordinary floating-point error.

## 4. Evidence, execution request, and result

Resolve evidence before invoking a numerical backend. Keep the caller's evidence order, especially for sequential conditioning and replay. Preserve each path's cardinality and duplicate rules. Record how an input binds to a released measurement, including its role and exact measurement pointer.

| Evidence input | Required identity and binding |
| --- | --- |
| Binary observation | Immutable record ID, operationalization ID, and observed outcome. Resolve the observation independently of the release, then check that its operationalization is frozen in the compiled model. |
| Dataset-derived observation | Evidence ID, dataset ID/version and source fingerprint, row key and transformation identity, exact definition and observed value with unit and coverage. Verify that the evidence is pinned to the release or to a selected composition constituent, then bind it under the existing Gaussian matching rules. |
| Historical housing likelihood | Preserve its observation identity and released or runtime likelihood inputs through the toy compatibility path. Record any explicit likelihood override with its provenance. |

Resolving an observation and running the measurement model are distinct operations. Missing coverage under a pre-existing release exception remains visible in the run provenance. A declared exception identifies exact evidence and leaves known scope mismatches ineligible. The backend receives the resolved, checked inputs in their recorded order.

The shared inference engine implements the following contract. The type names below describe the roles of the request and result.

```ts
type VersionedImplementation = { id: string; version: number }
type ExecutionIdentity = {
  runtime: VersionedImplementation
  compiler: VersionedImplementation
  method: VersionedImplementation & { accuracy: "exact" | "approximate" }
}
type ExecutionDiagnostic = {
  stage: "release" | "compile" | "evidence" | "numerical"
  code: string
  severity: "error" | "warning"
  message: string
  source?: ArtifactLocation
  inputPath?: string
}
type ConditioningRequest<EvidencePin> = {
  requestVersion: 1
  operation: "condition"
  release: ReleasePin
  identity: ExecutionIdentity
  evidence: readonly EvidencePin[]
}
type ConditioningRun<Request, Binding, Output> = {
  resultVersion: 1
  request: Request
  bindings: readonly Binding[]
  output: Output
  diagnostics: readonly ExecutionDiagnostic[]
}
```

Existing adapters can fill the default identity for an ordinary request before recording it. A replay request explicitly supplies the recorded identity. V1 conditioning has no user-defined numerical options. The operation, selected implementations, ordered evidence and bindings form its effective configuration. The intervention operation records the ordered hard assignments, including any period and population pins, in `configuration.assignments`. The intervention run has an empty observation-evidence list. Evidence-anchored workflows condition separately, then use the result to construct assignments. A code or build identifier may provide additional provenance when available. It does not replace independently versioned runtime, compiler, and method identities.

Return a typed posterior payload with its existing semantics. Binary output carries marginals and log probability mass. Gaussian output carries the ordered mean vector, full covariance, measurement bindings, and log density. Reuse the existing `EvidenceScore` distinction. An evidence score alone does not establish predictive performance. Model comparison retains its own evidence, scoring, and prior rules. An intervention response is a projection under released structural and causal assumptions. An identified causal effect requires a separate estimand, identification argument, and evidence.

## 5. Diagnostics and historical replay

Separate release validation from per-run checks. A diagnostic has a stable code, a stage, a severity, a human-readable message, and the applicable release pointer, variable ID, evidence ID, or input path. Use machine-readable discriminants and family-specific details when those details are meaningful. Suggested initial categories follow.

| Stage | Decision and examples |
| --- | --- |
| Release and compilation | Invalid or unknown snapshot format, unsupported family, missing executable structure, invalid factor scope, unknown variable, resource limit. |
| Evidence compatibility | Unpinned input, ambiguous or missing binding, unit or population mismatch, coverage exception used, invalid cardinality. Retain the existing deterministic binding rules for historical releases. |
| Numerical execution | Zero prior or conditional support, non-finite moments, or other algorithm-specific failure. Report the chosen method and its exact or approximate status. |
| Predictive validation and causal assessment | Record separate assessments with their methods and sources when performed. An absent assessment means the run has made no such evaluation. |

Return blocking diagnostics through the current API error adapters so that existing HTTP status and response behavior remain compatible. Warnings describe allowed conditions and travel with the internal result. Retain old error text where callers depend on it.

Replay verifies the release fingerprint and exact evidence pins and resolves the recorded runtime, compiler, and method versions. If an implementation or input is unavailable, report the missing identity rather than fall back to the newest implementation. Keep old method implementations or explicitly compatible adapters available while their recorded versions are supported. Change the version when a change can affect scientific output or interpretation. Preserve the existing comparison and forecast replay endpoints and their recorded formats. Older records can be replayed under their existing compatibility rules, with gaps in version provenance identified as such. Never backfill a version that the original run cannot substantiate.

### Execution records over HTTP

Add `format=execution-v1` to `GET /api/knowledge/releases/{id}/inference` or `POST /api/knowledge/releases/{id}/intervention-forecast` to return the shared result. Use the same evidence query or assignment body as for the default response. Save the result if it will be needed for later comparison. To replay it, POST its `request` object to `/api/knowledge/inference/execution/replay`. The runner compares the recorded IR, identities, composition manifest, effective configuration, and ordered evidence with the ones resolved for the pinned release before evaluating the operation. A result records the measurement bindings and any allowed evidence warnings.

#### Single-case Gaussian counterfactuals

Submit a new query to `POST /api/knowledge/inference/execution/replay?format=counterfactual-v1` with `requestVersion: 1`, `operation: "counterfactual"`, the exact `release` pin, an `evidence` array containing one dataset evidence pin, and `configuration`. Use the evidence pin and measurement source from the corresponding `execution-v1` conditioning response. The configuration fields are:

| Field | Value |
| --- | --- |
| `case` | The factual observation's `rowKey` and `episode` with inclusive ISO `start` and `end` matching its recorded reference period. |
| `outcomeVariableId` and `measurement` | The entity ID of the latent outcome and the exact released measurement source. The measurement must directly cover the factual case and episode. |
| `assignment` | The declared intervention target as `entityId` and its two finite values as `factual` and `alternative`. |
| `assumptions` | A `factualAssignment` with `source` and `rationale`, plus `nonTargetInvariance` and `sharedDisturbances`, each with `affirmed: true` and a case-specific `rationale`. |

Replay the returned `request` using the same endpoint without the format parameter. The runtime updates the shared structural disturbances through the factual Gaussian likelihood, including its measurement error, then projects the latent outcome under both assignments. The result reports a mean and standard deviation for each world and for the paired alternative-minus-factual difference. In v1, both worlds fix the same target in an entity-only linear-Gaussian model, so their disturbance loadings agree and cancel in the difference. The result is conditional on the submitted factual assignment and its stated assumptions. The source citation records their basis and effect identification remains outside the calculation.

An execution-backed fixed-intervention score includes a version 1 predictive variance breakdown when replayed with `trace=forecast-score` through comparison replay. For each independent standardized disturbance, the existing structural covariance calculation adds the loadings of all paths to the target after applying the fixed assignments. The trace multiplies that combined loading by the released measurement loading and squares it to obtain the contribution on the observation scale. A fixed assignment removes the assigned equation's disturbance. The sum is process variance, and the selected measurement variance is added once to obtain total predictive variance. Process variance and both nominal 95% interval bounds must agree with the ordinary replay within `1e-10 × max(1, |traced|, |replayed|)`. The ordinary replay still verifies the regenerated prediction against its archive. Legacy score records retain their recorded intervals and any recorded variance terms and identify when the equation-level breakdown is unavailable.

For a linear-Gaussian conditioning request with at least two observations, replay with `?diagnostic=gaussian-omission-v1&variableId=<posterior-variable-key>`. Use the exact key from `output.posterior.entityIds`, including any time or population index. The versioned result gives the replayed marginal mean and standard deviation, then recomputes the same marginal after omitting each observation. Each row records the omitted binding, the retained evidence IDs in replay order, and the signed full-evidence mean minus reduced-evidence mean. This measures conditioning sensitivity under the fixed release. The changes depend on the other observations and need not add up to the full posterior update.

New structural scenario revisions save the execution request with their frozen forecast. Replay checks the stored request and compares the recomputed forecast with the archived result. Older scenario revisions replay by exact release fingerprint, saved assignments and forecast method, and equality with the saved forecast. Their runtime and compiler identities were never recorded. Earlier comparison and evaluation records continue to use their original release pins, evidence, scoring rules, and model priors where recorded. The housing toy remains a demonstration with its own versioned parameters and evidence compatibility rules.

## 6. Migration and acceptance

The [reference fixture](../tests/fixtures/execution-reference.json) was captured through the pre-refactor production API using the existing fraction-mastery and competing Gaussian release fixtures. It preserves field order, compiler and method IDs, binary marginals and observation mass, Gaussian means, covariances and ordered observation density, source pointers, and both comparison scores. The [release suite](../tests/knowledge-release.test.mjs) checks fixture floats at an absolute tolerance of `1e-12` and checks generated IDs and fingerprints against the exact releases and observations from each run.

The [released binary adapter](../src/knowledge/measurement-inference.ts) now passes a versioned binary IR and resolved observations to the shared conditioning runner. The internal result records ordered evidence pins and the selected measurement sources. Its response adapters preserve the legacy measurement shape, the `scientific-v1` shape, and the tabular `posteriors` alias. Historical comparison replay shares the same observation binding and enumeration code.

The [direct structural adapter](../src/knowledge/structural-inference.ts) uses the same runner for linear-Gaussian conditioning, including the conditioning calls made by structural comparison replay. Its bindings record dataset versions and source fingerprints, observation transformation versions, measurement pointers, and the exact time- and population-indexed variable IDs.

The [published composition adapter](../src/knowledge/composition-inference.ts) records the pinned composition manifest with its snapshot pointer, including constituent and calibration pins. Its internal method identity distinguishes the exact joint from the approximate coefficient mixture. It keeps constituent measurement bindings in request order, including when the evidence list is empty. The [composed reference fixture](../tests/fixtures/composed-execution-reference.json) captures both priors, conditioning in both evidence orders, and held-out comparison replay scores from the previous production API. Draft forecasts and held-out fixed-predictor scoring have their own input semantics and use the existing composition kernels.

The [intervention adapter](../src/knowledge/intervention-forecast.ts) checks hard assignments against the exact released causal targets and runs the existing equation-replacement forecast through the shared executor. It projects the execution back into the existing forecast response, including aggregate and lagged effects. Archived structural scenarios recompute through the same adapter and compare the result with the saved forecast. The [intervention reference fixture](../tests/fixtures/intervention-execution-reference.json) captures direct and indexed ADU forecasts, three archived scenario versions, and retrospective and prospective replay scores.

The [indexed ADU reference fixture](../tests/fixtures/indexed-adu-execution-reference.json) was captured through the previous production API. The [temporal suite](../tests/temporal-model.test.mjs) checks prior and posterior ordering, annual evidence in both orders, and time- and population-indexed subgroup and statewide results. It verifies scores, measurement pointers, the outcome covariance block, and the statewide aggregation contributions. Archived scenario replay remains covered by the same suite.

1. **Capture the baseline before moving dispatch.** Reuse existing release and evidence fixture builders. Capture representative exact binary and linear-Gaussian results through the normal release execution routes. Pin independent expected values alongside these fixtures. Keep release and evidence pins, compiler and method identity, variable and observation ordering, and source-pointer checks in the acceptance cases. Compare floating-point output with fixture-specific documented tolerances and compare pins, ordering, and discriminants exactly.
2. **Add the types and one conditioning path.** Extend `compiler-types.ts` and `inference-engine.ts`. Connect the released binary factor-graph route to the typed compiler and evidence resolution, then call the same exact backend. Preserve `posteriors` and legacy binary formats through response adapters. Verify posterior marginals and evidence mass, an unmatched operationalization, zero support, and a limit error. Use the fraction-mastery fixture and the existing hand-calculated housing toy tests for the historical compatibility check.
3. **Adopt the same boundary for linear-Gaussian conditioning.** Reuse the released joint, `selectGaussianMeasurements`, and the existing conditioning kernel. Exercise an ACS comparison with matched measurement channels and an indexed ADU case. Verify mean, covariance, ordered density, scope failures, subgroup ordering, and source pointers against the pre-refactor outputs. Keep direct and composed Gaussian conditioning distinct where their compatibility rules differ.
4. **Finish provenance and compatibility coverage.** Migrate the remaining supported legacy, composition, and intervention entry points incrementally. Verify a format-1 release, an old comparison replay, and an unavailable-version failure. Require each migrated execution to report the exact release, evidence, versions, and configuration. Run the full Phase 0 baseline before declaring Slice 1 complete.

### Slice 1 exit review

| Roadmap condition | Verification |
| --- | --- |
| Stable outer contracts | Binary conditioning, direct Gaussian conditioning, both composition methods, and hard interventions return the same versioned request and result envelope. |
| Domain-independent validation and compilation | The release validation pipeline and family compilers run independently of the UI and HTTP adapters. Published compositions resolve pinned constituents before invoking the composition compiler. |
| Explicitly unsupported semantics | Compilation, evidence binding, and intervention validation reject unsupported inputs. The coefficient mixture declares its approximate method, and an unavailable replay identity fails explicitly. |
| Execution provenance | V1 records carry the release fingerprint and snapshot format, IR version and kind, runtime, compiler, method and accuracy, ordered evidence and bindings, and operation configuration. Compositions include their manifest. New structural scenario revisions retain the request with their frozen forecasts. |
| Historical compatibility | Format-1 releases and the original comparison and scenario replay formats remain supported. Scenario replay checks the archived forecast, and V1 execution replay checks the recorded identities and pins. |
| Scientific equivalence | The release and temporal suites compare posterior and forecast payloads against the captured binary, direct Gaussian, composed joint and mixture, and indexed ADU references. |

## 7. Decisions to revisit

| Decision | Alternative considered and trade-off | Revisit when |
| --- | --- | --- |
| Shared envelope with family-specific payloads | A universal factor-graph IR would force Gaussian equation, indexing, and intervention semantics through a common encoding before its adequacy can be demonstrated. Separate IR payloads require explicit dispatch and preserve both current backends' natural representations. | A new family demonstrates a specific reusable mathematical representation and a regression suite can verify equivalent execution. |
| Static dispatch using existing compiler and inference modules | A plugin interface or service boundary would add discovery and versioning work before any independently distributed backend exists. Existing entry points can adopt static dispatch incrementally. | A concrete backend must be developed or deployed independently. |
| Resolve and record immutable inputs at execution time | Copying all source data into each run would simplify isolated replay but duplicate versioned records and introduce retention questions. Pins preserve the established provenance model and require the referenced versions to stay available. | Retention rules or cross-installation replay require a portable execution bundle. |
| Opt-in V1 execution results | Existing adapters preserve caller behavior. Consumers can opt in to a replayable result through the same released inference and forecast entry points. | A consumer needs new numerical options or a portable execution bundle. |
