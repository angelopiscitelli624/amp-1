import type { ClaimParticipantKind, EntityDefinitionReference, EntityKind, EvidenceDetails, EvidenceRecordReference, HypothesisProperties } from "./ontology-types";

type DefinitionContent = {
  label: string;
  description: string;
  source: string;
  rationale: string;
  scientificStatus?: string;
  evidenceRecord?: EvidenceRecordReference | null;
  evidenceDetails?: EvidenceDetails | null;
  hypothesis?: HypothesisProperties;
};

export type DefinitionChange =
  | { operation: "add"; entityKind: EntityKind; definition: DefinitionContent; draftId?: string }
  | { operation: "edit"; target: EntityDefinitionReference; definition: DefinitionContent }
  | { operation: "remove"; target: EntityDefinitionReference };

export type DraftParticipant = { role: ClaimParticipantKind } & ({ entityId: string } | { draftDefinitionId: string });

type ClaimContent = {
  proposition: string;
  scope: string;
  status: "hypothesized" | "withdrawn";
  source: string;
  rationale: string;
  participants: DraftParticipant[];
};

type ClaimChange =
  | { operation: "add"; claim: ClaimContent }
  | { operation: "edit"; claim: ClaimContent; target: { claimId: string; revision: number } }
  | { operation: "remove"; target: { claimId: string; revision: number } };

export type FrameworkChange =
  | ({ record: "definition" } & DefinitionChange)
  | ({ record: "claim" } & ClaimChange);
