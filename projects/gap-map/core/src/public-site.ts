/**
 * The public read model behind the site (Desk ruling odw-public-site-2026-12-14): fuzzy search over
 * governments, one government's page as normalized sections (each with its source and date, or what
 * was checked when it is empty), and the single-government export (one CSV per section plus JSON,
 * zipped). Read-only: it never writes a table.
 *
 * Privacy: officials are shown by name in their office (officials-public.ts), and no email address
 * appears anywhere. A fresh code path reads only the columns named here.
 * @module
 */
import { START_TIME_NOTE, startTimeSql } from "./meeting-time.js";
import { HUD_YEAR } from "./hud-allocations.js";
import { websiteCheckText } from "./website-check.js";
import { buildZip, type ZipEntry } from "./zip.js";
import { STATE_NAMES } from "./website-assess.js";
import { displayName } from "./display-name.js";
import { numberStatements, readNumbers, type NumberPlace, type NumbersBlock } from "./numbers.js";
import {
  day,
  rowsOf,
  section,
  stateName,
  type BundledFiles,
  type Row,
  type Cell,
  type OwnSiteMeetings,
  type Section,
  type SectionId,
} from "./profile-section.js";
import type { VendorCategory } from "./vendors.js";
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import { UNOPENED_NOTE, openedBeforeSql, unopenedSql } from "./essentials-link-evidence.js";
import { isGoverningBodyName } from "./governing-body-names.js";
import { CALENDAR_ENTRY_KINDS, calendarEntryKind, quorumNoticeSql } from "./meeting-notices.js";
import { screenMeetingName } from "./name-screen.js";
import { MEETING_FUTURE_DAYS, withPublishDecisions } from "./meetings-links.js";
import { governmentPageExtractions } from "./meetings-page.js";
import { shapeMeetingPageRows } from "./release-v1.js";
import { publicTextSql } from "./public-title.js";
import {
  GOVERNMENT_OFFICIALS_SQL,
  officialRows,
  officialSources,
  YOUTH_NOT_NAMED_SQL,
  youthNotNamedNote,
  type StoredOfficial,
} from "./officials-public.js";
import { clientOpenSql } from "./client-refusals.js";
import { MEETINGS_LOAD_FLOW } from "./meetings.js";
import { placeMeetingPlatform, type PlacePlatform } from "./meeting-platforms.js";
import {
  PLATFORM_NAMES,
  meetingBodyKey,
  summarizeMeetings,
  type MeetingGroupRow,
  type SummarySourceRow,
} from "./meetings-summary.js";

export {
  FINANCE_NOT_LISTED_NOTE,
  employmentEstimated,
  noBridges,
  noOpioidPayments,
} from "./numbers.js";
export {
  SECTION_HOLDING,
  SECTION_IDS,
  SECTION_NOT_FROM,
  stateName,
  type BundledFiles,
  type Cell,
  type Holding,
  type MeetingBody,
  type MeetingSourceSummary,
  type QuietBody,
  type Row,
  type Section,
  type SectionId,
  type UpcomingSummary,
} from "./profile-section.js";

// ── Limits ────────────────────────────────────────────────────────────────────────────────────

/** Search needs at least this many characters (after folding), and returns at most the cap. */
export const SEARCH_MIN_CHARS = 3;
export const SEARCH_MAX_CHARS = 60;
export const SEARCH_LIMIT = 20;
/** Candidate rows SQL hands to the in-memory ranker. */
export const SEARCH_CANDIDATES = 300;
/** Trigrams of the query used to pull candidates (typo tolerance: one surviving trigram is enough). */
export const SEARCH_MAX_TRIGRAMS = 8;
/** The government page shows this many meetings and links to the rest. */
export const MEETINGS_SHOWN = 5;
/**
 * Of those, at most this many upcoming ones, after the most recent past ones: a platform that
 * schedules a year ahead (Rockport's CivicClerk, Planning and Zoning through 2027-12) must not
 * fill the list with placeholders.
 */
export const MEETINGS_UPCOMING_SHOWN = 2;
/**
 * Whether a board name is the government's own council or board, so its silence is warned about
 * first: the meetings lane's governing-body name registry (governing-body-names.ts).
 */
export const isGoverningMeetingBody = (name: string): boolean => isGoverningBodyName(name);

/**
 * "Upcoming" on the town page counts meetings in this many days only (chief's ruling 2026-12-20):
 * platforms post a year of placeholder dates, and Rockport must not read "82 scheduled".
 */
