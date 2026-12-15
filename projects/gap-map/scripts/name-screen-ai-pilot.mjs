#!/usr/bin/env node
// AI-reader name screen pilot (Desk task odw-ai-name-screen-pilot; .claude/rules/ai-readers.md).
// Two steps over a holdout "sheet" kept OUTSIDE git (it holds agenda titles):
//
//   run    reads the sheet's titles with POST /admin/ai-read/name-screen under a hard spend budget
//          (AiSpendLedger: reserve the call's worst case, settle with its real cost, never retry a
//          call, stop when the budget cannot cover the next call) and writes the readings.
//   score  joins the readings, the rule screen and the blind judge verdicts and prints recall and
//          precision with Wilson intervals, counts only.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/name-screen-ai-pilot.mjs run \
//       --sheet sheet.jsonl --out readings.jsonl --budget-usd 5 [--batch 20] [--limit N]
//   node projects/gap-map/scripts/name-screen-ai-pilot.mjs score \
//       --sheet sheet.jsonl --readings readings.jsonl --verdicts verdicts.jsonl
//
// sheet.jsonl:    {"id": 1, "title": "...", "pool": "U"}      (one per line)
// verdicts.jsonl: {"id": 1, "private": true|false|null}       (null = unreadable)
// Prints counts and ids, never titles. Refuses a sheet or output path inside the git checkout.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught } from "./lib/retry.mjs";
import {
  AiSpendLedger,
  NAME_SCREEN_AI_MAX_TITLES,
  scoreNameScreenPilot,
  screenTitle,
} from "../core/dist/index.js";

logUncaught();
const [cmd, ...args] = process.argv.slice(2);
const fail = (m) => {
  process.stderr.write(`${m}\n`);
  process.exit(2);
};

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
function outsideGit(path, what) {
  const rel = relative(repoRoot, resolve(path));
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    fail(
      `${what} ${path} is inside the git checkout: titles never go in git, use another directory`,
    );
  }
  return resolve(path);
}
const readJsonl = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));

if (cmd === "run") {
  const sheet = readJsonl(outsideGit(option(args, "sheet", ""), "--sheet"));
  const out = outsideGit(option(args, "out", ""), "--out");
  const budget = Number(option(args, "budget-usd", ""));
  const batch = Number(option(args, "batch", "20"));
  const limit = Number(option(args, "limit", String(sheet.length)));
  if (!(budget > 0) || !Number.isFinite(budget)) fail("--budget-usd must be a positive number");
  if (!Number.isInteger(batch) || batch < 1 || batch > NAME_SCREEN_AI_MAX_TITLES) {
    fail(`--batch must be 1-${NAME_SCREEN_AI_MAX_TITLES}`);
  }
  if (existsSync(out)) fail(`${out} exists: a run never overwrites a reading`);
  writeFileSync(out, "");
  const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
  const ledger = new AiSpendLedger(budget);
  const totals = { batches: 0, titles: 0, read: 0, flagged: 0, errors: 0, stopped: false };
  const rejected = {};
  // Before the first answer the worst case of a call is a generous bound; then the api's own.
  let maxCallUsd = 0.02;
  const rows = sheet.slice(0, limit);
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch);
    const worst = maxCallUsd;
    if (!ledger.reserve(worst)) {
      totals.stopped = true;
      break;
    }
    let res = null;
    let costUsd = null;
    let error = null;
    try {
      // One attempt only: a failed call is never retried automatically (ai-readers.md rule 1).
      res = await call("POST", "/admin/ai-read/name-screen", { titles: chunk.map((r) => r.title) });
      costUsd = res.costUsd;
      maxCallUsd = res.max_call_usd;
    } catch (err) {
      error = String(err instanceof Error ? err.message : err).slice(0, 300);
      const m = /\{.*\}$/s.exec(error);
      try {
        costUsd = m ? (JSON.parse(m[0]).cost_usd ?? null) : null;
      } catch {
        costUsd = null;
      }
    }
    // A failed call counts at the cost the api reports, or its worst case when unknown.
    try {
      ledger.settle(worst, costUsd ?? worst);
    } catch {
      // settle already charged the worst case
    }
    totals.batches++;
    totals.titles += chunk.length;
    if (error) {
      totals.errors++;
    } else {
      totals.read += chunk.length;
      totals.flagged += res.flags.length;
      for (const [k, n] of Object.entries(res.rejected)) rejected[k] = (rejected[k] ?? 0) + n;
    }
    appendFileSync(
      out,
      `${JSON.stringify({
        ids: chunk.map((r) => r.id),
        ok: !error,
        error,
        costUsd,
        usage: res?.usage ?? null,
        flags:
          res?.flags.map((f) => ({ id: chunk[f.index].id, name: f.name, evidence: f.evidence })) ??
          [],
        rejected: res?.rejected ?? {},
        reader: res?.reader ?? null,
      })}\n`,
    );
  }
  const spent = Math.round(ledger.spentUsd * 1e6) / 1e6;
  process.stdout.write(
    `${JSON.stringify({ ...totals, rejected, calls: ledger.calls, spentUsd: spent, budgetUsd: budget, costPer1000Titles: totals.read ? Math.round((spent / totals.read) * 1e7) / 1e4 : null }, null, 2)}\n`,
  );
} else if (cmd === "score") {
  const sheet = readJsonl(outsideGit(option(args, "sheet", ""), "--sheet"));
  const readings = readJsonl(outsideGit(option(args, "readings", ""), "--readings"));
  const verdicts = new Map(
    readJsonl(outsideGit(option(args, "verdicts", ""), "--verdicts")).map((v) => [v.id, v.private]),
  );
  const ai = new Map(); // id -> best band
  const read = new Set();
  for (const r of readings) {
    if (!r.ok) continue;
    for (const id of r.ids) read.add(id);
    for (const f of r.flags) {
      if (ai.get(f.id) !== "agreed") ai.set(f.id, f.evidence);
    }
  }
  const pools = [...new Set(sheet.map((r) => r.pool ?? "all"))];
  const report = { notRead: sheet.filter((r) => !read.has(r.id)).length, noVerdict: 0 };
  const rowsFor = (rs) =>
    rs
      .filter((r) => read.has(r.id))
      .map((r) => {
        if (!verdicts.has(r.id)) report.noVerdict++;
        return {
          private: verdicts.has(r.id) ? verdicts.get(r.id) : null,
          rule: screenTitle(r.title).flagged,
          ai: ai.get(r.id) ?? null,
        };
      });
  const result = { ...report, all: scoreNameScreenPilot(rowsFor(sheet)) };
  for (const p of pools) {
    result[`pool_${p}`] = scoreNameScreenPilot(
      rowsFor(sheet.filter((r) => (r.pool ?? "all") === p)),
    );
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  fail("usage: name-screen-ai-pilot.mjs run|score ... (see the header)");
}
