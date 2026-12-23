#!/usr/bin/env node
// Loads one Census finance individual unit file (a CENSUS_FINANCE_SOURCES entry: the 2022
// Census of Governments or the 2024 Annual Survey) into src_census_finance (migration 0023;
// core/src/census-finance.ts). Each survey year is its own snapshot; rows are keyed on it.
// Same provenance chain as load_census_gus.py (.claude/rules/sources.md):
//   1. Ask the api to download the official zip and store it raw in R2
//      (POST /admin/sources/<source>/snapshot). It returns the snapshot's sha256.
//   2. Download the same file here and refuse to continue unless its sha256 matches, so the rows
//      loaded provably come from the stored snapshot.
//   3. Unzip, parse the PID and item files with core, and post counties, cities and townships in
//      batches (POST /admin/census-finance/upsert). The api validates every row and links each to
//      a government only when PID6, FIPS state and type all match.
//   4. Record the row count on the snapshot, then print the join rate (GET .../status).
// The parse runs here rather than in a Worker: the item file is 45 MB of fixed-width text.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-finance.mjs
//       --source census_finance_2024 [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/load-census-finance.mjs --source census_finance_2024 --dry-run
//       [--zip PATH]
//       (no admin key, nothing posted: parse the zip — downloaded, or a local copy — and print
//        row counts and a few sample totals)
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import {
  CENSUS_FINANCE_SOURCES,
  CENSUS_FINANCE_SOURCE_IDS,
  MAX_FINANCE_UPSERT_ROWS,
  SOURCES,
  buildFinanceRows,
  isCensusFinanceSource,
  parseFinanceItems,
  parseFinancePid,
} from "../core/dist/index.js";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const out = (s) => process.stdout.write(`${s}\n`);

// No default: loading the wrong year's file under a snapshot must take a deliberate choice.
const SOURCE = option(args, "source", undefined);
if (SOURCE === undefined || !isCensusFinanceSource(SOURCE)) {
  process.stderr.write(
    `--source is required, one of: ${CENSUS_FINANCE_SOURCE_IDS.join(", ")}` +
      (SOURCE === undefined ? "\n" : ` (got "${SOURCE}")\n`),
  );
  process.exit(2);
}
const { files: FILES, year: YEAR } = CENSUS_FINANCE_SOURCES[SOURCE];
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
  const dir = mkdtempSync(join(tmpdir(), "census-finance-"));
  try {
    const zipPath = join(dir, "finance.zip");
    writeFileSync(zipPath, zip);
    const pid = parseFinancePid(unzipMember(zipPath, FILES.pid));
    const items = parseFinanceItems(unzipMember(zipPath, FILES.items));
    return buildFinanceRows(pid, items);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

if (dryRun) {
  const local = option(args, "zip", undefined);
  const zip = local ? readFileSync(local) : await download(SOURCE_URL);
  out(`${SOURCE} (${YEAR}) zip sha256=${sha256(zip)} bytes=${zip.length}`);
  const rows = shape(zip);
  const by = (k) => rows.reduce((m, r) => ({ ...m, [r[k]]: (m[r[k]] ?? 0) + 1 }), {});
  out(
    `rows=${rows.length} by type ${JSON.stringify(by("unit_type"))} by data_year ${JSON.stringify(by("data_year"))}`,
  );
  out(
    `with items=${rows.filter((r) => r.item_count > 0).length} revenue>0=${rows.filter((r) => r.total_revenue > 0).length}` +
      ` expenditure>0=${rows.filter((r) => r.total_expenditure > 0).length} debt>0=${rows.filter((r) => r.debt_outstanding > 0).length}` +
      ` imputed=${rows.filter((r) => r.imputed).length} no fiscal_year_end=${rows.filter((r) => !r.fiscal_year_end).length}`,
  );
  for (const r of [...rows]
    .sort((a, b) => (b.total_revenue ?? 0) - (a.total_revenue ?? 0))
    .slice(0, 3)) {
    out(
      `  ${r.finance_id} ${r.name}: revenue ${r.total_revenue}k, spending ${r.total_expenditure}k, debt ${r.debt_outstanding}k`,
    );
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
out(`parsed ${rows.length} county, city and township finance units (${SOURCE})`);
let upserted = 0;
let joined = 0;
for (let i = 0; i < rows.length; i += MAX_FINANCE_UPSERT_ROWS) {
  const batch = rows.slice(i, i + MAX_FINANCE_UPSERT_ROWS);
  const r = await admin("POST", "/admin/census-finance/upsert", {
    snapshot_id: snap.snapshotId,
    rows: batch,
  });
  upserted += r.upserted;
  joined += r.joined;
  out(`  ${i + batch.length}/${rows.length} joined so far ${joined}`);
}
await admin("POST", `/admin/sources/snapshots/${snap.snapshotId}/loaded`, { row_count: upserted });
const status = await admin("GET", "/admin/census-finance/status");
out(`done: ${upserted} rows, ${joined} joined to a government`);
for (const sn of status.snapshots) {
  out(
    `  snapshot ${sn.id} ${sn.source}: ${sn.joined_rows}/${sn.rows} rows joined; ` +
      `${sn.governments} active governments (${sn.pct}% by count, ${sn.pop_pct}% by population)`,
  );
}
out("  latest data year per government:");
for (const y of status.latest_year) {
  out(
    `    ${y.data_year ?? "no figures"}: ${y.governments} governments (${y.pop_pct}% of population)`,
  );
}
for (const c of status.coverage) {
  out(
    `  ${c.gov_type}: ${c.with_finance}/${c.governments} governments (${c.pct}% by count, ${c.pop_pct}% by population),` +
      ` with figures ${c.with_figures} (${c.figures_pct}% / ${c.figures_pop_pct}%);` +
      ` revenue ${c.with_revenue}, spending ${c.with_expenditure}, debt ${c.with_debt}, imputed ${c.imputed} (${c.imputed_pop_pct}% of population)`,
  );
}
