#!/usr/bin/env node
// Loads EPA's drinking water systems (ECHO SDWA bulk download) into src_epa_water_systems
// (migration 0028; core/src/epa-water.ts), joined to the directory governments that own or run
// them. Provenance chain (.claude/rules/sources.md):
//   1. Download the zip here (or use --zip PATH) and hash it.
//   2. Store it byte-for-byte in R2 through the api's multipart archive
//      (POST /admin/research-archive/begin|part|complete, source epa_sdwa). The api re-hashes the
//      stored object and registers it in source_snapshots only when it is this exact file; an
//      unchanged file comes back as a duplicate of the snapshot already holding it.
//   3. Stream the zip's systems, areas, violations and lead files, aggregate per system, and match
//      each system to a government (GET /admin/epa-water/governments, one state at a time).
//   4. Post the rows in batches (POST /admin/epa-water/upsert; refused until EPA_WATER_AS_OF in
//      core/src/epa-water.ts has this file's quarter, and the refusal prints the line), record the row count on the
//      snapshot, and print the join rate (GET /admin/epa-water/status).
// The parse runs here rather than in a Worker: the violations file is 4 GB of CSV.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-epa-water.mjs [--zip PATH]
//       [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/load-epa-water.mjs --dry-run --zip PATH --governments CSV
//       [--out DIR] [--sample N] [--seed S]
//       (no admin key, nothing posted or stored: shape and match against a governments CSV —
//        the Census GUS "General Purpose" sheet saved as CSV, the same file and ids D1 was
//        loaded from — print coverage, and with --out write rows.csv and a seeded hand-check
//        sample of N joined rows, sample.csv)
//
// Needs the `unzip` command and the built core (pnpm turbo build --filter=@gap-map/core).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { adminClient, adminSecret, apiBase, option } from "./lib/admin.mjs";
import {
  AREA_COLUMNS,
  CsvRecordReader,
  EPA_SDWA_FILES,
  EPA_SDWA_SOURCE,
  EPA_SDWA_URL,
  LEAD_COLUMNS,
  LeadAggregator,
  MAX_WATER_UPSERT_ROWS,
  SYSTEM_COLUMNS,
  VIOLATION_COLUMNS,
  ViolationAggregator,
  addAreaRecord,
  buildGovernmentIndex,
  buildWaterRows,
  columnIndex,
  parseSystemRecord,
  validateWaterRow,
  windowStart,
} from "../core/dist/index.js";
import { politeFetcher } from "./lib/polite-request.mjs";

const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);
const PART_BYTES = 32 * 1024 * 1024;
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const out = (s) => process.stdout.write(`${s}\n`);

/** Streams one zip member's CSV records to `onRecord(get, record)`; returns the record count. */
async function eachRecord(zipPath, member, needed, onRecord) {
  const child = spawn("unzip", ["-p", zipPath, member], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve, reject) => {
    child.on("error", (e) => reject(new Error(`unzip failed (is it installed?): ${e.message}`)));
    child.on("close", (code) => resolve(code));
  });
  child.stdout.setEncoding("utf8");
  const reader = new CsvRecordReader();
  let get = null;
  let n = 0;
  const take = (records) => {
    for (const r of records) {
      if (!get) {
        get = columnIndex(r, needed);
        continue;
      }
      if (r.length === 1 && r[0] === "") continue;
      onRecord(get, r);
      n++;
    }
  };
  for await (const chunk of child.stdout) take(reader.push(chunk));
  take(reader.end());
  const code = await exited;
  if (code !== 0) throw new Error(`unzip ${member} exited ${code}: ${stderr}`);
  return n;
}

/** Census GUS "General Purpose" sheet as CSV → the matcher's governments (active only). */
function governmentsFromCsv(path) {
  const reader = new CsvRecordReader();
  const records = [...reader.push(readFileSync(path, "utf8")), ...reader.end()];
  const get = columnIndex(records[0], [
    "CENSUS_ID_PID6",
    "UNIT_NAME",
    "UNIT_TYPE",
    "STATE",
    "FIPS_COUNTY",
    "POPULATION",
    "IS_ACTIVE",
  ]);
  const types = {
    "1 - COUNTY": "county",
    "2 - MUNICIPAL": "municipal",
    "3 - TOWNSHIP": "township",
  };
  return records
    .slice(1)
    .filter((r) => r.length > 1 && get(r, "IS_ACTIVE") === "Y")
    .map((r) => ({
      id: get(r, "CENSUS_ID_PID6").padStart(6, "0"),
      name: get(r, "UNIT_NAME"),
      gov_type: types[get(r, "UNIT_TYPE")],
      state: get(r, "STATE"),
      fips_county: get(r, "FIPS_COUNTY") || null,
      population: /^\d+$/.test(get(r, "POPULATION")) ? Number(get(r, "POPULATION")) : null,
    }));
}

