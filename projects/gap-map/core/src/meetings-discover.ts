// The meetings discovery run (scripts/meetings-discover.mjs): one resumable pipeline over the
// governments with a found website and no meeting source (rediscover-queue scope=no_source), so the
// expansion runs with no agent judging anything. Each chunk of the queue goes through the same
// stages the civic-essentials skill lists by hand: scan (meetings-rediscover.mjs --post), verify
// (essentials-verify.mjs on the pending meetings queue, from the container), sources (the source
// refresh), load (meetings-load.mjs on exactly the sources no load has read yet), agenda
// (agenda-items-load.mjs on those sources' unread meetings) and screen (agenda-name-screen.mjs
// --apply). The state file records the stage each chunk reached, so a stopped run resumes at the
// stage it stopped in. Pure helpers only; the script does the calls.
import { AGENDA_ITEM_PLATFORMS } from "./agenda-items.js";
import { isMeetingPlatform, type MeetingPlatform } from "./meetings.js";
import type { RediscoveryScope } from "./meetings-rediscover.js";

/** A chunk's stages, in order. `done`: every stage ran. */
export const DISCOVER_STAGES = [
  "scan",
  "verify",
  "sources",
  "load",
  "agenda",
  "screen",
  "done",
] as const;
export type DiscoverStage = (typeof DISCOVER_STAGES)[number];

/** The stage after `stage` (`done` stays `done`). */
export function nextDiscoverStage(stage: DiscoverStage): DiscoverStage {
  const i = DISCOVER_STAGES.indexOf(stage);
  return DISCOVER_STAGES[Math.min(i + 1, DISCOVER_STAGES.length - 1)]!;
}

/** One chunk of the queue as the state file keeps it. */
export interface DiscoverChunk {
  /** Where the chunk's scan started (`--after` cursor or `--offset`), null for the queue's start. */
  from: string | null;
  /** Where the next chunk starts, null when the queue was read to its end (set by the scan). */
  next: string | null;
  stage: DiscoverStage;
  started_at: string;
  /** ISO time each stage finished. */
  finished: Partial<Record<DiscoverStage, string>>;
  /** Counts only (no names): outcomes, proposals per platform, unread platforms, stage totals. */
  counts: Record<string, unknown>;
  /** Sources no load had read when the chunk reached `load` (id, platform, tenant). */
  sources: { id: number; platform: string; tenant: string }[];
}

export interface DiscoverState {
  version: 1;
  /** The rediscover-queue scope every chunk reads (absent in early files: no_source). */
  scope?: RediscoveryScope;
  chunks: DiscoverChunk[];
  /** Governments per meetings platform we do not read, over every chunk scanned. */
  unread_platforms: Record<string, number>;
}

export function emptyDiscoverState(scope: RediscoveryScope = "no_source"): DiscoverState {
  return { version: 1, scope, chunks: [], unread_platforms: {} };
}

/**
 * The scope a state file runs, refusing a different one: a no_source cursor means nothing to the
 * stale queue (which pages by offset), so one state file reads one queue.
 */
export function discoverScope(state: DiscoverState, asked: RediscoveryScope): RediscoveryScope {
  const scope = state.scope ?? "no_source";
  if (scope !== asked) {
    throw new Error(`the state file reads scope ${scope}, not ${asked}: use another --state`);
  }
  return scope;
}

/** meetings-rediscover.mjs's paging arguments for a chunk starting at `from`. */
export function discoverScanArgs(scope: RediscoveryScope, from: string | null): string[] {
  const at = from === null ? [] : [scope === "no_source" ? "--after" : "--offset", from];
  return ["--scope", scope, ...at];
}

/** Where the next chunk starts, from the rediscover summary's `next` (null: the queue is done). */
export function discoverNext(
  next: { after?: string | null; offset?: number } | null | undefined,
): string | null {
  if (!next) return null;
  if (typeof next.after === "string") return next.after;
  return typeof next.offset === "number" ? String(next.offset) : null;
}

/**
 * What the run should do next: finish the last chunk if it stopped part way, else start a new one
 * where the last one's scan said (none when the queue was read to its end).
 */
