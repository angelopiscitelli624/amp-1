import type { DatasetRows, DatasetSourceColumns } from "./dataset-types";
import { KnowledgeWriteError } from "./write-input";

type SurveyCell = { value: unknown; rawValue: string };

function readSurveyLine(line: string, sourceLine: number): (SurveyCell | null)[] {
  let row: unknown;
  try {
    row = JSON.parse(line, (key, value: unknown, context?: { source?: string }) => {
      if (key === "") return value;
      // Retain the original scalar token, including numeric exponents and escaped missing codes.
      return context?.source === undefined ? null : { value, rawValue: context.source };
    });
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    throw new KnowledgeWriteError(422, `Survey source line ${sourceLine} must be valid JSON.`);
  }
  if (!Array.isArray(row)) {
    throw new KnowledgeWriteError(422, `Survey source line ${sourceLine} must be a JSON array.`);
  }
  return row;
}

export function readSurveyRows(
  sourceText: string, { columns, missingTokens }: DatasetSourceColumns,
): DatasetRows {
  const lines = sourceText.replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.length > 500 || lines.length * columns.length > 10_000) {
    throw new KnowledgeWriteError(400, "Ingest up to 500 survey rows with up to 10,000 selected cells per version.");
  }
  const missing = new Set(missingTokens);
  const rows: DatasetRows = new Map();
  for (const [index, line] of lines.entries()) {
    const sourceLine = index + 1;
    const cells = readSurveyLine(line, sourceLine);
    const rowKey = cells[0]?.value;
    if (cells.length !== columns.length + 1 || typeof rowKey !== "string" ||
        !rowKey || rowKey !== rowKey.trim() || rowKey.length > 250 || rowKey.includes("\u0000") || rows.has(rowKey)) {
      throw new KnowledgeWriteError(422,
        `Survey source line ${sourceLine} requires a distinct row key and one cell per declared column.`);
    }
    rows.set(rowKey, new Map(columns.map(({ key, unit }, columnIndex) => {
      const cell = cells[columnIndex + 1];
      const response = cell?.value;
      const value = typeof response === "string" && missing.has(response) ? null : response;
      if (!cell || (value !== null && (typeof value !== "number" || !Number.isFinite(value)))) {
        throw new KnowledgeWriteError(422,
          `Survey source line ${sourceLine}, column ${key} requires a finite JSON number, null, or a declared missing token.`);
      }
      return [key, { rowKey, columnKey: key, sourceLine, sourceColumn: columnIndex + 2,
        rawValue: cell.rawValue, value, unit }];
    })));
  }
  return rows;
}
