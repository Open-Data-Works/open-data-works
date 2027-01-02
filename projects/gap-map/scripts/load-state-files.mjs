#!/usr/bin/env node
// Property tax and local pensions per government, from the states' own files
// (core/src/property-tax.ts, core/src/pensions.ts). Three steps, by hand, once a year. `--kind tax` or
// `--kind pensions`, each with its own folders:
//
//   node projects/gap-map/scripts/load-state-files.mjs download --kind tax --raw DIR
//       one request at a time through the shared polite fetcher: robots.txt read first, and the
//       first refusal ends that host. Writes each file and DIR/files.json (address, time, sha256).
//       A file already in DIR is not asked for again.
//   node projects/gap-map/scripts/load-state-files.mjs build --kind tax --raw DIR --rows DIR
//       --governments CSV --places TXT [--out FILE] [--joins FILE]
//       matches, and writes workers/api/src/data/property-tax.json or pensions.json (the page reads it; no D1 table),
//       and in --rows one file per raw file with every row and column of it and the government
//       matched (core/src/state-file-rows.ts). Nothing is posted. --governments is the Census GUS
//       "General Purpose" sheet saved as CSV; --places is Census's national_place_by_county2020.txt.
//       --joins lists every place with the government it was matched to, or why not, for a hand check.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-state-files.mjs store --kind tax
//       --raw DIR --rows DIR
//       stores each raw file byte for byte in R2 and registers it in source_snapshots, then the
//       every-column file built from it. The api must already be deployed with those sources.
//
// A new state: open its terms page first and write its address, the day and its words into the state's
// entry in core (TAX_STATES, `terms`); no step runs for a state without them. If they limit reuse, stop.
// A new year: add its address to FILES. Needs the built core (pnpm turbo build --filter=@gap-map/core).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { fail, out, rawFiles, readGovernments, sheetsOf, unzip } from "./lib/raw-files.mjs";
import {
  PENSIONS_ROWS_SOURCE,
  PENSION_STATES,
  PENSIONS_SOURCE,
  PROPERTY_TAX_ROWS_SOURCE,
  PROPERTY_TAX_SOURCE,
  STATE_FILE_ROWS_BUILD,
  STATE_FILE_UNMATCHED,
  StateFileMatcher,
  TAX_STATES,
  isPensionHeader,
  isTaxHeader,
  joinStateFile,
  looksLikeStateFile,
  parseCaPensions,
  parseCsv,
  parseCtPensions,
  parseCtTax,
  parseIaTax,
  parseMnTax,
  parseNyTax,
  parsePaPensions,
  parseTxCityTax,
  parseTxCountyTax,
  pensionEntries,
  pensionNearMisses,
  pensionRowPlace,
  stateFilePlaceKey,
  stateFileRowLines,
  stateFileTable,
  taxEntries,
  taxHeaderStack,
  taxRowPlace,
  txCountyNumbers,
} from "../core/dist/index.js";