export function nextDiscoverWork(
  state: DiscoverState,
): { kind: "resume"; chunk: DiscoverChunk } | { kind: "start"; from: string | null } | null {
  const last = state.chunks[state.chunks.length - 1];
  if (!last) return { kind: "start", from: null };
  if (last.stage !== "done") return { kind: "resume", chunk: last };
  return last.next === null ? null : { kind: "start", from: last.next };
}

/** Adds one chunk's unread-platform counts to the running tally (new object). */
export function addUnreadTally(
  tally: Readonly<Record<string, number>>,
  chunk: Readonly<Record<string, number>>,
): Record<string, number> {
  const out: Record<string, number> = { ...tally };
  for (const [k, v] of Object.entries(chunk)) out[k] = (out[k] ?? 0) + v;
  return out;
}

/** One source, as a `--sources` file lists it. */
export interface ListedSource {
  id: number;
  platform: string;
  tenant: string;
  /** Whose it is: with it the loader knows all its site ever answered us (site-refusals.ts). */
  governmentId?: string;
}

/**
 * The sources no load has read yet, from pages of GET /admin/meetings/sources (least recently
 * fetched first, so never-fetched ones lead). `more` is true while every row of the pages so far
 * was unread, so the next page may hold more.
 */
export function unreadSources(
  rows: readonly {
    id: number;
    government_id: string;
    platform: string;
    tenant: string;
    status: string;
    last_fetched_at: string | null;
  }[],
): { sources: ListedSource[]; more: boolean } {
  const sources: ListedSource[] = [];
  for (const r of rows) {
    if (r.last_fetched_at !== null) return { sources, more: false };
    if (r.status === "shared") continue; // never loaded (meetings.ts); the route leaves them out
    sources.push({
      ...{ id: r.id, platform: r.platform, tenant: r.tenant },
      governmentId: r.government_id,
    });
  }
  return { sources, more: rows.length > 0 };
}

/** One line per source, as meetings-load.mjs --sources reads it. */
export function sourcesTsv(sources: readonly ListedSource[]) {
  return sources
    .map((s) => [s.id, s.platform, s.tenant, s.governmentId].filter(Boolean).join("\t") + "\n")
    .join("");
}

/**
 * The sources a `meetings-load.mjs --sources` file lists, in order: every line (blank lines and
 * `#` comments skipped), only `platform`'s when given, and no more than `limit` only when one is
 * given. A bad line throws. (On 2026-12-21 a default limit of 50 silently cut each discovery
 * chunk's list, leaving 82 new sources never loaded.)
 */
export function parseSourcesTsv(
  text: string,
  opts: { platform?: string; limit?: number } = {},
): (ListedSource & { platform: MeetingPlatform })[] {
  const sources = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [id, p, tenant, governmentId] = l.split("\t");
      if (!/^\d+$/.test(id ?? "") || !isMeetingPlatform(p) || !tenant)
        throw new Error(`bad sources line: ${l}`);
      return { id: Number(id), platform: p, tenant, ...(governmentId ? { governmentId } : {}) };
    })
    .filter((s) => opts.platform === undefined || s.platform === opts.platform);
  return opts.limit === undefined ? sources : sources.slice(0, opts.limit);
}

/**
 * The meetings (from GET /admin/agenda-items/meetings) whose source is one of `sources` on a
 * platform the agenda-items loader reads without a gate (AgendaCenter's PDFs stay out:
 * civic-essentials skill, "Agenda items"). Ids in the order given, each once.
 */
export function agendaMeetingsFor(
  meetings: readonly { meetingId: number; platform: string; tenant: string }[],
  sources: readonly { platform: string; tenant: string }[],
): number[] {
  const readable = new Set<string>(AGENDA_ITEM_PLATFORMS.filter((p) => p !== "agendacenter"));
  const keys = new Set(
    sources.filter((s) => readable.has(s.platform)).map((s) => `${s.platform}|${s.tenant}`),
  );
  const out = new Set<number>();
  for (const m of meetings) if (keys.has(`${m.platform}|${m.tenant}`)) out.add(m.meetingId);
  return [...out];
}
