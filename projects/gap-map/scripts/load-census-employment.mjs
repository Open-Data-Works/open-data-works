#!/usr/bin/env node
// Loads one Census employment individual unit file (a CENSUS_EMPLOYMENT_SOURCES entry: the 2022
// Census of Governments) into src_census_employment (migration 0029;
// core/src/census-employment.ts). Aggregates only: headcount and March payroll per government
// and function. Same provenance chain as load-census-finance.mjs (.claude/rules/sources.md):
//   1. Ask the api to download the official zip and store it raw in R2
//      (POST /admin/sources/<source>/snapshot). It returns the snapshot's sha256.
//   2. Download the same file here and refuse to continue unless its sha256 matches, so the rows
//      loaded provably come from the stored snapshot.
//   3. Unzip, parse the data and id files with core, and post counties, cities and townships in
//      batches (POST /admin/census-employment/upsert). The api validates every row and links each
//      to a government only when governments.id = PID6 and governments.census_gid = unit id.
//   4. Record the row count on the snapshot, then print the join rate and flag shares
//      (GET /admin/census-employment/status).
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-employment.mjs
//       --source census_employment_2022 [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/load-census-employment.mjs --source census_employment_2022 \
//       --dry-run [--zip PATH] [--governments CSV] [--sample N]
//       (no admin key, nothing posted: parse the zip — downloaded, or a local copy — and print
//        row, unit, function and flag counts. --governments takes a CSV with header columns `id`
//        and `census_gid` (one row per directory government) and prints the offline join with a
//        reason for every unit that does not join. --sample N prints N rows, chosen by a fixed
//        seed, as JSON lines for spot checks against the raw file.)
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import {
  CENSUS_EMPLOYMENT_SOURCES,
  CENSUS_EMPLOYMENT_SOURCE_IDS,
  MAX_EMPLOYMENT_UPSERT_ROWS,
  SOURCES,
  TOTAL_FUNCTION_CODE,
  buildEmploymentRows,
  employmentFlagKind,
  explainEmploymentJoin,
  isCensusEmploymentSource,
  parseEmploymentData,
  parseEmploymentIds,
} from "../core/dist/index.js";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const out = (s) => process.stdout.write(`${s}\n`);

// No default: loading the wrong year's file under a snapshot must take a deliberate choice.
const SOURCE = option(args, "source", undefined);
if (SOURCE === undefined || !isCensusEmploymentSource(SOURCE)) {
  process.stderr.write(
    `--source is required, one of: ${CENSUS_EMPLOYMENT_SOURCE_IDS.join(", ")}` +
      (SOURCE === undefined ? "\n" : ` (got "${SOURCE}")\n`),
  );
  process.exit(2);
}
const { files: FILES, year: YEAR } = CENSUS_EMPLOYMENT_SOURCES[SOURCE];
const SOURCE_URL = SOURCES[SOURCE].url;

