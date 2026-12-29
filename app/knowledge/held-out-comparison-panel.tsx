"use client";

import { type FormEvent, useEffect, useState } from "react";
import type { HeldOutPlan } from "@/src/knowledge/held-out-comparison";
import { releasePin, type ScientificRelease } from "@/src/knowledge/release-types";
import type { SavedHeldOutComparison } from "@/src/knowledge/saved-held-out-comparison";
import {
  heldOutComparisonOptions, openSavedHeldOutComparison, replayHeldOutComparison, replaySavedHeldOutComparisonRun,
  runHeldOutComparison, savedHeldOutComparisons, writeRecord,
} from "./graph-model";
import { HoldoutResults, type HoldoutResultDetails } from "./held-out-results";
import styles from "./workspace.module.css";

type Options = Awaited<ReturnType<typeof heldOutComparisonOptions>>;
type Partner = Options["releases"][number];
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });

function EvidenceChoices({ legend, name, evidence }: { legend: string; name: string; evidence: Partner["holdout"] }) {
  return <fieldset className={styles.binaryEvidence}>
    <legend>{legend}</legend>
    {evidence.length ? evidence.map(({ id, label, rowKey, value, unit, period }) => <label key={id}>
      <input name={name} type="checkbox" value={id} />
      <span>{label} · {rowKey} · {number.format(value)} {unit}
        {period && <small>{period.start} to {period.end}</small>}
      </span>
    </label>) : <p>No observations match this cutoff.</p>}
  </fieldset>;
}

function HoldoutRun({ release, partner, training, conditioning, busy, scoring, onCompare, onEdit, onError }: {
  release: ScientificRelease; partner: Partner; training: Options["training"]; conditioning: Options["conditioning"]; busy: boolean; scoring: boolean;
  onCompare: (plan: HeldOutPlan) => void; onEdit: () => void; onError: (message: string) => void;
}) {
  const composed = release.snapshot.composition?.version === 5;
  const poisson = composed || Boolean(release.snapshot.poissonModel);
  const [cutoff, setCutoff] = useState("");
  const [validation, setValidation] = useState("single");
  const holdout = poisson || !cutoff ? partner.holdout : partner.holdout.filter(({ period }) => period && period.start > cutoff);
  const trainingAtCutoff = (records: Options["training"]) =>
    cutoff ? records.filter(({ period }) => period && period.end <= cutoff) : records;

  function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const holdoutEvidenceIds = poisson ? holdout.map(({ id }) => id) : fields.getAll("holdout").map(String);
    const numeratorTraining = fields.getAll("numeratorTraining").map(String);
    const denominatorTraining = fields.getAll("denominatorTraining").map(String);
    const gaussianConditioning = fields.getAll("gaussianConditioning").map(String);
    if (!holdoutEvidenceIds.length || (!poisson && (!numeratorTraining.length || !denominatorTraining.length))) {
      onError("Select holdout observations and training evidence for both releases.");
      return;
    }
    onCompare({
      forecastCutoff: cutoff,
      holdoutEvidenceIds,
      ...(validation !== "single" && { validation: {
        kind: "grouped-geography",
        ...(validation === "sampling" && { samplingRationale: String(fields.get("samplingRationale") ?? "") }),
      } }),
      numerator: { release: releasePin(release), availabilityRationale: String(fields.get("numeratorRationale") ?? ""),
        ...(!poisson && { trainingEvidenceIds: numeratorTraining }),
        ...(gaussianConditioning.length > 0 && { gaussianConditioningEvidenceIds: gaussianConditioning }) },
      denominator: { release: releasePin(partner), availabilityRationale: String(fields.get("denominatorRationale") ?? ""),
        ...(!poisson && { trainingEvidenceIds: denominatorTraining }) },
    });
  }

  return (
    <form className={styles.editForm} onSubmit={compare} onChange={onEdit}>
      <fieldset disabled={busy}>
        <legend className={styles.visuallyHidden}>Matched holdout protocol</legend>
        <label>Forecast cutoff<input type="date" value={cutoff} onChange={(event) => setCutoff(event.target.value)} required /></label>
        {composed ? <p>Held-out count for {holdout[0].rowKey} against the intercept-only Poisson baseline.</p>
          : poisson ? <p>{holdout.length} holdout outcomes in the shared release order. Both releases supply their own frozen training assignments.</p> : <>
          <EvidenceChoices legend="Holdout outcomes" name="holdout" evidence={holdout} />
          <div className={styles.binaryAssumptions}>
            <EvidenceChoices legend="First release training evidence" name="numeratorTraining" evidence={trainingAtCutoff(training)} />
            <EvidenceChoices legend="Second release training evidence" name="denominatorTraining" evidence={trainingAtCutoff(partner.training ?? [])} />
          </div>
        </>}
        {composed && <EvidenceChoices legend="Gaussian conditioning evidence (optional)" name="gaussianConditioning"
          evidence={(conditioning ?? []).filter(({ period, collectionEnd }) =>
            collectionEnd && (!cutoff || (period && period.end <= cutoff && collectionEnd <= cutoff)))} />}
        <p>State what data, predictors, parameters, and preprocessing were available at the cutoff and how they were kept independent of the holdout outcomes.</p>
        <div className={styles.binaryAssumptions}>
          <label>First release availability rationale<textarea name="numeratorRationale" rows={2} maxLength={2000} required /></label>
          <label>Second release availability rationale<textarea name="denominatorRationale" rows={2} maxLength={2000} required /></label>
        </div>
        {!composed && <label>Validation design
          <select value={validation} onChange={(event) => setValidation(event.target.value)}>
            <option value="single">Single matched holdout</option>
            <option value="grouped">Group by geography</option>
            <option value="sampling">Group by geography and estimate sampling uncertainty</option>
          </select>
        </label>}
        {validation === "sampling" && <>
          <p>Explain why the geographic groups can be treated as independent draws from the same evaluation population, conditional on the frozen fits and common reporting periods.</p>
          <label>Grouped sampling rationale<textarea name="samplingRationale" rows={2} maxLength={2000} required /></label>
        </>}
        <div className={styles.formActions}>
          <button type="submit" className={styles.primaryButton}>{scoring ? "Scoring…" : "Run holdout comparison"}</button>
        </div>
      </fieldset>
    </form>
  );
}

