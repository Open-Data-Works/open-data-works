#!/usr/bin/env node
// Checks one build of the public files as anyone can download it, and says PASS or FAIL per file.
//
//   node projects/gap-map/scripts/nightly-check.mjs [--date YYYY-MM-DD] [--against YYYY-MM-DD]
//       [--keep DIR] [--data https://opendataworks.org/data]
//
// Without --date it checks the latest build; --against is the build to compare counts with (without
// it, the newest one of the 7 days before). --keep keeps the downloads (about 300 MB) and uses them
// again. No database, nothing written anywhere else, and no key needed: with the admin key at hand
// it also checks that the build of the api's status is this one and has its end time. Needs core's build, from the code
// that made the files: the expected columns come from it.
//
// Per file: size and sha256 as the manifest says, the zip opens, and it holds the tables, the build
// date and the dictionary it should. Per table, in the CSV: the columns, the row and government
// counts of the manifest, no key twice, whole numbers and http links where they belong, every
// government, meeting, item and official it points at exists, no column is empty in every row, and no
// table lost more than MAX_LOSS of its rows since the last build. The Parquet twin must hold the same rows and values.
// A pack that was not rebuilt fails. A `note` is for a person to look at and fails nothing.
//
// Exit 0 when every file passes, 1 when one fails, 2 when the check could not run.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parquetMetadataAsync, parquetReadObjects } from "hyparquet";
import {
  NIGHTLY_FORMATS,
  NIGHTLY_PACKS,
  OWN_MASKS,
  V1_DIRECTORY,
  V1_TABLES,
  isNightlyDate,
  nightlyVersionText,
  nightlyZipName,
  v1CsvHeader,
  v1CsvLines,
} from "../core/dist/index.js";
import { openZip } from "../core/dist/nightly-pack.js";
import { adminClient, hasAdmin, option } from "./lib/admin.mjs";
import { csvRows } from "./lib/csv-rows.mjs";
import { withRetry } from "./lib/retry.mjs";

/** A table that lost more than this share of its rows since the last build fails. */
const MAX_LOSS = 0.05;
const DAYS_BACK = 7;
const PARQUET_ROWS = 20_000;
const DICTIONARY = "DATA-DICTIONARY.md";
const JUNK = new Set(["undefined", "null", "NaN", "[object Object]"]);

const args = process.argv.slice(2);
const DATA = option(args, "data", "https://opendataworks.org/data").replace(/\/$/, "");
const TABLES = new Map([V1_DIRECTORY, ...V1_TABLES].map((t) => [t.name, t]));
/** The table each id column points at: the one whose own first column it is. */
const OWNER = new Map(
  ["government_id", "meeting_id", "item_id", "official_id"].map((id) => [
    id,
    [...TABLES.values()].find((t) => t.columns[0].name === id).name,
  ]),
);

const say = (line) => process.stdout.write(`${line}\n`);
const stop = (line) => {
  process.stderr.write(`${line}\n`);
  process.exit(2);
};
const n = (x) => x.toLocaleString("en-US");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

for (const name of ["date", "against"]) {
  const date = option(args, name, undefined);
  if (date !== undefined && !isNightlyDate(date)) stop(`--${name} must be YYYY-MM-DD`);
}

