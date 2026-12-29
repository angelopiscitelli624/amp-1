import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { checkRegisteredFractionStudyTiming } from "../src/knowledge/fraction-study-cutoff.mjs";

function hasOnlyFields(value, allowed) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((field) => allowed.includes(field));
}

function isIdentifier(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 250 && value.trim() === value &&
    !value.includes("\u0000");
}

function invalid(issue) {
  return { status: "invalid-metadata", issues: [issue] };
}

export function checkFractionStudyIntake(input) {
  if (!hasOnlyFields(input, ["timing", "frozenRegistration", "extractSchema", "formMap", "archivePermission"])) {
    return invalid("Supply only the score-free intake fields.");
  }
  const { timing, frozenRegistration, extractSchema, formMap = {}, archivePermission = {} } = input;
  if (!hasOnlyFields(frozenRegistration, ["version", "forecastCutoff", "outcomeKeys", "timing"]) ||
      frozenRegistration.version !== 1 || !Array.isArray(frozenRegistration.outcomeKeys) ||
      frozenRegistration.outcomeKeys.length > 64 || !frozenRegistration.outcomeKeys.every(isIdentifier)) {
    return invalid("Supply the version, cutoff, ordered outcome keys, and timing summary from the frozen registration.");
  }

  const registered = checkRegisteredFractionStudyTiming(timing, frozenRegistration.forecastCutoff, frozenRegistration.outcomeKeys);
  if (registered.issue) return invalid(registered.issue);
  if (!isDeepStrictEqual(registered.timing, frozenRegistration.timing)) {
    return invalid("The score-free timing summary must match the frozen registration.");
  }

  if (!hasOnlyFields(extractSchema, ["reference", "fields", "cohortKeyField"]) ||
      !isIdentifier(extractSchema.reference) || !Array.isArray(extractSchema.fields) ||
      !extractSchema.fields.every(isIdentifier) || new Set(extractSchema.fields).size !== extractSchema.fields.length ||
      !isIdentifier(extractSchema.cohortKeyField) || !extractSchema.fields.includes(extractSchema.cohortKeyField)) {
    return invalid("Supply a blank extract schema reference and distinct field names including the cohort key.");
  }

  if (!hasOnlyFields(formMap, ["fluency", "transfer"]) ||
      !hasOnlyFields(archivePermission, ["reference", "retainInputs", "publishReplayInputs"])) {
    return invalid("Supply only score-free form mappings and archive permission fields.");
  }
  const issues = [];
  for (const role of ["fluency", "transfer"]) {
    const mapping = formMap[role] ?? {};
    if (!hasOnlyFields(mapping, ["field", "formVersion", "scoringVersion"])) {
      return invalid("Form mappings may contain only the field name, form version, and scoring version.");
    }
    if (!extractSchema.fields.includes(mapping.field) || mapping.field === extractSchema.cohortKeyField ||
        !isIdentifier(mapping.formVersion) || !isIdentifier(mapping.scoringVersion)) {
      issues.push(`Map the ${role} assessment to a blank schema field and record its form and scoring versions.`);
    }
  }
  if (!issues.length && (formMap.fluency.field === formMap.transfer.field ||
      formMap.fluency.formVersion === formMap.transfer.formVersion)) {
    issues.push("Use distinct fields and assessment forms for earlier fluency and later transfer.");
  }
  if (archivePermission.retainInputs !== true || archivePermission.publishReplayInputs !== true ||
      !isIdentifier(archivePermission.reference)) {
    issues.push("Record explicit permission to retain the exact inputs and expose them through public replay.");
  }

  return { status: issues.length ? "pending" : "ready", issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    console.error("Usage: node scripts/check-fraction-study-intake.mjs metadata.json");
    process.exitCode = 2;
  } else {
    try {
      const report = checkFractionStudyIntake(JSON.parse(await readFile(args[0], "utf8")));
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = { ready: 0, pending: 1, "invalid-metadata": 2 }[report.status];
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.syscall === undefined) throw error;
      console.error("Could not read the intake metadata as JSON.");
      process.exitCode = 2;
    }
  }
}
