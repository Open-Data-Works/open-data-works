#!/usr/bin/env node
// Direct federal grants per government from USAspending.gov (core/src/federal-grants.ts). Run once
// a year, after the federal fiscal year closes (September 30) and agencies have reported:
//
//   node projects/gap-map/scripts/load-grants.mjs download --year 2025 --dir DIR
//       asks USAspending for every grant action of the fiscal year (public domain, no key), in two
//       half-year files because one download stops at 500,000 rows. Never filter by recipient type:
//       HUD and others leave it blank, and the totals come out too low. Writes DIR/*.csv and
//       DIR/fetched.json.
//   node projects/gap-map/scripts/load-grants.mjs build --year 2025 --dir DIR --governments CSV
//       --states TXT [--out FILE] [--joins FILE]
//       matches and adds up, and writes workers/api/src/data/federal-grants.json (the page reads it;
//       no D1 table). Nothing is posted. --governments is the Census GUS "General Purpose" sheet
//       saved as CSV. --states is Census's national_place_by_county2020.txt, for the state codes.
//       --joins lists every recipient with the government it was matched to, or why not.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-grants.mjs store --year 2025 --dir DIR
//       stores both files byte for byte in R2 and registers them in source_snapshots (source
//       usaspending_grants). The api must already be deployed with that source.
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import {
  CsvRecordReader,
  GRANTS_API,
  GRANTS_SOURCE,
  GRANT_AWARD_TYPES,
  GRANT_COLUMNS,
  GrantAggregator,
  columnIndex,
  parseGrantRecord,
} from "../core/dist/index.js";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);
/** USAspending cuts a download here. */
const ROW_LIMIT = 500_000;
const BUNDLE = fileURLToPath(
  new URL("../workers/api/src/data/federal-grants.json", import.meta.url),
);

const args = process.argv.slice(2);
const mode = args[0];
const year = Number(option(args, "year", ""));
const dir = option(args, "dir", undefined);
const out = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (
  !["download", "build", "store"].includes(mode) ||
  !Number.isInteger(year) ||
  year < 2008 ||
  !dir
)
  fail("usage: load-grants.mjs download|build|store --year YYYY --dir DIR (see the file's header)");

const HALVES = [
  [`${year - 1}-10-01`, `${year}-03-31`],
  [`${year}-04-01`, `${year}-09-30`],
].map(([start, end]) => ({
  start,
  end,
  filename: `usaspending_grants_fy${year}_${start}_${end}.csv`,
}));
const pathOf = (half) => join(dir, half.filename);

