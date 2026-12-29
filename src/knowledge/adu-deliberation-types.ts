import type { EvidenceRecordReference } from "./ontology-types";

export type AduCitation = { label: string } & (
  { type: "finding"; id: string } |
  { type: "evidence"; record: EvidenceRecordReference } |
  { type: "scenario"; id: string; version: number; releaseId: string }
);

export type AduComment = {
  id: string;
  displayName: string;
  contributorId: string | null;
  body: string;
  citations: AduCitation[];
  postedAt: string;
  parent: { id: string; displayName: string } | null;
};

export type AduDiscussion = { comments: AduComment[]; nextCursor: string | null };

export const aduCitationLimit = 12;

export function aduCitationKey(citation: AduCitation) {
  switch (citation.type) {
    case "finding": return `finding:${citation.id}`;
    case "evidence": return `evidence:${citation.record.kind}:${citation.record.id}`;
    case "scenario": return `scenario:${citation.id}:${citation.version}`;
  }
}