export const UPCOMING_WINDOW_DAYS = 60;
const upcomingUntil = (today: string): string =>
  new Date(Date.parse(`${today}T00:00:00Z`) + UPCOMING_WINDOW_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** Meeting sources and (source, board) groups the profile reads at most. */
export const MEETING_SOURCES_MAX = 10;
export const MEETING_GROUPS_MAX = 300;
/** The export carries at most this many meetings, newest first. */
export const EXPORT_MEETINGS_MAX = 2000;

// ── Search ────────────────────────────────────────────────────────────────────────────────────

export interface SearchResult {
  id: string;
  name: string;
  label: string;
  state: string;
  gov_type: string;
  population: number | null;
  /** True when the directory has no website for it (still listed: the ruling). */
  no_website: boolean;
}

/** Lower-case letters and digits with single spaces: the form names are compared in. */
export function foldName(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const TYPE_WORDS = new Set([
  "city",
  "town",
  "village",
  "borough",
  "county",
  "parish",
  "township",
  "charter",
  "municipality",
  "of",
]);

/** Abbreviations the Census and users spell both ways: "St. Paul" and "Saint Paul". */
const ABBREVIATIONS: Readonly<Record<string, string>> = { st: "saint", mt: "mount", ft: "fort" };

/** The name without its type words: "City of Daphne", "DAPHNE CITY" and "Daphne city" give "daphne". */
export function coreName(name: string): string {
  const all = foldName(name)
    .split(" ")
    .map((w) => ABBREVIATIONS[w] ?? w);
  const words = all.filter((w) => !TYPE_WORDS.has(w));
  return (words.length ? words : all).join(" ");
}

export function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(up + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/** Distinct 3-letter windows of the query, spread across it, at most SEARCH_MAX_TRIGRAMS. */
export function queryTrigrams(folded: string): string[] {
  const all = new Set<string>();
  for (let i = 0; i + 3 <= folded.length; i++) {
    const t = folded.slice(i, i + 3);
    if (!t.includes(" ")) all.add(t);
  }
  const list = [...all];
  if (list.length <= SEARCH_MAX_TRIGRAMS) return list;
  const step = list.length / SEARCH_MAX_TRIGRAMS;
  return Array.from({ length: SEARCH_MAX_TRIGRAMS }, (_, i) => list[Math.floor(i * step)]!);
}

/**
 * Lower is better; null = not a match. Substring beats prefix beats a near spelling. Both sides are
 * compared without type words ("Pinellas County" finds "COUNTY OF PINELLAS") and with St/Saint,
 * Mt/Mount, Ft/Fort folded.
 */
export function matchScore(query: string, name: string): number | null {
  const q = coreName(query);
  const core = coreName(name);
  if (!q) return null;
  if (core === q) return 0;
  if (core.startsWith(q)) return 1;
  if (core.split(" ").some((w) => w.startsWith(q))) return 2;
  if (core.includes(q)) return 3;
  const budget = Math.max(1, Math.floor(q.length / 4));
  let best = levenshtein(q, core);
  for (const w of core.split(" ")) {
    best = Math.min(best, levenshtein(q, w), levenshtein(q, w.slice(0, q.length)));
  }
  return best <= budget ? 4 + best : null;
}

export { displayName };

interface SearchRow {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
  website_status: string | null;
}

/** Below this many ranked matches from the index, the typo-tolerant scan runs too. */
export const SEARCH_FALLBACK_BELOW = 5;

const STATE_CODES = new Map(Object.keys(STATE_NAMES).map((c) => [c.toLowerCase(), c] as const));
const STATE_BY_NAME = new Map(Object.entries(STATE_NAMES).map(([c, n]) => [n, c] as const));
/** Words an index query leaves out: type words and the abbreviation pairs (ranking checks those). */
const SKIP_IN_INDEX = new Set([
  ...TYPE_WORDS,
  ...Object.keys(ABBREVIATIONS),
  ...Object.values(ABBREVIATIONS),
]);

export interface ParsedQuery {
  /** The name words, folded, without a trailing state ("dayton oh" → ["dayton"]). */
  words: string[];
  /** A trailing USPS code or state name, when other words remain. */
  state: string | null;
}

/** Splits "dayton oh" or "springfield new york" into name words and a state. */
export function parseQuery(folded: string): ParsedQuery {
  const words = folded.split(" ").filter(Boolean);
  for (const n of [3, 2, 1]) {
    if (words.length <= n) continue;
    const tail = words.slice(-n).join(" ");
    const code =
      n === 1 ? (STATE_CODES.get(tail) ?? STATE_BY_NAME.get(tail)) : STATE_BY_NAME.get(tail);
    if (code) return { words: words.slice(0, -n), state: code };
  }
  return { words, state: null };
}

/** Most name words one search looks up (each is one indexed prefix range). */
export const SEARCH_MAX_WORDS = 4;

/** The query words the name index is asked about: no type words or abbreviation pairs, ≤ 4. */
export function indexWords(words: readonly string[]): string[] {
  return words
    .filter((w) => !SKIP_IN_INDEX.has(w) && /^[a-z0-9]+$/.test(w))
    .slice(0, SEARCH_MAX_WORDS);
}

const SEARCH_SELECT = `g.id, g.name, g.gov_type, g.state, g.population, w.status website_status`;

/**
 * Candidates from the name-token table (migration 0032): governments having, for every query word,
 * a name word starting with it. Each word is a range on the primary key (token >= w AND token <
 * w || '{', '{' sorting just after 'z'). [] when the table does not exist yet.
 */
async function indexCandidates(
  db: D1Database,
  words: readonly string[],
  state: string | null,
): Promise<SearchRow[]> {
  const ranges = words
    .map(
      (_, i) => `g.id IN (SELECT government_id FROM government_name_tokens
                             WHERE token >= ?${2 * i + 1} AND token < ?${2 * i + 2})`,
    )
    .join(" AND ");
  const stateParam = 2 * words.length + 1;
  try {
    const { results } = await db
      .prepare(
        `SELECT ${SEARCH_SELECT}
         FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id
         WHERE g.is_active = 1 AND (?${stateParam} IS NULL OR g.state = ?${stateParam}) AND ${ranges}
         ORDER BY g.population DESC, g.id LIMIT ${SEARCH_CANDIDATES}`,
      )
      .bind(...words.flatMap((w) => [w, `${w}{`]), state)
      .all<SearchRow>();
    return results;
  } catch {
    return []; // migration 0032 not applied here: the scan below answers
  }
}

/** The typo-tolerant path: one scan, one LIKE per 3-letter window of the query (≥ 1 must hit). */
async function scanCandidates(
  db: D1Database,
  folded: string,
  state: string | null,
): Promise<SearchRow[]> {
  const grams = queryTrigrams(folded);
  if (!grams.length) return [];
  const hits = grams.map((_, i) => `(LOWER(g.name) LIKE ?${i + 1})`).join(" + ");
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT ${SEARCH_SELECT}, (${hits}) hits
         FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id
         WHERE g.is_active = 1 AND (?${grams.length + 1} IS NULL OR g.state = ?${grams.length + 1}))
       WHERE hits > 0
       ORDER BY hits DESC, population DESC, id
       LIMIT ${SEARCH_CANDIDATES}`,
    )
    .bind(...grams.map((t) => `%${t}%`), state)
    .all<SearchRow>();
  return results;
}

function rank(query: string, rows: SearchRow[]): SearchRow[] {
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.id) && seen.add(r.id))
    .map((r) => ({ r, s: matchScore(query, r.name) }))
    .filter((x): x is { r: SearchRow; s: number } => x.s !== null)
    .sort(
      (a, b) =>
        a.s - b.s || (b.r.population ?? 0) - (a.r.population ?? 0) || (a.r.id < b.r.id ? -1 : 1),
    )
    .map((x) => x.r);
}

async function find(db: D1Database, folded: string, p: ParsedQuery): Promise<SearchRow[]> {
  const nameQuery = p.words.join(" ");
  const words = indexWords(p.words);
  let ranked = words.length ? rank(nameQuery, await indexCandidates(db, words, p.state)) : [];
  if (ranked.length < SEARCH_FALLBACK_BELOW) {
    const scanned = await scanCandidates(db, p.state ? nameQuery : folded, p.state);
    ranked = rank(nameQuery, [...ranked, ...scanned]);
  }
  return ranked;
}

/**
 * Fuzzy name search (optionally ending in a state: "dayton oh", "springfield new york"). The name-token
 * table (migration 0032) answers prefix and word searches; when it finds fewer than
 * SEARCH_FALLBACK_BELOW matches, or does not exist, one scan with 3-letter windows adds
 * typo-tolerant candidates. An in-memory ranker orders them (matchScore).
 */
export async function searchGovernments(db: D1Database, rawQuery: string): Promise<SearchResult[]> {
  const folded = foldName(rawQuery.slice(0, SEARCH_MAX_CHARS));
  if (folded.replace(/ /g, "").length < SEARCH_MIN_CHARS) return [];
  const parsed = parseQuery(folded);
  let rows = parsed.words.length ? await find(db, folded, parsed) : [];
  // "Dayton, IN" with no Dayton in Indiana: show the other Daytons rather than nothing.
  if (!rows.length && parsed.state)
    rows = await find(db, folded, { words: parsed.words, state: null });
  return rows.slice(0, SEARCH_LIMIT).map((r) => ({
    id: r.id,
    name: displayName(r.name),
    label: `${displayName(r.name)}, ${stateName(r.state)}`,
    state: r.state,
    gov_type: r.gov_type,
    population: r.population,
    no_website: r.website_status !== "found",
  }));
}

// ── Government page ───────────────────────────────────────────────────────────────────────────

/** One row of the "What we have, and from where" block. */
export interface Topic {
  id: string;
  label: string;
  status: "read" | "linked" | "not_found";
  /** A few words after the status ("2 sources", "federal data"), or null. */
  detail: string | null;
  /** The section on the page that holds it. */
  section: SectionId;
}

export interface GovernmentProfile {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  state_name: string;
  county_name: string | null;
  population: number | null;
  population_source: string;
  population_source_date: string | null;
  /** "What we have, and from where": one row per topic, derived from the sections. */
  topics: Topic[];
  /** Where its meetings are posted, when that is a platform we do not read; else null. */
  meetings_platform: PlacePlatform | null;
  sections: Section[];
  /** The "The numbers" block: one card per dataset we hold, and why the others are missing. */
  numbers: NumbersBlock;
}

/** Labels for the seven civic essentials; keyed by the vendor categories so a new one fails to compile. */
export const CATEGORY_LABELS: Record<VendorCategory, string> = {
  meetings: "Meetings",
  budget_finance: "Budget",
  ordinances_code: "Ordinances",
  elections: "Elections",
  permits_licensing: "Permits",
  public_records: "Public records",
  notices_news: "Notices",
};

const SOURCE_LABEL: Record<string, string> = {
  census_gus: "Census of Governments",
};

/**
 * The publication gate of release-v1 (MEETING_GATE_SQL), for source alias `s` and details alias
 * `d`: not withdrawn, not another government's shared portal, on the website layer 1 still stands
 * behind, from a location layer 2 still confirms.
 */
const meetingGate = (s: string, d: string) => `${s}.status <> 'shared' AND ${d}.withdrawn_at IS NULL
    AND EXISTS (SELECT 1 FROM government_websites gw
                WHERE gw.government_id = ${s}.government_id AND gw.status = 'found'
                  AND gw.candidate_id = ${s}.website_candidate_id)
    AND EXISTS (SELECT 1 FROM essential_locations el
                WHERE el.id = ${s}.essential_location_id AND el.verdict = 'confirmed')`;

/**
 * The kind of session a title names beyond its board: a board can hold a work session and its
 * regular meeting on one day, and AgendaCenter gives no time to tell them apart. Empty when the title
 * names none, names a regular meeting, or the board's own name already says it.
 */
const sessionKindSql = (m: string): string => {
  const title = (like: string) => `${m}.title LIKE '%${like}%'`;
  const board = (like: string) => `COALESCE(${m}.body, '') NOT LIKE '%${like}%'`;
  return `CASE WHEN ${m}.title IS NULL OR ${title("regular")} THEN ''
      WHEN (${["work session", "worksession", "workshop", "study session"].map(title).join(" OR ")})
        AND ${board("work%s")} AND ${board("study session")} THEN 'work'
      WHEN (${title("special%meeting")} OR ${title("special%session")}) AND ${board("special")} THEN 'special'
      WHEN (${title("subcommittee")} OR ${title("sub-committee")}) AND ${board("sub%committee")} THEN 'sub'
      WHEN ${title("committee of the whole")} AND ${board("whole")} THEN 'whole'
      ELSE '' END`;
};

/**
 * Whether `b` lists the same meeting as `a` (same government, date and board name already): never
 * when both give a time and the times differ. Two sites of one government are read as listing the
 * same meeting. Within one site, entries with times are one meeting when the titles agree and they do
 * not have an agenda each ("Legislative Council" lists seven committees at 19:00); without times, when
 * they name the same kind of session. What stays folded: a meeting listed twice, a calendar entry
 * beside the one with the agenda, and AgendaCenter's documents of one meeting (an agenda, its packet).
 */
const sameMeetingSql = (a: string, b: string): string => `
  (${a}.meeting_time IS NULL OR ${b}.meeting_time IS NULL OR ${a}.meeting_time = ${b}.meeting_time)
  AND (${a}.meeting_source_id <> ${b}.meeting_source_id
    OR CASE WHEN ${a}.meeting_time IS NOT NULL AND ${b}.meeting_time IS NOT NULL
        THEN lower(trim(COALESCE(${a}.title, ''))) = lower(trim(COALESCE(${b}.title, '')))
          AND COALESCE(${a}.agenda_url = ${b}.agenda_url, 1)
        ELSE ${sessionKindSql(a)} = ${sessionKindSql(b)} END)`;

/**
 * Which entry of one meeting is shown, lowest first: one with a time (so an entry without one never
 * hides two sessions), then with an agenda, then one site's before another's, then with minutes.
 */
const listingRankSql = (m: string): string =>
  `(${m}.meeting_time IS NULL, ${m}.agenda_url IS NULL, ${m}.meeting_source_id, ${m}.minutes_url IS NULL, ${m}.id)`;

/**
 * The meetings shown or exported: published ones only, none cancelled or dated far ahead, one row
 * per meeting (sameMeetingSql; the dedupe looks only at rows that would also be shown, so a
 * cancelled or withdrawn twin never hides the live meeting).
 */
const MEETINGS_FROM = `FROM meetings m
  JOIN meeting_sources s ON s.id = m.meeting_source_id
  LEFT JOIN meeting_details d ON d.meeting_id = m.id
  WHERE m.government_id = ?1 AND m.cancelled = 0 AND ${meetingGate("s", "d")}
    AND NOT ${quorumNoticeSql("m")}
    AND m.meeting_date <= date('now', '+${MEETING_FUTURE_DAYS} days')
    AND NOT EXISTS (SELECT 1 FROM meetings m2
                JOIN meeting_sources s2 ON s2.id = m2.meeting_source_id
                LEFT JOIN meeting_details d2 ON d2.meeting_id = m2.id
                WHERE m2.government_id = m.government_id AND m2.meeting_date = m.meeting_date
                  AND m2.id <> m.id
                  AND COALESCE(m2.body, m2.title, '') = COALESCE(m.body, m.title, '')
                  AND m2.cancelled = 0
                  AND ${sameMeetingSql("m", "m2")}
                  AND ${listingRankSql("m2")} < ${listingRankSql("m")}
                  AND ${meetingGate("s2", "d2")}
                  AND NOT ${quorumNoticeSql("m2")})`;

/**
 * The meeting sites named on a government's page: those we read, and those that no longer answer us
 * whose meetings are still shown. `read_at` is the last read that worked (`last_fetched_at` is the
 * last try); `paused` is 1 while a refusal keeps every reader away (client-refusals.ts).
 */
const meetingSourcesSql = (now: Date) => `SELECT s.id, s.portal_url, s.platform,
    CASE WHEN s.last_outcome = 'loaded' THEN s.last_fetched_at ELSE
      (SELECT MAX(f.ran_at) FROM flow_runs f WHERE f.flow = '${MEETINGS_LOAD_FLOW}'
         AND f.subject_id = 'meeting_source:' || s.id AND f.status = 'loaded') END read_at,
    NOT ${clientOpenSql("s", now)} paused
  FROM meeting_sources s
  WHERE s.government_id = ?1
    AND (s.status = 'active' OR (s.status = 'failing' AND EXISTS (
      SELECT 1 FROM meetings m WHERE m.government_id = s.government_id AND m.meeting_source_id = s.id)))
    AND EXISTS (SELECT 1 FROM government_websites gw
                WHERE gw.government_id = s.government_id AND gw.status = 'found'
                  AND gw.candidate_id = s.website_candidate_id)
    AND EXISTS (SELECT 1 FROM essential_locations el
                WHERE el.id = s.essential_location_id AND el.verdict = 'confirmed')
  ORDER BY s.status <> 'active', s.id LIMIT ${MEETING_SOURCES_MAX}`;

const BODY_SQL = publicTextSql("meeting", "m", "body");
const TITLE_SQL = publicTextSql("meeting", "m", "title");
const MEETING_COLUMNS = `m.meeting_date date, COALESCE(${BODY_SQL}, ${TITLE_SQL}) AS body, ${TITLE_SQL} AS title,
  m.agenda_url, m.minutes_url, m.video_url, m.detail_url, m.platform, ${startTimeSql("m")} time`;

/** Rows ahead looked through for the next meeting, past closed days and events. */
const NEXT_MEETING_ROWS = 10;

/** A meeting's body on the page, which always prints one. */
const shownBody = (body: string | null): string => screenMeetingName(body) ?? "Meeting";

/** A meeting's body and title as shown (screen-mode.ts), and its label when it is no meeting. */
function screenMeetingRow<R extends Row>(r: R): R {
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const out: Row = { ...r };
  if ("body" in r) out["body"] = shownBody(text(r["body"]));
  if ("title" in r) out["title"] = screenMeetingName(text(r["title"]));
  out["entry"] = calendarEntryKind({
    body: text(r["body"]),
    title: text(r["title"]),
    agenda_url: text(r["agenda_url"]),
    minutes_url: text(r["minutes_url"]),
  });
  return out as R;
}

/** A government's newest own-website rows looked at, and how many are put to the gate at a time. */
const OWN_SITE_ROWS = 500;
const OWN_SITE_STEP = 40;
/** Steps of past rows put to the gate before giving up: a page may list years of dead links. */
const OWN_SITE_STEPS = 3;

/**
 * The latest meetings a government lists on its own website that are public: the public file's own
 * gate and labels (shapeMeetingPageRows), past ones first, then the next upcoming ones, as
 * shownMeetings orders them. Null when none is found public among the newest.
 */
export async function ownSiteMeetings(
  db: D1Database,
  id: string,
  now: Date,
): Promise<OwnSiteMeetings | null> {
  const today = now.toISOString().slice(0, 10);
  const far = new Date(now.getTime() + MEETING_FUTURE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const all = await governmentPageExtractions(db, id, far, OWN_SITE_ROWS);
  if (all.length === 0) return null;
  const readAt = new Map(all.map((r) => [r.id, day(r.read_at)]));
  const isPublic = async (rows: typeof all) =>
    rows.length ? shapeMeetingPageRows(await withPublishDecisions(db, rows, now), id, all) : [];
  const past = all.filter((r) => r.meeting_date <= today);
  const ahead = all
    .filter((r) => r.meeting_date > today && r.meeting_date <= upcomingUntil(today))
    .reverse()
    .slice(0, OWN_SITE_STEP);
  const next = await isPublic(ahead);
  const held: Row[] = [];
  for (let i = 0; i < OWN_SITE_STEPS && held.length < MEETINGS_SHOWN; i++)
    held.push(...(await isPublic(past.slice(i * OWN_SITE_STEP, (i + 1) * OWN_SITE_STEP))));
  const shown = shownMeetings(
    [...held.map((r) => ({ r, upcoming: 0 })), ...next.map((r) => ({ r, upcoming: 1 }))].map(
      ({ r, upcoming }) => ({ ...r, date: r["meeting_date"] ?? null, upcoming }),
    ),
  );
  if (shown.length === 0) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const pages = new Map(
    shown.map((r) => [String(r["page_url"]), readAt.get(Number(r["extraction_id"])) ?? null]),
  );
  return {
    pages: [...pages].map(([url, read_at]) => ({ url, read_at })),
    meetings: shown.map((r) => ({
      date: String(r["date"]),
      agenda_url: text(r["agenda_url"]),
      minutes_url: text(r["minutes_url"]),
      video_url: text(r["video_url"]),
      upcoming: String(r["date"]) > today,
      reading: String(r["reading"]),
      links_checked_on: String(r["links_checked_on"]),
    })),
  };
}

/**
 * The meetings the government page lists: the most recent past ones first (newest first), then
 * at most MEETINGS_UPCOMING_SHOWN upcoming ones (soonest first), MEETINGS_SHOWN in all. `rows`
 * carry `upcoming` (1 for a date after today), which is dropped.
 */
export function shownMeetings(rows: readonly (Row & { upcoming: number })[]): Row[] {
  const date = (r: Row) => String(r["date"] ?? "");
  const next = rows
    .filter((r) => r.upcoming === 1)
    .sort((a, b) => date(a).localeCompare(date(b)))
    .slice(0, MEETINGS_UPCOMING_SHOWN);
  const past = rows
    .filter((r) => r.upcoming !== 1)
    .sort((a, b) => date(b).localeCompare(date(a)))
    .slice(0, MEETINGS_SHOWN - next.length);
  return [...past, ...next].map(({ upcoming: _upcoming, ...r }) => r);
}

/**
 * Published meetings per (source, board name), split at today (?2); `upcoming` counts only those
 * up to ?3 (today + UPCOMING_WINDOW_DAYS), so a year of placeholders is not "scheduled". The
 * town page's board list and
 * source lines, and the meetings page's source lines, read every meeting through this one query.
 */
const MEETING_GROUPS_SQL = `SELECT s.id source_id, s.platform, COALESCE(${BODY_SQL}, ${TITLE_SQL}, 'Meeting') AS body,
         COUNT(*) n, SUM(m.meeting_date <= ?2) held,
         MIN(CASE WHEN m.meeting_date <= ?2 THEN m.meeting_date END) first_held,
         MAX(CASE WHEN m.meeting_date <= ?2 THEN m.meeting_date END) last_held,
         SUM(m.meeting_date > ?2 AND m.meeting_date <= ?3) upcoming,
         MIN(CASE WHEN m.meeting_date > ?2 THEN m.meeting_date END) next
  ${MEETINGS_FROM}
  GROUP BY s.id, COALESCE(${BODY_SQL}, ${TITLE_SQL}, 'Meeting')
  ORDER BY n DESC LIMIT ${MEETING_GROUPS_MAX}`;

/** Latest-snapshot pick: the highest data year, then the newest snapshot. */
export async function governmentProfile(
  db: D1Database,
  id: string,
  now: Date = new Date(),
  files: BundledFiles = {},
): Promise<GovernmentProfile | null> {
  const today = now.toISOString().slice(0, 10);
  const gov = await db
    .prepare(
      `SELECT g.id, g.name, g.gov_type, g.state, g.county_name, g.population, g.is_active,
              sn.source pop_source, sn.fetched_at pop_date,
              w.status website_status, w.website_url, w.candidate_id, w.checked_at
       FROM governments g
       JOIN source_snapshots sn ON sn.id = g.snapshot_id
       LEFT JOIN government_websites w ON w.government_id = g.id
       WHERE g.id = ?1`,
    )
    .bind(id)
    .first<{
      id: string;
      name: string;
      gov_type: string;
      state: string;
      county_name: string | null;
      population: number | null;
      is_active: number;
      pop_source: string;
      pop_date: string | null;
      website_status: string | null;
      website_url: string | null;
      candidate_id: number | null;
      checked_at: string | null;
    }>();
  if (!gov || gov.is_active !== 1) return null;
  const found = gov.website_status === "found" && gov.candidate_id !== null;
  const place: NumberPlace = {
    id: gov.id,
    name: displayName(gov.name),
    gov_type: gov.gov_type,
    state: gov.state,
  };

  const [
    cand,
    absences,
    essentials,
    mCount,
    mRows,
    mAll,
    officials,
    youthNotNamed,
    mGroups,
    mNext,
    ...numberResults
  ] = await db.batch([
    db
      .prepare(
        `SELECT url, final_url, source, verified_at, http_status, reasons FROM website_candidates
           WHERE id = ?1 AND government_id = ?2`,
      )
      .bind(gov.candidate_id ?? -1, id),
    db
      .prepare(
        `SELECT publisher, source, note, found_at FROM website_absences
           WHERE government_id = ?1 ORDER BY found_at DESC, publisher`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT ge.category, el.url, el.verified_at, el.found_at,
                CASE WHEN ${unopenedSql("el")} THEN COALESCE(ec.crawled_at, el.found_at) END AS linked_at,
                CASE WHEN ${unopenedSql("el")} THEN ${openedBeforeSql("el")} END AS opened_at
           FROM government_essentials ge
           JOIN government_websites w ON w.government_id = ge.government_id
                                     AND w.candidate_id = ge.website_candidate_id
           JOIN essential_locations el ON el.id = ge.location_id
           LEFT JOIN essential_crawls ec ON ec.id = el.crawl_id
           WHERE ge.government_id = ?1 AND ge.status = 'found'`,
      )
      .bind(id),
    db.prepare(`SELECT COUNT(*) n ${MEETINGS_FROM}`).bind(id),
    db
      .prepare(
        `SELECT * FROM (SELECT ${MEETING_COLUMNS}, 0 upcoming ${MEETINGS_FROM}
             AND m.meeting_date <= date('now')
             ORDER BY m.meeting_date DESC, m.meeting_time DESC, m.id DESC LIMIT ${MEETINGS_SHOWN})
           UNION ALL
           SELECT * FROM (SELECT ${MEETING_COLUMNS}, 1 upcoming ${MEETINGS_FROM}
             AND m.meeting_date > date('now')
             ORDER BY m.meeting_date ASC, m.id ASC LIMIT ${MEETINGS_UPCOMING_SHOWN})`,
      )
      .bind(id),
    db.prepare(meetingSourcesSql(now)).bind(id),
    db.prepare(GOVERNMENT_OFFICIALS_SQL).bind(id),
    db.prepare(YOUTH_NOT_NAMED_SQL).bind(id),
    db.prepare(MEETING_GROUPS_SQL).bind(id, today, upcomingUntil(today)),
    db
      .prepare(
        `SELECT ${MEETING_COLUMNS} ${MEETINGS_FROM}
             AND m.meeting_date > ?2 ORDER BY m.meeting_date, m.id LIMIT ${NEXT_MEETING_ROWS}`,
      )
      .bind(id, today),
    ...numberStatements(db, place),
  ]);

  const sections: Section[] = [];

  // Website
  const c = rowsOf<{
    url: string;
    final_url: string | null;
    source: string;
    verified_at: string | null;
    http_status: number | null;
    reasons: string | null;
  }>(cand)[0];
  if (found && gov.website_url) {
    const how = c ? websiteCheckText(c) : null;
    sections.push(
      section(
        "website",
        "Website",
        c ? `Website candidate from ${c.source}` : "Website record of this directory",
        day(c?.verified_at ?? gov.checked_at),
        [
          {
            url: gov.website_url,
            found_by: c?.source ?? null,
            http_status: c?.http_status ?? null,
            verified: day(c?.verified_at ?? gov.checked_at),
            check: how?.sentence ?? null,
            check_short: how?.short ?? null,
          },
        ],
        "",
      ),
    );
  } else {
    const abs = rowsOf<{
      publisher: string;
      source: string;
      note: string | null;
      found_at: string;
    }>(absences);
    const checkedList = abs.length
      ? `No official website found. Checked by: ${abs.map((a) => a.publisher).join(", ")}.`
      : "No official website recorded yet; the directory has not confirmed one.";
    sections.push(
      section(
        "website",
        "Website",
        "Website records of this directory",
        day(abs[0]?.found_at ?? gov.checked_at),
        [],
        checkedList,
      ),
    );
  }

  // Site map
  const locs = new Map(
    rowsOf<{
      category: string;
      url: string;
      verified_at: string | null;
      found_at: string;
      /** For a page we did not open: when we read the government's page that links to it. */
      linked_at: string | null;
      /** Unless we had opened it before its vendor refused us: when. */
      opened_at: string | null;
    }>(essentials).map((l) => [l.category, l]),
  );
  if (found) {
    const rows = ESSENTIAL_CATEGORIES.map((cat): Row => {
      const l = locs.get(cat);
      return {
        category: CATEGORY_LABELS[cat],
        status: l ? "found" : "not_found",
        url: l?.url ?? null,
        date: day(l?.opened_at ?? l?.linked_at ?? l?.verified_at ?? l?.found_at),
        ...(l?.linked_at && !l.opened_at ? { note: UNOPENED_NOTE } : {}),
      };
    });
    const dates = rows
      .map((r) => r["date"])
      .filter((d): d is string => typeof d === "string")
      .sort();
    sections.push(
      section(
        "site_map",
        "Site map",
        "Crawl of the official site, then verified",
        dates.at(-1) ?? null,
        locs.size ? rows : [],
        "The official site was crawled; no page for any civic essential was found yet.",
      ),
    );
  } else {
    sections.push(
      section("site_map", "Site map", "Website record above", null, [], "No website to map."),
    );
  }

  // Meetings
  const total = rowsOf<{ n: number }>(mCount)[0];
  const meetingSources = rowsOf<SummarySourceRow>(mAll);
  const platform = meetingSources[0];
  const meetingRows = shownMeetings(rowsOf<Row & { upcoming: number }>(mRows)).map(
    screenMeetingRow,
  );
  // "Next:" names a meeting, so a day the offices are closed is passed over (it stays listed).
  const nextMeeting =
    rowsOf<Row & { date: string; body: string }>(mNext)
      .map(screenMeetingRow)
      .find((r) => r["entry"] === null) ?? null;
  const summary = summarizeMeetings(
    rowsOf<MeetingGroupRow>(mGroups).map((g) => ({ ...g, body: shownBody(g.body) })),
    meetingSources,
    today,
    isGoverningMeetingBody,
    nextMeeting,
  );
  const meetingsSection = section(
    "meetings",
    "Meetings",
    meetingSources.length
      ? `${[...new Set(meetingSources.map((x) => PLATFORM_NAMES[x.platform] ?? x.platform))].join(" and ")} meeting ${meetingSources.length > 1 ? "portals" : "portal"}`
      : "Meeting platforms",
    // The newest read of a site whose meetings are shown.
    summary.sources.reduce<string | null>(
      (d, x) => (x.held > 0 && (x.read_at ?? "") > (d ?? "") ? x.read_at : d),
      null,
    ),
    meetingRows,
    "No meetings on a platform we read (Legistar, CivicClerk, AgendaCenter, eScribe, Municode Meetings, iQM2).",
    {
      total: total?.n ?? 0,
      all_url: platform?.portal_url ?? null,
      ...summary,
      upcoming: { ...summary.upcoming, window_days: UPCOMING_WINDOW_DAYS },
      own_site: meetingRows.length ? null : await ownSiteMeetings(db, id, now),
    },
  );
  sections.push(meetingsSection);
  const hosted =
    meetingSources.length || meetingsSection.status !== "none" || meetingsSection.own_site
      ? null
      : await placeMeetingPlatform(db, id);

  // Officials: by name, in their office
  const o = officialRows(rowsOf<StoredOfficial>(officials), today);
  const youthNote = youthNotNamedNote(rowsOf<{ n: number }>(youthNotNamed)[0]?.n ?? 0);
  sections.push(
    section(
      "officials",
      "Officials",
      officialSources(o),
      o
        .map((r) => String(r["read"] ?? ""))
        .sort()
        .at(-1) || null,
      o,
      youthNote ?? "No office records read yet (Legistar office records, rosters).",
      { note: o.length ? youthNote : null },
    ),
  );

  // The number datasets: a section each, and a card on the page's "The numbers" block.
  const read = readNumbers(db, place, numberResults, files);
  sections.push(...read.sections);

  return {
    id: gov.id,
    name: place.name,
    topics: profileTopics(sections, found, hosted !== null),
    meetings_platform: hosted,
    gov_type: gov.gov_type,
    state: gov.state,
    state_name: stateName(gov.state),
    county_name: gov.county_name,
    population: gov.population,
    population_source: SOURCE_LABEL[gov.pop_source] ?? gov.pop_source,
    population_source_date: day(gov.pop_date),
    sections,
    numbers: read.numbers,
  };
}

