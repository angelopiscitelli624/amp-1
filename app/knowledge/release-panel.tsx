import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { CompositionDiagnostic } from "@/src/knowledge/composition-diagnostics";
import { findGaussianMeasurement } from "@/src/knowledge/gaussian-observations";
import type { ActiveRelease, InterventionReleaseDecision, ReleaseActivation, ReleaseDecision, ReleaseListing } from "@/src/knowledge/release-activation";
import type { ReleaseSummary, ReleaseValidation, ScientificRelease } from "@/src/knowledge/release-types";
import { housingToyKind } from "@/src/knowledge/inference-types";
import type { GaussianPoissonManifest } from "@/src/knowledge/model-composition-types";
import { BinaryModelEditor, binaryReleaseInput, type FactorDraft } from "./binary-model-editor";
import { BinaryRunPanel, type ReviewComparisonPins } from "./binary-run-panel";
import { CompilerPanel } from "./compiler-panel";
import { CompositionDiagnosticAlert } from "./composition-diagnostic";
import { CompositionDraftPanel } from "./composition-draft-panel";
import { GaussianPoissonEditor } from "./gaussian-poisson-editor";
import {
  ApiError, type Graph, type RecordRef, checkBinaryRelease, checkGaussianPoissonRelease, checkRelease, checkStructuralRelease,
  openRelease, releaseHistory, writeRecord,
} from "./graph-model";
import { GraphView } from "./graph-view";
import { HeldOutComparisonPanel } from "./held-out-comparison-panel";
import { ProvenanceDetails, RecordDetails } from "./inspector";
import { InferencePanel } from "./inference-panel";
import { frameworkPath, interventionStudyPath } from "./locations";
import { StructuralComparisonPanel } from "./structural-comparison-panel";
import styles from "./workspace.module.css";

const appliedDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function supportingRunPath(historyPath: string, decision: ActiveRelease) {
  if (decision.researchReviewId) return `/research?review=${encodeURIComponent(decision.researchReviewId)}`;
  if (decision.interventionStudyId) return interventionStudyPath({ studyId: decision.interventionStudyId });
  if (decision.decisionEvidenceId) return `${historyPath}&finalEvidenceId=${decision.decisionEvidenceId}`;
}

