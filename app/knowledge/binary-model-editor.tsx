import { type FormEvent, useEffect, useRef, useState } from "react";
import { binaryAssignmentState, binaryGraphLimits, type ReleasedBinaryFactor } from "@/src/knowledge/binary-factor-types";
import type { Graph } from "@/src/knowledge/graph-types";
import type { BinaryOperationalization } from "@/src/knowledge/measurement-types";
import { observationProcedures, writeRecord } from "./graph-model";
import styles from "./workspace.module.css";

export type FactorDraft = {
  id: number;
  kind: ReleasedBinaryFactor["kind"];
  scope: string[];
  values: string[];
  operationalizationId: string;
};

const rowsPerPage = 32;

export function binaryReleaseInput(graph: Graph, drafts: FactorDraft[]) {
  const definitions = new Map(graph.entities.filter(({ sourceFramework }) => !sourceFramework).map(({ id, definition }) => [id, {
    entityId: id, definitionId: definition.id, revision: definition.revision,
  }]));
  return {
    factors: drafts.map(({ kind, scope, values, operationalizationId }, index) => {
      if (values.some((value) => !value.trim() || !Number.isFinite(Number(value)))) {
        throw new Error(`Enter a number in every row of factor ${index + 1}.`);
      }
      const selected = scope.map((id) => definitions.get(id));
      const weights = values.map(Number);
      return kind === "potential" ? { kind, scope: selected, weights } :
        { kind, scope: selected, operationalizationId, positiveLikelihood: weights };
    }),
  };
}

