/**
 * Every row and column of a state's file, as the state wrote them, with the government we matched
 * beside each row. The cards show a few of these columns; the rest (tax by purpose, debt, districts,
 * taxable value) stay here for later questions, so no one has to read the workbooks again. Built by
 * scripts/load-state-files.mjs and kept in R2 only, never in git and never served.
 * @module
 */
import {
  cellText,
  type SheetValues,
  type SourceTerms,
  type StateFileProvenance,
} from "./state-file-match.js";

/** Bump when the lines below change shape: it is in the file's name, and a stored file never changes. */
export const STATE_FILE_ROWS_BUILD = 1;

export interface StateFileTable {
  /** What stands above the header: titles, dates and the state's own notes. */
  notes: string[];
  columns: string[];
  rows: { row: number; cells: (string | number | null)[] }[];
}

/**
 * A sheet's table with every column. `isHeader` finds the header row; `stack` is how many rows above
 * it belong to the header ("Pay 2026" over "Certified" over "Levy"). A column without a name that
 * holds values is named by its place, and a name used twice is numbered, so none is lost. `isHeader`
 * null: a sheet known to have no header, so every row is kept.
 */
export function stateFileTable(
  sheet: SheetValues,
  isHeader: ((names: readonly string[]) => boolean) | null,
  stack = 0,
): StateFileTable {
  const texts = sheet.map((r) => Array.from(r ?? [], cellText));
  const head = isHeader ? texts.findIndex(isHeader) : -1;
  if (isHeader && head < 0) throw new Error("no header row");
  const body = sheet
    .slice(head + 1)
    .map((cells, i) => ({ row: head + 2 + i, cells: Array.from(cells ?? [], (v) => v ?? null) }))
    .filter((r) => r.cells.some((v) => cellText(v) !== ""));
  const width = body.reduce((n, r) => Math.max(n, r.cells.length), texts[head]?.length ?? 0);
  const seen = new Map<string, number>();
  const columns = Array.from({ length: width }, (_, i) => {
    const name =
      texts
        .slice(Math.max(0, head - stack), head + 1)
        .map((r) => r[i] ?? "")
        .filter(Boolean)
        .join(" ") || `column ${i + 1}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n > 1 ? `${name} (${n})` : name;
  });
  return {
    notes: texts
      .slice(0, Math.max(0, head - stack))
      .map((r) => r.filter(Boolean).join(" "))
      .filter(Boolean),
    columns,
    rows: body,
  };
}

/** The file's lines: what it was built from and its tables, then one line per row. */
export function* stateFileRowLines(
  about: { source: string; state: string; terms?: SourceTerms; raw: StateFileProvenance },
  tables: ReadonlyMap<string, StateFileTable>,
  governmentOf: (sheet: string, get: (column: string) => string) => string | null,
): Generator<string> {
  yield JSON.stringify({
    ...about,
    build: STATE_FILE_ROWS_BUILD,
    tables: [...tables].map(([sheet, t]) => ({
      sheet,
      notes: t.notes,
      columns: t.columns,
      rows: t.rows.length,
    })),
  });
  for (const [sheet, t] of tables)
    for (const { row, cells } of t.rows)
      yield JSON.stringify({
        sheet,
        row,
        government_id: governmentOf(sheet, (column) => cellText(cells[t.columns.indexOf(column)])),
        cells,
      });
}