async function sha256File(path) {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

async function download(url, path) {
  const res = await politeFetch(url, { timeoutMs: 30 * 60_000 });
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status} ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(path));
}

/** Shapes every active community water system and matches it. */
async function shape(zipPath, governments) {
  const systems = [];
  await eachRecord(zipPath, EPA_SDWA_FILES.systems, SYSTEM_COLUMNS, (get, r) => {
    const s = parseSystemRecord(get, r);
    if (s) systems.push(s);
  });
  if (systems.length === 0) throw new Error("no active community water systems in the file");
  const asOf = systems[0].as_of;
  if (systems.some((s) => s.as_of !== asOf)) throw new Error("systems span several quarters");
  const since = windowStart(asOf);
  const keep = new Set(systems.map((s) => s.pwsid));
  out(`systems: ${systems.length} active community systems, as of ${asOf} (window from ${since})`);

  const areas = new Map();
  await eachRecord(zipPath, EPA_SDWA_FILES.areas, AREA_COLUMNS, (get, r) => {
    if (keep.has(get(r, "PWSID"))) addAreaRecord(areas, get, r);
  });
  const violations = new ViolationAggregator(keep, since);
  const nv = await eachRecord(zipPath, EPA_SDWA_FILES.violations, VIOLATION_COLUMNS, (get, r) =>
    violations.add(get, r),
  );
  out(`violations: ${nv} records read`);
  const lead = new LeadAggregator(keep, since);
  await eachRecord(zipPath, EPA_SDWA_FILES.lead, LEAD_COLUMNS, (get, r) => lead.add(get, r));
  return buildWaterRows(systems, areas, violations, lead, buildGovernmentIndex(governments));
}

/** Join-rate summary against the governments the rows were matched to. */
function summarize(rows, governments) {
  const byReason = {};
  for (const r of rows) byReason[r.match_reason] = (byReason[r.match_reason] ?? 0) + 1;
  out(
    `rows ${rows.length}; local/partnership owners ${rows.filter((r) => "LM".includes(r.owner_type) && r.owner_type).length}`,
  );
  out(`by reason ${JSON.stringify(byReason)}`);
  const joined = new Set(rows.filter((r) => r.government_id).map((r) => r.government_id));
  for (const type of ["all", "county", "municipal", "township"]) {
    const gs = governments.filter((g) => type === "all" || g.gov_type === type);
    const pop = gs.reduce((s, g) => s + (g.population ?? 0), 0);
    const hit = gs.filter((g) => joined.has(g.id));
    const hitPop = hit.reduce((s, g) => s + (g.population ?? 0), 0);
    out(
      `  ${type}: ${hit.length}/${gs.length} governments with a system (${((100 * hit.length) / gs.length).toFixed(1)}%),` +
        ` ${((100 * hitPop) / Math.max(pop, 1)).toFixed(1)}% of population`,
    );
  }
}

