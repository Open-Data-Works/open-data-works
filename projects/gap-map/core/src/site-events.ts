/**
 * Site analytics (Desk task odw-build-analytics): the rules for the events the public site's beacon
 * posts to POST /v1/events, their storage in `site_events` (migration 0033), the daily roll-up that
 * replaces raw rows after 90 days, and the daily report. The privacy page describes exactly this;
 * `EVENT_TYPES[*].privacy` is the sentence it must contain (tested), so the page cannot drift.
 *
 * What is never stored: cookies, IP addresses, user agents, the full URL (query and hash are
 * dropped), or anything that links one tab to another. A row has a random per-tab id, a coarse
 * device class the page picked from its width, and what the visitor did.
 * @module
 */
import { takedownsToCheck } from "./takedowns.js";

export const DEVICES = ["phone", "tablet", "desktop"] as const;
export type Device = (typeof DEVICES)[number];

/** Raw events are kept this many days, then rolled up and deleted (cleanupSiteEvents). */
export const SITE_EVENT_RETENTION_DAYS = 90;
/** Largest request body POST /v1/events reads, in bytes. */
export const EVENTS_BODY_MAX_BYTES = 4096;
/** Events per request; a beacon flushes well below this. */
export const EVENTS_PER_REQUEST = 10;
/** Most events the server stores in one UTC day; past it new events are dropped (and logged). */
export const EVENTS_DAILY_CAP = 50_000;

export const SEARCH_TEXT_MAX = 60;
export const ERROR_TEXT_MAX = 120;
export const VALUE_MAX = 80;
export const NAME_MAX = 40;
export const PAGE_MAX = 80;

/** Frustration signals the page computes; the server accepts only these. */
export const FRUSTRATION_SIGNALS = ["repeat_search", "refined_search", "rapid_back_forth"] as const;

/** What kind of download an export is; never which file, list or government (the Privacy page). */
export const EXPORT_KINDS = {
  government: "one government",
  list: "list from Explore",
  topic: "topic",
  whole_file: "whole file from the Data page",
} as const;

const exportKindLabel = (k: string): string =>
  (EXPORT_KINDS as Readonly<Record<string, string>>)[k] ?? k;

interface EventTypeDoc {
  /** What a row of this type means, for the ops skill and the report. */
  meaning: string;
  /** The sentence (a fragment of it) the Privacy page must contain. */
  privacy: string;
}

/** Every event type the beacon may send. A type missing here is rejected by the server. */
export const EVENT_TYPES = {
  view: {
    meaning: "A page was opened (a government page also records its state).",
    privacy: "which pages you open",
  },
  search: {
    meaning: "A search, with the text typed and how many results came back (0 = zero-result).",
    privacy: "what you type in the search box",
  },
  filter: {
    meaning: "A filter was used (name and value), for example a state.",
    privacy: "which filters you use",
  },
  export: {
    meaning: "A download was started (name: its kind, EXPORT_KINDS).",
    privacy: "when you start an export",
  },
  outbound: {
    meaning: "A link to another website was followed (its host name only).",
    privacy: "which other websites you follow a link to",
  },
  report: {
    meaning: "A Report form was opened on a town page (name: the part of the page it is about).",
    privacy: "when you open a Report form",
  },
  error: {
    meaning: "The page hit an error or the API failed (a short message).",
    privacy: "errors in your browser while the site runs",
  },
  frustration: {
    meaning:
      "A sign of trouble the page spotted: the same search repeated, a search quickly refined, or going back and forth between pages.",
    privacy: "signs that something was hard",
  },
} as const satisfies Record<string, EventTypeDoc>;

export type EventType = keyof typeof EVENT_TYPES;
export const EVENT_TYPE_NAMES = Object.keys(EVENT_TYPES) as EventType[];

export interface SiteEvent {
  type: EventType;
  page: string | null;
  name: string | null;
  value: string | null;
  text: string | null;
  n: number | null;
}

export interface EventBatch {
  tab: string;
  device: Device;
  events: SiteEvent[];
  /** Events in the request that failed validation and were dropped. */
  rejected: number;
}

export type BatchResult = { ok: true; batch: EventBatch } | { ok: false; error: string };

const TAB_RE = /^[a-f0-9]{16,32}$/;
const NAME_RE = /^[a-z0-9][a-z0-9_ .-]*$/;
const PAGE_RE = /^\/[A-Za-z0-9/_.:-]*$/;
const HOST_RE = /^[a-z0-9.-]{1,80}$/;

const FOLDED_SPACES = /\s+/g;

