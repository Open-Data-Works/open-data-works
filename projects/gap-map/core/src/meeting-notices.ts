/**
 * Quorum notices (principal's request via the chief, 2026-12-20): many platforms list "Notice of
 * Quorum" or "Possible Quorum" entries, which say that enough members of a body may attend an
 * event (a ribbon cutting, a conference) for a quorum. They are not meetings of that body. In
 * production on 2026-12-20: 849 rows in 118 governments (AgendaCenter 419, CivicClerk 294,
 * Legistar 136), plus Rockport TX's "Notice of Potential Quorum".
 *
 * The raw rows stay in `meetings` (the loaders store what the platform lists). They are left out
 * at publish time: the town page and its counts, the meetings page, the single-government export,
 * the v1 release files, and the governing-body stale check. One pattern list, two readers that
 * agree by construction: `isQuorumNotice` (TypeScript) and `quorumNoticeSql` (SQLite LIKE, ASCII
 * case-insensitive, `%` any run), both matching the phrase anywhere in the body or the title.
 *
 * A near miss must stay: "Quorum Court" is the governing body of an Arkansas county.
 * @module
 */

/** The phrases, as SQLite LIKE patterns (lower case; each well under D1's 50-byte LIKE cap). */
export const QUORUM_NOTICE_PATTERNS = [
  "%notice of quorum%",
  "%quorum notice%",
  "%possible quorum%",
  "%potential quorum%",
] as const;

const PHRASES = QUORUM_NOTICE_PATTERNS.map((p) => p.replace(/^%|%$/g, ""));

/** ASCII-only lower case, as SQLite's LIKE folds case. */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** True when the body or the title names a quorum notice rather than a meeting. */
export function isQuorumNotice(
  body: string | null | undefined,
  title: string | null | undefined,
): boolean {
  return [body, title].some(
    (v) => typeof v === "string" && PHRASES.some((p) => asciiLower(v).includes(p)),
  );
}

/**
 * One text column's half of the test as SQL (NULL is no notice): true when it holds a phrase. A
 * query that groups by body applies it to `body` once per group and to `title` per row.
 */
export function quorumPhraseSql(column: string): string {
  return `(${QUORUM_NOTICE_PATTERNS.map((p) => `COALESCE(${column}, '') LIKE '${p}'`).join(" OR ")})`;
}

/**
 * The same test as SQL for a `meetings` alias: true for a quorum notice. Publish gates add
 * `AND NOT ${quorumNoticeSql("m")}`. The patterns are constants, so they are inlined.
 */
export function quorumNoticeSql(alias: string): string {
  const cols = [`COALESCE(${alias}.body, '')`, `COALESCE(${alias}.title, '')`];
  return `(${cols
    .flatMap((c) => QUORUM_NOTICE_PATTERNS.map((p) => `${c} LIKE '${p}'`))
    .join(" OR ")})`;
}

/**
 * Calendar entries (tasks/odw-loader-events-as-meetings): some platforms' calendars also list days
 * the offices are closed and events such as a ribbon cutting. They stay listed, with this label;
 * nothing is left out. On 2026-12-24 every row it labels (112 closures, 51 events) was read and
 * none was a meeting.
 *
 * "One Time Event" is no sign of one: it is CivicClerk's default name, and most rows that have it
 * are real meetings (a city council's with 56 agenda items).
 */
export const CALENDAR_ENTRY_KINDS = ["office_closed", "event"] as const;
export type CalendarEntryKind = (typeof CALENDAR_ENTRY_KINDS)[number];

const OFFICE_CLOSED_RE =
  /\b(?:offices?|courthouse|(?:city|town|village) hall)\s*(?:[-–—]\s*|will be )?close[ds]?\b(?!\s+(?:session|meeting))/i;
const EVENT_RE =
  /\b(?:ribbon cutting|parade|festival|tree lighting|(?:christmas|holiday) party|groundbreaking|retirement (?:ceremony|celebration)|food truck|farmers['’]? market$|blood drive|concert|cookout|flag raising)\b/i;
/** Words of a body's own business: the "Festival Committee" and a "Parade Permit Hearing" meet. */
const MEETS_RE =
  /\b(?:(?:sub)?committee|commission|meetings?|sessions?|hearings?|board|task ?force|workshop|agenda|quorum|permits?)\b/i;

/**
 * What a calendar row is when it is no meeting, else null. A row with an agenda or minutes is
 * always a meeting here, and so is one whose title says nothing clear.
 */
export function calendarEntryKind(m: {
  body: string | null | undefined;
  title: string | null | undefined;
  agenda_url: string | null | undefined;
  minutes_url: string | null | undefined;
}): CalendarEntryKind | null {
  if (m.agenda_url || m.minutes_url) return null;
  const body = (m.body ?? "").trim().toLowerCase();
  const title = (m.title ?? "").slice(0, 300);
  if (body === "holiday") return "office_closed";
  if (MEETS_RE.test(title)) return null;
  if (OFFICE_CLOSED_RE.test(title)) return "office_closed";
  if (body === "special event" || EVENT_RE.test(title)) return "event";
  return null;
}
