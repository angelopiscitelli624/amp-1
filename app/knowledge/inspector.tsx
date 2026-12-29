import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import {
  entityKinds, evidenceRecordKinds, type ClaimContextRole, type EvidenceDetails, type EvidenceRecordReference,
  type HypothesisProperties, type ScientificArtifactReference,
} from "@/src/knowledge/ontology-types";
import {
  type Claim, type Entity, type Graph, type RecordRef, definitionStatusOptions, relationLabels,
} from "./graph-model";
import { frameworkPath } from "./locations";
import { ProvenanceDetails } from "./provenance-details";
import styles from "./workspace.module.css";

export { ProvenanceDetails } from "./provenance-details";

type InspectorProps = {
  graph: Graph;
  entity?: Entity;
  claim?: Claim;
  onSelect: (record: RecordRef) => void;
};

const claimContextLabels: Record<ClaimContextRole, string> = {
  applies_to: "Applies to", tested_by: "Tested by", supported_by: "Supported by", challenged_by: "Challenged by",
  expresses: "Expresses", modeled_by: "Modeled by",
};

const evidenceLabels: Record<EvidenceRecordReference["kind"], string> = {
  observation_evidence: "Observation evidence",
  binary_measurement_observation: "Binary measurement observation",
  "dataset-derived-observation": "Dataset-derived observation",
};

function evidencePath(record: EvidenceRecordReference) {
  const endpoints: Record<EvidenceRecordReference["kind"], string> = {
    observation_evidence: "evidence",
    binary_measurement_observation: "measurement/observations",
    "dataset-derived-observation": "dataset-evidence",
  };
  const endpoint = endpoints[record.kind];
  return `/api/knowledge/${endpoint}/${encodeURIComponent(record.id)}`;
}

type HypothesisTarget = HypothesisProperties["target"];

function hypothesisTargetKey(target: HypothesisTarget) {
  return `${target.definitionId}/${target.revision}`;
}

function hypothesisTargets(graph: Graph, pinned?: HypothesisTarget) {
  const targets = graph.entities.flatMap(({ id, kind, definition, sourceFramework }) =>
    !sourceFramework && (kind === "observed_variable" || kind === "outcome") ? [{
      label: definition.label,
      target: { kind, entityId: id, definitionId: definition.id, revision: definition.revision },
    }] : []);
  if (pinned && !targets.some(({ target }) => hypothesisTargetKey(target) === hypothesisTargetKey(pinned))) {
    targets.push({ label: pinned.definitionId, target: pinned });
  }
  return targets;
}

const artifactLabels: Record<ScientificArtifactReference["kind"], string> = {
  structural_model_revision: "Structural model revision",
  released_binary_model: "Release-defined binary model",
  scientific_release: "Scientific release",
};

function artifactPath(record: ScientificArtifactReference) {
  const id = encodeURIComponent(record.id);
  if (record.kind === "structural_model_revision") return `/api/knowledge/structural-models/${id}?revision=${record.revision}`;
  return `/api/knowledge/releases/${id}${record.kind === "released_binary_model" ? "/compile" : ""}`;
}

