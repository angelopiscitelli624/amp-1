import type { Provenance } from "./graph-types";

export const claimParticipantKinds = ["problem", "mechanism", "intervention"] as const;
export const entityKinds = [
  ...claimParticipantKinds, "phenomenon", "population", "unit_of_analysis", "construct", "observed_variable",
  "policy", "outcome", "scenario", "context", "evidence_artifact", "study", "dataset",
  "hypothesis", "model", "scientific_release",
] as const;

export type ClaimParticipantKind = typeof claimParticipantKinds[number];
export type EntityKind = typeof entityKinds[number];
export type EntityDefinitionReference = { entityId: string; definitionId: string; revision: number };
export type ConstructReference = EntityDefinitionReference & { kind: "construct" };
export type FrameworkSourceReference = {
  domainId: string;
  frameworkId: string;
  revision: number;
  domainSlug: string;
  frameworkSlug: string;
};
export const claimContextRoles = ["applies_to", "tested_by", "supported_by", "challenged_by", "expresses", "modeled_by"] as const;
export type ClaimContextRole = typeof claimContextRoles[number];

export const hypothesisTargetKinds = ["observed_variable", "outcome"] as const;
export type HypothesisProperties = {
  prediction: string;
  target: EntityDefinitionReference & { kind: typeof hypothesisTargetKinds[number] };
  falsificationCriterion: string;
};

export const evidenceRecordKinds = ["observation_evidence", "binary_measurement_observation", "dataset-derived-observation"] as const;
export type EvidenceRecordReference = { kind: typeof evidenceRecordKinds[number]; id: string };
export type EvidenceDetails = { scope: string; limitations: string };

export const artifactRecordKinds = ["structural_model_revision", "released_binary_model", "scientific_release"] as const;
export type ModelArtifactReference =
  | { kind: "structural_model_revision"; id: string; revision: number }
  | { kind: "released_binary_model"; id: string };
export type ScientificReleaseArtifactReference = { kind: "scientific_release"; id: string };
export type ScientificArtifactReference = ModelArtifactReference | ScientificReleaseArtifactReference;

export const entityRelationshipKinds = [
  "associated_with", "subtype_of", "corresponds_to", "depends_on", "predicts", "mediates", "moderates", "causes",
] as const;
export const entityRelationshipRoles = ["conceptual", "hypothesis", "model_assumption", "empirical_finding"] as const;
export const entityRelationshipStatuses = ["proposed", "supported", "contested", "withdrawn"] as const;
export const correspondenceKinds = [
  "conceptually_similar", "partially_overlapping", "operationally_comparable",
  "structurally_compatible", "contradictory", "shared_lineage",
] as const;

export type EntityRelationship = {
  fromEntityId: string;
  target: {
    entityId: string;
    kind: EntityKind;
    definitionId: string;
    definitionRevision: number;
    label: string;
    domainId: string;
    domainSlug: string;
    frameworkId: string;
    frameworkSlug: string;
    frameworkRevision: number;
    sourceFramework?: FrameworkSourceReference;
  };
  kind: typeof entityRelationshipKinds[number];
  scientificRole: typeof entityRelationshipRoles[number];
  status: typeof entityRelationshipStatuses[number];
  scope: string;
  correspondence: typeof correspondenceKinds[number] | null;
  directed: boolean;
  provenance: Provenance;
};