const NY = "https://www.osc.ny.gov/files/local-government/data/excel";
const TX = "https://comptroller.texas.gov/taxes/property-tax/docs";
const CA = "https://bythenumbers.sco.ca.gov/resource";
const PA = "https://www.paauditor.gov/wp-content/uploads";
/** Every file of a kind. `year` and `place` (city or county) where its rows do not say so. */
const FILES = {
  tax: [
    ...[2022, 2023, 2024, 2025, 2026].map((y) => ({
      state: "NY",
      file: `ny-${y}.xlsx`,
      url: `${NY}/${y}-local-governments.xlsx`,
    })),
    ...[2021, 2022, 2023, 2024, 2025].flatMap((year) => [
      {
        state: "TX",
        year,
        file: `tx-county-${year}.xlsx`,
        url: `${TX}/${year}-county-rates-levies.xlsx`,
      },
      {
        state: "TX",
        year,
        file: `tx-city-${year}.xlsx`,
        url: `${TX}/${year}-city-rates-levies.xlsx`,
      },
    ]),
    // Iowa's address ends in .csv and answers with a zip that holds the one CSV.
    { state: "IA", file: "ia.zip", url: "https://idh-be.iowa.gov/api/v1/datasets/1094/rows.csv" },
    {
      state: "CT",
      file: "ct.csv",
      url: "https://data.ct.gov/resource/emyx-j53e.csv?$limit=1000000",
    },
    {
      state: "MN",
      file: "mn-2026.xlsx",
      url: "https://www.revenue.state.mn.us/sites/default/files/2026-02/2026-certified-levies-website.xlsx",
    },
  ],
  pensions: [
    ...[2019, 2021, 2023].map((year) => ({
      state: "PA",
      year,
      file: `pa-${year}.xlsx`,
      url: `${PA}/Table_1_${year}.xlsx`,
    })),
    { state: "CA", place: "MUNICIPAL", file: "ca.csv", url: `${CA}/83vk-3ee7.csv?$limit=1000000` },
    {
      state: "CA",
      place: "MUNICIPAL",
      file: "ca-2017-2020.csv",
      url: `${CA}/iud7-8e6p.csv?$limit=1000000`,
    },
    {
      state: "CA",
      place: "COUNTY",
      file: "ca-county.csv",
      url: `${CA}/ry2k-kt2i.csv?$limit=1000000`,
    },
    {
      state: "CA",
      place: "COUNTY",
      file: "ca-county-2017-2020.csv",
      url: `${CA}/eby9-kyf9.csv?$limit=1000000`,
    },
    {
      state: "CT",
      file: "ct.csv",
      url: "https://data.ct.gov/resource/73q3-sgr8.csv?$limit=1000000",
    },
  ],
};
const KINDS = {
  tax: {
    source: PROPERTY_TAX_SOURCE,
    rowsSource: PROPERTY_TAX_ROWS_SOURCE,
    bundle: "property-tax.json",
    states: TAX_STATES,
    entries: taxEntries,
    isHeader: isTaxHeader,
    headerStack: taxHeaderStack,
    rowPlace: taxRowPlace,
  },
  pensions: {
    source: PENSIONS_SOURCE,
    rowsSource: PENSIONS_ROWS_SOURCE,
    bundle: "pensions.json",
    states: PENSION_STATES,
    entries: pensionEntries,
    isHeader: isPensionHeader,
    headerStack: () => 0,
    rowPlace: (state, _sheet, get, _counties, f) => pensionRowPlace(state, get, f.place),
    nearMisses: pensionNearMisses,
    // A leftover list of names in Pennsylvania's 2019 workbook.
    noHeader: ["Sheet2"],
  },
};
const MAX_BYTES = 50 * 1024 * 1024;

const args = process.argv.slice(2);
const mode = args[0];
const kind = option(args, "kind", "");
const raw = option(args, "raw", undefined);
const rowsDir = option(args, "rows", undefined);
if (!["download", "build", "store"].includes(mode) || !Object.hasOwn(KINDS, kind) || !raw)
  fail(
    `usage: load-state-files.mjs download|build|store --kind ${Object.keys(KINDS).join("|")} --raw DIR (see the file's header)`,
  );

if (mode !== "download" && !rowsDir) fail(`${mode} needs --rows DIR, the files with every column`);

const { source, bundle, entries, states } = KINDS[kind];
for (const state of new Set(FILES[kind].map((f) => f.state))) {
  const t = states[state]?.terms;
  if (!t?.says || !/^https:/.test(t.page) || !/^\d{4}-\d\d-\d\d$/.test(t.opened))
    fail(`${state}: nobody has written down its terms page; open it before asking for a file`);
}
/** The every-column file of a raw one. */
const rowsFile = ({ file }) => `${file.replace(/\.\w+$/, "")}-rows-v${STATE_FILE_ROWS_BUILD}.jsonl`;
const { manifest, read, download, store } = rawFiles({
  args,
  raw,
  files: FILES[kind],
  maxBytes: MAX_BYTES,
  looksRight: looksLikeStateFile,
});

