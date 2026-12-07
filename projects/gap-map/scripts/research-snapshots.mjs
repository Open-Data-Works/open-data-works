#!/usr/bin/env node
// Archives a research pilot's source documents (docs/research/<topic>-pilot/snapshots.csv) in R2
// civic-sources and source_snapshots, through the api's /admin/research-archive routes
// (.claude/rules/sources.md). The topic is one of core's RESEARCH_TOPICS (datacenter,
// tax_incentives, ...); each stores under its own source. The files are re-fetched first with
// check-fetch.mjs (robots obeyed, >= 2 s per host, walls recorded and never worked around); only a
// file whose sha256 matches the one the pilot recorded is stored. A mismatch means the document
// changed upstream: it is listed, not stored, and the recorded sha is left as it is.
//
//   node projects/gap-map/scripts/check-fetch.mjs --out DIR --urls URLS --max-bytes 250000000
//   node projects/gap-map/scripts/research-snapshots.mjs --topic TOPIC verify DIR [DIR ...]
//       → writes the pilot's archive.csv (one row per snapshots.csv row)
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/research-snapshots.mjs \
//       --topic TOPIC upload DIR [DIR ...]
//       [--max-file-bytes N]   (verify and upload: files over N bytes get note "not stored: size")
//       [--include ID,ID]      (snapshot ids stored whatever their size)
//       [--pilot DIR]          (the pilot folder, in place of the topic's; for tests)
//       → stores each matching file at sources/<topic's source>/<fetch date>/<snapshot_id>.<ext>
//         and fills archive.csv's snapshot_row column (the source_snapshots id)
//
// snapshots.csv columns: snapshot_id, source_file (the URL), sha256, bytes, fetched_at, ...
// datacenter-snapshots.mjs is this script with --topic datacenter.
//
// Safe to re-run: a file already stored (same sha256) is reported as a duplicate, not stored again.
import { createHash } from "node:crypto";
import {
  existsSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RESEARCH_TOPICS, RESEARCH_TOPIC_NAMES, isResearchTopic } from "../core/dist/index.js";
import { adminClient, adminSecret, apiBase, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const VALUED = new Set([
  "--topic",
  "--api",
  "--secret-file",
  "--pilot",
  "--part-bytes",
  "--max-file-bytes",
  "--include",
]);
const TOPIC = option(args, "topic", undefined);
if (!TOPIC || !isResearchTopic(TOPIC)) {
  process.stderr.write(`--topic must be one of: ${RESEARCH_TOPIC_NAMES.join(", ")}\n`);
  process.exit(2);
}
const SOURCE = RESEARCH_TOPICS[TOPIC].source;
/** The pilot's folder (snapshots.csv in, archive.csv out); --pilot is for tests. */
const PILOT = option(args, "pilot", undefined)
  ? pathToFileURL(`${option(args, "pilot", undefined).replace(/\/$/, "")}/`)
  : new URL(`../../../docs/research/${RESEARCH_TOPICS[TOPIC].pilot}/`, import.meta.url);
/** Every part but the last is this size (R2 requires equal parts of at least 5 MiB). */
const PART_BYTES = Number(option(args, "part-bytes", String(32 * 1024 * 1024)));
const positional = args.filter((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1] ?? ""));
const [mode, ...dirs] = positional;
if (!["verify", "upload"].includes(mode ?? "") || dirs.length === 0) {
  process.stderr.write(
    "usage: research-snapshots.mjs --topic TOPIC verify|upload FETCH_DIR [FETCH_DIR ...]\n",
  );
  process.exit(2);
}
/** Files larger than this are verified but not stored (R2 free-tier headroom); default: all. */
const MAX_FILE_BYTES = Number(option(args, "max-file-bytes", String(Number.MAX_SAFE_INTEGER)));
/** Snapshot ids stored whatever their size (--include a,b): the cap's agreed exceptions. */
const INCLUDE = new Set((option(args, "include", "") ?? "").split(",").filter(Boolean));
if (!Number.isInteger(MAX_FILE_BYTES) || MAX_FILE_BYTES < 1) {
  process.stderr.write("--max-file-bytes must be a positive integer\n");
  process.exit(2);
}
if (!Number.isInteger(PART_BYTES) || PART_BYTES < 1) {
  process.stderr.write("--part-bytes must be a positive integer\n");
  process.exit(2);
}

