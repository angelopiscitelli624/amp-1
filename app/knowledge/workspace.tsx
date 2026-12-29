"use client";

import Link from "next/link";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Comparison } from "./comparison";
import { FrameworkDraftPanel, type FrameworkDraft, type DraftEntry, draftProblems } from "./framework-draft-panel";
import type { DefinitionChange, DraftParticipant } from "@/src/knowledge/framework-draft";
import { claimParticipantKinds } from "@/src/knowledge/ontology-types";
import { ApiError, type Graph, type RecordRef, type SavedRevision, loadGraph, membershipUpdate, selectedRevision, writeRecord } from "./graph-model";
import { GraphView, RecordList } from "./graph-view";
import { type EditFields, EditRecord, ProvenanceDetails, RecordDetails } from "./inspector";
import { ReleasePanel } from "./release-panel";
import type { InterventionReleaseDecision } from "@/src/knowledge/release-activation";
import { InferenceComparison } from "./inference-comparison";
import { domainPath, frameworkPath } from "./locations";
import styles from "./workspace.module.css";

type Framework = { slug: string; name: string };
type GraphResult = { key: string; graph?: Graph; error?: string };
type Pending = { frameworkId: string; saved: SavedRevision };
const storageKey = "amp-1:knowledge-pending-revision";
const draftsStorageKey = "amp-1:knowledge-definition-drafts";
const emptySelection: RecordRef = { type: "entity", id: "" };

function useGraph(domain: string, framework: string, revision: string, reload: number, enabled = true) {
  const key = `${domain}/${framework}/${revision}/${reload}`;
  const [result, setResult] = useState<GraphResult>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    loadGraph(domain, framework, revision, controller.signal).then(
      (graph) => { if (!controller.signal.aborted) setResult({ key, graph }); },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ key, error: error instanceof Error ? error.message : "The graph could not be loaded." });
        }
      },
    );
    return () => controller.abort();
  }, [domain, framework, revision, key, enabled]);
  return enabled && result?.key === key ? result : undefined;
}

function readPending(): Pending | undefined {
  try {
    const value = sessionStorage.getItem(storageKey);
    return value ? JSON.parse(value) as Pending : undefined;
  } catch {
    return undefined;
  }
}

function readDrafts(): Record<string, FrameworkDraft> {
  try {
    const stored = JSON.parse(sessionStorage.getItem(draftsStorageKey) ?? "{}") as Record<string, {
      baseRevision: number; entries: (DraftEntry | { id: string; label: string; change: DefinitionChange })[];
    }>;
    return Object.fromEntries(Object.entries(stored).map(([frameworkId, draft]) => [frameworkId, {
      ...draft, entries: draft.entries.map<DraftEntry>(({ id, label, change }) => "record" in change ? { id, label, change }
        : change.operation === "add" ? { id, label, change: { ...change, record: "definition", draftId: id } }
          : { id: `definition:${id}`, label, change: { ...change, record: "definition" } }),
    }]));
  } catch {
    return {};
  }
}

function RevisionPicker({
  label, latest, value, onChange,
}: { label: string; latest?: number; value: string; onChange: (value: string) => void }) {
  const [manual, setManual] = useState(false);
  const recent = Array.from({ length: Math.min(latest ?? 0, 24) }, (_, index) => String((latest ?? 0) - index));
  const choices = value && !recent.includes(value) ? [...recent, value] : recent;
  return (
    <div className={styles.revisionPicker}>
      <label>{label}
        <select value={manual ? "manual" : value} onChange={(event) => {
          const next = event.target.value;
          setManual(next === "manual");
          if (next !== "manual") onChange(next);
        }}>
          <option value="">Latest{latest ? ` · r${latest}` : ""}</option>
          {choices.map((number) => <option key={number} value={number}>Revision {number}</option>)}
          <option value="manual">Enter a revision…</option>
        </select>
      </label>
      {manual && <form className={styles.manualRevision} onSubmit={(event) => {
        event.preventDefault();
        onChange(String(new FormData(event.currentTarget).get("revision")));
        setManual(false);
      }}>
        <label>Revision number<input name="revision" type="number" required min="1" max="2147483647" step="1" /></label>
        <button type="submit" className={styles.secondaryButton}>Go</button>
      </form>}
    </div>
  );
}

