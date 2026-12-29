import "server-only";

import type { PoolClient } from "pg";
import { feasibilityReasons, readCalibrationAttemptRevision, recordCalibrationAttempt } from "./calibration-attempt-store";
import { readReleasePin } from "./comparison-inputs";
import { getEvidenceRecords } from "./dataset-evidence";
import { getMeasurementValidation, readMeasurementValidationPin } from "./measurement-validations";
import { getRelease } from "./releases";
import { readReferencePeriod } from "./variable-contract";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, string, uuid } from "./write-input";

export async function recordCalibrationFeasibility(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  checkFields(input, ["slug", "expectedVersion", "design", "releases", "evidenceIds", "measurementValidations",
    "reason", "source", "rationale"], "Calibration feasibility review");
  const attempt = readCalibrationAttemptRevision({ slug: input.slug, expectedVersion: input.expectedVersion });
  const design = object(input.design);
  checkFields(design, ["parameter", "predictor", "outcome", "population", "geography", "referencePeriod", "method"], "Calibration design");
  const plannedFit = { parameter: string(design, "parameter"), predictor: string(design, "predictor"), outcome: string(design, "outcome"),
    population: string(design, "population"), geography: string(design, "geography"), referencePeriod: readReferencePeriod(design.referencePeriod),
    method: string(design, "method") };
  const releases = list(input, "releases", (pin) => {
    checkFields(pin, ["id", "snapshotSha256"], "Calibration attempt release pin");
    return readReleasePin(pin);
  });
  const evidenceIds = input.evidenceIds;
  if (!Array.isArray(evidenceIds) || evidenceIds.length > 100) {
    throw new KnowledgeWriteError(400, "Supply up to 100 candidate evidence IDs.");
  }
  const ids = evidenceIds.map((id) => uuid({ id }, "id"));
  const measurementValidations = input.measurementValidations === undefined ? [] :
    list(input, "measurementValidations", readMeasurementValidationPin);
  if (new Set(ids).size !== ids.length || new Set(releases.map(({ id }) => id)).size !== releases.length ||
      new Set(measurementValidations.map(({ id, version }) => `${id}/${version}`)).size !== measurementValidations.length) {
    throw new KnowledgeWriteError(400, "Release, evidence, and measurement validation pins must be distinct within their lists.");
  }
  const reason = object(input.reason);
  checkFields(reason, ["code", "detail", "neededEvidence"], "Calibration feasibility finding");
  const finding = { code: choice(reason, "code", feasibilityReasons), detail: string(reason, "detail"),
    neededEvidence: string(reason, "neededEvidence") };
  const [publishedReleases, evidence] = await Promise.all([
    Promise.all(releases.map(({ id }) => getRelease(client, id))),
    getEvidenceRecords(client, ids),
    Promise.all(measurementValidations.map(({ id, version }) => getMeasurementValidation(client, id, version))),
  ]);
  if (publishedReleases.some(({ snapshotSha256 }, index) => snapshotSha256 !== releases[index].snapshotSha256)) {
    throw new KnowledgeWriteError(422, "Use the exact release fingerprints reviewed in the calibration attempt.");
  }
  return recordCalibrationAttempt(client, attempt, {
    status: "insufficient-evidence", kind: "feasibility-review", design: plannedFit,
    releases, evidence, measurementValidations, reason: finding,
  }, provenance);
}