async function download(url) {
  const res = await politeFetch(url, { timeoutMs: 120_000 });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

function unzipMember(zipPath, member) {
  const r = spawnSync("unzip", ["-p", zipPath, member], {
    maxBuffer: 200 * 1024 * 1024,
    encoding: "latin1",
  });
  if (r.error)
    throw new Error(`unzip failed (is the unzip command installed?): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`unzip ${member} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

function shape(zip) {
  const dir = mkdtempSync(join(tmpdir(), "census-employment-"));
  try {
    const zipPath = join(dir, "employment.zip");
    writeFileSync(zipPath, zip);
    const ids = parseEmploymentIds(unzipMember(zipPath, FILES.ids));
    const records = parseEmploymentData(unzipMember(zipPath, FILES.data));
    return buildEmploymentRows(ids, records);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const tally = (items, key) => {
  const m = {};
  for (const x of items) m[key(x)] = (m[key(x)] ?? 0) + 1;
  return m;
};

/** `id,census_gid,...` with a header row; values are digits only, so no quoting. */
function readGovernments(path) {
  const [header, ...lines] = readFileSync(path, "utf8").split(/\r?\n/);
  const cols = header.split(",");
  const idAt = cols.indexOf("id");
  const gidAt = cols.indexOf("census_gid");
  if (idAt < 0 || gidAt < 0) throw new Error(`${path}: header needs id and census_gid columns`);
  return lines
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const f = l.split(",");
      return { id: f[idAt], census_gid: f[gidAt] || null };
    });
}

if (dryRun) {
  const local = option(args, "zip", undefined);
  const zip = local ? readFileSync(local) : await download(SOURCE_URL);
  out(`${SOURCE} (${YEAR}) zip sha256=${sha256(zip)} bytes=${zip.length}`);
  const rows = shape(zip);
  const totals = rows.filter((r) => r.function_code === TOTAL_FUNCTION_CODE);
  const units = new Set(rows.map((r) => r.unit_id));
  out(
    `rows=${rows.length} units=${units.size} units with a ${TOTAL_FUNCTION_CODE} row=${totals.length}` +
      ` by type ${JSON.stringify(tally(totals, (r) => r.unit_type))}` +
      ` function codes=${new Set(rows.map((r) => r.function_code)).size}`,
  );
  out(
    `ft_employees flags (all rows) ${JSON.stringify(tally(rows, (r) => r.ft_employees_flag ?? "blank"))}`,
  );
  for (const v of ["ft_employees", "ft_payroll", "pt_employees", "pt_payroll"]) {
    const kinds = tally(totals, (r) => employmentFlagKind(r[`${v}_flag`]));
    const pct = (n) => `${(Math.round((1000 * (n ?? 0)) / totals.length) / 10).toFixed(1)}%`;
    out(
      `  ${TOTAL_FUNCTION_CODE} rows, ${v}: reported ${pct(kinds.reported)}, imputed ${pct(kinds.imputed)}, unflagged ${pct(kinds.unflagged)}`,
    );
  }
  out(
    `totals: ft_employees=${totals.reduce((n, r) => n + r.ft_employees, 0)} ft_payroll=${totals.reduce((n, r) => n + r.ft_payroll, 0)}`,
  );
  const govPath = option(args, "governments", undefined);
  if (govPath) {
    const report = explainEmploymentJoin(rows, readGovernments(govPath));
    out(
      `join: ${report.joined}/${report.units} units joined; unjoined by reason ${JSON.stringify(tally(report.unjoined, (u) => u.reason))}`,
    );
    for (const u of report.unjoined) {
      out(`  unjoined ${u.unit_id} pid6=${u.pid6} ${u.reason}${u.detail ? ` (${u.detail})` : ""}`);
    }
  } else {
    out("join: skipped (pass --governments CSV to check it offline)");
  }
  const sample = Number(option(args, "sample", "0"));
  // A fixed-seed LCG so the same file always gives the same sample.
  let seed = 20221;
  for (let i = 0; i < sample; i++) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    out(`sample ${JSON.stringify(rows[seed % rows.length])}`);
  }
  process.exit(0);
}

const admin = adminClient(args, { timeoutMs: 300_000 });
const snap = await admin("POST", `/admin/sources/${SOURCE}/snapshot`, {});
out(
  `snapshot ${snap.snapshotId} duplicate=${snap.duplicate} sha256=${snap.sha256} key=${snap.r2Key}`,
);
const zip = await download(snap.sourceUrl);
const localSha = sha256(zip);
if (localSha !== snap.sha256) {
  process.stderr.write(
    `sha256 mismatch: stored ${snap.sha256}, downloaded ${localSha}. The file changed between the two\n` +
      "downloads; run again so the stored snapshot and the parsed rows are the same file.\n",
  );
  process.exit(1);
}
const rows = shape(zip);
out(`parsed ${rows.length} county, city and township rows (${SOURCE})`);
let upserted = 0;
let joined = 0;
for (let i = 0; i < rows.length; i += MAX_EMPLOYMENT_UPSERT_ROWS) {
  const batch = rows.slice(i, i + MAX_EMPLOYMENT_UPSERT_ROWS);
  const r = await admin("POST", "/admin/census-employment/upsert", {
    snapshot_id: snap.snapshotId,
    rows: batch,
  });
  upserted += r.upserted;
  joined += r.joined;
  if ((i / MAX_EMPLOYMENT_UPSERT_ROWS) % 25 === 0 || i + batch.length === rows.length) {
    out(`  ${i + batch.length}/${rows.length} rows, joined so far ${joined}`);
  }
}
await admin("POST", `/admin/sources/snapshots/${snap.snapshotId}/loaded`, { row_count: upserted });
const status = await admin("GET", "/admin/census-employment/status");
out(`done: ${upserted} rows, ${joined} rows joined to a government`);
for (const sn of status.snapshots) {
  out(
    `  snapshot ${sn.id} ${sn.source}: ${sn.rows} rows, ${sn.joined_units}/${sn.units} units joined, ` +
      `${sn.function_codes} function codes`,
  );
  for (const f of sn.total_row_flags) {
    out(
      `    ${TOTAL_FUNCTION_CODE} ${f.value}: reported ${f.reported_pct}%, imputed ${f.imputed_pct}%, unflagged ${f.unflagged}`,
    );
  }
}
for (const c of status.coverage) {
  out(
    `  ${c.gov_type}: ${c.with_employment}/${c.governments} active governments (${c.pct}% by count, ${c.pop_pct}% by population)`,
  );
}
