/**
 * Reports from the public site (Desk ruling odw-reports-and-sources-2026-12-20): a visitor says
 * something on a town page is missing, wrong, out of date, or that there is more data we could
 * read. One row in `reports` (migration 0036) per report, every status change in `report_events`.
 *
 * The rules live here: the vocabularies, what POST /v1/reports accepts, the public view (status,
 * response times and our public note; never the reporter's note or link, which may hold personal
 * data), and the admin list and status change the chief triages with (ops-admin skill, "Reports").
 *
 * Nothing that identifies a reporter is stored: no name, email, IP address or user agent.
 * @module
 */
import { SECTION_IDS, displayName } from "./public-site.js";

// ── Vocabularies ─────────────────────────────────────────────────────────────────────────────

/** What a reporter can say, in the order the sheet shows it. */
export const REPORT_KINDS = ["missing", "wrong", "outdated", "more_data"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** The sheet's words for each kind (the site shows these; the /reports list too). */
export const REPORT_KIND_LABELS: Record<ReportKind, string> = {
  missing: "Something is missing",
  wrong: "Something is wrong",
  outdated: "It's out of date",
  more_data: "There's more data here we could read",
};

/** A report's life: filed `new`, then triaged, maybe fixing, and resolved one of three ways. */
export const USER_REPORT_STATUSES = [
  "new",
  "triaged",
  "fixing",
  "fixed",
  "no_change",
  "duplicate",
] as const;
export type UserReportStatus = (typeof USER_REPORT_STATUSES)[number];

/** Statuses that close a report: `resolved_at` is set on entering one. */
export const REPORT_RESOLVED_STATUSES: readonly UserReportStatus[] = [
  "fixed",
  "no_change",
  "duplicate",
];
/** Statuses still waiting on us. */
export const REPORT_OPEN_STATUSES: readonly UserReportStatus[] = USER_REPORT_STATUSES.filter(
  (s) => !REPORT_RESOLVED_STATUSES.includes(s),
);

export const REPORT_STATUS_LABELS: Record<UserReportStatus, string> = {
  new: "New",
  triaged: "Seen",
  fixing: "Being fixed",
  fixed: "Fixed",
  no_change: "No change",
  duplicate: "Duplicate",
};

/**
 * Where on the site a report points: a town page section (SECTION_IDS), the whole town page
 * (`page`), its "What we have, and from where" block (`sources`), its full meetings list
 * (`meetings_list`), or the site itself with no government (`site`).
 */
export const REPORT_SECTIONS = [
  ...SECTION_IDS,
  "page",
  "sources",
  "meetings_list",
  "site",
] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

// ── Limits ───────────────────────────────────────────────────────────────────────────────────

/** Largest request body POST /v1/reports reads, in bytes. */
export const REPORT_BODY_MAX_BYTES = 4096;
/** Reporter's note, characters after trimming. */
export const REPORT_NOTE_MAX = 1000;
/** Reporter's link, characters. */
export const REPORT_URL_MAX = 500;
/** Our public note, characters. */
export const REPORT_PUBLIC_NOTE_MAX = 500;
/** Most reports stored in one UTC day; past it the route answers 503 (and logs). */
export const REPORTS_DAILY_CAP = 300;
/**
 * The hidden form field bots fill and people never see. A request with any value in it is
 * answered like a success and stored nowhere.
 */
export const REPORT_HONEYPOT_FIELD = "homepage";
/** Public list size, default and cap. */
export const REPORTS_PUBLIC_LIMIT = 50;
export const REPORTS_PUBLIC_MAX = 200;
/** Admin list cap. */
export const REPORTS_ADMIN_MAX = 200;
/** The /reports response-time medians look back this many days. */
export const REPORT_STATS_DAYS = 90;
/** Rows the medians read at most (far above any real 90 days of reports). */
export const REPORT_STATS_MAX_ROWS = 5000;

const GOVERNMENT_ID_RE = /^[A-Za-z0-9]{1,20}$/;

// ── Parsing a report ─────────────────────────────────────────────────────────────────────────

export interface NewReport {
  governmentId: string | null;
  section: ReportSection;
  kind: ReportKind;
  note: string | null;
  url: string | null;
}

export type ParsedReport =
  | { ok: true; report: NewReport; honeypot: false }
  | { ok: true; report: null; honeypot: true }
  | { ok: false; error: string };

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

/** Trimmed text with control characters (other than newlines and tabs) removed; null when empty. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return s ? s : null;
}

/**
 * An http(s) address with no user name or password in it, or null. Anything else (javascript:,
 * data:, a bare word) is refused, so a stored link is safe to open from the admin list.
 */
export function cleanReportUrl(v: string): string | null {
  if (v.length > REPORT_URL_MAX) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  return u.toString();
}

/** What POST /v1/reports accepts: `{ government_id, section, kind, note?, url?, homepage? }`. */
export function parseReport(body: unknown): ParsedReport {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { ok: false, error: "Expected a JSON object." };
  const b = body as Record<string, unknown>;
  const trap = b[REPORT_HONEYPOT_FIELD];
  if (trap !== undefined && trap !== null && trap !== "")
    return { ok: true, report: null, honeypot: true };

  const gid = b["government_id"];
  let governmentId: string | null = null;
  if (gid !== undefined && gid !== null && gid !== "") {
    if (typeof gid !== "string" || !GOVERNMENT_ID_RE.test(gid))
      return { ok: false, error: "Unknown government." };
    governmentId = gid;
  }
  if (!isOneOf(REPORT_SECTIONS, b["section"]))
    return { ok: false, error: `section must be one of: ${REPORT_SECTIONS.join(", ")}.` };
  const section = b["section"];
  if ((section === "site") !== (governmentId === null))
    return {
      ok: false,
      error: "A report names a government, except one about the site itself (section site).",
    };
  if (!isOneOf(REPORT_KINDS, b["kind"]))
    return { ok: false, error: `kind must be one of: ${REPORT_KINDS.join(", ")}.` };

  const note = cleanText(b["note"]);
  if (b["note"] !== undefined && b["note"] !== null && typeof b["note"] !== "string")
    return { ok: false, error: "note must be text." };
  if (note && note.length > REPORT_NOTE_MAX)
    return { ok: false, error: `Keep the note under ${REPORT_NOTE_MAX} characters.` };

  if (b["url"] !== undefined && b["url"] !== null && typeof b["url"] !== "string")
    return { ok: false, error: "url must be text." };
  const rawUrl = cleanText(b["url"]);
  const url = rawUrl === null ? null : cleanReportUrl(rawUrl);
  if (rawUrl !== null && url === null)
    return {
      ok: false,
      error: "The link must be a web address starting with http:// or https://.",
    };

  return {
    ok: true,
    honeypot: false,
    report: { governmentId, section, kind: b["kind"], note, url },
  };
}

// ── Storing ──────────────────────────────────────────────────────────────────────────────────

const iso = (d: Date) => d.toISOString();

const nextDay = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Reports filed on one UTC day (the daily cap). */
export async function reportsOnDay(db: D1Database, day: string): Promise<number> {
  const r = await db
    .prepare(`SELECT COUNT(*) n FROM reports WHERE created_at >= ?1 AND created_at < ?2`)
    .bind(day, nextDay(day))
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export type RecordReportResult =
  | { ok: true; id: number }
  | { ok: false; error: "unknown_government" | "daily_cap" };

/**
 * Stores one report and its filing event. A government must exist and be active; the id is
 * checked here, not trusted from the page. The day's cap is checked inside the insert itself, so
 * many isolates filing at once cannot pass it (the route's cached count is only a fast path).
 */
export async function recordReport(
  db: D1Database,
  r: NewReport,
  now: Date = new Date(),
  dailyCap: number = REPORTS_DAILY_CAP,
): Promise<RecordReportResult> {
  if (r.governmentId !== null) {
    const g = await db
      .prepare(`SELECT 1 ok FROM governments WHERE id = ?1 AND is_active = 1`)
      .bind(r.governmentId)
      .first<{ ok: number }>();
    if (!g) return { ok: false, error: "unknown_government" };
  }
  const at = iso(now);
  const day = at.slice(0, 10);
  // One batch is one transaction in D1: the event is written only when the report was (changes()
  // is the report insert's row count), and last_insert_rowid() is that report.
  const out = await db.batch([
    db
      .prepare(
        `INSERT INTO reports (government_id, section, kind, note, url, status, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, 'new', ?6, ?6
         WHERE (SELECT COUNT(*) FROM reports WHERE created_at >= ?7 AND created_at < ?8) < ?9
         RETURNING id`,
      )
      .bind(r.governmentId, r.section, r.kind, r.note, r.url, at, day, nextDay(day), dailyCap),
    db
      .prepare(
        `INSERT INTO report_events (report_id, at, from_status, to_status)
         SELECT last_insert_rowid(), ?1, NULL, 'new' WHERE changes() = 1`,
      )
      .bind(at),
  ]);
  const id = (out[0] as { results?: { id: number }[] } | undefined)?.results?.[0]?.id;
  return id === undefined ? { ok: false, error: "daily_cap" } : { ok: true, id };
}

// ── Public view ──────────────────────────────────────────────────────────────────────────────

export interface PublicReport {
  id: number;
  government_id: string | null;
  government_name: string | null;
  state: string | null;
  section: string;
  kind: string;
  status: string;
  /** Filed (YYYY-MM-DD). */
  filed: string;
  /** Days from filing to our first response, one decimal; null while new. */
  days_to_first_response: number | null;
  /** Days from filing to resolution, one decimal; null while open. */
  days_to_resolution: number | null;
  /** Our note, when we wrote one. Never the reporter's note or link. */
  public_note: string | null;
}

export interface ReportsSummary {
  /** Reports per status, all time; every status present (0 when none). */
  by_status: Record<UserReportStatus, number>;
  total: number;
  /** Over reports filed in the last REPORT_STATS_DAYS days. */
  window_days: number;
  filed_in_window: number;
  median_days_to_first_response: number | null;
  median_days_to_resolution: number | null;
  /** Reports in the window still without a first response. */
  waiting_in_window: number;
}

const DAY_MS = 86_400_000;
const days = (from: string, to: string | null): number | null =>
  to === null ? null : Math.round(((Date.parse(to) - Date.parse(from)) / DAY_MS) * 10) / 10;

/** Median of a list of numbers, or null when empty (the mean of the middle two when even). */
export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const m = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return Math.round(m * 10) / 10;
}

interface PublicRow {
  id: number;
  government_id: string | null;
  name: string | null;
  state: string | null;
  section: string;
  kind: string;
  status: string;
  created_at: string;
  triaged_at: string | null;
  resolved_at: string | null;
  public_note: string | null;
}

/** Newest first; one government's when `governmentId` is given. Reads no private column. */
export async function publicReports(
  db: D1Database,
  opts: { governmentId?: string | null; limit?: number } = {},
): Promise<PublicReport[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? REPORTS_PUBLIC_LIMIT, REPORTS_PUBLIC_MAX));
  const { results } = await db
    .prepare(
      `SELECT r.id, r.government_id, g.name, g.state, r.section, r.kind, r.status, r.created_at,
              r.triaged_at, r.resolved_at, r.public_note
       FROM reports r LEFT JOIN governments g ON g.id = r.government_id
       WHERE (?1 IS NULL OR r.government_id = ?1)
       ORDER BY r.created_at DESC, r.id DESC LIMIT ?2`,
    )
    .bind(opts.governmentId ?? null, limit)
    .all<PublicRow>();
  return results.map((r) => ({
    id: r.id,
    government_id: r.government_id,
    government_name: r.name === null ? null : displayName(r.name),
    state: r.state,
    section: r.section,
    kind: r.kind,
    status: r.status,
    filed: r.created_at.slice(0, 10),
    days_to_first_response: days(r.created_at, r.triaged_at),
    days_to_resolution: days(r.created_at, r.resolved_at),
    public_note: r.public_note,
  }));
}

