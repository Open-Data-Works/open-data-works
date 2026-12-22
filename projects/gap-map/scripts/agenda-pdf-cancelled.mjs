#!/usr/bin/env node
// Runs the text-based cancelled rule (core/src/doc-cancelled.ts) over agenda PDFs we
// already hold in R2. Read-only: it asks no platform for anything and writes nothing to the api.
// The files come from GET /receipts/snapshot/:id, which serves stored bytes to the admin key.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-pdf-cancelled.mjs
//       --sample FILE --out FILE.jsonl [--concurrency 3] [--max 3000] [--backoff-ms 5000] [--api URL]
//
// --sample: a JSON array of {meeting_id, snapshot_id, date, title?, body?}, drawn with a seed by the caller. --out
// gets one line a row: {meeting_id, snapshot_id, outcome, says?, text?}; a rerun skips the rows it
// holds. It carries page text, which can name people: keep it outside git (odw-no-private-names).
// Waits after a failed read, longer each time, and stops for good after 5 in a row or once more than
// a fifth of at least 20 reads failed: the api or R2 is in trouble, so do not add to it.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { adminSecret, apiBase, option } from "./lib/admin.mjs";
import { sleep } from "./lib/polite.mjs";
import { logUncaught } from "./lib/retry.mjs";
import { docSaysCancelled } from "../core/dist/index.js";
import { pdfPageOneText } from "../core/dist/pdf-text.js";

/** The chief's cap on files one run reads (2026-12-22). */
const MAX_ROWS = 3000;
const MAX_FAILURES = 5;
const MIN_READS_FOR_SHARE = 20;
const MAX_FAILED_SHARE = 0.2;
const TIMEOUT_MS = 60_000;
/** Below this many letters page 1 is a scan. */
const MIN_LETTERS = 40;

logUncaught();
const args = process.argv.slice(2);
const sampleFile = option(args, "sample", undefined);
const outFile = option(args, "out", undefined);
const concurrency = Number(option(args, "concurrency", "3"));
const backoffMs = Number(option(args, "backoff-ms", "5000"));
const max = Number(option(args, "max", String(MAX_ROWS)));
const usage = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};
if (!sampleFile || !outFile) usage("--sample FILE and --out FILE are required");
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 6)
  usage("--concurrency must be 1..6");
if (!Number.isInteger(backoffMs) || backoffMs < 0) usage("--backoff-ms must be an integer ≥ 0");
if (!Number.isInteger(max) || max < 1 || max > MAX_ROWS) usage(`--max must be 1..${MAX_ROWS}`);
const sample = JSON.parse(readFileSync(sampleFile, "utf8"));
const bad = sample.find(
  (r) =>
    !Number.isInteger(r.meeting_id) ||
    !Number.isInteger(r.snapshot_id) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(r.date),
);
if (bad) usage(`--sample rows need meeting_id, snapshot_id and date: ${JSON.stringify(bad)}`);

// A run killed while writing leaves half a line: drop it, and that row is read again.
const kept = (existsSync(outFile) ? readFileSync(outFile, "utf8") : "")
  .split("\n")
  .filter(Boolean)
  .flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
if (existsSync(outFile)) writeFileSync(outFile, kept.map((r) => `${JSON.stringify(r)}\n`).join(""));
const done = new Set(kept.filter((r) => r.outcome !== "failed").map((r) => r.meeting_id));
const queue = sample.slice(0, max).filter((r) => !done.has(r.meeting_id));
const api = apiBase(args);
const secret = adminSecret(args);
const counts = {};
let failuresInARow = 0;
let reads = 0;
let failures = 0;
let stopped = false;

async function readOne(row) {
  let bytes;
  try {
    const res = await fetch(`${api}/receipts/snapshot/${row.snapshot_id}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { outcome: "failed", status: res.status };
    bytes = new Uint8Array(await res.arrayBuffer());
    const sha = res.headers.get("x-snapshot-sha256");
    if (sha && createHash("sha256").update(bytes).digest("hex") !== sha)
      return { outcome: "failed", status: "sha256" };
  } catch (e) {
    return { outcome: "failed", status: e instanceof Error ? e.name : "error" };
  }
  let text;
  try {
    ({ text } = await pdfPageOneText(bytes));
  } catch {
    return { outcome: "parse_error" };
  }
  if ((text.match(/\p{L}/gu) ?? []).length < MIN_LETTERS) return { outcome: "no_text" };
  const says = docSaysCancelled(text, row.date, `${row.title ?? ""} ${row.body ?? ""}`);
  return { outcome: says ? "cancelled" : "not_cancelled", ...(says ? { says } : {}), text };
}

async function worker() {
  for (let row; !stopped && (row = queue.shift()); ) {
    const out = await readOne(row);
    const failed = out.outcome === "failed";
    reads++;
    failuresInARow = failed ? failuresInARow + 1 : 0;
    if (failed) failures++;
    // Once stopped, a success still on its way in another worker does not start the run again.
    stopped ||=
      failuresInARow >= MAX_FAILURES ||
      (reads >= MIN_READS_FOR_SHARE && failures > reads * MAX_FAILED_SHARE);
    counts[out.outcome] = (counts[out.outcome] ?? 0) + 1;
    const line = { meeting_id: row.meeting_id, snapshot_id: row.snapshot_id, ...out };
    appendFileSync(outFile, `${JSON.stringify(line)}\n`);
    if (failed && !stopped) await sleep(backoffMs * failuresInARow);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
process.stdout.write(
  `${JSON.stringify({ skipped: done.size, ...counts, left: queue.length, stopped }, null, 2)}\n`,
);
process.exit(stopped ? 1 : 0);
