import type { DatasetRows, DatasetSourceColumns } from "./dataset-types";
import { KnowledgeWriteError } from "./write-input";

export function readPipeDelimitedRows(
  sourceText: string, { keyColumn, columns, missingTokens }: DatasetSourceColumns,
): DatasetRows {
  const [headerLine, ...lines] = sourceText.replace(/\r?\n$/, "").split(/\r?\n/);
  const headers = headerLine.split("|");
  const indices = new Map(headers.map((key, column) => [key, column]));
  const rowKeyIndex = indices.get(keyColumn);
  const missing = new Set(missingTokens);
  if (indices.size !== headers.length || headers.some((key) => !key || key !== key.trim()) ||
      rowKeyIndex === undefined || columns.some(({ key }) => !indices.has(key))) {
    throw new KnowledgeWriteError(422, "Source headers must be unique and include each declared column.");
  }
  if (lines.length < 1 || lines.length > 500 || lines.length * columns.length > 10_000) {
    throw new KnowledgeWriteError(400, "Ingest 1 to 500 source rows with up to 10,000 selected cells per version.");
  }
  const rows: DatasetRows = new Map();
  for (const [index, line] of lines.entries()) {
    const cells = line.split("|");
    const rowKey = cells[rowKeyIndex];
    const sourceLine = index + 2;
    if (cells.length !== headers.length || !rowKey || rowKey !== rowKey.trim() || rows.has(rowKey)) {
      throw new KnowledgeWriteError(422, `Source line ${sourceLine} requires a distinct row key and one cell per header.`);
    }
    rows.set(rowKey, new Map(columns.map(({ key, unit }) => {
      const columnIndex = indices.get(key)!;
      const rawValue = cells[columnIndex];
      const token = rawValue.trim();
      const value = missing.has(token) ? null : Number(token);
      if (value !== null && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token) || !Number.isFinite(value))) {
        throw new KnowledgeWriteError(422, `Source line ${sourceLine}, column ${key} requires a finite number or a declared missing token.`);
      }
      return [key, { rowKey, columnKey: key, sourceLine, sourceColumn: columnIndex + 1, rawValue, value, unit }];
    })));
  }
  return rows;
}
