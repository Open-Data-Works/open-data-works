#!/usr/bin/env node
// Loads Census Building Permits Survey files into src_census_bps (migration 0030;
// core/src/census-bps.ts). Provenance chain, per file (.claude/rules/sources.md):
//   1. Ask the api to download the file from census.gov and store it raw in R2
//      (POST /admin/census-bps/snapshot). It returns the snapshot's sha256.
//   2. Download the same file here and refuse to continue unless its sha256 matches, so the rows
//      loaded provably come from the stored snapshot.
//   3. Parse it with core and post rows in batches (POST /admin/census-bps/upsert). The api
//      validates every row and joins each to a government on FIPS codes.
//   4. Record the row count on the snapshot, then print the join rate by count and population
//      and the unmatched rows with the most units (GET /admin/census-bps/status).
//
// Resumable: a file whose snapshot is unchanged and already has its row count is skipped (pass
// --force to post it again); a stopped file restarts where it stopped with --from-row N (rows
// are upserts, so posting a row twice is harmless). --from-row is refused when the file changed
// since the stopped run (a new snapshot must be loaded whole). Failed api calls (5xx, including D1
// overload 7429, which the api answers with 503) are retried with a growing pause.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --year 2025
//       (the four regional place files and the county file for 2025)
//   ... --month 2026-10      (the combined place file and the county file for October 2026)
//   ... --file so2025a.txt   (one file) [--from-row N] [--force] [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/load-census-bps.mjs --year 2025 --dry-run [--dir PATH]
//       (no admin key, nothing posted: download, or read from --dir, and parse each file, then
//        print rows, units and join-key kinds per file)
//
// Needs the built core (pnpm turbo build --filter=@gap-map/core).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, retryStats, runState, withRetry } from "./lib/retry.mjs";
import {
  MAX_BPS_UPSERT_ROWS,
  bpsAnnualFiles,
  bpsFile,
  bpsJoinKey,
  bpsMonthlyFiles,
  parseBpsFile,
} from "../core/dist/index.js";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);

logUncaught();
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");
const out = (s) => process.stdout.write(`${s}\n`);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};

const year = option(args, "year", undefined);
const month = option(args, "month", undefined);
const one = option(args, "file", undefined);
if ([year, month, one].filter((x) => x !== undefined).length !== 1) {
  fail("pass exactly one of --year YYYY, --month YYYY-MM or --file NAME");
}
let files;
try {
  files =
    year !== undefined
      ? /^\d{4}$/.test(year)
        ? bpsAnnualFiles(Number(year))
        : fail(`--year must be YYYY (got "${year}")`)
      : month !== undefined
        ? bpsMonthlyFiles(month)
        : [bpsFile(one)];
} catch (err) {
  fail(String(err?.message ?? err));
}
const fromRow = Number(option(args, "from-row", "0"));
if (!Number.isInteger(fromRow) || fromRow < 0) fail("--from-row must be a whole number");
if (fromRow > 0 && files.length !== 1) fail("--from-row needs --file (it applies to one file)");

