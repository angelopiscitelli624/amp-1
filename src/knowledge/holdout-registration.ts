import { checkRegisteredFractionStudyTiming } from "./fraction-study-cutoff.mjs";
import { readObservationCoverage, readReferencePeriod } from "./variable-contract";
import { checkFields, KnowledgeWriteError, list, object, string } from "./write-input";

export function readHoldoutRegistration(value: unknown) {
  const input = object(value);
  checkFields(input, ["forecastCutoff", "timing", "outcomes"], "Holdout registration");
  const forecastCutoff = readReferencePeriod({ start: input.forecastCutoff, end: input.forecastCutoff }, "Forecast cutoff").end;
  const timingInput = object(input.timing);

  const outcomes = list(input, "outcomes", (entry) => {
    checkFields(entry, ["rowKey", "coverage"], "Registered holdout outcome");
    return { rowKey: string(entry, "rowKey", 250), coverage: readObservationCoverage(entry.coverage) };
  });
  if (outcomes.length > 64) throw new KnowledgeWriteError(422, "Register up to 64 distinct outcomes.");
  const { issue, timing } = checkRegisteredFractionStudyTiming(timingInput, forecastCutoff, outcomes.map(({ rowKey }) => rowKey));
  if (!timing) throw new KnowledgeWriteError(422, issue);
  if (outcomes.some(({ coverage }) => coverage.referencePeriod.start <= forecastCutoff)) {
    throw new KnowledgeWriteError(422, "Each registered holdout reference period must start after the forecast cutoff.");
  }

  return { version: 1 as const, forecastCutoff, outcomes, timing };
}

export type HoldoutRegistration = ReturnType<typeof readHoldoutRegistration>;
