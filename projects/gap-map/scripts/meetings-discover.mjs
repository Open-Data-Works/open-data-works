#!/usr/bin/env node
// Meetings discovery run (.claude/skills/civic-essentials/SKILL.md, "Platform moves", Discovery):
// the expansion as one resumable job with no agent in it. Each chunk of the governments with a
// found website and no meeting source (GET /admin/meetings/rediscover-queue?scope=no_source) goes
// through the stages in core DISCOVER_STAGES, each an existing script or route run as by hand:
//
//   scan     meetings-rediscover.mjs --scope <scope> --after|--offset <next> --limit <chunk> --post
//   verify   essentials-verify.mjs --category meetings --via container (the pending meetings queue;
//            from the container: CivicClerk and Legistar refuse Worker IPs)
//   sources  POST /admin/meetings/sources/refresh since the chunk began (new confirmed locations → sources)
//   load     meetings-load.mjs --sources <the sources no load has read yet> --since <2 years back>
//   agenda   agenda-items-load.mjs --ids <those sources' unread meetings in the default window>
//   screen   agenda-name-screen.mjs --apply
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-discover.mjs
//       --state discover-state.json --session <link to the run's session> [--work-dir DIR]
//       [--scope no_source|stale] [--chunks 1] [--chunk 2500] [--concurrency 16]
//       [--since YYYY-MM-DD] [--max-minutes 110]
//
// --scope no_source (default) reads the governments with no meeting source yet (keyset cursor);
// --scope stale the governments whose governing-body meetings went stale, or whose source answers
// but holds no meeting, i.e. those that may have moved platform (offset). One state file reads one scope: start a new file for the other.
//
// --state is the run's memory (core DiscoverState: each chunk's cursor, stage, counts and the
// running tally of meetings platforms we do not read). Start it again with the same --state after
// any stop: an unfinished chunk resumes at the stage it stopped in (each stage is safe to repeat:
// the research route dedupes, verify and refresh read their queues, the load reads the same
// sources, the agenda load skips what it read since the stage began). --chunks N runs at most N
// chunks; --max-minutes stops starting new stages after that long (background jobs stop at 2 h),
// so a scheduled run picks up where this one left off. Exit 0 when it stopped cleanly (done or out
// of time), 1 when a stage failed (rerun: it resumes there).
//
// Nothing here decides anything: every verdict is the verifier's, every source the refresh's,
// every load the loaders'. Etiquette is the child scripts' own (robots, our User-Agent, ≥ 2 s per
// host, walls never worked around), and stages run one after another, so one host never has two
// of our clients at once.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker, underRunMarker } from "./lib/run-marker.mjs";
import {
  MAX_AGENDA_MEETINGS_PAGE,
  MAX_MEETING_SOURCES_PAGE,
  MAX_VERIFY_QUEUE,
  addUnreadTally,
  REDISCOVERY_SCOPES,
  agendaMeetingsFor,
  discoverNext,
  discoverScanArgs,
  discoverScope,
  emptyDiscoverState,
  nextDiscoverStage,
  nextDiscoverWork,
  refusedNote,
  sourcesTsv,
  unreadSources,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const stateFile = option(args, "state", undefined);
const session = option(args, "session", undefined);
const workDir = option(args, "work-dir", stateFile ? `${stateFile}.d` : undefined);
const maxChunks = Number(option(args, "chunks", "1"));
const chunkSize = Number(option(args, "chunk", "2500"));
const concurrency = Number(option(args, "concurrency", "16"));
// Hosts the meetings and agenda loads read side by side. Each finished read is a D1 write through
// the api, and 8 at a time overloaded D1 ("DB is overloaded", 2026-12-21), failing the essentials
// cron's writes too. 3 keeps the loads well under that; the scan above writes little.
const WRITE_HOSTS = 3;
const DAY = 86_400_000;
const since = option(args, "since", new Date(Date.now() - 730 * DAY).toISOString().slice(0, 10));
const maxMinutes = Number(option(args, "max-minutes", "110"));
const askedScope = option(args, "scope", "no_source");
if (!stateFile || !session) {
  process.stderr.write("--state <file> and --session <link> are required\n");
  process.exit(2);
}
if (!REDISCOVERY_SCOPES.includes(askedScope)) {
  process.stderr.write(`--scope must be one of ${REDISCOVERY_SCOPES.join(", ")}\n`);
  process.exit(2);
}
if (
  ![maxChunks, chunkSize, concurrency, maxMinutes].every((n) => Number.isInteger(n) && n >= 1) ||
  !/^\d{4}-\d{2}-\d{2}$/.test(since)
) {
  process.stderr.write("--chunks, --chunk, --concurrency, --max-minutes ≥ 1; --since YYYY-MM-DD\n");
  process.exit(2);
}
mkdirSync(workDir, { recursive: true });
const api = adminClient(args);
const get = (path) => withRetry(`GET ${path}`, () => api("GET", path));
const passThrough = ["--api", "--secret-file"].flatMap((f) => {
  const v = option(args, f.slice(2), undefined);
  return v === undefined ? [] : [f, v];
});
await holdRunMarker(args);
const deadline = Date.now() + maxMinutes * 60_000;

const state = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, "utf8"))
  : emptyDiscoverState(askedScope);
