import { useState } from "react";
import type { PoissonPriorAlternative, UniformCoefficientPrior } from "@/src/knowledge/poisson-types";
import type { replayGaussianPoissonPriorSensitivityTrace, replayPoissonPriorSensitivityTrace } from "./graph-model";
import styles from "./workspace.module.css";

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });
const signed = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5, signDisplay: "exceptZero" });
type ReplayedPriorSensitivity = Awaited<ReturnType<typeof replayPoissonPriorSensitivityTrace | typeof replayGaussianPoissonPriorSensitivityTrace>>;

export function PriorSensitivityForm({ intercept, slope, disabled, pending, onRun }: {
  intercept: UniformCoefficientPrior;
  slope?: UniformCoefficientPrior;
  disabled: boolean;
  pending: boolean;
  onRun: (alternative: PoissonPriorAlternative) => void;
}) {
  const [coefficient, setCoefficient] = useState<PoissonPriorAlternative["coefficient"]>("intercept");
  const released = coefficient === "slope" && slope ? slope : intercept;
  return <form onSubmit={(event) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onRun({ coefficient, prior: { lower: Number(fields.get("lower")), upper: Number(fields.get("upper")),
      rationale: String(fields.get("rationale")) } });
  }}>
    <fieldset className={styles.modelPriorFields} disabled={disabled}>
      <legend>Alternative coefficient prior</legend>
      {slope && <label>Coefficient
        <select value={coefficient} onChange={(event) => setCoefficient(event.target.value === "slope" ? "slope" : "intercept")}>
          <option value="intercept">Intercept</option>
          <option value="slope">Slope</option>
        </select>
      </label>}
      <p>Released {coefficient} prior is uniform on [{released.lower}, {released.upper}].</p>
      <label>Lower bound <input key={`${coefficient}-lower`} name="lower" type="number" step="any" min="-30" max="30" required defaultValue={released.lower} /></label>
      <label>Upper bound <input key={`${coefficient}-upper`} name="upper" type="number" step="any" min="-30" max="30" required defaultValue={released.upper} /></label>
      <label>Alternative prior rationale <textarea name="rationale" required maxLength={8000} rows={2} /></label>
      <button className={styles.secondaryButton} type="submit">{pending ? "Refitting…" : "Replay prior sensitivity"}</button>
    </fieldset>
  </form>;
}

export function PriorSensitivityTrace({ replay }: { replay: ReplayedPriorSensitivity }) {
  const { trace, request } = replay;
  const { coefficient, prior } = trace.inputs;
  const composed = trace.kind === "gaussian-poisson-coefficient-prior-sensitivity";
  const heading = composed ? "Composed coefficient prior sensitivity" : `Coefficient prior sensitivity for ${trace.holdout.rowKey}`;
  const measures = [
    `Predictive mean (${trace.unit})`, `Predictive variance (${trace.unit})²`, "Log predictive mass",
    ...(composed ? [`Conditional count variance (${trace.unit})²`, `Coefficient variance (${trace.unit})²`,
      `Gaussian predictor variance contribution (${trace.unit})²`] : []),
  ];
  function values(metrics: typeof trace.baseline) {
    const { mean, variance, logPredictiveMass } = metrics;
    return [mean, variance, logPredictiveMass, ...("conditionalCountVariance" in metrics ?
      [metrics.conditionalCountVariance, metrics.coefficientVariance, metrics.predictorVariance] : [])];
  }
  return <section aria-label={heading}>
    <h4>{heading}</h4>
    <p><a href={`/api/knowledge/releases/${request.release.id}`} title={request.release.snapshotSha256}>{composed ? "Pinned composition" : "Pinned release"}</a>
      {" · "}Trace v{trace.version}</p>
    <p>Alternative {coefficient} prior is uniform on [{prior.lower}, {prior.upper}]. {prior.rationale}</p>
    {composed && <p>Fixed Gaussian predictor mean {number.format(trace.predictor.mean)} {trace.predictor.unit}
      {" · "}Variance {number.format(trace.predictor.variance)} ({trace.predictor.unit})²</p>}
    <p>The refit uses the same training rows and held-out outcome. Changes are the alternative values minus the released values.</p>
    <div className={styles.inferenceTable}><table>
      <thead><tr><th scope="col">Prior</th>
        {measures.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">Released</th>{values(trace.baseline).map((value, i) => <td key={measures[i]}>{number.format(value)}</td>)}</tr>
        <tr><th scope="row">Alternative</th>{values(trace.alternative).map((value, i) => <td key={measures[i]}>{number.format(value)}</td>)}</tr>
        <tr><th scope="row">Change</th>{values(trace.change).map((value, i) => <td key={measures[i]}>{signed.format(value)}</td>)}</tr>
      </tbody>
    </table></div>
    {trace.diagnostics.map(({ message }) => <p key={message}>{message}</p>)}
    <details>
      <summary>Prior sensitivity replay request</summary>
      <textarea aria-label="Prior sensitivity request JSON" readOnly rows={5} value={JSON.stringify(trace.inputs, null, 2)} />
    </details>
  </section>;
}
