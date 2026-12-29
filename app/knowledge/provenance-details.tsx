import type { Provenance } from "@/src/knowledge/graph-types";
import { AttributionName } from "../research/attribution-name";
import styles from "./workspace.module.css";

export function ProvenanceDetails({ provenance }: { provenance: Provenance }) {
  const date = new Date(provenance.createdAt);
  return (
    <dl className={styles.provenance}>
      <div><dt>Author</dt><dd><AttributionName provenance={provenance} /></dd></div>
      <div><dt>Source</dt><dd>{provenance.source}</dd></div>
      <div><dt>Rationale</dt><dd>{provenance.rationale}</dd></div>
      <div><dt>Recorded</dt><dd><time dateTime={provenance.createdAt}>{new Intl.DateTimeFormat("en-US", {
        month: "short", day: "numeric", year: "numeric",
      }).format(date)}</time></dd></div>
    </dl>
  );
}