const scope = discoverScope(state, askedScope);
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));

/**
 * Runs one of the scripts beside this one; its stdout is returned, its stderr passes through. Not
 * spawnSync, which would stop the run marker's refresh for as long as the script runs.
 */
async function run(script, scriptArgs, accept = () => false) {
  process.stderr.write(`→ ${script} ${scriptArgs.join(" ")}\n`);
  const child = underRunMarker(
    spawn(process.execPath, [join(here, script), ...scriptArgs, ...passThrough], {
      stdio: ["ignore", "pipe", "inherit"],
    }),
  );
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => (stdout += text));
  const ended = await new Promise((done, failed) => {
    child.on("error", failed);
    child.on("close", (code, signal) => done(code ?? signal));
  });
  if (ended !== 0 && !accept(stdout)) throw new Error(`${script} exited ${ended}`);
  return stdout;
}
/** The last line of a script's stdout that is a JSON object (its summary). */
function summary(stdout, prefix = "") {
  const line = stdout
    .split("\n")
    .reverse()
    .find((l) => l.startsWith(`${prefix}{`));
  return line ? JSON.parse(line.slice(prefix.length)) : null;
}

// ── Stages ────────────────────────────────────────────────────────────────────────────────────
const stages = {
  async scan(chunk, n) {
    const out = join(workDir, `chunk-${n}-scan.json`);
    const stdout = await run("meetings-rediscover.mjs", [
      ...discoverScanArgs(scope, chunk.from),
      "--limit",
      String(chunkSize),
      "--concurrency",
      String(concurrency),
      "--post",
      "--session",
      session,
      "--out",
      out,
    ]);
    const s = summary(stdout);
    if (!s) throw new Error("meetings-rediscover.mjs printed no summary");
    chunk.next = discoverNext(s.next);
    chunk.counts.scan = {
      governments: s.governments,
      outcomes: s.counts,
      proposals: s.proposals,
      proposals_by_platform: s.proposals_by_platform,
      posted: s.posted,
    };
    chunk.counts.unread_platforms = s.unread_platforms;
    state.unread_platforms = addUnreadTally(state.unread_platforms, s.unread_platforms ?? {});
  },
  async verify(chunk) {
    // One pass reads at most MAX_VERIFY_QUEUE pending locations: pass again while a pass was full
    // and still settled something (a pass that settles nothing would only repeat itself).
    const total = {};
    for (let pass = 1; pass <= MAX_VERIFY_PASSES; pass++) {
      const s = summary(
        await run("essentials-verify.mjs", [
          "--category",
          "meetings",
          "--via",
          "container",
          "--limit",
          String(MAX_VERIFY_QUEUE),
          "--concurrency",
          "8",
        ]),
      );
      if (!s) break;
      for (const [k, v] of Object.entries(s))
        if (typeof v === "number") total[k] = (total[k] ?? 0) + v;
      total.passes = pass;
      const read = (s.checked ?? 0) + (s.skipped ?? 0);
      if (read < MAX_VERIFY_QUEUE || (s.confirmed ?? 0) + (s.rejected ?? 0) === 0) break;
    }
    chunk.counts.verify = total;
  },
  async sources(chunk) {
    const sum = {
      scanned: 0,
      changed: 0,
      noTenant: 0,
      unchecked: 0,
      offSite: 0,
      shared: 0,
      held: 0,
    };
    const holds = [];
    // Only the locations confirmed since the chunk began (its own verify, and the cron's): a full
    // pass reads every confirmed location (~18k) per chunk, load D1 shares with the essentials cron.
    const since = chunk.started_at ?? undefined;
    let afterId = 0;
    while (afterId !== null) {
      const r = await withRetry(`refresh after ${afterId}`, () =>
        api("POST", "/admin/meetings/sources/refresh", { after_id: afterId, since }),
      );
      for (const k of Object.keys(sum)) sum[k] += r[k] ?? 0;
      holds.push(...(r.holds ?? []));
      afterId = r.nextAfterId;
    }
    chunk.counts.sources = sum;
    // A held source shows no meetings: name each, so a wrong hold is seen.
    for (const h of holds) process.stdout.write(`held ${JSON.stringify(h)}\n`);
  },
  async load(chunk, n) {
    // A resumed load reads the same sources again (some were read before the stop, so they no
    // longer look unread, and the agenda stage still needs them).
    const found = [...chunk.sources];
    // Least recently fetched first: the sources no load has read lead the list.
    for (let offset = 0; chunk.sources.length === 0; offset += MAX_MEETING_SOURCES_PAGE) {
      const page = await get(
        `/admin/meetings/sources?limit=${MAX_MEETING_SOURCES_PAGE}&offset=${offset}`,
      );
      const u = unreadSources(page.items);
      found.push(...u.sources);
      if (!u.more || page.next_offset === null) break;
    }
    chunk.sources = found;
    chunk.counts.load = { sources: found.length };
    save();
    if (found.length === 0) return;
    const file = join(workDir, `chunk-${n}-sources.tsv`);
    writeFileSync(file, sourcesTsv(found));
    const stdout = await run("meetings-load.mjs", [
      "--sources",
      file,
      "--since",
      since,
      "--hosts",
      String(WRITE_HOSTS),
    ]);
    // The loader's own count follows the list's, so a source left out shows as listed > sources.
    chunk.counts.load = { listed: found.length, ...summary(stdout, "done ") };
  },
  async agenda(chunk, n) {
    const from = new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
    const meetings = [];
    let afterId = 0;
    while (afterId !== null) {
      const page = await get(
        `/admin/agenda-items/meetings?since=${from}&until=${to}&pending=1` +
          `&after_id=${afterId}&limit=${MAX_AGENDA_MEETINGS_PAGE}`,
      );
      meetings.push(...page.items);
      afterId = page.next_after_id;
    }
    const ids = agendaMeetingsFor(meetings, chunk.sources);
    chunk.counts.agenda = { meetings: ids.length };
    if (ids.length === 0) return;
    const file = join(workDir, `chunk-${n}-meetings.txt`);
    writeFileSync(file, `${ids.join("\n")}\n`);
    // Exit 1 with a platform that refused is an answer: its meetings stay for the daily re-read, the
    // titles already loaded are screened, and the run ends before the next chunk asks it again.
    const refused = (out) => (summary(out, "done ")?.refusedBy ?? []).length > 0;
    const loadArgs = [
      "--ids",
      file,
      "--since",
      from,
      "--until",
      to,
      "--not-read-since",
      chunk.finished.load ?? chunk.started_at,
      "--max-minutes",
      String(Math.max(1, Math.floor((deadline - Date.now()) / 60_000))),
      "--hosts",
      String(WRITE_HOSTS),
    ];
    const stdout = await run("agenda-items-load.mjs", loadArgs, refused);
    const s = summary(stdout, "done ");
    chunk.counts.agenda = { meetings: ids.length, ...s };
    // Stopped for time before every meeting was read: the stage reruns (and skips what it read).
    if (/^stopped /m.test(stdout)) throw new OutOfTime();
  },
  async screen(chunk) {
    const stdout = await run("agenda-name-screen.mjs", ["--apply"]);
    const { status: _status, ...totals } = JSON.parse(stdout.slice(stdout.indexOf("{")));
    chunk.counts.screen = totals;
  },
};

