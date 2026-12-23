/**
 * The public read model behind the site (Desk ruling odw-public-site-2026-12-14): fuzzy search over
 * governments, one government's page as normalized sections (each with its source and date, or what
 * was checked when it is empty), and the single-government export (one CSV per section plus JSON,
 * zipped). Read-only: it never writes a table.
 *
 * Privacy: officials are office titles only (no names) until the principal's privacy ruling, and no
 * email address appears anywhere. A fresh code path reads only the columns named here.
 * @module
 */
import {
  CENSUS_EMPLOYMENT_SOURCES,
  employmentFlagKind,
  isCensusEmploymentSource,
  isEmploymentFlag,
} from "./census-employment.js";
import { buildZip, type ZipEntry } from "./zip.js";
import { STATE_NAMES } from "./website-assess.js";
import type { VendorCategory } from "./vendors.js";
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import { isGoverningBodyName } from "./governing-body-names.js";
import { quorumNoticeSql } from "./meeting-notices.js";
import { screenMeetingName } from "./name-screen.js";
import { fiscalYearEnded, listedFinanceDollars } from "./census-finance.js";
import { NBI_LABEL, bridgeFacts, type BridgeBundle, type BridgeFacts } from "./nbi.js";
import { OPIOID_SOURCES } from "./opioid-payments.js";
import {
  PLATFORM_NAMES,
  meetingBodyKey,
  summarizeMeetings,
  type MeetingGroupRow,
  type SummarySourceRow,
} from "./meetings-summary.js";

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
/** Meetings dated more than this many days ahead are source errors (Contra Costa 2199-09-09). */
export const MEETING_FUTURE_DAYS = 366;
export const OFFICIAL_TITLES_MAX = 50;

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

