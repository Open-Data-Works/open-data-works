#!/usr/bin/env node
// Loads one opioid settlement payments file (an OPIOID_SOURCES entry, core/src/opioid-payments.ts)
// into src_opioid_payments (per recipient) or src_opioid_state_payments (per state; migration
// 0031). Same provenance chain as load-census-employment.mjs (.claude/rules/sources.md):
//   1. Ask the api to download the publisher's file and store it raw in R2
//      (POST /admin/sources/<source>/snapshot). It returns the snapshot's sha256.
//   2. Wait out the host's crawl delay, download the same file here and refuse to continue unless
//      its sha256 matches, so the rows loaded provably come from the stored snapshot.
//   3. Shape it with core (XLSX members via `unzip -p`, PDF text via `pdftotext -layout`, HTML as
//      is) and post rows in batches (POST /admin/opioid-payments/upsert or /state-upsert). The api
//      validates every row and links a recipient to a government only on one exact name match.
//   4. Record the row count on the snapshot and print GET /admin/opioid-payments/status.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-opioid-payments.mjs \
//       --source <source> [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/load-opioid-payments.mjs --source <source> --dry-run \
//       [--file PATH] [--governments JSON]
//       (no admin key, nothing posted: parse the file — downloaded, or a local copy — and print
//        rows by settlement, round and amount kind. --governments takes a JSON array of
//        {id, name, gov_type, state, county_name} (the state's active governments, e.g. a D1 query
//        result) and prints the offline match with every recipient that is not linked.)
//
// Needs the built core (pnpm turbo build --filter=@gap-map/core), `unzip` for XLSX sources and
// `pdftotext` (poppler-utils) for PDF sources.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import { allowed, parseRobots } from "./lib/polite.mjs";
import {
  MAX_OPIOID_UPSERT_ROWS,
  OPIOID_SOURCES,
  OPIOID_SOURCE_IDS,
  SOURCES,
  XLSX_MEMBERS,
  explainOpioidMatches,
  isOpioidSource,
  parseDashboardStateTables,
  parseMnPayments,
  parseNyInitialPayments,
  parseOhioPayment1,
  readXlsxSheet,
  xlsxSheetMembers,
} from "../core/dist/index.js";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
// The least wait between two GETs to a publisher's host (nationalopioidsettlement.com asks for
// Crawl-delay: 10); a longer Crawl-delay in its robots.txt wins.
const CRAWL_DELAY_MS = 11_000;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const out = (s) => process.stdout.write(`${s}\n`);

const SOURCE = option(args, "source", undefined);
if (SOURCE === undefined || !isOpioidSource(SOURCE)) {
  process.stderr.write(
    `--source is required, one of: ${OPIOID_SOURCE_IDS.join(", ")}` +
      (SOURCE === undefined ? "\n" : ` (got "${SOURCE}")\n`),
  );
  process.exit(2);
}
const SPEC = OPIOID_SOURCES[SOURCE];

async function download(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} ${url} (not retried)`);
  return Buffer.from(await res.arrayBuffer());
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Reads the host's robots.txt (as our User-Agent) and stops unless the file's path is allowed.
 * Returns the wait to keep between GETs to the host. A missing robots.txt (4xx) allows all; a
 * 5xx or 429 stops the run.
 */
async function robotsDelay(url) {
  const res = await fetch(new URL("/robots.txt", url), {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 429 || res.status >= 500) {
    throw new Error(`robots.txt answered HTTP ${res.status}; stopping (not retried)`);
  }
  const robots = parseRobots(res.ok ? await res.text() : "");
  if (!allowed(robots, url)) {
    process.stderr.write(`robots.txt of ${new URL(url).host} disallows ${url}; nothing fetched\n`);
    process.exit(3);
  }
  return Math.max(CRAWL_DELAY_MS, robots.delayMs + 1_000);
}

function run(cmd, argv, encoding = "utf8") {
  const r = spawnSync(cmd, argv, { maxBuffer: 200 * 1024 * 1024, encoding });
  if (r.error) throw new Error(`${cmd} failed (is it installed?): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

