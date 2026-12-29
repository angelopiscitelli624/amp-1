import type { FormEvent } from "react";
import type { FrameworkChange } from "@/src/knowledge/framework-draft";
import type { Graph } from "@/src/knowledge/graph-types";
import styles from "./workspace.module.css";

export type DraftEntry = { id: string; label: string; change: FrameworkChange };
export type FrameworkDraft = { baseRevision: number; entries: DraftEntry[] };

export function draftProblems(graph: Graph, entries: DraftEntry[]) {
  const changes = entries.map(({ change }) => change);
  const removedDefinitions = new Set(changes.flatMap((change) =>
    change.record === "definition" && change.operation === "remove" ? [change.target.entityId] : []));
  const addedDefinitions = new Set(changes.flatMap((change) =>
    change.record === "definition" && change.operation === "add" && change.draftId ? [change.draftId] : []));
  const changedClaims = new Set(changes.flatMap((change) =>
    change.record === "claim" && change.operation !== "add" ? [change.target.claimId] : []));
  const unchangedParticipants = new Set(graph.claimEntities.filter(({ claimId }) => !changedClaims.has(claimId)).map(({ entityId }) => entityId));
  const entities = new Map(graph.entities.map((entity) => [entity.id, entity]));
  const claims = new Map(graph.claims.map((claim) => [claim.id, claim]));
  const problems = new Map<string, string>();

  for (const { id, change } of entries) {
    if (change.record === "definition" && change.operation !== "add") {
      const { entityId, definitionId, revision } = change.target;
      const entity = entities.get(entityId);
      if (!entity || entity.definition.id !== definitionId || entity.definition.revision !== revision) {
        problems.set(id, "The selected definition changed or was removed. Undo this change and review the latest record.");
      } else if (change.operation === "edit" && entity.sourceFramework) {
        problems.set(id, "Edit this definition in its source framework.");
      } else if (change.operation === "remove" && unchangedParticipants.has(entityId)) {
        problems.set(id, "A claim still uses this definition. Stage a claim edit or removal before applying the draft.");
      }
    } else if (change.record === "claim") {
      const claim = change.operation === "add" ? undefined : claims.get(change.target.claimId);
      if (change.operation !== "add" && claim?.revision !== change.target.revision) {
        problems.set(id, "The selected claim changed or was removed. Undo this change and review the latest record.");
      } else if (change.operation === "edit" && claim?.sourceFramework) {
        problems.set(id, "Edit this claim in its source framework.");
      } else if (change.operation !== "remove" && change.claim.participants.some((participant) =>
        "draftDefinitionId" in participant ? !addedDefinitions.has(participant.draftDefinitionId)
          : !entities.has(participant.entityId) || removedDefinitions.has(participant.entityId))) {
        problems.set(id, "A participant will be missing. Restore its definition or undo this claim change and stage it with the correct participants.");
      }
    }
  }
  return problems;
}

export function FrameworkDraftPanel({ draft, graph, busy, hasCredential, onApply, onUndo, onRebase }: {
  draft: FrameworkDraft; graph: Graph; busy: boolean; hasCredential: boolean;
  onApply: (event: FormEvent<HTMLFormElement>) => void; onUndo: (id: string) => void; onRebase: () => void;
}) {
  const stale = draft.baseRevision !== graph.framework.revision;
  const problems = draftProblems(graph, draft.entries);
  const entities = new Map(graph.entities.map(({ id, definition }) => [id, definition.label]));
  const draftLabels = new Map(draft.entries.flatMap(({ change }) =>
    change.record === "definition" && change.operation === "add" ? [[change.draftId, change.definition.label] as const] : []));
  return <section className={styles.pending} aria-labelledby="framework-draft-heading">
    <h3 id="framework-draft-heading">Framework draft</h3>
    <p>{draft.entries.length} {draft.entries.length === 1 ? "change" : "changes"} staged against revision {draft.baseRevision}.</p>
    {stale && <p role="status">The framework is now at revision {graph.framework.revision}. Review the changes before using the latest revision.</p>}
    <ul className={styles.draftEntries}>
      {draft.entries.map(({ id, label, change }) => <li key={id}>
        <details>
          <summary>{({ add: "Add", edit: "Edit", remove: "Remove" })[change.operation]} {label}</summary>
          {change.operation === "remove" ? <p>Omit this {change.record} and its framework links from the next revision.</p>
            : change.record === "claim" ? <>
              <p>{change.claim.scope}</p>
              <p>Status: {change.claim.status}</p>
              {change.claim.participants.length > 0 && <p>Participants: {change.claim.participants.map((participant) =>
                ("draftDefinitionId" in participant ? draftLabels.get(participant.draftDefinitionId) : entities.get(participant.entityId)) ?? "Unavailable definition").join(", ")}</p>}
              <p>Source: {change.claim.source}</p>
              <p>Rationale: {change.claim.rationale}</p>
            </> : <>
            <p>{change.definition.description}</p>
            {change.definition.scientificStatus && <p>Scientific status: {change.definition.scientificStatus.replaceAll("_", " ")}</p>}
            {change.definition.hypothesis && <p>Prediction: {change.definition.hypothesis.prediction}. Falsification criterion: {change.definition.hypothesis.falsificationCriterion}</p>}
            {change.definition.evidenceDetails && <p>Evidence scope: {change.definition.evidenceDetails.scope}. Limitations: {change.definition.evidenceDetails.limitations}</p>}
            {change.definition.evidenceRecord && <p>Evidence record: {change.definition.evidenceRecord.id}</p>}
            <p>Source: {change.definition.source}</p>
            <p>Rationale: {change.definition.rationale}</p>
          </>}
        </details>
        {problems.has(id) && <p className={styles.draftConflict}>{problems.get(id)}</p>}
        <button type="button" className={styles.textButton} aria-label={`Undo ${change.operation} of ${label}`}
          disabled={busy} onClick={() => onUndo(id)}>Undo change</button>
      </li>)}
    </ul>
    {stale && !problems.size && <button type="button" className={styles.secondaryButton} disabled={busy}
      onClick={onRebase}>Use revision {graph.framework.revision} as draft base</button>}
    {!stale && !problems.size && <form className={styles.editForm} onSubmit={onApply}>
      <fieldset disabled={busy}>
        <legend className={styles.visuallyHidden}>Apply framework draft</legend>
        <label>Framework source<input name="source" required maxLength={2000} /></label>
        <label>Framework rationale<textarea name="rationale" required maxLength={8000} rows={2} /></label>
        <label>Editor token<input name="credential" type="password" autoComplete="off" required={!hasCredential} /></label>
        <button type="submit" className={styles.primaryButton}>{busy ? "Applying…" : "Apply to framework"}</button>
      </fieldset>
    </form>}
  </section>;
}
