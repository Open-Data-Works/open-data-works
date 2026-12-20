/**
 * Meetings by board for the town page (Desk ruling odw-reports-and-sources-2026-12-20): the
 * published meetings of a government grouped by board across every source, each source's own
 * count and read date, and a plain warning when a board has gone quiet while another board or
 * source is still current. Pure functions over the grouped rows public-site.ts reads; no SQL.
 * @module
 */
import { isGoverningBodyName } from "./governing-body-names.js";
import type {
  MeetingBody,
  MeetingSourceSummary,
  QuietBody,
  UpcomingSummary,
} from "./public-site.js";

/** A board with nothing held in this many days, while something else is current, is "quiet". */
export const QUIET_DAYS = 183;
/** A board needs this many held meetings before its silence means anything. */
export const QUIET_MIN_MEETINGS = 3;
/** Most quiet warnings shown (governing body first, then the most recently active). */
export const QUIET_MAX = 5;

/** Platform names as people know them. */
export const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  legistar: "Legistar",
  civicclerk: "CivicClerk",
  agendacenter: "AgendaCenter",
};

/** One (source, board name) group as read from the database. */
export interface MeetingGroupRow {
  source_id: number;
  platform: string;
  body: string;
  /** All published meetings in the group, held and upcoming. */
  n: number;
  held: number;
  first_held: string | null;
  last_held: string | null;
  upcoming: number;
  next: string | null;
}

/** An active, published source (whether or not it has meetings). */
export interface SummarySourceRow {
  id: number;
  platform: string;
  portal_url: string;
  last_fetched_at: string | null;
}

const TRAILING_NOISE = new Set(["agenda", "agendas", "meeting", "meetings"]);
/** A board's generic last word, dropped when at least two words remain ("City Council" stays). */
const TRAILING_GENERIC = new Set(["commission", "committee", "board"]);

/**
 * The key boards are merged by: lower case, `&` read as "and", punctuation folded, trailing
 * "Agenda"/"Meeting(s)" dropped, a trailing Commission/Committee/Board dropped when two or more
 * words remain, and a plural last word made singular. So "Tree & Landscape Committee Agenda"
 * (AgendaCenter) and "Tree and Landscape Committee" (CivicClerk) are one board, "Planning and
 * Zoning" joins "Planning and Zoning Commission", and "Zoning Board of Adjustments" joins "Zoning
 * Board of Adjustment". "Parks Board" stays apart from "Park" (two words are kept).
 */
export function meetingBodyKey(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  while (words.length > 1 && TRAILING_NOISE.has(words.at(-1)!)) words.pop();
  // "Planning and Zoning Commission" on one platform is "Planning and Zoning" on the other.
  // Never when what remains is a governing body: "City Council Committee" is not the council.
  if (
    words.length > 2 &&
    TRAILING_GENERIC.has(words.at(-1)!) &&
    !isGoverningBodyName(words.slice(0, -1).join(" "))
  )
    words.pop();
  const last = words.at(-1);
  if (last && last.length > 3 && last.endsWith("s") && !last.endsWith("ss"))
    words[words.length - 1] = last.slice(0, -1);
  return words.join(" ");
}

const max = (a: string | null, b: string | null) => (a === null ? b : b === null || a > b ? a : b);
const min = (a: string | null, b: string | null) => (a === null ? b : b === null || a < b ? a : b);

/** YYYY-MM-DD this many days before `today` (YYYY-MM-DD). */
export function daysBefore(today: string, n: number): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export interface MeetingsSummary {
  bodies: MeetingBody[];
  sources: MeetingSourceSummary[];
  quiet: QuietBody[];
  upcoming: UpcomingSummary;
}

/**
 * Groups by board, summarizes each source and finds quiet boards. `today` is YYYY-MM-DD;
 * `isGoverning` says whether a board name is the government's own council or board.
 */
