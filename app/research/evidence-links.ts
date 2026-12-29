import type { EvidenceRecordReference } from "@/src/knowledge/ontology-types";

const evidencePaths = {
  "dataset-derived-observation": "dataset-evidence",
  observation_evidence: "evidence",
  binary_measurement_observation: "measurement/observations",
};

export function evidenceRecordPath({ id, kind }: EvidenceRecordReference) {
  return `/api/knowledge/${evidencePaths[kind]}/${id}`;
}

export function evidenceQualityPath(studyId: string, evidence: EvidenceRecordReference, version: number) {
  const query = new URLSearchParams({ studyId, kind: evidence.kind, evidenceId: evidence.id, version: String(version) });
  return `/research/evidence-quality?${query}`;
}
