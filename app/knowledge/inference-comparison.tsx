import { useEffect, useState } from "react";
import type { ScientificHousingComparison, ToyInference } from "@/src/knowledge/inference-types";
import type { HousingEvidenceScenario } from "@/src/knowledge/evidence-types";
import { EvidenceDetails } from "./evidence-details";
import { ComparisonReportDetails } from "./comparison-report-details";
import { compareReleaseInference, replayHousingComparison, scenarioLabels } from "./graph-model";
import { InformationGainPanel } from "./information-gain-panel";
import { ModelComparisonOverview } from "./model-comparison-overview";
import { SensitivityPanel } from "./sensitivity-panel";
import styles from "./workspace.module.css";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function evidenceQuery(result: ToyInference) {
  return new URLSearchParams(result.observations.map(({ evidence }) => ["evidenceId", evidence.id]));
}

function ReleaseTrace({ result, label }: { result: ToyInference; label: string }) {
  const url = `/api/knowledge/releases/${result.release.id}`;
  return <section className={styles.frameworkDetails} aria-label={`${label} release provenance`}>
    <h3>{label}</h3>
    <a href={url}>Release {result.release.version} · Framework revision {result.release.frameworkRevision}</a>
    {" · "}<a href={`${url}/inference?${evidenceQuery(result)}`}>Inference JSON</a>
    <p className={styles.hash}>Snapshot SHA-256 <code>{result.release.snapshotSha256}</code></p>
    {result.observations.map(({ evidence, source }) => <p key={evidence.id}>
      {evidence.label} · <code>{source.snapshotPointer}</code>
    </p>)}
    {result.factors.map((factor) => <p key={factor.id}>
      Claim r{factor.source.revision} <code>{factor.source.snapshotPointer}</code> · Weight {factor.weight.whenAllActive} when all participants are active
    </p>)}
  </section>;
}

