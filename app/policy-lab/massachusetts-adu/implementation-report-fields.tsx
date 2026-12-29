import { useState } from "react";
import styles from "./policy-lab.module.css";

type Field = { name: string; label: string; type?: "number" | "url" | "textarea"; options?: [string, string][] };
const groups: { key: string; title: string; item: string; fields: Field[] }[] = [
  { key: "measurements", title: "Measured", item: "measurement", fields: [
    { name: "measure", label: "Measure" }, { name: "value", label: "Value", type: "number" },
    { name: "unit", label: "Unit" }, { name: "precision", label: "Precision", options: [["reported", "As reported"], ["approximate", "Approximate"]] },
    { name: "coverage", label: "Measurement coverage", type: "textarea" }, { name: "sourceUrl", label: "Measurement source URL", type: "url" },
  ] },
  { key: "unknowns", title: "Still unknown", item: "unknown", fields: [
    { name: "item", label: "Unmeasured item" }, { name: "reason", label: "Why it remains unknown", type: "textarea" },
  ] },
  { key: "deviations", title: "Deviations", item: "deviation", fields: [
    { name: "assumption", label: "Registered assumption" },
    { name: "status", label: "Deviation status", options: [["undetermined", "Undetermined"], ["confirmed", "Confirmed"], ["none-detected", "None detected"]] },
    { name: "explanation", label: "Explanation", type: "textarea" },
  ] },
  { key: "coverageGaps", title: "Coverage gaps", item: "coverage gap", fields: [
    { name: "dimension", label: "Coverage dimension", options: [["geography", "Geography"], ["population", "Population"], ["time", "Time"]] },
    { name: "excluded", label: "Coverage gap", type: "textarea" }, { name: "implication", label: "Implication", type: "textarea" },
  ] },
];

export function implementationEntries(data: FormData) {
  return Object.fromEntries(groups.map(({ key, fields }) => {
    const rows = data.getAll(`${key}Row`);
    return [key, rows.map((id) => Object.fromEntries(fields.map(({ name, type }) => {
      const value = String(data.get(`${key}-${id}-${name}`) ?? "").trim();
      return [name, type === "number" ? Number(value) : value];
    })))];
  }));
}

function EntryGroup({ group }: { group: typeof groups[number] }) {
  const [rows, setRows] = useState<number[]>([]);
  return <fieldset className={styles.implementationFields}>
    <legend>{group.title}</legend>
    {rows.map((id, index) => <div className={styles.prospectiveReport} key={id}>
      <input name={`${group.key}Row`} type="hidden" value={id} />
      {group.fields.map(({ name, label, options, type }) => {
        const field = `${group.key}-${id}-${name}`;
        return <label key={name}>{label}
          {options ? <select name={field} required>
            {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select> : type === "textarea" ? <textarea name={field} required /> :
            <input type={type ?? "text"} name={field} step={type === "number" ? "any" : undefined} required />}
        </label>;
      })}
      <button type="button" onClick={() => setRows((current) => current.filter((row) => row !== id))}
        aria-label={`Remove ${group.item} ${index + 1}`}>Remove {group.item}</button>
    </div>)}
    <button type="button" onClick={() => setRows((current) => [...current, (current.at(-1) ?? 0) + 1])}>Add {group.item}</button>
  </fieldset>;
}

export function ImplementationReportFields() {
  return groups.map((group) => <EntryGroup key={group.key} group={group} />);
}
