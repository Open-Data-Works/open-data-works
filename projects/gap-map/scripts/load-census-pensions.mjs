#!/usr/bin/env node
// How local pension money is invested, from the Census Bureau's Annual Survey of Public Pensions,
// 1993 on (core/src/census-pensions.ts, docs/research/census-pensions/README.md). Three steps, by
// hand, once a year:
//
//   node projects/gap-map/scripts/load-census-pensions.mjs download --raw DIR
//       one request at a time through the shared polite fetcher (robots.txt first; the first refusal
//       ends that host). Writes each file and DIR/files.json (address, time, sha256).
//   node projects/gap-map/scripts/load-census-pensions.mjs build --raw DIR --rows DIR --governments CSV
//       [--out FILE] [--left-out FILE]
//       writes workers/api/src/data/census-pensions.json (the page reads it; no D1 table), and in
//       --rows one file per data file with every row and column of it, the government's id, the
//       plan's id and the year. --governments is the Census GUS "General Purpose" sheet as CSV.
//       --left-out lists every local plan that is not on a page, and why. Nothing is posted.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-pensions.mjs store
//       --raw DIR --rows DIR
//       stores each raw file byte for byte in R2 with a source_snapshots row, then the file built
//       from it. The api must already be deployed with those sources.
//
// A new year: read its layout first (codes and flags have changed in 2012, 2017 and 2019), then add
// it to UNIT_YEARS. Needs the built core (pnpm turbo build --filter=@gap-map/core).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { fail, out, rawFiles, readGovernments, sheetsOf } from "./lib/raw-files.mjs";
import {
  CENSUS_PENSIONS,
  CENSUS_PENSIONS_MAX_BYTES,
  CENSUS_PENSIONS_ROWS_BUILD,
  CENSUS_PENSIONS_ROWS_SOURCE,
  CENSUS_PENSIONS_SOURCE,
  governmentWords,
  investmentYear,
  mergedYears,
  namedOwner,
  otherOwner,
  planKind,
  planListRow,
  planWords,
  surveyPlans,
  withoutEmptyLines,
} from "../core/dist/index.js";

const BASE = "https://www2.census.gov/programs-surveys/aspp";
const data = (year, name) => `${BASE}/datasets/${year}/aspp-historical-datasets/${name}`;
const codes = (year, name) => `${BASE}/technical-documentation/code-lists/${year}/${name}`;
const layout = (year, name) => `${BASE}/technical-documentation/file-layouts/${year}/${name}`;
const span = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const yy = (year) => String(year).slice(2);

/** Years with a "|" file: Year|Name|ID|State|Type|Item|Value|Edit flag|Source flag|Weight. */
const UNIT_YEARS = span(2017, 2025);
const DSV_COLUMNS = [
  "Year",
  "Name",
  "ID",
  "State",
  "Type",
  "Item",
  "Value",
  "EIC",
  "ISC",
  "Weight",
];
// Census's text file for 2020 is a copy of 2019's (all 106,371 rows). Its workbook is the real one.
const COPY_OF_2019 = "ASPP_Unit_File_2020.dsv";
const WORKBOOK_2020 = "ASPP_UnitFile_2020.xlsx";

// Measured on the totals (Z81): of the 2013 amounts flagged R, 498 of 502 are exactly 1.0264 times the
// year before; 2014, 595 of 608 are 1.0472 times; 2016, 405 of 407 are 0.9744 times.
const FLAGS_2012 =
  "The layout calls flag R reported and I imputed. The amounts say the opposite: those flagged R grow by one same factor from year to year, as estimates do. Read I as reported.";

