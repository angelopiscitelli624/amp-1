import { useEffect, useState } from "react";
import type { HousingModelComparisonOverview, ModelSupport } from "@/src/knowledge/inference-types";
import { getModelComparisonOverview, scenarioLabels } from "./graph-model";
import styles from "./workspace.module.css";

const percent = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const ratio = new Intl.NumberFormat("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });

function ReleaseLink({ support }: { support: ModelSupport }) {
  const { release, model } = support;
  return <a href={`/api/knowledge/releases/${release.id}`}>
    Release {release.version} · Framework r{release.frameworkRevision} · Toy model v{model.version}
  </a>;
}

export function ModelComparisonOverview() {
  const [overview, setOverview] = useState<HousingModelComparisonOverview>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    getModelComparisonOverview(controller.signal).then(
      (result) => { if (!controller.signal.aborted) setOverview(result); },
      (cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Model support could not be loaded.");
      },
    );
    return () => controller.abort();
  }, []);
  const evidenceById = new Map(overview?.evidence.map((record) => [record.id, record]));
  return (
    <section className={styles.modelComparison} aria-labelledby="model-comparison-heading">
      <h3 id="model-comparison-heading">Bayesian model comparison</h3>
      <p>Both toy models start with 50% support. Their evidence probabilities determine the updated support.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {!overview && !error && <p role="status">Calculating model support…</p>}
      {overview && <>
        <div className={styles.inferenceTable}>
          <table>
            <caption className={styles.visuallyHidden}>Posterior model support by evidence scenario</caption>
            <thead><tr>
              <th scope="col">Evidence scenario</th>
              <th scope="col">Supply constraints<small><ReleaseLink support={overview.scenarios.supply.supply} /></small></th>
              <th scope="col">Demand and financing<small><ReleaseLink support={overview.scenarios.supply.demand} /></small></th>
              <th scope="col">Bayes factor<small>Supply ÷ demand</small></th>
            </tr></thead>
            <tbody>{(Object.keys(scenarioLabels) as (keyof typeof scenarioLabels)[]).map((scenario) => {
              const run = overview.scenarios[scenario];
              return <tr key={scenario}>
                <th scope="row">{scenarioLabels[scenario]} <small>
                  {run.evidenceIds.map((id) => <a key={id} href={`/api/knowledge/evidence/${id}`}>
                    {evidenceById.get(id)?.slug === "positive-supply-constraint-signal" ? "Supply record" : "Financing record"}
                  </a>)}
                </small></th>
                {[run.supply, run.demand].map((support) => <td key={support.release.id}>
                  <strong>{percent.format(support.posterior)}</strong>
                  <small>Evidence probability {percent.format(support.evidenceProbability)}</small>
                </td>)}
                <td>{ratio.format(run.bayesFactorSupplyOverDemand)}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <a href="/api/knowledge/inference/model-comparison">Model comparison JSON ↗</a>
      </>}
    </section>
  );
}
