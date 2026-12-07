#!/usr/bin/env node
// Stores the official documents the energy-siting pilot fetched (check-fetch.mjs folders) in R2
// civic-sources and source_snapshots through the api's /admin/research-archive routes
// (.claude/rules/sources.md), at sources/energy_siting_research/<fetch date>/<id>.<ext>, where id is
// the first 16 hex digits of the file's sha256. Writes snapshots.csv next to this script (one row
// per fetched URL, stored or not, with the reason). A later run over a re-fetch stores a file only if
// its sha256 equals the one already recorded in snapshots.csv. Files over --max-file-bytes (default 30 MB) are
// listed, not stored. Safe to re-run: a stored file is reported as a duplicate.
//
//   node docs/research/energy-siting-pilot/archive.mjs plan FETCH_DIR [FETCH_DIR ...]
//   ADMIN_SECRET=proxy-injected node docs/research/energy-siting-pilot/archive.mjs upload FETCH_DIR [...]
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  adminClient,
  adminSecret,
  option,
  apiBase,
} from "../../../projects/gap-map/scripts/lib/admin.mjs";

const SOURCE = "energy_siting_research";
const PART_BYTES = 32 * 1024 * 1024;
const args = process.argv.slice(2);
const MAX_FILE_BYTES = Number(option(args, "max-file-bytes", String(30_000_000)));
const positional = args.filter(
  (a, i) => !a.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"),
);
const [mode, ...dirs] = positional;
if (!["plan", "upload"].includes(mode ?? "") || dirs.length === 0) {
  process.stderr.write("usage: archive.mjs plan|upload FETCH_DIR [FETCH_DIR ...]\n");
  process.exit(2);
}
const OUT = new URL("snapshots.csv", import.meta.url);
const COLUMNS = [
  "snapshot_id",
  "source_file",
  "outcome",
  "sha256",
  "bytes",
  "fetched_at",
  "content_type",
  "r2_key",
  "source_snapshot_row",
  "note",
];
const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
const ext = (ct) =>
  /pdf/i.test(ct)
    ? "pdf"
    : /json/i.test(ct)
      ? "json"
      : /html/i.test(ct)
        ? "html"
        : /text\/plain/i.test(ct)
          ? "txt"
          : "bin";

const prior = new Map();
if (existsSync(OUT)) {
  const [head, ...lines] = readFileSync(OUT, "utf8").trim().split("\n");
  const h = head.split(",");
  for (const l of lines) {
    const c = l
      .match(/("([^"]|"")*"|[^,]*)(,|$)/g)
      .map((x) => x.replace(/,$/, "").replace(/^"|"$/g, "").replaceAll('""', '"'));
    const r = Object.fromEntries(h.map((k, i) => [k, c[i] ?? ""]));
    prior.set(r.source_file, r);
  }
}
const rows = [];
for (const dir of dirs) {
  for (const e of JSON.parse(readFileSync(join(dir, "fetch.json"), "utf8"))) {
    const row = Object.fromEntries(COLUMNS.map((c) => [c, ""]));
    row.source_file = e.url;
    row.outcome = e.outcome;
    if (e.outcome === "fetched") {
      const path = join(dir, e.file);
      const buf = readFileSync(path);
      row.sha256 = createHash("sha256").update(buf).digest("hex");
      row.snapshot_id = row.sha256.slice(0, 16);
      row.bytes = String(statSync(path).size);
      row.fetched_at = (e.fetchedAt ?? new Date(statSync(path).mtimeMs).toISOString()).replace(
        /\.\d+Z$/,
        "Z",
      );
      row.content_type = e.contentType ?? "";
      row.r2_key = `sources/${SOURCE}/${row.fetched_at.slice(0, 10)}/${row.snapshot_id}.${ext(row.content_type)}`;
      row._path = path;
      if (Number(row.bytes) > MAX_FILE_BYTES) row.note = "not stored: over size cap";
    } else if (e.outcome === "too_large") {
      row.note = "not stored: over the 30 MB fetch cap";
    } else {
      row.note = `not stored: ${e.outcome}`;
    }
    const p = prior.get(e.url);
    // A re-fetch (e.g. once the route accepts this source) is stored only if it is the same file
    // the evidence was read from; a changed document is listed, not stored.
    if (p?.sha256 && row.sha256 && p.sha256 !== row.sha256) {
      row.note = `not stored: changed upstream (recorded sha256 ${p.sha256})`;
      row.sha256 = p.sha256;
    }
    if (p?.source_snapshot_row && p.sha256 === row.sha256) {
      row.source_snapshot_row = p.source_snapshot_row;
      row.r2_key = p.r2_key;
      row.note = p.note;
    }
    rows.push(row);
  }
}
const write = () =>
  writeFileSync(
    OUT,
    [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => cell(r[c])).join(","))].join("\n") +
      "\n",
  );

if (mode === "upload") {
  const admin = adminClient(args);
  const api = apiBase(args);
  const secret = adminSecret(args);
  for (const row of rows) {
    if (!row._path || row.source_snapshot_row || row.note) continue;
    let ref;
    try {
      const begin = await admin("POST", "/admin/research-archive/begin", {
        source: SOURCE,
        source_url: row.source_file,
        filename: row.r2_key.split("/").pop(),
        sha256: row.sha256,
        bytes: Number(row.bytes),
        fetched_at: row.fetched_at,
        content_type: row.content_type || "application/octet-stream",
      });
      if (begin.duplicate) {
        row.source_snapshot_row = String(begin.snapshotId);
        row.r2_key = begin.r2Key;
        continue;
      }
      ref = { key: begin.r2Key, upload_id: begin.uploadId };
      const buf = readFileSync(row._path);
      const parts = [];
      for (let off = 0, n = 1; off < buf.length; off += PART_BYTES, n++) {
        const q = new URLSearchParams({ key: ref.key, upload_id: ref.upload_id, part: String(n) });
        const res = await fetch(`${api}/admin/research-archive/part?${q}`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${secret}`,
            "Content-Type": "application/octet-stream",
          },
          body: buf.subarray(off, Math.min(off + PART_BYTES, buf.length)),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(`part ${n} → ${res.status} ${JSON.stringify(json)}`);
        parts.push(json);
      }
      const done = await admin("POST", "/admin/research-archive/complete", { ...ref, parts });
      row.source_snapshot_row = String(done.snapshotId);
      row.r2_key = done.r2Key;
      process.stdout.write(`stored\t${row.snapshot_id}\t${done.snapshotId}\t${row.bytes}\n`);
    } catch (err) {
      if (ref) await admin("POST", "/admin/research-archive/abort", ref).catch(() => undefined);
      process.stdout.write(`failed\t${row.snapshot_id}\t${String(err).slice(0, 300)}\n`);
      if (/source must be/i.test(String(err))) {
        // The deployed route does not accept this source yet: record it on every unstored row.
        for (const r of rows)
          if (r._path && !r.source_snapshot_row && !r.note)
            r.note = "not stored: the research-archive route accepts only datacenter_research";
        break;
      }
    } finally {
      write();
    }
  }
}
for (const r of rows) if (!r.source_snapshot_row) r.r2_key = ""; // r2_key only once stored
write();
const stored = rows.filter((r) => r.source_snapshot_row);
process.stdout.write(
  `rows ${rows.length} fetched ${rows.filter((r) => r._path).length} stored ${stored.length} bytes ${stored.reduce((s, r) => s + Number(r.bytes), 0)}\n`,
);