/** Fixed places of the older text files: [column, first, last], counted from 1 as Census does. */
const FIXED = {
  unit35: [
    ["unit_id", 1, 14],
    ["item", 15, 17],
    ["amount", 18, 29],
    ["survey_year", 30, 31],
    ["data_year", 32, 33],
    ["source", 34, 35],
  ],
  unit39: [
    ["plan", 1, 9],
    ["item", 10, 17],
    ["amount", 18, 32],
    ["survey_year", 33, 34],
    ["data_year", 35, 36],
    ["source", 37, 38],
    ["flag", 39, 39],
  ],
  list14: [
    ["unit_id", 1, 14],
    ["name", 16, 400],
  ],
  list9: [
    ["plan", 1, 9],
    ["unit_id", 11, 24],
    ["name", 26, 400],
  ],
};
/** Every file. `read`: how its rows are cut; a document has none and is only stored. */
const FILES = [
  ...span(1993, 2002).map((y) => ({ year: y, name: `${yy(y)}ret35.txt`, read: "unit35" })),
  ...span(2003, 2005).map((y) => ({ year: y, name: `${y}ret35noimputes.txt`, read: "unit35" })),
  { year: 2006, name: "2006ret35imputes.txt", read: "unit35" },
  ...span(2007, 2011).map((y) => ({
    year: y,
    name: `${y}indiv_unit_reported_data.txt`,
    read: "unit35",
  })),
  ...span(2012, 2016).map((y) => ({ year: y, name: `${y}asppunitsfile.txt`, read: "unit39" })),
  // The first form of these years, before Census moved them to its new codes; and their liabilities.
  ...[2017, 2018].map((y) => ({ year: y, name: `${y}asppunitsfile.txt`, read: "tab" })),
  ...[2017, 2018].map((y) => ({ year: y, name: `aspp${y}actuarial.txt`, read: "tab" })),
  ...UNIT_YEARS.map((y) => ({
    year: y,
    name: `ASPP_Unit_File_${y}.dsv`,
    read: y === 2020 ? undefined : "dsv",
  })),
  { year: 2020, name: WORKBOOK_2020, read: "xlsx" },
]
  .map((f) => ({ file: f.name, url: data(f.year, f.name), year: f.year, read: f.read }))
  .concat(
    [
      ...span(1997, 2002).map((y) => [y, `retid${yy(y)}.txt`, "list14"]),
      ...span(2003, 2011).map((y) => [y, `${y}retid.txt`, "list14"]),
      ...span(2012, 2015).map((y) => [y, `${y}asppidsfile.txt`, "list9"]),
      ...span(2016, 2019).map((y) => [y, `aspp${y}idsfile.txt`, "list9"]),
      [2019, "aspp2019unitsfile.txt", "unit39"],
      [2004, "2004retest-doc.xls"],
      [2011, "2011retest-doc.xls"],
      [2012, "2012-2015-supporting-documentation-1.xls"],
      [2020, "ASPP_2017_2020_Codes.xlsx"],
      [2020, "ASPP_Unit_File_2020.txt"],
    ].map(([year, file, read]) => ({ file, url: codes(year, file), year, read })),
  )
  .concat(
    [
      [2004, "2004ret35noimputes-filelayout.pdf"],
      [2004, "2004retid-filelayout.pdf"],
      [2008, "2008indiv-unit-reported-data-filelayout.pdf"],
      [2008, "2008retid-filelayout.pdf"],
      [2016, "2012-2016-file-layout.pdf"],
      [2016, "2012-2016-retidfilelayout.pdf"],
      [2017, "2012-2017-file-layout.pdf"],
      ["2017-2024", "ASPP%202017-2024%20File%20Layout.pdf", "2017-2024-file-layout.pdf"],
      [2020, "2019-2020-retUnitfilelayout.pdf"],
    ].map(([year, name, file = name]) => ({ file, url: layout(year, name) })),
  )
  .concat([
    { file: "2022-2025-file-layout.pdf", url: data(2025, "2022-2025_File_Layout.pdf") },
    { file: "2024-methodology.pdf", url: `${BASE}/datasets/2024/ASPP%202024%20methodology.pdf` },
  ]);

const args = process.argv.slice(2);
const mode = args[0];
const raw = option(args, "raw", undefined);
const rowsDir = option(args, "rows", undefined);
if (!["download", "build", "store"].includes(mode) || !raw)
  fail("usage: load-census-pensions.mjs download|build|store --raw DIR (see the file's header)");
if (mode !== "download" && !rowsDir) fail(`${mode} needs --rows DIR, the files with every column`);

const rowsFile = ({ file, read }) =>
  read ? `${file.replace(/\.\w+$/, "")}-rows-v${CENSUS_PENSIONS_ROWS_BUILD}.jsonl` : null;
const { manifest, read, download, store } = rawFiles({
  args,
  raw,
  files: FILES,
  maxBytes: CENSUS_PENSIONS_MAX_BYTES,
  looksRight: (file, body) => {
    const start = new TextDecoder("latin1").decode(body.subarray(0, 200)).trimStart();
    if (file.endsWith(".pdf")) return start.startsWith("%PDF");
    if (file.endsWith(".xlsx")) return start.startsWith("PK");
    return start !== "" && !start.startsWith("<");
  },
});
if (mode === "download") await download();
if (mode === "store")
  await store({
    source: CENSUS_PENSIONS_SOURCE,
    rowsSource: CENSUS_PENSIONS_ROWS_SOURCE,
    build: CENSUS_PENSIONS_ROWS_BUILD,
    rowsDir,
    rowsFile,
  });

const file = (name) => FILES.find((f) => f.file === name) ?? fail(`no file ${name}`);
/** 2022 on is UTF-8, 2017 to 2021 Windows-1252 (the apostrophe of "EMPLOYEES'"); older is plain. */
const textOf = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
};
const lines = (f) =>
  textOf(read(f))
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);