export function RecordDetails({ graph, entity, claim, onSelect }: InspectorProps) {
  const participantIds = new Set(graph.claimEntities
    .filter(({ claimId, entityId }) => claim ? claim.id === claimId : entity?.id === entityId)
    .map(({ claimId, entityId }) => claim ? entityId : claimId));
  const participantRecords = claim
    ? graph.entities.filter(({ id }) => participantIds.has(id)).map(({ id, definition, kind }) => ({
      id, title: definition.label, relation: kind, type: "entity" as const,
    }))
    : graph.claims.filter(({ id }) => participantIds.has(id)).map(({ id, proposition, membershipRole }) => ({
      id, title: proposition, relation: membershipRole, type: "claim" as const,
    }));
  const relatedClaims = graph.claimLinks.filter(({ fromClaimId, toClaimId }) =>
    claim && (fromClaimId === claim.id || toClaimId === claim.id));
  const relationships = entity ? (graph.entityRelationships ?? []).filter(({ fromEntityId, target }) =>
    fromEntityId === entity.id || (target.frameworkId === graph.framework.id && target.entityId === entity.id)) : [];
  const recordProvenance = entity?.definition.provenance ?? claim?.provenance;
  const sourceFramework = entity?.sourceFramework ?? claim?.sourceFramework;
  const contexts = (graph.claimContexts ?? []).filter(({ claimId, target }) =>
    claim ? claimId === claim.id : target.entityId === entity?.id);
  const recordRevision = entity?.definition.revision ?? claim?.revision;
  const scientificStatus = entity?.definition.scientificStatus ?? claim?.status;
  const evidenceRecord = entity?.definition.evidenceRecord;
  const evidenceDetails = entity?.definition.evidenceDetails;
  const hypothesis = entity?.definition.hypothesis;
  const hypothesisTarget = hypothesis && hypothesisTargets(graph, hypothesis.target)
    .find(({ target }) => hypothesisTargetKey(target) === hypothesisTargetKey(hypothesis.target));
  const artifactRecord = entity?.definition.artifactRecord;
  if (!recordProvenance) return <p className={styles.muted}>Select a record to inspect its details.</p>;

  return (
    <>
      <div className={styles.chips}>
        <span className={styles.typeChip} data-kind={entity?.kind ?? "claim"}>{entity?.kind.replaceAll("_", " ") ?? "claim"}</span>
        {scientificStatus && <span className={styles.chip}>{scientificStatus.replaceAll("_", " ")}</span>}
        <span className={styles.chip}>r{recordRevision}</span>
      </div>
      <h3 className={styles.recordHeading}>{entity?.definition.label ?? claim?.proposition}</h3>
      <p className={styles.membershipRole}>{entity?.membershipRole ?? claim?.membershipRole} in this framework</p>
      {sourceFramework && <p className={styles.membershipRole}>
        <Link href={frameworkPath(sourceFramework.domainSlug, sourceFramework.frameworkSlug, undefined, String(sourceFramework.revision))}>
          Source framework · {sourceFramework.frameworkSlug} · r{sourceFramework.revision}
        </Link>
      </p>}
      <section className={styles.inspectorSection}>
        <h4>{claim ? "Scope" : "Definition"}</h4>
        <p>{claim?.scope ?? entity?.definition.description}</p>
      </section>
      {hypothesis && <section className={styles.inspectorSection}>
        <h4>Hypothesis</h4>
        <dl className={styles.provenance}>
          <div><dt>Prediction</dt><dd>{hypothesis.prediction}</dd></div>
          <div><dt>Target</dt><dd>{hypothesisTarget?.label} · r{hypothesis.target.revision}</dd></div>
          <div><dt>Falsification criterion</dt><dd>{hypothesis.falsificationCriterion}</dd></div>
        </dl>
      </section>}
      {evidenceDetails && <section className={styles.inspectorSection}>
        <h4>Evidence details</h4>
        <dl className={styles.provenance}>
          <div><dt>Scope</dt><dd>{evidenceDetails.scope}</dd></div>
          <div><dt>Limitations</dt><dd>{evidenceDetails.limitations}</dd></div>
        </dl>
      </section>}
      {evidenceRecord && <section className={styles.inspectorSection}>
        <h4>Linked evidence</h4>
        <ul className={styles.connections}>
          <li><a href={evidencePath(evidenceRecord)}><span>{evidenceLabels[evidenceRecord.kind]}</span>
            <small>{evidenceRecord.id}</small></a></li>
        </ul>
      </section>}
      {artifactRecord && <section className={styles.inspectorSection}>
        <h4>Linked scientific artifact</h4>
        <ul className={styles.connections}>
          <li><a href={artifactPath(artifactRecord)}><span>{artifactLabels[artifactRecord.kind]}</span>
            <small>{artifactRecord.id}{artifactRecord.kind === "structural_model_revision" && ` · r${artifactRecord.revision}`}</small></a></li>
        </ul>
      </section>}
      {contexts.length > 0 && <section className={styles.inspectorSection}>
        <h4>Scientific contexts</h4>
        <ul className={styles.connections}>
          {contexts.map((context) => {
            const id = claim ? context.target.entityId : context.claimId;
            const label = claim ? graph.entities.find((entry) => entry.id === id)?.definition.label
              : graph.claims.find((entry) => entry.id === id)?.proposition;
            return <li key={`${context.claimId}-${context.target.entityId}-${context.role}`}>
              <button type="button" onClick={() => onSelect({ type: claim ? "entity" : "claim", id })}>
                <span>{label ?? id}</span><small>{claimContextLabels[context.role]}</small>
              </button>
              <details className={styles.linkProvenance}>
                <summary>Scope and provenance</summary>
                <p>{context.scope}</p>
                <ProvenanceDetails provenance={context.provenance} />
              </details>
            </li>;
          })}
        </ul>
      </section>}
      {(participantRecords.length > 0 || relatedClaims.length > 0) &&
        <section className={styles.inspectorSection}>
          <h4>Connections</h4>
          <ul className={styles.connections}>
            {participantRecords.map((record) => (
              <li key={record.id}>
                <button type="button" onClick={() => onSelect(record)}>
                  <span>{record.title}</span><small>{record.relation}</small>
                </button>
              </li>
            ))}
            {relatedClaims.map((edge) => {
              const outgoing = edge.fromClaimId === claim?.id;
              const id = outgoing ? edge.toClaimId : edge.fromClaimId;
              const connected = graph.claims.find((record) => record.id === id);
              return (
                <li key={`${edge.fromClaimId}-${edge.toClaimId}-${edge.kind}`}>
                  <button type="button" onClick={() => onSelect({ type: "claim", id })}>
                    <span>{connected?.proposition ?? id}</span>
                    <small>{edge.directed ? (outgoing ? "Outgoing · " : "Incoming · ") : ""}{relationLabels[edge.kind]}</small>
                  </button>
                  <details className={styles.linkProvenance}><summary>Link provenance</summary><ProvenanceDetails provenance={edge.provenance} /></details>
                </li>
              );
            })}
          </ul>
        </section>}
      {relationships.length > 0 && <section className={styles.inspectorSection}>
        <h4>Entity relationships</h4>
        <ul className={styles.connections}>
          {relationships.map((edge) => {
            const { fromEntityId, target } = edge;
            const outgoing = fromEntityId === entity?.id;
            const external = target.frameworkId !== graph.framework.id;
            const id = outgoing ? target.entityId : fromEntityId;
            const label = outgoing ? target.label : graph.entities.find((record) => record.id === id)?.definition.label;
            const direction = outgoing ? "Outgoing" : "Incoming";
            const detail = [
              edge.directed ? direction : null,
              edge.kind, edge.correspondence, edge.scientificRole, edge.status,
            ].filter(Boolean).join(" · ").replaceAll("_", " ");
            return (
              <li key={`${fromEntityId}-${target.frameworkId}-${target.frameworkRevision}-${target.entityId}-${edge.kind}`}>
                {external ? (
                  <Link href={frameworkPath(target.domainSlug, target.frameworkSlug, undefined, String(target.frameworkRevision))}>
                    <span>{label}</span>
                    <small>{detail} · {target.frameworkSlug} r{target.frameworkRevision}</small>
                  </Link>
                ) : (
                  <button type="button" onClick={() => onSelect({ type: "entity", id })}>
                    <span>{label}</span><small>{detail}</small>
                  </button>
                )}
                <details className={styles.linkProvenance}>
                  <summary>Scope and provenance</summary>
                  <p>{edge.scope}</p>
                  <ProvenanceDetails provenance={edge.provenance} />
                </details>
              </li>
            );
          })}
        </ul>
      </section>}
      <section className={styles.inspectorSection}>
        <h4>Provenance</h4>
        <ProvenanceDetails provenance={recordProvenance} />
      </section>
    </>
  );
}