/** Counts by status and the response-time medians of the last REPORT_STATS_DAYS days. */
export async function reportsSummary(
  db: D1Database,
  now: Date = new Date(),
  opts: { governmentId?: string | null } = {},
): Promise<ReportsSummary> {
  const since = iso(new Date(now.getTime() - REPORT_STATS_DAYS * DAY_MS));
  const gid = opts.governmentId ?? null;
  const [counts, recent] = await db.batch([
    db
      .prepare(
        `SELECT status, COUNT(*) n FROM reports WHERE (?1 IS NULL OR government_id = ?1)
         GROUP BY status`,
      )
      .bind(gid),
    db
      .prepare(
        `SELECT created_at, triaged_at, resolved_at FROM reports
         WHERE created_at >= ?1 AND (?2 IS NULL OR government_id = ?2)
         ORDER BY created_at DESC LIMIT ${REPORT_STATS_MAX_ROWS}`,
      )
      .bind(since, gid),
  ]);
  const by = Object.fromEntries(USER_REPORT_STATUSES.map((s) => [s, 0])) as Record<
    UserReportStatus,
    number
  >;
  let total = 0;
  for (const r of (counts as { results?: { status: string; n: number }[] }).results ?? []) {
    if (isOneOf(USER_REPORT_STATUSES, r.status)) by[r.status] = r.n;
    total += r.n;
  }
  const rows =
    (
      recent as {
        results?: { created_at: string; triaged_at: string | null; resolved_at: string | null }[];
      }
    ).results ?? [];
  const first = rows.map((r) => days(r.created_at, r.triaged_at)).filter((d) => d !== null);
  const resolved = rows.map((r) => days(r.created_at, r.resolved_at)).filter((d) => d !== null);
  return {
    by_status: by,
    total,
    window_days: REPORT_STATS_DAYS,
    filed_in_window: rows.length,
    median_days_to_first_response: median(first),
    median_days_to_resolution: median(resolved),
    waiting_in_window: rows.filter((r) => r.triaged_at === null).length,
  };
}