const CSV_COLUMNS = [
  "pwsid",
  "name",
  "state",
  "owner_type",
  "population_served",
  "counties_served",
  "cities_served",
  "government_id",
  "government_name",
  "government_population",
  "match_method",
  "match_reason",
  "health_violations_5y",
  "open_health_violations",
  "lead_90th_mg_l",
  "lead_90th_date",
];
const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function toCsv(rows, byId) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of rows) {
    const g = r.government_id ? byId.get(r.government_id) : null;
    const full = {
      ...r,
      government_name: g?.name ?? null,
      government_population: g?.population ?? null,
    };
    lines.push(CSV_COLUMNS.map((c) => csvCell(full[c])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** Deterministic sample (mulberry32 on the seed) of n items. */
function seededSample(items, n, seed) {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...items].sort((x, y) => (x.pwsid < y.pwsid ? -1 : 1));
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

if (dryRun) {
  const zip = option(args, "zip", undefined);
  const govCsv = option(args, "governments", undefined);
  if (!zip || !govCsv) {
    process.stderr.write("--dry-run needs --zip PATH and --governments CSV\n");
    process.exit(2);
  }
  out(`zip sha256=${await sha256File(zip)} bytes=${statSync(zip).size}`);
  const governments = governmentsFromCsv(govCsv);
  const rows = await shape(zip, governments);
  rows.forEach(validateWaterRow); // what the api would refuse, the dry run refuses too
  summarize(rows, governments);
  const dir = option(args, "out", undefined);
  if (dir) {
    mkdirSync(dir, { recursive: true });
    const byId = new Map(governments.map((g) => [g.id, g]));
    writeFileSync(join(dir, "rows.csv"), toCsv(rows, byId));
    const n = Number(option(args, "sample", "50"));
    const seed = Number(option(args, "seed", "20261203"));
    const sample = seededSample(
      rows.filter((r) => r.government_id),
      n,
      seed,
    );
    writeFileSync(join(dir, "sample.csv"), toCsv(sample, byId));
    out(
      `wrote ${join(dir, "rows.csv")} and ${join(dir, "sample.csv")} (${sample.length} rows, seed ${seed})`,
    );
  }
  process.exit(0);
}

// --- full load -------------------------------------------------------------------------------
const admin = adminClient(args, { timeoutMs: 600_000 });
const api = apiBase(args);
const secret = adminSecret(args);
const work = await mkdtemp(join(tmpdir(), "epa-sdwa-"));
try {
  let zip = option(args, "zip", undefined);
  if (!zip) {
    zip = join(work, "SDWA_latest_downloads.zip");
    out(`downloading ${EPA_SDWA_URL}`);
    await download(EPA_SDWA_URL, zip);
  }
  // When it was fetched from EPA: the file's own time (a --zip copy keeps its download time).
  const fetchedAt = statSync(zip)
    .mtime.toISOString()
    .replace(/\.\d+Z$/, "Z");
  const bytes = statSync(zip).size;
  const sha256 = await sha256File(zip);
  out(`zip sha256=${sha256} bytes=${bytes}`);

  const begin = await admin("POST", "/admin/research-archive/begin", {
    source: EPA_SDWA_SOURCE,
    source_url: EPA_SDWA_URL,
    filename: "SDWA_latest_downloads.zip",
    sha256,
    bytes,
    fetched_at: fetchedAt,
    content_type: "application/zip",
  });
  let snapshotId;
  if (begin.duplicate) {
    snapshotId = begin.snapshotId;
    out(`already stored: snapshot ${snapshotId} ${begin.r2Key}`);
  } else {
    const ref = { key: begin.r2Key, upload_id: begin.uploadId };
    try {
      const parts = [];
      const fd = await open(zip, "r");
      try {
        for (let offset = 0, n = 1; offset < bytes; offset += PART_BYTES, n++) {
          const buf = Buffer.alloc(Math.min(PART_BYTES, bytes - offset));
          await fd.read(buf, 0, buf.length, offset);
          const q = new URLSearchParams({
            key: ref.key,
            upload_id: ref.upload_id,
            part: String(n),
          });
          const res = await fetch(`${api}/admin/research-archive/part?${q}`, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${secret}`,
              "Content-Type": "application/octet-stream",
            },
            body: buf,
            signal: AbortSignal.timeout(300_000),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(`part ${n} → ${res.status} ${JSON.stringify(json)}`);
          parts.push(json);
        }
      } finally {
        await fd.close();
      }
      const done = await admin("POST", "/admin/research-archive/complete", { ...ref, parts });
      snapshotId = done.snapshotId;
      out(`stored: snapshot ${snapshotId} ${done.r2Key} ${done.bytes} bytes`);
    } catch (err) {
      await admin("POST", "/admin/research-archive/abort", ref).catch(() => undefined);
      throw err;
    }
  }

  // Governments, one state at a time (states come from the systems themselves).
  const states = new Set();
  let asOf = "";
  await eachRecord(zip, EPA_SDWA_FILES.systems, SYSTEM_COLUMNS, (get, r) => {
    const s = parseSystemRecord(get, r);
    if (s && /^[A-Z]{2}$/.test(s.state)) states.add(s.state);
    if (s) asOf = s.as_of;
  });
  // Refused here, before the 4 GB of violations, when EPA_WATER_AS_OF does not list this file.
  await admin("POST", "/admin/epa-water/upsert", {
    snapshot_id: snapshotId,
    as_of: asOf,
    rows: [],
  });
  const governments = [];
  for (const state of [...states].sort()) {
    const r = await admin("GET", `/admin/epa-water/governments?state=${state}`);
    governments.push(...r.governments);
  }
  out(`governments: ${governments.length} active in ${states.size} states`);

  const rows = await shape(zip, governments);
  summarize(rows, governments);
  // Every row is checked here first, so a bad row stops the load before anything is written
  // (the api checks again, per batch).
  rows.forEach(validateWaterRow);
  let upserted = 0;
  let joined = 0;
  for (let i = 0; i < rows.length; i += MAX_WATER_UPSERT_ROWS) {
    const batch = rows.slice(i, i + MAX_WATER_UPSERT_ROWS);
    const r = await admin("POST", "/admin/epa-water/upsert", {
      snapshot_id: snapshotId,
      as_of: asOf,
      rows: batch,
    });
    upserted += r.upserted;
    joined += r.joined;
    if ((i / MAX_WATER_UPSERT_ROWS) % 10 === 0)
      out(`  ${i + batch.length}/${rows.length} joined so far ${joined}`);
  }
  await admin("POST", `/admin/sources/snapshots/${snapshotId}/loaded`, { row_count: upserted });
  const status = await admin("GET", "/admin/epa-water/status");
  out(`done: ${upserted} rows, ${joined} joined`);
  out(JSON.stringify(status.coverage));
} finally {
  await rm(work, { recursive: true, force: true });
}
