import type { DatasetColumn, DatasetMetadata, DatasetObservations, DatasetTransformation,
  DerivedObservation, RawObservation } from "./dataset-types";
import { readPipeDelimitedRows } from "./pipe-delimited-observations";
import { readDailyCountWindow, readRollingDatasetWindow } from "./daily-count-window";
import { readSurveyRows } from "./survey-observations";
import { readObservationCoverage, readReferencePeriod } from "./variable-contract";
import { checkFields, choice, KnowledgeWriteError, list, object, slug, string } from "./write-input";

function tokens(value: unknown, key: string, allowEmptyToken = false): string[] {
  if (!Array.isArray(value) || value.length > 100 || value.some((token) =>
    typeof token !== "string" || token.length > 100 || token.includes("\u0000") || token !== token.trim() ||
    (!allowEmptyToken && token.length === 0))) {
    throw new KnowledgeWriteError(400, `${key} must be an array of up to 100 distinct text tokens.`);
  }
  if (new Set(value).size !== value.length) {
    throw new KnowledgeWriteError(400, `${key} must contain distinct tokens.`);
  }
  return value;
}

function datasetMetadata(value: unknown, sourceFormat: DatasetMetadata["sourceFormat"]): DatasetMetadata {
  const input = object(value);
  const sourceUrl = string(input, "sourceUrl", 2_000);
  if (!URL.canParse(sourceUrl) || !["https:", "http:"].includes(new URL(sourceUrl).protocol)) {
    throw new KnowledgeWriteError(400, "sourceUrl must be an HTTP or HTTPS URL.");
  }
  if (sourceFormat === "daily-count-window-v1" && new URL(sourceUrl).search) {
    throw new KnowledgeWriteError(400, "Use a stable catalog URL for a rolling dataset and record the bounded query separately.");
  }
  const keyColumn = string(input, "keyColumn", 100);
  const columns = list(input, "columns", (column) => ({
    key: string(column, "key", 100),
    label: string(column, "label", 250),
    unit: string(column, "unit", 100),
    coding: string(column, "coding", 1_000),
  }));
  const keys = new Set(columns.map(({ key }) => key));
  if (columns.length < 1 || columns.length > 100 || keys.size !== columns.length || keys.has(keyColumn)) {
    throw new KnowledgeWriteError(400, "Declare 1 to 100 distinct numeric columns, separate from the row key column.");
  }
  return {
    sourceUrl, keyColumn, columns, sourceFormat,
    ...(sourceFormat === "daily-count-window-v1" && { rollingWindow: readRollingDatasetWindow(input.rollingWindow) }),
    sourceRelease: string(input, "sourceRelease", 250),
    sourceSelection: string(input, "sourceSelection"),
    collectionPeriod: string(input, "collectionPeriod", 250),
    samplingMethod: string(input, "samplingMethod"),
    population: string(input, "population"),
    geographicScope: string(input, "geographicScope"),
    limitations: string(input, "limitations"),
    missingness: string(input, "missingness"),
    missingTokens: tokens(input.missingTokens, "missingTokens", true),
    ...(input.observationCoverage !== undefined && { observationCoverage: list(input, "observationCoverage", (entry) => {
      checkFields(entry, ["rowKey", "transformationSlug", "coverage", "collectionPeriod"], "Dataset observation coverage");
      return { rowKey: string(entry, "rowKey", 250), transformationSlug: slug(entry, "transformationSlug"),
        coverage: readObservationCoverage(entry.coverage),
        ...(entry.collectionPeriod !== undefined && { collectionPeriod: readReferencePeriod(entry.collectionPeriod, "Collection period") }) };
    }) }),
  };
}

function readTransformations(value: unknown, columns: DatasetColumn[]) {
  const units = new Map(columns.map(({ key, unit }) => [key, unit]));
  const transformations = list({ transformations: value }, "transformations", (entry): DatasetTransformation => {
    const kind = choice(entry, "kind", ["percent-of-total", "identity"] as const);
    if (entry.version !== 1) throw new KnowledgeWriteError(400, `${kind} requires transformation version 1.`);
    const base = { slug: slug(entry), version: 1 as const, label: string(entry, "label", 250), rationale: string(entry, "rationale") };
    if (kind === "identity") {
      checkFields(entry, ["slug", "kind", "version", "label", "rationale", "column"], "Transformation");
      const column = string(entry, "column", 100);
      if (!units.has(column)) throw new KnowledgeWriteError(422, "An identity transformation requires a declared input column.");
      return { ...base, kind, column };
    }
    checkFields(entry, ["slug", "kind", "version", "label", "rationale", "numerator", "total", "exclusions"], "Transformation");
    const numerator = tokens(entry.numerator, "numerator");
    const exclusions = tokens(entry.exclusions, "exclusions");
    const total = string(entry, "total", 100);
    const unit = units.get(total);
    const inputs = [...numerator, total, ...exclusions];
    if (!unit || numerator.length === 0 || new Set(inputs).size !== inputs.length ||
        inputs.some((key) => units.get(key) !== unit)) {
      throw new KnowledgeWriteError(422, "A percentage requires distinct declared input columns with the same unit.");
    }
    return { ...base, kind, numerator, total, exclusions };
  });
  if (transformations.length > 20 || new Set(transformations.map((entry) => entry.slug)).size !== transformations.length) {
    throw new KnowledgeWriteError(400, "Supply up to 20 transformations with distinct slugs.");
  }
  return transformations;
}

