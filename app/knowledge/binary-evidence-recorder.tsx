import { type FormEvent, useRef, useState } from "react";
import type { BinaryMeasurementObservation, BinaryOperationalization } from "@/src/knowledge/measurement-types";
import { writeRecord } from "./graph-model";
import styles from "./workspace.module.css";

export type NamedMeasurementObservation = BinaryMeasurementObservation & { label: string };

export function BinaryEvidenceRecorder({ procedures, editorToken, onTokenChange, onRecord }: {
  procedures: BinaryOperationalization[];
  editorToken: string;
  onTokenChange: (token: string) => void;
  onRecord: (observation: NamedMeasurementObservation) => void;
}) {
  const [procedureId, setProcedureId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const tokenInput = useRef<HTMLInputElement>(null);
  const procedure = procedures.find(({ id }) => id === procedureId);

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!procedure || pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const token = tokenInput.current?.value.trim() || editorToken;
    setPending(true);
    setError("");
    setSaved("");
    try {
      const observation = await writeRecord<BinaryMeasurementObservation>("measurement/observations", token, {
        operationalizationId: procedure.id,
        observedValue: fields.get("observedValue"),
        source: fields.get("source"),
        rationale: fields.get("rationale"),
      });
      onRecord({ ...observation, label: procedure.label });
      onTokenChange(token);
      form.reset();
      setProcedureId("");
      setSaved(`Recorded a ${observation.observedValue} outcome for ${procedure.label}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The observation could not be recorded.");
    } finally {
      setPending(false);
    }
  }

  return (
    <details className={styles.binaryFactor}>
      <summary>Record initial evidence</summary>
      <form method="post" onSubmit={record} className={styles.editForm}>
        <fieldset disabled={pending} className={styles.initialEvidenceFields}>
          <legend className={styles.visuallyHidden}>Initial evidence</legend>
          <label>Published observation procedure
            <select value={procedureId} onChange={(event) => setProcedureId(event.target.value)} required>
              <option value="">Choose a procedure</option>
              {procedures.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {procedure && <p>{procedure.procedure}</p>}
          <label>Observed outcome
            <select name="observedValue" defaultValue="" required>
              <option value="" disabled>Select an outcome</option>
              <option value="positive">Positive</option>
              <option value="negative">Negative</option>
            </select>
          </label>
          <label>Evidence source<input name="source" maxLength={2000} required /></label>
          <label>Evidence rationale<textarea name="rationale" maxLength={8000} rows={2} required /></label>
          <label>Editor token<input ref={tokenInput} type="password" autoComplete="off" required={!editorToken} /></label>
          <div><button type="submit" className={styles.primaryButton} disabled={!procedure}>
            {pending ? "Recording…" : "Record observation"}
          </button></div>
        </fieldset>
      </form>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {saved && <p role="status" className={styles.success}>{saved}</p>}
    </details>
  );
}
