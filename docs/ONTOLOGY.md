### Scientific ontology

The definition API accepts distinct entity kinds for problems, populations, constructs, mechanisms, interventions, outcomes, and evidence artifacts, among others. A definition revision preserves the entity UUID and semantic kind. Framework membership selects the definition used in that framework.

Use `hypothesis` for a testable explanation or prediction in the graph. Claims continue to use the claims API and carry their own proposition, scope, and provenance. Use `model` or `scientific_release` to include an existing executable artifact or published release in a framework. With `POST /api/knowledge/definitions`, supply the corresponding `artifactRecord`.

| Entity kind | `artifactRecord` |
| --- | --- |
| `model` | `{ kind: "structural_model_revision", id, revision }` for an exact structural model revision, or `{ kind: "released_binary_model", id }` for a release containing a binary model. |
| `scientific_release` | `{ kind: "scientific_release", id }` for a published release. |

These references must resolve within the definition's domain. Revisions keep the prior reference when it is omitted. A structural model definition can select a different revision of the same model. A different model or published release has its own entity. Sealed frameworks and published snapshots preserve the reference as recorded, and the Workspace inspector links to the exact artifact.

A new hypothesis definition requires `hypothesis: { prediction, target, falsificationCriterion }`. Use an exact measured target with `{ kind, entityId, definitionId, revision }`, where `kind` is `observed_variable` or `outcome`. The target must match that kind and exist in the hypothesis's domain. Revisions carry the prior properties when omitted. Earlier hypothesis definitions can be enriched through a new revision.

With the editor bearer token, send definitions to `POST /api/knowledge/definitions` using `domainId`, `entityKind` (for example, `population` or `evidence_artifact`), `label`, `description`, `source`, and `rationale`. Select them through the existing `definitions` array in `POST /api/knowledge/membership`. That request also accepts an optional `entityRelationships` array. Each entry specifies `fromEntityId`, `toEntityId`, `kind`, `scientificRole`, `status`, and `scope`.

| Kind | Meaning from source to target |
| --- | --- |
| `associated_with` | Symmetric association. |
| `subtype_of` | Taxonomy between entities of the same semantic kind. |
| `corresponds_to` | Scoped mapping to a representation in another framework. Provide a `correspondence` such as `partially_overlapping` or `operationally_comparable`. |
| `depends_on` | The source depends on the target. |
| `predicts` | The source predicts the target. |
| `mediates`, `moderates` | The source mediates or moderates an effect involving the target. Describe the relevant effect in `scope`. |
| `causes` | A causal assertion with role `hypothesis`, `model_assumption`, or `empirical_finding`. |

Roles also include `conceptual`. Statuses are `proposed`, `supported`, `contested`, and `withdrawn`. For a target in another framework, supply `targetFramework: { domainId, frameworkId, revision }`. The target must belong to that sealed revision and can come from a different domain. Local targets use the definitions selected in the new composition. Omit `entityRelationships` to carry forward the prior relationships, or send the full replacement array when changing them, including when removing a linked entity.

Inspect relationships in the entity inspector or in the graph API's `entityRelationships` field. Published releases freeze these scoped assertions in their snapshots. Executable factors are specified in the release's model fields.

#### Cross-domain entity references

In `POST /api/knowledge/membership`, add a `definitions` entry with the original `entityId`, `definitionId`, and definition `revision`. Set `role: "references"` and include `sourceFramework: { domainId, frameworkId, revision }` for a sealed framework revision in the owning domain that selects that exact definition. The entity keeps its original ID, kind, definition, and provenance. The Workspace links to the pinned source framework.

The referenced entity can be an endpoint of a typed relationship in the destination framework or a target of a claim context. A relationship directed at a selected entity can use its original `toEntityId` directly. Use `targetFramework` when linking to an entity in a separate framework revision or recording an explicit `corresponds_to` mapping. A shared population or context can scope a model, while executable variables and measurement inputs use definitions from the model's domain.

Updating the owning framework preserves the reference to the original definition. To select a successor definition, submit its exact definition revision and sealed source framework revision. Earlier compositions and published releases retain their original entity and relationship pins.

#### Claim participation

In `POST /api/knowledge/membership`, a claim entry selects an exact `claimId` and `revision`. Frameworks in the claim's owning domain can select that revision with different membership roles. To use it in another domain, choose `references` or `alternative` and add `sourceFramework: { domainId, frameworkId, revision }` for a sealed composition in the owning domain that selects the exact claim revision. The Workspace links to that source composition, where its original participants can be inspected. The reference preserves the original claim ID, revision, and provenance. Computational factors continue to use locally adopted or proposed claims.

The optional `claimContexts` array attaches a claim selected in the framework to another selected entity. Each entry provides `claimId`, `entityId`, `role`, and `scope`.

| Role | Target kind |
| --- | --- |
| `applies_to` | Population, context, or scenario |
| `tested_by` | Study |
| `supported_by`, `challenged_by` | Evidence artifact |
| `expresses` | Hypothesis |
| `modeled_by` | Model |

Each link pins the selected claim revision and target definition and records its own provenance. Omitting `claimContexts` carries links forward when both pins and the source framework selection still match. Send a new array to replace the links, or an empty array to remove them. Existing framework revisions and published snapshots retain their original pins.

#### Definition lifecycles and evidence records

Each entity kind has an initial scientific status and allowed transitions. For example, a construct starts as `candidate` and can advance to `proposed` and `operationalized`. An intervention starts as `proposed` and can advance to `implemented` and `evaluated`. A dataset starts as `collected` and can advance to `curated` and `superseded`. Scientific status belongs to the exact definition revision. Each alternative definition has its own lifecycle, and framework membership and publication remain separate actions.

Hypotheses, evidence artifacts, and models can advance to `validated` and then `sealed`. Validation checks the typed hypothesis fields, a reviewed evidence artifact's record and scope and limitations, or the model's pinned native artifact. Sealing preserves the validated content. To change validated or sealed content, select `in_revision` and validate the new version before sealing it again. The editor's source and rationale record each transition.

Retirement is a terminal status for a definition lineage. Hypotheses, evidence artifacts, models, and published release entries can be retired while preserving their content. New framework revisions and publications may include them as references. Selecting an earlier revision of the same retired definition cannot restore adoption. The Workspace applies retired definitions as references. Already published releases preserve their original snapshots and remain executable.

- In the entity inspector, use **Edit definition** to choose a scientific status, then **Save revision** and **Apply to framework**. To write through the API, pass `scientificStatus` in the definition revision request. Omitting it keeps the previous status or uses the kind's initial status when no status has been recorded. Historical revisions created before lifecycles were added have no recorded status.
- `GET /api/knowledge/definitions?entityKind=construct&scientificStatus=proposed` lists the allowed next statuses. Omit `scientificStatus` to look up the initial status.
- An evidence artifact can link one existing record with `evidenceRecord: { kind, id }`. The supported kinds are `observation_evidence`, `binary_measurement_observation`, and `dataset-derived-observation`. For a dataset-derived observation, use the ID returned by the dataset evidence API. It pins a target, transformation, and exact dataset version in the artifact's domain. A `reviewed` artifact requires a record link.
- An evidence artifact can also record `evidenceDetails: { scope, limitations }`. Supply both fields when adding details. An edit retains prior evidence details and links when omitted. Send `null` to clear either field, subject to the reviewed status rule.
- The inspector links to the exact stored evidence. Dataset-derived observations are available at `GET /api/knowledge/dataset-evidence/{id}`. The graph API and published snapshots preserve the evidence link and details selected by the framework.