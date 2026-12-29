# Cognition Architecture — Architecture

## Architectural Overview

Cognition Architecture organizes scientific work into five conceptual worlds. Research frames questions and evaluates evidence. The Scientific World records versioned artifacts and publishes releases. Compilation resolves references and checks executable semantics. Execution runs the compiled model. Presentation exposes results and their provenance.

These are logical boundaries within the current Next.js application. Routes and pages provide the HTTP and browser interfaces, shared scientific modules implement the domain and runtime contracts, and PostgreSQL stores versioned records and enforces persistence rules. Each section describes the current design boundary and the intent that guides its evolution. [Implemented capabilities and limits](DEVELOPMENT_STATUS.md) · [Long-term vision](VISION.md)

## 1. Research World

**Current design.** Research records connect questions, competing hypotheses, studies, evidence assessments, findings, and disagreements. Supported review workflows bind decisions to exact candidates, evidence, and evaluations. They preserve decisions to retain a parent or request further evidence. The general publication endpoint validates an exact framework revision directly, while workflows with a formal review apply their own decision and authorization rules. [Research and revision workflows](docs/RESEARCH_WORKFLOWS.md) · [Release publication](docs/SCIENTIFIC_RELEASES.md#scientific-releases)

**Design intent.** Keep inquiry open to competing explanations, contradictory evidence, and inconclusive results. Researchers determine which questions, measurements, and evaluation designs are suitable and what evidence would justify revising a model.

## 2. Scientific World

**Current design.** The knowledge graph organizes typed entities, versioned definitions and claims, framework membership, and evidence references. A scientific release freezes the selected graph and any included executable specifications. Its ID and snapshot fingerprint identify the immutable record. Publication validation, execution eligibility, and empirical support are distinct judgments. Supported successor and restoration workflows record which release is active without altering the archived snapshots. [Ontology](docs/ONTOLOGY.md) · [Scientific releases](docs/SCIENTIFIC_RELEASES.md)

**Design intent.** Give each relationship a defined meaning and scope. Conceptual links describe scientific relationships. Measurements map observations to modeled variables, executable factors and equations define mathematical behavior, and mappings bind compatible variables across models. Evidence for a claim remains tied to the scope and conditions under which it was assessed.

## 3. Compilation World

**Current design.** The compiler resolves pinned releases, definitions, measurements, and model sources into a versioned representation with a family-specific payload. It retains the origin of compiled inputs and checks the compatibility needed for execution. A composition resolves exact constituent releases and validates declared mappings. Unsupported operations or incompatible inputs produce diagnostics. [Compilation and dispatch](docs/SCIENTIFIC_EXECUTION_CONTRACTS.md#3-compilation-and-dispatch) · [Composition and compatibility](docs/MODEL_COMPOSITION.md#compatibility-diagnostics)

**Design intent.** Keep compilation as the explicit boundary between a scientific specification and executable mathematics. Eligibility for execution and composition comes from supported model, variable, measurement, and mapping contracts. Graph connectivity serves conceptual navigation.

## 4. Execution & Inference World

**Current design.** Supported release-backed operations share versioned requests, results, diagnostics, and provenance. Binary execution uses factor graphs. Linear-Gaussian and Poisson backends use their own compiled representations and numerical methods. Operation-specific contracts govern evidence binding, inference, prediction, intervention, and comparison. Archived execution and comparison records retain the pins and configuration required by their replay formats. Replay checks those pins and method identities before reproducing the supported result. [Execution requests and results](docs/SCIENTIFIC_EXECUTION_CONTRACTS.md#4-evidence-execution-request-and-result) · [Replay contracts](docs/SCIENTIFIC_EXECUTION_CONTRACTS.md#5-diagnostics-and-historical-replay)

**Design intent.** Extend the shared execution contract while preserving family-specific mathematics. Record priors, parameters, evidence bindings, and assumptions in the appropriate versions. Keep measurement, parameter, predictive, structural, model-choice, and construct uncertainty explicit, including which sources a method represents. Runtime results can inform new research. Scientific changes enter through new records and releases.

## 5. Presentation World

**Current design.** The Knowledge Workspace exposes scientific artifacts, release details, execution, and comparison. Research pages connect findings to evidence and reviews. The Policy Lab uses a shared lifecycle report model with case-specific readers for forecasts, implementation, outcomes, and evaluation. Reports link to pinned records and replay where the archive supports it. [Knowledge Workspace](docs/guides/KNOWLEDGE_WORKSPACE.md) · [Policy lifecycle report contract](src/knowledge/policy-lifecycle-report.ts)

**Design intent.** Carry model identity, assumptions, provenance, uncertainty, and limitations into the interface. Show predictive scoring and causal identification as distinct evaluations. Keep policy goals and judgments in the deliberation workflow, alongside the scientific evidence they draw on.

## Scientific Lifecycle and Runtime Loop

The diagram shows how the worlds exchange records across a research cycle. The review and publication steps depend on the workflow.

~~~mermaid
flowchart LR
    Research["Research and evidence assessment"] --> Release["Immutable scientific release"]
    Release --> Compile["Compile pinned specifications"]
    Compile --> Run["Execute with bound evidence"]
    Run --> Report["Inspect results and provenance"]
    Run --> Evaluation["Archive evaluation against observations"]
    Evaluation --> Report
    Evaluation --> Research
~~~

Publication captures a scientific version. Compilation and execution consume exact versions and produce computational records. Evaluation can compare those results with new observations under a declared protocol. A finding or review may motivate a successor or retain the existing release. Historical replay uses the archived inputs and supported execution or scoring identities, independently of which release is currently active. [Release lifecycle](docs/SCIENTIFIC_RELEASES.md) · [Research review and replay](docs/RESEARCH_WORKFLOWS.md)

## Architectural Principles

- Preserve identity, version, scope, and provenance at each handoff between evidence, scientific artifacts, compilation, execution, and evaluation.
- Preserve the exact assumptions and mathematics of published releases and version changes to their interpretation or execution.
- Report structural validity, numerical correctness, measurement validity, predictive performance, and causal identification on their respective evidence.
- Preserve competing models and unresolved findings. Support inspection and explanation at the level the method and archived inputs justify.

## Persistence and access boundaries

PostgreSQL is the persistence boundary for scientific artifacts, releases, and archived evaluations. The server uses separate reader and writer credentials. Scoped governance workflows additionally enforce contributor and tenant permissions. The private store used by the synthetic participant protocol sits outside scientific publication and replay. These access rules define how records reach a workflow. Evidence eligibility and mathematical compatibility are checked by the scientific contracts. [Contributor governance](docs/CONTRIBUTOR_GOVERNANCE.md) · [Participant storage boundary](docs/PARTICIPANT_PRIVACY.md) · [Current governance and operations](DEVELOPMENT_STATUS.md#governance-and-operations)

## Implementation Direction

Evolve the shared contracts through concrete studies in multiple domains. Extend model families, scopes, measurements, and composition when the scientific semantics and a verification path are clear. Use the Policy Lab and research workflows to exercise the shared boundaries while keeping case-specific data and evaluation protocols explicit. [Implementation assessment](DEVELOPMENT_STATUS.md#alignment-with-the-five-architectural-worlds)