export type EditFields = {
  entityKind?: Entity["kind"];
  title: string;
  description: string;
  source: string;
  rationale: string;
  status: Claim["status"];
  scientificStatus?: string;
  evidenceRecord?: EvidenceRecordReference | null;
  evidenceDetails?: EvidenceDetails | null;
  hypothesis?: Omit<HypothesisProperties, "target"> & { target?: HypothesisTarget };
  participants: string[];
};

function DefinitionFields({ kind, definition, graph }: { kind: Entity["kind"]; definition?: Entity["definition"]; graph: Graph }) {
  const { scientificStatus, evidenceRecord, evidenceDetails, hypothesis } = definition ?? {};
  const [nextStatuses, setNextStatuses] = useState<string[]>([]);
  const [statusError, setStatusError] = useState(false);
  const [evidenceKind, setEvidenceKind] = useState<string>(evidenceRecord?.kind ?? "");

  useEffect(() => {
    const controller = new AbortController();
    definitionStatusOptions(kind, scientificStatus, controller.signal)
      .then(({ nextStatuses }) => setNextStatuses(nextStatuses))
      .catch(() => { if (!controller.signal.aborted) setStatusError(true); });
    return () => controller.abort();
  }, [kind, scientificStatus]);

  return <>
    <label>Scientific status
      <select name="scientificStatus" defaultValue="">
        <option value="">{scientificStatus
          ? `Keep ${scientificStatus.replaceAll("_", " ")}` : `Use initial status${nextStatuses[0] ? ` (${nextStatuses[0].replaceAll("_", " ")})` : ""}`}</option>
        {scientificStatus && nextStatuses.map((status) =>
          <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
      </select>
      {statusError && <small>Could not load status options.</small>}
    </label>
    {kind === "hypothesis" && <>
      <label>Prediction
        <textarea name="hypothesisPrediction" required={!definition || Boolean(hypothesis)} maxLength={8000} defaultValue={hypothesis?.prediction} />
      </label>
      <label>Measured target
        <select name="hypothesisTarget" required={!definition || Boolean(hypothesis)}
          defaultValue={hypothesis ? hypothesisTargetKey(hypothesis.target) : ""}>
          <option value="">Choose an observed variable or outcome</option>
          {hypothesisTargets(graph, hypothesis?.target).map(({ target, label }) =>
            <option key={hypothesisTargetKey(target)} value={hypothesisTargetKey(target)}>{label} · r{target.revision}</option>)}
        </select>
      </label>
      <label>Falsification criterion
        <textarea name="hypothesisFalsification" required={!definition || Boolean(hypothesis)} maxLength={8000} defaultValue={hypothesis?.falsificationCriterion} />
      </label>
    </>}
    {kind === "evidence_artifact" && <>
      <label>Evidence record type
        <select name="evidenceKind" value={evidenceKind} onChange={(event) => setEvidenceKind(event.target.value)}>
          <option value="">No linked record</option>
          {evidenceRecordKinds.map((kind) => <option key={kind} value={kind}>{evidenceLabels[kind]}</option>)}
        </select>
      </label>
      {evidenceKind && <label>Evidence record ID
        <input name="evidenceId" defaultValue={evidenceRecord?.id} required maxLength={36} />
      </label>}
      <label>Evidence scope
        <textarea name="evidenceScope" maxLength={8000} defaultValue={evidenceDetails?.scope} />
      </label>
      <label>Evidence limitations
        <textarea name="evidenceLimitations" maxLength={8000} defaultValue={evidenceDetails?.limitations} />
      </label>
    </>}
  </>;
}

export function EditRecord({
  graph, entity, claim, create, busy, participantOptions, onCancel, onSave,
}: Omit<InspectorProps, "onSelect"> & {
  create?: RecordRef["type"];
  busy: boolean; participantOptions: { id: string; label: string }[]; onCancel: () => void; onSave: (fields: EditFields) => void;
}) {
  const [newKind, setNewKind] = useState<Entity["kind"]>("problem");
  const isClaim = Boolean(claim || create === "claim");
  const kind = create === "entity" ? newKind : entity?.kind;
  const participants = new Set(graph.claimEntities.filter(({ claimId }) => claimId === claim?.id)
    .map(({ entityId }) => entityId));
  const provenance = entity?.definition.provenance ?? claim?.provenance;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const evidenceKind = evidenceRecordKinds.find((kind) => kind === data.get("evidenceKind"));
    const scope = String(data.get("evidenceScope") ?? "").trim();
    const limitations = String(data.get("evidenceLimitations") ?? "").trim();
    const prediction = String(data.get("hypothesisPrediction") ?? "").trim();
    const falsificationCriterion = String(data.get("hypothesisFalsification") ?? "").trim();
    const target = data.has("hypothesisTarget") ? hypothesisTargets(graph, entity?.definition.hypothesis?.target)
      .find(({ target }) => hypothesisTargetKey(target) === data.get("hypothesisTarget"))?.target : undefined;
    onSave({
      entityKind: create === "entity" ? newKind : undefined,
      title: String(data.get("title")).trim(),
      description: String(data.get("description")).trim(),
      source: String(data.get("source")).trim(),
      rationale: String(data.get("rationale")).trim(),
      status: data.get("status") === "withdrawn" ? "withdrawn" : "hypothesized",
      scientificStatus: String(data.get("scientificStatus") ?? "") || undefined,
      evidenceRecord: evidenceKind ? { kind: evidenceKind, id: String(data.get("evidenceId")).trim() }
        : data.has("evidenceKind") ? null : undefined,
      evidenceDetails: scope || limitations ? { scope, limitations } : data.has("evidenceScope") ? null : undefined,
      hypothesis: prediction || falsificationCriterion || target
        ? { prediction, target, falsificationCriterion } : undefined,
      participants: data.getAll("participants").map(String),
    });
  }

  return (
    <form className={styles.editForm} onSubmit={submit}>
      <fieldset disabled={busy}>
        <legend className={styles.visuallyHidden}>{create ? "Add" : "Edit"} {isClaim ? "claim" : "definition"}</legend>
        {create === "entity" && <label>Entity type
          <select value={newKind} onChange={(event) => {
            const selected = entityKinds.find((kind) => kind === event.target.value);
            if (selected) setNewKind(selected);
          }}>
            {entityKinds.filter((kind) => kind !== "model" && kind !== "scientific_release").map((kind) =>
              <option key={kind} value={kind}>{kind.replaceAll("_", " ")}</option>)}
          </select>
        </label>}
        <label>{isClaim ? "Proposition" : "Label"}
          {isClaim ? <textarea name="title" rows={3} required maxLength={8000} defaultValue={claim?.proposition} />
            : <input name="title" required maxLength={250} defaultValue={entity?.definition.label} />}
        </label>
        <label>{isClaim ? "Scope" : "Description"}
          <textarea name="description" required rows={4} maxLength={8000} defaultValue={claim?.scope ?? entity?.definition.description} />
        </label>
        {kind && <DefinitionFields key={kind} kind={kind} definition={entity?.definition} graph={graph} />}
        {claim && (
          <label>Claim status
            <select name="status" defaultValue={claim.status}>
              <option value="hypothesized">Hypothesized</option>
              <option value="withdrawn">Withdrawn</option>
            </select>
          </label>
        )}
        {isClaim && <fieldset className={styles.participants}>
            <legend>Participants</legend>
            {participantOptions.map(({ id, label }) => (
              <label key={id}><input type="checkbox" name="participants" value={id} defaultChecked={participants.has(id)} />
                {label}
              </label>
            ))}
        </fieldset>}
        <label>Source<input name="source" required maxLength={2000} defaultValue={provenance?.source} /></label>
        <label>Rationale<textarea name="rationale" required maxLength={8000} rows={3} /></label>
        <div className={styles.formActions}>
          <button type="submit" className={styles.primaryButton}>{create ? (isClaim ? "Stage claim" : "Stage definition") : "Stage edit"}</button>
          <button type="button" className={styles.secondaryButton} onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}