// ── Admin ────────────────────────────────────────────────────────────────────────────────────

export interface AdminReport {
  id: number;
  government_id: string | null;
  government_name: string | null;
  state: string | null;
  section: string;
  kind: string;
  note: string | null;
  url: string | null;
  status: string;
  public_note: string | null;
  created_at: string;
  triaged_at: string | null;
  resolved_at: string | null;
  updated_at: string;
}

/** Every column, oldest first within a status filter (the triage order), at most REPORTS_ADMIN_MAX. */
export async function adminReports(
  db: D1Database,
  opts: { status?: UserReportStatus | "open" | null; limit?: number } = {},
): Promise<AdminReport[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, REPORTS_ADMIN_MAX));
  const statuses =
    opts.status === "open"
      ? REPORT_OPEN_STATUSES
      : opts.status
        ? [opts.status]
        : USER_REPORT_STATUSES;
  const marks = statuses.map((_, i) => `?${i + 2}`).join(", ");
  const { results } = await db
    .prepare(
      `SELECT r.id, r.government_id, g.name government_name, g.state, r.section, r.kind, r.note,
              r.url, r.status, r.public_note, r.created_at, r.triaged_at, r.resolved_at, r.updated_at
       FROM reports r LEFT JOIN governments g ON g.id = r.government_id
       WHERE r.status IN (${marks})
       ORDER BY r.created_at ASC, r.id ASC LIMIT ?1`,
    )
    .bind(limit, ...statuses)
    .all<AdminReport>();
  return results;
}

