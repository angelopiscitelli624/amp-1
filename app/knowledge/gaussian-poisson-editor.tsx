import { useEffect, useRef, useState } from "react";
import { equationVariableKey } from "@/src/knowledge/linear-gaussian";
import type { GaussianPoissonManifest } from "@/src/knowledge/model-composition-types";
import { releasePin, type ScientificRelease } from "@/src/knowledge/release-types";
import type { ObservationCoverage } from "@/src/knowledge/variable-contract";
import { openRelease } from "./graph-model";
import styles from "./workspace.module.css";

type Draft = {
  source?: ScientificRelease;
  target?: ScientificRelease;
  equation: string;
  outcome: string;
  correspondence: string;
  assumptions: string;
};

function sourceEquations(release?: ScientificRelease) {
  const spec = release?.snapshot.structuralModel?.specification;
  if (spec?.kind !== "linear-gaussian" || !spec.timeIndexed || spec.populationIndexed) return [];
  return spec.equations.flatMap((equation) => equation.referencePeriod && equation.contract ? [{
    key: equationVariableKey(equation, spec), entityId: equation.variable.entityId,
    coverage: { ...equation.contract, referencePeriod: equation.referencePeriod }, unit: equation.contract.unit,
  }] : []);
}

function targetRows(release?: ScientificRelease) {
  const spec = release?.snapshot.poissonModel;
  return spec?.covariate ? spec.rows.filter(({ role, covariate }) => role === "holdout" && covariate) : [];
}

function label(release: ScientificRelease | undefined, entityId: string) {
  return release?.snapshot.entities.find(({ id }) => id === entityId)?.definition.label ?? entityId;
}

function coverageLabel(release: ScientificRelease | undefined, { referencePeriod, population, geography, temporalResolution }: ObservationCoverage) {
  return `${referencePeriod.start} to ${referencePeriod.end} · ${geography.namespace}/${geography.code} · ${temporalResolution} · ${label(release, population.entityId)} r${population.revision}`;
}

function manifestFrom({ source, target, equation, outcome, correspondence, assumptions }: Draft): GaussianPoissonManifest | undefined {
  const selected = sourceEquations(source).find(({ key }) => key === equation);
  const covariate = target?.snapshot.poissonModel?.covariate;
  if (!source || !target || !selected || !covariate || !targetRows(target).some(({ count }) => count.id === outcome) ||
      !correspondence.trim() || !assumptions.trim()) return;
  return {
    version: 5, prediction: "full-gaussian-extrapolation-v1", dependence: "conditionally-independent",
    source: { release: releasePin(source), entityId: selected.entityId, referencePeriod: selected.coverage.referencePeriod },
    target: { release: releasePin(target), role: "covariate", entityId: covariate.target.entityId, countEvidenceId: outcome },
    mapping: { kind: "identity", unit: selected.unit, semanticCorrespondence: correspondence.trim() },
    assumptions: assumptions.trim(),
  };
}

function ConstituentPicker({ heading, release, onSelect }: {
  heading: string; release?: ScientificRelease; onSelect: (release?: ScientificRelease) => void;
}) {
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function load() {
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setBusy(true);
    try {
      const selected = await openRelease(id.trim(), controller.signal);
      if (!controller.signal.aborted) onSelect(selected);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "The release could not be loaded.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const validId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id.trim());
  return <fieldset disabled={busy}>
    <legend>{heading}</legend>
    <label>{heading} ID<input value={id} onChange={(event) => {
      setId(event.target.value);
      if (release) onSelect(undefined);
      setError("");
    }} /></label>
    <div><button type="button" className={styles.secondaryButton} disabled={!validId || Boolean(release)} onClick={load}>
      {busy ? "Loading…" : `Load ${heading}`}
    </button></div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {release && <details className={styles.frameworkDetails}>
      <summary>{release.snapshot.domain.name} · Release {release.version} · {release.title}</summary>
      <p className={styles.hash}>SHA-256 <code>{release.snapshotSha256}</code></p>
    </details>}
  </fieldset>;
}

export function GaussianPoissonEditor({ busy, onChange }: {
  busy: boolean; onChange: (manifest?: GaussianPoissonManifest) => void;
}) {
  const [draft, setDraft] = useState<Draft>({ equation: "", outcome: "", correspondence: "", assumptions: "" });
  const latestDraft = useRef(draft);
  const equations = sourceEquations(draft.source);
  const rows = targetRows(draft.target);
  const covariate = draft.target?.snapshot.poissonModel?.covariate;
  const selected = equations.find(({ key }) => key === draft.equation);
  const selectedCoverage = rows.find(({ count }) => count.id === draft.outcome)?.covariate?.observation.coverage;

  function update(patch: Partial<Draft>) {
    const next = { ...latestDraft.current, ...patch };
    latestDraft.current = next;
    setDraft(next);
    onChange(manifestFrom(next));
  }

  return <fieldset className={styles.editForm} disabled={busy}>
    <legend>Gaussian-to-Poisson composition · version 5</legend>
    <p>Use the release IDs from the constituents’ publication details. Select a Gaussian output and a held-out Poisson count with the same reference period and scope.</p>
    <ConstituentPicker heading="Gaussian source release" release={draft.source} onSelect={(source) => update({ source, equation: "" })} />
    {draft.source && (equations.length ? <label>Gaussian output
      <select value={draft.equation} onChange={(event) => update({ equation: event.target.value })}>
        <option value="">Select an indexed output</option>
        {equations.map(({ key, entityId, coverage, unit }) => <option key={key} value={key}>
          {label(draft.source, entityId)} · {coverage.referencePeriod.start} to {coverage.referencePeriod.end} · {unit}
        </option>)}
      </select>
    </label> : <p role="status">Select a linear-Gaussian release with time indexing and without population indexing.</p>)}
    {selected && <p>Gaussian output scope · {coverageLabel(draft.source, selected.coverage)}</p>}
    <ConstituentPicker heading="Poisson target release" release={draft.target} onSelect={(target) => update({ target, outcome: "" })} />
    {draft.target && (rows.length && covariate ? <>
      <p>Released covariate · {label(draft.target, covariate.target.entityId)} · {covariate.unit}</p>
      <label>Held-out count row
        <select value={draft.outcome} onChange={(event) => update({ outcome: event.target.value })}>
          <option value="">Select a holdout row</option>
          {rows.map(({ count }) => <option key={count.id} value={count.id}>
            {count.observation.rowKey} · {count.observation.value} {count.observation.unit}
          </option>)}
        </select>
      </label>
    </> : <p role="status">Select a Poisson release with a covariate and pinned holdout rows.</p>)}
    {selectedCoverage && <p>Covariate scope · {coverageLabel(draft.target, selectedCoverage)}</p>}
    <label>Semantic correspondence
      <small>Explain why the two definitions measure the same quantity. The identity mapping requires the same unit.</small>
      <textarea value={draft.correspondence} maxLength={8000} rows={2} onChange={(event) => update({ correspondence: event.target.value })} />
    </label>
    <label>Prediction assumptions
      <small>Explain the conditional independence of the source state and fitted coefficients, and the use of the log link across the Gaussian tails.</small>
      <textarea value={draft.assumptions} maxLength={8000} rows={3} onChange={(event) => update({ assumptions: event.target.value })} />
    </label>
  </fieldset>;
}