export function InferenceComparison({ initialEvidenceIds = [] }: { initialEvidenceIds?: string[] }) {
  const [result, setResult] = useState<ScientificHousingComparison>();
  const [error, setError] = useState("");
  const [replayNotice, setReplayNotice] = useState<{ message: string; failed: boolean }>();
  const linkedQuery = new URLSearchParams(initialEvidenceIds.map((id) => ["evidenceId", id]));
  const [scenario, setScenario] = useState<HousingEvidenceScenario | "linked">(linkedQuery.size ? "linked" : "supply");
  const [query, setQuery] = useState(() => linkedQuery.size ? linkedQuery : new URLSearchParams({ scenario: "supply" }));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    compareReleaseInference(query, controller.signal).then(
      (comparison) => { if (!controller.signal.aborted) { setResult(comparison); setBusy(false); } },
      (cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "The comparison failed.");
          setBusy(false);
        }
      },
    );
    return () => controller.abort();
  }, [query]);

  function rerun(next: URLSearchParams) {
    setError("");
    setReplayNotice(undefined);
    setBusy(true);
    setQuery(new URLSearchParams(next));
  }

  async function replay() {
    if (!result || busy) return;
    setBusy(true);
    setReplayNotice(undefined);
    try {
      setResult(await replayHousingComparison(result.inputs));
      setReplayNotice({ message: "Comparison replayed from pinned inputs.", failed: false });
    } catch (cause) {
      setReplayNotice({ message: cause instanceof Error ? cause.message : "The comparison could not be replayed.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  const resultQuery = result && evidenceQuery(result.supply);
  resultQuery?.set("format", "scientific-v1");
  const comparisonHref = resultQuery && `/api/knowledge/inference/comparison?${resultQuery}`;
  const supply = new Map(result?.supply.marginals.map((row) => [row.source.entityId, row]));
  const demand = new Map(result?.demand.marginals.map((row) => [row.source.entityId, row]));
  const entities = [...new Set([...supply.keys(), ...demand.keys()])];
  return (
    <section className={styles.graphPanel} aria-labelledby="inference-comparison-heading">
      <div className={styles.panelHeading}>
        <div><h2 id="inference-comparison-heading">Housing inference comparison</h2>
          <p>Compare both released models under the same stored evidence.</p></div>
        {result && !error && <div className={styles.formActions}>
          <button type="button" className={styles.secondaryButton} disabled={busy}
            onClick={() => void replay()}>
            Replay pinned comparison
          </button>
          <a className={styles.secondaryButton}
            href={comparisonHref}>Comparison JSON ↗</a>
        </div>}
      </div>
      <div className={styles.inferenceBody}>
        <ModelComparisonOverview />
        <InformationGainPanel />
        <SensitivityPanel />
        <label>Evidence scenario{" "}
          <select value={scenario} disabled={busy || (!result && !error)} onChange={(event) => {
            const selected = event.target.value as HousingEvidenceScenario | "linked";
            setScenario(selected);
            rerun(selected === "linked" ? linkedQuery : new URLSearchParams({ scenario: selected }));
          }}>
            {Object.entries(scenarioLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {linkedQuery.size > 0 && <option value="linked">Linked evidence ({linkedQuery.size} records)</option>}
          </select>
        </label>
        {(!result || busy) && !error && <p role="status">Running both toy models…</p>}
        {replayNotice && <p role={replayNotice.failed ? "alert" : "status"}>{replayNotice.message}</p>}
        {error && <div><p className={styles.error} role="alert">{error}</p>
          <button type="button" className={styles.secondaryButton} onClick={() => rerun(query)}>Retry</button>
        </div>}
        {result && !busy && !error && <>
          <ComparisonReportDetails context={result.inputs.metricContext}
            uncertainty={[{ report: result.uncertaintyReport, href: comparisonHref }]} />
          {result.supply.observations.map(({ evidence, likelihood }) => <div key={evidence.id}>
            <p><strong>{evidence.label}.</strong> Likelihood {percent.format(likelihood.active)} when its target is active
              {" "}and {percent.format(likelihood.inactive)} when inactive.</p>
            <EvidenceDetails evidence={evidence} label={`Stored evidence · ${evidence.label}`} />
          </div>)}
          {result.supply.observations.length > 1 && <p>The toy model assumes the signals are independent given their target states.</p>}
          <div className={styles.inferenceTable}>
            <table>
              <caption className={styles.visuallyHidden}>Probability of each variable being active before and after the shared signal</caption>
              <thead><tr><th scope="col">Variable</th><th scope="col">Supply constraints<br />Before → After</th>
                <th scope="col">Demand and financing<br />Before → After</th></tr></thead>
              <tbody>{entities.map((id) => {
                const a = supply.get(id);
                const b = demand.get(id);
                return <tr key={id} data-observed={result.supply.observations.some(({ source }) => id === source.entityId)}>
                  <th scope="row">{a?.activeMeaning ?? b?.activeMeaning}
                    {a && b && a.source.definitionId !== b.source.definitionId && <small>Framework-specific definitions</small>}
                  </th>
                  {[a, b].map((row, index) => <td key={index}>{row ? <>
                    {percent.format(row.baselineActive)} → <strong>{percent.format(row.posteriorActive)}</strong>
                    <small>Prior {percent.format(row.priorActive)} · <code>{row.source.snapshotPointer}</code></small>
                  </> : "Outside model"}</td>)}
                </tr>;
              })}</tbody>
            </table>
          </div>
          <p>Housing-cost burden responds to supply evidence in the supply model and financing evidence in the demand model. Each model treats the other mechanism as a separate indicator.</p>
          <div className={styles.inferenceComparisonTraces}>
            <ReleaseTrace result={result.supply} label="Supply constraints" />
            <ReleaseTrace result={result.demand} label="Demand and financing" />
          </div>
        </>}
      </div>
    </section>
  );
}