if (mode === "download") await download();
if (mode === "store")
  await store({
    source,
    rowsSource: KINDS[kind].rowsSource,
    build: STATE_FILE_ROWS_BUILD,
    rowsDir,
    rowsFile,
  });

/** Every sheet of a workbook as plain values, by name. */
function sheets(f) {
  read(f);
  return sheetsOf(join(raw, f.file));
}
function csv(f) {
  const bytes = read(f);
  const text = f.file.endsWith(".zip") ? unzip(join(raw, f.file)) : bytes.toString("utf8");
  return parseCsv(text.replace(/^\uFEFF/, ""));
}
/** The sheet of a name, whatever its case: Texas writes SUMMARY one year and Summary another. */
function sheet(book, name) {
  const found = [...book].find(([n]) => n.trim().toLowerCase() === name.toLowerCase());
  if (!found) throw new Error(`no sheet "${name}"`);
  return found[1];
}

/** Every table of a file: a workbook's sheets, or a CSV as one. */
const tablesOf = (f) => (f.file.endsWith(".xlsx") ? sheets(f) : new Map([["csv", csv(f)]]));
/** Texas names a city's county only by number, which the county workbook of the year explains. */
const txCounties = (year) =>
  txCountyNumbers(
    sheet(sheets(files("TX").find((x) => x.file === `tx-county-${year}.xlsx`)), "Detail"),
  );

/** Writes a raw file's every row and column, each row with the government it is about. */
function writeRows(f, joins, matcher) {
  const { rowsSource, isHeader, headerStack, rowPlace, nearMisses, noHeader = [] } = KINDS[kind];
  const counties = f.state === "TX" ? txCounties(f.year) : new Map();
  const tables = new Map(
    [...tablesOf(f)].map(([name, rows]) => {
      try {
        return [
          name,
          stateFileTable(rows, noHeader.includes(name) ? null : isHeader, headerStack(f.state)),
        ];
      } catch (e) {
        throw new Error(`${f.file}, sheet ${name}: ${e.message}`);
      }
    }),
  );
  const about = {
    source: rowsSource,
    state: f.state,
    terms: KINDS[kind].states[f.state].terms,
    raw: { filename: f.file, ...manifest[f.file] },
  };
  let [all, matched] = [-1, 0]; // the first line is about the file
  const [lines, lookLike] = [[], []];
  for (const line of stateFileRowLines(about, tables, (name, get) => {
    const place = rowPlace(f.state, name, get, counties, f);
    // A name written a new way would leave the page without a trace, or make a total a part.
    if (!place && nearMisses && !noHeader.includes(name))
      for (const p of nearMisses(f.state, get)) {
        const near = matcher.match(p);
        if (near.id)
          lookLike.push(`${get("Municipality")}, ${p.county} (${p.kind} ${p.name}, ${near.id})`);
      }
    // A place with no figure to show (a late filer) still has a government.
    const m = place && (joins.get(stateFilePlaceKey(place)) ?? matcher.match(place));
    const id = m?.id ?? null;
    if (id) matched++;
    return id;
  })) {
    all++;
    lines.push(line);
  }
  if (lookLike.length)
    fail(
      `${f.file}: names left out that look like a government; correct the spelling or add the word that says what it is:\n  ${lookLike.join("\n  ")}`,
    );
  writeFileSync(join(rowsDir, rowsFile(f)), `${lines.join("\n")}\n`);
  out(`  ${rowsFile(f)}: ${all} rows, ${matched} with a government`);
}