/** Minimal RFC 4180 CSV parse (quoted fields with commas; no embedded newlines in this file). */
function parseCsv(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const cells = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') ((cur += '"'), i++);
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") (cells.push(cur), (cur = ""));
      else cur += ch;
    }
    cells.push(cur);
    rows.push(cells);
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const csvCell = (v) =>
  /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v);

/** Extension for a stored file, from the answer's content type. */
function extensionFor(contentType) {
  if (/pdf/i.test(contentType)) return "pdf";
  if (/json/i.test(contentType)) return "json";
  if (/text\/plain/i.test(contentType)) return "txt";
  if (/html/i.test(contentType)) return "html";
  if (/wordprocessingml/i.test(contentType)) return "docx";
  if (/msword/i.test(contentType)) return "doc";
  return "bin";
}

function sha256File(path) {
  const h = createHash("sha256");
  h.update(readFileSync(path));
  return h.digest("hex");
}

if (!existsSync(new URL("snapshots.csv", PILOT))) {
  process.stderr.write(`no snapshots.csv in ${PILOT.pathname} (topic ${TOPIC})\n`);
  process.exit(2);
}
const snapshots = parseCsv(readFileSync(new URL("snapshots.csv", PILOT), "utf8"));
const fetched = new Map(); // url → {dir, entry}
for (const dir of dirs) {
  for (const entry of JSON.parse(readFileSync(join(dir, "fetch.json"), "utf8"))) {
    // A later directory's answer replaces an earlier failure for the same URL.
    if (!fetched.has(entry.url) || entry.outcome === "fetched")
      fetched.set(entry.url, { dir, entry });
  }
}

const archivePath = new URL("archive.csv", PILOT);
let previous = new Map();
try {
  previous = new Map(parseCsv(readFileSync(archivePath, "utf8")).map((r) => [r.snapshot_id, r]));
} catch {
  // first run
}

const rows = [];
for (const s of snapshots) {
  const hit = fetched.get(s.source_file);
  const prior = previous.get(s.snapshot_id);
  const row = {
    snapshot_id: s.snapshot_id,
    outcome: "not_fetched",
    fetched_sha256: "",
    fetched_bytes: "",
    fetched_at: "",
    r2_key: "",
    snapshot_row: prior?.snapshot_row ?? "",
    note: "",
    path: "",
    content_type: "",
  };
  if (hit && hit.entry.outcome !== "fetched") row.outcome = hit.entry.outcome;
  if (hit?.entry.outcome === "fetched") {
    const path = join(hit.dir, hit.entry.file);
    const st = statSync(path);
    row.path = path;
    row.content_type = hit.entry.contentType ?? "";
    row.fetched_sha256 = sha256File(path);
    row.fetched_bytes = String(st.size);
    // check-fetch records when each answer arrived; older fetch.json files lack it, and then the
    // body's mtime (written as its fetch finished) stands in, as long as the folder was not copied.
    const at = hit.entry.fetchedAt ? Date.parse(hit.entry.fetchedAt) : st.mtimeMs;
    row.fetched_at = new Date(Math.floor(at / 1000) * 1000).toISOString().replace(".000Z", "Z");
    row.outcome = row.fetched_sha256 === s.sha256 ? "match" : "mismatch";
    if (row.outcome === "match") {
      row.r2_key = `sources/${SOURCE}/${row.fetched_at.slice(0, 10)}/${s.snapshot_id}.${extensionFor(row.content_type)}`;
    }
  }
  // A row this run did not re-fetch (its URL is in none of the given folders) keeps its earlier
  // result: a run over only some URLs, e.g. the large files, must not wipe the others' outcomes.
  if (!hit && prior) {
    for (const c of ["outcome", "fetched_sha256", "fetched_bytes", "fetched_at", "r2_key", "note"])
      row[c] = prior[c] ?? "";
  }
  // A file stored on an earlier run keeps its key and row, whatever this run's fetch found.
  if (prior?.snapshot_row) {
    row.outcome = prior.outcome;
    row.r2_key = prior.r2_key;
    row.fetched_at = prior.fetched_at;
    row.fetched_sha256 = prior.fetched_sha256;
    row.fetched_bytes = prior.fetched_bytes;
  }
  if (
    row.outcome === "match" &&
    !row.snapshot_row &&
    !INCLUDE.has(s.snapshot_id) &&
    Number(row.fetched_bytes) > MAX_FILE_BYTES
  ) {
    row.note = "not stored: size"; // over the storage cap (R2 free-tier headroom)
    row.r2_key = "";
  }
  rows.push({ s, row });
}