async function download(url) {
  const res = await politeFetch(url, { timeoutMs: 120_000 });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const unitsOf = (r) => r.units_1 + r.units_2 + r.units_3_4 + r.units_5p;
// The files are ASCII; latin1 maps every byte to one character, so nothing is ever rejected.
const text = (buf) => buf.toString("latin1");

if (dryRun) {
  const dir = option(args, "dir", undefined);
  for (const file of files) {
    const buf = dir ? readFileSync(join(dir, file.filename)) : await download(file.url);
    const rows = parseBpsFile(text(buf), file);
    const kinds = {};
    for (const r of rows) {
      const k = bpsJoinKey(file.geo_level, r).on;
      kinds[k] = (kinds[k] ?? 0) + 1;
    }
    out(
      `${file.filename} (${file.geo_level} ${file.frequency} ${file.period}) sha256=${sha256(buf)} ` +
        `rows=${rows.length} units=${rows.reduce((n, r) => n + unitsOf(r), 0)} ` +
        `join keys ${JSON.stringify(kinds)}`,
    );
  }
  process.exit(0);
}

const call = adminClient(args, { timeoutMs: 300_000 });
const admin = (method, path, body) =>
  withRetry(`${method} ${path}`, () => call(method, path, body), { tries: 6 });
for (const file of files) {
  runState.stage = "snapshot";
  runState.detail = file.filename;
  const snap = await admin("POST", "/admin/census-bps/snapshot", { file: file.filename });
  out(
    `${file.filename}: snapshot ${snap.snapshotId} duplicate=${snap.duplicate} sha256=${snap.sha256} key=${snap.r2Key}`,
  );
  if (fromRow > 0 && !snap.duplicate) {
    // The file changed since the stopped run: its rows before --from-row were never posted
    // under this new snapshot, so resuming would mark a partial load complete.
    process.stderr.write(
      `${file.filename}: Census changed the file since the stopped run (new snapshot ` +
        `${snap.snapshotId}); load it whole, without --from-row.\n`,
    );
    process.exit(1);
  }
  if (snap.duplicate && typeof snap.rowCount === "number" && !force && fromRow === 0) {
    out(`  already loaded (${snap.rowCount} rows); skipped (--force to post it again)`);
    continue;
  }
  runState.stage = "download";
  const buf = await download(snap.sourceUrl);
  const localSha = sha256(buf);
  if (localSha !== snap.sha256) {
    process.stderr.write(
      `${file.filename}: sha256 mismatch: stored ${snap.sha256}, downloaded ${localSha}. The file ` +
        "changed between the two downloads; run again so the stored snapshot and the parsed rows " +
        "are the same file.\n",
    );
    process.exit(1);
  }
  const rows = parseBpsFile(text(buf), file);
  out(`  parsed ${rows.length} rows${fromRow > 0 ? `, starting at row ${fromRow}` : ""}`);
  runState.stage = "upsert";
  let upserted = 0;
  let joined = 0;
  for (let i = fromRow; i < rows.length; i += MAX_BPS_UPSERT_ROWS) {
    runState.detail = `${file.filename} rows ${i}-${i + MAX_BPS_UPSERT_ROWS}`;
    const batch = rows.slice(i, i + MAX_BPS_UPSERT_ROWS);
    const r = await admin("POST", "/admin/census-bps/upsert", {
      snapshot_id: snap.snapshotId,
      rows: batch,
    });
    upserted += r.upserted;
    joined += r.joined;
    if (((i - fromRow) / MAX_BPS_UPSERT_ROWS) % 10 === 0 || i + batch.length >= rows.length) {
      out(`  ${i + batch.length}/${rows.length} rows (resume with --from-row ${i + batch.length})`);
    }
  }
  // The row count marks the file loaded; a resumed load counts the whole file.
  await admin("POST", `/admin/sources/snapshots/${snap.snapshotId}/loaded`, {
    row_count: rows.length,
  });
  out(`  done: ${upserted} rows posted, ${joined} joined to a government`);
}

runState.stage = "status";
const periods = [...new Set(files.filter((f) => f.geo_level === "place").map((f) => f.period))];
for (const period of periods.length > 0 ? periods : [undefined]) {
  const status = await admin(
    "GET",
    `/admin/census-bps/status?unmatched=25${period ? `&period=${period}` : ""}`,
  );
  for (const s of status.snapshots.filter((x) => files.some((f) => f.filename === x.filename))) {
    out(
      `snapshot ${s.id} ${s.filename} (${s.geo_level} ${s.period}): ${s.rows} rows, ${s.joined} joined ` +
        `(place ${s.joined_by.place}, mcd ${s.joined_by.mcd}, county ${s.joined_by.county}), ` +
        `${s.units_total} units`,
    );
  }
  out(`coverage of active governments by place files, period ${status.coverage_period}:`);
  for (const c of status.coverage) {
    out(
      `  ${c.gov_type}: ${c.with_permits}/${c.governments} (${c.pct}% by count, ${c.pop_pct}% by population)`,
    );
  }
  out(`unmatched place rows: ${status.unmatched_rows}; most units first:`);
  for (const u of status.unmatched) {
    out(
      `  ${u.fips_state} ${u.name} (id ${u.bps_id}, county ${u.fips_county}, place ${u.fips_place ?? "-"}, ` +
        `mcd ${u.fips_mcd ?? "-"}): ${u.units_total} units`,
    );
  }
}
out(`failed api attempts: ${retryStats.failedAttempts}`);