/**
 * The federal, national and state datasets the "What we have" block groups in one row, in page
 * order. `state`: the state's own file, so the row does not call it federal.
 */
export const FEDERAL_TOPIC_PARTS: readonly { section: SectionId; word: string; state?: true }[] = [
  { section: "finance", word: "finance" },
  { section: "employment", word: "jobs" },
  { section: "building_permits", word: "housing permits" },
  { section: "bridges", word: "bridges" },
  { section: "federal_grants", word: "federal grants" },
  { section: "sewage_plants", word: "sewage plants" },
  { section: "drinking_water", word: "water" },
  { section: "opioid_payments", word: "opioid payments" },
  { section: "voter_turnout", word: "voting" },
  { section: "public_libraries", word: "libraries" },
  { section: "electric_utility", word: "electricity" },
  { section: "public_transit", word: "transit" },
  { section: "property_tax", word: "property tax", state: true },
  { section: "pensions", word: "local pensions", state: true },
  { section: "pension_investments", word: "pension investments" },
];

/**
 * "What we have, and from where": the civic essentials (Read when we copied records, Linked only
 * when we located the page, Not found yet otherwise) and the federal data, from the sections
 * already built, so the block can never claim more than the page shows.
 */
export function profileTopics(
  sections: readonly Section[],
  hasWebsite: boolean,
  meetingsHosted = false,
): Topic[] {
  const by = new Map(sections.map((x) => [x.id, x] as const));
  const siteMap = by.get("site_map");
  const located = new Set(
    (siteMap?.status === "data" ? siteMap.rows : [])
      .filter((r) => r["status"] === "found")
      .map((r) => r["category"]),
  );
  const meetings = by.get("meetings");
  const topics: Topic[] = ESSENTIAL_CATEGORIES.map((cat): Topic => {
    const label = CATEGORY_LABELS[cat];
    if (cat === "meetings" && meetings?.status === "data") {
      const n = meetings.sources?.filter((x) => x.held > 0).length ?? 0;
      return {
        id: cat,
        label,
        status: "read",
        detail: n > 1 ? `${n} sources` : null,
        section: "meetings",
      };
    }
    if (cat === "meetings" && meetings?.own_site)
      return { id: cat, label, status: "read", detail: "its own website", section: "meetings" };
    // On a platform we do not read: the meetings section links to it.
    if (cat === "meetings" && meetingsHosted)
      return { id: cat, label, status: "linked", detail: null, section: "meetings" };
    return {
      id: cat,
      label,
      status: hasWebsite && located.has(label) ? "linked" : "not_found",
      detail: null,
      section: "site_map",
    };
  });
  const federal = FEDERAL_TOPIC_PARTS.filter((p) => by.get(p.section)?.status === "data");
  const words = federal.map((p) => p.word).join(", ");
  topics.push({
    id: "federal",
    label: federal.length ? words.charAt(0).toUpperCase() + words.slice(1) : "Federal data",
    status: federal.length ? "read" : "not_found",
    detail: federal.length
      ? `${[...new Set(federal.map((p) => (p.state ? "state" : "federal")))].join(" and ")} data`
      : null,
    section: federal[0]?.section ?? "finance",
  });
  return topics;
}