export interface ReportUpdate {
  status?: UserReportStatus;
  /** Our public note; "" or null clears it. */
  public_note?: string | null;
}

export type ParsedReportUpdate = { ok: true; update: ReportUpdate } | { ok: false; error: string };

/** What POST /admin/reports/:id accepts: `{ status?, public_note? }`, at least one. */
export function parseReportUpdate(body: unknown): ParsedReportUpdate {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { ok: false, error: "Expected a JSON object." };
  const b = body as Record<string, unknown>;
  const update: ReportUpdate = {};
  if (b["status"] !== undefined) {
    if (!isOneOf(USER_REPORT_STATUSES, b["status"]) || b["status"] === "new")
      return {
        ok: false,
        error: `status must be one of: ${USER_REPORT_STATUSES.filter((s) => s !== "new").join(", ")}.`,
      };
    update.status = b["status"];
  }
  if (b["public_note"] !== undefined) {
    if (b["public_note"] !== null && typeof b["public_note"] !== "string")
      return { ok: false, error: "public_note must be text or null." };
    const note = cleanText(b["public_note"]);
    if (note && note.length > REPORT_PUBLIC_NOTE_MAX)
      return { ok: false, error: `Keep public_note under ${REPORT_PUBLIC_NOTE_MAX} characters.` };
    update.public_note = note;
  }
  if (update.status === undefined && update.public_note === undefined)
    return { ok: false, error: "Send status, public_note, or both." };
  return { ok: true, update };
}

