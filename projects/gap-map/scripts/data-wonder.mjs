#!/usr/bin/env node
// The data-wonder index (task odw-data-wonder-index): how many distinct kinds of rare fact the
// directory's data holds. Definitions and statements live in core (core/src/data-wonder.ts); this
// script only prints the statements and turns their results into the dated baseline document.
//
// D1 is read through the Cloudflare D1 MCP tool (`d1_database_query`, database `civic-directory`),
// which runs one statement per call. Every statement is a read-only SELECT that returns one row.
//
//   1. node projects/gap-map/scripts/data-wonder.mjs --sql
//        prints `-- <name>` and one statement per family, then `-- table_rows`. Run each with
//        d1_database_query. The agenda statements read about 600k items (a few seconds each).
//   2. Save the rows as JSON: {"tableRows": {<the table_rows row>}, "results": [<each family's row>]}
//   3. node projects/gap-map/scripts/data-wonder.mjs --results <file.json> --date YYYY-MM-DD \
//        [--out docs/benchmarks/data-wonder-YYYY-MM-DD.md]
//        refuses a file missing any family or table, then writes the document (default path as
//        shown) and prints the index and facts per 100k rows.
//
// Never use the Cloudflare API `execute` tool for this (task brief); nothing here writes to D1.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MEASURED_TABLES,
  WONDER_QUERIES,
  WONDER_TABLE_ROWS_SQL,
  factsPer100kRows,
  wonderIndex,
  wonderReportMarkdown,
} from "../core/dist/index.js";

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

if (args.includes("--sql")) {
  const only = option("family");
  if (only && !(only in WONDER_QUERIES)) {
    fail(`unknown family ${only}; families: ${Object.keys(WONDER_QUERIES).join(", ")}`);
  }
  for (const [family, sql] of Object.entries(WONDER_QUERIES)) {
    if (only && family !== only) continue;
    process.stdout.write(`-- ${family}\n${sql};\n\n`);
  }
  if (!only) process.stdout.write(`-- table_rows\n${WONDER_TABLE_ROWS_SQL};\n`);
} else if (option("results")) {
  const date = option("date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) fail("--date YYYY-MM-DD is required");
  let input;
  try {
    input = JSON.parse(readFileSync(option("results"), "utf8"));
  } catch (err) {
    fail(`cannot read ${option("results")}: ${err.message}`);
  }
  const results = Array.isArray(input.results) ? input.results : [];
  const tableRows = input.tableRows ?? {};
  let markdown;
  try {
    markdown = wonderReportMarkdown({ date, results, tableRows });
  } catch (err) {
    fail(`refused: ${err.message}`);
  }
  const out = option("out") ?? join(repoRoot, "docs", "benchmarks", `data-wonder-${date}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, markdown);
  const idx = wonderIndex(results);
  const rows = MEASURED_TABLES.reduce((s, t) => s + Number(tableRows[t]), 0);
  process.stdout.write(
    `${JSON.stringify({
      out,
      index: Number(idx.index.toFixed(3)),
      families: idx.families,
      facts: idx.facts,
      factsPer100kRows: Number(factsPer100kRows(idx.facts, rows).toFixed(3)),
    })}\n`,
  );
} else {
  fail(
    "usage: data-wonder.mjs --sql [--family <id>]\n" +
      "       data-wonder.mjs --results <file.json> --date YYYY-MM-DD [--out <file.md>]",
  );
}
