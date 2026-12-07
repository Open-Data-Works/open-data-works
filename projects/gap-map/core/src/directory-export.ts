// The public website directory as files: CSV and JSON, one row per government, with provenance.
//
// Read-only and pure: rows come from the ops query `ops/queries/30-export-directory.sql` (run page
// by page through the D1 MCP and saved to files), and scripts/export-directory.mjs turns the saved
// pages into directory.csv and directory.json. Nothing here touches D1, R2 or the network.

import { WEBSITE_STATUSES } from "./website-absence.js";
import type { WebsiteStatus } from "./website-absence.js";

/** The export's columns, in file order. Must equal the export query's SELECT list (tested). */
export const EXPORT_COLUMNS = [
  "government_id",
  "name",
  "gov_type",
  "state",
  "county_name",
  "fips_state",
  "fips_county",
  "fips_place",
  "population",
  "is_active",
  "website_status",
  "website_url",
  "candidate_id",
  "candidate_source",
  "candidate_verdict",
  "verified_at",
  "checked_at",
  "registry_snapshot_id",
] as const;

export type ExportColumn = (typeof EXPORT_COLUMNS)[number];
export type ExportValue = string | number | null;
export type ExportRow = Record<ExportColumn, ExportValue>;

/** Largest page the export query returns; a full page means there may be more. */
export const EXPORT_PAGE_MAX = 1000;

const STATUS_SET: ReadonlySet<string> = new Set(WEBSITE_STATUSES);

export class ExportError extends Error {
  override name = "ExportError";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The rows inside one saved query result, whatever shape it was saved in: a bare array of rows,
 * a D1 result (`{ results: [...] }`), or an array of D1 results (the D1 MCP tool's shape).
 */
export function extractRows(input: unknown): unknown[] {
  if (isRecord(input)) {
    if (Array.isArray(input.results)) return input.results;
    if (isRecord(input.result) || Array.isArray(input.result)) return extractRows(input.result);
    throw new ExportError("expected an array of rows or a { results: [...] } object");
  }
  if (!Array.isArray(input)) throw new ExportError("expected an array of rows");
  if (input.every((x) => isRecord(x) && Array.isArray(x.results)))
    return input.flatMap((x) => (x as { results: unknown[] }).results);
  return input;
}

function checkValue(col: ExportColumn, v: unknown, where: string): ExportValue {
  if (v === undefined) throw new ExportError(`${where}: missing column ${col}`);
  if (v === null || typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  throw new ExportError(`${where}: column ${col} has a ${typeof v}, expected text, number or null`);
}

/**
 * Validates rows from the export query and returns them merged: every column present (no
 * extras), a known website status, a website only when found, one row per government (an exact
 * duplicate from overlapping pages is dropped; a conflicting one is an error), sorted by id.
 */
export function mergeExportRows(pages: unknown[][]): ExportRow[] {
  const byId = new Map<string, ExportRow>();
  const want: ReadonlySet<string> = new Set(EXPORT_COLUMNS);
  pages.forEach((rows, p) =>
    rows.forEach((raw, i) => {
      const where = `page ${p + 1} row ${i + 1}`;
      if (!isRecord(raw)) throw new ExportError(`${where}: not an object`);
      const extra = Object.keys(raw).filter((k) => !want.has(k));
      if (extra.length) throw new ExportError(`${where}: unexpected column(s) ${extra.join(", ")}`);
      const row = Object.fromEntries(
        EXPORT_COLUMNS.map((c) => [c, checkValue(c, raw[c], where)]),
      ) as ExportRow;
      const id = row.government_id;
      if (typeof id !== "string" || id === "")
        throw new ExportError(`${where}: government_id must be non-empty text`);
      if (typeof row.website_status !== "string" || !STATUS_SET.has(row.website_status))
        throw new ExportError(
          `${where}: website_status ${String(row.website_status)} is not one of ${WEBSITE_STATUSES.join(", ")}`,
        );
      if ((row.website_status === "found") !== (row.website_url !== null))
        throw new ExportError(`${where}: website_url must be set exactly when status is found`);
      const seen = byId.get(id);
      if (seen && JSON.stringify(seen) !== JSON.stringify(row))
        throw new ExportError(`${where}: government ${id} appears twice with different values`);
      byId.set(id, row);
    }),
  );
  return [...byId.values()].sort((a, b) =>
    (a.government_id as string) < (b.government_id as string) ? -1 : 1,
  );
}

function csvCell(v: ExportValue): string {
  if (v === null) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV: a header line, CRLF line ends, fields quoted only when needed, null as empty. */
export function toCsv(rows: readonly ExportRow[]): string {
  const lines = [EXPORT_COLUMNS.join(",")];
  for (const r of rows) lines.push(EXPORT_COLUMNS.map((c) => csvCell(r[c])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

export interface ExportSummary {
  governments: number;
  active: number;
  /** Active governments by website status. */
  by_status: Record<WebsiteStatus, number>;
  /** Active governments with a found website, by the source of the accepted candidate. */
  found_by_source: Record<string, number>;
  /**
   * Found websites (any government) whose candidate is not `accepted`: the directory says found
   * but verification never accepted it. Should be 0; anything else is a data issue for lane A.
   */
  found_not_accepted: string[];
}

export function summarizeExport(rows: readonly ExportRow[]): ExportSummary {
  const by_status = Object.fromEntries(WEBSITE_STATUSES.map((s) => [s, 0])) as Record<
    WebsiteStatus,
    number
  >;
  const found_by_source: Record<string, number> = {};
  const found_not_accepted: string[] = [];
  let active = 0;
  for (const r of rows) {
    if (r.website_status === "found" && r.candidate_verdict !== "accepted")
      found_not_accepted.push(r.government_id as string);
    if (r.is_active !== 1) continue;
    active++;
    by_status[r.website_status as WebsiteStatus]++;
    if (r.website_status === "found") {
      const src = typeof r.candidate_source === "string" ? r.candidate_source : "unknown";
      found_by_source[src] = (found_by_source[src] ?? 0) + 1;
    }
  }
  return { governments: rows.length, active, by_status, found_by_source, found_not_accepted };
}

/** The JSON file: metadata, the summary, the column list and the rows as objects. */
export function toJson(rows: readonly ExportRow[], generatedAt: string): string {
  const doc = {
    generated_at: generatedAt,
    query: "ops/queries/30-export-directory.sql",
    columns: EXPORT_COLUMNS,
    summary: summarizeExport(rows),
    rows,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}
