import type { ObservationEvidence } from "@/src/knowledge/evidence-types";
import { ProvenanceDetails } from "./inspector";
import styles from "./workspace.module.css";

export function EvidenceDetails({ evidence, label }: { evidence: ObservationEvidence; label?: string }) {
  return (
    <details className={styles.frameworkDetails}>
      <summary>{label ?? "Stored evidence and likelihood assumptions"}</summary>
      <p>Observed outcome <strong>{evidence.observedValue}</strong> · Simulated binary observation</p>
      <ProvenanceDetails provenance={evidence.provenance} />
      <p>{evidence.likelihoodRationale}</p>
      <a href={`/api/knowledge/evidence/${evidence.id}`}>Evidence record JSON</a>
    </details>
  );
}