const COLUMNS = [
  "snapshot_id",
  "outcome",
  "fetched_sha256",
  "fetched_bytes",
  "fetched_at",
  "r2_key",
  "snapshot_row",
  "note",
];
function writeArchive() {
  writeFileSync(
    archivePath,
    [
      COLUMNS.join(","),
      ...rows.map(({ row }) => COLUMNS.map((c) => csvCell(row[c])).join(",")),
    ].join("\n") + "\n",
  );
}

if (mode === "upload") {
  const admin = adminClient(args); // exits before any work when no key is configured
  const api = apiBase(args);
  const secret = adminSecret(args);
  for (const { s, row } of rows) {
    if (row.outcome !== "match" || row.snapshot_row || !row.path) continue;
    if (row.note) continue; // over --max-file-bytes: verified, not stored
    let ref;
    try {
      const begin = await admin("POST", "/admin/research-archive/begin", {
        topic: TOPIC,
        source: SOURCE, // the api checks it is the topic's; an api before topics reads only this
        source_url: s.source_file,
        filename: row.r2_key.split("/").pop(),
        sha256: row.fetched_sha256,
        bytes: Number(row.fetched_bytes),
        fetched_at: row.fetched_at,
        content_type: row.content_type || "application/octet-stream",
      });
      if (begin.duplicate) {
        row.snapshot_row = String(begin.snapshotId);
        row.r2_key = begin.r2Key;
        process.stdout.write(`duplicate\t${s.snapshot_id}\t${begin.r2Key}\n`);
        continue;
      }
      ref = { key: begin.r2Key, upload_id: begin.uploadId };
      const parts = [];
      const fd = openSync(row.path, "r");
      try {
        const size = Number(row.fetched_bytes);
        for (let offset = 0, n = 1; offset < size; offset += PART_BYTES, n++) {
          const buf = Buffer.alloc(Math.min(PART_BYTES, size - offset));
          readSync(fd, buf, 0, buf.length, offset);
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
          });
          const json = await res.json();
          if (!res.ok) throw new Error(`part ${n} → ${res.status} ${JSON.stringify(json)}`);
          parts.push(json);
        }
      } finally {
        closeSync(fd);
      }
      const done = await admin("POST", "/admin/research-archive/complete", { ...ref, parts });
      row.snapshot_row = String(done.snapshotId);
      process.stdout.write(`stored\t${s.snapshot_id}\t${done.r2Key}\t${done.bytes}\n`);
    } catch (err) {
      if (ref) await admin("POST", "/admin/research-archive/abort", ref).catch(() => undefined);
      process.stdout.write(`failed\t${s.snapshot_id}\t${String(err).slice(0, 300)}\n`);
    } finally {
      writeArchive(); // a crash later in the run keeps every row stored so far
    }
  }
}

writeArchive();
const tally = {};
for (const { row } of rows) tally[row.outcome] = (tally[row.outcome] ?? 0) + 1;
const stored = rows.filter(({ row }) => row.snapshot_row).length;
process.stdout.write(`${JSON.stringify(tally)} stored=${stored}/${rows.length}\n`);