// ── All meetings (/g/:id/meetings) ───────────────────────────────────────────────────────────

/** The all-meetings page lists this many upcoming meetings (the soonest) and counts the rest. */
export const UPCOMING_SHOWN = 5;

export interface MeetingsPage {
  id: string;
  name: string;
  gov_type: string;
  state_name: string;
  /** Published meetings in all (held and upcoming, within MEETING_FUTURE_DAYS). */
  total: number;
  /** True when the list stopped at EXPORT_MEETINGS_MAX (the export has the same cap). */
  truncated: boolean;
  upcoming: { shown: Row[]; more: number };
  /** Held meetings by board, newest first; boards with the most recent meeting first. */
  bodies: { name: string; count: number; meetings: Row[] }[];
  sources: Section["sources"];
}

/**
 * Every published meeting of one government, grouped by board (meetingBodyKey), newest first.
 * Upcoming meetings are a separate short list (the next UPCOMING_SHOWN), so a platform's year of
 * placeholder dates never pushes the held meetings down. Null for an unknown government.
 */
export async function governmentMeetings(
  db: D1Database,
  id: string,
  now: Date = new Date(),
): Promise<MeetingsPage | null> {
  const today = now.toISOString().slice(0, 10);
  const gov = await db
    .prepare(`SELECT id, name, gov_type, state FROM governments WHERE id = ?1 AND is_active = 1`)
    .bind(id)
    .first<{ id: string; name: string; gov_type: string; state: string }>();
  if (!gov) return null;
  const [all, sources, groupCounts] = await db.batch([
    db
      .prepare(
        `SELECT s.id source_id, ${MEETING_COLUMNS} ${MEETINGS_FROM}
         ORDER BY m.meeting_date DESC, m.meeting_time DESC, m.id DESC LIMIT ${EXPORT_MEETINGS_MAX + 1}`,
      )
      .bind(id),
    db.prepare(meetingSourcesSql(now)).bind(id),
    db.prepare(MEETING_GROUPS_SQL).bind(id, today, upcomingUntil(today)),
  ]);
  const rows = rowsOf<Row & { source_id: number }>(all);
  const truncated = rows.length > EXPORT_MEETINGS_MAX;
  const list = rows.slice(0, EXPORT_MEETINGS_MAX).map(screenMeetingRow);
  const strip = ({ source_id: _s, ...r }: Row & { source_id: number }): Row => r;
  const ahead = list.filter((r) => String(r["date"]) > today).reverse();
  const held = list.filter((r) => String(r["date"]) <= today);

  const groups = new Map<string, { names: Map<string, number>; meetings: Row[] }>();
  for (const r of held) {
    const name = String(r["body"] ?? "Meeting");
    const key = meetingBodyKey(name);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { names: new Map(), meetings: [] }));
    g.names.set(name, (g.names.get(name) ?? 0) + 1);
    g.meetings.push(strip(r));
  }
  const bodies = [...groups.values()]
    .map((g) => ({
      name: [...g.names.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0],
      count: g.meetings.length,
      meetings: g.meetings,
    }))
    .sort(
      (a, b) =>
        String(b.meetings[0]?.["date"]).localeCompare(String(a.meetings[0]?.["date"])) ||
        b.count - a.count,
    );

  // Per-source counts over every meeting, not only the listed ones (the town page reads the same).
  const summary = summarizeMeetings(
    rowsOf<MeetingGroupRow>(groupCounts),
    rowsOf<SummarySourceRow>(sources),
    today,
    isGoverningMeetingBody,
  );

  return {
    id: gov.id,
    name: displayName(gov.name),
    gov_type: gov.gov_type,
    state_name: stateName(gov.state),
    total: list.length,
    truncated,
    upcoming: {
      shown: ahead.slice(0, UPCOMING_SHOWN).map(strip),
      more: Math.max(0, ahead.length - UPCOMING_SHOWN),
    },
    bodies,
    sources: summary.sources,
  };
}

