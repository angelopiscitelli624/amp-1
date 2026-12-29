import { useState } from "react";
import { binaryAssignmentState, type CompiledBinaryFactor } from "@/src/knowledge/binary-factor-types";
import styles from "./workspace.module.css";

const weight = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });

export function BinaryFactorTable({ factor, labels, prior }: {
  factor: CompiledBinaryFactor; labels: ReadonlyMap<string, string>; prior?: number[];
}) {
  const [open, setOpen] = useState(false);
  const scope = factor.variableIds.map((id) => labels.get(id) ?? id);
  const title = factor.kind === "observation" ? factor.label : `Potential · ${scope.join(", ")}`;
  const entries = factor.kind === "observation" ? factor.weightsByOutcome.positive : factor.weights;

  return (
    <details className={styles.binaryFactor} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {open && <>
        <p>Release snapshot <code>{factor.source.snapshotPointer}</code></p>
        <div className={styles.inferenceTable} role="region" aria-label={`${title} table`} tabIndex={0}>
          <table>
            <thead><tr>
              {scope.map((label, index) => <th scope="col" key={factor.variableIds[index]}>{label}</th>)}
              {prior && <th scope="col">Prior probability</th>}
              {factor.kind === "observation" ? <>
                <th scope="col">Positive likelihood</th>
                <th scope="col">Negative likelihood</th>
              </> : <th scope="col">Weight</th>}
            </tr></thead>
            <tbody>
              {entries.map((value, assignment) => <tr key={assignment}>
                {factor.variableIds.map((id, index) => <td key={id}>
                  {binaryAssignmentState(assignment, index, scope.length)}
                </td>)}
                {prior && <td>{percent.format(prior[assignment])}</td>}
                <td>{factor.kind === "observation" ? percent.format(value) : weight.format(value)}</td>
                {factor.kind === "observation" && <td>{percent.format(factor.weightsByOutcome.negative[assignment])}</td>}
              </tr>)}
            </tbody>
          </table>
        </div>
      </>}
    </details>
  );
}