/** "BIRMINGHAM CITY" → "Birmingham City"; a name that already has lower case is left alone. */
export function displayName(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name
    .toLowerCase()
    .replace(/(^|[\s'-])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
    .replace(/(?<=\S) Of /g, " of ");
}

export function stateName(code: string): string {
  const n = STATE_NAMES[code];
  return n ? n.replace(/(^|\s)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase()) : code;
}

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

export type Cell = string | number | null;
export type Row = Record<string, Cell>;

export interface Section {
  id: string;
  title: string;
  /** "data": rows below. "none": nothing recorded, `checked` says what was looked at. */
  status: "data" | "none";
  source: string;
  /** Date of the snapshot or check the rows come from (YYYY-MM-DD), when known. */
  source_date: string | null;
  /** What was checked, for an empty section. */
  checked: string | null;
  note: string | null;
  rows: Row[];
  /**
   * How we hold this section's facts: `read` (we copied the records and keep the source),
   * `linked` (we found the page and link to it; we have not read it), or null (neither applies).
   */
  holding: Holding | null;
  /** What the section is not, where it matters ("From the Census, not the city's own budget."). */
  not_from: string | null;
  /** Meetings only: the full count and where all of them live. */
  total?: number;
  all_url?: string | null;
  /** Meetings only: one entry per board, most meetings first. */
  bodies?: MeetingBody[];
  /** Meetings only: one entry per meeting platform we read for this government. */
  sources?: MeetingSourceSummary[];
  /** Meetings only: boards with nothing in QUIET_DAYS while another board or source is current. */
  quiet?: QuietBody[];
  /** Meetings only: what is scheduled ahead. */
  upcoming?: UpcomingSummary;
}

export type Holding = "read" | "linked";

/** One board's meetings across every source (names folded with meetingBodyKey). */
export interface MeetingBody {
  name: string;
  /** Meetings held (dated today or earlier). */
  held: number;
  /** First and last held meeting (YYYY-MM-DD); null when none is held yet. */
  first: string | null;
  last: string | null;
  /** Meetings scheduled in the next UPCOMING_WINDOW_DAYS days, and the next one at all. */
  upcoming: number;
  next: string | null;
  /** Platforms the board's meetings were read from. */
  platforms: string[];
  /** True when the name reads as the government's own council or board. */
  governing: boolean;
}

export interface MeetingSourceSummary {
  platform: string;
  /** The platform's name for people (CivicClerk, Legistar, AgendaCenter). */
  platform_name: string;
  host: string | null;
  portal_url: string;
  /** Meetings we publish from this source. */
  held: number;
  /** Date of the last read (YYYY-MM-DD). */
  read_at: string | null;
  /** Last held meeting from this source. */
  last: string | null;
  /**
   * Set (to its last held meeting) when this source has nothing in QUIET_DAYS while another source
   * is current: a source the government replaced. The page keeps it listed, marked "no longer
   * updated since".
   */
  quiet_since: string | null;
  /** Boards this source has gone quiet on while another source still has them. */
  stale_bodies: { name: string; last: string }[];
}

export interface QuietBody {
  name: string;
  last: string;
  governing: boolean;
}

export interface UpcomingSummary {
  /** Meetings in the next `window_days` days. */
  count: number;
  window_days: number;
  next_date: string | null;
  next_body: string | null;
}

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
  sections: Section[];
}

export const SECTION_IDS = [
  "website",
  "site_map",
  "meetings",
  "officials",
  "finance",
  "employment",
  "building_permits",
  "bridges",
  "drinking_water",
  "opioid_payments",
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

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

const day = (s: string | null | undefined): string | null => (s ? s.slice(0, 10) : null);

function section(
  id: SectionId,
  title: string,
  source: string,
  sourceDate: string | null,
  rows: Row[],
  checked: string,
  extra: Partial<Section> = {},
): Section {
  return {
    id,
    title,
    status: rows.length ? "data" : "none",
    source,
    source_date: sourceDate,
    checked: rows.length ? null : checked,
    note: null,
    holding: rows.length ? (SECTION_HOLDING[id] ?? null) : null,
    not_from: rows.length ? (SECTION_NOT_FROM[id] ?? null) : null,
    rows,
    ...extra,
  };
}

/** How each section holds its facts when it has rows (Section.holding). */
export const SECTION_HOLDING: Partial<Record<SectionId, Holding>> = {
  site_map: "linked",
  meetings: "read",
  officials: "read",
  finance: "read",
  employment: "read",
  building_permits: "read",
  bridges: "read",
  drinking_water: "read",
  opioid_payments: "read",
};

/** Shown when an amount is null: a missing Census line, which the page must not call $0. */
export const FINANCE_NOT_LISTED_NOTE =
  "Not listed: Census's file has no amount for this item. It may be zero, or it may be missing.";

/**
 * The newest period of one length (4 = a year, 7 = a month) from one kind of permits file (?2): a
 * county's own row is the county file's, which counts the whole county; its place-file row is the
 * unincorporated area only. Summed, because Census splits some places by county (New York City is
 * five borough rows).
 */
const permitsPeriodSql = (length: 4 | 7) => `SELECT b.period,
    SUM(b.units_1 + b.units_2 + b.units_3_4 + b.units_5p) units,
    SUM(b.value_1 + b.value_2 + b.value_3_4 + b.value_5p) value, s.source, s.fetched_at
  FROM src_census_bps b JOIN source_snapshots s ON s.id = b.snapshot_id
  WHERE b.government_id = ?1 AND b.geo_level = ?2 AND length(b.period) = ${length}
  GROUP BY b.period, b.snapshot_id ORDER BY b.period DESC, b.snapshot_id DESC LIMIT 1`;

/** Postal codes of the states whose payment files name each government paid. */
export const OPIOID_RECIPIENT_STATES: readonly string[] = Object.values(OPIOID_SOURCES).flatMap(
  (x) => (x.state ? [x.state] : []),
);

/** Why the opioid section is empty: no file for the state, or a file we found no payment in. */
export function noOpioidPayments(state: string): string {
  if (OPIOID_RECIPIENT_STATES.includes(state))
    return `We found no direct payment to this government in the ${stateName(state)} payment file we hold. That file may not cover every payment.`;
  const held = OPIOID_RECIPIENT_STATES.map(stateName).sort();
  return `We hold no payment file for ${stateName(state)}, only for ${held.slice(0, -1).join(", ")} and ${held.at(-1)}. This government may have been paid.`;
}

/** National files small enough to ship with the api instead of living in D1. */
export interface BundledFiles {
  bridges?: BridgeBundle;
}

/** Why the bridges section has no count. A missing match is never "no bridges". */
export function noBridges(status: Exclude<BridgeFacts["status"], "total">, state: string): string {
  if (status === "state_place_codes")
    return `Not matched yet. The federal bridge inventory lists ${stateName(state)}'s town and city bridges under the state's own numbers, which we have not matched to governments. This government may own bridges.`;
  if (status === "held")
    return "Not matched yet. We could not tell which government owns some of the bridges here, so we show no count rather than one that may be too low. This government may own bridges.";
  return "We matched no bridge in the federal inventory to this government. That does not mean it has none: a bridge may be listed under another code. The state, the county or another government may also own the bridges here.";
}

function bridgesSection(
  gov: { id: string; state: string; gov_type: string },
  bundle: BridgeBundle | undefined,
): Section {
  if (!bundle)
    return section("bridges", "Bridges", NBI_LABEL, null, [], "We could not read our bridge file.");
  const facts = bridgeFacts(bundle, gov);
  const source = `${NBI_LABEL}, ${bundle.data_year}`;
  const date = day(bundle.fetched_at);
  if (facts.status !== "total")
    return section("bridges", "Bridges", source, date, [], noBridges(facts.status, gov.state));
  const [bridges, good, fair, poor, closed, first, last] = facts.totals;
  const owner =
    gov.gov_type === "county"
      ? "the county highway agency, which in some states is a separate road board"
      : "this government";
  return section(
    "bridges",
    "Bridges",
    source,
    date,
    [
      {
        bridges,
        rated_good: good,
        rated_fair: fair,
        rated_poor: poor,
        closed_to_traffic: closed,
        first_inspection_year: first,
        last_inspection_year: last,
      },
    ],
    "",
    {
      note: `Bridges and large culverts on public roads, longer than about 20 feet, listed as owned by ${owner}. A few may be missing. "Poor" is the federal rating word: at the last inspection a main part of the bridge scored 4 or lower out of 9. It does not by itself mean the bridge is unsafe.`,
    },
  );
}

/** What a section is not, where a reader could take it for something else (Section.not_from). */
export const SECTION_NOT_FROM: Partial<Record<SectionId, string>> = {
  site_map: "We found these pages and link to them; we have not read them.",
  officials: "Office titles only, never names.",
  finance: "From the Census survey of government finances, not the government's own budget.",
  employment: "From the Census survey of public employment, not the government's payroll records.",
  building_permits: "From the Census permits survey, not the government's own permit office.",
  bridges: "From the federal bridge inventory, not the government's own inspection reports.",
  drinking_water: "From the EPA's records, not the water system's own reports.",
  opioid_payments:
    "From the settlement administrators' payment tables, not the government's books.",
};

const SOURCE_LABEL: Record<string, string> = {
  census_gus: "Census of Governments",
};

interface Rows<T> {
  results: T[];
}
const rowsOf = <T>(r: unknown): T[] => (r as Rows<T> | undefined)?.results ?? [];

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
 * The meetings shown or exported: published ones only, none cancelled or dated far ahead, one row
 * per date and body (the dedupe looks only at rows that would also be shown, so a cancelled or
 * withdrawn twin never hides the live meeting).
 */
const MEETINGS_FROM = `FROM meetings m
  JOIN meeting_sources s ON s.id = m.meeting_source_id
  LEFT JOIN meeting_details d ON d.meeting_id = m.id
  WHERE m.government_id = ?1 AND m.cancelled = 0 AND ${meetingGate("s", "d")}
    AND NOT ${quorumNoticeSql("m")}
    AND m.meeting_date <= date('now', '+${MEETING_FUTURE_DAYS} days')
    AND m.id = (SELECT MIN(m2.id) FROM meetings m2
                JOIN meeting_sources s2 ON s2.id = m2.meeting_source_id
                LEFT JOIN meeting_details d2 ON d2.meeting_id = m2.id
                WHERE m2.government_id = m.government_id AND m2.meeting_date = m.meeting_date
                  AND COALESCE(m2.body, m2.title, '') = COALESCE(m.body, m.title, '')
                  AND m2.cancelled = 0 AND ${meetingGate("s2", "d2")}
                  AND NOT ${quorumNoticeSql("m2")})`;

const MEETING_COLUMNS = `m.meeting_date date, COALESCE(m.body, m.title) body, m.title,
  m.agenda_url, m.minutes_url, m.video_url, m.detail_url, m.platform`;

/** A meeting's body on the page, which always prints one: a name with nothing left is "Meeting". */
const shownBody = (body: string | null, title: string | null = null): string =>
  screenMeetingName(body, title) ?? "Meeting";

/** A meeting's body and title as shown: private names, phones and emails masked. */
function screenMeetingRow<R extends Row>(r: R): R {
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const out: Row = { ...r };
  if ("body" in r) out["body"] = shownBody(text(r["body"]), text(r["title"]));
  if ("title" in r) out["title"] = screenMeetingName(text(r["title"]), text(r["body"]));
  return out as R;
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
const MEETING_GROUPS_SQL = `SELECT s.id source_id, s.platform, COALESCE(m.body, m.title, 'Meeting') body,
         COUNT(*) n, SUM(m.meeting_date <= ?2) held,
         MIN(CASE WHEN m.meeting_date <= ?2 THEN m.meeting_date END) first_held,
         MAX(CASE WHEN m.meeting_date <= ?2 THEN m.meeting_date END) last_held,
         SUM(m.meeting_date > ?2 AND m.meeting_date <= ?3) upcoming,
         MIN(CASE WHEN m.meeting_date > ?2 THEN m.meeting_date END) next
  ${MEETINGS_FROM}
  GROUP BY s.id, COALESCE(m.body, m.title, 'Meeting')
  ORDER BY n DESC LIMIT ${MEETING_GROUPS_MAX}`;

/** Whether Census estimated a government's four job figures: yes, some figures, no, or null (not said). */
export function employmentEstimated(flags: readonly (string | null)[]): string | null {
  const kinds = flags.map((f) =>
    f !== null && isEmploymentFlag(f) ? employmentFlagKind(f) : "unflagged",
  );
  if (kinds.every((k) => k === "imputed")) return "yes";
  if (kinds.includes("imputed")) return "some figures";
  return kinds.includes("unflagged") ? null : "no";
}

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

  const [
    cand,
    absences,
    essentials,
    mCount,
    mRows,
    mAll,
    titles,
    fin,
    emp,
    bps,
    water,
    opioid,
    mGroups,
    mNext,
  ] = await db.batch([
    db
      .prepare(
        `SELECT url, final_url, source, verified_at, http_status FROM website_candidates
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
        `SELECT ge.category, el.url, el.verdict, el.verified_at, el.found_at, el.method
           FROM government_essentials ge
           JOIN government_websites w ON w.government_id = ge.government_id
                                     AND w.candidate_id = ge.website_candidate_id
           JOIN essential_locations el ON el.id = ge.location_id
           WHERE ge.government_id = ?1 AND ge.status = 'found'`,
      )
      .bind(id),
    db.prepare(`SELECT COUNT(*) n, MAX(s.last_fetched_at) read_at ${MEETINGS_FROM}`).bind(id),
    db
      .prepare(
        `SELECT * FROM (SELECT ${MEETING_COLUMNS}, 0 upcoming ${MEETINGS_FROM}
             AND m.meeting_date <= date('now')
             ORDER BY m.meeting_date DESC, m.id DESC LIMIT ${MEETINGS_SHOWN})
           UNION ALL
           SELECT * FROM (SELECT ${MEETING_COLUMNS}, 1 upcoming ${MEETINGS_FROM}
             AND m.meeting_date > date('now')
             ORDER BY m.meeting_date ASC, m.id ASC LIMIT ${MEETINGS_UPCOMING_SHOWN})`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT s.id, s.portal_url, s.platform, s.last_fetched_at FROM meeting_sources s
           WHERE s.government_id = ?1 AND s.status = 'active'
             AND EXISTS (SELECT 1 FROM government_websites gw
                         WHERE gw.government_id = s.government_id AND gw.status = 'found'
                           AND gw.candidate_id = s.website_candidate_id)
             AND EXISTS (SELECT 1 FROM essential_locations el
                         WHERE el.id = s.essential_location_id AND el.verdict = 'confirmed')
           ORDER BY s.id LIMIT ${MEETING_SOURCES_MAX}`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT t.office_title title, MAX(COALESCE(t.verified_at, t.updated_at)) checked, t.source
           FROM official_terms t JOIN officials o ON o.id = t.official_id
           WHERE t.government_id = ?1 AND o.status <> 'retired' AND t.office_title IS NOT NULL
             AND (t.end_date IS NULL OR t.end_date >= date('now'))
           GROUP BY t.office_title ORDER BY t.office_title LIMIT ${OFFICIAL_TITLES_MAX}`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT f.data_year, f.fiscal_year_end, f.total_revenue, f.total_expenditure, f.debt_outstanding, f.imputed,
                  f.snapshot_id, s.source, s.fetched_at
           FROM src_census_finance f JOIN source_snapshots s ON s.id = f.snapshot_id
           WHERE f.government_id = ?1 ORDER BY f.data_year DESC, f.snapshot_id DESC LIMIT 1`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT e.ft_employees, e.ft_payroll, e.pt_employees, e.pt_payroll, e.ft_employees_flag,
             e.ft_payroll_flag, e.pt_employees_flag, e.pt_payroll_flag, s.source, s.fetched_at
           FROM src_census_employment e JOIN source_snapshots s ON s.id = e.snapshot_id
           WHERE e.government_id = ?1 AND e.function_code = '000'
           ORDER BY e.snapshot_id DESC LIMIT 1`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT * FROM (${permitsPeriodSql(4)}) UNION ALL SELECT * FROM (${permitsPeriodSql(7)})`,
      )
      .bind(id, gov.gov_type === "county" ? "county" : "place"),
    db
      .prepare(
        `SELECT w.name, w.pwsid, w.population_served, w.violations_5y, w.health_violations_5y,
                  w.owner_type, w.match_method, s.source, s.fetched_at
           FROM src_epa_water_systems w JOIN source_snapshots s ON s.id = w.snapshot_id
           WHERE w.government_id = ?1
             AND w.snapshot_id = (SELECT MAX(w2.snapshot_id) FROM src_epa_water_systems w2
                                  WHERE w2.government_id = ?1)
           ORDER BY w.population_served DESC, w.pwsid`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT o.settlement, o.round_label, o.round_date, o.amount_kind, o.amount_cents,
                  s.source, s.fetched_at
           FROM src_opioid_payments o JOIN source_snapshots s ON s.id = o.snapshot_id
           WHERE o.government_id = ?1 AND o.match_status = 'matched' AND o.amount_kind <> 'projected'
             AND o.snapshot_id = (SELECT MAX(o2.snapshot_id) FROM src_opioid_payments o2
                                  WHERE o2.government_id = ?1)
           ORDER BY o.round_date DESC, o.row_no LIMIT 200`,
      )
      .bind(id),
    db.prepare(MEETING_GROUPS_SQL).bind(id, today, upcomingUntil(today)),
    db
      .prepare(
        `SELECT m.meeting_date date, COALESCE(m.body, m.title, 'Meeting') body ${MEETINGS_FROM}
             AND m.meeting_date > ?2 ORDER BY m.meeting_date, m.id LIMIT 1`,
      )
      .bind(id, today),
  ]);

  const sections: Section[] = [];

  // Website
  const c = rowsOf<{
    url: string;
    final_url: string | null;
    source: string;
    verified_at: string | null;
    http_status: number | null;
  }>(cand)[0];
  if (found && gov.website_url) {
    sections.push(
      section(
        "website",
        "Website",
        c ? `Website candidate from ${c.source}, verified by a live check` : "Verified website",
        day(c?.verified_at ?? gov.checked_at),
        [
          {
            url: gov.website_url,
            found_by: c?.source ?? null,
            http_status: c?.http_status ?? null,
            verified: day(c?.verified_at ?? gov.checked_at),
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
      verdict: string;
      verified_at: string | null;
      found_at: string;
    }>(essentials).map((l) => [l.category, l]),
  );
  if (found) {
    const rows = ESSENTIAL_CATEGORIES.map((cat): Row => {
      const l = locs.get(cat);
      return {
        category: CATEGORY_LABELS[cat],
        status: l ? "found" : "not_found",
        url: l?.url ?? null,
        date: day(l?.verified_at ?? l?.found_at),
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
  const total = rowsOf<{ n: number; read_at: string | null }>(mCount)[0];
  const meetingSources = rowsOf<SummarySourceRow>(mAll);
  const platform = meetingSources[0];
  const meetingRows = shownMeetings(rowsOf<Row & { upcoming: number }>(mRows)).map(
    screenMeetingRow,
  );
  const next = rowsOf<{ date: string; body: string }>(mNext)[0];
  const nextMeeting = next ? screenMeetingRow(next) : null;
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
    day(total?.read_at),
    meetingRows,
    "No meetings on a platform we read (Legistar, CivicClerk, AgendaCenter).",
    {
      total: total?.n ?? 0,
      all_url: platform?.portal_url ?? null,
      ...summary,
      upcoming: { ...summary.upcoming, window_days: UPCOMING_WINDOW_DAYS },
    },
  );
  sections.push(meetingsSection);

  // Officials: office titles only
  const t = rowsOf<{ title: string; checked: string | null; source: string }>(titles);
  sections.push(
    section(
      "officials",
      "Officials",
      t.length
        ? `Office records (${[...new Set(t.map((x) => x.source))].join(", ")}), office titles only`
        : "Office records",
      day(
        t
          .map((x) => x.checked ?? "")
          .sort()
          .at(-1) || null,
      ),
      t.map((x) => ({ office_title: x.title })),
      "No office records read yet (Legistar office records, rosters).",
    ),
  );

  // Finance (Census stores thousands of dollars)
  const f = rowsOf<{
    data_year: number | null;
    fiscal_year_end: string | null;
    total_revenue: number | null;
    total_expenditure: number | null;
    debt_outstanding: number | null;
    imputed: number;
    source: string;
    fetched_at: string;
  }>(fin)[0];
  const amounts = f && {
    total_revenue_usd: listedFinanceDollars(f.total_revenue),
    total_expenditure_usd: listedFinanceDollars(f.total_expenditure),
    debt_outstanding_usd: listedFinanceDollars(f.debt_outstanding),
  };
  const finSection = section(
    "finance",
    "Finance",
    f
      ? `Census survey of government finances${f.data_year ? `, survey year ${f.data_year}` : ""}`
      : "Census finance files",
    day(f?.fetched_at),
    f
      ? [
          {
            fiscal_year_ended: fiscalYearEnded(f.data_year, f.fiscal_year_end),
            data_year: f.data_year,
            ...amounts,
            imputed_by_census: f.imputed ? "yes" : "no",
          },
        ]
      : [],
    "No row for this government in the Census finance files we loaded.",
  );
  if (amounts && Object.values(amounts).includes(null)) finSection.note = FINANCE_NOT_LISTED_NOTE;
  if (f?.imputed)
    finSection.note = [finSection.note, "Census imputed every item in this record."]
      .filter(Boolean)
      .join(" ");
  sections.push(finSection);

  // Employment
  const e = rowsOf<{
    ft_employees: number;
    ft_payroll: number;
    pt_employees: number;
    pt_payroll: number;
    ft_employees_flag: string | null;
    ft_payroll_flag: string | null;
    pt_employees_flag: string | null;
    pt_payroll_flag: string | null;
    source: string;
    fetched_at: string;
  }>(emp)[0];
  const jobsYear =
    e && isCensusEmploymentSource(e.source) ? CENSUS_EMPLOYMENT_SOURCES[e.source].year : null;
  sections.push(
    section(
      "employment",
      "Employment",
      `Census survey of government employment and payroll${jobsYear ? `, March ${jobsYear}` : ""}`,
      day(e?.fetched_at),
      e
        ? [
            {
              survey_month: jobsYear ? `${jobsYear}-03` : null,
              full_time_employees: e.ft_employees,
              full_time_march_payroll_usd: e.ft_payroll,
              part_time_employees: e.pt_employees,
              part_time_march_payroll_usd: e.pt_payroll,
              estimated_by_census: employmentEstimated([
                e.ft_employees_flag,
                e.ft_payroll_flag,
                e.pt_employees_flag,
                e.pt_payroll_flag,
              ]),
            },
          ]
        : [],
      "No row for this government in the Census employment files we loaded.",
    ),
  );

  // Building permits: newest annual year and newest month
  const b = rowsOf<{ period: string; units: number; value: number; fetched_at: string }>(bps);
  const annual = b.filter((x) => /^\d{4}$/.test(x.period)).at(0);
  const monthly = b.filter((x) => /^\d{4}-\d{2}$/.test(x.period)).at(0);
  const bRows = [annual, monthly]
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .map((x): Row => ({ period: x.period, permitted_units: x.units, permit_value_usd: x.value }));
  sections.push(
    section(
      "building_permits",
      "Building permits",
      "Census Building Permits Survey",
      day(
        b
          .map((x) => x.fetched_at)
          .sort()
          .at(-1),
      ),
      bRows,
      "We found no permit office for this government in the Census Building Permits Survey. Another government, such as the county, may issue permits here.",
      bRows.length && gov.gov_type === "county"
        ? {
            note: "Counts permits in every city and town in the county, not only those the county itself issued.",
          }
        : {},
    ),
  );

  sections.push(bridgesSection(gov, files.bridges));

  // Drinking water
  const w = rowsOf<{
    name: string;
    pwsid: string;
    population_served: number | null;
    violations_5y: number;
    health_violations_5y: number;
    match_method: string | null;
    fetched_at: string;
  }>(water);
  const waterSection = section(
    "drinking_water",
    "Drinking water",
    "EPA Safe Drinking Water Information System",
    day(w[0]?.fetched_at),
    w.map((x) => ({
      system: x.name,
      pwsid: x.pwsid,
      population_served: x.population_served,
      violations_5y: x.violations_5y,
      health_based_violations_5y: x.health_violations_5y,
    })),
    "We have not linked an EPA water system to this government. That does not mean it has no water service: a nearby city, a district or a private company may run it, or homes may have wells.",
  );
  if (w.some((x) => x.match_method && x.match_method !== "exact_name")) {
    waterSection.note =
      "Matched to this government by name; the system may be run by a separate board.";
  }
  sections.push(waterSection);

  // Opioid payments
  const o = rowsOf<{
    settlement: string;
    round_label: string;
    round_date: string | null;
    amount_kind: string;
    amount_cents: number;
    fetched_at: string;
  }>(opioid);
  sections.push(
    section(
      "opioid_payments",
      "Opioid settlement payments",
      "Opioid settlement payment tables",
      day(o[0]?.fetched_at),
      o.map((x) => ({
        settlement: x.settlement,
        round: x.round_label,
        date: x.round_date,
        kind: x.amount_kind,
        amount_usd: x.amount_cents / 100,
      })),
      noOpioidPayments(gov.state),
    ),
  );

  return {
    id: gov.id,
    name: displayName(gov.name),
    topics: profileTopics(sections, found),
    gov_type: gov.gov_type,
    state: gov.state,
    state_name: stateName(gov.state),
    county_name: gov.county_name,
    population: gov.population,
    population_source: SOURCE_LABEL[gov.pop_source] ?? gov.pop_source,
    population_source_date: day(gov.pop_date),
    sections,
  };
}

/** The federal and national datasets the "What we have" block groups in one row, in page order. */
export const FEDERAL_TOPIC_PARTS: readonly { section: SectionId; word: string }[] = [
  { section: "finance", word: "finance" },
  { section: "employment", word: "jobs" },
  { section: "building_permits", word: "housing permits" },
  { section: "bridges", word: "bridges" },
  { section: "drinking_water", word: "water" },
  { section: "opioid_payments", word: "opioid payments" },
];

/**
 * "What we have, and from where": the civic essentials (Read when we copied records, Linked only
 * when we located the page, Not found yet otherwise) and the federal data, from the sections
 * already built, so the block can never claim more than the page shows.
 */
export function profileTopics(sections: readonly Section[], hasWebsite: boolean): Topic[] {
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
    detail: federal.length ? "federal data" : null,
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
         ORDER BY m.meeting_date DESC, m.id DESC LIMIT ${EXPORT_MEETINGS_MAX + 1}`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT s.id, s.portal_url, s.platform, s.last_fetched_at FROM meeting_sources s
         WHERE s.government_id = ?1 AND s.status = 'active'
           AND EXISTS (SELECT 1 FROM government_websites gw
                       WHERE gw.government_id = s.government_id AND gw.status = 'found'
                         AND gw.candidate_id = s.website_candidate_id)
           AND EXISTS (SELECT 1 FROM essential_locations el
                       WHERE el.id = s.essential_location_id AND el.verdict = 'confirmed')
         ORDER BY s.id LIMIT ${MEETING_SOURCES_MAX}`,
      )
      .bind(id),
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
    // meeting: a source never loaded, or loaded empty, is not a government "with meetings".
    key: "meetings",
    label: "with meetings",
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

/** How many governments each kind of data covers. Six or so indexed counts; the route caches it. */
export async function publicCoverage(db: D1Database): Promise<Coverage> {
  const out = await db.batch([
    db.prepare(`SELECT COUNT(*) n FROM governments WHERE is_active = 1`),
    ...COVERAGE_ITEMS.map((i) => db.prepare(i.sql)),
  ]);
  const n = (r: unknown): number => rowsOf<{ n: number }>(r)[0]?.n ?? 0;
  return {
    total: n(out[0]),
    items: COVERAGE_ITEMS.map((i, k) => ({ key: i.key, label: i.label, count: n(out[k + 1]) })),
  };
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
  { name: "sections", description: "One object per section below, always in the same order." },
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
      "Meetings only: per platform we read, its address, meetings we hold, read date, and boards it went quiet on.",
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
      { name: "url", description: "The official website, accepted after a live check." },
      { name: "found_by", description: "The source that first proposed the address." },
      { name: "http_status", description: "HTTP status the check got." },
      { name: "verified", description: "Date of the live check (YYYY-MM-DD)." },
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
    ],
  },
  {
    id: "officials",
    title: "Officials",
    columns: [{ name: "office_title", description: "An office title. Never a person's name." }],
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
       ORDER BY m.meeting_date DESC, m.id DESC LIMIT ${EXPORT_MEETINGS_MAX}`,
    )
    .bind(id)
    .all<Row>();
  return results.map(screenMeetingRow);
}

/** A section's export rows; an empty section exports one row saying what was checked. */
function sectionRows(s: Section, allMeetingRows: Row[]): Row[] {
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
