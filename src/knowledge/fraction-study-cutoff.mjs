function hasOnlyFields(value, allowed) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((field) => allowed.includes(field));
}

function isCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function invalid(issues) {
  return { status: "invalid-metadata", cutoffRange: null, issues };
}

/** @template {{latestInputDate: string, earliestDelayedDate: string}} T
 * @param {T} summary
 */
function cutoffReport(summary) {
  const { latestInputDate, earliestDelayedDate } = summary;
  if (latestInputDate >= earliestDelayedDate) {
    return { status: "no-valid-cutoff", ...summary, cutoffRange: null,
      issues: ["The latest input is available on or after the earliest delayed outcome."] };
  }
  return { status: "valid-cutoff-range", ...summary,
    cutoffRange: { startInclusive: latestInputDate, endExclusive: earliestDelayedDate }, issues: [] };
}

function isOpaqueKey(value) {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function checkTimingAttestation(studyTimeZone, attestation) {
  if (!hasOnlyFields(attestation, ["reference", "latestInputDate", "earliestDelayedDate", "fittingCount",
    "approvedOutcomeKeys", "missingKeyCount", "duplicateKeyCount", "excludedForTimingCount"])) {
    return invalid(["Supply only the score-free timing attestation fields."]);
  }
  const { reference, latestInputDate, earliestDelayedDate, fittingCount, approvedOutcomeKeys,
    missingKeyCount, duplicateKeyCount, excludedForTimingCount } = attestation;
  const issues = [];
  if (!isOpaqueKey(reference) || reference.length > 250) {
    issues.push("Supply a custodian attestation reference of at most 250 characters.");
  }
  if (!isCalendarDate(latestInputDate) || !isCalendarDate(earliestDelayedDate)) {
    issues.push("Attested input and delayed outcome bounds require valid YYYY-MM-DD dates.");
  }
  if (!Number.isSafeInteger(fittingCount) || fittingCount < 1 ||
      [missingKeyCount, duplicateKeyCount, excludedForTimingCount].some((count) => !Number.isSafeInteger(count) || count < 0)) {
    issues.push("Supply a positive fitting count and nonnegative counts for missing keys, duplicate keys, and timing exclusions.");
  }
  if (missingKeyCount > 0 || duplicateKeyCount > 0) {
    issues.push("Resolve missing or duplicate keys before registering the attested cohort.");
  }
  if (!Array.isArray(approvedOutcomeKeys) || !approvedOutcomeKeys.length ||
      approvedOutcomeKeys.some((key) => !isOpaqueKey(key) || key.length > 250) ||
      new Set(approvedOutcomeKeys).size !== approvedOutcomeKeys.length) {
    issues.push("Supply ordered, distinct approved outcome keys of at most 250 characters.");
  }
  if (issues.length) return invalid(issues);

  return cutoffReport({ studyTimeZone, fittingCount, evaluationCount: approvedOutcomeKeys.length, latestInputDate, earliestDelayedDate,
    attestation: { reference, missingKeyCount, duplicateKeyCount, excludedForTimingCount } });
}

export function checkFractionStudyCutoff(input) {
  const attested = hasOnlyFields(input, ["studyTimeZone", "attestation"]) && "attestation" in input;
  if (!attested && !hasOnlyFields(input, ["studyTimeZone", "fitting", "evaluation"])) {
    return invalid(["Supply studyTimeZone with fitting and evaluation rows or with one timing attestation."]);
  }

  const { studyTimeZone, fitting, evaluation } = input;
  if (typeof studyTimeZone !== "string" || !studyTimeZone || /^[+-]/.test(studyTimeZone)) {
    return invalid(["Supply a named studyTimeZone."]);
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: studyTimeZone });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return invalid(["Supply a valid studyTimeZone."]);
  }
  if (attested) return checkTimingAttestation(studyTimeZone, input.attestation);
  if (!Array.isArray(fitting) || !fitting.length || !Array.isArray(evaluation) || !evaluation.length) {
    return invalid(["Supply nonempty fitting and evaluation arrays for the prespecified cohorts."]);
  }

  const issues = [];
  const keyLocations = new Map();
  const groups = [
    { name: "fitting", rows: fitting, dates: ["availableDate"] },
    { name: "evaluation", rows: evaluation, dates: ["baselineDate", "predictorsAvailableDate", "delayedDate"] },
  ];
  for (const { name, rows, dates } of groups) {
    for (const [index, row] of rows.entries()) {
      const location = `${name}[${index}]`;
      if (!hasOnlyFields(row, ["studyKey", ...dates])) {
        issues.push(`${location} must contain only studyKey and the timing fields for its cohort.`);
        continue;
      }
      if (!isOpaqueKey(row.studyKey)) {
        issues.push(`${location}.studyKey must be a nonempty opaque string without surrounding whitespace.`);
      } else if (keyLocations.has(row.studyKey)) {
        issues.push(`${location}.studyKey duplicates ${keyLocations.get(row.studyKey)}.studyKey. Each participant must occur once across the two cohorts.`);
      } else {
        keyLocations.set(row.studyKey, location);
      }

      const invalidDates = dates.filter((field) => !isCalendarDate(row[field]));
      for (const field of invalidDates) {
        issues.push(`${location}.${field} requires a valid YYYY-MM-DD date.`);
      }
      if (name === "evaluation" && !invalidDates.length &&
          (row.predictorsAvailableDate < row.baselineDate || row.delayedDate < row.baselineDate)) {
        issues.push(`${location} has predictor availability or delayed assessment before baseline.`);
      }
    }
  }
  if (issues.length) return invalid(issues);

  let latestInputDate = fitting[0].availableDate;
  for (const { availableDate } of fitting) {
    if (availableDate > latestInputDate) latestInputDate = availableDate;
  }
  let earliestDelayedDate = evaluation[0].delayedDate;
  for (const { predictorsAvailableDate, delayedDate } of evaluation) {
    if (predictorsAvailableDate > latestInputDate) latestInputDate = predictorsAvailableDate;
    if (delayedDate < earliestDelayedDate) earliestDelayedDate = delayedDate;
  }

  return cutoffReport({ studyTimeZone, fittingCount: fitting.length, evaluationCount: evaluation.length,
    latestInputDate, earliestDelayedDate });
}