/** The file's bytes → rows (recipients) or state rows, by the source's format. */
function shape(buf) {
  const dir = mkdtempSync(join(tmpdir(), "opioid-"));
  try {
    const path = join(dir, `file.${SPEC.format}`);
    writeFileSync(path, buf);
    if (SPEC.format === "xlsx") {
      const member = (m) => run("unzip", ["-p", path, m]);
      const styles = member(XLSX_MEMBERS.styles);
      const shared = member(XLSX_MEMBERS.sharedStrings);
      const sheets = xlsxSheetMembers(member(XLSX_MEMBERS.workbook), member(XLSX_MEMBERS.rels)).map(
        (s) => readXlsxSheet(s.name, member(s.member), shared, styles),
      );
      if (SOURCE === "opioid_mn_ag_payments") return parseMnPayments(sheets);
    }
    if (SPEC.format === "html" && SOURCE === "opioid_ny_ag_initial_payments") {
      return parseNyInitialPayments(buf.toString("utf8"));
    }
    if (SPEC.format === "pdf") {
      const text = run("pdftotext", ["-layout", path, "-"]);
      if (SOURCE === "opioid_oh_distributor_payment1") {
        const { rows, skipped } = parseOhioPayment1(text);
        for (const line of skipped) out(`skipped (no allocation of its own): ${line}`);
        return rows;
      }
      return parseDashboardStateTables(text);
    }
    throw new Error(`no parser for ${SOURCE}`);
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
const dollars = (cents) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function report(rows) {
  if (SPEC.table === "states") {
    out(
      `state rows=${rows.length} by settlement ${JSON.stringify(tally(rows, (r) => r.settlement))}`,
    );
    out(`as_of ${[...new Set(rows.map((r) => r.as_of))].join(", ")}`);
    return;
  }
  out(
    `rows=${rows.length} recipients=${new Set(rows.map((r) => r.recipient_name)).size}` +
      ` by kind ${JSON.stringify(tally(rows, (r) => r.recipient_kind))}`,
  );
  const sums = {};
  for (const r of rows) {
    const k = `${r.settlement} | ${r.round_label} | ${r.amount_kind}`;
    sums[k] = sums[k] ?? { n: 0, cents: 0 };
    sums[k].n++;
    sums[k].cents += r.amount_cents;
  }
  for (const [k, v] of Object.entries(sums)) out(`  ${k}: ${v.n} rows, ${dollars(v.cents)}`);
  const byKind = {};
  for (const r of rows) byKind[r.amount_kind] = (byKind[r.amount_kind] ?? 0) + r.amount_cents;
  out(
    `total by amount kind ${JSON.stringify(Object.fromEntries(Object.entries(byKind).map(([k, c]) => [k, dollars(c)])))}`,
  );
}

if (dryRun) {
  const local = option(args, "file", undefined);
  let buf;
  if (local) buf = readFileSync(local);
  else {
    await sleep(await robotsDelay(SOURCES[SOURCE].url));
    buf = await download(SOURCES[SOURCE].url);
  }
  out(`${SOURCE} sha256=${sha256(buf)} bytes=${buf.length}`);
  const rows = shape(buf);
  report(rows);
  const govPath = option(args, "governments", undefined);
  if (SPEC.table === "recipients" && govPath) {
    const govs = JSON.parse(readFileSync(govPath, "utf8"));
    const matches = explainOpioidMatches(rows, govs);
    out(
      `match: ${JSON.stringify(tally(matches, (m) => m.match.status))} of ${matches.length} recipients`,
    );
    for (const m of matches) {
      if (m.match.status === "matched") continue;
      const ids = m.match.status === "ambiguous" ? ` (${m.match.governmentIds.join(", ")})` : "";
      out(`  ${m.match.status} ${m.state} "${m.recipient}"${ids}`);
    }
  }
  process.exit(0);
}

const admin = adminClient(args, { timeoutMs: 300_000 });
// Robots first, then a full delay before each of the two GETs (the api's, then ours), so even
// back-to-back runs against one host keep the delay.
const delayMs = await robotsDelay(SOURCES[SOURCE].url);
await sleep(delayMs);
const snap = await admin("POST", `/admin/sources/${SOURCE}/snapshot`, {});
out(
  `snapshot ${snap.snapshotId} duplicate=${snap.duplicate} sha256=${snap.sha256} key=${snap.r2Key}`,
);
await sleep(delayMs);
const buf = await download(snap.sourceUrl);
const localSha = sha256(buf);
if (localSha !== snap.sha256) {
  process.stderr.write(
    `sha256 mismatch: stored ${snap.sha256}, downloaded ${localSha}. The file changed between the two\n` +
      "downloads (an HTML page may differ per request); nothing was loaded.\n",
  );
  process.exit(1);
}
const rows = shape(buf);
report(rows);
const path =
  SPEC.table === "states" ? "/admin/opioid-payments/state-upsert" : "/admin/opioid-payments/upsert";
let upserted = 0;
const counts = { matched: 0, ambiguous: 0, unmatched: 0 };
for (let i = 0; i < rows.length; i += MAX_OPIOID_UPSERT_ROWS) {
  const r = await admin("POST", path, {
    snapshot_id: snap.snapshotId,
    rows: rows.slice(i, i + MAX_OPIOID_UPSERT_ROWS),
  });
  upserted += r.upserted;
  for (const k of Object.keys(counts)) counts[k] += r[k] ?? 0;
}
await admin("POST", `/admin/sources/snapshots/${snap.snapshotId}/loaded`, { row_count: upserted });
out(
  `done: ${upserted} rows${SPEC.table === "recipients" ? ` (rows by match ${JSON.stringify(counts)})` : ""}`,
);
const status = await admin("GET", "/admin/opioid-payments/status");
out(JSON.stringify(status, null, 2));