export function KnowledgeWorkspace({
  domain, frameworks, initialFramework, initialRevision, initialView = "graph", initialEvidenceIds, acquisitionHistory, studyDecision,
}: { domain: string; frameworks: Framework[]; initialFramework: string; initialRevision: string;
  initialView?: "graph" | "releases" | "inference" | "history"; initialEvidenceIds?: string[]; acquisitionHistory?: ReactNode;
  studyDecision?: InterventionReleaseDecision }) {
  const [framework, setFramework] = useState(initialFramework);
  const [revision, setRevision] = useState(initialRevision);
  const [comparedFramework, setComparedFramework] = useState(initialFramework);
  const [comparedRevision, setComparedRevision] = useState("");
  const [reload, setReload] = useState(0);
  const [view, setView] = useState<"graph" | "records" | "compare" | "releases" | "inference" | "history">(initialView);
  const [selection, setSelection] = useState<RecordRef>();
  const [form, setForm] = useState<"edit" | "remove" | RecordRef["type"]>();
  const [editorToken, setEditorToken] = useState("");
  const [pending, setPending] = useState(readPending);
  const [drafts, setDrafts] = useState(readDrafts);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const inspector = useRef<HTMLElement>(null);

  const historyView = view === "history";
  const latest = useGraph(domain, framework, "", reload, !historyView);
  const historical = useGraph(domain, framework, revision, reload, !historyView && Boolean(revision));
  const shown = revision ? historical : latest;
  const graph = shown?.graph;
  const otherLatest = useGraph(domain, comparedFramework, "", reload, view === "compare" && comparedFramework !== framework);
  const otherHistory = useGraph(domain, comparedFramework, comparedRevision, reload, view === "compare" && Boolean(comparedRevision));
  const compareLatest = comparedFramework === framework ? latest : otherLatest;
  const comparison = comparedRevision ? otherHistory : compareLatest;
  const currentPending = pending && graph?.framework.id === pending.frameworkId ? pending : undefined;

  const selected = graph && selection && (selection.type === "entity"
    ? graph.entities.some(({ id }) => id === selection.id)
    : graph.claims.some(({ id }) => id === selection.id))
    ? selection
    : graph?.entities.length ? { type: "entity" as const, id: (graph.entities.find(({ kind }) => kind === "problem") ?? graph.entities[0]).id }
      : graph?.claims.length ? { type: "claim" as const, id: graph.claims[0].id } : emptySelection;
  const entity = selected.type === "entity" ? graph?.entities.find(({ id }) => id === selected.id) : undefined;
  const claim = selected.type === "claim" ? graph?.claims.find(({ id }) => id === selected.id) : undefined;
  const creating = form === "entity" || form === "claim" ? form : undefined;
  const recordType = (creating ?? selected.type) === "claim" ? "claim" : "definition";
  const canManage = !revision && !pending && (view === "graph" || view === "records");
  const draft = graph && drafts[graph.framework.id];
  const draftIsStale = draft && draft.baseRevision !== graph?.framework.revision;
  const selectedIsStaged = draft?.entries.some(({ id }) => id === `${recordType}:${selected.id}`);
  const canStage = canManage && !draftIsStale && !busy;
  const participantOptions: { id: string; label: string; reference: DraftParticipant }[] = [];
  const existingParticipants = new Set(graph?.claimEntities.filter(({ claimId }) => claimId === claim?.id).map(({ entityId }) => entityId));
  for (const entry of graph?.entities ?? []) {
    const role = claimParticipantKinds.find((kind) => kind === entry.kind);
    if (role && (!entry.sourceFramework || existingParticipants.has(entry.id))) {
      participantOptions.push({ id: entry.id, label: entry.definition.label, reference: { entityId: entry.id, role } });
    }
  }
  for (const { change } of draft?.entries ?? []) {
    if (change.record !== "definition" || change.operation !== "add" || !change.draftId) continue;
    const role = claimParticipantKinds.find((kind) => kind === change.entityKind);
    if (role) participantOptions.push({ id: `draft:${change.draftId}`, label: `${change.definition.label} (staged)`,
      reference: { draftDefinitionId: change.draftId, role } });
  }

  function openForm(value: typeof form) {
    setForm(value);
    setIssue("");
    if (value) inspector.current?.focus();
  }

  function remember(value: Pending | undefined) {
    setPending(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // The workspace can keep the pending revision in memory when storage is unavailable.
    }
  }

  function rememberDraft(frameworkId: string, value: FrameworkDraft | undefined) {
    const next = { ...drafts };
    if (value?.entries.length) next[frameworkId] = value;
    else delete next[frameworkId];
    setDrafts(next);
    try {
      sessionStorage.setItem(draftsStorageKey, JSON.stringify(next));
    } catch {
      // Drafts remain available in memory if storage is unavailable.
    }
  }

  function stageChange(entry: DraftEntry) {
    if (!graph || !canStage || draft?.entries.some(({ id }) => id === entry.id)) return;
    if (draft?.entries.length === 500) {
      setIssue("Apply or undo some changes before staging more than 500 changes.");
      return;
    }
    rememberDraft(graph.framework.id, { baseRevision: graph.framework.revision, entries: [...(draft?.entries ?? []), entry] });
    setNotice("");
    openForm(undefined);
  }

  function selectRecord(record: RecordRef) {
    if (writing.current) return;
    setSelection(record);
    setForm(undefined);
    setIssue("");
    if (window.matchMedia("(max-width: 850px)").matches) {
      inspector.current?.scrollIntoView({ block: "start" });
    }
  }

  function showComparison() {
    if (view !== "compare" && graph) {
      const current = graph.framework.revision;
      const other = frameworks.find(({ slug }) => slug !== framework);
      const latestRevision = latest?.graph?.framework.revision ?? current;
      if (current > 1 || latestRevision > current || !other) {
        setComparedFramework(framework);
        setComparedRevision(current > 1 ? String(current - 1) : "");
      } else {
        setComparedFramework(other.slug);
        setComparedRevision("");
      }
    }
    setView("compare");
  }

  async function runWrite(action: () => Promise<void>, conflict?: string) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setIssue("");
    setNotice("");
    try {
      await action();
    } catch (error) {
      setIssue(error instanceof ApiError && error.status === 409 && conflict
        ? conflict
        : error instanceof Error ? error.message : "The change could not be saved.");
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function stageRecord(fields: EditFields) {
    if (!graph || !canStage || (!creating && (form !== "edit" || (!entity && !claim) || entity?.sourceFramework || claim?.sourceFramework))) return;
    const { title, description, source, rationale } = fields;
    if (!title || !description || !source || !rationale) {
      setIssue(creating === "claim" || claim ? "Enter a proposition, scope, source, and rationale." : "Enter a label, description, source, and rationale.");
      return;
    }
    if (creating === "entity" || (!creating && entity)) {
      const { scientificStatus, evidenceRecord, evidenceDetails, hypothesis } = fields;
      if ((hypothesis && (!hypothesis.target || !hypothesis.prediction || !hypothesis.falsificationCriterion)) ||
        (evidenceDetails && (!evidenceDetails.scope || !evidenceDetails.limitations))) {
        setIssue("Complete the hypothesis or evidence details before staging the definition.");
        return;
      }
      const definition = { label: title, description, source, rationale, scientificStatus, evidenceRecord, evidenceDetails,
        hypothesis: hypothesis?.target ? { ...hypothesis, target: hypothesis.target } : undefined };
      if (creating && fields.entityKind) {
        const id = crypto.randomUUID();
        stageChange({ id, label: title, change: { record: "definition", operation: "add", draftId: id, entityKind: fields.entityKind, definition } });
      } else if (!creating && entity) {
        stageChange({ id: `definition:${entity.id}`, label: title, change: { record: "definition", operation: "edit", definition,
          target: { entityId: entity.id, definitionId: entity.definition.id, revision: entity.definition.revision } } });
      }
      return;
    }
    const content = { proposition: title, scope: description, source, rationale, status: fields.status,
      participants: participantOptions.filter(({ id }) => fields.participants.includes(id)).map(({ reference }) => reference) };
    if (creating) {
      stageChange({ id: crypto.randomUUID(), label: title, change: { record: "claim", operation: "add", claim: content } });
    } else if (claim) {
      stageChange({ id: `claim:${claim.id}`, label: title, change: { record: "claim", operation: "edit", claim: content,
        target: { claimId: claim.id, revision: claim.revision } } });
    }
  }

  function removeRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!graph || !canStage) return;
    if (entity) {
      stageChange({ id: `definition:${entity.id}`, label: entity.definition.label, change: { record: "definition", operation: "remove",
        target: { entityId: entity.id, definitionId: entity.definition.id, revision: entity.definition.revision } } });
    } else if (claim) {
      stageChange({ id: `claim:${claim.id}`, label: claim.proposition, change: { record: "claim", operation: "remove",
        target: { claimId: claim.id, revision: claim.revision } } });
    }
  }

  function applyDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!graph || !draft || !canStage || draftProblems(graph, draft.entries).size) return;
    const data = new FormData(event.currentTarget);
    const token = String(data.get("credential") ?? "").trim() || editorToken;
    void runWrite(async () => {
      try {
        const result = await writeRecord<{ revision: number }>("membership/apply-draft", token, {
          domain, framework, expectedRevision: draft.baseRevision, changes: draft.entries.map(({ change }) => change),
          source: String(data.get("source")).trim(), rationale: String(data.get("rationale")).trim(),
        });
        rememberDraft(graph.framework.id, undefined);
        setEditorToken(token);
        setReload((value) => value + 1);
        setNotice(`Applied to framework revision ${result.revision}.`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) setReload((value) => value + 1);
        throw error;
      }
    });
  }

  function applyPending(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentPending || revision) return;
    const token = String(new FormData(event.currentTarget).get("applyToken") ?? "").trim() || editorToken;
    void runWrite(async () => {
      const fresh = await loadGraph(domain, framework);
      const { saved } = currentPending;
      const current = selectedRevision(fresh, saved);
      let version = fresh.framework.revision;
      if (current !== saved.revision) {
        if (current !== saved.previous) {
          throw new Error("The framework now selects a different revision or removed this record. Your saved revision is preserved.");
        }
        const result = await writeRecord<{ revision: number }>("membership", token, membershipUpdate(fresh, saved));
        version = result.revision;
      }
      setEditorToken(token);
      setSelection({ type: saved.type, id: saved.id });
      remember(undefined);
      setReload((value) => value + 1);
      setNotice(`Applied to framework revision ${version}.`);
    }, "The framework changed during this update. Apply again to check the latest membership.");
  }

  return (
    <div className={styles.workspace}>
      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <Link href="/" className={styles.brand}><span className={styles.brandMark} aria-hidden="true"><i /><i /><i /></span>Cognition Architecture</Link>
          {historyView
            ? <Link href={frameworkPath(domain, framework, undefined, revision)} className={styles.domainLink}>Back to knowledge graph</Link>
            : <Link href={domainPath(domain)} className={styles.domainLink}>Domain overview <span aria-hidden="true">↗</span></Link>}
        </div>
      </header>
      <main className={styles.main}>
        <div className={styles.heading}>
          <p>Scientific knowledge</p>
          <h1>{historyView ? "Acquisition history" :
            graph?.domain.name ?? (domain === "housing-affordability" ? "Housing affordability" : "Knowledge workspace")}</h1>
          {!historyView && <span>Explore the claims and definitions behind each framework revision.</span>}
        </div>
        {historyView ? acquisitionHistory : <>
        <fieldset className={styles.controls} disabled={busy}>
          <legend className={styles.visuallyHidden}>Active framework</legend>
          <label>Framework
            <select value={framework} onChange={(event) => {
              setFramework(event.target.value); setRevision(""); openForm(undefined); setNotice("");
            }}>
              {frameworks.map(({ slug, name }) => <option key={slug} value={slug}>{name}</option>)}
            </select>
          </label>
          <RevisionPicker key={framework} label="Revision" latest={latest?.graph?.framework.revision} value={revision}
            onChange={(value) => { setRevision(value); openForm(undefined); setNotice(""); }} />
          <button type="button" className={styles.reloadButton} onClick={() => { openForm(undefined); setReload((value) => value + 1); }}>Reload</button>
          <button type="button" className={styles.compareButton} aria-pressed={view === "compare"}
            onClick={() => { openForm(undefined); if (view === "compare") setView("graph"); else showComparison(); }}>
            <span aria-hidden="true">⇄</span> {view === "compare" ? "Close comparison" : "Compare revisions"}
          </button>
          <button type="button" className={styles.secondaryButton} aria-pressed={view === "releases"}
            onClick={() => { openForm(undefined); setView(view === "releases" ? "graph" : "releases"); }}>
            Scientific releases
          </button>
          {domain === "housing-affordability" && <button type="button" className={styles.secondaryButton}
            aria-pressed={view === "inference"} onClick={() => {
              openForm(undefined); setView(view === "inference" ? "graph" : "inference");
            }}>Compare inference</button>}
          <Link href={frameworkPath(domain, framework, "history", revision)} className={styles.secondaryButton}>Acquisition history</Link>
        </fieldset>
        <div className={styles.messageRegion} aria-live="polite">
          {notice && <p className={styles.success}>{notice}</p>}
        </div>
        {shown?.error && <p className={styles.error} role="alert">{shown.error}</p>}
        {!shown && <p className={styles.feedback} role="status">Loading framework revision…</p>}
        {graph && (view === "inference" ? <InferenceComparison initialEvidenceIds={initialEvidenceIds} />
          : view === "releases" ? <ReleasePanel key={`${graph.framework.id}/${graph.framework.revision}`}
          graph={graph} busy={busy} editorToken={editorToken} onBusyChange={setBusy} onTokenChange={setEditorToken}
          decision={studyDecision?.frameworkId === graph.framework.id ? studyDecision : undefined} />
          : <div className={styles.workspaceGrid}>
          <section className={styles.graphPanel} aria-labelledby="graph-heading">
            <div className={styles.panelHeading}>
              <div><h2 id="graph-heading">{view === "compare" ? "Revision comparison" : "Knowledge graph"}</h2>
                <p>{graph.framework.name} · Revision {graph.framework.revision}</p>
              </div>
              {view !== "compare" && <div className={styles.viewSwitch} aria-label="Graph view">
                <button type="button" aria-pressed={view === "graph"} onClick={() => setView("graph")}>Graph</button>
                <button type="button" aria-pressed={view === "records"} onClick={() => setView("records")}>Records</button>
              </div>}
            </div>
            {view === "compare" ? <>
              <fieldset className={styles.compareControls}>
                <legend className={styles.visuallyHidden}>Comparison base</legend>
                <label>Compare against
                  <select value={comparedFramework} onChange={(event) => {
                    setComparedFramework(event.target.value); setComparedRevision("");
                  }}>
                    {frameworks.map(({ slug, name }) => <option key={slug} value={slug}>{name}</option>)}
                  </select>
                </label>
                <RevisionPicker key={comparedFramework} label="Base revision" latest={compareLatest?.graph?.framework.revision}
                  value={comparedRevision} onChange={setComparedRevision} />
              </fieldset>
              {comparison?.graph && <Comparison current={graph} compared={comparison.graph} />}
              {comparison?.error && <p className={styles.error} role="alert">{comparison.error}</p>}
              {!comparison && <p className={styles.feedback} role="status">Loading comparison…</p>}
            </> : <>
              {view === "graph" ? <GraphView graph={graph} selected={selected} onSelect={selectRecord} />
                : <RecordList graph={graph} selected={selected} onSelect={selectRecord} />}
              <div className={styles.graphFooter}>
                <span>{graph.entities.length} {graph.entities.length === 1 ? "entity" : "entities"} · {graph.claims.length} {graph.claims.length === 1 ? "claim" : "claims"}</span>
                {view === "graph" && <div><span className={styles.lineKey} /> Participant <span className={styles.lineKey} data-dashed /> Claim link</div>}
              </div>
            </>}
            <details className={styles.frameworkDetails}>
              <summary>Framework provenance</summary>
              <ProvenanceDetails provenance={graph.framework.provenance} />
            </details>
          </section>
          <aside className={styles.inspector} aria-labelledby="inspector-heading" ref={inspector} tabIndex={-1}>
            <div className={styles.inspectorHeading}>
              <h2 id="inspector-heading">{creating ? `Add ${recordType}` : form === "edit" ? `Edit ${recordType}`
                : form === "remove" ? `Remove ${recordType}` : "Inspector"}</h2>
            </div>
            {canManage && !form && <div className={styles.recordActions}>
              <button type="button" className={styles.editButton} disabled={!canStage} onClick={() => openForm("entity")}>Add definition</button>
              <button type="button" className={styles.editButton} disabled={!canStage} onClick={() => openForm("claim")}>Add claim</button>
              {(entity || claim) && !entity?.sourceFramework && !claim?.sourceFramework && <button type="button"
                className={styles.editButton} disabled={!canStage || selectedIsStaged}
                onClick={() => openForm("edit")}>Edit {recordType}</button>}
              {(entity || claim) && <button type="button" className={styles.editButton}
                disabled={!canStage || selectedIsStaged}
                onClick={() => openForm("remove")}>Remove {recordType}</button>}
            </div>}
            {issue && <p className={styles.error} role="alert">{issue}</p>}
            {pending && !currentPending && <div className={styles.pending}>
              <p>A revision is saved for another framework. Return to that framework to apply it.</p>
            </div>}
            {currentPending && <div className={styles.pending}>
              <p><strong>{currentPending.saved.type === "claim" ? "Claim" : "Definition"} revision {currentPending.saved.revision} saved.</strong></p>
              {revision ? <p>Switch to the latest framework revision to apply it.</p> : <form onSubmit={applyPending}>
                <p>Apply it to create a new framework revision.</p>
                {currentPending.saved.type === "entity" && currentPending.saved.scientificStatus === "retired" &&
                  <p>The retired definition will be included as a reference.</p>}
                {(!editorToken || issue) && <label>Editor token<input name="applyToken" type="password" autoComplete="off" required={!editorToken} /></label>}
                <button type="submit" className={styles.primaryButton} disabled={busy}>{busy ? "Applying…" : "Apply to framework"}</button>
              </form>}
              <button type="button" className={styles.textButton} disabled={busy}
                onClick={() => { remember(undefined); setIssue(""); setNotice("The record revision remains saved without a framework update."); }}>
                Dismiss saved revision
              </button>
            </div>}
            {draft && canManage && !form && <FrameworkDraftPanel draft={draft} graph={graph} busy={busy}
              hasCredential={Boolean(editorToken)} onApply={applyDraft}
              onUndo={(id) => {
                rememberDraft(graph.framework.id, { ...draft, entries: draft.entries.filter((entry) => entry.id !== id) });
                setIssue("");
              }} onRebase={() => {
                rememberDraft(graph.framework.id, { ...draft, baseRevision: graph.framework.revision });
                setIssue("");
              }} />}
            {revision && draft && <p className={styles.pending}>Switch to the latest framework revision to review the framework draft.</p>}
            {(creating || (form === "edit" && (entity || claim))) ? <EditRecord key={creating ?? selected.id} graph={graph}
              create={creating} entity={creating ? undefined : entity} claim={creating ? undefined : claim}
              busy={busy} participantOptions={participantOptions} onSave={stageRecord} onCancel={() => openForm(undefined)} />
              : form === "remove" ? <form className={styles.editForm} onSubmit={removeRecord}>
                <fieldset disabled={busy}>
                  <legend className={styles.visuallyHidden}>Remove {recordType} from the framework</legend>
                  <p>{entity?.definition.label ?? claim?.proposition}</p>
                  <p>Stage this {recordType} for removal from the next framework revision.</p>
                  <div className={styles.formActions}>
                    <button type="submit" className={styles.primaryButton}>Stage removal</button>
                    <button type="button" className={styles.secondaryButton} onClick={() => openForm(undefined)}>Cancel</button>
                  </div>
                </fieldset>
              </form> : <RecordDetails graph={graph} entity={entity} claim={claim} onSelect={selectRecord} />}
          </aside>
        </div>)}
        </>}
      </main>
    </div>
  );
}
