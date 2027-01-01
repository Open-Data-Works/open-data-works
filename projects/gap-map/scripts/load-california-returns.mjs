#!/usr/bin/env node
// What California's city and county pension plans earned and what running them cost, from the State
// Controller's files (core/src/california-returns.ts, docs/research/california-pension-returns).
// Three steps, by hand, once a year:
//
//   node projects/gap-map/scripts/load-california-returns.mjs download --raw DIR
//       one request at a time through the shared polite fetcher (robots.txt first; the first refusal
//       ends that host). Writes each file and DIR/files.json (address, time, sha256).
//   node projects/gap-map/scripts/load-california-returns.mjs build --raw DIR --rows DIR
//       --governments CSV [--out FILE]
//       writes workers/api/src/data/california-returns.json (the page reads it; no D1 table), and in
//       --rows one file per raw file with every row and column of it and the government's id. A system
//       the state marks City or County that is not in SYSTEMS stops the build. Nothing is posted.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-california-returns.mjs store
//       --raw DIR --rows DIR
//       stores each raw file byte for byte in R2 with a source_snapshots row, then the file built
//       from it, beside the state's other pension files (source state_pensions).
//
// The rows files stay in R2: they hold every column as published, such as the actuary's name.
// Needs the built core (pnpm turbo build --filter=@gap-map/core).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { fail, out, rawFiles, readGovernments } from "./lib/raw-files.mjs";
import {
  CALIFORNIA_RETURNS,
  PENSIONS_MAX_BYTES,
  PENSIONS_ROWS_SOURCE,
  PENSIONS_SOURCE,
  STATE_FILE_ROWS_BUILD,
  californiaOwner,
  checkCaliforniaNames,
  looksLikeStateFile,
  parseCaliforniaReturns,
  parseCsv,
} from "../core/dist/index.js";

const dataset = (id) => `https://bythenumbers.sco.ca.gov/resource/${id}.csv?$limit=1000000`;
/** Every table with one row per system and year. `use`: the ones the card reads. */
const FILES = [
  { file: "ca-returns.csv", id: "kkkd-2prb", use: "returns" },
  { file: "ca-returns-2003-2016.csv", id: "22d8-yd9n", use: "older_returns" },
  { file: "ca-additions.csv", id: "w4mn-kbdb", use: "additions" },
  { file: "ca-deductions.csv", id: "tghp-v9pz", use: "deductions" },
  { file: "ca-contributions.csv", id: "5kqd-v7x4" },
  { file: "ca-contributions-2003-2016.csv", id: "sp95-bxpv" },
  { file: "ca-funding.csv", id: "yp57-bgvx" },
  { file: "ca-funding-2003-2016.csv", id: "xd4u-ydgs" },
  { file: "ca-system-liability.csv", id: "k4qq-ch5x" },
].map((f) => ({ ...f, url: dataset(f.id) }));

const args = process.argv.slice(2);
const mode = args[0];
const raw = option(args, "raw", undefined);
const rowsDir = option(args, "rows", undefined);
if (!["download", "build", "store"].includes(mode) || !raw)
  fail("usage: load-california-returns.mjs download|build|store --raw DIR (see the file's header)");
if (mode !== "download" && !rowsDir) fail(`${mode} needs --rows DIR, the files with every column`);

const rowsFile = ({ file }) => file.replace(/\.csv$/, `-rows-v${STATE_FILE_ROWS_BUILD}.jsonl`);
const { manifest, read, download, store } = rawFiles({
  args,
  raw,
  files: FILES,
  maxBytes: PENSIONS_MAX_BYTES,
  looksRight: looksLikeStateFile,
});
if (mode === "download") await download();
if (mode === "store")
  await store({
    source: PENSIONS_SOURCE,
    rowsSource: PENSIONS_ROWS_SOURCE,
    build: STATE_FILE_ROWS_BUILD,
    rowsDir,
    rowsFile,
  });

if (mode === "build") {
  const govCsv = option(args, "governments", "");
  if (!govCsv) fail("build needs --governments CSV");
  mkdirSync(rowsDir, { recursive: true });
  const tables = new Map(
    FILES.map((f) => [
      f.file,
      parseCsv(
        read(f)
          .toString("utf8")
          .replace(/^\uFEFF/, ""),
      ),
    ]),
  );
  checkCaliforniaNames([...tables.values()]);
  const byName = new Map(
    readGovernments(govCsv)
      .filter((g) => g.fips_state === "06")
      .map((g) => [g.name, g.id]),
  );
  const governmentOf = (system) => {
    const owner = californiaOwner(system);
    if (!owner) return null;
    return byName.get(owner.name) ?? fail(`${system}: no "${owner.name}" in our list`);
  };

  for (const f of FILES) {
    const [columns, ...rows] = tables.get(f.file);
    const at = columns.indexOf("entity_name");
    if (at < 0) fail(`${f.file}: no entity_name column; the file changed`);
    const about = {
      source: PENSIONS_ROWS_SOURCE,
      state: "CA",
      terms: {
        ...CALIFORNIA_RETURNS.terms,
        page: `https://bythenumbers.sco.ca.gov/api/views/${f.id}.json`,
      },
      raw: { filename: f.file, ...manifest[f.file] },
      build: STATE_FILE_ROWS_BUILD,
      columns,
      rows: rows.length,
    };
    const body = rows.map((cells, i) =>
      JSON.stringify({ row: i + 2, government_id: governmentOf(cells[at]), cells }),
    );
    writeFileSync(join(rowsDir, rowsFile(f)), `${[JSON.stringify(about), ...body].join("\n")}\n`);
    const matched = rows.filter((c) => governmentOf(c[at])).length;
    out(`${rowsFile(f)}: ${rows.length} rows, ${matched} of a city or county`);
  }

  const used = FILES.filter((f) => f.use);
  const systems = parseCaliforniaReturns(
    Object.fromEntries(used.map((f) => [f.use, tables.get(f.file)])),
  );
  const governments = {};
  for (const [system, { years, no_income }] of [...systems].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!years.length) continue;
    const plan = { name: system, other: californiaOwner(system).body ? 1 : 0, years };
    if (no_income.length) plan.no_income = no_income;
    (governments[governmentOf(system)] ??= { plans: [] }).plans.push(plan);
  }
  const latest = Math.max(...[...systems.values()].flatMap((s) => s.years.map((y) => y[0])));
  const target = option(
    args,
    "out",
    fileURLToPath(new URL("../workers/api/src/data/california-returns.json", import.meta.url)),
  );
  const files = used.map((f) => ({ filename: f.file, ...manifest[f.file] }));
  const lines = Object.entries(governments).map(([id, g]) => `"${id}":${JSON.stringify(g)}`);
  writeFileSync(
    target,
    `{"source":${JSON.stringify(PENSIONS_SOURCE)},\n"files":${JSON.stringify(files)},\n"latest":${latest},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  out(`${lines.length} governments, ${systems.size} systems written to ${target}`);
}
