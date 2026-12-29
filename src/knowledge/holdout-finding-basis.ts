import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { causalFingerprint as fingerprintSnapshot } from "./causal-fingerprint.mjs";
import { gaussianHoldoutProtocol } from "./held-out-comparison";
import { getMeasurementValidation, readMeasurementValidationPin, type MeasurementValidationPin } from "./measurement-validations";
import type { EvidenceRecordReference } from "./ontology-types";
import { readReleaseSummaries } from "./releases";
import { readSavedHeldOutComparison } from "./saved-held-out-comparison";
import { checkFields, KnowledgeWriteError, list, uuid } from "./write-input";

export async function resolveHoldoutFinding(
  client: Pick<PoolClient, "query">, selector: { id: string; measurementValidations?: MeasurementValidationPin[] }, domainId: string,
) {
  const { id } = selector;
  const archive = await readSavedHeldOutComparison(client, id);
  const { plan, protocol } = archive.snapshot.inputs;
  const releases = [plan.numerator.release, plan.denominator.release];
  const resolved = await readReleaseSummaries(client, releases.map(({ id: releaseId }) => releaseId));
  if (protocol.scoring !== "sum-pointwise-log-predictive-density" ||
      releases.some((pin) => !resolved.some((release) => release.id === pin.id &&
        release.snapshotSha256 === pin.snapshotSha256 && release.domainId === domainId))) {
    throw new KnowledgeWriteError(422, "Use a saved Gaussian holdout with exact releases in the study's domain.");
  }
  const evidence = [...new Set([...(plan.numerator.trainingEvidenceIds ?? []),
    ...(plan.denominator.trainingEvidenceIds ?? []), ...plan.holdoutEvidenceIds])]
    .map((id): EvidenceRecordReference => ({ id, kind: "dataset-derived-observation" }));
  const measurementValidations = await Promise.all((selector.measurementValidations ?? []).map(async (pin) => {
    const { snapshot } = await getMeasurementValidation(client, pin.id, pin.version);
    const release = resolved.find((release) => isDeepStrictEqual(snapshot.release,
      { id: release.id, snapshotSha256: release.snapshotSha256 }));
    if (!release) throw new KnowledgeWriteError(422, "Cite measurement reviews for an exact evaluated release.");

    // The holdout service already required exactly one compatible channel per row in each release.
    const channel = gaussianHoldoutProtocol(snapshot.measurement);
    if (!protocol.measurements.some((measurement) => isDeepStrictEqual(measurement, channel))) {
      throw new KnowledgeWriteError(422, "Cite measurement reviews for a channel used to score a held-out outcome.");
    }
    const channelLabel = snapshot.measurement.contextRowKey ?? snapshot.measurement.coverage?.target?.geography.code;
    return { id: pin.id, version: pin.version, releaseTitle: release.title, quantity: snapshot.intendedUse.quantity,
      status: snapshot.status, ...(channelLabel && { channelLabel }) };
  }));
  const basis = { kind: "held-out-comparison" as const, id, title: archive.title,
    snapshotSha256: fingerprintSnapshot(archive.snapshot), numerator: releases[0], denominator: releases[1],
    ...(measurementValidations.length && { measurementValidations }) };
  return { basis, releases, evidence, outcomeTarget: protocol.holdout[0].target };
}

export function readHoldoutFindingSelector(input: Record<string, unknown>) {
  checkFields(input, ["kind", "id", "measurementValidations"], "Holdout finding reference");
  const measurementValidations = input.measurementValidations === undefined ? [] :
    list(input, "measurementValidations", readMeasurementValidationPin);
  if (new Set(measurementValidations.map(({ id, version }) => `${id}/${version}`)).size !== measurementValidations.length) {
    throw new KnowledgeWriteError(400, "Supply distinct measurement validation pins.");
  }
  return { id: uuid(input, "id"), measurementValidations };
}

export type HoldoutFindingBasis = Awaited<ReturnType<typeof resolveHoldoutFinding>>["basis"];