function FactorEditor({ factor, number, entities, procedures, onChange, onRemove }: {
  factor: FactorDraft; number: number; entities: Graph["entities"]; procedures: BinaryOperationalization[];
  onChange: (factor: FactorDraft) => void; onRemove: () => void;
}) {
  const [page, setPage] = useState(0);
  const observation = factor.kind === "observation";
  const weightLabel = observation ? "Positive likelihood" : "Weight";
  const pages = Math.ceil(factor.values.length / rowsPerPage);
  const start = page * rowsPerPage;
  const scopeLabels = factor.scope.map((id) => entities.find((entity) => entity.id === id)?.definition.label ?? id);

  function toggleVariable(id: string, checked: boolean) {
    const scope = checked ? [...factor.scope, id] : factor.scope.filter((key) => key !== id);
    onChange({ ...factor, scope, values: scope.length ? Array<string>(2 ** scope.length).fill("") : [] });
    setPage(0);
  }

  return (
    <fieldset className={styles.factorDraft}>
      <legend>Factor {number} · {observation ? "Observation likelihood" : "Potential"}</legend>
      {observation && <label>Observation procedure
        <select value={factor.operationalizationId} onChange={(event) => onChange({ ...factor, operationalizationId: event.target.value })}>
          <option value="">Choose a procedure</option>
          {procedures.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>}
      <fieldset className={styles.factorScope}>
        <legend>Variables</legend>
        <p>Variables appear in selection order. Changing the selection clears the table.</p>
        {entities.filter(({ sourceFramework }) => !sourceFramework).map(({ id, definition }) => <label key={id}>
          <input type="checkbox" checked={factor.scope.includes(id)}
            disabled={!factor.scope.includes(id) && factor.scope.length >= binaryGraphLimits.variables}
            onChange={(event) => toggleVariable(id, event.target.checked)} />
          {definition.label}
        </label>)}
      </fieldset>
      {factor.scope.length > 0 && <>
        <div className={styles.inferenceTable} role="region" aria-label={`Factor ${number} table`} tabIndex={0}>
          <table>
            <thead><tr>
              {scopeLabels.map((label, index) => <th key={factor.scope[index]} scope="col">{label}</th>)}
              <th scope="col">{weightLabel}</th>
              {observation && <th scope="col">Negative likelihood</th>}
            </tr></thead>
            <tbody>{factor.values.slice(start, start + rowsPerPage).map((value, index) => {
              const row = start + index;
              const states = scopeLabels.map((_, column) => binaryAssignmentState(row, column, scopeLabels.length));
              const likelihood = Number(value);
              return <tr key={row}>
                {states.map((state, column) => <td key={factor.scope[column]}>{state}</td>)}
                <td><input type="number" step="any" min="0" max={observation ? 1 : undefined} value={value}
                  aria-label={`${weightLabel} for ${states.join(" / ")}`}
                  onChange={(event) => {
                    const values = factor.values.slice();
                    values[row] = event.target.value;
                    onChange({ ...factor, values });
                  }} /></td>
                {observation && <td>{value && likelihood >= 0 && likelihood <= 1 ? Number((1 - likelihood).toPrecision(12)) : "—"}</td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
        {pages > 1 && <div className={styles.factorActions}>
          <button type="button" className={styles.secondaryButton} onClick={() => setPage(page - 1)} disabled={page === 0}>Previous rows</button>
          <span>Page {page + 1} of {pages}</span>
          <button type="button" className={styles.secondaryButton} onClick={() => setPage(page + 1)} disabled={page + 1 === pages}>Next rows</button>
        </div>}
      </>}
      <div><button type="button" className={styles.secondaryButton} onClick={onRemove}>Remove factor {number}</button></div>
    </fieldset>
  );
}

export function BinaryModelEditor({ graph, factors, onChange, editorToken, onTokenChange, busy }: {
  graph: Graph; factors: FactorDraft[]; onChange: (draft: FactorDraft[]) => void;
  editorToken: string; onTokenChange: (token: string) => void; busy: boolean;
}) {
  const [procedures, setProcedures] = useState<BinaryOperationalization[]>([]);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const tokenInput = useRef<HTMLInputElement>(null);
  const nextId = useRef(Math.max(0, ...factors.map(({ id }) => id)) + 1);
  const domainId = graph.domain.id;

  useEffect(() => {
    const controller = new AbortController();
    observationProcedures(domainId, controller.signal).then(({ operationalizations }) => {
      if (!controller.signal.aborted) {
        setProcedures((current) => [...new Map([...operationalizations, ...current].map((item) => [item.id, item])).values()]);
        setLoadError("");
      }
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : "Observation procedures could not be loaded.");
    });
    return () => controller.abort();
  }, [domainId, retry]);

  async function saveProcedure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const token = tokenInput.current?.value.trim() || editorToken;
    setSaving(true);
    setSaveError("");
    setSaved("");
    try {
      const procedure = await writeRecord<BinaryOperationalization>("measurement/operationalizations", token, {
        domainId, label: fields.get("label"), procedure: fields.get("procedure"), source: fields.get("source"), rationale: fields.get("rationale"),
      });
      setProcedures((current) => [...current, procedure]);
      onTokenChange(token);
      form.reset();
      setSaved(`Saved observation procedure “${procedure.label}”.`);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : "The procedure could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  function add(kind: FactorDraft["kind"]) {
    onChange([...factors, { id: nextId.current++, kind, scope: [], values: [], operationalizationId: "" }]);
  }

  return (
    <section className={styles.binaryEditor} aria-label="Binary model authoring">
      <details className={styles.binaryFactor}>
        <summary>Create an observation procedure</summary>
        <form method="post" onSubmit={saveProcedure} className={styles.editForm}>
          <fieldset disabled={busy || saving}>
            <legend className={styles.visuallyHidden}>New observation procedure</legend>
            <label>Procedure name<input name="label" maxLength={250} required /></label>
            <label>How to observe and score it<textarea name="procedure" maxLength={8000} rows={3} required /></label>
            <label>Procedure source<input name="source" maxLength={2000} required /></label>
            <label>Procedure rationale<textarea name="rationale" rows={2} maxLength={8000} required /></label>
            <label>Editor token<input ref={tokenInput} type="password" autoComplete="off" required={!editorToken} /></label>
            <div><button type="submit" className={styles.secondaryButton}>{saving ? "Saving…" : "Save observation procedure"}</button></div>
          </fieldset>
        </form>
        {saveError && <p role="alert" className={styles.error}>{saveError}</p>}
        {saved && <p role="status" className={styles.success}>{saved}</p>}
      </details>
      {loadError && <div><p role="alert" className={styles.error}>{loadError}</p>
        <button type="button" className={styles.secondaryButton} onClick={() => setRetry(retry + 1)}>Retry procedures</button></div>}
      <fieldset disabled={busy} className={styles.binaryEditor}>
        <legend className={styles.visuallyHidden}>Factor tables</legend>
        {factors.map((factor, index) => <FactorEditor key={factor.id} factor={factor} number={index + 1}
          entities={graph.entities} procedures={procedures}
          onChange={(updated) => onChange(factors.map((entry) => entry.id === updated.id ? updated : entry))}
          onRemove={() => onChange(factors.filter(({ id }) => id !== factor.id))} />)}
        <div className={styles.factorActions}>
          <button type="button" className={styles.secondaryButton} disabled={factors.length >= binaryGraphLimits.factors}
            onClick={() => add("potential")}>Add potential factor</button>
          <button type="button" className={styles.secondaryButton} disabled={factors.length >= binaryGraphLimits.factors}
            onClick={() => add("observation")}>Add observation factor</button>
        </div>
      </fieldset>
    </section>
  );
}