/** The bytes at a path of the data site, or null when there is nothing there. */
const download = (path) =>
  withRetry(path, async () => {
    const res = await fetch(`${DATA}/${path}`, { signal: AbortSignal.timeout(600_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${path} → ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  });
const manifestOf = async (folder) => {
  const bytes = await download(`${folder}/manifest.json`);
  return bytes && JSON.parse(bytes.toString("utf8"));
};

async function previousManifest(date) {
  const named = option(args, "against", undefined);
  if (named) return (await manifestOf(named)) ?? stop(`there is no build of ${named}`);
  for (let back = 1; back <= DAYS_BACK; back++) {
    const day = new Date(Date.parse(`${date}T00:00:00Z`) - back * 86_400_000);
    const manifest = await manifestOf(day.toISOString().slice(0, 10));
    if (manifest) return manifest;
  }
  return null;
}

/** What the api's status says against this build, or null. Its end time is public nowhere else. */
async function statusProblem(date) {
  const { latest } = await adminClient(args)("GET", "/admin/export-nightly/status");
  if (latest?.date !== date) return `the api's latest build is ${latest?.date ?? "none"}`;
  if (!(Date.parse(latest.finished_at) > Date.parse(latest.built_at)))
    return `finished_at is ${latest.finished_at ?? "absent"} (started ${latest.built_at})`;
  say(`Finished ${latest.finished_at}.`);
  return null;
}

/** What was found wrong, by zip name; and what a person should look at. */
const wrong = new Map();
const notes = [];
const fail = (zip, what) => wrong.set(zip, [...(wrong.get(zip) ?? []), what]);

/** Ids of the tables others point at, and the ids each table points at. */
const ids = new Map([...OWNER.values()].map((t) => [t, new Set()]));
const pointers = [];

/** Reads a table's CSV once and returns what is wrong with it. */
function checkCsv(table, bytes, counts, before) {
  const found = [];
  const problems = new Map();
  const problem = (what, id) => {
    const p = problems.get(what) ?? { rows: 0, first: id };
    p.rows++;
    problems.set(what, p);
  };
  const rows = csvRows(bytes);
  const header = rows.next().value ?? [];
  const want = table.columns.map((c) => c.name);
  if (header.join() !== want.join())
    return [`${table.file}: its columns are ${header.join(", ")}; expected ${want.join(", ")}`];

  const key = (table.unique ?? [want[0]]).map((name) => want.indexOf(name));
  const keys = ids.get(table.name) ?? new Set();
  const refs = want.flatMap((column, at) => {
    const owner = OWNER.get(column);
    if (!owner || owner === table.name) return [];
    const ref = { table, column, owner, ids: new Set() };
    pointers.push(ref);
    return [{ at, ids: ref.ids }];
  });
  const government = want.indexOf("government_id");
  const governments = new Set();
  const filled = new Set();
  const masks = new Map();
  let count = 0;
  for (const row of rows) {
    count++;
    const id = key.map((at) => row[at]).join("|");
    if (row.length !== want.length) {
      problem("rows with another number of cells", id);
      continue;
    }
    if (keys.has(id))
      problem(`rows whose ${key.map((at) => want[at]).join(" + ")} is there twice`, id);
    keys.add(id);
    if (row[government]) governments.add(row[government]);
    for (const ref of refs) if (row[ref.at]) ref.ids.add(row[ref.at]);
    for (const [at, value] of row.entries()) {
      if (value === "") continue;
      const { name, type } = table.columns[at];
      filled.add(name);
      if (JUNK.has(value)) problem(`${name} cells that say "${value}"`, id);
      if ((type === "integer" || type === "bigint") && !/^-?\d+$/.test(value))
        problem(`${name} cells that are no whole number`, id);
      if (type === "number" && !Number.isFinite(Number(value)))
        problem(`${name} cells that are no number`, id);
      if (name.endsWith("_url") && !/^https?:\/\//.test(value))
        problem(`${name} cells that are no http link`, id);
      if (value.includes("[") && OWN_MASKS.some((m) => value.includes(m)))
        masks.set(name, (masks.get(name) ?? 0) + 1);
    }
  }
  for (const [what, { rows: many, first }] of problems)
    found.push(`${table.file}: ${n(many)} ${what} (first: ${first})`);
  if (count !== counts.rows)
    found.push(`${table.file}: ${n(count)} rows, the manifest says ${n(counts.rows)}`);
  if (governments.size !== counts.governments)
    found.push(
      `${table.file}: ${n(governments.size)} governments, the manifest says ${n(counts.governments)}`,
    );
  if (before && count < before.rows * (1 - MAX_LOSS))
    found.push(`${table.file}: ${n(count)} rows, the build before had ${n(before.rows)}`);
  if (count === 0) found.push(`${table.file}: no rows`);
  const empty = want.filter((name) => count > 0 && !filled.has(name));
  if (empty.length > 0) found.push(`${table.file}: no row has a value in ${empty.join(", ")}`);
  for (const [name, many] of masks)
    notes.push(
      `${table.file}: ${n(many)} ${name} cells hold words we once used to hide a name. The build ` +
        "refuses ours, so the government printed them.",
    );
  return found;
}

/** The first place where the Parquet file does not say what the CSV says, or null. */
async function twinDiffers(table, parquet, csv) {
  const file = parquet.buffer.slice(parquet.byteOffset, parquet.byteOffset + parquet.byteLength);
  const metadata = await parquetMetadataAsync(file);
  const total = Number(metadata.num_rows);
  const header = Buffer.from(v1CsvHeader(table));
  if (header.compare(csv, 0, header.length) !== 0)
    return "not compared, the CSV's columns are not the expected ones";
  let at = header.length;
  for (let row = 0; row < total; row += PARQUET_ROWS) {
    const rowEnd = Math.min(row + PARQUET_ROWS, total);
    const rows = await parquetReadObjects({ file, metadata, rowStart: row, rowEnd });
    // Written as the CSV is written: equal rows give equal bytes.
    const text = Buffer.from(v1CsvLines(table, rows));
    if (at + text.length > csv.length || text.compare(csv, at, at + text.length) !== 0)
      return `a value differs from the CSV's in rows ${n(row + 1)} to ${n(rowEnd)}`;
    at += text.length;
  }
  return at === csv.length ? null : `it has ${n(total)} rows, the CSV has more`;
}

async function main() {
  const folder = option(args, "date", "latest");
  const manifest = await manifestOf(folder);
  if (!manifest) stop(`there is no build at ${DATA}/${folder}/`);
  const date = manifest.build_date;
  const before = await previousManifest(date);
  const beforeOf = (table) =>
    before?.files.flatMap((f) => f.tables).find((t) => t.table === table) ?? null;
  say(
    `The build of ${date}, started ${manifest.built_at}; counts compared with ` +
      `${before ? `the build of ${before.build_date}` : "no earlier build"}.`,
  );
  const kept = option(args, "keep", undefined);
  const dir = kept ? join(kept, date) : mkdtempSync(join(tmpdir(), "odw-nightly-check-"));
  mkdirSync(dir, { recursive: true });
  if (!kept) process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

  /** The members of a published zip whose bytes are the manifest's, else null. */
  const open = async (pack, format) => {
    const name = nightlyZipName(pack.id, format);
    const info = manifest.files.find((f) => f.name === name);
    if (!info) return void fail(name, "the build has no such file");
    const path = join(dir, name);
    let bytes = existsSync(path) ? readFileSync(path) : null;
    if (!bytes || sha256(bytes) !== info.sha256) {
      bytes = await download(`${date}/${name}`);
      if (!bytes) return void fail(name, "listed in the manifest and not there");
      if (kept) writeFileSync(path, bytes);
    }
    if (bytes.length !== info.bytes)
      return void fail(name, `${n(bytes.length)} bytes, the manifest says ${n(info.bytes)}`);
    if (sha256(bytes) !== info.sha256) return void fail(name, "not the manifest's sha256");
    let members;
    try {
      members = openZip(bytes);
    } catch (err) {
      return void fail(name, `does not open: ${err.message}`);
    }
    const tables = pack.tables.map((t) => `${TABLES.get(t).file}.${format}`);
    const want = [...tables, DICTIONARY, "VERSION.txt"].sort().join(", ");
    const have = Object.keys(members).sort().join(", ");
    if (have !== want) return void fail(name, `holds ${have}; expected ${want}`);
    const from = manifest.not_rebuilt?.find((p) => p.pack === pack.id)?.files_from ?? date;
    if (
      Buffer.from(members["VERSION.txt"]).toString() !== nightlyVersionText(from, pack.id, format)
    )
      fail(name, `its VERSION.txt is not that of ${pack.id}, ${format}, ${from}`);
    return { members, info };
  };

  let dictionary = null;
  const counts = [];
  for (const pack of NIGHTLY_PACKS) {
    const names = NIGHTLY_FORMATS.map((f) => nightlyZipName(pack.id, f));
    const old = manifest.not_rebuilt?.find((p) => p.pack === pack.id);
    if (old)
      for (const name of names)
        fail(
          name,
          `not rebuilt: ${old.files_from ? `the files of ${old.files_from}` : "no files"}`,
        );
    const csv = await open(pack, "csv");
    const parquet = await open(pack, "parquet");
    for (const [i, zip] of [csv, parquet].entries()) {
      if (!zip) continue;
      const text = Buffer.from(zip.members[DICTIONARY]);
      dictionary ??= text;
      if (!old && !text.equals(dictionary))
        fail(names[i], "its dictionary is not the first file's");
    }
    for (const name of pack.tables) {
      const table = TABLES.get(name);
      const bytes = csv && Buffer.from(csv.members[`${table.file}.csv`].buffer);
      if (csv) {
        const info = csv.info.tables.find((t) => t.table === name);
        const last = beforeOf(name);
        let found;
        try {
          found = info
            ? checkCsv(table, bytes, info, last)
            : [`${table.file}: the manifest does not count it`];
        } catch (err) {
          found = [`${table.file}: ${err.message}`];
        }
        for (const what of found) fail(names[0], what);
        if (info)
          counts.push(`  ${table.file}: ${n(info.rows)}${last ? ` (${n(last.rows)})` : " (new)"}`);
      }
      if (!parquet) continue;
      if (!bytes) fail(names[1], `${table.file}: no CSV to compare it with`);
      else {
        const differs = await twinDiffers(
          table,
          parquet.members[`${table.file}.parquet`],
          bytes,
        ).catch((err) => `not readable: ${err.message}`);
        if (differs) fail(names[1], `${table.file}: ${differs}`);
      }
    }
  }
  for (const { table, column, owner, ids: used } of pointers) {
    // A table that could not be read fails by itself, not everything that points at it.
    if (ids.get(owner).size === 0) continue;
    const missing = [...used].filter((id) => !ids.get(owner).has(id));
    if (missing.length === 0) continue;
    const pack = NIGHTLY_PACKS.find((p) => p.tables.includes(table.name));
    fail(
      nightlyZipName(pack.id, "csv"),
      `${table.file}: ${n(missing.length)} ${column} values are not in ${TABLES.get(owner).file} (first: ${missing[0]})`,
    );
  }

  const all = NIGHTLY_PACKS.flatMap((p) => NIGHTLY_FORMATS.map((f) => nightlyZipName(p.id, f)));
  for (const name of all) {
    // A Parquet file repeats its CSV's rows, so what is wrong with those is wrong with it.
    const twin = wrong.get(name.replace("-parquet.", "-csv."));
    if (name.includes("-parquet.") && twin && !wrong.has(name)) fail(name, "its CSV fails");
    const what = wrong.get(name);
    say(`${what ? "FAIL" : "PASS"}  ${name}`);
    for (const w of what ?? []) say(`      ${w}`);
  }
  say(`Rows (the build before):\n${counts.join("\n")}`);
  // Only the latest build is in the api's status.
  let status = null;
  if (folder !== "latest") say("Its end time was not checked: that is for the latest build.");
  else if (!hasAdmin(args)) say("Its end time was not checked: that needs the admin key.");
  else status = await statusProblem(date);
  if (status) say(`FAIL  status: ${status}`);
  for (const note of notes) say(`note: ${note}`);
  const failed = all.filter((name) => wrong.has(name));
  say(
    failed.length > 0
      ? `FAIL: ${failed.length} of ${all.length} files`
      : `PASS: all ${all.length} files`,
  );
  process.exitCode = failed.length > 0 || status ? 1 : 0;
}

await main().catch((err) => stop(`the check could not run: ${err.stack}`));
