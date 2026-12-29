import { aduScenarioLimits, type AduScenarioInputs } from "@/src/knowledge/adu-scenario-projection";

export type SavedAduScenario = AduScenarioInputs & { id: string; name: string; createdAt: number };

const changeEvent = "massachusetts-adu-scenarios-change";
export const scenarioNameLimit = 60;

export function subscribeToSavedScenarios(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(changeEvent, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(changeEvent, onChange);
  };
}

export function savedScenarioSnapshot(prefix: string) {
  try {
    const records: [string, string][] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) records.push([key.slice(prefix.length), value]);
    }
    return JSON.stringify(records.sort(([a], [b]) => a.localeCompare(b)));
  } catch {
    return "[]";
  }
}

export function emptySavedScenarioSnapshot() {
  return "[]";
}

function isSliderValue(value: unknown, { min, max, step }: typeof aduScenarioLimits.uptake): value is number {
  return typeof value === "number" && value >= min && value <= max && Number.isInteger((value - min) / step);
}

export function readSavedScenarios(snapshot: string) {
  const scenarios: SavedAduScenario[] = [];
  for (const [id, raw] of JSON.parse(snapshot) as [string, string][]) {
    try {
      const record = JSON.parse(raw) as Partial<SavedAduScenario> | null;
      if (!record || typeof record.name !== "string" || !record.name.trim() || record.name.length > scenarioNameLimit ||
          typeof record.createdAt !== "number" || !Number.isSafeInteger(record.createdAt) ||
          !isSliderValue(record.uptake, aduScenarioLimits.uptake) ||
          !isSliderValue(record.financingShift, aduScenarioLimits.financingShift)) continue;
      scenarios.push({ id, name: record.name, createdAt: record.createdAt, uptake: record.uptake, financingShift: record.financingShift });
    } catch {
      // An unreadable record should not hide the rest of the comparison.
    }
  }
  return scenarios.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function saveScenario(prefix: string, name: string, inputs: AduScenarioInputs) {
  const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  localStorage.setItem(prefix + id, JSON.stringify({ name, ...inputs, createdAt: Date.now() }));
  window.dispatchEvent(new Event(changeEvent));
}

export function removeScenario(prefix: string, id: string) {
  localStorage.removeItem(prefix + id);
  window.dispatchEvent(new Event(changeEvent));
}