async function sha256File(path) {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

/** Calls fn(get) for every data record of a CSV; `get(column)` reads the current record. */
async function eachRecord(path, columns, fn) {
  const reader = new CsvRecordReader();
  let read;
  const take = (records) => {
    for (const r of records) {
      if (!read) read = columnIndex(r, columns);
      else fn((column) => read(r, column));
    }
  };
  let first = true;
  for await (const chunk of createReadStream(path, "utf8")) {
    take(reader.push(first ? chunk.replace(/^\uFEFF/, "") : chunk));
    first = false;
  }
  take(reader.end());
}

async function readGovernments(path, statesPath) {
  const [head, ...lines] = readFileSync(statesPath, "latin1").split(/\r?\n/);
  if (!head.startsWith("STATE|STATEFP|"))
    fail(`${statesPath} is not Census's place-by-county list`);
  const states = new Map(lines.filter(Boolean).map((l) => [l.split("|")[1], l.split("|")[0]]));
  const types = { 1: "county", 2: "municipal", 3: "township" };
  const govs = [];
  await eachRecord(
    path,
    ["CENSUS_ID_PID6", "UNIT_NAME", "UNIT_TYPE", "FIPS_STATE", "FIPS_COUNTY", "IS_ACTIVE"],
    (get) => {
      if (get("IS_ACTIVE") !== "Y") return;
      const state = states.get(get("FIPS_STATE"));
      if (!state) fail(`no state code for FIPS ${get("FIPS_STATE")}`);
      govs.push({
        id: get("CENSUS_ID_PID6").padStart(6, "0"),
        name: get("UNIT_NAME"),
        gov_type: types[get("UNIT_TYPE")[0]],
        state,
        fips_state: get("FIPS_STATE"),
        fips_county: get("FIPS_COUNTY"),
      });
    },
  );
  return govs;
}

async function json(url, body) {
  const res = await politeFetch(url, {
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    headers: { "Content-Type": "application/json" },
    timeoutMs: 120_000,
  });
  if (!res.ok) fail(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

async function download(half) {
  const job = await json(GRANTS_API, {
    filters: {
      time_period: [{ start_date: half.start, end_date: half.end }],
      award_type_codes: GRANT_AWARD_TYPES,
    },
    columns: GRANT_COLUMNS,
    file_format: "csv",
  });
  let s;
  for (;;) {
    s = await json(job.status_url);
    if (s.status === "finished") break;
    if (s.status === "failed") fail(`USAspending could not make the file: ${s.message}`);
    await new Promise((r) => setTimeout(r, 20_000));
  }
  if (!s.total_rows || s.total_rows >= ROW_LIMIT)
    fail(`${s.total_rows} rows: the download is empty or was cut at the row limit`);
  const res = await politeFetch(s.file_url, { timeoutMs: 1_800_000 });
  if (!res.ok || !res.body) fail(`files.usaspending.gov answered ${res.status}`);
  const zip = `${pathOf(half)}.zip`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(zip));
  const list = spawnSync("unzip", ["-Z1", zip], { encoding: "utf8" });
  if (list.status !== 0) fail(`unzip failed (is it installed?): ${list.error ?? list.stderr}`);
  const members = list.stdout.split("\n").filter((m) => m.startsWith("Assistance_PrimeTrans"));
  if (members.length !== 1) fail(`expected one file of grant actions, found ${members.length}`);
  const csv = spawnSync("unzip", ["-p", zip, members[0]], { maxBuffer: 1024 ** 3 });
  if (csv.status !== 0) fail(`unzip failed: ${csv.error ?? csv.stderr}`);
  writeFileSync(pathOf(half), csv.stdout);
  rmSync(zip);
  out(`wrote ${pathOf(half)}: ${s.total_rows} rows, ${csv.stdout.length} bytes`);
}

const fetchedAt = () => JSON.parse(readFileSync(join(dir, "fetched.json"), "utf8")).fetched_at;

if (mode === "download") {
  mkdirSync(dir, { recursive: true });
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  await Promise.all(HALVES.map(download));
  writeFileSync(join(dir, "fetched.json"), `${JSON.stringify({ fetched_at })}\n`);
}

if (mode === "store")
  for (const half of HALVES) {
    const path = pathOf(half);
    const stored = await archiveFile(args, path, {
      source: GRANTS_SOURCE,
      source_url: GRANTS_API,
      filename: half.filename,
      sha256: await sha256File(path),
      bytes: statSync(path).size,
      fetched_at: fetchedAt(),
      content_type: "text/csv",
    });
    out(
      `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
    );
  }

if (mode === "build") {
  const govCsv = option(args, "governments", undefined);
  const statesPath = option(args, "states", undefined);
  if (!govCsv || !statesPath) fail("build needs --governments CSV and --states TXT");
  const agg = new GrantAggregator(await readGovernments(govCsv, statesPath));
  const rows = (fn) =>
    HALVES.reduce(
      (done, half) =>
        done.then(() =>
          eachRecord(pathOf(half), GRANT_COLUMNS, (get) => fn(parseGrantRecord(get, year))),
        ),
      Promise.resolve(),
    );
  await rows((row) => agg.learn(row));
  const joins = new Map();
  await rows((row) => {
    const m = agg.add(row);
    const k = JSON.stringify([
      row.uei,
      row.name,
      row.parent,
      row.state,
      row.county,
      row.business_types,
      m.government_id,
      m.how ?? m.reason,
    ]);
    joins.set(k, (joins.get(k) ?? 0) + row.cents);
  });
  const report = agg.report();
  const governments = agg.governments();
  const meta = {
    source: GRANTS_SOURCE,
    source_url: GRANTS_API,
    fiscal_year: year,
    fetched_at: fetchedAt(),
    files: await Promise.all(
      HALVES.map(async (h) => ({ filename: h.filename, sha256: await sha256File(pathOf(h)) })),
    ),
    matched: report.matched,
  };
  // One government per line, so a yearly refresh reads as a diff of the governments that changed.
  const lines = Object.entries(governments).map(([id, t]) => `"${id}":${JSON.stringify(t)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"programs":${JSON.stringify(agg.programs())},\n"governments":{\n${lines.join(",\n")}\n},\n"in_parts":${JSON.stringify(agg.inParts())}}\n`,
  );
  const joinsPath = option(args, "joins", undefined);
  if (joinsPath)
    writeFileSync(
      joinsPath,
      [...joins]
        .map(([k, cents]) => `${JSON.stringify([...JSON.parse(k), cents / 100])}\n`)
        .join(""),
    );
  const shown = Object.values(governments).filter((g) => g[0] > 0).length;
  out(`${report.matched} of ${report.actions} grant actions matched to a government`);
  out(
    `${report.governments} governments: ${shown} with a total, ${report.governments - shown} at zero or less`,
  );
  out(`$${(report.matched_cents / 1e11).toFixed(2)} billion net`);
}
