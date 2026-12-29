import { type Graph, relationLabels } from "./graph-model";
import styles from "./workspace.module.css";

type Value = { key: string; identity?: string; name: string; detail: string; context: string };

function compareValues(current: Value[], compared: Value[]) {
  const before = new Map(compared.map((item) => [item.key, item]));
  const after = new Map(current.map((item) => [item.key, item]));
  return [...new Set([...after.keys(), ...before.keys()])].flatMap((key) => {
    const left = before.get(key);
    const right = after.get(key);
    if (left && right && left.identity === right.identity && left.name === right.name &&
      left.detail === right.detail && left.context === right.context) {
      return [];
    }
    return [{ key, left, right, identityChanged: Boolean(left && right && left.identity !== right.identity),
      status: !left ? "Added" : !right ? "Removed" : "Changed" }];
  });
}

function values(graph: Graph) {
  const claims = new Map(graph.claims.map((claim) => [claim.id, claim]));
  const entities = new Map(graph.entities.map((entity) => [entity.id, entity]));
  const entityName = (id: string) => entities.get(id)?.definition.label ?? id;
  const claimName = (id: string) => claims.get(id)?.proposition ?? id;
  return {
    definitions: graph.entities.map((entity) => ({
      key: entity.id,
      identity: entity.definition.id,
      name: entity.definition.label,
      detail: entity.definition.description,
      context: [entity.kind, entity.membershipRole, `definition r${entity.definition.revision}`,
        entity.definition.scientificStatus?.replaceAll("_", " "),
        entity.definition.evidenceRecord ? `Evidence ${entity.definition.evidenceRecord.id}` : undefined,
      ].filter(Boolean).join(" · "),
    })),
    claims: graph.claims.map((claim) => ({
      key: claim.id,
      name: claim.proposition,
      detail: claim.scope,
      context: `${claim.status} · ${claim.membershipRole} · claim r${claim.revision}`,
    })),
    links: [
      ...graph.claimEntities.map((edge) => ({
        key: `${edge.claimId}/${edge.entityId}`,
        name: `${edge.role} · ${entityName(edge.entityId)}`,
        detail: claimName(edge.claimId),
        context: `Claim r${edge.claimRevision}`,
      })),
      ...graph.claimLinks.map((edge) => ({
        key: `${edge.fromClaimId}/${edge.kind}/${edge.toClaimId}`,
        name: relationLabels[edge.kind],
        detail: `${claimName(edge.fromClaimId)} ${edge.directed ? "→" : "↔"} ${claimName(edge.toClaimId)}`,
        context: `Claim r${edge.fromClaimRevision} · Claim r${edge.toClaimRevision}`,
      })),
    ],
  };
}

export function Comparison({ current, compared }: { current: Graph; compared: Graph }) {
  const active = values(current);
  const base = values(compared);
  const groups = [
    { name: "Definitions", changes: compareValues(active.definitions, base.definitions) },
    { name: "Claims", changes: compareValues(active.claims, base.claims) },
    { name: "Relationships", changes: compareValues(active.links, base.links) },
  ];
  const count = groups.reduce((total, group) => total + group.changes.length, 0);
  return (
    <div className={styles.comparison}>
      <div className={styles.comparisonLabels}>
        <div><span>Comparison base</span><strong>{compared.framework.name} · r{compared.framework.revision}</strong></div>
        <div><span>Active revision</span><strong>{current.framework.name} · r{current.framework.revision}</strong></div>
      </div>
      {count === 0 && <p className={styles.feedback}>These selections have identical definitions, claims, and relationships.</p>}
      {groups.filter(({ changes }) => changes.length > 0).map(({ name, changes }) => (
        <section key={name} aria-label={`${name} changes`}>
          <h3>{name} <span className={styles.count}>{changes.length}</span></h3>
          {changes.map(({ key, left, right, status, identityChanged }) => (
            <div key={key} className={styles.diff}>
              <span className={styles.diffStatus} data-status={status}>{identityChanged ? "Different definition" : status}</span>
              <div className={styles.diffValues}>
                {[left, right].map((value, index) => (
                  <div key={index} className={styles.diffValue}>
                    {value ? <><strong>{value.name}</strong><p>{value.detail}</p><small>{value.context}</small></>
                      : <span className={styles.muted}>Absent from this revision</span>}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