function deriveObservation(
  rowKey: string, row: Map<string, RawObservation>, transformation: DatasetTransformation,
): DerivedObservation {
  const { slug: transformationSlug, version: transformationVersion } = transformation;
  const reference = { rowKey, transformationSlug, transformationVersion };
  if (transformation.kind === "identity") {
    const { columnKey, value, unit } = row.get(transformation.column)!;
    const base = { ...reference, unit, inputs: [{ rowKey, columnKey }] };
    return value === null ? { ...base, value, missingReason: "missing-input" } : { ...base, value };
  }
  const { numerator, total, exclusions } = transformation;
  const columns = [...numerator, total, ...exclusions];
  const inputs = columns.map((columnKey) => ({ rowKey, columnKey }));
  const base = { ...reference, unit: "percent", inputs };
  const values = columns.map((columnKey) => row.get(columnKey)!.value);
  if (values.some((value) => value === null)) return { ...base, value: null, missingReason: "missing-input" };
  const sum = (keys: string[]) => keys.reduce((result, key) => result + row.get(key)!.value!, 0);
  const count = sum(numerator);
  const denominator = row.get(total)!.value! - sum(exclusions);
  if (values.some((value) => value! < 0) || !Number.isFinite(count) || !Number.isFinite(denominator) || count > denominator) {
    throw new KnowledgeWriteError(422, `Row ${rowKey} has inconsistent counts for transformation ${transformationSlug}.`);
  }
  if (denominator === 0) return { ...base, value: null, missingReason: "zero-denominator" };
  return { ...base, value: (count / denominator) * 100 };
}

export function ingestDatasetObservations(input: Record<string, unknown>): DatasetObservations {
  const sourceText = input.sourceText;
  if (typeof sourceText !== "string" || sourceText.length < 1 || sourceText.length > 250_000 || sourceText.includes("\u0000")) {
    throw new KnowledgeWriteError(400, "sourceText must contain 1 to 250,000 characters.");
  }
  const sourceFormat = input.sourceAdapter === undefined ? "pipe-delimited" :
    choice(input, "sourceAdapter", ["pipe-delimited", "survey-jsonl-v1", "daily-count-window-v1"] as const);
  const metadata = datasetMetadata(input.metadata, sourceFormat);
  const transformations = readTransformations(input.transformations, metadata.columns);
  const readRows = { "survey-jsonl-v1": readSurveyRows, "pipe-delimited": readPipeDelimitedRows,
    "daily-count-window-v1": readDailyCountWindow }[sourceFormat];
  const rows = readRows(sourceText, metadata);
  const coverageKey = (rowKey: string, transformationSlug: string) => JSON.stringify([rowKey, transformationSlug]);
  const coverageByObservation = new Map((metadata.observationCoverage ?? []).map((entry) =>
    [coverageKey(entry.rowKey, entry.transformationSlug), entry]));
  const transformationSlugs = new Set(transformations.map(({ slug }) => slug));
  if (coverageByObservation.size !== (metadata.observationCoverage?.length ?? 0) ||
      metadata.observationCoverage?.some(({ rowKey, transformationSlug }) => !rows.has(rowKey) || !transformationSlugs.has(transformationSlug))) {
    throw new KnowledgeWriteError(422, "Declare coverage once per existing dataset row and transformation.");
  }
  const rawObservations = [...rows.values()].flatMap((row) => [...row.values()]);
  const derivedObservations = [...rows].flatMap(([rowKey, row]) => transformations.map((transformation) => {
    const observation = deriveObservation(rowKey, row, transformation);
    const scope = coverageByObservation.get(coverageKey(rowKey, transformation.slug));
    return { ...observation, ...(scope && { coverage: scope.coverage }),
      ...(scope?.collectionPeriod && { collectionPeriod: scope.collectionPeriod }) };
  }));
  return { sourceText, metadata, transformations, rawObservations, derivedObservations };
}