export function HeldOutComparisonPanel({ release, editorToken, onTokenChange }: {
  release: ScientificRelease; editorToken: string; onTokenChange: (token: string) => void;
}) {
  const [options, setOptions] = useState<Options>();
  const [partnerId, setPartnerId] = useState("");
  const [optionsError, setOptionsError] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [completed, setCompleted] = useState<HoldoutResultDetails>();
  const [action, setAction] = useState<"run" | "replay" | "save" | "open">();
  const [saveId, setSaveId] = useState("");
  const [archive, setArchive] = useState<Awaited<ReturnType<typeof savedHeldOutComparisons>>["comparisons"]>([]);
  useEffect(() => {
    const controller = new AbortController();
    heldOutComparisonOptions(release.id, controller.signal).then((options) => {
      if (!controller.signal.aborted) setOptions(options);
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setOptionsError(cause instanceof Error ? cause.message : "Holdout comparison options could not be loaded.");
    });
    return () => controller.abort();
  }, [release.id]);
  useEffect(() => {
    const controller = new AbortController();
    savedHeldOutComparisons(release.id, controller.signal).then(({ comparisons }) => {
      if (!controller.signal.aborted) setArchive((current) => {
        const loaded = new Set(comparisons.map(({ id }) => id));
        return [...current.filter(({ id }) => !loaded.has(id)), ...comparisons];
      });
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setArchiveError(cause instanceof Error ? cause.message : "Saved holdout comparisons could not be loaded.");
    });
    return () => controller.abort();
  }, [release.id]);
  const partner = options?.releases.find(({ id }) => id === partnerId);

  function clearComparison() {
    setCompleted(undefined);
    setError("");
    setNotice("");
    setSaveId("");
  }

  async function run(next: NonNullable<typeof action>, execute: () => Promise<void>) {
    if (action) return;
    setAction(next);
    setError("");
    setNotice("");
    try {
      await execute();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The holdout comparison request failed.");
    } finally {
      setAction(undefined);
    }
  }

  function compare(plan: HeldOutPlan) {
    if (!partner) return;
    clearComparison();
    void run("run", async () => {
      setCompleted({ result: await runHeldOutComparison(plan), first: release.title, second: partner.title });
    });
  }

  function replay() {
    if (!completed) return;
    void run("replay", async () => {
      if (completed.saved) {
        const { matches } = await replaySavedHeldOutComparisonRun(completed.saved.id);
        if (!matches) throw new Error("Replay differs from the saved holdout comparison.");
        setNotice("Replay matches the saved holdout comparison.");
      } else {
        setCompleted({ ...completed, result: await replayHeldOutComparison(completed.result.inputs) });
        setNotice("Comparison replayed from its recorded inputs.");
      }
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!completed || completed.saved || !saveId) return;
    const fields = new FormData(event.currentTarget);
    const token = String(fields.get("credential") ?? "").trim() || editorToken;
    void run("save", async () => {
      const saved = await writeRecord<SavedHeldOutComparison>("held-out-comparisons", token, {
        id: saveId, inputs: completed.result.inputs, title: fields.get("title"), source: fields.get("source"), rationale: fields.get("rationale"),
      });
      onTokenChange(token);
      setArchive((records) => [saved, ...records.filter(({ id }) => id !== saved.id)]);
      setCompleted({ ...completed, result: saved.snapshot, saved });
      setSaveId("");
      setNotice("Holdout comparison saved.");
    });
  }

  function open(id: string) {
    void run("open", async () => {
      const { releaseTitles, ...saved } = await openSavedHeldOutComparison(id);
      setPartnerId("");
      setSaveId("");
      setCompleted({ result: saved.snapshot, first: releaseTitles.numerator, second: releaseTitles.denominator, saved });
    });
  }

  return <section className={styles.compilerPanel} aria-labelledby="holdout-comparison-heading">
    <div className={styles.panelHeading}><h2 id="holdout-comparison-heading">Matched holdout comparison</h2></div>
    <div className={styles.inferenceBody}>
      {optionsError && <p role="alert" className={styles.error}>{optionsError}</p>}
      {archiveError && <p role="alert" className={styles.error}>{archiveError}</p>}
      {!options && !optionsError && <p role="status">Loading releases with shared holdout evidence…</p>}
      {options?.releases.length === 0 && <p>No other release shares compatible holdout evidence.</p>}
      {options && options.releases.length > 0 && <div className={styles.editForm}>
        <label>Second release
          <select value={partnerId} disabled={Boolean(action)} onChange={(event) => { setPartnerId(event.target.value); clearComparison(); }}>
            <option value="">Select a release</option>
            {options.releases.map(({ id, frameworkName, version, title }) =>
              <option key={id} value={id}>{frameworkName} · Release {version} · {title}</option>)}
          </select>
        </label>
      </div>}
      {partner && options && <HoldoutRun key={partner.id} release={release} partner={partner} training={options.training} conditioning={options.conditioning}
        busy={Boolean(action)} scoring={action === "run"} onCompare={compare} onEdit={clearComparison} onError={setError} />}
      {archive.length > 0 && <section aria-labelledby="saved-holdout-heading">
        <h3 id="saved-holdout-heading">Saved holdout comparisons</h3>
        <ul className={styles.connections}>{archive.map(({ id, title, createdAt }) => <li key={id}>
          <button type="button" aria-pressed={completed?.saved?.id === id} disabled={Boolean(action)} onClick={() => open(id)}>
            <strong>{title}</strong><small>{new Date(createdAt).toLocaleString()}</small>
          </button>
        </li>)}</ul>
      </section>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {completed && <>
        <HoldoutResults {...completed} />
        <div className={styles.formActions}>
          <button type="button" className={styles.secondaryButton} disabled={Boolean(action)} onClick={replay}>
            {action === "replay" ? "Replaying…" : "Replay holdout comparison"}
          </button>
          {!completed.saved && !saveId && <button type="button" className={styles.secondaryButton} disabled={Boolean(action)}
            onClick={() => { setSaveId(crypto.randomUUID()); setError(""); setNotice(""); }}>Save holdout comparison</button>}
        </div>
        {saveId && <form className={styles.editForm} method="post" onSubmit={save}>
          <fieldset disabled={Boolean(action)}>
            <legend>Save holdout comparison</legend>
            <label>Comparison title<input name="title" maxLength={200} required /></label>
            <label>Source<input name="source" maxLength={2000} required /></label>
            <label>Rationale<textarea name="rationale" maxLength={8000} rows={3} required /></label>
            {(!editorToken || error) && <label>Editor token<input name="credential" type="password" autoComplete="off" required={!editorToken} /></label>}
            <div className={styles.formActions}>
              <button type="submit" className={styles.primaryButton}>{action === "save" ? "Saving…" : "Save comparison"}</button>
              <button type="button" className={styles.secondaryButton} onClick={() => { setSaveId(""); setError(""); }}>Cancel</button>
            </div>
          </fieldset>
        </form>}
      </>}
      {notice && <p role="status" className={styles.success}>{notice}</p>}
    </div>
  </section>;
}