class OutOfTime extends Error {}
/** Verify passes per chunk at most (a chunk proposes a few hundred; a pass reads 200). */
const MAX_VERIFY_PASSES = 10;

// ── Run ───────────────────────────────────────────────────────────────────────────────────────
let chunksRun = 0;
let exitCode = 0;
try {
  while (Date.now() < deadline) {
    const work = nextDiscoverWork(state);
    if (work === null) {
      process.stderr.write("the queue is read to its end\n");
      break;
    }
    let chunk;
    if (work.kind === "start") {
      if (chunksRun >= maxChunks) break;
      chunk = {
        from: work.from,
        next: null,
        stage: "scan",
        started_at: new Date().toISOString(),
        finished: {},
        counts: {},
        sources: [],
      };
      state.chunks.push(chunk);
      save();
    } else {
      chunk = work.chunk;
    }
    const n = state.chunks.indexOf(chunk) + 1;
    chunksRun++;
    while (chunk.stage !== "done" && Date.now() < deadline) {
      await stages[chunk.stage](chunk, n);
      chunk.finished[chunk.stage] = new Date().toISOString();
      chunk.stage = nextDiscoverStage(chunk.stage);
      save();
    }
    // By the listing load (what it left unread is found again) or the agenda load.
    const refusedBy = [
      ...new Set([
        ...(chunk.counts.load?.refusedBy ?? []),
        ...(chunk.counts.agenda?.refusedBy ?? []),
      ]),
    ];
    if (chunk.stage === "done" && refusedBy.length > 0)
      throw new Error(`${refusedNote(refusedBy)}; ended the run`);
  }
} catch (err) {
  if (!(err instanceof OutOfTime)) {
    process.stderr.write(`stage failed: ${String(err?.message ?? err)}\n`);
    exitCode = 1;
  }
}
save();
const last = state.chunks[state.chunks.length - 1];
process.stdout.write(
  `${JSON.stringify({
    chunks: state.chunks.length,
    last: last ? { stage: last.stage, next: last.next } : null,
    unread_platforms: state.unread_platforms,
  })}\n`,
);
process.exit(exitCode);
