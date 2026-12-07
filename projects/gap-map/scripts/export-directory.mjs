#!/usr/bin/env node
// Writes the website directory as directory.csv and directory.json, one row per government with
// its website, status and provenance. Read-only: it reads saved query results from disk and
// writes two files; it never calls the api, D1, R2 or the network, and publishes nothing.
//
// 1. Read the pages with the D1 MCP tool (`d1_database_query`, database civic-directory):
//      node projects/gap-map/ops/render.mjs export-directory
//    params ["", "1000"] for the first page, then [<last government_id>, "1000"] until a page
//    has fewer than 1000 rows. Save each result as JSON in one folder (page-001.json, ...).
// 2. node projects/gap-map/scripts/export-directory.mjs PAGES_DIR --expect N [--out DIR]
//      [--as-of ISO]
//    --expect N (required) is SELECT COUNT(*) FROM governments: the export fails unless the pages
//    hold exactly N governments, which catches a page that was never saved or a loop that
//    stopped early.
//
// The script checks every row (columns, statuses, one row per government), merges the pages,
// and prints a summary. Requires core's build (pnpm turbo build --filter=@gap-map/core).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExportError, extractRows, mergeExportRows, toCsv, toJson } from "../core/dist/index.js";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const dir = args[0];
const expect = Number(opt("expect", ""));
if (!dir || dir.startsWith("--") || !Number.isInteger(expect) || expect < 1) {
  process.stderr.write(
    "usage: export-directory.mjs PAGES_DIR --expect N [--out DIR] [--as-of ISO]\n",
  );
  process.exit(2);
}
const out = opt("out", "export");
const asOf = opt("as-of", new Date().toISOString());

try {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  if (files.length === 0) throw new ExportError(`no .json page files in ${dir}`);
  const pages = files.map((f) => {
    try {
      return extractRows(JSON.parse(readFileSync(join(dir, f), "utf8")));
    } catch (err) {
      throw new ExportError(`${f}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  const rows = mergeExportRows(pages);
  if (rows.length !== expect)
    throw new ExportError(`expected ${expect} governments, the pages hold ${rows.length}`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "directory.csv"), toCsv(rows));
  const json = toJson(rows, asOf);
  writeFileSync(join(out, "directory.json"), json);
  const { summary } = JSON.parse(json);
  if (summary.found_not_accepted.length)
    process.stderr.write(
      `warning: ${summary.found_not_accepted.length} found website(s) rest on a candidate that is not accepted (see candidate_verdict): ${summary.found_not_accepted.join(", ")}\n`,
    );
  process.stdout.write(`${JSON.stringify({ pages: files.length, out, ...summary })}\n`);
} catch (err) {
  process.stderr.write(`export failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