function ActiveReleaseHistory({ activations, releases, activeId, historyPath, busy, onBusyChange, onRestore, onReload }: {
  activations: ReleaseActivation[]; releases: ReleaseSummary[]; activeId?: string; historyPath: string;
  busy: boolean; onBusyChange: (busy: boolean) => void; onRestore: (listing: ReleaseListing) => void; onReload: () => void;
}) {
  const releasesById = new Map(releases.map((release) => [release.id, release]));
  const [target, setTarget] = useState<{ entry: ReleaseActivation; expectedActivationId: string }>();
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selected = target && releasesById.get(target.entry.releaseId);

  async function restore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || !selected || busy) return;
    const fields = new FormData(event.currentTarget);
    setRestoring(true);
    onBusyChange(true);
    setError("");
    try {
      const listing = await writeRecord<ReleaseListing>("releases/restore", String(fields.get("credential") ?? "").trim(), {
        fromActivationId: target.entry.id,
        expectedActivationId: target.expectedActivationId,
        source: fields.get("source"),
        rationale: fields.get("rationale"),
      });
      onRestore(listing);
      setNotice(`Release ${selected.version} restored.`);
      setTarget(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The release could not be restored.");
      if (cause instanceof ApiError && cause.status === 409) {
        setTarget(undefined);
        onReload();
      }
    } finally {
      setRestoring(false);
      onBusyChange(false);
    }
  }

  return <section className={styles.graphPanel} aria-labelledby="active-release-history-heading">
    <div className={styles.panelHeading}><h2 id="active-release-history-heading">Active release history</h2></div>
    <div className={styles.inferenceBody}>
      {notice && <p className={styles.success} role="status">{notice}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {selected && <form className={styles.editForm} method="post" onSubmit={restore}>
        <fieldset className={styles.factorDraft} disabled={busy}>
          <legend>Restore Release {selected.version} · {selected.title}</legend>
          <label>Restoration rationale<textarea name="rationale" rows={3} maxLength={8000} required /></label>
          <label>Restoration source<input name="source" maxLength={2000} required /></label>
          <label>Editor token<input name="credential" type="password" autoComplete="off" required /></label>
          <div className={styles.formActions}>
            <button type="submit" className={styles.primaryButton}>{restoring ? "Restoring…" : "Restore as active"}</button>
            <button type="button" className={styles.secondaryButton} onClick={() => { setTarget(undefined); setError(""); }}>Cancel</button>
          </div>
        </fieldset>
      </form>}
      {activations.length ? <div className={`${styles.inferenceTable} ${styles.historyTable}`} tabIndex={0}
        role="region" aria-label="Release history entries">
        <table aria-labelledby="active-release-history-heading">
          <thead><tr>
            <th scope="col">Action</th>
            <th scope="col">Selected release</th>
            <th scope="col">Applied by</th>
            <th scope="col">Applied on</th>
            <th scope="col">Supporting run</th>
            <th scope="col">Restore</th>
          </tr></thead>
          <tbody>{activations.map((entry) => {
            const release = releasesById.get(entry.releaseId)!;
            return <tr key={entry.id}>
              <th scope="row">{entry.restoration ? "Restored release" : entry.decision === "adopt-successor" ? "Adopt successor" : "Retain parent"}</th>
              <td>Release {release.version} · {release.title}</td>
              <td>{entry.appliedBy}</td>
              <td><time dateTime={entry.appliedAt}>{appliedDate.format(new Date(entry.appliedAt))}</time></td>
              <td>
                <Link href={supportingRunPath(historyPath, entry)!}>View supporting run</Link>
                {entry.restoration && <details className={styles.reviewProvenance}>
                  <summary>Restoration rationale</summary>
                  <p className={styles.reviewText}>{entry.restoration.rationale}</p>
                  <p>{entry.restoration.source}</p>
                </details>}
              </td>
              <td>{entry.releaseId !== activeId && <button type="button" className={styles.secondaryButton} disabled={busy}
                onClick={() => {
                  setTarget({ entry, expectedActivationId: activations[0].id });
                  setError("");
                  setNotice("");
                }}>Restore release</button>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <p>No release decisions have been applied.</p>}
    </div>
  </section>;
}

function ReleasedSnapshot({ release, activeId, editorToken, onTokenChange, reviewPins }: {
  release: ScientificRelease; editorToken: string; onTokenChange: (token: string) => void;
  activeId?: string;
  reviewPins?: ReviewComparisonPins;
}) {
  const { snapshot } = release;
  const supportsHoldout = Boolean(snapshot.composition?.version === 5 || snapshot.poissonModel || (snapshot.structuralModel && snapshot.structuralEvidence?.length &&
    (snapshot.gaussianMeasurement || snapshot.gaussianMeasurements?.length) &&
    !snapshot.ordinalMeasurement && !snapshot.ordinalMeasurements));
  const [selection, select] = useState<RecordRef>(() => ({
    type: "entity", id: snapshot.entities.find(({ kind }) => kind === "problem")?.id ?? "",
  }));
  const snapshotInspector = useRef<HTMLElement>(null);
  function inspectSource(record: RecordRef) {
    select(record);
    snapshotInspector.current?.focus();
  }
  return (
    <section className={styles.releasedSnapshot} aria-labelledby="released-snapshot-heading">
      <div className={styles.panelHeading}>
        <div>
          <h2 id="released-snapshot-heading">Release {release.version} · {release.title}</h2>
          <p>{snapshot.framework.name} · Framework revision {release.frameworkRevision}</p>
        </div>
        <a className={styles.secondaryButton} href={`/api/knowledge/releases/${release.id}`} target="_blank" rel="noreferrer">Snapshot JSON ↗</a>
      </div>
      <div className={styles.releaseSnapshotMeta}>
        <span className={styles.typeChip}>Immutable snapshot</span>
        <span>Validation rules v{release.validation.rulesVersion}</span>
        {snapshot.structuralModel && <a href={`/api/knowledge/structural-models/${snapshot.structuralModel.id}?revision=${snapshot.structuralModel.revision}`}
          target="_blank" rel="noreferrer">Structural model revision {snapshot.structuralModel.revision} ↗</a>}
        {supportsHoldout && <a href="#holdout-comparison-heading">Compare holdout predictions</a>}
        {snapshot.binaryFactorGraph && snapshot.entities.some(({ kind }) => kind === "intervention") && <>
          <Link prefetch={false} href={interventionStudyPath({ domain: snapshot.domain.slug, framework: snapshot.framework.slug })}>Intervention studies</Link>
          {release.id !== activeId && <Link href={interventionStudyPath({ releaseId: release.id })}>Start a study with Release {release.version}</Link>}
        </>}
        {release.previousReleaseId && <a href={`/api/knowledge/releases/${release.previousReleaseId}`} target="_blank" rel="noreferrer">Predecessor JSON ↗</a>}
      </div>
      <details className={styles.frameworkDetails}>
        <summary>Publication provenance and fingerprint</summary>
        <ProvenanceDetails provenance={{ ...release.provenance, createdAt: release.publishedAt }} />
        <p className={styles.hash}>Release ID <code>{release.id}</code></p>
        <p className={styles.hash}>SHA-256 <code>{release.snapshotSha256}</code></p>
      </details>
      <div className={styles.workspaceGrid}>
        <GraphView graph={snapshot} selected={selection} onSelect={select} />
        <aside ref={snapshotInspector} tabIndex={-1} className={styles.inspector} aria-label="Snapshot inspector">
          <RecordDetails graph={snapshot}
            entity={selection.type === "entity" ? snapshot.entities.find(({ id }) => id === selection.id) : undefined}
            claim={selection.type === "claim" ? snapshot.claims.find(({ id }) => id === selection.id) : undefined}
            onSelect={select} />
        </aside>
      </div>
      <CompilerPanel releaseId={release.id} structural={Boolean(snapshot.structuralModel)}
        composed={Boolean(snapshot.composition)} gaussianPoisson={snapshot.composition?.version === 5}
        poisson={Boolean(snapshot.poissonModel)} onInspect={inspectSource} />
      {snapshot.structuralEvidence && <section className={styles.inferenceBody} aria-label="Pinned dataset evidence">
        <h3>Pinned dataset evidence</h3>
        <ul>
          {snapshot.structuralEvidence.map((record) => {
            const { id, dataset, observation, transformation } = record;
            const query = new URLSearchParams({ domain: dataset.domain, slug: dataset.slug, version: String(dataset.version) });
            const canCondition = findGaussianMeasurement(snapshot, record);
            return <li key={id}>
              <a href={`/api/knowledge/dataset-evidence/${id}`}>{transformation.label} · {observation.rowKey}</a>
              {" "}· {observation.value.toFixed(2)}% · <a href={`/api/knowledge/datasets?${query}`}>Dataset v{dataset.version}</a>
              {canCondition && <>{ " · " }
                <a href={`/api/knowledge/releases/${release.id}/inference?evidenceId=${id}`}>Condition on this observation</a>
              </>}
            </li>;
          })}
        </ul>
      </section>}
      {((snapshot.composition && snapshot.composition.version !== 5) || (snapshot.structuralModel && Boolean(snapshot.structuralEvidence?.length) &&
        Boolean(snapshot.gaussianMeasurement || snapshot.gaussianMeasurements?.length))) &&
        <StructuralComparisonPanel key={release.id} release={release} editorToken={editorToken} onTokenChange={onTokenChange} />}
      {supportsHoldout && <HeldOutComparisonPanel release={release} editorToken={editorToken} onTokenChange={onTokenChange} />}
      {(snapshot.binaryFactorGraph || snapshot.measurement) && <BinaryRunPanel release={release} editorToken={editorToken}
        onTokenChange={onTokenChange} reviewPins={reviewPins}
        historyPath={frameworkPath(snapshot.domain.slug, snapshot.framework.slug, "history", String(snapshot.framework.revision))} />}
      {housingToyKind(release) && <InferencePanel releaseId={release.id} onInspect={inspectSource} />}
    </section>
  );
}

export type SuccessorAuthoring = ReviewComparisonPins & {
  finalEvidenceId: string;
  title: string;
  change: string;
  initialFactors: FactorDraft[];
  published?: ScientificRelease;
};

export function ReleasePanel({
  graph, editorToken, busy, onBusyChange, onTokenChange, successor, decision,
}: {
  graph: Graph;
  editorToken: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onTokenChange: (token: string) => void;
  successor?: SuccessorAuthoring;
  decision?: ReleaseDecision | InterventionReleaseDecision;
}) {
  const [history, setHistory] = useState<ReleaseSummary[]>();
  const [active, setActive] = useState<ActiveRelease | null>();
  const [activations, setActivations] = useState<ReleaseActivation[]>([]);
  const [decisionApplied, setDecisionApplied] = useState(decision?.applied ?? false);
  const [validation, setValidation] = useState<ReleaseValidation>();
  const [binaryDraft, setBinaryDraft] = useState(successor?.initialFactors);
  const [structuralDraft, setStructuralDraft] = useState<{ id: string; revision: string; evidenceIds: string }>();
  const [compositionEnabled, setCompositionEnabled] = useState(false);
  const [composition, setComposition] = useState<GaussianPoissonManifest>();
  const [factorCount, setFactorCount] = useState<number>();
  const [equationCount, setEquationCount] = useState<number>();
  const [evidenceCount, setEvidenceCount] = useState<number>();
  const [selectedRelease, setOpened] = useState(successor?.published);
  const [defaultRelease, setDefaultRelease] = useState<ScientificRelease>();
  const [defaultError, setDefaultError] = useState("");
  const [successorId, setSuccessorId] = useState(successor?.published?.id);
  const [action, setAction] = useState<"validate" | "publish" | "open" | "apply">();
  const [issue, setIssue] = useState("");
  const [compatibilityDiagnostic, setCompatibilityDiagnostic] = useState<CompositionDiagnostic>();
  const [historyError, setHistoryError] = useState("");
  const [notice, setNotice] = useState("");
  const [activationError, setActivationError] = useState("");
  const [activationNotice, setActivationNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [publishingError, setPublishingError] = useState(false);
  const domain = graph.domain.slug;
  const framework = graph.framework.slug;
  const defaultReleaseId = !successor && !selectedRelease ? active?.releaseId : undefined;
  const opened = selectedRelease ?? (defaultRelease?.id === defaultReleaseId ? defaultRelease : undefined);

  useEffect(() => {
    const controller = new AbortController();
    releaseHistory(domain, framework, controller.signal).then(
      ({ releases, active, activations }) => {
        if (!controller.signal.aborted) {
          setHistory(releases);
          setActive(active);
          setActivations(activations);
          setHistoryError("");
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setHistoryError(error instanceof Error ? error.message : "Release history could not be loaded.");
        }
      },
    );
    return () => controller.abort();
  }, [domain, framework, reload]);

  useEffect(() => {
    if (!defaultReleaseId) return;
    const controller = new AbortController();
    openRelease(defaultReleaseId, controller.signal).then(
      (release) => {
        if (!controller.signal.aborted) { setDefaultRelease(release); setDefaultError(""); }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setDefaultError(error instanceof Error ? error.message : "The active release could not be opened.");
        }
      },
    );
    return () => controller.abort();
  }, [defaultReleaseId, reload]);

  async function run(next: typeof action, operation: () => Promise<void>) {
    if (busy) return;
    setAction(next);
    onBusyChange(true);
    setIssue("");
    setCompatibilityDiagnostic(undefined);
    setNotice("");
    try {
      await operation();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "The release request could not be completed.");
      if (error instanceof ApiError) setCompatibilityDiagnostic(error.compatibilityDiagnostic);
      if (next === "publish") {
        setPublishingError(true);
        setReload((value) => value + 1);
      }
    } finally {
      setAction(undefined);
      onBusyChange(false);
    }
  }

  function changeBinaryDraft(draft: FactorDraft[] | undefined) {
    setBinaryDraft(draft);
    setValidation(undefined);
    setFactorCount(undefined);
    setIssue("");
  }

  function changeStructuralDraft(draft: typeof structuralDraft) {
    setStructuralDraft(draft);
    setValidation(undefined);
    setEquationCount(undefined);
    setEvidenceCount(undefined);
    setIssue("");
  }

  function changeComposition(manifest?: GaussianPoissonManifest) {
    setComposition(manifest);
    setValidation(undefined);
    setIssue("");
    setCompatibilityDiagnostic(undefined);
  }

  const structuralPin = structuralDraft && { id: structuralDraft.id.trim(), revision: Number(structuralDraft.revision) };
  const structuralEvidenceIds = structuralDraft?.evidenceIds.split(/[\s,]+/).filter(Boolean) ?? [];

  function validate() {
    setValidation(undefined);
    setFactorCount(undefined);
    void run("validate", async () => {
      if (composition) {
        const result = await checkGaussianPoissonRelease(graph, composition);
        setValidation(result.validation);
      } else if (binaryDraft) {
        const result = await checkBinaryRelease(graph, binaryReleaseInput(graph, binaryDraft));
        setValidation(result.validation);
        setFactorCount(result.factorCount);
      } else if (structuralPin) {
        const result = await checkStructuralRelease(graph, structuralPin, structuralEvidenceIds);
        setValidation(result.validation);
        setEquationCount(result.equationCount);
        setEvidenceCount(result.evidenceCount);
      } else {
        setValidation((await checkRelease(graph)).validation);
      }
    });
  }

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const token = String(data.get("credential") ?? "").trim() || editorToken;
    void run("publish", async () => {
      const release = await writeRecord<ScientificRelease>(successor ? "releases/successor" : "releases", token, {
        ...(successor ? { finalEvidenceId: successor.finalEvidenceId } : { domain, framework, revision: graph.framework.revision }),
        title: String(data.get("title")).trim(), source: String(data.get("source")).trim(),
        rationale: String(data.get("rationale")).trim(),
        ...(binaryDraft ? { binaryFactorGraph: binaryReleaseInput(graph, binaryDraft) } : {}),
        ...(structuralPin ? { structuralModel: structuralPin, structuralEvidenceIds } : {}),
        ...(composition ? { composition } : {}),
      });
      onTokenChange(token);
      setPublishingError(false);
      setHistory((items) => [release, ...(items ?? []).filter(({ id }) => id !== release.id)]);
      setOpened(release);
      if (successor) setSuccessorId(release.id);
      setNotice(`Scientific release ${release.version} published.`);
      setReload((value) => value + 1);
    });
  }

  async function applyDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!decision || decisionApplied || busy || active === undefined) return;
    const token = String(new FormData(event.currentTarget).get("activationCredential") ?? "").trim();
    setAction("apply");
    onBusyChange(true);
    setActivationError("");
    try {
      const pin = "interventionStudyId" in decision
        ? { interventionStudyId: decision.interventionStudyId } : { decisionEvidenceId: decision.decisionEvidenceId };
      const result = await writeRecord<Awaited<ReturnType<typeof releaseHistory>>>("releases/activate", token, {
        ...pin, source: "Saved successor decision", rationale: decision.rationale,
      });
      setHistory(result.releases);
      setActive(result.active);
      setActivations(result.activations);
      setDecisionApplied(true);
      const applied = "interventionStudyId" in pin
        ? result.active?.interventionStudyId === pin.interventionStudyId
        : result.active?.decisionEvidenceId === pin.decisionEvidenceId;
      setActivationNotice(applied
        ? "Decision applied." : "This decision was already applied. A later decision sets the active release.");
    } catch (error) {
      setActivationError(error instanceof Error ? error.message : "The release decision could not be applied.");
    } finally {
      setAction(undefined);
      onBusyChange(false);
    }
  }

  const latest = history?.[0];
  const published = history?.find(({ frameworkRevision }) => frameworkRevision === graph.framework.revision);
  const older = Boolean(latest && graph.framework.revision < latest.frameworkRevision);
  const canAuthor = successor ? !successorId : Boolean(history && !published && !older);
  const activeRelease = history?.find(({ id }) => id === active?.releaseId);
  const decisionRelease = history?.find(({ id }) => id === decision?.releaseId);
  const historyPath = frameworkPath(domain, framework, "history");
  const appliedDecisionPath = active && supportingRunPath(historyPath, active);

  return (
    <div className={styles.releaseWorkspace}>
      <div className={styles.workspaceGrid}>
        <section className={styles.graphPanel} aria-labelledby="publish-heading">
          <div className={styles.panelHeading}>
            <div><h2 id="publish-heading">{successor ? "Publish a successor release" : "Publish a scientific release"}</h2>
              <p>{graph.framework.name} · {successor ? "Parent framework revision" : "Framework revision"} {graph.framework.revision}</p></div>
          </div>
          <div className={styles.releaseBody}>
            {successor ? <p className={styles.reviewText}>{successor.change}</p> :
              <p className={styles.muted}>Validate this framework revision and any included model before publishing an immutable snapshot.</p>}
            {canAuthor && <>
              {!successor && <label className={styles.binaryToggle}>
                <input type="checkbox" checked={Boolean(binaryDraft)} disabled={busy || compositionEnabled || Boolean(structuralDraft)}
                  onChange={(event) => changeBinaryDraft(event.target.checked ? [] : undefined)} />
                Include a binary model
              </label>}
              {binaryDraft && <BinaryModelEditor graph={graph} factors={binaryDraft} onChange={changeBinaryDraft}
                editorToken={editorToken} onTokenChange={onTokenChange} busy={busy} />}
              {!successor && <label className={styles.binaryToggle}>
                <input type="checkbox" checked={Boolean(structuralDraft)} disabled={busy || compositionEnabled || Boolean(binaryDraft)}
                  onChange={(event) => changeStructuralDraft(event.target.checked ? { id: "", revision: "", evidenceIds: "" } : undefined)} />
                Include a linear-Gaussian structural model
              </label>}
              {structuralDraft && <fieldset className={styles.editForm} disabled={busy}>
                <label>Structural model ID<input value={structuralDraft.id}
                  onChange={(event) => changeStructuralDraft({ ...structuralDraft, id: event.target.value })} /></label>
                <label>Structural model revision<input type="number" min="1" step="1" value={structuralDraft.revision}
                  onChange={(event) => changeStructuralDraft({ ...structuralDraft, revision: event.target.value })} /></label>
                <label>Dataset evidence IDs <small>Optional. Separate IDs with commas or line breaks.</small>
                  <textarea rows={2} value={structuralDraft.evidenceIds}
                    onChange={(event) => changeStructuralDraft({ ...structuralDraft, evidenceIds: event.target.value })} />
                </label>
              </fieldset>}
              {!successor && <label className={styles.binaryToggle}>
                <input type="checkbox" checked={compositionEnabled} disabled={busy || Boolean(binaryDraft || structuralDraft)}
                  onChange={(event) => { setCompositionEnabled(event.target.checked); changeComposition(); }} />
                Include a Gaussian-to-Poisson composition
              </label>}
              {compositionEnabled && <GaussianPoissonEditor busy={busy} onChange={changeComposition} />}
            </>}
            {(!successor || canAuthor) && <button type="button" className={styles.secondaryButton}
              disabled={busy || (compositionEnabled && (!composition || !canAuthor))} onClick={validate}>
              {action === "validate" ? "Validating…" :
                compositionEnabled ? "Validate composition" : binaryDraft ? "Validate binary model" :
                  structuralDraft ? "Validate structural model" : "Validate revision"}
            </button>}
            {validation && (!successor || canAuthor) && (validation.valid
              ? <p className={styles.success} role="status">Validation passed · {validation.counts.entities}
                {" "}{validation.counts.entities === 1 ? "entity" : "entities"}, {validation.counts.claims}
                {" "}{validation.counts.claims === 1 ? "claim" : "claims"}, {validation.counts.relationships}
                {" "}{validation.counts.relationships === 1 ? "relationship" : "relationships"}.
                {factorCount !== undefined && ` Binary model validated with ${factorCount} executable ${factorCount === 1 ? "factor" : "factors"}.`}
                {equationCount !== undefined && ` Structural model validated with ${equationCount} ${equationCount === 1 ? "equation" : "equations"}.`}
                {evidenceCount !== undefined && ` ${evidenceCount} dataset evidence ${evidenceCount === 1 ? "record" : "records"} selected.`}
                {compositionEnabled && " Same-period Gaussian-to-Poisson composition validated."}</p>
              : <div className={styles.error} role="alert"><strong>Validation failed</strong>
                <ul>{validation.issues.map((message) => <li key={message}>{message}</li>)}</ul>
              </div>)}
            {!successor && published && <p className={styles.feedback}>This framework revision is published as release {published.version}.</p>}
            {!successor && older && !published && <p className={styles.feedback}>Choose a revision newer than the latest published composition.</p>}
            {successorId && !notice && <p className={styles.feedback}>This review has a published successor release.</p>}
            {issue && <CompositionDiagnosticAlert message={issue} diagnostic={compatibilityDiagnostic} />}
            {notice && <p className={styles.success} role="status">{notice}</p>}
            {validation?.valid && canAuthor && <form method="post" className={styles.editForm} onSubmit={publish}>
              <fieldset disabled={busy}>
                <legend className={styles.visuallyHidden}>Release details</legend>
                <label>Release title<input name="title" required maxLength={250} defaultValue={successor?.title} /></label>
                <label>Source<input name="source" required maxLength={2000} /></label>
                <label>Rationale<textarea name="rationale" required maxLength={8000} rows={3} /></label>
                {(!editorToken || publishingError) &&
                  <label>Editor token<input name="credential" type="password" autoComplete="off" required={!editorToken} /></label>}
                <div><button type="submit" className={styles.primaryButton}>{action === "publish" ? "Publishing…" : "Publish release"}</button></div>
              </fieldset>
            </form>}
          </div>
        </section>
        <section className={styles.inspector} aria-labelledby="release-history-heading">
          <div className={styles.inspectorHeading}><h2 id="release-history-heading">Published releases</h2>
            {historyError && <button type="button" className={styles.editButton} disabled={busy}
              onClick={() => setReload((value) => value + 1)}>Retry</button>}</div>
          {historyError && <p className={styles.error} role="alert">{historyError}</p>}
          {!history && !historyError && <p className={styles.muted} role="status">Loading releases…</p>}
          {history?.length === 0 && <p className={styles.muted}>This framework has no published releases.</p>}
          {activeRelease && <div className={styles.feedback} role="status">
            <strong>Active release</strong>
            <p>Release {activeRelease.version} · {activeRelease.title}</p>
            {appliedDecisionPath && <Link className={styles.acquisitionLink}
              href={appliedDecisionPath}>View applied decision</Link>}
          </div>}
          {decision && decisionRelease && <section className={styles.releaseBody} aria-labelledby="release-decision-heading">
            <h3 id="release-decision-heading">{decision.decision === "adopt-successor" ? "Adopt successor"
              : "interventionStudyId" in decision ? "Retain pinned parent" : "Retain parent"}</h3>
            <p>Release {decisionRelease.version} · {decisionRelease.title}</p>
            <p className={styles.reviewText}>{decision.rationale}</p>
            {activationError && <p className={styles.error} role="alert">{activationError}</p>}
            {decisionApplied ? <p className={styles.success} role="status">{activationNotice || "Decision applied."}</p> :
              <form method="post" onSubmit={applyDecision} className={styles.editForm}>
                <fieldset disabled={busy || active === undefined}>
                  <legend className={styles.visuallyHidden}>Apply saved release decision</legend>
                  <label>Editor token<input name="activationCredential" type="password" autoComplete="off" required /></label>
                  <div><button type="submit" className={styles.primaryButton}>{action === "apply" ? "Applying…" : "Apply saved decision"}</button></div>
                </fieldset>
              </form>}
          </section>}
          <ul className={styles.connections}>
            {history?.map((release) => (
              <li key={release.id}>
                <button type="button" aria-pressed={release.id === opened?.id} disabled={busy}
                  onClick={() => void run("open", async () => setOpened(await openRelease(release.id)))}>
                  <span>Release {release.version} · {release.title}</span>
                  <small>Framework revision {release.frameworkRevision}{release.id === active?.releaseId ? " · Active" : ""}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
      {!successor && <CompositionDraftPanel />}
      {history && <ActiveReleaseHistory activations={activations} releases={history} activeId={active?.releaseId}
        historyPath={historyPath} busy={busy} onBusyChange={onBusyChange} onReload={() => setReload((value) => value + 1)}
        onRestore={(listing) => {
          setHistory(listing.releases);
          setActive(listing.active);
          setActivations(listing.activations);
          if (!successor) setOpened(undefined);
        }} />}
      {defaultReleaseId && !opened && (defaultError
        ? <p className={styles.error} role="alert">{defaultError}</p>
        : <p className={styles.feedback} role="status">Opening active release…</p>)}
      {opened && <ReleasedSnapshot key={opened.id} release={opened} activeId={active?.releaseId} editorToken={editorToken} onTokenChange={onTokenChange}
        reviewPins={opened.id === successorId ? successor : undefined} />}
    </div>
  );
}