/** A data file as column names and rows of text cells; blank lines keep their number. */
function table(f) {
  if (f.read === "xlsx") {
    const rows = [...sheetsOf(join(raw, f.file)).values()][0];
    read(f);
    return { columns: DSV_COLUMNS, rows: rows.map((r) => r.map((c) => String(c ?? ""))) };
  }
  if (f.read === "dsv")
    return { columns: DSV_COLUMNS, rows: lines(f).map((l) => (l ? l.split("|") : [])) };
  if (f.read === "tab")
    return {
      columns: ["plan", "item", "rest"],
      rows: lines(f).map((l) => {
        const m = /^(\d{9})(\S+)\s+(.*)$/.exec(l);
        if (l.trim() && !m) fail(`${f.file}: not a row of this file: ${l}`);
        return m ? m.slice(1) : [];
      }),
    };
  const cut = FIXED[f.read];
  return {
    columns: cut.map(([name]) => name),
    rows: lines(f).map((l) =>
      l.trim() ? cut.map(([, from, to]) => l.slice(from - 1, to).trim()) : [],
    ),
  };
}

if (mode === "build") {
  const govCsv = option(args, "governments", "");
  if (!govCsv) fail("build needs --governments CSV");
  mkdirSync(rowsDir, { recursive: true });
  const governments = readGovernments(govCsv);
  const byUnit = new Map(governments.map((g) => [g.unit_id, g]));

  // Census's own lists say whose each plan is; a plan's id never changes between them.
  const unitOf = new Map();
  for (const f of FILES.filter((x) => x.read === "list9"))
    for (const l of lines(f)) {
      if (!l.trim()) continue;
      const row = planListRow(l) ?? fail(`${f.file}: not a row of a plan list: ${l}`);
      const had = unitOf.get(row.plan_id);
      if (had && had !== row.unit_id)
        fail(`plan ${row.plan_id} is ${had} in one list and ${row.unit_id} in ${f.file}`);
      unitOf.set(row.plan_id, row.unit_id);
    }
  const planOf = new Map([...unitOf].map(([plan, unit]) => [unit, plan]));
  const governmentOf = (unit) => byUnit.get(unit?.slice(0, 9)) ?? null;

  // ── Whose each plan is ──
  if (!read(file(COPY_OF_2019)).equals(read(file("ASPP_Unit_File_2019.dsv"))))
    fail(`${COPY_OF_2019} is no longer a copy of 2019's: see whether it can replace the workbook`);
  const TYPES = { 1: "county", 2: "municipal", 3: "township" };
  // Governments by name, of one state and type or of one county: which one a plan's name says, for a
  // plan filed under the wrong one or in no list. A name two of them share says neither ("").
  const [sameType, sameCounty, byName] = [new Map(), new Map(), new Map()];
  const put = (map, key, g, last = "") => {
    if (!map.has(key)) map.set(key, new Map());
    const words = governmentWords(g.name) + last;
    map.get(key).set(words, map.get(key).has(words) ? "" : g.name);
  };
  const typeKey = (g) => `${g.fips_state}|${g.gov_type}`;
  const countyKey = (g) => `${g.fips_state}|${g.fips_county}`;
  for (const g of governments) {
    put(sameType, typeKey(g), g);
    if (g.gov_type !== "county") put(sameCounty, countyKey(g), g);
    else for (const last of [" COUNTY", " CO"]) put(sameCounty, countyKey(g), g, last);
    byName.set(`${typeKey(g)}|${g.name}`, g);
  }
  const surveys = UNIT_YEARS.flatMap((year) => {
    const t = table(file(year === 2020 ? WORKBOOK_2020 : `ASPP_Unit_File_${year}.dsv`));
    const found = surveyPlans(
      t.rows.filter((r) => r.some((c) => c !== "")),
      year,
    );
    return found.filter((p) => TYPES[p.type]);
  });
  // The file has postal codes, the list of governments FIPS codes: known plans say which is which.
  const fips = new Map();
  for (const p of surveys) {
    const g = governmentOf(unitOf.get(p.plan_id));
    if (g) fips.set(p.state, g.fips_state);
  }
  const whose = new Map(); // plan -> { government, kind, name } or { why }
  const left = [];
  const newest = new Map(surveys.map((p) => [p.plan_id, p])); // the newest spelling
  for (const p of newest.values()) {
    const listed = unitOf.has(p.plan_id);
    let g = listed ? governmentOf(unitOf.get(p.plan_id)) : null;
    if (!listed) {
      const key = `${fips.get(p.state)}|${TYPES[p.type]}`;
      const name = namedOwner(p.name, sameType.get(key) ?? new Map());
      g = name === null ? null : byName.get(`${key}|${name}`);
    }
    const kind = g && planKind(p.plan_id, p.name, g.name);
    const other =
      g &&
      otherOwner(
        p.name,
        g,
        sameType.get(typeKey(g)),
        kind === "own" ? sameCounty.get(countyKey(g)) : undefined,
      );
    const why = !g
      ? listed
        ? "its government is not in our list"
        : "in none of Census's lists, and no one government of that name"
      : kind === "joint"
        ? "a plan of several governments together"
        : other !== null
          ? `the name says ${other || "a name that several governments have"}`
          : null;
    if (why) left.push([p.plan_id, p.state, p.name, g?.name ?? "", why]);
    else if (!listed) out(`  by name: ${p.name}, ${p.state} -> ${g.name}`);
    whose.set(p.plan_id, why ? { why } : { government: g, kind, name: p.name, listed });
  }

  // ── Every row and column, for later questions ──
  for (const f of FILES.filter((x) => x.read)) {
    const t = table(f);
    const at = (name) => t.columns.indexOf(name);
    let [all, matched] = [0, 0];
    let header;
    const body = [];
    t.rows.forEach((cells, i) => {
      if (!cells.some((c) => c !== "")) return;
      if (f.read !== "tab" && /^(PID6|ID)$/i.test(cells[at("ID")] ?? ""))
        return void (header = cells);
      const unit = cells[at("unit_id")] ?? null;
      const id = cells[at("plan")]?.slice(3) ?? cells[at("ID")]?.padStart(6, "0") ?? null;
      const plan_id = id ?? planOf.get(unit) ?? null;
      const known = whose.get(plan_id);
      const government_id =
        (known ? known.government : governmentOf(unit ?? unitOf.get(plan_id)))?.id ?? null;
      all++;
      if (government_id) matched++;
      const why = known?.why; // why the plan has no government here
      body.push(JSON.stringify({ row: i + 1, year: f.year, government_id, plan_id, why, cells }));
    });
    const about = {
      source: CENSUS_PENSIONS_ROWS_SOURCE,
      terms: CENSUS_PENSIONS.terms,
      raw: { filename: f.file, ...manifest[f.file] },
      build: CENSUS_PENSIONS_ROWS_BUILD,
      layout: f.read,
      columns: t.columns,
      header,
      note: f.read === "unit39" && f.year <= 2016 ? FLAGS_2012 : undefined,
      rows: all,
    };
    writeFileSync(join(rowsDir, rowsFile(f)), `${[JSON.stringify(about), ...body].join("\n")}\n`);
    out(`${rowsFile(f)}: ${all} rows, ${matched} of a county, city, town or township`);
  }

  // ── The page's file ──
  const plans = new Map();
  for (const p of surveys) {
    if (whose.get(p.plan_id).why) continue;
    plans.set(p.plan_id, [...(plans.get(p.plan_id) ?? []), investmentYear(p)]);
  }
  const held = {};
  for (const [plan_id, given] of [...plans].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { government, kind, name } = whose.get(plan_id);
    const g = (held[government.id] ??= { plans: [] });
    const twin = g.plans.findIndex(
      (p) => planWords(p.name) === planWords(name) && mergedYears(p.years, given),
    );
    if (twin >= 0) {
      out(`  one plan under two numbers: ${name}, ${government.name}`);
      g.plans[twin] = { ...g.plans[twin], name, years: mergedYears(g.plans[twin].years, given) };
    } else g.plans.push({ name, other: kind === "body" ? 1 : 0, years: given });
  }
  for (const [id, g] of Object.entries(held)) {
    for (const p of g.plans) p.years = withoutEmptyLines(p.years).sort((a, b) => b[0] - a[0]);
    if (!g.plans.some((p) => p.years.some((y) => y[1] !== null))) delete held[id];
  }

  const target = option(
    args,
    "out",
    fileURLToPath(new URL("../workers/api/src/data/census-pensions.json", import.meta.url)),
  );
  const used = [
    ...UNIT_YEARS.map((y) => (y === 2020 ? WORKBOOK_2020 : `ASPP_Unit_File_${y}.dsv`)),
    ...FILES.filter((f) => f.read === "list9").map((f) => f.file),
  ].map((name) => ({ filename: name, ...manifest[name] }));
  const text = Object.entries(held)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, g]) => `"${id}":${JSON.stringify(g)}`);
  writeFileSync(
    target,
    `{"source":${JSON.stringify(CENSUS_PENSIONS_SOURCE)},\n"files":${JSON.stringify(used)},\n"latest":${UNIT_YEARS.at(-1)},\n"governments":{\n${text.join(",\n")}\n}}\n`,
  );
  const leftPath = option(args, "left-out", undefined);
  if (leftPath) writeFileSync(leftPath, `${left.map((r) => r.join("\t")).join("\n")}\n`);
  const named = [...whose.values()].filter((w) => w.listed === false).length;
  out(`${text.length} governments, ${plans.size} plans (${named} by name) written to ${target}`);
  out(`${left.length} local plans left out`);
}
