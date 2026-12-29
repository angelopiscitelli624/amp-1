import type { DatasetEvidence } from "./dataset-evidence-types";
import { independentMeasurementFields, readIndependentMeasurementChannel } from "./gaussian-measurement";
import { measurementObservationIssue } from "./gaussian-observations";
import type { Graph } from "./graph-types";
import type { OrdinalMeasurement } from "./measurement-model-types";
import type { MeasurementChannel } from "./structural-model-types";
import { checkFields, finiteNumber, KnowledgeWriteError, list, object, string } from "./write-input";

export function readOrdinalMeasurement(graph: Graph, value: unknown): OrdinalMeasurement {
  const input = object(value);
  checkFields(input, [...independentMeasurementFields, "categories", "thresholds"], "Ordinal measurement model channel");
  const categories = list(input, "categories", (category) => {
    checkFields(category, ["code", "label"], "Ordinal category");
    const code = finiteNumber(category, "code");
    if (!Number.isSafeInteger(code)) throw new KnowledgeWriteError(400, "Ordinal category codes must be safe integers.");
    return { code, label: string(category, "label", 250) };
  });
  if (categories.length < 2 || categories.length > 20 ||
      new Set(categories.map(({ code }) => code)).size !== categories.length ||
      new Set(categories.map(({ label }) => label)).size !== categories.length) {
    throw new KnowledgeWriteError(400, "Supply 2 to 20 ordered categories with distinct codes and labels.");
  }
  const thresholds = input.thresholds;
  if (!Array.isArray(thresholds) || thresholds.length !== categories.length - 1 ||
      thresholds.some((threshold, index) => typeof threshold !== "number" || !Number.isFinite(threshold) ||
        (index > 0 && threshold <= thresholds[index - 1]))) {
    throw new KnowledgeWriteError(400, "Supply one strictly increasing finite threshold between each pair of ordered categories.");
  }
  const loading = input.loading === undefined ? 1 : finiteNumber(input, "loading");
  if (loading <= 0) throw new KnowledgeWriteError(400, "Ordinal measurement loading must be positive.");
  return { ...readIndependentMeasurementChannel(graph, input), categories, thresholds,
    intercept: input.intercept === undefined ? 0 : finiteNumber(input, "intercept"), loading };
}

export function ordinalObservationIssue(measurement: MeasurementChannel & Pick<OrdinalMeasurement, "categories">, record: DatasetEvidence) {
  const issue = measurementObservationIssue(measurement, record);
  if (issue) return issue;
  if (record.transformation.kind !== "identity") return "must preserve an original ordinal response code.";
  if (!measurement.categories.some(({ code }) => code === record.observation.value)) {
    return "must have a response code declared in the ordinal measurement.";
  }
}

export function ordinalResponseInterval({ categories, thresholds }: OrdinalMeasurement, code: number) {
  const index = categories.findIndex((category) => category.code === code);
  return { category: categories[index], lower: thresholds[index - 1] ?? null, upper: thresholds[index] ?? null };
}

export function resolveOrdinalMeasurement<Channel extends OrdinalMeasurement>(channels: Channel[], record: DatasetEvidence) {
  const matches = channels.filter((channel) => !measurementObservationIssue(channel, record));
  if (matches.length > 1) return { issue: "matches more than one ordinal measurement channel." };
  const channel = matches[0];
  if (!channel) return { issue: "must match a released ordinal measurement definition, revision, unit, and coverage." };
  const issue = ordinalObservationIssue(channel, record);
  return issue ? { issue } : { channel };
}