/** Text kept as typed, whitespace folded and cut to `max`; null when nothing is left. */
function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // Control characters (newlines included) become spaces; a long value is cut, not refused.
  const t = v
    .replace(/\p{Cc}/gu, " ")
    .replace(FOLDED_SPACES, " ")
    .trim();
  return t === "" ? null : t.slice(0, max);
}

/**
 * Typed text that looks like personal data is replaced, not stored: anything with an @ (an email
 * address), six or more digits in all (a phone, a card or an id number) or a URL with a query string. What
 * is left is a place or an office name.
 */
export const REDACTED = "[redacted]";
export function redactText(t: string): string {
  if (t.includes("@")) return REDACTED;
  if ((t.match(/\d/g) ?? []).length >= 6) return REDACTED;
  if (/https?:\/\/\S*[?#]/i.test(t)) return REDACTED;
  return t;
}

/**
 * The site path, query and hash removed. A government page /g/<id> is stored as /g/:id (which
 * government is not recorded; the state is, on the view event). Anything else that is not a plain
 * path becomes /other.
 */
export function normalizePage(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const path = v.split(/[?#]/, 1)[0]!.slice(0, PAGE_MAX);
  if (path === "") return null;
  if (!PAGE_RE.test(path)) return "/other";
  if (/^\/g\/[^/]+\/?$/.test(path)) return "/g/:id";
  const p = path.length > 1 ? path.replace(/\/$/, "") : path;
  return p;
}

function cleanName(v: unknown): string | null {
  const t = clean(v, NAME_MAX)?.toLowerCase() ?? null;
  return t !== null && NAME_RE.test(t) ? t : null;
}

function cleanCount(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100_000 ? v : null;
}

/** One event as stored, or null when it is not valid for its type. */
export function parseEvent(raw: unknown): SiteEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.type !== "string" || !Object.hasOwn(EVENT_TYPES, r.type)) return null;
  const type = r.type as EventType;
  const ev: SiteEvent = {
    type,
    page: normalizePage(r.page),
    name: null,
    value: null,
    text: null,
    n: null,
  };
  switch (type) {
    case "view":
      ev.value = clean(r.value, VALUE_MAX);
      break;
    case "search": {
      const text = clean(r.text, SEARCH_TEXT_MAX);
      const n = cleanCount(r.n);
      if (text === null || n === null) return null;
      ev.text = redactText(text);
      ev.n = n;
      break;
    }
    case "filter": {
      ev.name = cleanName(r.name);
      ev.value = clean(r.value, VALUE_MAX);
      if (ev.name === null || ev.value === null) return null;
      break;
    }
    case "export":
      ev.name = cleanName(r.name);
      if (ev.name === null || !Object.hasOwn(EXPORT_KINDS, ev.name)) return null;
      break;
    case "report":
      ev.name = cleanName(r.name);
      if (ev.name === null) return null;
      break;
    case "outbound": {
      const host = clean(r.value, VALUE_MAX)?.toLowerCase() ?? null;
      if (host === null || !HOST_RE.test(host)) return null;
      ev.value = host;
      break;
    }
    case "error": {
      ev.name = cleanName(r.name);
      const text = clean(r.text, ERROR_TEXT_MAX);
      if (ev.name === null) return null;
      ev.text = text === null ? null : redactText(text);
      break;
    }
    case "frustration": {
      ev.name = cleanName(r.name);
      if (ev.name === null || !(FRUSTRATION_SIGNALS as readonly string[]).includes(ev.name)) {
        return null;
      }
      break;
    }
  }
  return ev;
}

/**
 * Validates a request body (already JSON-parsed): `{ tab, device, events: [...] }`. A bad envelope
 * is an error; a bad event inside a good envelope is dropped and counted. No events left is an
 * error too, so the route answers 400 rather than storing nothing silently.
 */
export function parseEventBatch(body: unknown): BatchResult {
  if (typeof body !== "object" || body === null) return { ok: false, error: "Expected an object." };
  const b = body as Record<string, unknown>;
  if (typeof b.tab !== "string" || !TAB_RE.test(b.tab)) return { ok: false, error: "Bad tab id." };
  if (typeof b.device !== "string" || !(DEVICES as readonly string[]).includes(b.device)) {
    return { ok: false, error: "Bad device." };
  }
  if (!Array.isArray(b.events) || b.events.length === 0) {
    return { ok: false, error: "No events." };
  }
  if (b.events.length > EVENTS_PER_REQUEST) {
    return { ok: false, error: `At most ${EVENTS_PER_REQUEST} events per request.` };
  }
  const events: SiteEvent[] = [];
  let rejected = 0;
  for (const raw of b.events as unknown[]) {
    const ev = parseEvent(raw);
    if (ev) events.push(ev);
    else rejected++;
  }
  if (events.length === 0) return { ok: false, error: "No valid events." };
  return { ok: true, batch: { tab: b.tab, device: b.device as Device, events, rejected } };
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/** Stores a validated batch, one D1 batch (atomic). Returns the rows written. */
export async function recordSiteEvents(
  db: D1Database,
  batch: EventBatch,
  now: Date = new Date(),
): Promise<number> {
  const at = now.toISOString();
  const day = utcDay(now);
  const stmt = db.prepare(
    `INSERT INTO site_events (at, day, tab, device, type, page, name, value, text, n)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db.batch(
    batch.events.map((e) =>
      stmt.bind(at, day, batch.tab, batch.device, e.type, e.page, e.name, e.value, e.text, e.n),
    ),
  );
  return batch.events.length;
}

/** Events stored for one UTC day (the daily cap check). */
export async function siteEventsOnDay(db: D1Database, day: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM site_events WHERE day = ?`)
    .bind(day)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// ── Roll-up and cleanup ────────────────────────────────────────────────────────────────────────

/** The last UTC day whose raw rows are kept: days before it are rolled up and deleted. */
export function retentionCutoff(now: Date): string {
  return utcDay(new Date(now.getTime() - SITE_EVENT_RETENTION_DAYS * 86_400_000));
}

export interface CleanupResult {
  days: number;
  rolled_rows: number;
  deleted: number;
  /** True when more old days remain (the next tick continues). */
  more: boolean;
}

/** Days rolled up per run; a backlog drains over later runs. */
export const CLEANUP_DAYS_PER_RUN = 7;

/**
 * Rolls each raw day older than the retention window into `site_event_daily` and deletes it. Per
 * day it is one D1 batch (counts first, delete last), so a day is never deleted without its counts
 * and a re-run after a failure replaces the same counts (INSERT OR REPLACE). Errors are thrown.
 */
export async function cleanupSiteEvents(
  db: D1Database,
  now: Date = new Date(),
): Promise<CleanupResult> {
  const cutoff = retentionCutoff(now);
  const { results } = await db
    .prepare(`SELECT DISTINCT day FROM site_events WHERE day < ? ORDER BY day LIMIT ?`)
    .bind(cutoff, CLEANUP_DAYS_PER_RUN + 1)
    .all<{ day: string }>();
  const days = results.map((r) => r.day);
  const todo = days.slice(0, CLEANUP_DAYS_PER_RUN);
  let rolled = 0;
  let deleted = 0;
  for (const day of todo) {
    const out = await db.batch([
      db.prepare(`DELETE FROM site_event_daily WHERE day = ?`).bind(day),
      // Events by type, name and device; zero-result searches get their own name.
      db
        .prepare(
          `INSERT INTO site_event_daily (day, type, name, device, count)
           SELECT day, type,
                  CASE WHEN type = 'search' AND n = 0 THEN 'zero_result' ELSE COALESCE(name, '') END,
                  device, COUNT(*)
           FROM site_events WHERE day = ? GROUP BY 1, 2, 3, 4`,
        )
        .bind(day),
      // Visits: distinct tabs that opened a page.
      db
        .prepare(
          `INSERT INTO site_event_daily (day, type, name, device, count)
           SELECT day, 'visit', '', device, COUNT(DISTINCT tab)
           FROM site_events WHERE day = ? AND type = 'view' GROUP BY 1, 4`,
        )
        .bind(day),
      db.prepare(`DELETE FROM site_events WHERE day = ?`).bind(day),
    ]);
    rolled += out[1]?.meta?.changes ?? 0;
    rolled += out[2]?.meta?.changes ?? 0;
    deleted += out[3]?.meta?.changes ?? 0;
  }
  return { days: todo.length, rolled_rows: rolled, deleted, more: days.length > todo.length };
}

// ── The daily report ───────────────────────────────────────────────────────────────────────────

export interface Counted {
  label: string;
  count: number;
}

export interface DailyReport {
  day: string;
  events: number;
  visits: number;
  pageviews: number;
  devices: Counted[];
  topSearches: Counted[];
  zeroResultSearches: Counted[];
  topStates: Counted[];
  topFilters: Counted[];
  exports: number;
  /** The same exports by kind (EXPORT_KINDS). */
  exportKinds: Counted[];
  outbound: number;
  reports: number;
  errors: Counted[];
  frustration: Counted[];
  /** The latest nightly file job result in the last 36 hours, when one was recorded. */
  nightly: { status: string; note: string | null; at: string } | null;
  /** Names removed on request that may show again (takedowns.ts): ids and counts, never a name. */
  takedowns: { meeting_id: number; places: number; missed: number }[];
  /** Pinned files the api cannot show from R2 (stored-files.ts), by name: "wastewater: missing". */
  storedFiles: string[];
}

/** The flow name the nightly file job records its result under in flow_runs. */
export const NIGHTLY_FLOW = "nightly_files";
export const REPORT_FLOW = "analytics_report";
const TOP = 10;

async function counted(db: D1Database, sql: string, ...binds: unknown[]): Promise<Counted[]> {
  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all<{ label: string; count: number }>();
  return results.map((r) => ({ label: r.label, count: r.count }));
}

async function one(db: D1Database, sql: string, ...binds: unknown[]): Promise<number> {
  const row = await db
    .prepare(sql)
    .bind(...binds)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Everything the daily email reports for one UTC day, from the raw rows. */
export async function buildDailyReport(
  db: D1Database,
  day: string,
  now: Date = new Date(),
  storedFiles: readonly string[] = [],
): Promise<DailyReport> {
  const top = (type: string, extra: string, label: string) =>
    counted(
      db,
      `SELECT ${label} AS label, COUNT(*) AS count FROM site_events
       WHERE day = ? AND type = '${type}' ${extra} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${TOP}`,
      day,
    );
  const total = (type: string) =>
    one(db, `SELECT COUNT(*) AS n FROM site_events WHERE day = ? AND type = ?`, day, type);
  const [
    events,
    visits,
    pageviews,
    devices,
    topSearches,
    zero,
    states,
    filters,
    ex,
    exportKinds,
    out,
    rep,
    errors,
    frus,
  ] = await Promise.all([
    one(db, `SELECT COUNT(*) AS n FROM site_events WHERE day = ?`, day),
    one(
      db,
      `SELECT COUNT(DISTINCT tab) AS n FROM site_events WHERE day = ? AND type = 'view'`,
      day,
    ),
    total("view"),
    counted(
      db,
      `SELECT device AS label, COUNT(DISTINCT tab) AS count FROM site_events
         WHERE day = ? AND type = 'view' GROUP BY 1 ORDER BY 2 DESC, 1`,
      day,
    ),
    top("search", "", "lower(text)"),
    top("search", "AND n = 0", "lower(text)"),
    top("view", "AND value IS NOT NULL", "value"),
    top("filter", "", "name || ': ' || value"),
    total("export"),
    top("export", "", "name"),
    total("outbound"),
    total("report"),
    top("error", "", "name"),
    top("frustration", "", "name"),
  ]);
  // Filters on a state count toward the top states, so a filter-only visit still shows there.
  const stateFilters = await counted(
    db,
    `SELECT value AS label, COUNT(*) AS count FROM site_events
     WHERE day = ? AND type = 'filter' AND name = 'state' GROUP BY 1`,
    day,
  );
  const merged = new Map<string, number>();
  for (const s of [...states, ...stateFilters])
    merged.set(s.label, (merged.get(s.label) ?? 0) + s.count);
  const topStates = [...merged]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, TOP);

  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const nightlyRow = await db
    .prepare(
      `SELECT status, note, ran_at FROM flow_runs WHERE flow = ? AND ran_at >= ? ORDER BY id DESC LIMIT 1`,
    )
    .bind(NIGHTLY_FLOW, since)
    .first<{ status: string; note: string | null; ran_at: string }>();

  return {
    day,
    events,
    visits,
    pageviews,
    devices,
    topSearches,
    zeroResultSearches: zero,
    topStates,
    topFilters: filters,
    exports: ex,
    exportKinds,
    outbound: out,
    reports: rep,
    errors,
    frustration: frus,
    nightly: nightlyRow
      ? { status: nightlyRow.status, note: nightlyRow.note, at: nightlyRow.ran_at }
      : null,
    takedowns: await takedownsToCheck(db),
    storedFiles: [...storedFiles],
  };
}

/** A day with no events sends no email (the nightly result alone is not activity), unless a removed
 * name or a stored file needs a look. */
export function isQuietDay(r: Pick<DailyReport, "events" | "takedowns" | "storedFiles">): boolean {
  return r.events === 0 && r.takedowns.length === 0 && r.storedFiles.length === 0;
}

const list = (title: string, items: Counted[]): string[] =>
  items.length === 0
    ? [`${title}: none`]
    : [`${title}:`, ...items.map((i) => `  ${i.count} × ${i.label}`)];

export function reportSubject(day: string): string {
  return `Open Data Works site report ${day}`;
}

/** Plain text, ASCII-safe headings; the counted labels are the visitors' own (redacted) text. */
export function renderReport(r: DailyReport): string {
  return [
    `Open Data Works site report for ${r.day} (UTC)`,
    "",
    `Visits (tabs): ${r.visits}`,
    `Page views: ${r.pageviews}`,
    ...list("Devices (tabs)", r.devices),
    "",
    ...list("Top searches", r.topSearches),
    "",
    ...list("Searches with no result", r.zeroResultSearches),
    "",
    ...list("Top states", r.topStates),
    "",
    ...list("Filters used", r.topFilters),
    "",
    `Exports started: ${r.exports}${r.exportKinds.length ? ` (${r.exportKinds.map((k) => `${exportKindLabel(k.label)} ${k.count}`).join(", ")})` : ""}`,
    `Outbound link clicks: ${r.outbound}`,
    `Report-a-wrong-website clicks: ${r.reports}`,
    "",
    ...list("Errors", r.errors),
    "",
    ...list("Frustration signals", r.frustration),
    "",
    r.nightly
      ? `Nightly file job: ${r.nightly.status}${r.nightly.note ? ` (${r.nightly.note})` : ""} at ${r.nightly.at}`
      : "Nightly file job: no result recorded in the last 36 hours",
    "",
    ...(r.takedowns.length
      ? [
          "Names removed on request, to look at (nightly-export skill):",
          ...r.takedowns.map((t) =>
            t.missed > 0
              ? `  meeting ${t.meeting_id}: ${t.missed} texts still show it`
              : `  meeting ${t.meeting_id}: the name is no longer there as listed`,
          ),
          "",
        ]
      : []),
    ...(r.storedFiles.length
      ? [
          "Stored files to look at; a missing or different one hides its card (ops-admin skill):",
          ...r.storedFiles.map((f) => `  ${f}`),
          "",
        ]
      : []),
    "Raw events are kept 90 days. Query them with the ops queries 50-52 (ops-admin skill).",
  ].join("\n");
}

// ── Running the report ─────────────────────────────────────────────────────────────────────────

/** What one report attempt did; every value is recorded in flow_runs and the test enumerates them. */
export const REPORT_STATUSES = [
  "sent",
  "quiet",
  "not_configured",
  "failed",
  "already_done",
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** The statuses that settle a day: no later attempt that day sends again. */
const SETTLED: readonly ReportStatus[] = ["sent", "quiet", "not_configured"];

export interface ReportOutcome {
  status: ReportStatus;
  day: string;
  events?: number;
  error?: string;
  /** Removed names to look at, on whichever attempt read them. */
  takedowns?: DailyReport["takedowns"];
}

/**
 * Sends yesterday's report once. `send` is null when no destination is wired (see the PR notes and
 * wrangler.toml): that is recorded as `not_configured`, never a silent skip. A thrown send error is
 * recorded as `failed` (flow_runs) and also returned, so the caller logs it; the next tick inside
 * the report window tries again. A day already settled is not repeated. `at` is the UTC moment of
 * the attempt; the report covers the UTC day before it.
 */
export async function runDailyReport(
  db: D1Database,
  send: ((subject: string, text: string) => Promise<void>) | null,
  at: Date,
  storedFiles: readonly string[] = [],
): Promise<ReportOutcome> {
  const day = utcDay(new Date(at.getTime() - 86_400_000));
  const placeholders = SETTLED.map(() => "?").join(", ");
  const done = await db
    .prepare(
      `SELECT 1 AS x FROM flow_runs WHERE flow = ? AND subject_id = ? AND status IN (${placeholders}) LIMIT 1`,
    )
    .bind(REPORT_FLOW, day, ...SETTLED)
    .first<{ x: number }>();
  if (done) return { status: "already_done", day };

  const record = async (
    status: ReportStatus,
    note: string | null,
    detail: Record<string, unknown>,
  ) => {
    await db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, note, detail, ran_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(REPORT_FLOW, day, status, note, JSON.stringify(detail), at.toISOString())
      .run();
  };

  const report = await buildDailyReport(db, day, at, storedFiles);
  const { takedowns } = report;
  if (isQuietDay(report)) {
    await record("quiet", "no events", { events: 0 });
    return { status: "quiet", day, events: 0 };
  }
  if (send === null) {
    await record("not_configured", "no destination wired", { events: report.events });
    return { status: "not_configured", day, events: report.events, takedowns };
  }
  try {
    await send(reportSubject(day), renderReport(report));
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await record("failed", error.slice(0, 200), { events: report.events });
    return { status: "failed", day, events: report.events, error, takedowns };
  }
  await record("sent", null, { events: report.events, visits: report.visits });
  return { status: "sent", day, events: report.events, takedowns };
}
