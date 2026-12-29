import { createHash } from "node:crypto";
import provenance from "../../public/evidence/nyc-congestion-pricing/mta-january-2025-provenance.json";

const header = '"toll_10_minute_block","crz_total","excluded_total","source_rows","crz_rows","excluded_rows"';
const blockMillis = 10 * 60 * 1000;

export function replayNycCongestionObservations(csv: Uint8Array) {
  const hash = createHash("sha256").update(csv).digest("hex");
  if (hash !== provenance.sha256) throw new Error("MTA extract checksum mismatch.");

  const [columns, ...lines] = Buffer.from(csv).toString("utf8").trimEnd().split("\n");
  // Use UTC arithmetic on the source's local wall-clock labels. This January window has no DST transition.
  const start = Date.parse(provenance.period.startInclusive);
  const end = Date.parse(provenance.period.endExclusive);
  if (columns !== header || lines.length !== (end - start) / blockMillis) {
    throw new Error("MTA extract columns or interval coverage changed.");
  }

  const daily = new Map<string, { date: string; values: [number, number] }>();
  let sourceRows = 0;
  let total = 0;
  lines.forEach((line, index) => {
    const [timestamp, crz, excluded, rows, crzRows, excludedRows] = line.split(",").map((field) => field.slice(1, -1));
    const expected = new Date(start + index * blockMillis).toISOString().slice(0, -1);
    const counts = [crz, excluded, rows, crzRows, excludedRows].map((value) => /^\d+$/.test(value) ? Number(value) : NaN);
    const [crzCount, excludedCount, rowCount, crzRowCount, excludedRowCount] = counts;
    if (timestamp !== expected || !counts.every(Number.isSafeInteger) ||
      rowCount <= 0 || rowCount !== crzRowCount || rowCount !== excludedRowCount) {
      throw new Error(`MTA extract has incomplete or invalid coverage at ${expected}.`);
    }
    const date = timestamp.slice(0, 10);
    const day = daily.get(date) ?? { date, values: [0, 0] as [number, number] };
    day.values[0] += crzCount;
    day.values[1] += excludedCount;
    daily.set(date, day);
    total += crzCount;
    sourceRows += rowCount;
  });

  return { daily: [...daily.values()], total, average: total / daily.size, intervals: lines.length, sourceRows };
}