// ── Coverage (home page line) ────────────────────────────────────────────────────────────────

export interface CoverageItem {
  key: string;
  label: string;
  count: number;
}
export interface Coverage {
  /** Active general-purpose governments (the base of every count). */
  total: number;
  items: CoverageItem[];
}

const COVERAGE_ITEMS: readonly { key: string; label: string; sql: string }[] = [
  {
    key: "website",
    label: "with a website",
    sql: `SELECT COUNT(*) n FROM government_websites w JOIN governments g ON g.id = w.government_id
          WHERE w.status = 'found' AND g.is_active = 1`,
  },
  {
    key: "no_website",
    label: "with none, confirmed",
    sql: `SELECT COUNT(*) n FROM government_websites w JOIN governments g ON g.id = w.government_id
          WHERE w.status = 'confirmed_none' AND g.is_active = 1`,
  },
  {
    key: "finance",
    label: "with Census finance",
    sql: `SELECT COUNT(DISTINCT f.government_id) n FROM src_census_finance f
          JOIN governments g ON g.id = f.government_id AND g.is_active = 1`,
  },
  {
    key: "site_map",
    label: "with a site map",
    // EXISTS stops at a government's first found category: 115,000 rows and 0.17 s, where counting
    // distinct over every found cell read 273,000 in 0.78 s (2026-12-22).
    sql: `SELECT COUNT(*) n FROM governments g
          WHERE g.is_active = 1
            AND EXISTS (SELECT 1 FROM government_essentials e
                        WHERE e.government_id = g.id AND e.status = 'found')`,
  },
  {
    key: "water",
    label: "with water systems",
    sql: `SELECT COUNT(DISTINCT w.government_id) n FROM src_epa_water_systems w
          JOIN governments g ON g.id = w.government_id AND g.is_active = 1`,
  },
  {
    // Sources the loader still reads (the release gate's source conditions) that hold at least one
    // meeting: a source never loaded, or loaded empty, is not counted. Meetings read from
    // governments' own pages are another count (stored-coverage.ts, OWN_SITE_MEETINGS).
    key: "meetings",
    label: "with meetings read from a meeting platform",
    sql: `SELECT COUNT(DISTINCT s.government_id) n FROM meeting_sources s
          JOIN governments g ON g.id = s.government_id AND g.is_active = 1
          WHERE s.status = 'active'
            AND EXISTS (SELECT 1 FROM government_websites gw
                        WHERE gw.government_id = s.government_id AND gw.status = 'found'
                          AND gw.candidate_id = s.website_candidate_id)
            AND EXISTS (SELECT 1 FROM essential_locations el
                        WHERE el.id = s.essential_location_id AND el.verdict = 'confirmed')
            AND EXISTS (SELECT 1 FROM meetings m WHERE m.meeting_source_id = s.id)`,
  },
  {
    key: "building_permits",
    label: "with building permits",
    sql: `SELECT COUNT(DISTINCT b.government_id) n FROM src_census_bps b
          JOIN governments g ON g.id = b.government_id AND g.is_active = 1`,
  },
  {
    key: "opioid_payments",
    label: "with opioid payments",
    sql: `SELECT COUNT(DISTINCT o.government_id) n FROM src_opioid_payments o
          JOIN governments g ON g.id = o.government_id AND g.is_active = 1
          WHERE o.match_status = 'matched' AND o.amount_kind <> 'projected'`,
  },
];

