import type { Provenance } from "@/src/knowledge/graph-types";

export function AttributionName({ provenance }: { provenance: Pick<Provenance, "author" | "contributorId"> }) {
  return <>{provenance.author}{provenance.contributorId && <> · Contributor <code>{provenance.contributorId}</code></>}</>;
}
