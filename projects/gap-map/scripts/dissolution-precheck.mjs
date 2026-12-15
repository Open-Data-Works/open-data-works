#!/usr/bin/env node
// Dissolution pre-check: lists governments that no longer exist BEFORE agents search for their
// websites (core/src/dissolution-precheck.ts). It RECORDS NOTHING: it writes a list file in the
// shape scripts/dissolve.mjs takes, and a review file for the doubtful ones. Recording is a
// separate step a person approves (ruling odw-record-dissolutions-2026-12-14).
//
// Provenance chain, per Census BAS boundary-change file (.claude/rules/sources.md):
//   1. Read robots.txt of www2.census.gov and refuse a disallowed path.
//   2. Ask the api to download the file and store it raw in R2 + source_snapshots
//      (POST /admin/dissolution-precheck/snapshot); it returns the sha256.
//   3. Download the same file here and refuse to go on unless the sha256 matches.
//   4. Parse it with core (txt, or xlsx members via `unzip -p`), keep the deleted entities
//      (action X), match them to ACTIVE governments on FIPS (POST .../match, read-only).
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/dissolution-precheck.mjs
//       [--year 2024 ...] (default: every BAS year core knows) [--out DIR] [--since YYYY]
//       [--api URL] [--secret-file PATH]
//
// --since YYYY drops changes that took effect before YYYY (default: none dropped; an old
// effective date goes to the review file instead, because Census keys some years late and Leary TX
// (2019) is still in the directory).
// Writes DIR/dissolve-candidates.json (ran_by, successor_name and source_url are empty: dissolve.mjs
// refuses it until a person fills them in with the confirming official record) and DIR/dissolve-review.json.
// CANDIDATES, NOT FACTS: an action X is a federal change record, and 2 of the 5 X rows of the 2023-2025
// files are wrong for us (Essex Junction VT: the village became the city we list; Duncan AZ: still a
// town). Confirm each candidate against an official record, then record only the confirmed ones. Needs the built core
// (pnpm turbo build --filter=@gap-map/core) and `unzip` for the xlsx year.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { adminClient, option } from "./lib/admin.mjs";
import { USER_AGENT, allowed, get, parseRobots } from "./lib/polite.mjs";
import { logUncaught } from "./lib/retry.mjs";
import {
  BAS_YEARS,
  XLSX_MEMBERS,
  basFile,
  buildPrecheckList,
  deletedEntities,
  parseBasRows,
  readXlsxSheet,
  splitBasText,
  xlsxSheetMembers,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const out = (s) => process.stdout.write(`${s}\n`);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};

const years = args.flatMap((a, i) => (args[i - 1] === "--year" ? [Number(a)] : []));
const wanted = years.length > 0 ? years : [...BAS_YEARS];
const since = Number(option(args, "since", "0"));
if (!Number.isInteger(since)) fail("--since must be a year");
const outDir = option(args, "out", ".");
mkdirSync(outDir, { recursive: true });
let files;
try {
  files = wanted.map((y) => basFile(y));
} catch (err) {
  fail(String(err?.message ?? err));
}
const call = adminClient(args, { timeoutMs: 300_000 });
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** robots.txt of the host, once; a disallowed path is never fetched. */
let robots;
async function checkRobots(url) {
  if (!robots) {
    const p = await get(`${new URL(url).origin}/robots.txt`);
    if (!p) fail("robots.txt unreachable: not fetching");
    robots = p.status === 200 ? parseRobots(p.body) : parseRobots("");
  }
  if (!allowed(robots, url)) fail(`robots.txt disallows ${url}: stopping`);
}

function run(cmd, argv) {
  const r = spawnSync(cmd, argv, { maxBuffer: 200 * 1024 * 1024, encoding: "utf8" });
  if (r.error) throw new Error(`${cmd} failed (is it installed?): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

/** The file's bytes → rows of cells (header first). */
function toRows(buf, file) {
  if (file.format === "txt") return splitBasText(buf.toString("latin1"));
  const dir = mkdtempSync(join(tmpdir(), "bas-"));
  try {
    const path = join(dir, "file.xlsx");
    writeFileSync(path, buf);
    const member = (m) => run("unzip", ["-p", path, m]);
    const [first] = xlsxSheetMembers(member(XLSX_MEMBERS.workbook), member(XLSX_MEMBERS.rels));
    if (!first) throw new Error("the workbook has no sheet");
    const sheet = readXlsxSheet(
      first.name,
      member(first.member),
      member(XLSX_MEMBERS.sharedStrings),
      member(XLSX_MEMBERS.styles),
    );
    return Array.from(sheet.rows, (r) => Array.from(r ?? [], (c) => c?.value ?? null));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const all = [];
const hits = [];
const unmatched = [];
const urlOf = new Map();
for (const file of files) {
  await checkRobots(file.url);
  const snap = await call("POST", "/admin/dissolution-precheck/snapshot", { year: file.year });
  const res = await fetch(file.url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) fail(`download failed: HTTP ${res.status} ${file.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha256(buf) !== snap.sha256) {
    fail(`${file.filename}: the file here does not match snapshot ${snap.snapshotId}; run again`);
  }
  const changes = parseBasRows(toRows(buf, file));
  const deleted = deletedEntities(changes).filter(
    (c) => (c.effectiveDate ?? `${c.keyingYear}`).slice(0, 4) >= String(since),
  );
  all.push(...changes);
  for (const c of deleted) urlOf.set(c.basId + c.stateFips, file.url);
  for (let i = 0; i < deleted.length; i += 200) {
    const m = await call("POST", "/admin/dissolution-precheck/match", {
      changes: deleted.slice(i, i + 200),
    });
    hits.push(...m.hits);
    unmatched.push(...m.unmatched);
  }
  out(
    `${file.filename} snapshot=${snap.snapshotId} duplicate=${snap.duplicate} rows=${changes.length} ` +
      `deleted(since ${since})=${deleted.length}`,
  );
}

const list = buildPrecheckList(hits, all, (c) => urlOf.get(c.basId + c.stateFips));
writeFileSync(
  join(outDir, "dissolve-candidates.json"),
  JSON.stringify(
    { ran_by: "FILL IN: the session URL that approves recording", items: list.items },
    null,
    2,
  ),
);
writeFileSync(
  join(outDir, "dissolve-review.json"),
  JSON.stringify({ review: list.review, not_in_directory: unmatched.length }, null, 2),
);
out(
  `matched ${hits.length} hits -> ${list.items.length} for dissolve.mjs, ${list.review.length} to review, ` +
    `${unmatched.length} deleted entities not in the directory (already inactive or never listed)`,
);
out(
  `wrote ${join(outDir, "dissolve-candidates.json")} and ${join(outDir, "dissolve-review.json")}; nothing recorded`,
);
