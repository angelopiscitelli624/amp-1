"use client";

import { ComparisonReportDetails } from "./comparison-report-details";

import { type FormEvent, useEffect, useState } from "react";
import { findGaussianMeasurement } from "@/src/knowledge/gaussian-observations";
import { hasMixedMeasurementChannels, mixedObservationSourceKeys, resolveMixedMeasurement } from "@/src/knowledge/mixed-measurements";
import { readModelPrior } from "@/src/knowledge/model-prior";
import type { ScientificRelease } from "@/src/knowledge/release-types";
import type { SavedMixedCompositionComparison } from "@/src/knowledge/saved-mixed-composition-comparison";
import { compareStructuralModels, openSavedMixedComparison, replaySavedMixedComparisonRun, replayStructuralComparison,
  savedMixedComparisons, structuralComparisonOptions, writeRecord } from "./graph-model";
import { ProvenanceDetails } from "./inspector";
import { ModelPriorFields } from "./model-prior-fields";
import styles from "./workspace.module.css";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });

export function StructuralComparisonPanel({ release, editorToken, onTokenChange }: {
  release: ScientificRelease; editorToken: string; onTokenChange: (token: string) => void;
}) {
  const { id, snapshot } = release;
  const composed = Boolean(snapshot.composition);
  const mixed = composed || hasMixedMeasurementChannels(snapshot);
  const [options, setOptions] = useState<Awaited<ReturnType<typeof structuralComparisonOptions>>>();
  const [secondReleaseId, setSecondReleaseId] = useState("");
  const [evidenceIds, setEvidenceIds] = useState<string[]>([]);
  const [completed, setCompleted] = useState<{ result: Awaited<ReturnType<typeof compareStructuralModels>>;
    query?: string; saved?: SavedMixedCompositionComparison }>();
  const [error, setError] = useState("");
  const [action, setAction] = useState<"compare" | "replay" | "save" | "open">();
  const [notice, setNotice] = useState("");
  const [saveId, setSaveId] = useState("");
  const [archive, setArchive] = useState<Awaited<ReturnType<typeof savedMixedComparisons>>["comparisons"]>([]);
  const [archiveError, setArchiveError] = useState("");
  const hasMixedEvidence = composed && Boolean(options?.evidence);
  useEffect(() => {
    const controller = new AbortController();
    structuralComparisonOptions(id, controller.signal).then(setOptions, (cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Comparison options could not be loaded.");
    });
    return () => controller.abort();
  }, [id]);

  useEffect(() => {
    if (!hasMixedEvidence) return;
    const controller = new AbortController();
    savedMixedComparisons(id, controller.signal).then(({ comparisons }) => {
      if (!controller.signal.aborted) setArchive((current) => {
        const loaded = new Set(comparisons.map(({ id }) => id));
        return [...current.filter(({ id }) => !loaded.has(id)), ...comparisons];
      });
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setArchiveError(cause instanceof Error ? cause.message : "Saved comparisons could not be loaded.");
    });
    return () => controller.abort();
  }, [id, hasMixedEvidence]);

  const partner = options?.releases.find((option) => option.id === secondReleaseId);
  const standaloneEvidence = (snapshot.structuralEvidence ?? []).map((record) => {
    const match = mixed ? resolveMixedMeasurement(snapshot.gaussianMeasurements ?? [], snapshot.ordinalMeasurements ?? [], record) : undefined;
    const gaussian = match?.kind === "gaussian" ? match.channel : mixed ? undefined : findGaussianMeasurement(snapshot, record);
    const category = match?.kind === "ordinal" ? match.channel.categories.find(({ code }) => code === record.observation.value) : undefined;
    return { record, ordinal: match?.kind === "ordinal", label: category?.label,
      contextual: Boolean(gaussian?.contextRowKey || (mixed && gaussian?.targetPopulation)), channelId: record.target.entityId };
  });
  const evidence = (composed ? options?.evidence ?? [] : standaloneEvidence).filter(({ record }) => partner?.evidenceIds.includes(record.id));
  const selected = evidence.filter(({ record }) => evidenceIds.includes(record.id));
  const selectedGaussian = selected.filter(({ ordinal }) => !ordinal);
  const ready = mixed ? selectedGaussian.length > 0 && selected.some(({ ordinal }) => ordinal) : evidenceIds.length > 0;
  const result = completed?.result;

  function conflicts(option: (typeof evidence)[number]) {
    const { record, ordinal, contextual, channelId } = option;
    if (composed) {
      const sourceKeys = mixedObservationSourceKeys(record);
      if (selected.some((other) => other.ordinal !== ordinal &&
        mixedObservationSourceKeys(other.record).some((key) => sourceKeys.includes(key)))) return true;
    }
    return !ordinal && selectedGaussian.some((other) => (!composed || other.record.domainId === record.domainId) &&
      (other.channelId === channelId || (!contextual && !other.contextual && other.record.observation.rowKey !== record.observation.rowKey)));
  }

  function clearComparison() {
    setCompleted(undefined);
    setError("");
    setNotice("");
    setSaveId("");
  }

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!partner || !ready || action) return;
    const fields = new FormData(event.currentTarget);
    const query = new URLSearchParams({ numeratorReleaseId: id, denominatorReleaseId: partner.id });
    evidenceIds.forEach((evidenceId) => query.append("evidenceId", evidenceId));
    const probability = String(fields.get("numeratorModelPrior") ?? "");
    const rationale = String(fields.get("modelPriorRationale") ?? "").trim();
    if (probability) query.set("numeratorModelPrior", probability);
    if (rationale) query.set("modelPriorRationale", rationale);
    clearComparison();
    try {
      readModelPrior(query);
      setAction("compare");
      setCompleted({ result: await compareStructuralModels(query), query: query.toString() });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The structural model comparison failed.");
    } finally {
      setAction(undefined);
    }
  }

  async function replay() {
    if (!completed || action) return;
    setAction("replay");
    setError("");
    setNotice("");
    try {
      if (completed.saved) {
        const { matches } = await replaySavedMixedComparisonRun(completed.saved.id);
        if (!matches) {
          setError("Replay differs from the saved comparison.");
          return;
        }
        setNotice("Replay matches the saved comparison.");
      } else {
        const result = await replayStructuralComparison(completed.result.inputs);
        setCompleted({ ...completed, result });
        setNotice("Comparison replayed from its recorded inputs.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The recorded comparison could not be replayed.");
    } finally {
      setAction(undefined);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!completed || completed.saved || !saveId || action) return;
    const fields = new FormData(event.currentTarget);
    const token = String(fields.get("credential") ?? "").trim() || editorToken;
    setAction("save");
    setError("");
    setNotice("");
    try {
      const saved = await writeRecord<SavedMixedCompositionComparison>("mixed-composition-comparisons", token, {
        id: saveId, inputs: completed.result.inputs, title: fields.get("title"), source: fields.get("source"), rationale: fields.get("rationale"),
      });
      onTokenChange(token);
      setArchive((records) => [saved, ...records.filter(({ id }) => id !== saved.id)]);
      setCompleted({ result: saved.snapshot, saved });
      setSaveId("");
      setNotice("Comparison saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The comparison could not be saved.");
    } finally {
      setAction(undefined);
    }
  }

  async function openSaved(id: string) {
    if (action) return;
    setAction("open");
    setError("");
    setNotice("");
    try {
      const saved = await openSavedMixedComparison(id);
      setSaveId("");
      setCompleted({ result: saved.snapshot, saved });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The saved comparison could not be opened.");
    } finally {
      setAction(undefined);
    }
  }

  if (composed && ((!options && !error) || (options && !options.evidence))) return null;

  return <section className={styles.compilerPanel} aria-labelledby="structural-comparison-heading">
    <div className={styles.panelHeading}><h2 id="structural-comparison-heading">
      {composed ? "Compare composed releases" : "Compare structural models"}
    </h2></div>
    <div className={styles.inferenceBody}>
      {!options && !error && <p role="status">Loading comparable releases…</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {archiveError && <p role="alert" className={styles.error}>{archiveError}</p>}
      {options?.releases.length === 0 && <p>{composed ?
        "No other composed release shares compatible pinned Gaussian and ordinal observations." :
        "No other structural release shares pinned observations with matching measurement calibrations."}</p>}
      {options && options.releases.length > 0 && <form onSubmit={compare} className={styles.editForm}>
        <fieldset disabled={Boolean(action)}>
          <legend className={styles.visuallyHidden}>Comparison inputs</legend>
          <label>Second release
            <select value={secondReleaseId} onChange={(event) => {
              setSecondReleaseId(event.target.value);
              setEvidenceIds([]);
              clearComparison();
            }}>
              <option value="">Select a release</option>
              {options.releases.map(({ id, frameworkName, title, version }) =>
                <option key={id} value={id}>{frameworkName} · Release {version} · {title}</option>)}
            </select>
          </label>
          {partner && <fieldset className={styles.binaryEvidence}>
            <legend>Compatible dataset evidence</legend>
            <p>{composed ? "Select at least one Gaussian observation and one ordinal response. Within each constituent, select Gaussian observations for one geographic row, plus any context observations." :
              mixed ? "Select at least one Gaussian observation and one ordinal response. Select Gaussian observations for one geographic row, plus any context observations." :
              "Select one observation per measure for the same geographic row, plus any context observations."}</p>
            {evidence.map((option) => {
              const { record: { id, dataset, transformation, observation }, contextual, label } = option;
              const checked = evidenceIds.includes(id);
              return <label key={id}>
                <input type="checkbox" checked={checked}
                  disabled={!checked && (evidenceIds.length >= 64 || conflicts(option))}
                  onChange={(event) => {
                    setEvidenceIds(event.target.checked ? [...evidenceIds, id] : evidenceIds.filter((value) => value !== id));
                    clearComparison();
                  }} />
                <span>{transformation.label} · {observation.rowKey} · {label ?? `${number.format(observation.value)} ${observation.unit}`}
                  <small>{dataset.sourceRelease}{contextual ? " · Context" : ""}</small>
                </span>
              </label>;
            })}
          </fieldset>}
          <ModelPriorFields onProbabilityChange={clearComparison} onRationaleChange={clearComparison} />
          <div className={styles.formActions}>
            <button type="submit" className={styles.primaryButton} disabled={!partner || !ready || Boolean(action)}>
              {action === "compare" ? "Comparing…" : "Run comparison"}
            </button>
          </div>
        </fieldset>
      </form>}
      {archive.length > 0 && <section aria-labelledby="saved-comparisons-heading">
        <h3 id="saved-comparisons-heading">Saved comparisons</h3>
        <ul className={styles.connections}>{archive.map(({ id, title, createdAt }) => <li key={id}>
          <button type="button" disabled={Boolean(action)} onClick={() => void openSaved(id)}>
            <strong>{title}</strong><span>{new Date(createdAt).toLocaleString()}</span>
          </button>
        </li>)}</ul>
      </section>}
      {completed && result && <section className={styles.modelComparison} aria-labelledby="structural-comparison-result">
        <h3 id="structural-comparison-result">{completed.saved?.title ?? "Model support after evidence"}</h3>
        {completed.saved && <details className={styles.frameworkDetails}>
          <summary>Save provenance</summary>
          <ProvenanceDetails provenance={completed.saved.provenance} />
        </details>}
        <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Structural model support">
          <table>
            <thead><tr><th scope="col">Release</th><th scope="col">Model prior</th>
              <th scope="col">{mixed ? "Log mixed evidence score" : "Log evidence density"}</th>
              <th scope="col">Model support</th></tr></thead>
            <tbody>{(["numerator", "denominator"] as const).map((side) => <tr key={result[side].release.id}>
              <th scope="row">{result[side].release.title}</th>
              <td>{percent.format(result.comparison.modelPriors[side])}</td>
              <td>{number.format(result[side].evidenceScore.value)}</td>
              <td>{percent.format(result.comparison.modelPosteriors[side])}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {result.comparison.modelPriorRationale && <p>Model prior rationale · {result.comparison.modelPriorRationale}</p>}
        <p>{completed.saved ? "Bayes factor for the first listed release relative to the second" :
          "Bayes factor for the opened release relative to the second release"}{" "}
          <strong>{result.comparison.bayesFactor === null ? "Outside numeric range" : number.format(result.comparison.bayesFactor)}</strong>.
        </p>
        <ComparisonReportDetails context={result.inputs.metricContext}
          scope={{ evidence: result.numerator.evidence.map(({ id, kind, target, dataset, observation }) => ({
            id, kind, target, dataset, rowKey: observation.rowKey, unit: observation.unit, coverage: observation.coverage,
          })) }}
          limit="Model support is conditional on the selected evidence and recorded priors. Predictive validation requires separate observations."
          uncertainty={[{ report: result.uncertaintyReport, href: completed.saved
            ? `/api/knowledge/mixed-composition-comparisons?id=${completed.saved.id}`
            : `/api/knowledge/inference/structural-model-comparison?${completed.query}` }]} />
        {completed.saved ? <a href={`/api/knowledge/mixed-composition-comparisons?id=${completed.saved.id}`}>Saved comparison JSON</a> :
          <a href={`/api/knowledge/inference/structural-model-comparison?${completed.query}`}>Pinned comparison JSON</a>}
        {composed && <>
          <details className={styles.frameworkDetails}>
            <summary>Recorded comparison inputs</summary>
            <code className={styles.comparisonInputs}>{JSON.stringify(result.inputs, null, 2)}</code>
          </details>
          <div className={styles.formActions}>
            <button type="button" className={styles.secondaryButton} disabled={Boolean(action)} onClick={() => void replay()}>
              {action === "replay" ? "Replaying…" : "Replay comparison"}
            </button>
            {!completed.saved && !saveId && <button type="button" className={styles.secondaryButton} disabled={Boolean(action)}
              onClick={() => { setSaveId(crypto.randomUUID()); setError(""); setNotice(""); }}>Save comparison</button>}
          </div>
          {saveId && <form className={styles.editForm} method="post" onSubmit={save}>
            <fieldset disabled={Boolean(action)}>
              <legend>Save comparison</legend>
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
          {notice && <p className={styles.success} role="status">{notice}</p>}
        </>}
      </section>}
    </div>
  </section>;
}
