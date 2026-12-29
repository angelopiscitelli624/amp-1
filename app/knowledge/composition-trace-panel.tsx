import { useState } from "react";
import type { compilePublishedComposition } from "@/src/knowledge/releases";
import { structuralVariableKey } from "@/src/knowledge/linear-gaussian";
import { resolveMixedMeasurement } from "@/src/knowledge/mixed-measurements";
import { replayCompositionTrace } from "./graph-model";
import styles from "./workspace.module.css";

type Model = Awaited<ReturnType<typeof compilePublishedComposition>>["model"];
type Replay = Awaited<ReturnType<typeof replayCompositionTrace>>;
type ReplayDiagnostic = Parameters<typeof replayCompositionTrace>[3];
type Diagnostic = Exclude<ReplayDiagnostic, "mixed-composition-observation-omission-v1">;
type FixedAffineTrace = Extract<Replay["trace"], { kind: "affine-gaussian" | "indexed-affine-gaussian" }>;
type CalibratedTrace = Extract<Replay["trace"], { kind: "calibrated-affine-gaussian" }>;
type MixedTrace = Extract<Replay["trace"], { kind: "mixed-composition-conditioning" }>;
type MixedOmission = Extract<Replay["trace"], { kind: "mixed-composition-observation-omission" }>;
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8, signDisplay: "exceptZero" });
const releaseHref = (id: string) => `/api/knowledge/releases/${id}`;

function ScopeMappingDetails({ compatibility }: {
  compatibility: NonNullable<FixedAffineTrace["equations"][number]["mapping"]>["compatibility"];
}) {
  if (!("sourceScope" in compatibility)) return null;
  const { sourceScope, targetScope, geographyMapping, temporalMapping } = compatibility;
  return <>
    <p>Source scope {sourceScope.geography.namespace}/{sourceScope.geography.code} · {sourceScope.temporalResolution}</p>
    <p>Target scope {targetScope.geography.namespace}/{targetScope.geography.code} · {targetScope.temporalResolution}</p>
    {geographyMapping && <p>Geographic mapping · {geographyMapping.rationale} <strong>Source</strong> {geographyMapping.source}</p>}
    {temporalMapping && <p>Temporal mapping · {temporalMapping.rationale} <strong>Source</strong> {temporalMapping.source}</p>}
  </>;
}

function FixedAffineDetails({ trace, labels }: { trace: FixedAffineTrace; labels: Map<string, string> }) {
  const { outcome } = trace;
  return <>
    <p role="status">Prior mean {number.format(outcome.prior.mean)} · Conditioned mean {number.format(outcome.posterior.mean)}
      {" · "}Mean change {number.format(outcome.change.mean)}</p>
    <p>Prior variance {number.format(outcome.prior.variance)} · Conditioned variance {number.format(outcome.posterior.variance)}
      {" · "}Variance change {number.format(outcome.change.variance)}</p>
    <h5>Equations feeding the selected outcome</h5>
    <ul>{trace.equations.map(({ variableId, equation, source, mapping, covarianceWithOutcome }) => <li key={variableId}>
      <strong>{labels.get(variableId)}</strong>
      <p><a href={releaseHref(source.releaseId)}>Constituent equation</a> <code>{source.snapshotPointer}</code></p>
      <p>Intercept {number.format(equation.intercept)} · Residual variance {number.format(equation.noiseVariance)}</p>
      {equation.parents.length > 0 && <ul>{equation.parents.map((parent) => {
        const key = trace.kind === "indexed-affine-gaussian" ? structuralVariableKey(parent) : parent.entityId;
        return <li key={key}>{labels.get(key)} · Coefficient {number.format(parent.coefficient)}</li>;
      })}</ul>}
      {mapping && <>
        <p>{mapping.compatibility.semanticCorrespondence} {mapping.compatibility.interpretation}</p>
        <p>{trace.kind === "indexed-affine-gaussian" ? "Same-period affine mapping" : "Affine mapping"}{" "}
          {mapping.sourceLocation && <a href={releaseHref(mapping.sourceLocation.releaseId)}><code>{mapping.sourceLocation.snapshotPointer}</code></a>}
          {" · "}Prior variance {number.format(mapping.priorVariance.total)}
          {" · "}Propagated source {number.format(mapping.priorVariance.propagated)}
          {" · "}Mapping residual {number.format(mapping.priorVariance.residual)}</p>
        <ScopeMappingDetails compatibility={mapping.compatibility} />
      </>}
      {variableId !== outcome.variableId && <p>Covariance with outcome · Prior {number.format(covarianceWithOutcome.prior)}
        {" · "}Conditioned {number.format(covarianceWithOutcome.posterior)}</p>}
    </li>)}</ul>
    <p>The changes compare the prior with the joint conditioned on all selected evidence.</p>
  </>;
}

