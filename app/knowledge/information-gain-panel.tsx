import { useEffect, useState } from "react";
import type { HousingFollowUp, HousingInformationGain } from "@/src/knowledge/information-gain-types";
import { getHousingFollowUp, getHousingInformationGain } from "./graph-model";
import { informationGainTracePath } from "./locations";
import styles from "./workspace.module.css";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const bits = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

function Ranking({ result, followUp }: { result: HousingInformationGain; followUp?: HousingFollowUp }) {
  const { baseline, evidence } = result;
  const [originalSupply, originalFinancing, financing, supply] = evidence;
  const latestKind = supply ? "supply" : "financing";
  return <>
    {followUp && <p>The <a href={`/api/knowledge/evidence/${followUp.completed.evidenceId}`}>stored positive {latestKind} follow-up</a>{" "}
      moved demand and financing from {percent.format(followUp.before.demand.posterior)} to <strong>{percent.format(baseline.demand.posterior)}</strong>.
      The ranking now covers the remaining candidates.</p>}
    <p>{followUp ? "Updated" : "Starting"} model support is <strong>{percent.format(baseline.supply.posterior)} supply</strong> and{" "}
      <strong>{percent.format(baseline.demand.posterior)} demand</strong>, with {bits.format(result.baselineEntropyBits)} bits of uncertainty.</p>
    <div className={styles.inferenceTable}>
      <table>
        <caption className={styles.visuallyHidden}>Candidate observations ranked by expected reduction in model uncertainty</caption>
        <thead><tr><th scope="col">Candidate observation</th><th scope="col">Expected gain (bits)</th>
          <th scope="col">Positive outcome under supply</th><th scope="col">Positive outcome under demand</th></tr></thead>
        <tbody>{result.candidates.map((candidate) => {
          const [positive, negative] = candidate.outcomes;
          const { positiveLikelihood, evidenceId, rationale } = candidate.calibration;
          return <tr key={candidate.id}>
            <th scope="row">{candidate.label}
              <details>
                <summary>Assumptions and outcomes</summary>
                <p>{rationale} Positive likelihood is {percent.format(positiveLikelihood.active)} when the target is active and{" "}
                  {percent.format(positiveLikelihood.inactive)} when inactive.</p>
                {evidenceId && <p><a href={`/api/knowledge/evidence/${evidenceId}`}>Stored calibration</a></p>}
                <p>Released definitions · Supply <code>{candidate.targets.supply.source.snapshotPointer}</code>{" · "}
                  Demand <code>{candidate.targets.demand.source.snapshotPointer}</code></p>
                {[positive, negative].map(({ value, probability, modelPosterior }) => <p key={value}>
                  {value === "positive" ? "Positive" : "Negative"} outcome · {percent.format(probability)} predictive chance.
                  {modelPosterior && <> Model support after outcome is {percent.format(modelPosterior.supply)} supply and{" "}
                    {percent.format(modelPosterior.demand)} demand.</>}
                </p>)}
              </details>
            </th>
            <td><strong>{bits.format(candidate.informationGainBits)}</strong></td>
            <td>{percent.format(positive.probabilityByModel.supply)}</td>
            <td>{percent.format(positive.probabilityByModel.demand)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p><a href={informationGainTracePath(result)}>{followUp ? "Pinned follow-up JSON" : "Pinned ranking JSON"}</a>
      {" · "}<a href={`/api/knowledge/releases/${baseline.supply.release.id}`}>Supply release</a>
      {" · "}<a href={`/api/knowledge/releases/${baseline.demand.release.id}`}>Demand release</a>
      {" · "}<a href={`/api/knowledge/evidence/${originalSupply.id}`}>Stored supply evidence</a>
      {" · "}<a href={`/api/knowledge/evidence/${originalFinancing.id}`}>Stored financing evidence</a>
      {financing && supply && <> · <a href={`/api/knowledge/evidence/${financing.id}`}>Stored financing follow-up</a></>}
    </p>
  </>;
}

export function InformationGainPanel() {
  const [result, setResult] = useState<HousingInformationGain>();
  const [financing, setFinancing] = useState<HousingFollowUp>();
  const [supply, setSupply] = useState<HousingFollowUp>();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([getHousingInformationGain(controller.signal), getHousingFollowUp("financing", controller.signal),
      getHousingFollowUp("supply", controller.signal)]).then(
      ([ranking, firstRound, secondRound]) => {
        if (!controller.signal.aborted) {
          setResult(ranking);
          setFinancing(firstRound);
          setSupply(secondRound);
        }
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "The observation ranking failed.");
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const stage = selected ?? (supply ? "supply" : financing ? "financing" : "original");
  const followUp = stage === "supply" ? supply : stage === "financing" ? financing : undefined;

  return <section className={styles.modelComparison} aria-labelledby="information-gain-heading">
    <h3 id="information-gain-heading">Expected information gain</h3>
    <p>Higher gain means a larger expected reduction in uncertainty about which framework generated the data.</p>
    {error ? <div><p className={styles.error} role="alert">{error}</p>
      <button type="button" className={styles.secondaryButton} onClick={() => { setError(""); setAttempt(attempt + 1); }}>
        Retry observation ranking
      </button>
    </div> : result ? <>
      {financing && <label>Evidence used for ranking{" "}
        <select value={stage} onChange={(event) => setSelected(event.target.value)}>
          <option value="original">Original two signals</option>
          <option value="financing">After the positive financing follow-up</option>
          {supply && <option value="supply">After both positive follow-ups</option>}
        </select>
      </label>}
      <Ranking result={followUp?.after ?? result} followUp={followUp} />
    </> : <p role="status">Ranking candidate observations…</p>}
  </section>;
}
