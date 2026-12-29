import type { DatasetMetadata, DatasetRows } from "./dataset-types";
import { readReferencePeriod } from "./variable-contract";
import { checkFields, choice, KnowledgeWriteError, object, slug, string } from "./write-input";

const day = 86_400_000;
export const dailyCountMean = "mean-daily-count";

export function rollingQueryScope(window: { queryUrl: string; period: { start: string; end: string } }) {
  const url = new URL(window.queryUrl);
  const bounds = url.searchParams.get("$where")?.match(/^([a-z_][a-z0-9_]*)\s*>=\s*'([^']+)'\s+AND\s+\1\s*<\s*'([^']+)'$/i);
  const after = new Date(Date.parse(window.period.end) + day).toISOString().slice(0, 10);
  if (url.searchParams.getAll("$where").length !== 1 || bounds?.[2] !== `${window.period.start}T00:00:00` ||
      bounds[3] !== `${after}T00:00:00`) {
    throw new KnowledgeWriteError(422, "The observed count query must apply exactly its declared inclusive start and exclusive end filter.");
  }
  url.searchParams.delete("$where");
  url.searchParams.delete("$limit");
  url.searchParams.sort();
  url.hash = "";
  return `${bounds[1].toLowerCase()}:${url.href}`;
}

export function readRollingDatasetWindow(value: unknown) {
  const input = object(value);
  checkFields(input, ["series", "period", "timeZone", "queryUrl", "kind"], "Rolling dataset window");
  const queryUrl = string(input, "queryUrl", 2000);
  if (!URL.canParse(queryUrl) || new URL(queryUrl).protocol !== "https:") {
    throw new KnowledgeWriteError(400, "Use an HTTPS endpoint or fixture URI for the bounded extract.");
  }
  const series = slug(input, "series");
  const resource = /^\/resource\/([a-z0-9]{4}-[a-z0-9]{4})\.(?:csv|json)$/.exec(new URL(queryUrl).pathname);
  if (resource && series !== resource[1]) throw new KnowledgeWriteError(422, "The rolling series must identify its source resource.");
  const timeZone = string(input, "timeZone", 100);
  try {
    new Intl.DateTimeFormat("sv-SE", { timeZone });
  } catch {
    throw new KnowledgeWriteError(400, "Supply a valid time zone for the source's local dates.");
  }
  const window = { series, period: readReferencePeriod(input.period, "Rolling dataset period"),
    timeZone, queryUrl, kind: choice(input, "kind", ["observed", "fixture"]) };
  if (window.kind === "observed") rollingQueryScope(window);
  return window;
}

export function readDailyCountWindow(sourceText: string, metadata: DatasetMetadata): DatasetRows {
  const window = metadata.rollingWindow!;
  let rows: unknown;
  try {
    rows = JSON.parse(sourceText);
  } catch {
    throw new KnowledgeWriteError(422, "The daily count extract must contain a JSON array.");
  }
  const start = Date.parse(window.period.start);
  const end = Date.parse(window.period.end);
  const dates = (end - start) / day + 1;
  if (!Array.isArray(rows) || dates > 31 || rows.length !== dates || metadata.columns.length !== 1 ||
      metadata.columns[0].key !== dailyCountMean || metadata.keyColumn === dailyCountMean) {
    throw new KnowledgeWriteError(422, "A daily count extract requires all dates in a window of up to 31 days and one mean-count column.");
  }
  const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: window.timeZone, dateStyle: "short" });
  const startOfLocalDate = (utcDay: number) => {
    const date = new Date(utcDay).toISOString().slice(0, 10);
    let before = utcDay - day;
    let after = utcDay + day;
    while (after - before > 60_000) {
      const middle = Math.floor((after + before) / 120_000) * 60_000;
      if (localDate.format(middle) < date) before = middle;
      else after = middle;
    }
    return after;
  };
  let total = 0;
  for (const [index, row] of rows.entries()) {
    const utcDay = start + index * day;
    const date = new Date(utcDay).toISOString().slice(0, 10);
    const input = object(row);
    const fields = ["entries", "observed_blocks", "source_rows", "valid_rows"];
    const [entries, blocks, sourceRows, validRows] = fields.map((key) =>
      typeof input[key] === "string" && /^\d+$/.test(input[key]) ? Number(input[key]) : NaN);
    // The source timestamps are floating local labels. Repeated fall-back labels are counted once.
    const expectedBlocks = Math.min(144, (startOfLocalDate(utcDay + day) - startOfLocalDate(utcDay)) / 600_000);
    if (input.day !== `${date}T00:00:00.000` || ![entries, blocks, sourceRows, validRows].every(Number.isSafeInteger) ||
        blocks !== expectedBlocks || sourceRows < blocks || validRows !== sourceRows) {
      throw new KnowledgeWriteError(422, `Missing, duplicate, or incomplete daily count evidence for ${date}.`);
    }
    total += entries;
  }
  if (!Number.isSafeInteger(total)) throw new KnowledgeWriteError(422, "The daily count total exceeds safe integer precision.");
  const { key: columnKey, unit } = metadata.columns[0];
  // The aggregate is derived from the entire source array, not a single physical source cell.
  const value = total / dates;
  return new Map([[metadata.keyColumn, new Map([[columnKey, {
    rowKey: metadata.keyColumn, columnKey, sourceLine: 1, sourceColumn: 1, rawValue: String(value), value, unit,
  }]])]]);
}
