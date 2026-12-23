#!/usr/bin/env node
// Bridges per government from the National Bridge Inventory (core/src/nbi.ts). Three steps, run
// once a year when the U.S. Department of Transportation posts a new inventory year:
//
//   node projects/gap-map/scripts/load-nbi.mjs download --year 2025 --raw RAW.csv
//       one request to data.transportation.gov (public domain, no key): every bridge owned by a
//       county, a town or township, or a city. Writes RAW.csv and RAW.csv.json (fetch time).
//   node projects/gap-map/scripts/load-nbi.mjs build --year 2025 --raw RAW.csv --governments CSV
//       --places TXT [--out FILE] [--joins FILE]
//       matches and counts, and writes workers/api/src/data/bridges.json (the page reads it; no
//       D1 table). Nothing is posted. --governments is the Census GUS "General Purpose" sheet
//       saved as CSV, the file D1's governments were loaded from. --places is Census's
//       national_place_by_county2020.txt (www2.census.gov/geo/docs/reference/codes2020/), which
//       counties each city reaches into. --joins lists every bridge with
//       the government it was matched to, or why not, for a hand check.
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-nbi.mjs store --year 2025 --raw RAW.csv
//       stores RAW.csv byte for byte in R2 and registers it in source_snapshots (source fhwa_nbi).
//       The api must already be deployed with that source.
//
// Needs the built core (pnpm turbo build --filter=@gap-map/core).
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { archiveFile } from "./lib/archive-upload.mjs";
import {
  BridgeAggregator,
  CsvRecordReader,
  NBI_COLUMNS,
  NBI_DATASET_URL,
  NBI_OWNERS,
  NBI_SOURCE,
  NBI_UNMATCHED_REASONS,
  columnIndex,
  parseNbiRecord,
} from "../core/dist/index.js";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/open-data-works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);
/** Far above the ~307,000 local bridges, so a full answer can be told from a cut one. */
const ROW_LIMIT = 700_000;
const BUNDLE = fileURLToPath(new URL("../workers/api/src/data/bridges.json", import.meta.url));

const args = process.argv.slice(2);
const mode = args[0];
const year = Number(option(args, "year", ""));
const raw = option(args, "raw", undefined);
const out = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (
  !["download", "build", "store"].includes(mode) ||
  !Number.isInteger(year) ||
  year < 2000 ||
  !raw
)
  fail("usage: load-nbi.mjs download|build|store --year YYYY --raw FILE (see the file's header)");

const query = new URLSearchParams({
  $where: `year='${year}' and owner_022 in(${Object.keys(NBI_OWNERS)
    .map((o) => `'${o}'`)
    .join(",")})`,
  $order: "state_code_001,structure_number_008,record_type_005a",
  $limit: String(ROW_LIMIT),
});
const sourceUrl = `${NBI_DATASET_URL}?${query}`;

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
  for await (const chunk of createReadStream(path, "utf8")) take(reader.push(chunk));
  take(reader.end());
}

async function readGovernments(path) {
  const types = { 1: "county", 2: "municipal", 3: "township" };
  const govs = [];
  await eachRecord(
    path,
    [
      "CENSUS_ID_PID6",
      "UNIT_NAME",
      "UNIT_TYPE",
      "FIPS_STATE",
      "FIPS_COUNTY",
      "FIPS_PLACE",
      "IS_ACTIVE",
    ],
    (get) => {
      if (get("IS_ACTIVE") !== "Y") return;
      govs.push({
        id: get("CENSUS_ID_PID6").padStart(6, "0"),
        name: get("UNIT_NAME"),
        gov_type: types[get("UNIT_TYPE")[0]],
        fips_state: get("FIPS_STATE"),
        fips_county: get("FIPS_COUNTY"),
        fips_place: get("FIPS_PLACE"),
      });
    },
  );
  return govs;
}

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

const fetchedAt = () => JSON.parse(readFileSync(`${raw}.json`, "utf8")).fetched_at;

if (mode === "download") {
  const res = await politeFetch(sourceUrl, { timeoutMs: 1_800_000 });
  if (!res.ok || !res.body) fail(`data.transportation.gov answered ${res.status}`);
  const fetched_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  await pipeline(Readable.fromWeb(res.body), createWriteStream(raw));
  writeFileSync(`${raw}.json`, `${JSON.stringify({ source_url: sourceUrl, fetched_at })}\n`);
  out(`wrote ${raw}: ${statSync(raw).size} bytes, sha256 ${await sha256File(raw)}`);
}

if (mode === "store") {
  const stored = await archiveFile(args, raw, {
    source: NBI_SOURCE,
    source_url: sourceUrl,
    filename: `nbi_${year}_local_owners.csv`,
    sha256: await sha256File(raw),
    bytes: statSync(raw).size,
    fetched_at: fetchedAt(),
    content_type: "text/csv",
  });
  out(
    `${stored.duplicate ? "already stored" : "stored"}: snapshot ${stored.snapshotId} ${stored.r2Key}`,
  );
}

if (mode === "build") {
  const govCsv = option(args, "governments", undefined);
  const places = option(args, "places", undefined);
  if (!govCsv || !places) fail("build needs --governments CSV and --places TXT");
  const govs = await readGovernments(govCsv);
  const agg = new BridgeAggregator(govs, readPlaceCounties(places));
  const joinsPath = option(args, "joins", undefined);
  const joins = ["state,county,place,structure,owner,condition,government_id,reason"];
  await eachRecord(raw, NBI_COLUMNS, (get) => {
    const b = parseNbiRecord(get, year);
    const m = agg.add(b);
    if (joinsPath)
      joins.push(
        [
          b.state,
          b.county,
          b.place,
          `"${b.structure.replaceAll('"', '""')}"`,
          b.owner,
          b.condition,
          m.government_id ?? "",
          m.reason ?? "",
        ].join(","),
      );
  });
  const report = agg.report();
  if (report.bridges === 0 || report.bridges >= ROW_LIMIT)
    fail(`${report.bridges} bridges read: the download is empty or was cut at the row limit`);
  const governments = agg.governments();
  const held = agg.held();
  const meta = {
    source: NBI_SOURCE,
    source_url: sourceUrl,
    data_year: year,
    fetched_at: fetchedAt(),
    sha256: await sha256File(raw),
    bridges: report.bridges,
    matched: report.matched,
  };
  // One government per line, so a yearly refresh reads as a diff of the governments that changed.
  const rows = Object.entries(governments).map(([id, t]) => `"${id}":${JSON.stringify(t)}`);
  writeFileSync(
    option(args, "out", BUNDLE),
    `${JSON.stringify(meta).slice(0, -1)},\n"governments":{\n${rows.join(",\n")}\n},\n"held":${JSON.stringify(held)}}\n`,
  );
  if (joinsPath) writeFileSync(joinsPath, `${joins.join("\n")}\n`);
  out(`${report.matched} of ${report.bridges} bridges matched`);
  for (const [reason, n] of Object.entries(report.unmatched))
    if (n) out(`  ${n} ${reason}: ${NBI_UNMATCHED_REASONS[reason]}`);
  const heldIds = new Set(held);
  const type = new Map(govs.map((g) => [g.id, g.gov_type]));
  for (const t of Object.values(NBI_OWNERS)) {
    const matched = Object.keys(governments).filter((id) => type.get(id) === t);
    const partial = matched.filter((id) => heldIds.has(id)).length;
    const none = held.filter((id) => type.get(id) === t).length - partial;
    out(
      `${t}: ${matched.length - partial} with a total, ${partial} matched in part, ${none} not matched`,
    );
  }
}