/**
 * How many governments each kind of data covers. Only the cron asks (stored-coverage.ts), one
 * statement at a time, so other readers get their turn between them.
 */
export async function publicCoverage(db: D1Database): Promise<Coverage> {
  const count = async (sql: string): Promise<number> =>
    (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
  const total = await count(`SELECT COUNT(*) n FROM governments WHERE is_active = 1`);
  const items: CoverageItem[] = [];
  for (const i of COVERAGE_ITEMS)
    items.push({ key: i.key, label: i.label, count: await count(i.sql) });
  return { total, items };
}

// ── Field dictionary (Data page) ─────────────────────────────────────────────────────────────

export interface FieldDoc {
  name: string;
  description: string;
}
export interface SectionDoc {
  id: SectionId;
  title: string;
  columns: readonly FieldDoc[];
}

/** The fields of a government record (GET /v1/governments/{id}), outside its sections. */
export const GOVERNMENT_FIELDS: readonly FieldDoc[] = [
  { name: "id", description: "Census of Governments id (PID6), the key used everywhere." },
  { name: "name", description: "Government name, with Census capitals tidied." },
  { name: "gov_type", description: "county, municipal or township." },
  { name: "state", description: "USPS state code." },
  { name: "state_name", description: "State name." },
  { name: "county_name", description: "County the government is in, when known." },
  { name: "population", description: "Resident population, or null when unknown." },
  { name: "population_source", description: "Where the population comes from." },
  { name: "population_source_date", description: "Date of that source (YYYY-MM-DD)." },
  {
    name: "topics",
    description:
      "What we have, and from where: per topic (meetings, budget, ... and federal data) read, linked or not_found, with the section holding it.",
  },
  {
    name: "meetings_platform",
    description:
      "When its meetings are on a platform we do not read: the platform, why we do not read it with the date we looked (line, checked_on), and its address (url). Otherwise null.",
  },
  { name: "sections", description: "One object per section below, always in the same order." },
  {
    name: "numbers",
    description:
      "The page's numbers block: per dataset one plain sentence with its period, source, basis (reported, estimated, ...), details and cautions; which datasets are missing and why; and the Census cautions word for word.",
  },
];

/** The fields every section carries, with its rows. */
export const SECTION_FIELDS: readonly FieldDoc[] = [
  { name: "id", description: "Section id (see the list of sections)." },
  { name: "title", description: "Section title." },
  { name: "status", description: "data (rows below) or none (nothing recorded)." },
  { name: "source", description: "Where the rows come from, in words." },
  {
    name: "source_date",
    description: "Date of the snapshot or check they come from (YYYY-MM-DD).",
  },
  { name: "checked", description: "For status none: what was checked. Otherwise null." },
  { name: "note", description: "A caution about the rows, or null." },
  { name: "rows", description: "The values; the columns are listed per section below." },
  { name: "total", description: "Meetings only: how many meetings are recorded in all." },
  { name: "all_url", description: "Meetings only: the portal listing all of them, or null." },
  {
    name: "holding",
    description:
      "read (we copied the records and keep the source), linked (we located the page, not read it), or null.",
  },
  { name: "not_from", description: "What the section is not, where it matters, or null." },
  {
    name: "bodies",
    description:
      "Meetings only: per board, meetings held, first and last held date, upcoming count, next date, platforms.",
  },
  {
    name: "sources",
    description:
      "Meetings only: per platform we read, its address, meetings we hold, read date (the last read that worked), a note when new meetings may be missing because we have not read it lately, and boards it went quiet on.",
  },
  {
    name: "quiet",
    description:
      "Meetings only: boards with nothing in about six months while another board or source is current.",
  },
  {
    name: "upcoming",
    description: `Meetings only: how many are scheduled in the next ${UPCOMING_WINDOW_DAYS} days, and the next date and board.`,
  },
  {
    name: "own_site",
    description:
      "Meetings only, when we hold none from a platform: the latest public ones from the government's own website: pages (url, read_at) and meetings (date, agenda_url, minutes_url, video_url, upcoming, reading, links_checked_on), which meetings.csv then holds. reading is document_read (we opened the agenda or minutes and it fits the date) or document_not_opened (the links work; the date was read from the website's own text). Otherwise null.",
  },
];

/**
 * Every column a section's rows can carry, in order. A test (public-site.test.ts) fills every
 * section and fails when a row has a column missing here, or this lists one no row has, so the
 * Data page (GET /v1/dictionary) cannot drift from the profile code.
 */
export const SECTION_DOCS: readonly SectionDoc[] = [
  {
    id: "website",
    title: "Website",
    columns: [
      { name: "url", description: "The official website." },
      { name: "found_by", description: "The source that first proposed the address." },
      { name: "http_status", description: "HTTP status the check got." },
      {
        name: "verified",
        description:
          "Date of the check that last accepted the website (YYYY-MM-DD); `check` says what it did, and it did not always read the page.",
      },
      {
        name: "check",
        description:
          "What that check did: it read the page; or the site blocked or did not open for our automated visit, and a registry, a directory or our research names the address; or an earlier check accepted the website and a later visit could not read the page.",
      },
      { name: "check_short", description: "The same in a few words, for a line with the date." },
    ],
  },
  {
    id: "site_map",
    title: "Site map",
    columns: [
      {
        name: "category",
        description: "A civic essential: meetings, budget, ordinances and so on.",
      },
      { name: "status", description: "found, or not_found when no page was confirmed." },
      { name: "url", description: "The page on the official site, when found." },
      { name: "date", description: "Date the page was confirmed (YYYY-MM-DD)." },
    ],
  },
  {
    id: "meetings",
    title: "Meetings",
    columns: [
      { name: "date", description: "Meeting date (YYYY-MM-DD)." },
      { name: "body", description: "The board or committee that met." },
      { name: "title", description: "Meeting title, when the platform gives one." },
      { name: "agenda_url", description: "Link to the agenda, when published." },
      { name: "minutes_url", description: "Link to the minutes, when published." },
      { name: "video_url", description: "Link to the video, when published." },
      { name: "detail_url", description: "Link to the meeting's page on the platform." },
      { name: "platform", description: "Meeting platform the record was read from." },
      {
        name: "time",
        description: `Start time as listed (HH:MM, local), when the platform gives one; ${START_TIME_NOTE}.`,
      },
      {
        name: "entry",
        description: `${CALENDAR_ENTRY_KINDS.join(" or ")} when the platform's calendar lists something that is not a meeting; empty for a meeting.`,
      },
    ],
  },
  {
    id: "officials",
    title: "Officials",
    columns: [
      { name: "name", description: "The person's name, as the source spells it." },
      {
        name: "office_title",
        description: "The office, as the source states it. Empty when it states none.",
      },
      { name: "body", description: "The council, board or committee, as the source names it." },
      {
        name: "governing_body",
        description: "yes when the source marks the body as the government's own council or board.",
      },
      {
        name: "term",
        description:
          "current, past or upcoming, from the stated dates and today. not_stated: the person is named in recorded votes and no source we read states an office.",
      },
      { name: "start_date", description: "Start of the term as stated (YYYY-MM-DD)." },
      {
        name: "end_date",
        description:
          "End of the term as stated (YYYY-MM-DD); empty when not stated. Some sources use a far date, such as 2100, for no end.",
      },
      { name: "source", description: "Where the office was read." },
      { name: "source_url", description: "The source record or page, when there is one." },
      {
        name: "read",
        description:
          "Date we read the source (YYYY-MM-DD). Someone may have left office since. Empty when the person is known only from recorded votes.",
      },
      {
        name: "official_id",
        description: "The same person across rows here, and in the officials and votes files.",
      },
    ],
  },
  {
    id: "finance",
    title: "Finance",
    columns: [
      {
        name: "fiscal_year_ended",
        description: "Date the government's fiscal year ended (YYYY-MM-DD); empty when not known.",
      },
      {
        name: "data_year",
        description:
          "Census survey year: it covers fiscal years ended from July 1 of the year before to June 30.",
      },
      {
        name: "total_revenue_usd",
        description: "Total revenue, dollars. Empty when Census lists no amount.",
      },
      {
        name: "total_expenditure_usd",
        description: "Total expenditure, dollars. Empty when Census lists no amount.",
      },
      {
        name: "debt_outstanding_usd",
        description: "Debt outstanding, dollars. Empty when Census lists no amount.",
      },
      { name: "imputed_by_census", description: "yes when Census estimated every item." },
      { name: "taxes_usd", description: "Taxes, dollars; part of total revenue." },
      { name: "property_tax_usd", description: "Property tax, dollars; part of taxes." },
      {
        name: "from_other_governments_usd",
        description: "Money from federal, state and other local governments, dollars.",
      },
      {
        name: "capital_outlay_usd",
        description: "Buildings, land and equipment, dollars; part of total expenditure.",
      },
      { name: "items", description: "Item lines Census lists for this government and year." },
      { name: "items_estimated_by_census", description: "Of those, the ones Census estimated." },
    ],
  },
  {
    id: "employment",
    title: "Employment",
    columns: [
      { name: "survey_month", description: "The month Census counted, such as 2022-03." },
      { name: "full_time_employees", description: "Full-time employees." },
      { name: "full_time_march_payroll_usd", description: "Full-time payroll for March, dollars." },
      { name: "part_time_employees", description: "Part-time employees." },
      { name: "part_time_march_payroll_usd", description: "Part-time payroll for March, dollars." },
      {
        name: "estimated_by_census",
        description:
          "yes when Census estimated all four figures, some figures when it estimated part of them, no when all were reported, empty when Census does not say.",
      },
    ],
  },
  {
    id: "building_permits",
    title: "Building permits",
    columns: [
      { name: "period", description: "A year (2024) or a month (2024-06)." },
      {
        name: "permitted_units",
        description: "Housing units permitted (for a county, in the whole county).",
      },
      { name: "permit_value_usd", description: "Value of those permits, dollars." },
      { name: "units_in_5_plus", description: "Of those units, in buildings with 5 or more." },
      {
        name: "reported_units",
        description:
          "Of the permitted units, those reported to Census; it estimated the rest. Empty for a month.",
      },
    ],
  },
  {
    id: "bridges",
    title: "Bridges",
    columns: [
      {
        name: "bridges",
        description:
          "Bridges and large culverts on public roads, longer than about 20 feet, that the federal inventory lists as this government's.",
      },
      { name: "rated_good", description: "Of those, in good condition (federal rating)." },
      { name: "rated_fair", description: "Of those, in fair condition (federal rating)." },
      {
        name: "rated_poor",
        description:
          "Of those, in poor condition: a main part scored 4 or lower out of 9. Not a safety verdict.",
      },
      { name: "closed_to_traffic", description: "Of all of them, closed to all traffic." },
      {
        name: "first_inspection_year",
        description: "Year of the oldest last inspection among them; empty when not known.",
      },
      {
        name: "last_inspection_year",
        description: "Year of the newest inspection among them; empty when not known.",
      },
      {
        name: "all_matched",
        description:
          "no: some bridges here could not be matched to a government, so the counts are only what was matched.",
      },
    ],
  },
  {
    id: "federal_grants",
    title: "Federal grants",
    columns: [
      {
        name: "awarded_usd",
        description:
          "Direct federal grants awarded in the federal fiscal year, net of cuts, dollars. Zero or less when cuts to older grants matched or passed the new awards. Empty when we matched no grant, which does not mean there was none. Money passed through the state is not included.",
      },
      { name: "grants", description: "Grants with a new award or a change in the year." },
      { name: "largest_program", description: "The federal program that gave the most." },
      { name: "largest_program_usd", description: "What that program awarded, net, dollars." },
      {
        name: "hud_set_aside_usd",
        description: `Community grants HUD set aside by formula for federal fiscal year ${HUD_YEAR}, dollars. Another year than awarded_usd: do not add them. Part can be for others too: see hud_group_home_usd, and money for housing people with AIDS usually covers the whole metro area. Empty when the government is not on HUD's list; it may still get such money through its state or county.`,
      },
      {
        name: "hud_block_grant_usd",
        description: "Of that, the Community Development Block Grant, dollars.",
      },
      {
        name: "hud_group_home_usd",
        description:
          "Of hud_set_aside_usd, HOME housing money for a group of governments this one leads, dollars. Empty when it leads none.",
      },
    ],
  },
  {
    id: "drinking_water",
    title: "Drinking water",
    columns: [
      { name: "system", description: "Water system name." },
      { name: "pwsid", description: "EPA public water system id." },
      { name: "population_served", description: "People the system serves." },
      { name: "violations_5y", description: "Violations in the last 5 years." },
      { name: "health_based_violations_5y", description: "Of those, health-based." },
      {
        name: "open_health_based_violations",
        description: "Health-based violations of any year that are still open.",
      },
      {
        name: "lead_90th_mg_l",
        description: "Newest lead result, mg/L: nine in ten samples were at or below it.",
      },
      { name: "lead_period_end", description: "End of that lead sampling period (YYYY-MM-DD)." },
    ],
  },
  {
    id: "sewage_plants",
    title: "Sewage plants",
    columns: [
      { name: "plant", description: "Plant name, as EPA publishes it." },
      { name: "permit_id", description: "EPA discharge permit (NPDES) id." },
      { name: "permit_holder", description: "Who holds the permit, as EPA publishes it." },
      {
        name: "relation",
        description:
          "holder: this government holds the permit. name: the holder's name does not say which government it is, and the plant or place carries this one's name. earlier: the permit now names only the plant, and an earlier permit for it names this government. utility: held by a utility, board or authority named for it. other: a permit in this county that we did not match to a government (listed on county pages).",
      },
      {
        name: "quarters_over_limit",
        description: "Of the 12 quarters, those with a result over a pollution limit.",
      },
      {
        name: "quarters_late_report",
        description: "Of the 12 quarters, those with a late or missing report.",
      },
      { name: "first_month", description: "First month of the 12 quarters (YYYY-MM)." },
      { name: "last_month", description: "Last month of the 12 quarters (YYYY-MM)." },
    ],
  },
  {
    id: "opioid_payments",
    title: "Opioid settlement payments",
    columns: [
      { name: "settlement", description: "Settlement name." },
      { name: "round", description: "Payment round." },
      { name: "date", description: "Round date (YYYY-MM-DD), when known." },
      { name: "kind", description: "Kind of amount (projected amounts are left out)." },
      { name: "amount_usd", description: "Amount, dollars." },
    ],
  },
  {
    id: "voter_turnout",
    title: "Voters and turnout",
    columns: [
      { name: "election_date", description: "The federal general election (YYYY-MM-DD)." },
      {
        name: "reported_for",
        description:
          "The rows of the survey the counts come from, by the survey's own names. Most states report by county, seven by city and town.",
      },
      {
        name: "voted",
        description:
          "People who cast a ballot that was counted. Empty when not reported, or when the file's count does not fit the place; never zero.",
      },
      {
        name: "registered",
        description:
          "People registered and eligible to vote in that election, active and inactive. Empty as for voted.",
      },
      { name: "registered_active", description: "Of those, active voters." },
      {
        name: "registered_inactive",
        description: "Of those, inactive: eligible, but the address must be confirmed.",
      },
      {
        name: "registered_other",
        description: "Of those, in another category the state uses, such as pending.",
      },
    ],
  },
  {
    id: "public_libraries",
    title: "Public libraries",
    columns: [
      {
        name: "library",
        description:
          "The library's name in the survey; several are joined by a semicolon and added up.",
      },
      { name: "period_start", description: "First day of the reporting year (YYYY-MM-DD)." },
      { name: "period_end", description: "Last day of the reporting year (YYYY-MM-DD)." },
      { name: "main_libraries", description: "Central libraries. Empty when not reported." },
      { name: "branches", description: "Branch libraries." },
      { name: "bookmobiles", description: "Bookmobiles." },
      {
        name: "visits",
        description:
          "Visits in the year. A missing number is empty, not 0; a 0 is what the file says.",
      },
      {
        name: "visits_estimated",
        description:
          "yes when the library estimated its visits from typical weeks, no when it counted them.",
      },
      {
        name: "physical_items_lent",
        description:
          "Books and other physical items lent, renewals included. Empty when not reported.",
      },
      {
        name: "digital_items_lent",
        description: "E-books and other digital items lent. Empty when not reported.",
      },
      { name: "card_holders", description: "Registered users. Empty when not reported." },
      {
        name: "hours_open",
        description:
          "Hours open to the public in the year, all buildings added up. Empty when not reported.",
      },
      {
        name: "operating_spending_usd",
        description: "Spending to run the library, dollars. Empty when not reported.",
      },
      {
        name: "local_government_revenue_usd",
        description: "Income from local government, dollars. Empty when not reported.",
      },
      {
        name: "service_area_population",
        description:
          "People in the library's legal service area, by the state library agency. It can differ from this government's population. Empty when several libraries are added up, because they can serve the same people.",
      },
    ],
  },
  {
    id: "electric_utility",
    title: "Electric utility",
    columns: [
      { name: "utility", description: "The utility's name in the federal survey." },
      { name: "year", description: "Calendar year." },
      {
        name: "customers",
        description:
          "Customers who buy power from it: homes, businesses and others, inside and outside the place. A missing number is empty, not 0; a 0 is what the file says.",
      },
      {
        name: "home_customers",
        description:
          "Of those, homes. Empty for small utilities, which file a short form without it.",
      },
      {
        name: "home_bill_usd_month",
        description:
          "Average electric bill of a home per month, dollars, worked out from the utility's yearly totals: what homes paid, divided by the number of homes and by 12.",
      },
      {
        name: "home_cents_per_kwh",
        description: "What homes paid per kilowatt-hour on average, cents, fixed charges included.",
      },
      {
        name: "all_cents_per_kwh",
        description:
          "What all customers paid per kilowatt-hour on average, cents. Large businesses often pay less, so do not compare it with home_cents_per_kwh. Empty when some customers buy only the power and another company bills for delivery.",
      },
      { name: "power_sold_mwh", description: "Power sold in the year, megawatt-hours." },
      { name: "power_sales_usd", description: "What customers paid for power, dollars." },
      {
        name: "minutes_without_power",
        description:
          "Minutes the average customer was without power in the year, major storms counted (SAIDI), as the utility reports it. Empty when not reported or when the report contradicts itself.",
      },
      { name: "short_form", description: "yes when it filed the short form for small utilities." },
    ],
  },
  {
    id: "public_transit",
    title: "Public transit",
    columns: [
      { name: "agency", description: "The agency's name in the federal database." },
      {
        name: "year",
        description: "Report year: the fiscal year used in the report, which ended in this year.",
      },
      {
        name: "trips",
        description:
          "Boardings in the year. A ride with one change counts as two. A missing number is empty, not 0; a 0 is what the file says.",
      },
      {
        name: "operating_cost_usd",
        description:
          "Cost of running the service, dollars, without buying vehicles or building. Empty when not reported or when the federal agency's two files disagree.",
      },
      {
        name: "fares_usd",
        description:
          "Fares collected, dollars. Empty when not reported or when the federal agency's two files disagree.",
      },
      {
        name: "cost_per_trip_usd",
        description: "operating_cost_usd divided by trips, worked out by us.",
      },
      {
        name: "service_hours",
        description: "Hours that vehicles were in service, all vehicles added up.",
      },
      { name: "kinds_of_service", description: "Kinds of service, in the federal agency's words." },
      { name: "trips_2022", description: "Trips in report year 2022." },
      { name: "trips_2023", description: "Trips in report year 2023." },
      { name: "trips_2024", description: "Trips in report year 2024." },
      {
        name: "questionable",
        description: "Numbers here that the federal agency marks as questionable. Empty when none.",
      },
      {
        name: "waived",
        description:
          "Numbers here that the federal agency marks as waived; its file does not say what was waived. Empty when none.",
      },
      {
        name: "reports_added_up",
        description: "Reports in the federal database added up for this government, mostly 1.",
      },
    ],
  },
  {
    id: "property_tax",
    title: "Property tax",
    columns: [
      {
        name: "year",
        description:
          "The state file's year: a tax year in New York, Texas and Minnesota, a budget year by the year it ends in Connecticut and Iowa.",
      },
      {
        name: "levy_usd",
        description:
          "This government's own property tax for the year, dollars. Empty where the state's file gives only a rate (Connecticut, Iowa). A 0 is what the file says.",
      },
      {
        name: "rate_usd",
        description:
          "Its tax rate, dollars per the amount in rate_per. Empty where the state's file gives no rate (Minnesota).",
      },
      {
        name: "rate_per",
        description:
          "What the rate is counted on, such as 1000 of full value. States count value in different ways, so do not compare rates between states.",
      },
    ],
  },
  {
    id: "pensions",
    title: "Local pensions",
    columns: [
      {
        name: "year",
        description:
          "The state file's year: a report year in Pennsylvania (every two years), a budget year by the year it ends in California and Connecticut.",
      },
      {
        name: "plan",
        description:
          "The plan as the state lists it. California gives a type of fund, not a plan. Pennsylvania's plan letters are written out as police, firefighters or other employees, and we number plans that share a letter in one year.",
      },
      {
        name: "promised_usd",
        description:
          "Estimated cost of the pensions promised so far, dollars. Empty in California, whose files give only the difference.",
      },
      {
        name: "set_aside_usd",
        description: "The plan's assets, dollars. Empty in California.",
      },
      {
        name: "promised_minus_set_aside_usd",
        description:
          "Promised minus set aside, dollars. Negative when more is set aside than promised.",
      },
    ],
  },
  {
    id: "pension_investments",
    title: "Pension investments",
    columns: [
      {
        name: "source",
        description:
          '"Census survey", or "California State Controller" for the figures of plans in California that the state publishes. One plan can have rows from both.',
      },
      {
        name: "year",
        description:
          "The survey year. It covers the plan's budget year that ended between July of the year before and June of this one. In the State Controller's rows, the year in which the budget year ended.",
      },
      {
        name: "plan",
        description: "The plan's name as the source writes it.",
      },
      {
        name: "part_of_total",
        description:
          '"yes" for the government\'s own plan. "no" for a plan of a hospital, utility, school board or similar body, which the card keeps out of the total. "no" in the State Controller\'s rows, which have no total.',
      },
      {
        name: "investments_usd",
        description:
          "Total cash and investments the plan reported, dollars. Empty: not reported, only estimated by the Census Bureau, or left out by us.",
      },
      {
        name: "cash_usd",
        description: "Part of it in cash and short-term investments, dollars.",
      },
      {
        name: "long_term_usd",
        description: "Part of it in long-term investments, dollars.",
      },
      {
        name: "return_pct",
        description:
          "What the plan's money earned or lost in the year, percent (annual money-weighted rate of return).",
      },
      {
        name: "investment_costs_usd",
        description: "What the plan paid to have the money invested, dollars.",
      },
      {
        name: "assumed_return_pct",
        description:
          "The rate the plan uses to value future pensions, percent (discount rate). It is mostly the return the plan expects over many years.",
      },
      {
        name: "left_out",
        description:
          '"yes" where the survey has a total that its other figures for the plan contradict, so we leave it and its parts out.',
      },
      ...(["time", "dollar"] as const).flatMap((kind) =>
        [1, 3, 5].map((n) => ({
          name: `${kind}_weighted_${n}y_pct`,
          description: `California only: ${kind}-weighted return ${n === 1 ? "for the year" : `over ${n} years, the average for one year`}, percent.`,
        })),
      ),
      {
        name: "net_return_1y_pct",
        description:
          "California only, from 2017: money-weighted return for the year after investment costs, percent.",
      },
      {
        name: "administration_costs_usd",
        description:
          "California only: what it cost to run the plan, apart from investing, dollars.",
      },
    ],
  },
];

// ── Export ────────────────────────────────────────────────────────────────────────────────────

function csvCell(v: Cell): string {
  if (v === null) return "";
  const s = String(v);
  // A text cell starting with = + - @ (or a tab or carriage return) can run as a formula in a
  // spreadsheet; prefix it. Numbers are left alone (a negative amount is not text).
  const safe = /^[=+@\t\r]/.test(s) || (/^-/.test(s) && typeof v === "string") ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV from rows; the header is the first row's keys (or `columns` when no rows). */
export function rowsToCsv(rows: readonly Row[], columns: readonly string[] = []): string {
  const cols = rows.length ? Object.keys(rows[0]!) : [...columns];
  const lines = [cols.join(",")];
  for (const r of rows) lines.push(cols.map((c) => csvCell(r[c] ?? null)).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/** A file-name slug: lower-case letters, digits and hyphens. */
export function slugify(s: string): string {
  return foldName(s).replace(/ /g, "-") || "government";
}

/** Everything the export needs beyond the page: the complete meeting list. */
async function allMeetings(db: D1Database, id: string): Promise<Row[]> {
  const { results } = await db
    .prepare(
      `SELECT ${MEETING_COLUMNS} ${MEETINGS_FROM}
       ORDER BY m.meeting_date DESC, m.meeting_time DESC, m.id DESC LIMIT ${EXPORT_MEETINGS_MAX}`,
    )
    .bind(id)
    .all<Row>();
  return results.map(screenMeetingRow);
}

/** A section's export rows; an empty section exports one row saying what was checked. */
function sectionRows(s: Section, allMeetingRows: Row[]): Row[] {
  // Meetings from its own website have other columns than a platform's: SECTION_FIELDS, own_site.
  if (s.own_site) return s.own_site.meetings.map((m) => ({ ...m, upcoming: m.upcoming ? 1 : 0 }));
  if (s.status === "none") {
    return [
      { status: "no data", checked: s.checked, source: s.source, source_date: s.source_date },
    ];
  }
  return s.id === "meetings" ? allMeetingRows : s.rows;
}

export interface GovernmentExport {
  filename: string;
  zip: Uint8Array;
}

/** One CSV per section plus government.json, zipped. Null when the government is unknown. */
export async function exportGovernment(
  db: D1Database,
  id: string,
  files: BundledFiles = {},
): Promise<GovernmentExport | null> {
  const p = await governmentProfile(db, id, new Date(), files);
  if (!p) return null;
  const meetings = p.sections.find((s) => s.id === "meetings");
  const full = meetings && meetings.status === "data" ? await allMeetings(db, id) : [];
  const generated = new Date().toISOString();
  const slug = slugify(`${p.name} ${p.state}`);
  const entries: ZipEntry[] = p.sections.map((s) => ({
    name: `${slug}/${s.id}.csv`,
    content: rowsToCsv(sectionRows(s, full)),
  }));
  const json = {
    generated_at: generated,
    government: {
      id: p.id,
      name: p.name,
      type: p.gov_type,
      state: p.state_name,
      county: p.county_name,
      population: p.population,
      population_source: p.population_source,
      population_source_date: p.population_source_date,
    },
    sections: p.sections.map((s) => ({
      ...s,
      rows: s.id === "meetings" && s.status === "data" ? full : s.rows,
    })),
  };
  entries.push({ name: `${slug}/government.json`, content: `${JSON.stringify(json, null, 2)}\n` });
  return { filename: `${slug}.zip`, zip: buildZip(entries) };
}
