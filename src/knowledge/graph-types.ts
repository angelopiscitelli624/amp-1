import type {
  ClaimContextRole, ClaimParticipantKind, EntityDefinitionReference, EntityKind, EntityRelationship, EvidenceDetails,
  EvidenceRecordReference, FrameworkSourceReference, HypothesisProperties, ModelArtifactReference, ScientificReleaseArtifactReference,
} from "./ontology-types";

export type { EntityKind } from "./ontology-types";
export type Provenance = { author: string; source: string; rationale: string; createdAt: string; contributorId?: string | null };

type Definition = {
  id: string;
  revision: number;
  label: string;
  description: string;
  provenance: Provenance;
  scientificStatus?: string;
  hypothesis?: HypothesisProperties;
  evidenceRecord?: EvidenceRecordReference;
  evidenceDetails?: EvidenceDetails;
};

export type Entity = {
  id: string;
  membershipRole: "adopts" | "references";
  sourceFramework?: FrameworkSourceReference;
} & (
  | { kind: "model"; definition: Definition & { artifactRecord: ModelArtifactReference } }
  | { kind: "scientific_release"; definition: Definition & { artifactRecord: ScientificReleaseArtifactReference } }
  | { kind: Exclude<EntityKind, "model" | "scientific_release">; definition: Definition & { artifactRecord?: never } }
);

export type Claim = {
  id: string;
  revision: number;
  proposition: string;
  scope: string;
  status: "hypothesized" | "withdrawn";
  membershipRole: "proposes" | "adopts" | "references" | "alternative";
  sourceFramework?: FrameworkSourceReference;
  provenance: Provenance;
};

export type ClaimContext = {
  claimId: string;
  claimRevision: number;
  target: EntityDefinitionReference & { kind: EntityKind };
  role: ClaimContextRole;
  scope: string;
  provenance: Provenance;
};

export type ClaimLink = {
  fromClaimId: string;
  fromClaimRevision: number;
  toClaimId: string;
  toClaimRevision: number;
  kind: "contradicts" | "supports" | "challenges" | "derives_from";
  directed: boolean;
  provenance: Provenance;
};

export type Graph = {
  domain: { id: string; slug: string; name: string; provenance: Provenance | null };
  framework: { id: string; slug: string; name: string; revision: number; provenance: Provenance };
  entities: Entity[];
  claims: Claim[];
  claimEntities: { claimId: string; claimRevision: number; entityId: string; role: ClaimParticipantKind }[];
  claimLinks: ClaimLink[];
  claimContexts?: ClaimContext[];
  entityRelationships?: EntityRelationship[];
};