export function summarizeMeetings(
  groups: readonly MeetingGroupRow[],
  sources: readonly SummarySourceRow[],
  today: string,
  isGoverning: (name: string) => boolean = () => false,
  next?: { date: string; body: string } | null,
): MeetingsSummary {
  const cutoff = daysBefore(today, QUIET_DAYS);

  // Boards, merged across sources by key; the name is the one with the most meetings.
  const byKey = new Map<
    string,
    MeetingBody & { names: Map<string, number>; bySource: Map<number, string | null> }
  >();
  for (const g of groups) {
    const key = meetingBodyKey(g.body);
    let b = byKey.get(key);
    if (!b) {
      b = {
        name: g.body,
        held: 0,
        first: null,
        last: null,
        upcoming: 0,
        next: null,
        platforms: [],
        governing: false,
        names: new Map(),
        bySource: new Map(),
      };
      byKey.set(key, b);
    }
    b.held += g.held;
    b.upcoming += g.upcoming;
    b.first = min(b.first, g.first_held);
    b.last = max(b.last, g.last_held);
    b.next = min(b.next, g.next);
    if (!b.platforms.includes(g.platform)) b.platforms.push(g.platform);
    b.names.set(g.body, (b.names.get(g.body) ?? 0) + g.n);
    b.bySource.set(g.source_id, max(b.bySource.get(g.source_id) ?? null, g.last_held));
  }
  const merged = [...byKey.values()].map((b) => {
    b.name = [...b.names.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]![0];
    b.governing = isGoverning(b.name);
    return b;
  });
  // Most meetings first, except that the busiest governing board (the council) leads; a
  // one-off "City Council Workshop" keeps its place by count.
  merged.sort((a, b) => b.held - a.held || b.upcoming - a.upcoming || (a.name < b.name ? -1 : 1));
  const lead = merged.findIndex((b) => b.governing);
  if (lead > 0) merged.unshift(...merged.splice(lead, 1));

  // Is anything current? Quiet only means something when another board or source is not.
  const lastOf = (b: { last: string | null }) => b.last ?? "";
  const current = merged.some((b) => lastOf(b) >= cutoff);

  const quiet: QuietBody[] = current
    ? merged
        .filter((b) => b.held >= QUIET_MIN_MEETINGS && b.last !== null && b.last < cutoff)
        .sort(
          (a, b) => Number(b.governing) - Number(a.governing) || (lastOf(a) < lastOf(b) ? 1 : -1),
        )
        .slice(0, QUIET_MAX)
        .map((b) => ({ name: b.name, last: b.last!, governing: b.governing }))
    : [];

  // Sources.
  const sourceLast = new Map<number, string | null>();
  const sourceHeld = new Map<number, number>();
  for (const g of groups) {
    sourceLast.set(g.source_id, max(sourceLast.get(g.source_id) ?? null, g.last_held));
    sourceHeld.set(g.source_id, (sourceHeld.get(g.source_id) ?? 0) + g.n);
  }
  const anySourceCurrent = [...sourceLast.values()].some((d) => d !== null && d >= cutoff);
  const out: MeetingSourceSummary[] = sources.map((s) => {
    const last = sourceLast.get(s.id) ?? null;
    const stale: { name: string; last: string }[] = [];
    for (const b of merged) {
      const here = b.bySource.get(s.id);
      if (here === undefined || here === null || here >= cutoff) continue;
      const elsewhere = [...b.bySource.entries()].some(
        ([sid, d]) => sid !== s.id && d !== null && d >= cutoff,
      );
      if (elsewhere) stale.push({ name: b.name, last: here });
    }
    return {
      platform: s.platform,
      platform_name: PLATFORM_NAMES[s.platform] ?? s.platform,
      host: hostOf(s.portal_url),
      portal_url: s.portal_url,
      held: sourceHeld.get(s.id) ?? 0,
      read_at: s.last_fetched_at ? s.last_fetched_at.slice(0, 10) : null,
      last,
      quiet_since: anySourceCurrent && last !== null && last < cutoff ? last : null,
      stale_bodies: stale.sort((a, b) => Number(isGoverning(b.name)) - Number(isGoverning(a.name))),
    };
  });

  const upcoming = merged.reduce((n, b) => n + b.upcoming, 0);
  return {
    bodies: merged.map(
      ({ name, held, first, last, upcoming: u, next: nx, platforms, governing }) => ({
        name,
        held,
        first,
        last,
        upcoming: u,
        next: nx,
        platforms,
        governing,
      }),
    ),
    sources: out,
    quiet,
    upcoming: {
      count: upcoming,
      next_date: next?.date ?? null,
      next_body: next?.body ?? null,
    },
  };
}