/**
 * Applies a status change and/or public note, and logs it in report_events. The first move out of
 * `new` sets triaged_at (never moved again); entering a resolved status sets resolved_at, and
 * reopening (back to triaged or fixing) clears it. Null when the report does not exist.
 */
export async function updateReport(
  db: D1Database,
  id: number,
  u: ReportUpdate,
  now: Date = new Date(),
): Promise<AdminReport | null> {
  const cur = await db
    .prepare(`SELECT status, triaged_at, resolved_at, public_note FROM reports WHERE id = ?1`)
    .bind(id)
    .first<{
      status: string;
      triaged_at: string | null;
      resolved_at: string | null;
      public_note: string | null;
    }>();
  if (!cur) return null;
  const at = iso(now);
  const status = u.status ?? (cur.status as UserReportStatus);
  const statusChanged = status !== cur.status;
  const triaged = cur.triaged_at ?? (status !== "new" ? at : null);
  const resolved = REPORT_RESOLVED_STATUSES.includes(status)
    ? statusChanged || !cur.resolved_at
      ? at
      : cur.resolved_at
    : null;
  const note = u.public_note === undefined ? cur.public_note : u.public_note;
  await db.batch([
    db
      .prepare(
        `UPDATE reports SET status = ?2, triaged_at = ?3, resolved_at = ?4, public_note = ?5,
                updated_at = ?6 WHERE id = ?1`,
      )
      .bind(id, status, triaged, resolved, note, at),
    db
      .prepare(
        `INSERT INTO report_events (report_id, at, from_status, to_status, public_note)
         VALUES (?1, ?2, ?3, ?4, ?5)`,
      )
      .bind(id, at, cur.status, status, u.public_note === undefined ? null : note),
  ]);
  const row = await db
    .prepare(
      `SELECT r.id, r.government_id, g.name government_name, g.state, r.section, r.kind, r.note,
              r.url, r.status, r.public_note, r.created_at, r.triaged_at, r.resolved_at, r.updated_at
       FROM reports r LEFT JOIN governments g ON g.id = r.government_id WHERE r.id = ?1`,
    )
    .bind(id)
    .first<AdminReport>();
  return row;
}