export function checkRegisteredFractionStudyTiming(input, forecastCutoff, outcomeKeys) {
  const report = checkFractionStudyCutoff(input);
  if (!report.cutoffRange) {
    return { issue: `The score-free timing cannot support a cutoff. ${report.issues.join(" ")}` };
  }

  const { startInclusive, endExclusive } = report.cutoffRange;
  if (!isCalendarDate(forecastCutoff) || forecastCutoff < startInclusive || forecastCutoff >= endExclusive) {
    return { issue: "The registered forecast cutoff must be within the score-free cutoff range." };
  }

  const attestation = "attestation" in report ? report.attestation : undefined;
  if (attestation) {
    const approved = input.attestation.approvedOutcomeKeys;
    if (outcomeKeys.length !== approved.length || outcomeKeys.some((key, index) => key !== approved[index])) {
      return { issue: "Registered outcomes must match the attested cohort in its approved order." };
    }
  } else {
    const evaluationKeys = new Set(input.evaluation.map(({ studyKey }) => studyKey));
    if (outcomeKeys.length !== evaluationKeys.size || outcomeKeys.some((key) => !evaluationKeys.delete(key))) {
      return { issue: "Register one outcome per score-free evaluation key, with up to 64 distinct keys." };
    }
  }

  return { timing: { studyTimeZone: report.studyTimeZone, cutoffRange: report.cutoffRange, fittingCount: report.fittingCount,
    ...(attestation && { attestation }),
  } };
}
