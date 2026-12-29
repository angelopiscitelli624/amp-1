import { type CSSProperties, useId } from "react";
import { type Claim, type Entity, type Graph, type RecordRef } from "./graph-model";
import styles from "./workspace.module.css";

type Node = {
  ref: RecordRef;
  kind: Entity["kind"] | "claim";
  title: string;
  detail: string;
};

function nodeForEntity(entity: Entity): Node {
  return {
    ref: { type: "entity", id: entity.id },
    kind: entity.kind,
    title: entity.definition.label,
    detail: `Definition r${entity.definition.revision}`,
  };
}

function nodeForClaim(claim: Claim): Node {
  return {
    ref: { type: "claim", id: claim.id },
    kind: "claim",
    title: claim.proposition,
    detail: `${claim.membershipRole} · r${claim.revision}`,
  };
}

type GraphViewProps = { graph: Graph; selected: RecordRef; onSelect: (record: RecordRef) => void };
const columns = [
  { heading: "Problems", x: 165 },
  { heading: "Scientific claims", x: 500 },
  { heading: "Other scientific entities", x: 835 },
];
const nodeWidth = 250;
const nodeHeight = 92;
const rowHeight = 125;

function recordButton(node: Node, selected: RecordRef, onSelect: GraphViewProps["onSelect"], position?: CSSProperties) {
  return (
    <button
      key={node.ref.id}
      type="button"
      className={styles.node}
      data-kind={node.kind}
      aria-pressed={selected.type === node.ref.type && selected.id === node.ref.id}
      onClick={() => onSelect(node.ref)}
      style={position}
    >
      <span className={styles.nodeTitle}>{node.title}</span>
      <span className={styles.nodeDetail}>{node.detail}</span>
    </button>
  );
}

export function GraphView({ graph, selected, onSelect }: GraphViewProps) {
  const markerId = useId();
  const groups = [
    graph.entities.filter((entity) => entity.kind === "problem").map(nodeForEntity),
    graph.claims.map(nodeForClaim),
    graph.entities.filter((entity) => entity.kind !== "problem").map(nodeForEntity),
  ];
  const height = Math.max(390, Math.max(...groups.map((group) => group.length)) * rowHeight + 44);
  const nodes = groups.flatMap((group, column) => group.map((node, row) => ({
    ...node,
    x: columns[column].x,
    y: 49 + (height - 49 - group.length * rowHeight) / 2 + row * rowHeight + rowHeight / 2,
  })));
  const byId = new Map(nodes.map((node) => [node.ref.id, node]));
  return (
    <div className={styles.graphScroll} tabIndex={0} role="region" aria-label="Knowledge graph canvas">
      <div className={styles.canvas} style={{ height }}>
        {columns.map(({ heading, x }) => (
          <span className={styles.columnHeading} key={heading} style={{ left: `${x / 10}%` }}>{heading}</span>
        ))}
        <svg aria-hidden="true" viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" className={styles.wires}>
          <defs>
            <marker id={markerId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 0L8 4L0 8Z" fill="context-stroke" />
            </marker>
          </defs>
          {graph.claimEntities.map((edge) => {
            const from = byId.get(edge.claimId);
            const to = byId.get(edge.entityId);
            if (!from || !to) return null;
            const direction = Math.sign(to.x - from.x);
            const x1 = from.x + direction * nodeWidth / 2;
            const x2 = to.x - direction * nodeWidth / 2;
            const midpoint = (x1 + x2) / 2;
            const active = selected.id === from.ref.id || selected.id === to.ref.id;
            return <path key={`${edge.claimId}-${edge.entityId}`} data-active={active}
              d={`M ${x1} ${from.y} C ${midpoint} ${from.y}, ${midpoint} ${to.y}, ${x2} ${to.y}`} />;
          })}
          {graph.claimLinks.map((edge, index) => {
            const from = byId.get(edge.fromClaimId);
            const to = byId.get(edge.toClaimId);
            if (!from || !to) return null;
            const x = from.x + nodeWidth / 2;
            const bend = x + 22 + (index % 4) * 9;
            const active = selected.id === from.ref.id || selected.id === to.ref.id;
            return <path key={`${edge.fromClaimId}-${edge.toClaimId}-${edge.kind}`} data-active={active} data-relation
              markerEnd={edge.directed ? `url(#${markerId})` : undefined}
              d={`M ${x} ${from.y - 19} C ${bend} ${from.y - 19}, ${bend} ${to.y - 19}, ${x} ${to.y - 19}`} />;
          })}
        </svg>
        {nodes.map((node) => recordButton(node, selected, onSelect, {
          left: `${node.x / 10}%`,
          top: node.y,
          width: `${nodeWidth / 10}%`,
          height: nodeHeight,
        }))}
        {nodes.length === 0 && <p className={styles.emptyCanvas}>This revision has no records.</p>}
      </div>
    </div>
  );
}

export function RecordList({ graph, selected, onSelect }: GraphViewProps) {
  const records = [...graph.entities.map(nodeForEntity), ...graph.claims.map(nodeForClaim)];
  return (
    <div className={styles.recordList}>
      {records.map((node) => recordButton(node, selected, onSelect))}
      {records.length === 0 && <p>This revision has no records.</p>}
    </div>
  );
}