const files = (state) => FILES[kind].filter((f) => f.state === state);
/** Runs one file's parser and names the file when it stops. */
const parsed = (name, parse) => {
  try {
    return parse();
  } catch (e) {
    throw new Error(`${name}: ${e.message}`);
  }
};
/** How each state's files are read: one at a time, or all together where one explains another. */
const TOGETHER = { pensions: ["CA"], tax: [] };
const PARSE = {
  tax: {
    NY: (f) => parseNyTax(sheets(f)),
    TX: (f) => {
      const book = sheets(f);
      return f.file.startsWith("tx-county")
        ? parseTxCountyTax(sheet(book, "Detail"), f.year, (county) =>
            out(`${f.file}: ${county} left out, its rate counts one part twice`),
          )
        : parseTxCityTax(sheet(book, "Summary"), f.year, txCounties(f.year));
    },
    IA: (f) => parseIaTax(csv(f)),
    CT: (f) => parseCtTax(csv(f)),
    MN: (f) => parseMnTax(sheets(f)),
  },
  pensions: {
    PA: (f) => parsePaPensions([...sheets(f).values()][0], f.year),
    CA: (all) => parseCaPensions(all.map((f) => ({ kind: f.place, rows: csv(f) }))),
    CT: (f) => parseCtPensions(csv(f)),
  },
};

/** State + county + place FIPS of each city in each county it reaches into. */
function readPlaceCounties(path) {
  const [head, ...lines] = readFileSync(path, "latin1").split(/\r?\n/);
  if (!head.startsWith("STATE|STATEFP|COUNTYFP|COUNTYNAME|PLACEFP|"))
    fail(`${path} is not Census's place-by-county list`);
  return new Set(
    lines
      .filter(Boolean)
      .map((l) => l.split("|"))
      .map((c) => c[1] + c[2] + c[4]),
  );
}

if (mode === "build") {
  const [govCsv, places] = [option(args, "governments", ""), option(args, "places", "")];
  if (!govCsv || !places) fail("build needs --governments CSV and --places TXT");
  mkdirSync(rowsDir, { recursive: true });
  const matcher = new StateFileMatcher(readGovernments(govCsv), readPlaceCounties(places));
  const held = { files: {}, latest: {}, governments: {} };
  const joins = [["state", "kind", "name", "county", "government_id", "reason"]];
  for (const state of new Set(FILES[kind].map((f) => f.state))) {
    const together = TOGETHER[kind].includes(state);
    const sets = together ? [files(state)] : files(state).map((f) => [f]);
    const rows = sets.flatMap((set) => {
      const name = set.map((f) => f.file).join(", ");
      const read = parsed(name, () => PARSE[kind][state](together ? set : set[0]));
      if (!read.length) fail(`${name}: no rows read; the file changed`);
      return read;
    });
    const { governments, report } = entries(state, rows, matcher);
    Object.assign(held.governments, governments);
    held.latest[state] = rows.reduce((n, r) => Math.max(n, r.year), 0);
    held.files[state] = files(state).map((f) => ({ filename: f.file, ...manifest[f.file] }));
    const byKey = new Map(rows.map((r) => [stateFilePlaceKey(r), r]));
    const joined = joinStateFile(matcher, rows);
    for (const [key, m] of joined) {
      const r = byKey.get(key);
      joins.push([r.state, r.kind, r.name, r.county ?? "", m.id ?? "", m.reason ?? ""]);
    }
    out(
      `${state}: ${report.matched} governments from ${report.places} places in ${rows.length} rows`,
    );
    for (const [reason, list] of Object.entries(report.unmatched))
      out(`  ${list.length} ${reason}: ${STATE_FILE_UNMATCHED[reason]}`);
    for (const f of files(state)) writeRows(f, joined, matcher);
  }
  // One government per line, so a yearly refresh reads as a diff of the governments that changed.
  const lines = Object.entries(held.governments).map(([id, g]) => `"${id}":${JSON.stringify(g)}`);
  const target = option(
    args,
    "out",
    fileURLToPath(new URL(`../workers/api/src/data/${bundle}`, import.meta.url)),
  );
  writeFileSync(
    target,
    `{"source":${JSON.stringify(source)},\n"files":${JSON.stringify(held.files)},\n"latest":${JSON.stringify(held.latest)},\n"governments":{\n${lines.join(",\n")}\n}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(
      joinsPath,
      `${joins.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\n")}\n`,
    );
  out(`${lines.length} governments written to ${target}`);
}
