import type { DatasetEvidence } from "./dataset-evidence-types";
import { measurementObservationIssue, measurementSignature } from "./gaussian-observations";
import type { OrdinalMeasurement } from "./measurement-model-types";
import { ordinalObservationIssue } from "./ordinal-measurement";
import type { GaussianMeasurement } from "./structural-model-types";

export function hasMixedMeasurementChannels(snapshot: {
  gaussianMeasurements?: GaussianMeasurement[] | null; ordinalMeasurements?: OrdinalMeasurement[] | null;
}) {
  return Boolean(snapshot.gaussianMeasurements?.length && snapshot.ordinalMeasurements?.length);
}

export function resolveMixedMeasurement<Gaussian extends GaussianMeasurement, Ordinal extends OrdinalMeasurement>(
  gaussian: Gaussian[], ordinal: Ordinal[], record: DatasetEvidence,
) {
  const gaussianMatches = gaussian.filter((channel) => !measurementObservationIssue(channel, record));
  const ordinalMatches = ordinal.filter((channel) => !measurementObservationIssue(channel, record));
  const count = gaussianMatches.length + ordinalMatches.length;
  if (!count) return { issue: "must match a released measurement definition, revision, unit, and coverage." };
  if (count !== 1) return { issue: "matches more than one released measurement channel." };
  const [channel] = ordinalMatches;
  if (channel) {
    const issue = ordinalObservationIssue(channel, record);
    return issue ? { issue } : { kind: "ordinal" as const, channel };
  }
  return { kind: "gaussian" as const, channel: gaussianMatches[0] };
}

export function mixedMeasurementSignature(match: ReturnType<typeof resolveMixedMeasurement>) {
  if (!match.kind) return undefined;
  if (match.kind === "gaussian") return JSON.stringify([match.kind, measurementSignature(match.channel)]);
  const { categories, thresholds } = match.channel;
  // Ordinal probit fixes the latent response error variance at one.
  return JSON.stringify([match.kind, measurementSignature({ ...match.channel, variance: 1 }),
    categories.map(({ code, label }) => [code, label]), thresholds]);
}

export function mixedObservationSourceKeys(record: DatasetEvidence) {
  return record.observation.inputs.map(({ rowKey, columnKey }) => JSON.stringify([record.dataset.id, rowKey, columnKey]));
}
