#!/usr/bin/env node
// CivicClerk agenda cross-check (core/src/agenda-crosscheck.ts; civic-essentials skill, "Agenda
// items"): for each CivicClerk meeting with live items and a published agenda, fetch the agenda
// PDF (meetings.agenda_url) through scripts/check-fetch.mjs (robots.txt read first, ≥ 2 s per
// host, walls recorded and never worked around), take its text out with pdftotext, and post both
// to the api, which stores the PDF raw (R2 + source_snapshots) and records whether the item tree
// matches it. Only a tree whose latest verdict is `match` for its current items can be published.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-crosscheck.mjs
//       [--limit 5000] [--tenant amarillotx] [--all | --verdict mismatch] [--hosts 6] [--work DIR]
//
// By default only pending meetings are read (no verdict for the current tree, no failure this
// week); --all re-reads every one. Different tenants are different hosts: --hosts check-fetch
// runs go side by side, each with its own tenants, one request at a time per host. PDFs and
// texts are kept under --work (default: a temporary directory) until posted.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import {
  AGENDA_CROSSCHECK_VERDICTS,
  MAX_CROSSCHECK_PAGE,
  MAX_CROSSCHECK_PDF_BYTES,
} from "../core/dist/index.js";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
/** Meetings fetched per round (split over the host slots), then posted before the next round. */
const ROUND = 120;

logUncaught();
const args = process.argv.slice(2);
const limit = Number(option(args, "limit", "100000"));
const tenant = option(args, "tenant", undefined);
const hostSlots = Number(option(args, "hosts", "6"));
const all = args.includes("--all");
// --verdict mismatch: re-read only meetings whose latest verdict is that one (after a matcher
// change), whatever their tree; implies --all for them.
const verdict = option(args, "verdict", undefined);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
for (const [name, v] of [
  ["limit", limit],
  ["hosts", hostSlots],
]) {
  if (!Number.isInteger(v) || v < 1) fail(`--${name} must be a positive integer`);
}
if (tenant !== undefined && !/^[a-z0-9-]{1,63}$/i.test(tenant))
  fail("--tenant must be a tenant name");
if (verdict !== undefined && !AGENDA_CROSSCHECK_VERDICTS.includes(verdict))
  fail(`--verdict must be one of ${AGENDA_CROSSCHECK_VERDICTS.join(", ")}`);
const workArg = option(args, "work", undefined);
const work = workArg ?? mkdtempSync(join(tmpdir(), "agenda-crosscheck-"));
mkdirSync(work, { recursive: true });

const admin = adminClient(args);
const api = (method, path, body) => withRetry(`${method} ${path}`, () => admin(method, path, body));

/** Every meeting to check, in id order. */
async function meetingsToCheck() {
  const rows = [];
  let afterId = 0;
  while (afterId !== null && rows.length < limit) {
    const q = new URLSearchParams({
      after_id: String(afterId),
      limit: String(Math.min(MAX_CROSSCHECK_PAGE, limit - rows.length)),
      pending: all || verdict ? "0" : "1",
    });
    if (tenant) q.set("tenant", tenant);
    if (verdict) q.set("verdict", verdict);
    const page = await api("GET", `/admin/agenda-items/crosscheck?${q.toString()}`);
    rows.push(...page.items);
    afterId = page.next_after_id ?? null;
  }
  return rows;
}

/** Runs check-fetch.mjs over one group's URLs; returns its fetch.json entries by URL. */
async function fetchGroup(dir, urls) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "urls.txt"), urls.join("\n"));
  try {
    await run(
      process.execPath,
      [
        join(HERE, "check-fetch.mjs"),
        "--out",
        dir,
        "--urls",
        join(dir, "urls.txt"),
        "--max-bytes",
        String(MAX_CROSSCHECK_PDF_BYTES),
      ],
      { maxBuffer: 16 * 1024 * 1024, timeout: urls.length * 120_000 + 60_000 },
    );
  } catch (err) {
    process.stderr.write(`check-fetch failed in ${dir}: ${err.message}\n`);
  }
  let entries = [];
  try {
    entries = JSON.parse(readFileSync(join(dir, "fetch.json"), "utf8"));
  } catch {
    // no fetch.json: every URL of the group counts as unanswered
  }
  return new Map(entries.map((e) => [e.url, e]));
}

async function pdfText(file) {
  try {
    // -layout keeps each printed line whole ("1.    2025 Audit Communication"); the default
    // reading order splits a numbers column from its titles (Chemung Co, 2026-12-02).
    const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
    });
    return stdout;
  } catch {
    return null;
  }
}

const totals = { meetings: 0, match: 0, mismatch: 0, unreadable: 0, failures: {}, noAnswer: 0 };
const countFailure = (reason) => (totals.failures[reason] = (totals.failures[reason] ?? 0) + 1);

async function post(m, entry, dir) {
  totals.meetings++;
  const failure = async (reason) => {
    countFailure(reason);
    await api("POST", "/admin/agenda-items/crosscheck", {
      meeting_id: m.meetingId,
      url: m.agendaUrl,
      failure: reason,
    });
  };
  // No answer at all says nothing about the site: not posted, offered again next run.
  if (!entry || entry.outcome === "no_answer") {
    totals.noAnswer++;
    return;
  }
  if (entry.outcome !== "fetched") return failure(entry.outcome);
  // Decided by the bytes: CivicClerk file links have no extension, and a PDF served as
  // application/octet-stream is saved as .bin.
  const file = join(dir, entry.file);
  const pdf = readFileSync(file);
  if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-")
    return failure(`not_pdf_${entry.file.split(".").pop()}`);
  const text = await pdfText(file);
  if (text === null) return failure("pdftotext_failed");
  const out = await api("POST", "/admin/agenda-items/crosscheck", {
    meeting_id: m.meetingId,
    url: m.agendaUrl,
    content_type: "application/pdf",
    pdf_base64: pdf.toString("base64"),
    text,
  });
  totals[out.verdict] = (totals[out.verdict] ?? 0) + 1;
}

const meetings = await meetingsToCheck();
process.stdout.write(
  `meetings ${meetings.length}${verdict ? ` (latest ${verdict})` : all ? " (all)" : " (pending)"}\n`,
);
for (let start = 0, round = 0; start < meetings.length; start += ROUND, round++) {
  const batch = meetings.slice(start, start + ROUND);
  // Tenants (hosts) dealt to the slots, so no two check-fetch runs share a host.
  const byTenant = new Map();
  for (const m of batch) byTenant.set(m.tenant, [...(byTenant.get(m.tenant) ?? []), m]);
  const groups = Array.from({ length: hostSlots }, () => []);
  [...byTenant.values()]
    .sort((a, b) => b.length - a.length)
    .forEach((ms) => groups.sort((a, b) => a.length - b.length)[0].push(...ms));
  await Promise.all(
    groups
      .filter((g) => g.length > 0)
      .map(async (g, k) => {
        const dir = join(work, `r${round}-g${k}`);
        const fetched = await fetchGroup(
          dir,
          g.map((m) => m.agendaUrl),
        );
        for (const m of g) {
          try {
            await post(m, fetched.get(m.agendaUrl), dir);
          } catch (err) {
            countFailure("script_error");
            process.stderr.write(`meeting ${m.meetingId}: ${err.message}\n`);
          }
        }
        if (!workArg) rmSync(dir, { recursive: true, force: true });
      }),
  );
  process.stdout.write(`round ${round}: ${JSON.stringify(totals)}\n`);
}
if (!workArg) rmSync(work, { recursive: true, force: true });
process.stdout.write(`done ${JSON.stringify(totals)}\n`);