function CalibrationDetails({ calibration, mapping }: Pick<CalibratedTrace, "calibration" | "mapping">) {
  const fmt = number.format;
  return <>
    <p><a href={`/api/knowledge/mapping-calibrations/${calibration.id}?version=${calibration.version}`}>
      Pinned affine calibration v{calibration.version}
    </a> · <code>{mapping.source?.snapshotPointer}</code></p>
    <p>Fitted offset {fmt(calibration.estimates.offset)} · Fitted slope {fmt(calibration.estimates.scale)}
      {" · "}Fixed mapping residual variance {fmt(mapping.fixedResidualVariance)}</p>
    <p>The trace uses Gauss–Hermite integration over the slope and integrates the centered offset within each Gaussian component.</p>
    <details>
      <summary>Calibration training evidence</summary>
      <ol>{calibration.training.map(({ source, target }) => <li key={source.id}>
        <a href={`/api/knowledge/dataset-evidence/${source.id}`}>Source · {source.observation.rowKey}</a>
        {" · "}<a href={`/api/knowledge/dataset-evidence/${target.id}`}>Target · {target.observation.rowKey}</a>
      </li>)}</ol>
    </details>
  </>;
}

function CalibratedDetails({ trace }: { trace: CalibratedTrace }) {
  const { outcome, variance, calibration, mapping } = trace;
  const fmt = number.format;
  return <>
    <p role="status">Outcome mean {fmt(outcome.mean)} · Total variance {fmt(variance.total)}</p>
    <p>Within-component variance {fmt(variance.withinComponent)} · Between-component variance {fmt(variance.betweenComponent)}</p>
    <p>The within-component term averages variance at each slope. The between-component term measures the spread of the component means.</p>
    <CalibrationDetails calibration={calibration} mapping={mapping} />
    <details>
      <summary>Quadrature components</summary>
      <table>
        <thead><tr><th scope="col">Slope</th><th scope="col">Prior weight</th><th scope="col">Replayed weight</th>
          <th scope="col">Outcome mean</th><th scope="col">Outcome variance</th></tr></thead>
        <tbody>{trace.components.map((part, index) => <tr key={index}>
          <td>{fmt(part.slope)}</td><td>{fmt(part.priorWeight)}</td><td>{fmt(part.weight)}</td>
          <td>{fmt(part.mean)}</td><td>{fmt(part.variance)}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </>;
}

function MixedDetails({ trace }: { trace: MixedTrace }) {
  const { outcome, score, ordinalResponses, coefficientMixture } = trace;
  const fmt = number.format;
  return <>
    <p role="status">After Gaussian evidence · Mean {fmt(outcome.afterGaussian.mean)} · Variance {fmt(outcome.afterGaussian.variance)}</p>
    <p>After Gaussian and ordinal evidence · Mean {fmt(outcome.afterOrdinal.mean)} · Variance {fmt(outcome.afterOrdinal.variance)}</p>
    <p>Ordinal update · Mean change {fmt(outcome.ordinalChange.mean)} · Variance change {fmt(outcome.ordinalChange.variance)}</p>
    {outcome.equation && <p><a href={releaseHref(outcome.equation.releaseId)}>Outcome equation</a>
      {" "}<code>{outcome.equation.snapshotPointer}</code></p>}
    <p>Gaussian log density {fmt(score.gaussianLogDensity)} + Conditional ordinal log probability {fmt(score.ordinalLogProbabilityGivenGaussian)}
      {" = "}Joint log score {fmt(score.value)}</p>
    <p>The conditional probability is for all selected ordinal responses together under the Gaussian-conditioned joint.</p>
    {coefficientMixture && <section aria-label="Coefficient mixture uncertainty">
      <h5>Coefficient mixture uncertainty</h5>
      <table>
        <thead><tr><th scope="col">Evidence stage</th><th scope="col">Within-component variance</th>
          <th scope="col">Between-component variance</th><th scope="col">Total variance</th></tr></thead>
        <tbody>
          <tr><th scope="row">Gaussian</th><td>{fmt(coefficientMixture.afterGaussian.withinComponent)}</td>
            <td>{fmt(coefficientMixture.afterGaussian.betweenComponent)}</td><td>{fmt(coefficientMixture.afterGaussian.total)}</td></tr>
          <tr><th scope="row">Gaussian and ordinal</th><td>{fmt(coefficientMixture.afterOrdinal.withinComponent)}</td>
            <td>{fmt(coefficientMixture.afterOrdinal.betweenComponent)}</td><td>{fmt(coefficientMixture.afterOrdinal.total)}</td></tr>
        </tbody>
      </table>
      <CalibrationDetails calibration={coefficientMixture.calibration} mapping={coefficientMixture.mapping} />
      <details>
        <summary>Quadrature weights</summary>
        <table>
          <thead><tr><th scope="col">Slope</th><th scope="col">Prior weight</th><th scope="col">Gaussian weight</th>
            <th scope="col">Gaussian and ordinal weight</th></tr></thead>
          <tbody>{coefficientMixture.components.map((part, index) => <tr key={index}>
            <td>{fmt(part.slope)}</td><td>{fmt(part.priorWeight)}</td>
            <td>{fmt(part.afterGaussian.weight)}</td><td>{fmt(part.afterOrdinal.weight)}</td>
          </tr>)}</tbody>
        </table>
      </details>
    </section>}
    <h5>Ordinal responses</h5>
    <ul>{ordinalResponses.map(({ evidenceId, category, lower, upper, measurement }) => {
      const model = measurement.measurementModel;
      return <li key={evidenceId}>
        <a href={`/api/knowledge/dataset-evidence/${evidenceId}`}>{category.label} · Code {category.code}</a>
        {" · "}Latent response interval ({lower === null ? "−∞" : fmt(lower)}, {upper === null ? "+∞)" : `${fmt(upper)}]`}
        {" · "}{model
          ? <a href={`/api/knowledge/measurement-models/${model.id}?revision=${model.revision}`}>Ordinal measurement revision {model.revision}</a>
          : <a href={releaseHref(measurement.releaseId)}><code>{measurement.snapshotPointer}</code></a>}
      </li>;
    })}</ul>
  </>;
}

function MixedOmissionDetails({ trace }: { trace: MixedOmission }) {
  const { coefficientMixture: mixture } = trace;
  const estimateRows = trace.omissions.flatMap((row) =>
    row.status === "estimated" && row.coefficientMixture ? [{ omitted: row.omitted.pin, stage: row.coefficientMixture }] : []);
  return <>
    <p>Each row omits one observation and keeps the rest. Parentheses show the full-selection value minus the value after omission.</p>
    {mixture && <p><a href={`/api/knowledge/mapping-calibrations/${mixture.calibration.id}?version=${mixture.calibration.version}`}>
      Pinned affine calibration v{mixture.calibration.version}</a></p>}
    <div className={styles.inferenceTable}><table>
      <thead><tr><th scope="col">Omitted observation</th><th scope="col">Posterior mean</th><th scope="col">Posterior variance</th>
        {mixture && <><th scope="col">Within-component variance</th><th scope="col">Between-component variance</th></>}</tr></thead>
      <tbody>
        <tr><th scope="row">Full selection</th><td>{number.format(trace.baseline.mean)}</td><td>{number.format(trace.baseline.variance)}</td>
          {mixture && <><td>{number.format(mixture.baseline.variance.withinComponent)}</td>
            <td>{number.format(mixture.baseline.variance.betweenComponent)}</td></>}</tr>
        {trace.omissions.map((row) => {
          const { id, observation } = row.omitted.pin;
          return <tr key={id}>
            <th scope="row">{row.kind === "gaussian" ? "Gaussian" : "Ordinal"}{" · "}
              <a href={`/api/knowledge/dataset-evidence/${id}`}>{observation.rowKey}</a>
              {row.status === "estimated" && row.diagnostics.map(({ code, message }) => <p key={`${code}:${message}`}>{message}</p>)}
            </th>
            {row.status === "estimated" ? <>
              <td>{number.format(row.without.mean)} ({signed.format(row.change.mean)})</td>
              <td>{number.format(row.without.variance)} ({signed.format(row.change.variance)})</td>
              {row.coefficientMixture && <>
                <td>{number.format(row.coefficientMixture.variance.withinComponent)}
                  {" ("}{signed.format(row.coefficientMixture.change.withinComponent)})</td>
                <td>{number.format(row.coefficientMixture.variance.betweenComponent)}
                  {" ("}{signed.format(row.coefficientMixture.change.betweenComponent)})</td>
              </>}
            </> : <td colSpan={mixture ? 4 : 2}>Unavailable. {row.reason.message}</td>}
          </tr>;
        })}
      </tbody>
    </table></div>
    {mixture && <details>
      <summary>Omission quadrature weights</summary>
      <div className={styles.inferenceTable}><table>
        <thead><tr><th scope="col">Slope node</th><th scope="col">Prior weight</th><th scope="col">Full selection</th>
          {estimateRows.map(({ omitted }) => <th scope="col" key={omitted.id}>Omit {omitted.observation.rowKey} · {number.format(omitted.observation.value)}</th>)}
        </tr></thead>
        <tbody>{mixture.nodes.map(({ slope, priorWeight }, index) => <tr key={index}>
          <th scope="row">{number.format(slope)}</th><td>{number.format(priorWeight)}</td>
          <td>{number.format(mixture.baseline.components[index].weight)}</td>
          {estimateRows.map(({ omitted, stage }) => <td key={omitted.id}>{number.format(stage.components[index].weight)}</td>)}
        </tr>)}</tbody>
      </table></div>
    </details>}
  </>;
}

function TraceDetails({ replay, labels }: { replay: Replay; labels: Map<string, string> }) {
  const { trace, request } = replay;
  const title = trace.kind === "mixed-composition-observation-omission" ? "Mixed observation omission" :
    trace.kind === "mixed-composition-conditioning" ? "Replayed mixed conditioning trace" : "Replayed affine Gaussian trace";
  return <section aria-label={title}>
    <h4>{labels.get(trace.outcome.variableId)}</h4>
    <p><a href={releaseHref(request.release.id)} title={request.release.snapshotSha256}>Pinned composition</a>
      {" · "}Trace v{trace.version} · {request.identity.method.kind} v{request.identity.method.version}</p>
    <p>{trace.assumptions}</p>
    {(trace.kind === "affine-gaussian" || trace.kind === "indexed-affine-gaussian") && <FixedAffineDetails trace={trace} labels={labels} />}
    {trace.kind === "calibrated-affine-gaussian" && <CalibratedDetails trace={trace} />}
    {trace.kind === "mixed-composition-conditioning" && <MixedDetails trace={trace} />}
    {trace.kind === "mixed-composition-observation-omission" && <MixedOmissionDetails trace={trace} />}
    <h5>Conditioning evidence</h5>
    {trace.conditioning.length === 0 ? <p>The run used the joint prior.</p> : <ul>
      {trace.conditioning.map(({ pin, measurement, transformation }) => <li key={pin.id}>
        <a href={`/api/knowledge/dataset-evidence/${pin.id}`}>{pin.observation.rowKey} · {number.format(pin.observation.value)} {pin.observation.unit}</a>
        {" · "}{transformation.label} v{transformation.version} · Dataset v{pin.dataset.version}
        {measurement && <>{" · "}<a href={releaseHref(measurement.releaseId)}><code>{measurement.snapshotPointer}</code></a></>}
      </li>)}
    </ul>}
  </section>;
}

const panels = {
  "affine-gaussian-v1": { title: "Affine Gaussian trace", action: "Replay affine Gaussian trace" },
  "indexed-affine-gaussian-v1": { title: "Same-period affine Gaussian trace", action: "Replay affine Gaussian trace" },
  "calibrated-affine-gaussian-v1": { title: "Calibrated affine Gaussian uncertainty trace", action: "Replay calibrated uncertainty trace" },
  "mixed-composition-conditioning-v1": { title: "Mixed Gaussian and ordinal trace", action: "Replay mixed conditioning trace" },
};

export function CompositionTracePanel({ model, labels, diagnostic }: { model: Model; labels: Map<string, string>; diagnostic: Diagnostic }) {
  const [variableId, setVariableId] = useState(model.joint.entityIds[0] ?? "");
  const [evidenceIds, setEvidenceIds] = useState<string[]>([]);
  const [result, setResult] = useState<Replay>();
  const [pending, setPending] = useState<ReplayDiagnostic>();
  const busy = Boolean(pending);
  const [error, setError] = useState("");
  const mixed = diagnostic === "mixed-composition-conditioning-v1";
  const { title, action } = panels[diagnostic];
  const evidence = model.evidence.flatMap((record) => {
    const component = model.components.find(({ domainId }) => domainId === record.domainId);
    if (!component) return [];
    const { kind } = resolveMixedMeasurement(component.gaussianMeasurements, component.ordinalMeasurements ?? [], record);
    return kind && (mixed || kind === "gaussian") ? [{ record, kind }] : [];
  });
  const hasBoth = (entries: typeof evidence) =>
    entries.some(({ kind }) => kind === "gaussian") && entries.some(({ kind }) => kind === "ordinal");
  if (mixed && !hasBoth(evidence)) return null;
  const ready = !mixed || hasBoth(evidence.filter(({ record }) => evidenceIds.includes(record.id)));

  function clearTrace() {
    setResult(undefined);
    setError("");
  }

  async function run(selectedDiagnostic: ReplayDiagnostic) {
    setPending(selectedDiagnostic);
    clearTrace();
    try {
      setResult(await replayCompositionTrace(model.release.id, evidenceIds, variableId, selectedDiagnostic));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The composition trace could not be replayed.");
    } finally {
      setPending(undefined);
    }
  }

  return <section aria-label={title}>
    <h3>{title}</h3>
    <label>{model.composition.version === 4 ? "Outcome and period" : "Outcome"}{" "}
      <select value={variableId} disabled={busy} onChange={(event) => { setVariableId(event.target.value); clearTrace(); }}>
        {model.joint.entityIds.map((id) => <option key={id} value={id}>{labels.get(id)}</option>)}
      </select>
    </label>
    {evidence.length > 0 && <fieldset disabled={busy}>
      <legend>{mixed ? "Select Gaussian and ordinal evidence" : "Conditioning evidence (optional)"}</legend>
      {evidence.map(({ record: { id, observation, transformation }, kind }) => <div key={id}><label>
        <input type="checkbox" checked={evidenceIds.includes(id)} onChange={({ target }) => {
          setEvidenceIds(target.checked ? [...evidenceIds, id] : evidenceIds.filter((entry) => entry !== id));
          clearTrace();
        }} />
        {mixed && (kind === "gaussian" ? "Gaussian · " : "Ordinal · ")}
        {transformation.label} · {observation.rowKey} · {number.format(observation.value)} {observation.unit}
      </label></div>)}
    </fieldset>}
    <button type="button" className={styles.secondaryButton} disabled={busy || !variableId || !ready} onClick={() => void run(diagnostic)}>
      {pending === diagnostic ? "Replaying…" : action}
    </button>
    {mixed && <>{" "}<button type="button" className={styles.secondaryButton} disabled={busy || !variableId || !ready}
      onClick={() => void run("mixed-composition-observation-omission-v1")}>
      {pending === "mixed-composition-observation-omission-v1" ? "Replaying omissions…" : "Replay mixed observation omission"}
    </button></>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {result && <TraceDetails replay={result} labels={labels} />}
  </section>;
}
