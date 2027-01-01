/**
 * Self-hosted meetings extractor (ADR 0026, Trial B): reads a government's own meetings page — the
 * copy layer-2 verification already stored in R2 (`essential_locations.evidence_r2_key`), never a
 * new fetch — and pairs its agenda / minutes / packet / video links with the meeting date their
 * link text, file name or row names. Rows go to `page_meeting_extractions` under
 * PAGE_EXTRACTOR_VERSION: unpublished, never fed into `meetings`, until hand checks
 * (`meeting_checks`) show the extractor meets the accuracy bar (ADR decision 3).
 *
 * A date is taken only when its source names exactly one: "Minutes of 10/1/26 approved 10/15/26"
 * gives no row, not a guessed one. Many self-hosted pages are hubs (links to sub-pages, an iframe,
 * a script calendar) and give none; they are counted, never crawled further.
 *
 * Linear parsing: indexOf scans and bounded regexes over a bounded slice of site-supplied HTML
 * (see robots-match.ts for what a backtracking regex did to a crawler).
 * @module
 */
import { recordFlowRun } from "./flow-runs.js";
import { PAGE_TITLE_MAX } from "./removed-names.js";
import { withSiteTakedowns } from "./takedowns.js";
import { pageBaseUrl } from "./html.js";
import {
  EARLIEST_SANE_MEETING_DATE,
  bodyName,
  isStateCode,
  latestSaneMeetingDate,
  meetingTenant,
} from "./meetings.js";

/** `page_meeting_extractions.extractor_version` this code writes. Bump it when the rules change. */
export const PAGE_EXTRACTOR_VERSION = "page-v19";
/** The oldest version whose rows may still be public: earlier ones were replaced everywhere. */
const OLDEST_PUBLIC_VERSION = 18;
/**
 * The versions a page's rows may be public under, newest first: `current` and every one before it
 * down to page-v18. Worked out from the number, so a version change cannot forget the rows it
 * replaces.
 */
export function publicPageVersions(current: string = PAGE_EXTRACTOR_VERSION): string[] {
  const n = Number(/^page-v(\d{1,4})$/.exec(current)?.[1] ?? NaN);
  if (!(n >= OLDEST_PUBLIC_VERSION)) throw new Error(`not a public page version: ${current}`);
  return Array.from({ length: n - OLDEST_PUBLIC_VERSION + 1 }, (_, i) => `page-v${n - i}`);
}
/** The same as an SQL list, for `method IN (...)`. */
export const PUBLIC_PAGE_VERSIONS_SQL = publicPageVersions()
  .map((v) => `'${v}'`)
  .join(", ");

/**
 * SQL: row `p` belongs to its page's current reading, the newest stored one. After a version change
 * a page keeps showing its older rows until its reading under the new version is stored
 * (storePageRows stores all of it or nothing), so a change never empties the public rows. A new
 * reading that finds no meeting stores no row and leaves the older ones, as a re-read does within
 * one version. Each version costs one index seek a row (migration 0022's key).
 */
function currentReading(versions: readonly string[]): string {
  const held = (v: string) =>
    `EXISTS (SELECT 1 FROM page_meeting_extractions n
                 WHERE n.essential_location_id = p.essential_location_id
                   AND n.extractor_version = '${v}')`;
  const oldest = versions.at(-1)!;
  const newer = versions.slice(0, -1);
  return newer.length === 0
    ? `p.extractor_version = '${oldest}'`
    : `p.extractor_version = CASE ${newer.map((v) => `WHEN ${held(v)} THEN '${v}'`).join("\n               ")}
               ELSE '${oldest}' END`;
}

/** `page_meeting_extractions.date_source`, most to least direct. */
export const PAGE_DATE_SOURCES = ["link_text", "file_name", "heading"] as const;
export type PageDateSource = (typeof PAGE_DATE_SOURCES)[number];
/** flow_runs.status of the `meetings_page_extract` flow (one run per location read). */
export const PAGE_EXTRACT_OUTCOMES = ["extracted", "no_meetings", "no_evidence"] as const;
export type PageExtractOutcome = (typeof PAGE_EXTRACT_OUTCOMES)[number];
export const MEETINGS_PAGE_EXTRACT_FLOW = "meetings_page_extract";
/** `source_snapshots.source` under which a verification page is registered when first read. */
export const EVIDENCE_SNAPSHOT_SOURCE = "essentials_evidence";

/** Most of a page read (bytes of HTML), links looked at, and rows kept per page. */
export const MAX_PAGE_HTML = 3_000_000;
const MAX_LINKS = 5_000;
export const MAX_PAGE_ROWS = 1_000;
/** Most locations one POST /admin/meetings/extract reads (each is one R2 read). */
export const MAX_PAGE_EXTRACT_BATCH = 25;
export const PAGE_EXTRACT_BATCH = 10;
/** How far before a link its row (table row, list item, paragraph) may start. */
const ROW_WINDOW = 1_200;
/** How many headings the "Agenda Meeting" check (page-v17) looks back for one naming a kind. */
const KIND_HEADING_LOOKBACK = 40;
const MAX_LINK_HTML = 4_000;

type LinkKind = "agenda" | "packet" | "minutes" | "video";

/** One meeting a page lists, as the extractor reads it. */
export interface PageMeeting {
  meetingDate: string;
  body: string | null;
  /** The text of the link the row rests on (its agenda's, else its first). */
  title: string | null;
  agendaUrl: string | null;
  minutesUrl: string | null;
  videoUrl: string | null;
  dateSource: PageDateSource;
  /** 0..1: how directly the page states the date and the kind of each link. */
  confidence: number;
}

export interface PageExtraction {
  meetings: PageMeeting[];
  /** Links that name a kind (agenda, minutes, ...) and so were looked at. */
  documentLinks: number;
  /** ... of which named more than one date where the date was read, so gave no row. */
  ambiguous: number;
  /** ... of which named no date at all. */
  undated: number;
}

// ── Dates ─────────────────────────────────────────────────────────────────────────────────

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const MDY_NAME_RE = new RegExp(
  `(?<![a-z])(${MONTH})\\.?\\s{0,3}(\\d{1,2})(?:st|nd|rd|th)?(?!\\d),?\\s{0,3}(\\d{4})(?!\\d)`,
  "gi",
);
const DMY_NAME_RE = new RegExp(
  `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s{1,3}(${MONTH})\\.?,?\\s{1,3}(\\d{4})(?!\\d)`,
  "gi",
);
const MDY_NUM_RE = /(?<![\d.])(\d{1,2})([/._-])(\d{1,2})\2(\d{4}|\d{2})(?![\d])/g;
const YMD_NUM_RE = /(?<!\d)((?:19|20)\d{2})([-._])(\d{1,2})\2(\d{1,2})(?!\d)/g;
/** File names only: 11232026 (MMDDYYYY), 20261123 (YYYYMMDD), 112326 (MMDDYY). */
const COMPACT_RE = /(?<!\d)(\d{8}|\d{6})(?!\d)/g;
const MAX_DATE_SCAN = 400;

function ymd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * An upload stamp: YYYYMMDD then an 8-digit time (HHMMSScc), "agenda20261014_11285014" (Warner,
 * Wheeler). The date half is the upload day, not the meeting's; the time half is no date at all.
 */
const STAMP_DATE_RE = /^(?:19|20)\d{6}$/;
const STAMP_TIME_AFTER_RE = /^[_-]\d{8}(?!\d)/;
const STAMP_DATE_BEFORE_RE = /(?<!\d)(?:19|20)\d{6}[_-]$/;
/**
 * A year glued to a short word just before the run: "2013ag20250214" (Warner's 2013 August
 * minutes). A year set off by a separator is the file's own label ("Minutes_2025_01142025",
 * "2024_PC_12172024"): kept.
 */
const YEAR_BEFORE_RE = /(?<!\d)(?:19|20)\d{2}[a-z]{1,3}[_-]?$/i;
/** A Canon scanner's file-name prefix, "CCF" or "CCF_", right before the run. */
const SCAN_PREFIX_BEFORE_RE = /(?<![a-z])ccf[_-]?$/i;
/** A month name glued right before the run ("october122026"). */
const MONTH_NAME_BEFORE_RE = new RegExp(`(?<![a-z])(?:${MONTH})$`, "i");
/** A hex hash token (Wix "4768e89d17c6424790b71699db68c2d5", Webflow): its digits are no date. */
const HEX_TOKEN_RE = /^[0-9a-f]{16,}$/i;

/**
 * A compact digit run (t[start..end)) that is part of an upload stamp, a hash or a longer id rather
 * than a meeting's date (page-v4). A date followed by a short id ("_02252026-2039"), a meeting time
 * ("_1830", "_183000") or a Unix upload time ("070924-1720544815") is kept.
 */
function isStampRun(t: string, start: number, end: number): boolean {
  const run = t.slice(start, end);
  if (STAMP_DATE_RE.test(run) && STAMP_TIME_AFTER_RE.test(t.slice(end, end + 10))) return true;
  // t is at most MAX_DATE_SCAN long: the whole prefix keeps the lookbehinds honest.
  const before = t.slice(0, start);
  if (run.length === 8 && STAMP_DATE_BEFORE_RE.test(before)) return true;
  if (YEAR_BEFORE_RE.test(before)) return true;
  // page-v13: a scanner's stamp ("CCF11172021", Pendergrass GA's October minutes scanned 11/17),
  // or a day and year glued after a month name ("october122026agenda": Oct 12, Sopchoppy FL).
  if (SCAN_PREFIX_BEFORE_RE.test(before)) return true;
  if (run.length === 6 && MONTH_NAME_BEFORE_RE.test(before)) return true;
  let a = start;
  let b = end;
  while (a > 0 && /[0-9a-z]/i.test(t[a - 1]!)) a--;
  while (b < t.length && /[0-9a-z]/i.test(t[b]!)) b++;
  return HEX_TOKEN_RE.test(t.slice(a, b)) && /[a-f]/i.test(t.slice(a, b));
}

/**
 * A time of day right after a file-name date (page-v7): a scanner's or an upload's clock, not the
 * meeting's. "2020-08-14-21-57" (Chardon: its July 29, 2020 agenda), "Scan_2024_01_09_07_32_03",
 * "Xerox_Scan_2026-11-03_12.39.10_PM". A meeting's own time is on a quarter hour with no seconds
 * ("agenda-2026-11-03-19-00", "-18-45"), so it is kept.
 */
const SEPARATED_TIME_AFTER_RE =
  /^[-_. ](?:[01]\d|2[0-3])[-_.:]([0-5]\d)(?:[-_.:]([0-5]\d))?(?![\d])/;
/** The same after a compact date: "MX-3110N_20260921_120641"; "_183000" (6:30 pm) is a time. */
const COMPACT_TIME_AFTER_RE = /^[-_ ](?:[01]\d|2[0-3])[0-5]\d([0-5]\d)(?!\d)/;

/**
 * Whether the file name goes on, after the date t[start..end), with a clock time (see above). A
 * scanner writes a four-digit year; after a short date, "12-01-26" or "_120126" is more likely a
 * second date ("minutes-11-03-26-12-01-26") than a clock, so it is one only when it is no date.
 */
function clockAfter(t: string, start: number, end: number): { stamp: boolean; length: number } {
  const after = t.slice(end, end + 12);
  const longYear = /(?:19|20)\d{2}/.test(t.slice(start, end));
  const sep = SEPARATED_TIME_AFTER_RE.exec(after);
  if (sep) {
    const quarter = ["00", "15", "30", "45"].includes(sep[1]!);
    if (quarter && (sep[2] === undefined || sep[2] === "00")) return { stamp: false, length: 0 };
    const [h, m, sec] = sep[0].slice(1).split(/[-_.:]/);
    if (!longYear && sec !== undefined && ymd(year2(sec), Number(h), Number(m)) !== null) {
      return { stamp: false, length: 0 };
    }
    return { stamp: true, length: sep[0].length };
  }
  const compact = COMPACT_TIME_AFTER_RE.exec(after);
  if (compact && compact[1] !== "00" && end - start === 8) {
    return { stamp: true, length: compact[0].length };
  }
  return { stamp: false, length: 0 };
}

const year2 = (y: string): number => (y.length === 2 ? 2000 + Number(y) : Number(y));
const monthOf = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

/** Dates written with a month name: "June 4, 2025", "4th June 2025". */
function monthNameDates(t: string): string[] {
  const out: string[] = [];
  for (const m of t.matchAll(MDY_NAME_RE)) {
    const d = ymd(Number(m[3]), monthOf(m[1]!), Number(m[2]));
    if (d) out.push(d);
  }
  for (const m of t.matchAll(DMY_NAME_RE)) {
    const d = ymd(Number(m[3]), monthOf(m[2]!), Number(m[1]));
    if (d) out.push(d);
  }
  return out;
}

/** "Sept 12-16, 2022", "July-8-12-2024": a span of days in one month. */
const DAY_SPAN_RE = new RegExp(
  `(?<![a-z])(${MONTH})\\.?[-_\\s]{0,3}(\\d{1,2})\\s?[-_\\u2013]\\s?(\\d{1,2}),?[-_\\s]{1,3}(20\\d{2})(?!\\d)`,
  "gi",
);
/**
 * page-v19: the first day of each span of days a text names. A week's minutes ("Sept 12-16, 2022
 * Commissioner Minutes") is filed under the day the week's meetings began.
 */
function spanStartsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.slice(0, MAX_DATE_SCAN).matchAll(DAY_SPAN_RE)) {
    const [month, from, to] = [monthOf(m[1]!), Number(m[2]), Number(m[3])];
    const d = month !== from && from < to ? ymd(Number(m[4]), month, from) : null;
    if (d && ymd(Number(m[4]), month, to)) out.push(d);
  }
  return out;
}

const MONTH_BEFORE_RE = new RegExp(`(?<![a-z])(${MONTH})[-_.\\s]{1,3}$`, "i");
/**
 * page-v19: whether the number at `at` follows a month name it is not the number of: a span of
 * days ("Final-Agenda-December-11-15-2023.pdf", Mineral County MT's week), not November 15. Asked
 * for four-digit years only: "Notice-of-Dec.-4-21-25" is April 21 (Hudson Falls NY).
 */
function spanAfterMonth(t: string, at: number, month: number, day: number): boolean {
  const m = MONTH_BEFORE_RE.exec(t.slice(Math.max(0, at - 14), at));
  return m !== null && monthOf(m[1]!) !== month && month < day;
}

/**
 * The distinct valid dates a text names (bounded). `compact` also reads digit runs (file names
 * only: in prose they are phone numbers and ids).
 */
export function datesIn(text: string, compact = false): string[] {
  const t = text.slice(0, MAX_DATE_SCAN);
  const found = new Set<string>();
  const add = (d: string | null) => {
    if (d) found.add(d);
  };
  for (const d of monthNameDates(t)) add(d);
  // File names only (page-v7): a date followed by a clock time is a stamp, and so is the time.
  const stampSpans: [number, number][] = [];
  const stamped = (start: number, end: number): boolean => {
    if (!compact) return false;
    const clock = clockAfter(t, start, end);
    if (clock.stamp) stampSpans.push([start, end + clock.length]);
    return clock.stamp;
  };
  for (const m of t.matchAll(YMD_NUM_RE)) {
    if (stamped(m.index, m.index + m[0].length)) continue;
    add(ymd(Number(m[1]), Number(m[3]), Number(m[4])));
  }
  // A YYYY-MM-DD run also matches M-D-YY inside it ("2026-11-24" holds "26-11-24"): skip those.
  const ymdSpans = [...t.matchAll(YMD_NUM_RE)].map((m) => [m.index, m.index + m[0].length]);
  const inStamp = (i: number) => stampSpans.some(([a, b]) => i >= a && i < b);
  for (const m of t.matchAll(MDY_NUM_RE)) {
    if (ymdSpans.some(([a, b]) => m.index >= a! && m.index < b!)) continue;
    if (m[4]!.length === 4 && spanAfterMonth(t, m.index, Number(m[1]), Number(m[3]))) continue;
    if (inStamp(m.index) || stamped(m.index, m.index + m[0].length)) continue;
    add(ymd(year2(m[4]!), Number(m[1]), Number(m[3])));
  }
  if (compact) {
    for (const m of t.matchAll(COMPACT_RE)) {
      const s = m[1]!;
      const end = m.index + s.length;
      if (isStampRun(t, m.index, end)) continue;
      if (inStamp(m.index) || stamped(m.index, end)) continue;
      if (s.length === 8) {
        add(ymd(Number(s.slice(4)), Number(s.slice(0, 2)), Number(s.slice(2, 4))));
        if (/^(?:19|20)/.test(s))
          add(ymd(Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6))));
      } else {
        add(ymd(2000 + Number(s.slice(4)), Number(s.slice(0, 2)), Number(s.slice(2, 4))));
      }
    }
  }
  return [...found];
}

/**
 * Every date a file name names, for the link-text guard (page-v7): its own dates (datesIn,
 * compact) plus month-name dates spelled with hyphens or underscores ("May-28-2025-Committee-of-
 * the-Whole", "July-9-2020-BoardMeetingMinutes"), which a file-name date never reads.
 */
function fileNameDates(file: string): string[] {
  // A bare number is a document id ("/DocumentCenter/View/102125"), as in fileContradictsDate.
  if (/^\s*\d+\s*$/.test(file)) return [];
  const spaced = monthNameDates(file.slice(0, MAX_DATE_SCAN).replace(/[-_]+/g, " "));
  return [...new Set([...datesIn(file, true), ...spaced, ...spanStartsIn(file)])];
}

/**
 * A posting word just before a date ("Posted on June 13, 2022", "Last updated: 11/3/26", "Date
 * added 11/3/2026"): that date is when the document went up, not the meeting's (page-v5: Goodrich's
 * ProudCity cards dated every agenda by its upload day).
 */
const postedBefore = (words: string) =>
  new RegExp(
    `\\b(?:${words})(?:\\s{1,3}date)?(?:\\s{1,3}(?:on|at))?\\s{0,3}[:\\-–]?\\s{0,3}(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\\.?,?\\s{1,3})?$`,
    "i",
  );
const POSTED_WORDS = "posted|published|uploaded|updated|modified|added|created";
const POSTED_BEFORE_RE = postedBefore(POSTED_WORDS);
/**
 * Posting words and the page-v16 revision words: Hiram GA's link "Work Session Agenda amended
 * 04.24.23" is the April 25 meeting's agenda (amended the day before).
 */
const REVISED_BEFORE_RE = postedBefore(`${POSTED_WORDS}|amended|revised`);
const POSTED_LOOKBACK = 60;

/**
 * `text` with every date a posting word introduces blanked out; other dates are kept. With
 * `revisions`, a date after "amended" or "revised" is blanked too (page-v16, link text only).
 * Elsewhere it is kept: a document's "Agenda - Revised Monday, September 8, 2025" or "Minutes
 * Amended August 15, 2022" names its meeting, and a row's own revision date is still a second
 * date against its file's (Bland County VA, page-v14).
 */
export function withoutPostedDates(text: string, revisions = false): string {
  const before = revisions ? REVISED_BEFORE_RE : POSTED_BEFORE_RE;
  let out = text;
  for (const re of [YMD_NUM_RE, MDY_NAME_RE, DMY_NAME_RE, MDY_NUM_RE]) {
    const cur = out;
    out = cur.replace(re, (match: string, ...rest: unknown[]) => {
      const at = rest[rest.length - 2] as number;
      return before.test(cur.slice(Math.max(0, at - POSTED_LOOKBACK), at)) ? " " : match;
    });
  }
  return out;
}

/** "11 22 2022": month, day and a four-digit year set apart by spaces (page-v19), not "Wards 1 2 2024". */
const MDY_SPACED_RE =
  /(?<!\b(?:wards?|phases?|districts?|precincts?|zones?|areas?|lots?|units?|items?|sections?) )(?<![\d./#$-])(\d{1,2}) (\d{1,2}) (20\d{2})(?!\d)/gi;
/** "15-September-2026", tightly joined. "3 - March 2024" is a list number before a month. */
const DMY_JOINED_RE = new RegExp(`(?<![a-z0-9])(\\d{1,2})([-_])(${MONTH})\\2(\\d{4})(?!\\d)`, "gi");

/**
 * page-v19: the dates a link's text names in a file name's spelling, read only when datesIn finds
 * none in it: "January-14-2025 Meeting Minutes" (Port Clinton OH, whose files also carry the day
 * they were posted) and "CC Agenda 11 22 2022" (Guadalupe CA, posting days beside the links).
 * Before, the posting day dated the meeting. A span of days gives its first (spanStartsIn). A date
 * after a posting or revision word is not read, nor is a number that repeats the month
 * ("03-March-2024", a sorting number as often as a day).
 */
export function spacedDatesIn(text: string): string[] {
  const raw = text.slice(0, MAX_DATE_SCAN).replace(/_/g, " ");
  const found = new Set<string>();
  const read = (t: string, re: RegExp, date: (m: RegExpMatchArray) => string | null) => {
    for (const m of t.matchAll(re)) {
      const at = m.index ?? 0;
      if (REVISED_BEFORE_RE.test(t.slice(Math.max(0, at - POSTED_LOOKBACK), at))) continue;
      const d = date(m);
      if (d) found.add(d);
    }
  };
  read(raw.replace(/-+/g, " "), MDY_NAME_RE, (m) =>
    ymd(Number(m[3]), monthOf(m[1]!), Number(m[2])),
  );
  read(raw, MDY_SPACED_RE, (m) =>
    spanAfterMonth(raw, m.index ?? 0, Number(m[1]), Number(m[2]))
      ? null
      : ymd(Number(m[3]), Number(m[1]), Number(m[2])),
  );
  read(text.slice(0, MAX_DATE_SCAN), DMY_JOINED_RE, (m) =>
    Number(m[1]) === monthOf(m[3]!) ? null : ymd(Number(m[4]), monthOf(m[3]!), Number(m[1])),
  );
  return found.size > 0 ? [...found] : [...new Set(spanStartsIn(text))];
}

/** A year in a file name; "1900hrs" is a time (page-v13). */
const FILE_YEAR_RE = /(?<!\d)((?:19|20)\d{2})(?!\d)(?![-_ ]?hrs(?![a-z]))/gi;
const FILE_MONTH_RE = new RegExp(`(?<![a-z])(${MONTH})(?![a-z])`, "gi");
/** "2-2023", "11_2019": a month and a year with no day (a full date would be a file_name date). */
const FILE_MONTH_YEAR_RE =
  /(?<!(?:page|part|vol|no|number|item|section|rev|v)[-_. ]?)(?<!(?<![a-z])(?:law|resolution|res|ordinance|ord|case|bill|permit)[-_. ]?)(?<![\d][-_. ]?)(?<!\d)(\d{1,2})[-_. ]((?:19|20)\d{2})(?!\d)/gi;
/** A word opening like a month, maybe misspelt ("Feburary-"), right before a number. */
const MONTHISH_BEFORE_RE =
  /(?<![a-z])(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-_. ]$/i;
/**
 * A leading two-digit year: "23-annual-meeting" (13..99 then a word), "10dec-minutes". An ordinal
 * or street number ("18th-ave") is none.
 */
const LEAD_YEAR_RE = new RegExp(
  `^(\\d{2})(?!st|nd|rd|th)(?:[-_ ]?(?=[a-z])|(?=(?:${MONTH})))`,
  "i",
);
/** A token of hex digits with letters in it (a Wix or CDN hash): it names no year or month. */
const HEX_WORD_RE = /(?<![0-9a-z])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}(?![0-9a-z])/gi;

/**
 * Whether a document's file name contradicts the date its row names (page-v5). Only heading dates
 * are tested: the row's date column may belong to a later meeting than the document it links
 * (Franklin's 4/16/2024 annual meeting row links "23-annual-meeting.pdf", the 2023 minutes up for
 * approval), or be a month shown as its 1st (Elk Mound's "financial-audit-notice-2-2023" under
 * 1/1/2023). A file that names years, none of them the row's or the next (a budget or fiscal
 * year: "2026-budget-hearing" on 11/14/2025), or names one month other than the row's, gives no
 * row.
 */
export function fileContradictsDate(file: string, date: string, leadYear = true): boolean {
  // A bare number is a document id ("/DocumentCenter/View/2019"), no year.
  if (/^\s*\d+\s*$/.test(file)) return false;
  const name = file.slice(0, MAX_DATE_SCAN).replace(HEX_WORD_RE, " ");
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const years = new Set<number>();
  const months = new Set<number>();
  for (const m of name.matchAll(FILE_YEAR_RE)) years.add(Number(m[1]));
  let proseMay = false;
  for (const m of name.matchAll(FILE_MONTH_RE)) {
    // "may" is a month beside a number ("may-2025", "may_12") or another month
    // ("may-agenda-and-april-minutes"), not in prose ("meeting-may-be-recorded").
    if (
      m[1]!.toLowerCase() === "may" &&
      !/\d[-_. ]?$/.test(name.slice(Math.max(0, m.index - 2), m.index)) &&
      !/^[-_. ]?\d/.test(name.slice(m.index + 3, m.index + 5))
    ) {
      proseMay = true;
      continue;
    }
    months.add(monthOf(m[1]!));
  }
  if (proseMay && months.size > 0) months.add(5);
  for (const m of name.matchAll(FILE_MONTH_YEAR_RE)) {
    const mm = Number(m[1]);
    // page-v13: the row's day and year ("Feburary-11-2025-...": a misspelt month) are no month.
    if (mm === day && Number(m[2]) === year && MONTHISH_BEFORE_RE.test(name.slice(0, m.index))) {
      continue;
    }
    if (mm >= 1 && mm <= 12) months.add(mm);
  }
  // page-v13: link-text dates skip it: "17-agenda.pdf" is as often an item number.
  const lead = leadYear ? LEAD_YEAR_RE.exec(name) : null;
  if (lead) {
    const yy = Number(lead[1]);
    const monthNext = new RegExp(`^\\d{2}(?:${MONTH})`, "i").test(name);
    // page-v13: "12aug26", "03sept26": a day, a month and a two-digit year, no leading year.
    const dayMonthYear = new RegExp(`^\\d{2}(?:${MONTH})[a-z]{0,6}\\d{2}(?!\\d)`, "i").test(name);
    // 13..99 cannot be a month; it is no year when it is the row's day or after next year.
    const asYear = 2000 + yy;
    if (
      !dayMonthYear &&
      ((yy >= 13 && yy !== day && asYear <= year + 1) || (yy <= 12 && monthNext))
    ) {
      years.add(asYear);
    }
  }
  if (years.size > 0 && !years.has(year) && !years.has(year + 1)) return true;
  return months.size === 1 && !months.has(month);
}

/**
 * A page whose row dates are mostly the 1st shows months, not meetings, as dates (Elk Mound: 13 of
 * its 32 heading dates). At least this many distinct heading dates on the 1st, and this share of
 * all distinct heading dates (about 1 in 30 would be on the 1st by chance).
 */
const PLACEHOLDER_FIRSTS = 3;
const PLACEHOLDER_SHARE = 0.25;

// ── HTML ──────────────────────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
};

function decode(text: string): string {
  return text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, (all, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : " ";
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}

function textOf(html: string): string {
  return decode(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s{0,3}=\\s{0,3}(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(
    tag,
  );
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

/** Sorted start offsets of every match of `re` in `html`. */
function offsets(html: string, re: RegExp): number[] {
  return [...html.matchAll(re)].map((m) => m.index);
}

/** The index of the last offset in `sorted` below `pos`, or -1. */
function indexBefore(sorted: number[], pos: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < pos) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** The last offset in `sorted` below `pos`, or -1. */
function lastBefore(sorted: number[], pos: number): number {
  const i = indexBefore(sorted, pos);
  return i < 0 ? -1 : sorted[i]!;
}

/** "September 2024": a month and a year with no day, as a card title names its meeting. */
const MONTH_YEAR_RE = new RegExp(
  `(?<![a-z])(${MONTH})\\.?,?\\s{0,3}((?:19|20)\\d{2})(?!\\d)`,
  "gi",
);

/** The months ("2024-09") a text names as a month and a year. */
function monthYearsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(MONTH_YEAR_RE)) {
    out.add(`${m[2]}-${String(monthOf(m[1]!)).padStart(2, "0")}`);
  }
  return out;
}

/** How far after a card's title its date line may run. */
const CARD_META_WINDOW = 300;

// ── Links ─────────────────────────────────────────────────────────────────────────────────

const VIDEO_HOST_RE =
  /(?:^|\.)(?:youtube\.com|youtu\.be|vimeo\.com|cablecast\.tv|swagit\.com|granicus\.com|facebook\.com)$/i;
// Video last: "Neighborhood Watch Committee Minutes" is minutes; a link only a video names is one.
const KIND_RES: [LinkKind, RegExp][] = [
  ["minutes", /\b(?:minutes|mins|record\s{1,3}of\s{1,3}proceedings)\b/i],
  ["packet", /\b(?:packets?|supporting\s{1,3}documents?|backup)\b/i],
  ["agenda", /\b(?:agendas?|agn)\b/i],
  ["video", /\b(?:video|recording|watch|livestream)\b|\.mp4\b/i],
];
/** Link text that says nothing but "open it" or a date: its kind may come from its heading. */
const BARE_TEXT_RE =
  /^(?:(?:download|view|open|read|click|here|pdf|doc|docx|file|link|document|\(|\)|-|—|:|\.|,|\||\s)+)?$/i;
/** A heading names a body when it names one of these (and is no catch-all: bodyName). */
const BODY_WORD_RE =
  /\b(?:council|board|commission|commissioners|committee|trustees|authority|district|assembly|selectmen|aldermen|zoning|planning)\b/i;
/** Words around a body name in a heading: "2026 Town Council", "Board of Trustees Regular Meetings". */
const HEADING_LEAD_RE =
  /^(?:\s|[-–—:|,&]|\b(?:past|previous|upcoming|current|recent|minutes|agendas?|meetings?|and|for|of|from|the|(?:19|20)\d{2})\b)+/i;
/**
 * "Monthly Town Board", "Regular Monthly Village Board", "Next Board": these words lead a body
 * name only when a body word follows ("Special Events Committee" keeps its "Special").
 */
const ADJ_LEAD_RE =
  /^(?:next|monthly|regular|special)\s{1,3}(?=(?:(?:next|monthly|regular|special)\s{1,3}){0,3}(?:town|village|city|county|common|board|council|commission|township)\b)/i;
const HEADING_TRAIL_RE =
  /(?:\s|[-–—:|,&]|\b(?:agendas?|minutes|packets?|meetings?|regular|and|archives?|(?:19|20)\d{2})\b)+$/i;
/** Words that make a dated bold row label one meeting's title ("Special Meeting - 12/18/2024"). */
const MEETING_WORD_RE = /\b(?:meetings?|special|regular|sessions?|workshops?|hearings?)\b/i;
/**
 * Documents that are no meeting's, named by their link text or file name: a job posting filed as
 * a "Packet" (Sherry), an election's Type A notice in an "Agendas" library (Goodrich).
 */
const NON_MEETING_RE =
  /\b(?:position[\s_-]{1,3}announcement|job[\s_-]{1,3}(?:posting|opening)s?|help[\s_-]{1,3}wanted|now[\s_-]{1,3}hiring|type[\s_-]{1,3}a[\s_-]{1,3}notice|notice[\s_-]{1,3}of[\s_-]{1,3}(?:spring|fall|general|primary|partisan)?[\s_-]{0,3}election|sample[\s_-]{1,3}ballots?)(?![a-z])/i;
/** A body name ends in the body's noun ("Planning & Zoning Commission", "Board of Trustees"). */
const BODY_END_RE =
  /\b(?:council|board|commission|commissioners|committee|trustees|authority|district|assembly|selectmen|aldermen)$/i;
/** ... and a heading naming one meeting ("Special Joint Board Meeting ...") is no body. */
const MEETING_TITLE_RE =
  /\b(?:special|joint|regarding|re|hearings?|sessions?|workshops?|retreat|details|roster|video|call|zoom|watch|join|how|instructions)\b/i;
/** A date in link text that bounds a range ("Agendas after Aug. 16, 2022") dates no meeting. */
const RANGE_RE = /\b(?:after|before|since|prior\s{1,3}to|through|thru|until|starting|onward)\b/i;
/** An archive file: a bundle of documents, no one document (page-v15). */
const ARCHIVE_PATH_RE = /\.(?:zip|rar|7z|tar|gz|tgz)$/i;
const DOC_PATH_RE =
  /\.(?:pdf|docx?|mp4|mp3)$|\/documentcenter\/view\/|\/viewfile\/|\/archive\.aspx|\/filestream|\/files\/|\/uploads\//i;
/**
 * A link to a document in a table row's earlier cells (page-v14): the row is a grid of meetings,
 * so those cells' dates are other meetings'. Read on lower-cased HTML.
 */
const GRID_DOC_LINK_RE =
  /<a\b[^>]*\bhref\s*=\s*["']?[^"'>\s]*(?:\.(?:pdf|docx?)(?:[?#][^"'>\s]*)?["'\s>]|\/documentcenter\/view\/|\/viewfile\/)/;

/** A separator after a cancellation in a label: what follows may be another entry. */
const ENTRY_SEPARATOR_RE = /[–—|;•]|\s-\s/;
const MONTH_WORD_RE = new RegExp(`(?<![a-z])(${MONTH})(?![a-z])`, "gi");

/**
 * Whether a link's row label says its own meeting (on `date`) was cancelled: it names a
 * cancellation and no other meeting. Another is a dated entry after a separator ("1/5
 * CANCELLED – 1/19"), another date ("April 8, 2024 Cancelled <a>April 22, 2024</a>": Jackson
 * Center) or another month ("January (meeting cancelled) – <a>February</a>": Oconto Falls). A
 * reason or nothing after it ("- CANCELLED - lack of quorum", "(CANCELED) –") is its own.
 */
function labelCancels(label: string, date: string): boolean {
  const m = CANCELLED_RE.exec(label);
  if (!m) return false;
  const after = label.slice(m.index + m[0].length);
  const sep = ENTRY_SEPARATOR_RE.exec(after);
  if (sep) {
    const rest = after.slice(sep.index);
    if (datesIn(rest).length > 0 || new RegExp(MONTH_WORD_RE.source, "i").test(rest)) {
      return false;
    }
  }
  if (datesIn(label).some((d) => d !== date)) return false;
  const month = Number(date.slice(5, 7));
  for (const w of withoutDates(label).matchAll(MONTH_WORD_RE)) {
    if (monthOf(w[1]!) !== month) return false;
  }
  return true;
}

/** Link text naming a month ("August", "Aug.") or a date: the link dates itself. */
const SELF_DATED_RE = new RegExp(
  `(?<![a-z])(?:${MONTH})(?![a-z])|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}`,
  "i",
);

/** Most characters of a row's label (its words before a link) read. */
const MAX_LABEL = 300;
/** Words a row label may hold around a body's name and still name no other body. */
const LABEL_WORDS = new Set(
  (
    "session sessions work workshop workshops worksession hearing hearings public call called " +
    "joint budget annual organizational reorganizational reorganization emergency executive " +
    "closed open study retreat combined continued adjourned recessed full whole business working " +
    "voting a an at to in on with by"
  ).split(" "),
);
/** A body's noun in a row label ("Beer Board", "Personnel Committee", "Board of Trustees"). */
const LABEL_BODY_RE =
  /\b(?:council|board|commission|commissioners|committee|trustees|authority|district|assembly|selectmen|aldermen)\b/g;
/**
 * The governing board's names: a "Village Board" is its "Board of Trustees", a "Township Board"
 * its "Board of Supervisors", a "Board of Commissioners" its "County Commission".
 */
const GOVERNING_WORDS = new Set(
  "board trustees trustee supervisors supervisor commissioners commission selectmen aldermen".split(
    " ",
  ),
);
/**
 * What a board is about: "Audrey Pack Memorial Library", "SC Tourism and Events" (Spring City TN).
 * Alone in a label it names that board, unless it is a place or a topic ("Regular Meeting at the
 * Library", "Public Hearing - Sewer Rates").
 */
const LABEL_SUBJECT_RE =
  /\b(?:librar(?:y|ies)|tourism|parks?|recreation|cemetery|airport|housing|beer|historic(?:al)?|utilit(?:y|ies)|police|pension|harbor|sewer|wastewater|tree|arts|ethics|personnel|museum)\b/g;
/** Words that make a subject a place or a topic, not a board. */
const SUBJECT_TOPIC_RE = /\b(?:hearings?|forum|input|rates?|ordinance|fees?|project|plan)\b/;
const SUBJECT_PLACE_BEFORE_RE =
  /\b(?:at|in|on|for|re|regarding|about|from|to|near)(?: the)?(?: [a-z]+){0,2} $/;
/**
 * Words before a body's noun that name another board ("Planning Commission", "Finance
 * Committee"); any other word there is a place or the government ("Calhoun Board", "Smithville
 * Council").
 */
const BOARD_KIND_RE =
  /^(?:librar(?:y|ies)|tourism|parks?|recreation|cemetery|airport|housing|beer|historic(?:al)?|utilit(?:y|ies)|police|pension|harbor|sewer|wastewater|tree|arts|ethics|personnel|museum|planning|zoning|finance|water|streets?|roads?|propert(?:y|ies)|revitalization|development|economic|health|education|school|appeals|election|audit|insurance|safety|fire|rules|technology|it|legislative|transportation|traffic|buildings?|grounds|environmental|conservation|events|services|works|ordinance|review|advisory|redevelopment|increment|tif|downtown|senior|youth)$/;
/** One body noun, as a whole word (LABEL_BODY_RE is global, for matchAll only). */
const ONE_BODY_WORD_RE =
  /^(?:council|board|commission|commissioners|committee|trustees|authority|district|assembly|selectmen|aldermen)$/;
/** Most words before a body's noun read as its name ("Tax Increment Finance Authority"). */
const LABEL_QUALIFIERS = 3;

/** "commissioners" and "commission", "trustees" and "trustee" are one word here. */
const stem = (w: string) => w.replace(/(?:ers|s)$/, "");

/**
 * The body a row gets (page-v12): its heading's, unless the row's own label names another board.
 * One table under "Board of Commissioners Agendas Minutes" lists every board's meetings, each row
 * naming its own ("Audrey Pack Memorial Library", "SC Tourism and Events", "SC Beer Board
 * Meeting": Spring City TN). Another board is a body noun the heading's body lacks (the governing
 * board's names are one: board, trustees, supervisors, commissioners), a board kind before that
 * noun ("Beer Board", "Planning Commission") or "of X" after it ("Board of Zoning Appeals"), or a
 * board's subject standing alone ("Library"). It gives no body (could not tell), never the
 * heading's, and `group` keeps that board's documents apart. A place or the government's name
 * ("Calhoun Board", "Town of Pine Mountain Council"), or no body at all, keeps the heading's.
 */
function rowBody(body: string | null, label: string): { body: string | null; group: string } {
  const keep = { body, group: body ?? "" };
  if (body === null || label === "") return keep;
  const norm = (t: string) =>
    ` ${t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()} `;
  const words = norm(withoutDates(label));
  const own = norm(body);
  const ownWords = [...own.matchAll(WORD_RE)].map(([w]) => w);
  const ownStems = new Set(ownWords.map(stem));
  const kept = words.indexOf(own);
  // The board's own name: the label without dates, kind words and numbers ("Library Board").
  const name = [...words.matchAll(WORD_RE)]
    .map(([w]) => w)
    .filter((w) => !NEUTRAL_WORDS.has(w) && !LABEL_WORDS.has(w) && !/\d/.test(w))
    .join(" ");
  const other = { body: null, group: `\u0001${name}` };
  if (kept >= 0) {
    // A label holding the heading's body keeps it, unless a board kind stands right before it:
    // "Library Board of Trustees", "Fire
    // District Board of Commissioners", "Youth Council".
    const prev = words.slice(0, kept).trim().split(" ").pop() ?? "";
    const kind = BOARD_KIND_RE.test(prev) || ONE_BODY_WORD_RE.test(prev);
    return kind && !ownStems.has(stem(prev)) ? other : keep;
  }
  const governing = ownWords.some((w) => GOVERNING_WORDS.has(w));
  const plain = (w: string) => NEUTRAL_WORDS.has(w) || LABEL_WORDS.has(w) || /\d/.test(w);
  let nouns = 0;
  for (const m of words.matchAll(LABEL_BODY_RE)) {
    nouns++;
    const noun = m[0];
    if (!ownStems.has(stem(noun)) && !(governing && GOVERNING_WORDS.has(noun))) return other;
    const before = words.slice(0, m.index).trim().split(" ").filter(Boolean);
    for (let k = before.length - 1, n = 0; k >= 0 && n < LABEL_QUALIFIERS; k--, n++) {
      const w = before[k]!;
      if (plain(w) || ONE_BODY_WORD_RE.test(w)) break;
      if (BOARD_KIND_RE.test(w) && !ownStems.has(stem(w))) return other;
    }
    const after = /^ of (?:the )?([a-z]+)/.exec(words.slice(m.index + noun.length));
    const x = after?.[1];
    if (x && !plain(x) && !GOVERNING_WORDS.has(x) && !ownStems.has(stem(x))) return other;
  }
  if (nouns === 0) {
    for (const m of words.matchAll(LABEL_SUBJECT_RE)) {
      if (ownStems.has(stem(m[0]))) continue;
      if (SUBJECT_TOPIC_RE.test(words) || SUBJECT_PLACE_BEFORE_RE.test(words.slice(0, m.index))) {
        continue;
      }
      return other;
    }
  }
  return keep;
}

/** Words a heading may hold and still say nothing about whose meetings follow it. */
const NEUTRAL_WORDS = new Set(
  (
    "agenda agendas minutes packet packets meeting meetings material materials document " +
    "documents archive archives video videos recording recordings audio file files download " +
    "downloads view pdf and of the for past previous upcoming current recent older archived " +
    "approved draft regular special schedule schedules calendar notice notices center " +
    "cancelled canceled postponed rescheduled updated revised amended noon " +
    "monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur " +
    "thurs fri sat sun " +
    "year years month months quarter january february march april may june july august " +
    "september october november december jan feb mar apr jun jul aug sep sept oct nov dec"
  ).split(" "),
);
const WORD_RE = /[a-z0-9]+/g;

/** A time of day in a title: "6:30 pm", "at 7 p.m.", "@ 5:30PM MST", "at Noon". */
const TIME_RE =
  /(?:(?:\bat|@)\s{0,3})?(?:\b\d{1,2}(?::\d{2})?\s{0,3}[ap]\.?m\b\.?|\bnoon\b)(?:\s{0,3}\b[a-z]{1,2}[sd]?t\b)?/gi;

/** `text` without its dates and times ("Town Board November 5, 2026 6:30 pm" -> "Town Board"). */
function withoutDates(text: string): string {
  return text
    .replace(TIME_RE, " ")
    .replace(MDY_NAME_RE, " ")
    .replace(DMY_NAME_RE, " ")
    .replace(MDY_NUM_RE, " ")
    .replace(YMD_NUM_RE, " ");
}

/**
 * A heading the body lookback may pass over: years, numbers ("Q4", "1st") and kind words only
 * ("2026 Regular Meetings", "Agendas & Minutes"). Any other heading belongs to the links below
 * it: it names their body or none.
 */
function isNeutralHeading(text: string): boolean {
  for (const [w] of text.toLowerCase().matchAll(WORD_RE)) {
    if (!NEUTRAL_WORDS.has(w) && !/\d/.test(w)) return false;
  }
  return true;
}

function kindOf(text: string): LinkKind | null {
  for (const [kind, re] of KIND_RES) if (re.test(text)) return kind;
  return null;
}

/**
 * "MTG-MIN", "meeting_min": minutes abbreviated after a meeting word, in file names only (page-v12,
 * Swayzee IN's "2026-MARCH-MTG-MIN.pdf"). A bare "min" names nothing ("2026-JAN-MIN-WAGE").
 */
const MEETING_MIN_RE = /\b(?:mtgs?|meetings?)[\s_-]{0,3}min\b/i;

/**
 * The kind a file name (its "_" read as spaces) names. page-v15: letters and digits run together
 * are read apart, so "AGENDA7522" names an agenda (Momence IL's agendas sit in a /minutes/ folder
 * under bare dates, and the folder made them minutes).
 */
function fileKindOf(file: string): LinkKind | null {
  const words = file.replace(/_/g, " ").replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/gi, " ");
  return kindOf(words) ?? (MEETING_MIN_RE.test(words) ? "minutes" : null);
}

/**
 * A cancelled meeting (page-v12): "Notice of Cancellation", "CANCELLED", "Meeting-Canceled". Its
 * document is a notice, never the meeting's agenda (Star Valley AZ, Bogue NC), and a meeting that
 * did not happen gets no row. Rescheduled or postponed meetings are kept.
 */
const CANCELLED_RE = /(?<![a-z])cancel(?:l?ed|l?ations?)(?![a-z])/i;

/** Document types that are no meeting kind: a heading or folder naming one is no agenda's. */
const OTHER_DOC_RE =
  /\b(?:memorand(?:um|a|ums)?|resolutions?|ordinances?|notices?|reports?|newsletters?)(?![a-z])/i;
/** Video, as a heading or folder names it ("Neighborhood Watch Committee Agendas" names none). */
const VIDEO_WORD_RE = /\b(?:videos?|recordings?|livestreams?)(?![a-z])/i;

/**
 * The one meeting kind a heading or URL folder names (page-v11): null when it names no meeting
 * kind (a "Notice:" label, a "Treasurer's Report" heading, a "Public Notices" folder: passed over),
 * "mixed" when it names a kind and another document type ("Agendas & Minutes", Eaton's
 * "Memorandum’s, Agenda’s and Video", "Notices and Agendas"). An agenda packet is one type.
 */
function soleKindOf(text: string): LinkKind | "mixed" | null {
  const kinds = new Set<LinkKind>();
  for (const [kind, re] of KIND_RES) if (kind !== "video" && re.test(text)) kinds.add(kind);
  if (VIDEO_WORD_RE.test(text)) kinds.add("video");
  if (kinds.has("packet")) kinds.delete("agenda");
  if (kinds.size === 0) return null;
  return kinds.size === 1 && !OTHER_DOC_RE.test(text) ? [...kinds][0]! : "mixed";
}

/**
 * The one kind a document URL's folders name, deepest folder first: ".../Agendas & Minutes/Land
 * Use Board Meeting Agendas/2018/x.pdf" is an agenda (Jamesburg), ".../Agendas and Minutes/2021/
 * x.pdf" is "mixed" (Lakesite), a path naming no meeting kind is null. The file name is not read
 * here. A malformed escape keeps the folder's valid ones decoded ("Agendas%20and%20Minutes%2").
 */
function folderKindOf(url: URL, read = (t: string) => t): LinkKind | "mixed" | null {
  const folders = url.pathname.split("/").slice(0, -1);
  for (let i = folders.length - 1; i >= 0; i--) {
    const folder = folders[i]!.replace(/%[0-9a-f]{2}/gi, (esc) => {
      try {
        return decodeURIComponent(esc);
      } catch {
        return " "; // one byte of a multi-byte character
      }
    });
    const named = soleKindOf(read(folder.replace(/[_+]/g, " ")));
    if (named !== null) return named;
  }
  return null;
}

/** Link text that opens with "Agenda" and a date: "Agenda (2014-01-13) ...", "Agenda_2014-06-26_...". */
const OPENS_AGENDA_DATE_RE = /^\W{0,3}agendas?(?![a-z])[^a-z0-9]{0,3}\d/i;
/**
 * A link's visible text closing on a parenthesis that is one kind word: "(Agenda)", "[Minutes]",
 * "(Agenda) (PDF)".
 */
const TRAILING_KIND_RE =
  /[([]\s{0,3}(agendas?|minutes)\s{0,3}[)\]](?:\s{0,3}[([]\s{0,3}pdf\s{0,3}[)\]])?\W{0,3}$/i;
/** "Agenda & Minutes", "Agenda – Draft Minutes", "AGENDA MINUTES": one document holding both. */
const COMBINED_RE =
  /\bagendas?[^a-z0-9]{0,5}(?:(?:and|draft|approved|amended)[^a-z0-9]{0,5})?(?:minutes|mins)\b/i;

/**
 * The kind a link names. Minutes win over agenda (a "Neighborhood Watch Committee Minutes"),
 * except (page-v9) for visible text that opens with "Agenda" and a date and says "Minutes" only
 * later, where the file name does not say minutes: Jacinto City's agendas carry a description
 * ("Agenda (2014-01-13) City of Jacinto City Special Session Meeting Minutes ..."). Everything
 * else keeps minutes: "Village Board Agenda ... Minutes" (Bellwood, minutes files), a meeting
 * named "Agenda Setting Meeting" or "Agenda Meeting" (Clinton; NJ work sessions), and a combined
 * "Agenda & Minutes" / "AGENDA MINUTES" document (Arp, Lovington: the file holds the minutes).
 * The title and aria-label are not read here: a section name there ("Agendas and Minutes") says
 * nothing about this link.
 */
function linkKindOf(said: string, shown: string, file: string): LinkKind | null {
  // page-v16: a kind in a closing parenthesis names the document ("Minutes for October 26, 2026
  // (Agenda)": Union City PA's posted agenda, listed beside that meeting's minutes). The visible
  // text: a title or aria-label appended to it in `said` would hide its end.
  const tail = TRAILING_KIND_RE.exec(shown || said)?.[1];
  if (tail) return kindOf(tail);
  const kind = kindOf(said);
  if (
    kind === "minutes" &&
    OPENS_AGENDA_DATE_RE.test(shown) &&
    !COMBINED_RE.test(shown) &&
    fileKindOf(file) !== "minutes"
  )
    return "agenda";
  return kind;
}

/**
 * page-v13: whether a document's file name names the other kind than the slot its link fills
 * (Rockdale IL's Minutes column linking "8-meeting-agenda-04182023.pdf", the meeting's agenda).
 * The page and the file disagree and only the document can tell which is right (Brook Park's
 * "08-18-26_council_minutes.pdf" was the agenda; Windsor's "Minutes" link was too), so the link
 * fills neither. An agenda packet is an agenda. A file naming no kind, both kinds ("previous-
 * meeting-minutes-...-agenda") or one combined document ("Agenda-and-Minutes") contradicts nothing.
 */
function fileContradictsKind(file: string, kind: LinkKind, shown: string): boolean {
  if (!file || kind === "video") return false;
  // An "Agenda Meeting" / "Agenda Setting Session" is a meeting's name (NJ work sessions), and
  // "Agenda-Mtg" may be one: neither names the document's kind.
  // page-v15: letters and digits read apart, as in fileKindOf ("AGENDA7522" names an agenda).
  const words = file
    .replace(/[_+-]/g, " ")
    .replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/gi, " ")
    .replace(AGENDA_MEETING_RE, " ");
  // A link the page calls "Agenda & Minutes" (Lovington IL's "...-agenda-mtg.pdf") is one document.
  if (COMBINED_RE.test(words) || COMBINED_RE.test(shown)) return false;
  const family = (k: LinkKind) => (k === "packet" ? "agenda" : k);
  const named = new Set<string>();
  for (const [k, re] of KIND_RES) if (k !== "video" && re.test(words)) named.add(family(k));
  if (MEETING_MIN_RE.test(words)) named.add("minutes");
  return named.size === 1 && !named.has(family(kind));
}

const AGENDA_MEETING_RE =
  /\bagendas?\s{1,3}(?:(?:setting|work|review)\s{1,3})?(?:meetings?|mtgs?|sessions?)\b/gi;

/**
 * page-v17: whether a link says "agenda" only inside a meeting's name ("Agenda Meeting - 9/2/25",
 * "Agenda-Meeting-9-2-25.pdf"): with "Agenda Meeting" / "Agenda Setting Session" read out of its
 * text and file name, neither names a kind. Such a link may be that meeting's agenda (East Deer
 * PA's "March-9-2023-Agenda-meeting.docx") or its minutes (Lawrence County TN's), so it is read
 * as an agenda only where nothing on the page says otherwise.
 */
function withoutAgendaMeeting(text: string): string {
  return text.replace(AGENDA_MEETING_RE, " ");
}

function namesAgendaOnlyAsMeeting(said: string, file: string): boolean {
  const out = withoutAgendaMeeting;
  const words = file.replace(/[_+.-]/g, " ").replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/gi, " ");
  const named = out(said) !== said || out(words) !== words;
  return named && kindOf(out(said)) === null && (!file || fileKindOf(out(words)) === null);
}

/**
 * page-v13: the meeting types a row label, link text or file name names. "Special Events
 * Committee" names no special meeting: a type is a meeting's ("Special Board Meeting", "REG-MTG",
 * "COW", "Work Session"). Public hearings, closed sessions and reorganization or emergency
 * meetings are left out: they are held inside or as any of these.
 */
const MEETING_TYPES: [string, RegExp][] = [
  ["special", /\bspecial (?:[a-z]+ ){0,3}?(?:meetings?|mtgs?|sessions?)\b/],
  ["regular", /\b(?:regular|reg) (?:[a-z]+ ){0,3}?(?:meetings?|mtgs?|sessions?)\b/],
  ["whole", /\bcommittee of (?:the )?whole\b|\bcow\b/],
  ["work", /\b(?:work|study) ?sessions?\b|\bworkshops?\b/],
];
/** Types one meeting can be both of: a workshop is often held as a special meeting (Mikado MI). */
export const COMPATIBLE_TYPES: ReadonlySet<string> = new Set(["special work", "work special"]);

export function meetingTypes(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return new Set(MEETING_TYPES.filter(([, re]) => re.test(` ${words} `)).map(([t]) => t));
}

/**
 * page-v13: whether a document's file name names another meeting type than its row label or
 * link text, and none of theirs: Riverdale IL's "COMMITTEE OF WHOLE MEETING" row whose Minutes
 * column links "SPECIAL-MEETING-MINUTES-7-12-22.pdf", the special board meeting's (the site
 * paired two meetings in one row). A side naming no type ("Village Board Meeting", "View",
 * "MINUTES-7-12-22") contradicts nothing.
 */
function fileContradictsType(file: string, claimed: string): boolean {
  if (!file) return false;
  const fileTypes = meetingTypes(file);
  if (fileTypes.size === 0) return false;
  const types = meetingTypes(claimed);
  if ([...fileTypes].some((t) => types.has(t))) return false;
  return [...fileTypes].some((f) => [...types].some((c) => !COMPATIBLE_TYPES.has(`${f} ${c}`)));
}

/** The decoded file name a document link names (its last path segment, or `dn=`), no extension. */
function fileName(url: URL): string {
  let name = url.searchParams.get("dn") ?? url.pathname.split("/").pop() ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep it encoded
  }
  // "+" is a space; "_" is kept, so "Agenda_2026_11_24" still reads as a date (YMD_NUM_RE).
  return name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/\+/g, " ");
}

interface DocLink {
  kind: LinkKind;
  url: string;
  text: string;
  date: string;
  dateSource: PageDateSource;
  confidence: number;
  body: string | null;
  /**
   * What groups the link with others of its date: its body, or (page-v12) the name its row label
   * gives another body when that took the heading's away, so two boards' documents on one date
   * stay two meetings.
   */
  group: string;
  /** Where the link's row (table row, list item, ...) starts: links in one row are one meeting. */
  row: number;
  /** page-v13: its file names another meeting type than its row label or text (fileContradictsType). */
  offType: boolean;
  /**
   * page-v17: an agenda only by a meeting's name ("Agenda Meeting - 9/2/25") under a folder or
   * heading naming minutes only: kept only beside its meeting's own minutes link.
   */
  nameOnlyUnderMinutes: boolean;
}

/**
 * Meetings a self-hosted page lists. Pure: the caller stores the rows. `pageUrl` resolves
 * relative links; `now` bounds sane dates (EARLIEST_SANE_MEETING_DATE .. latestSaneMeetingDate).
 */
export function extractPageMeetings(
  html: string,
  pageUrl: string,
  now: Date = new Date(),
): PageExtraction {
  const page = html.slice(0, MAX_PAGE_HTML);
  const latest = latestSaneMeetingDate(now);
  const sane = (d: string) => d >= EARLIEST_SANE_MEETING_DATE && d <= latest;
  const rowStarts = offsets(page, /<(?:tr|li|p|dt|dd|article|h[1-6])\b/gi);
  // <strong>/<b> are inline labels as often as headings: "Time:", "Regular Meeting", "CANCELLED".
  const headings: { at: number; end: number; text: string; inline: boolean; link: boolean }[] = [];
  for (const m of page.matchAll(
    /<(h[1-6]|strong|b|caption|summary|legend)\b[^>]{0,500}>([\s\S]{0,400}?)<\/\1\s*>/gi,
  )) {
    const inline = /^(?:strong|b)$/i.test(m[1]!);
    // A bold link ("<strong><a>Planning Board</a></strong>", Germantown) names no body; it may
    // still name the kind of the bare links below it ("<strong><a>Agendas</a></strong>").
    const link = inline && /<a[\s>]/i.test(m[2]!);
    const text = textOf(m[2]!);
    if (text) headings.push({ at: m.index, end: m.index + m[0].length, text, inline, link });
  }
  const headingAt = headings.map((h) => h.at);
  /** The nearest heading before `pos` that `test` accepts (looking back at most 8 headings). */
  const heading = (pos: number, test: (t: string) => boolean, max = 8): string | null => {
    for (let i = indexBefore(headingAt, pos), n = 0; i >= 0 && n < max; i--, n++) {
      if (test(headings[i]!.text)) return headings[i]!.text;
    }
    return null;
  };
  // Tags in any case ("<A href=..."): offsets in the lower-cased copy are the page's offsets.
  const lower = page.toLowerCase();
  // Block rows a bold label can sit in (headings are rows for dates, not for labels).
  const blockRows: { at: number; tag: string }[] = [];
  for (const m of page.matchAll(/<(tr|li|p|dt|dd|article)\b/gi)) {
    blockRows.push({ at: m.index, tag: m[1]!.toLowerCase() });
  }
  const blockAt = blockRows.map((r) => r.at);
  /** The innermost block row still open at `at`, if one started within ROW_WINDOW. */
  const openRowAt = (at: number): { at: number; tag: string } | null => {
    const i = indexBefore(blockAt, at);
    if (i < 0) return null;
    const row = blockRows[i]!;
    if (row.at < at - ROW_WINDOW) return null;
    return new RegExp(`</${row.tag}\\s*>`).test(lower.slice(row.at, at)) ? null : row;
  };
  /** Whether `row` (open at `from`) closes before `to`, counting nested rows of its tag. */
  const closesBefore = (tag: string, from: number, to: number): boolean => {
    if (to - from > ROW_WINDOW * 3) return true;
    let depth = 0;
    for (const m of lower.slice(from, to).matchAll(new RegExp(`<(/?)${tag}(?=[\\s>])`, "g"))) {
      if (m[1]) {
        if (depth === 0) return true;
        depth--;
      } else depth++;
    }
    return false;
  };
  /** A bold element that is its parent's only content ("<p><strong>Town Board</strong>:</p>"). */
  const standsAlone = (h: { at: number; end: number }): boolean =>
    /<(?!\/|br\b)[a-z][^<>]{0,300}>\s*$/i.test(page.slice(Math.max(0, h.at - 300), h.at)) &&
    /^[\s:.,;\-–—]*<\//.test(page.slice(h.end, h.end + 50));
  /**
   * The body the link's own section or card heading names. The lookback passes only what names
   * nothing: years and kind words ("2026 Regular Meetings", "Agendas & Minutes"), long notes,
   * and bold labels that name no body or label another row. The first other heading decides:
   * its body, or null. Looking further (page-v1) gave Mountain Village's "Intergovernmental
   * Worksessions" section and Crestone's "Work Session Notice" cards the body of the section or
   * card before them.
   */
  const bodyFrom = (pos: number, rowStart: number): string | null => {
    for (let i = indexBefore(headingAt, pos), n = 0; i >= 0 && n < 8; i--, n++) {
      const h = headings[i]!;
      if (h.link) continue;
      // A dated title ("Town Board Agenda November 5, 2026") decides on its words.
      const words = withoutDates(h.text);
      const namesBody = BODY_WORD_RE.test(words);
      if (h.inline) {
        if (h.text.length > 80) continue;
        // A bold label in the link's own row (or a row holding it) speaks for the link. One in
        // another row labels that row ("<td><strong>Special Meeting - 12/18/2024</strong><br>
        // Documents: ...", Sherry), unless it stands alone there as a heading.
        const row = openRowAt(h.at);
        const ownRow = h.at >= rowStart || (row !== null && !closesBefore(row.tag, h.end, pos));
        if (!ownRow && row !== null && !standsAlone(h)) continue;
        if (!namesBody) {
          // "Special Meeting - 12/18/2024" over the link is that meeting's title: no body.
          const dated = words !== h.text;
          if (ownRow && dated && isNeutralHeading(words) && MEETING_WORD_RE.test(words)) {
            return null;
          }
          continue;
        }
      } else {
        if (h.text.length > 80) return null;
        if (isNeutralHeading(words)) continue;
        if (!namesBody) return null;
      }
      let name = words;
      for (let k = 0; k < 3; k++) {
        name = name.replace(HEADING_LEAD_RE, "").replace(ADJ_LEAD_RE, "");
      }
      name = name.replace(HEADING_TRAIL_RE, "").trim();
      if (!BODY_END_RE.test(name) || MEETING_TITLE_RE.test(name)) return null;
      return bodyName(name);
    }
    return null;
  };

  /** The first link starting at or after `pos`: its resolved href and what it says; or null. */
  const nextLink = (pos: number): { href: string; said: string } | null => {
    for (let k = 0, from = pos; k < 20; k++) {
      const at = lower.indexOf("<a", from);
      if (at < 0) return null;
      from = at + 2;
      if (!/^<a[\s>]/i.test(page.slice(at, at + 3))) continue;
      const end = page.indexOf(">", at);
      if (end < 0) return null;
      const tag = page.slice(at, end + 1);
      const href = attr(tag, "href");
      if (!href) continue; // an anchor (<a name="x">) is no link
      const shut = lower.slice(end, end + MAX_LINK_HTML).indexOf("</a");
      const text = shut < 0 ? "" : textOf(page.slice(end + 1, end + shut));
      try {
        const u = new URL(href.trim(), pageUrl);
        u.hash = "";
        const said = [text, attr(tag, "aria-label"), attr(tag, "title")].filter(Boolean).join(" ");
        return { href: u.toString(), said };
      } catch {
        return null;
      }
    }
    return null;
  };
  /**
   * page-v12: the link's own label, the words before it that are its entry's ("1/12/26 SC Tourism
   * and Events", "Regular Meeting - CANCELLED"). Only from a row still open at the link (a
   * Weebly "File Type: pdf" table row closed above its "Download File" link is none; a <p> is
   * closed by a block element too), from its last line break. In a table row: the link's own
   * cell before it, and the row's first cell when that holds no link (Spring City's "01/27/2026
   * SC Tourism and Events" cell). In a list item or paragraph: the words before the link, unless
   * an earlier link sits between (Oconto Falls' "January 8 – February (no meeting-canceled) –
   * March 12": the words between belong to February). Empty when none.
   */
  const rowLabel = (rowStart: number, inRow: boolean, at: number, cells: boolean): string => {
    if (!inRow) return "";
    const tag = /^<([a-z0-9]+)/.exec(lower.slice(rowStart, rowStart + 12))?.[1];
    if (!tag) return "";
    const span = lower.slice(rowStart, at);
    if (new RegExp(`</${tag}\\s*>`).test(span)) return "";
    if (
      tag === "p" &&
      /<(?:div|table|ul|ol|h[1-6]|section|article|p|blockquote|form)\b/.test(span.slice(2))
    ) {
      return "";
    }
    const from = Math.max(0, span.lastIndexOf("<br"));
    // One entry's words: those before its first link, when the links after it are separated
    // only by kind words and punctuation ("Library Board <a>Agenda</a> | <a>Minutes</a>").
    // Other words between links make the earlier link another entry (Oconto Falls).
    const entry = (start: number): string => {
      const seg = span.slice(start);
      const first = seg.search(/<a[\s>]/);
      if (first < 0) return textOf(page.slice(rowStart + start, at));
      const between = textOf(seg.slice(first).replace(/<a[\s>][\s\S]*?<\/a\s*>/g, " "));
      if (!isNeutralHeading(between) || /\d/.test(between)) return "";
      return textOf(page.slice(rowStart + start, rowStart + start + first));
    };
    if (tag !== "tr") return entry(from).slice(-MAX_LABEL);
    const cell = Math.max(span.lastIndexOf("<td"), span.lastIndexOf("<th"));
    // The row's other cells before the link's (date, title: "Feb 18, 2026 | Plan Commission
    // Meeting - Cancelled | <a>Agenda</a>"), unless the link names its own date: then they are
    // other entries of a grid.
    const others = cells && cell > 0 ? textOf(page.slice(rowStart, rowStart + cell)) : "";
    return `${others} ${entry(Math.max(from, cell, 0))}`.trim().slice(-MAX_LABEL);
  };

  /** Where the last skipped icon link closed, and its URL (the card signature, page-v10). */
  let icon: { close: number; url: string } | null = null;
  /**
   * The date on the line under a card's title: the link at `at` (closing at `close`) fills its
   * heading on its own, an icon link to the same URL came right before it (Lewis County's card),
   * and the element right after the heading holds that date and nothing else. Empty otherwise:
   * without the icon, a bare date under a title is as often the next card's or a post date.
   */
  const cardMetaDates = (at: number, close: number, rowStart: number, url: string): string[] => {
    if (!icon || icon.url !== url || at - icon.close > CARD_META_WINDOW) return [];
    // Nothing between the icon and the title: no other link, no text (a date above the title).
    const between = page.slice(icon.close + 4, rowStart);
    if (/<a\s[^>]*\bhref\s*=/i.test(between) || textOf(between) !== "") return [];
    const open = /^<(h[1-6])\b[^>]*>\s*$/i.exec(page.slice(rowStart, at));
    if (!open) return [];
    const after = /^<\/a\s*>\s*<\/(h[1-6])\s*>/i.exec(page.slice(close, close + 100));
    if (!after || after[1]!.toLowerCase() !== open[1]!.toLowerCase()) return [];
    // Only the element straight after the heading: its text up to the first closing tag. A card
    // whose date sits above its title ends at </div> here, before the next card's date.
    const from = close + after[0].length;
    const tail = page.slice(from, from + CARD_META_WINDOW);
    const lead = /^\s*(?:<(?!\/)[^<>]{0,300}>\s*)*([^<]*)<\//.exec(tail);
    if (!lead) return [];
    const line = decode(lead[1]!);
    // The line is a date and nothing else ("September 3, 2024"; a weekday or time may stand by).
    const rest = withoutDates(line)
      .replace(/\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b/gi, " ")
      .replace(/[\s,.:;@|\-–—()]+/g, "");
    return rest === "" ? datesIn(line) : [];
  };

  const links: DocLink[] = [];
  let documentLinks = 0;
  let ambiguous = 0;
  let undated = 0;
  let from = 0;
  for (let n = 0; n < MAX_LINKS; n++) {
    const at = lower.indexOf("<a", from);
    if (at < 0) break;
    from = at + 2;
    if (!/^<a[\s>]/i.test(page.slice(at, at + 3))) continue;
    const tagEnd = page.indexOf(">", at);
    if (tagEnd < 0) break;
    // Bounded: an unclosed <a> must not send every later link scanning to the end of the page.
    const within = lower.slice(tagEnd, tagEnd + MAX_LINK_HTML).indexOf("</a");
    if (within < 0) continue;
    const close = tagEnd + within;
    from = close;
    const tag = page.slice(at, tagEnd + 1);
    const href = attr(tag, "href");
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href.trim(), pageUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    url.hash = "";
    const shown = textOf(page.slice(tagEnd + 1, close));
    const said = [shown, attr(tag, "aria-label"), attr(tag, "title")].filter(Boolean).join(" ");
    // page-v10: an icon link with no text whose next link is the same document (Lewis County's
    // cards: icon, then the card's title link, then its date). The title link speaks for it; read
    // alone, the icon took the date of the card above it. An icon whose label names a date
    // ("June 4, 2025 Agenda"), or whose next link names no kind ("Regular Board Meeting"), still
    // speaks for itself.
    if (!shown && datesIn(said).length === 0) {
      const next = nextLink(close);
      if (next && next.href === url.toString() && kindOf(next.said) !== null) {
        icon = { close, url: next.href };
        continue;
      }
    }
    const file = DOC_PATH_RE.test(url.pathname) ? fileName(url) : "";
    const videoHost = VIDEO_HOST_RE.test(url.hostname);
    let kind =
      linkKindOf(said, shown, file) ??
      (file ? fileKindOf(file) : null) ??
      // A video host link is a meeting's video only when it says so or names its date ("11/3/26"):
      // a footer "YouTube" channel link is none (Keenesburg's dated itself from the footer).
      (videoHost && datesIn(said).length > 0 ? "video" : null);
    let fromHeading = false;
    if (!kind && (file || videoHost)) {
      // "1/12/26" or "Download PDF" (page-v11): the link says nothing of its kind, so it is the
      // one kind its deepest URL folder naming a type names ("/Minutes/2021/"), else the one kind
      // the nearest heading naming a document type names ("Agendas"). A folder or heading naming
      // several types
      // (Lakesite's "Agendas and Minutes/2021/November 16, 2021.pdf", a minutes file under
      // "COMMISSION MEETING AGENDAS"; Eaton's "Memorandum’s, Agenda’s and Video" over its
      // minutes) gives no kind and no row.
      const bare = said.replace(MDY_NUM_RE, " ").replace(MDY_NAME_RE, " ");
      if (BARE_TEXT_RE.test(bare.trim())) {
        let named = file ? folderKindOf(url) : null;
        if (named === null) {
          const h = heading(at, (t) => t.length <= 120 && soleKindOf(t) !== null);
          named = h ? soleKindOf(h) : null;
        }
        // A heading or folder of "Videos" types no PDF: only a media file or a video host's link.
        const media = !file || /\.(?:mp4|mp3)$/i.test(url.pathname);
        kind = named === "mixed" || (named === "video" && !media) ? null : named;
        fromHeading = kind !== null;
      }
    }
    if (!kind) continue;
    // page-v17: a link that says "agenda" only in a meeting's name ("Agenda Meeting - 9/2/25"),
    // under a folder or heading naming minutes only: the page and the link disagree (Lawrence
    // County TN's "Meeting Minutes" page: the Agenda Meeting's minutes, published in the agenda
    // slot). Settled after the loop: see nameOnlyUnderMinutes.
    let nameOnlyUnderMinutes = false;
    if (kind === "agenda" && !fromHeading && namesAgendaOnlyAsMeeting(said, file)) {
      // The meeting's name is read out of the folder and heading too ("Agenda Meeting Minutes").
      const sole = (t: string) => soleKindOf(withoutAgendaMeeting(t));
      let named = file
        ? folderKindOf(url, (t) => withoutAgendaMeeting(t.replace(/-/g, " ")))
        : null;
      if (named === null) {
        // Past month and year headings to the page's own title (page-v17 follow-up): Lawrence's
        // 2025 links sit 12+ month headings below "Meeting Minutes". A heading naming any kind
        // (or several) still stops the lookup first.
        const h = heading(at, (t) => t.length <= 120 && sole(t) !== null, KIND_HEADING_LOOKBACK);
        named = h ? sole(h) : null;
      }
      nameOnlyUnderMinutes = named === "minutes";
    }
    // page-v15: an archive (.zip) is a bundle, never one meeting's agenda or minutes: North
    // Bonneville WA's Packet column "05.11.2021-revised.zip" was published as the minutes.
    if (ARCHIVE_PATH_RE.test(url.pathname) && kind !== "video") continue;
    // The link's row: the table row, list item, paragraph ... it sits in. With no such tag close
    // before it (a page of <div>s), there is no row to read a date from: text before the link
    // may be the previous meeting's (a date after its own link).
    const tagStart = lastBefore(rowStarts, at);
    const inRow = tagStart >= 0 && tagStart >= at - ROW_WINDOW;
    const rowStart = inRow ? tagStart : at;
    // A link naming its own date or month ("August", "April 22, 2024") is a cell of a grid: the
    // row's first cell is another entry (Walpack NJ's "February-cancelled" beside "August").
    // page-v16: a revision date ("amended 04.24.23") does not make the link self-dated: the row's
    // own date still counts against the file's (a file named only "..._amended042423.pdf").
    const label = rowLabel(
      rowStart,
      inRow,
      at,
      !SELF_DATED_RE.test(withoutPostedDates(said, true)),
    );
    const fileWords = file.replace(/_/g, " ");
    if (NON_MEETING_RE.test(said) || NON_MEETING_RE.test(fileWords)) continue;
    if (CANCELLED_RE.test(said) || CANCELLED_RE.test(fileWords)) continue;
    // "Newsletter-11-03-2026.pdf" shown as "Agenda"; a "Newsletter Committee" agenda is kept.
    if (/^\W{0,3}newsletter(?!\s{0,3}committee)/i.test(fileWords || said)) continue;
    if (RANGE_RE.test(said)) continue;
    // Plain page links count only when the link itself says what it is.
    if (!file && !videoHost && kindOf(said) === null) continue;
    documentLinks++;
    const spaced = spacedDatesIn(said).filter(sane);
    const fileNamesOtherDate = (name: string, day: string): boolean => {
      if (!name) return false;
      const days = fileNameDates(name).filter(sane);
      return days.length > 0 ? !days.includes(day) : fileContradictsDate(name, day, false);
    };
    let date: string | null = null;
    let dateSource: PageDateSource | null = null;
    let unclear = false;
    const sources: [PageDateSource, string[]][] = [
      // page-v16: a revision date in link text is not the meeting's ("Work Session Agenda
      // amended 04.24.23", Hiram GA's April 25 agenda): the file name or row is read first, and
      // the revision date only when nothing else dates the link (the last source).
      ["link_text", datesIn(withoutPostedDates(said, true))],
      // A spaced date that is not the only one, or that the file name contradicts, is passed over:
      // the row keeps the date it has without it. Two readers dated 63 documents whose title and
      // file name disagree, and neither side wins by rule.
      ["link_text", spaced.length === 1 && !fileNamesOtherDate(file, spaced[0]!) ? spaced : []],
      ["file_name", file ? datesIn(file, true) : []],
      [
        "heading",
        inRow
          ? datesIn(withoutPostedDates(textOf(page.slice(rowStart, at))).slice(-MAX_DATE_SCAN))
          : [],
      ],
      // page-v10: a link that is its heading's whole content (a card's title) is dated by the
      // element right under the heading ("<h3><a>September 2024 Board Meeting</a></h3><div>
      // September 3, 2024</div>"), when the title names that month.
      ["heading", cardMetaDates(at, close, rowStart, url.toString())],
      // After the row's own date: a week's agenda in a dated row is that day's.
      ["file_name", spanStartsIn(file)],
      ["link_text", datesIn(withoutPostedDates(said))],
    ];
    const CARD_SOURCE = 4;
    let fromCard = false;
    for (const [i, [source, dates]] of sources.entries()) {
      const ok = dates.filter(sane);
      if (ok.length === 0) continue;
      if (ok.length > 1) unclear = true;
      else {
        date = ok[0]!;
        dateSource = source;
        fromCard = i === CARD_SOURCE;
      }
      break;
    }
    if (unclear) {
      ambiguous++;
      continue;
    }
    if (!date || !dateSource) {
      undated++;
      continue;
    }
    // A card's date line counts only when its title names that month ("September 2024 Board
    // Meeting" over "September 3, 2024"): a bare date under a post title is its upload date.
    if (fromCard) {
      if (!monthYearsIn(said).has(date.slice(0, 7))) {
        undated++;
        continue;
      }
    }
    // page-v12: a row label saying the meeting was cancelled ("SC Planning Commission -
    // CANCELLED DUE TO LACK OF QUORUM") gives no row, when the cancellation is the label's last
    // clause and the label names no other date: "January (meeting cancelled) – <a>February</a>"
    // (Oconto Falls) and "April 8, 2024 Cancelled <a>April 22, 2024</a>" (Jackson Center) are
    // another meeting's.
    if (labelCancels(label, date)) {
      documentLinks--; // counted nowhere, as a link naming its cancellation
      continue;
    }
    if (dateSource === "heading" && file && fileContradictsDate(file, date)) {
      undated++;
      continue;
    }
    // page-v14: a file date its own row contradicts. Bland County VA's row says 04/29/2021 and its
    // agenda file says 04-28-2021 (the agenda reads April 29): two dates, and only the document can
    // tell which is right, as with link text against a file name (page-v7). A row naming the
    // file's date, or no date, keeps it. Only the link's own entry counts (its row label, page-v12):
    // a closed row or an earlier entry before it is another meeting's. In a table row, the cells
    // before the link's own count only when none links a document: a grid row's earlier cells are
    // other meetings ("January 12, 2021<br><a>Agenda</a> | February 9, 2021<br><a>Agenda</a>").
    // Bland's date cell links only to the page's own anchor and still counts.
    if (dateSource === "file_name") {
      const span = lower.slice(rowStart, at);
      const cellAt = Math.max(span.lastIndexOf("<td"), span.lastIndexOf("<th"));
      const grid =
        inRow && cellAt > 0 && GRID_DOC_LINK_RE.test(span.slice(0, cellAt).replace(/\s+/g, " "));
      const own = grid ? rowLabel(rowStart, inRow, at, false) : label;
      const rowDates = datesIn(withoutPostedDates(own)).filter(sane);
      if (rowDates.length > 0 && !rowDates.includes(date)) {
        ambiguous++;
        continue;
      }
      // page-v15: link text naming a month and year the file's date is not in ("September 2025
      // Work Session Meeting Minutes" -> "09.25.18-Work-Session-...pdf", read as 2018-09-25 at New
      // Wilmington PA: the file says month.year.day). The page and the file disagree: no row.
      const named = monthYearsIn(said);
      if (named.size > 0 && !named.has(date.slice(0, 7))) {
        ambiguous++;
        continue;
      }
    }
    // page-v7: link text and file name that name different dates. One of them is wrong and only
    // the document can tell which ("December 15, 2025" -> 12-16-2025-Village-Board-Meetings.pdf,
    // the Dec 16 minutes; "June 4, 2025 Planning Commission Meeting Minutes" ->
    // May-28-2025-Committee-of-the-Whole.pdf): two dates, so no row.
    // page-v13: a file naming no date but another month, or only years that are neither the
    // link's nor the next, is another meeting's ("March 25, 2023" ->
    // "Auditor-s-April13-Final-Meeting-Agenda-2024.pdf", Huntington PA's April 13, 2024 agenda).
    if (dateSource === "link_text" && fileNamesOtherDate(file, date)) {
      ambiguous++;
      continue;
    }
    // page-v13: a file naming the other kind is another document than the page says (Rockdale
    // IL): the link fills no slot.
    if (fileContradictsKind(file, kind, shown)) {
      ambiguous++;
      continue;
    }
    const base = dateSource === "link_text" ? 0.9 : dateSource === "file_name" ? 0.75 : 0.6;
    links.push({
      kind,
      url: url.toString(),
      text: shown || said,
      date,
      dateSource,
      confidence: Math.round((base - (fromHeading ? 0.15 : 0)) * 100) / 100,
      ...rowBody(bodyFrom(at, rowStart), label),
      row: rowStart,
      offType: fileContradictsType(file, `${label} ${said}`),
      nameOnlyUnderMinutes,
    });
  }
  // page-v13: a link whose file names another meeting type than its row, beside one that does
  // not, is another meeting's document the site paired with this one (Riverdale IL's "COMMITTEE
  // OF WHOLE MEETING" row: COW-AGENDA-7-12-22 and SPECIAL-MEETING-MINUTES-7-12-22). Alone in its
  // row it keeps its date and kind (Macon County TN's "Regular Meeting" -> "COW Agenda 9-2-25").
  const fitting = new Set(links.filter((l) => !l.offType).map((l) => `${l.row}\u0000${l.date}`));
  const paired = links.filter((l) => !(l.offType && fitting.has(`${l.row}\u0000${l.date}`)));
  ambiguous += links.length - paired.length;
  links.splice(0, links.length, ...paired);
  // page-v17: an "Agenda Meeting" link under a minutes heading is that meeting's agenda when the
  // meeting has its own minutes link in the same page row (East Deer PA, Union County NJ list
  // both); alone it may be the minutes (Lawrence County TN), and only the document can tell: no
  // slot. Not any minutes that day: another committee's (Lawrence's EMS, 9/2/25) are no sign.
  // A heading is no row here: links under one month heading are many meetings (Lawrence's).
  const rowDate = (l: DocLink) => `${l.row}\u0000${l.date}`;
  const minuted = new Set(
    links
      .filter((l) => l.kind === "minutes" && !/^<h[1-6]\b/i.test(page.slice(l.row, l.row + 4)))
      .map(rowDate),
  );
  const settled = links.filter((l) => !l.nameOnlyUnderMinutes || minuted.has(rowDate(l)));
  ambiguous += links.length - settled.length;
  links.splice(0, links.length, ...settled);
  // Month placeholders (page-v5): heading dates on the 1st, on a page that dates by month. Only
  // row dates nothing else backs up count (page-v6): a row date that the same meeting's file name
  // or link text also names is a real date, and counting those diluted Elk Mound's share
  // (7 of 26 unbacked row dates on the 1st, but far fewer of all) below the bar.
  const key = (l: DocLink) => `${l.date}\u0000${l.group}`;
  const backed = new Set(links.filter((l) => l.dateSource !== "heading").map(key));
  const unbacked = links.filter((l) => l.dateSource === "heading" && !backed.has(key(l)));
  const headingDates = new Set(unbacked.map((l) => l.date));
  const firsts = [...headingDates].filter((d) => d.endsWith("-01")).length;
  const kept =
    firsts >= PLACEHOLDER_FIRSTS && firsts >= PLACEHOLDER_SHARE * headingDates.size
      ? links.filter(
          (l) => !(l.dateSource === "heading" && l.date.endsWith("-01") && !backed.has(key(l))),
        )
      : links;
  undated += links.length - kept.length;
  return { meetings: groupMeetings(kept), documentLinks, ambiguous, undated };
}

/**
 * One row per date and body. Links in one page row ("View Agenda", "Agenda PDF", "Minutes PDF")
 * are one meeting. A date whose agendas (or minutes, or videos) sit in more than one row is
 * several meetings: one row each, from that row's links only.
 */
function groupMeetings(links: DocLink[]): PageMeeting[] {
  const groups = new Map<string, DocLink[]>();
  for (const l of links) {
    const key = `${l.date}\u0000${l.group}`;
    const g = groups.get(key);
    if (g) {
      if (!g.some((x) => x.url === l.url)) g.push(l);
    } else groups.set(key, [l]);
  }
  const out: PageMeeting[] = [];
  const row = (date: string, body: string | null, parts: DocLink[]): PageMeeting => {
    const of = (k: LinkKind) => parts.find((p) => p.kind === k)?.url ?? null;
    const lead =
      parts.find((p) => p.kind === "agenda") ?? parts.find((p) => p.kind === "packet") ?? parts[0]!;
    const best = parts.reduce((a, b) => (b.confidence > a.confidence ? b : a));
    return {
      meetingDate: date,
      body,
      title: lead.text.slice(0, PAGE_TITLE_MAX) || null,
      agendaUrl: of("agenda") ?? of("packet"),
      minutesUrl: of("minutes"),
      videoUrl: of("video"),
      dateSource: best.dateSource,
      confidence: best.confidence,
    };
  };
  for (const parts of groups.values()) {
    const { date, body } = parts[0]!;
    const rowsOf = (k: LinkKind) =>
      new Set(parts.filter((p) => p.kind === k).map((p) => p.row)).size;
    const agendaRows = rowsOf("agenda") > 0 ? rowsOf("agenda") : rowsOf("packet");
    if (agendaRows <= 1 && rowsOf("minutes") <= 1 && rowsOf("video") <= 1) {
      out.push(row(date, body, parts));
    } else {
      const byRow = new Map<number, DocLink[]>();
      for (const p of parts) byRow.set(p.row, [...(byRow.get(p.row) ?? []), p]);
      for (const inRow of byRow.values()) out.push(row(date, body, inRow));
    }
    if (out.length >= MAX_PAGE_ROWS) break;
  }
  return out.slice(0, MAX_PAGE_ROWS).sort((a, b) => b.meetingDate.localeCompare(a.meetingDate));
}

// ── D1 + R2 ───────────────────────────────────────────────────────────────────────────────

export interface PageExtractInput {
  /** A state's code, or "" with `locationIds`. */
  state: string;
  /** Read these locations instead of a state's (the daily re-read, meetings-reread.ts). */
  locationIds?: number[];
  afterId: number;
  limit: number;
  /** Read and extract, return the rows, write nothing (no snapshot, no rows, no flow run). */
  dryRun: boolean;
}

export interface PageExtractLocation {
  location_id: number;
  government_id: string;
  url: string;
  outcome: PageExtractOutcome;
  snapshot_id: number | null;
  rows: number;
  inserted: number;
  document_links: number;
  ambiguous: number;
  undated: number;
  /** With `locationIds`: the links of the rows this read added, to be checked before they show. */
  new_links?: string[];
  /** Dry run only: what would be written. */
  meetings?: PageMeeting[];
}

export interface PageExtractResult {
  state: string;
  extractorVersion: string;
  dryRun: boolean;
  /** Confirmed own-site meetings locations read in this page (after v1-platform ones are left). */
  scanned: number;
  /** Own-site locations on a v1 platform (AgendaCenter): the loader reads those. */
  platform: number;
  /** Locations whose current rows came from the pages one step below: not read here. */
  bySubpages: number;
  byOutcome: Record<PageExtractOutcome, number>;
  rows: number;
  inserted: number;
  locations: PageExtractLocation[];
  nextAfterId: number | null;
}

/** The page rows come from: its government, its location, its address. */
export interface ExtractedPage {
  id: number;
  government_id: string;
  url: string;
}

interface LocationRow {
  id: number;
  government_id: string;
  url: string;
  evidence_r2_key: string | null;
  verified_at: string | null;
}

export function parsePageExtract(
  body: unknown,
): { ok: true; input: PageExtractInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const ids = b.location_ids;
  if (
    ids !== undefined &&
    (b.state !== undefined ||
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > MAX_PAGE_EXTRACT_BATCH ||
      !ids.every((n) => Number.isInteger(n) && n > 0))
  )
    return {
      ok: false,
      error: `location_ids must be 1–${MAX_PAGE_EXTRACT_BATCH} integers, without a state`,
    };
  const state = ids ? "" : typeof b.state === "string" ? b.state.toUpperCase() : null;
  if (state === null || (!ids && !isStateCode(state)))
    return { ok: false, error: "state must be a two-letter USPS code" };
  const afterId = b.after_id ?? 0;
  const limit = b.limit ?? PAGE_EXTRACT_BATCH;
  if (!Number.isInteger(afterId) || (afterId as number) < 0) {
    return { ok: false, error: "after_id must be a non-negative integer" };
  }
  if (
    !Number.isInteger(limit) ||
    (limit as number) < 1 ||
    (limit as number) > MAX_PAGE_EXTRACT_BATCH
  ) {
    return { ok: false, error: `limit must be an integer from 1 to ${MAX_PAGE_EXTRACT_BATCH}` };
  }
  if (b.dry_run !== undefined && typeof b.dry_run !== "boolean") {
    return { ok: false, error: "dry_run must be a boolean" };
  }
  return {
    ok: true,
    input: {
      state,
      ...(ids ? { locationIds: ids as number[] } : {}),
      afterId: afterId as number,
      limit: limit as number,
      dryRun: b.dry_run === true,
    },
  };
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `flow_runs.flow` of a read one step below a meetings page (meetings-subpages.ts). */
export const SUBPAGE_READ_FLOW = "meetings_subpage_read";

/** The source_snapshots id of a stored verification page, registering it on first read. */
async function evidenceSnapshot(
  db: D1Database,
  loc: LocationRow,
  key: string,
  data: ArrayBuffer,
  fetchedAt: string,
): Promise<number> {
  await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (r2_key) DO NOTHING`,
    )
    .bind(
      EVIDENCE_SNAPSHOT_SOURCE,
      loc.url,
      key,
      await sha256Hex(data),
      data.byteLength,
      fetchedAt,
      `essential_locations ${loc.id} verification page`,
    )
    .run();
  const row = await db
    .prepare(`SELECT id FROM source_snapshots WHERE r2_key = ?`)
    .bind(key)
    .first<{ id: number }>();
  if (!row) throw new Error(`snapshot for ${key} was not registered`);
  return row.id;
}

/** Columns bound per extraction row (multi-row inserts stay ≤ 96 bound parameters). */
const ROW_PARAMS = 15;
const ROWS_PER_STATEMENT = Math.floor(96 / ROW_PARAMS);

export async function insertRows(
  db: D1Database,
  loc: ExtractedPage,
  snapshotId: number,
  /** `pageUrl`: the page a row was read on, when it is not `loc.url`. */
  rows: (PageMeeting & { pageUrl?: string })[],
  at: string,
  /** Statements per transaction; `Infinity` stores all the rows or none. */
  perBatch = 50,
  /** Statements to run first, in the first transaction; not counted. */
  before: readonly D1PreparedStatement[] = [],
): Promise<number> {
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
    const chunk = rows.slice(i, i + ROWS_PER_STATEMENT);
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO page_meeting_extractions (government_id, essential_location_id,
             page_url, snapshot_id, extractor_version, meeting_date, meeting_time, body, title,
             agenda_url, minutes_url, video_url, date_source, confidence, created_at)
           VALUES ${chunk.map(() => `(${Array(ROW_PARAMS).fill("?").join(", ")})`).join(", ")}`,
        )
        .bind(
          ...chunk.flatMap((r) => [
            loc.government_id,
            loc.id,
            r.pageUrl ?? loc.url,
            snapshotId,
            PAGE_EXTRACTOR_VERSION,
            r.meetingDate,
            null,
            r.body,
            r.title,
            r.agendaUrl,
            r.minutesUrl,
            r.videoUrl,
            r.dateSource,
            r.confidence,
            at,
          ]),
        ),
    );
  }
  let inserted = 0;
  const all = [...before, ...statements];
  for (let i = 0; i < all.length; i += perBatch) {
    const results = await db.batch(all.slice(i, i + perBatch));
    results.forEach((r, j) => {
      if (i + j >= before.length) inserted += r.meta?.changes ?? 0;
    });
  }
  return inserted;
}

const rowKey = (r: PageMeeting): string =>
  JSON.stringify([r.meetingDate, r.agendaUrl, r.minutesUrl, r.videoUrl, r.body, r.title]);

/** Row ids per UPDATE (D1 binds at most 100 parameters). */
const MOVE_IDS = 90;

/**
 * Stores a page read again: a meeting the page still lists the same way moves to the new copy and
 * keeps its id, a new or changed one is a new row, and one no longer listed stays with the old copy,
 * out of every reader's sight. All in one transaction: readers use a location's latest snapshot, so
 * a half-moved set would hide the rest. A page's first read, or an older copy, is stored in full.
 */
export async function storePageRows(
  db: D1Database,
  loc: ExtractedPage,
  snapshotId: number,
  rows: PageMeeting[],
  at: string,
): Promise<{ inserted: number; added: PageMeeting[] }> {
  const { results } = await db
    .prepare(
      `SELECT id, snapshot_id, meeting_date meetingDate, body, title, agenda_url agendaUrl,
              minutes_url minutesUrl, video_url videoUrl
       FROM page_meeting_extractions p
       WHERE essential_location_id = ?1 AND extractor_version = ?2
         AND snapshot_id = (SELECT MAX(snapshot_id) FROM page_meeting_extractions
                            WHERE essential_location_id = ?1 AND extractor_version = ?2)`,
    )
    .bind(loc.id, PAGE_EXTRACTOR_VERSION)
    .all<PageMeeting & { id: number; snapshot_id: number }>();
  const held = new Map(results.map((r) => [rowKey(r), r.id]));
  if (rows.length === 0 || results.length === 0 || results[0]!.snapshot_id >= snapshotId) {
    // All or none: the first rows of a new version hide the older version's (currentReading).
    const inserted = await insertRows(db, loc, snapshotId, rows, at, Infinity);
    return { inserted, added: inserted > 0 ? rows : [] };
  }
  const added = rows.filter((r) => !held.has(rowKey(r)));
  const still = new Set(rows.map(rowKey));
  const moved = [...held].filter(([key]) => still.has(key)).map(([, id]) => id);
  const moves: D1PreparedStatement[] = [];
  for (let i = 0; i < moved.length; i += MOVE_IDS) {
    const ids = moved.slice(i, i + MOVE_IDS);
    moves.push(
      db
        .prepare(
          `UPDATE page_meeting_extractions SET snapshot_id = ?
           WHERE id IN (${ids.map(() => "?").join(", ")})`,
        )
        .bind(snapshotId, ...ids),
    );
  }
  return { inserted: await insertRows(db, loc, snapshotId, added, at, Infinity, moves), added };
}

/**
 * One page of a state's confirmed own-site meetings locations (on the website layer 1 stands
 * behind), in id order: each stored verification page is read from R2, registered as a snapshot
 * and extracted into page_meeting_extractions. Re-runs add nothing for a stored copy already
 * extracted under this version (migration 0022's key: location, version, snapshot and the row's
 * date, links and body); a re-verified page's new copy takes over the rows it still lists and adds
 * the rest (storePageRows), and readers use each location's latest snapshot. Locations on a v1 platform are left to the loader, and those
 * whose rows came from the pages one step below (meetings-subpages.ts) to the next such read: one
 * dated link on the page itself would otherwise take the place of them all.
 */
export async function extractStateMeetingPages(
  db: D1Database,
  bucket: R2Bucket,
  input: PageExtractInput,
  now: Date = new Date(),
): Promise<PageExtractResult> {
  const { results } = await db
    .prepare(
      `SELECT el.id, el.government_id, el.url, el.evidence_r2_key, el.verified_at,
              EXISTS (
                SELECT 1 FROM flow_runs r
                WHERE r.flow = ?4 AND r.subject_id = el.government_id
                  AND r.method IN (${PUBLIC_PAGE_VERSIONS_SQL})
                  AND r.status = 'extracted'
                  AND json_extract(r.detail, '$.location_id') = el.id) by_subpages
       FROM essential_locations el
       JOIN governments g ON g.id = el.government_id
       JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       WHERE el.category = 'meetings' AND el.verdict = 'confirmed' AND el.host_kind = 'own_site'
         AND ${input.locationIds ? `el.id IN (SELECT value FROM json_each(?1)) AND el.id > ?2` : `g.state = ?1 AND el.id > ?2`}
       ORDER BY el.id
       LIMIT ?3`,
    )
    .bind(
      input.locationIds ? JSON.stringify(input.locationIds) : input.state,
      input.afterId,
      input.limit,
      SUBPAGE_READ_FLOW,
    )
    .all<LocationRow & { by_subpages: number }>();
  const out: PageExtractResult = {
    state: input.state,
    extractorVersion: PAGE_EXTRACTOR_VERSION,
    dryRun: input.dryRun,
    scanned: 0,
    platform: 0,
    bySubpages: 0,
    byOutcome: { extracted: 0, no_meetings: 0, no_evidence: 0 },
    rows: 0,
    inserted: 0,
    locations: [],
    nextAfterId: results.length === input.limit ? results[results.length - 1]!.id : null,
  };
  const at = now.toISOString();
  for (const loc of results) {
    if (meetingTenant(loc.url) !== null) {
      out.platform++;
      continue;
    }
    if (loc.by_subpages === 1) {
      out.bySubpages++;
      continue;
    }
    out.scanned++;
    const item: PageExtractLocation = {
      location_id: loc.id,
      government_id: loc.government_id,
      url: loc.url,
      outcome: "no_evidence",
      snapshot_id: null,
      rows: 0,
      inserted: 0,
      document_links: 0,
      ambiguous: 0,
      undated: 0,
    };
    const object = loc.evidence_r2_key ? await bucket.get(loc.evidence_r2_key) : null;
    if (object && loc.evidence_r2_key) {
      const data = await object.arrayBuffer();
      const html = new TextDecoder().decode(data.slice(0, MAX_PAGE_HTML));
      const base = pageBaseUrl(html, object.customMetadata?.final_url, loc.url);
      const found = extractPageMeetings(html, base, now);
      item.rows = found.meetings.length;
      item.document_links = found.documentLinks;
      item.ambiguous = found.ambiguous;
      item.undated = found.undated;
      item.outcome = found.meetings.length > 0 ? "extracted" : "no_meetings";
      if (input.dryRun) item.meetings = found.meetings;
      else {
        item.snapshot_id = await evidenceSnapshot(
          db,
          loc,
          loc.evidence_r2_key,
          data,
          loc.verified_at ?? at,
        );
        const stored = await storePageRows(db, loc, item.snapshot_id, found.meetings, at);
        item.inserted = stored.inserted;
        if (input.locationIds)
          item.new_links = [
            ...new Set(
              stored.added.flatMap((r) =>
                [r.agendaUrl, r.minutesUrl, r.videoUrl].filter((u): u is string => u !== null),
              ),
            ),
          ];
      }
    }
    if (!input.dryRun) {
      await recordFlowRun(db, {
        flow: MEETINGS_PAGE_EXTRACT_FLOW,
        subjectId: loc.government_id,
        status: item.outcome,
        method: PAGE_EXTRACTOR_VERSION,
        detail: {
          location_id: loc.id,
          snapshot_id: item.snapshot_id,
          rows: item.rows,
          inserted: item.inserted,
          document_links: item.document_links,
          ambiguous: item.ambiguous,
          undated: item.undated,
        },
      });
    }
    out.byOutcome[item.outcome]++;
    out.rows += item.rows;
    out.inserted += item.inserted;
    out.locations.push(item);
  }
  return out;
}

/** Most extraction rows one GET /admin/meetings/extractions page returns. */
export const MAX_PAGE_EXTRACTIONS_LIST = 500;

interface StoredPageRow {
  id: number;
  government_id: string;
  essential_location_id: number;
  page_url: string;
  snapshot_id: number;
  extractor_version: string;
  meeting_date: string;
  body: string | null;
  title: string | null;
  agenda_url: string | null;
  minutes_url: string | null;
  video_url: string | null;
  date_source: string;
  confidence: number | null;
}
export interface PageExtractionRow extends StoredPageRow {
  /** The board and link text without names removed on request: the ones a public surface shows. */
  public_body: string | null;
  public_title: string | null;
}

/**
 * Read-only: one state's extraction rows, each location's current reading (or its rows under one
 * `version`), latest stored copy only,
 * in id order (page with after_id = the last id). For hand checks (meeting_checks.extraction_id).
 */
export async function listPageExtractions(
  db: D1Database,
  opts: { state: string; version?: string | undefined; afterId?: number; limit?: number },
): Promise<PageExtractionRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), MAX_PAGE_EXTRACTIONS_LIST);
  // The text goes into the SQL: only a version's own spelling may (none matches otherwise).
  if (opts.version !== undefined && !/^page-v\d{1,4}$/.test(opts.version)) return [];
  const versions = opts.version === undefined ? publicPageVersions() : [opts.version];
  const { results } = await db
    .prepare(
      `SELECT p.id, p.government_id, p.essential_location_id, p.page_url, p.snapshot_id,
              p.extractor_version, p.meeting_date, p.body, p.title, p.agenda_url, p.minutes_url,
              p.video_url, p.date_source, p.confidence
       FROM page_meeting_extractions p
       JOIN governments g ON g.id = p.government_id
       -- page-v17: only rows of a page found on the government's current website, the rule the
       -- extractor reads pages by (extractStateMeetingPages). An audit that withdraws a website
       -- (the City of Wilmington's site given to the Village of Wilmington IL) withholds its rows.
       JOIN essential_locations el ON el.id = p.essential_location_id
       JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       WHERE g.state = ?1 AND ${currentReading(versions)} AND p.id > ?2
         AND p.snapshot_id = (SELECT MAX(q.snapshot_id) FROM page_meeting_extractions q
                              WHERE q.essential_location_id = p.essential_location_id
                                AND q.extractor_version = p.extractor_version)
       ORDER BY p.id
       LIMIT ?3`,
    )
    .bind(opts.state, opts.afterId ?? 0, limit)
    .all<StoredPageRow>();
  return withSiteTakedowns(db, results);
}

/**
 * The same rows for the whole country, one government after another (page with `after` = the last
 * row). It walks the index on government_id and sorts within one government only: listPageExtractions
 * sorts all rows of its state again for every page. A page ends with a whole government, so a
 * government's rows are judged together; one with more rows than `limit` still spans pages.
 * `more` is false on the last page.
 */
export async function listPageExtractionsByGovernment(
  db: D1Database,
  after: { gov: string; id: number },
  limit: number,
  versions: readonly string[] = publicPageVersions(),
): Promise<{ items: PageExtractionRow[]; more: boolean }> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.government_id, p.essential_location_id, p.page_url, p.snapshot_id,
              p.extractor_version, p.meeting_date, p.body, p.title, p.agenda_url, p.minutes_url,
              p.video_url, p.date_source, p.confidence
       FROM page_meeting_extractions p INDEXED BY idx_page_meeting_extractions_gov
       CROSS JOIN essential_locations el ON el.id = p.essential_location_id
       CROSS JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       WHERE p.government_id >= ?1 AND (p.government_id, p.id) > (?1, ?2)
         AND ${currentReading(versions)}
         AND p.snapshot_id = (SELECT MAX(q.snapshot_id) FROM page_meeting_extractions q
                              WHERE q.essential_location_id = p.essential_location_id
                                AND q.extractor_version = p.extractor_version)
       ORDER BY p.government_id, p.id
       LIMIT ?3`,
    )
    .bind(after.gov, after.id, limit)
    .all<StoredPageRow>();
  const more = results.length === limit;
  const cut = results.at(-1)?.government_id;
  const whole = more ? results.filter((r) => r.government_id !== cut) : results;
  return { items: await withSiteTakedowns(db, whole.length > 0 ? whole : results), more };
}

/**
 * One government's current rows, newest meeting first, up to `until` (YYYY-MM-DD): the rows
 * listPageExtractions gives for it, by the index on (government_id, meeting_date).
 */
export async function governmentPageExtractions(
  db: D1Database,
  governmentId: string,
  until: string,
  limit: number,
  versions: readonly string[] = publicPageVersions(),
): Promise<(PageExtractionRow & { read_at: string })[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.government_id, p.essential_location_id, p.page_url, p.snapshot_id,
              p.extractor_version, p.meeting_date, p.body, p.title, p.agenda_url, p.minutes_url,
              p.video_url, p.date_source, p.confidence, ss.fetched_at read_at
       FROM page_meeting_extractions p INDEXED BY idx_page_meeting_extractions_gov
       JOIN essential_locations el ON el.id = p.essential_location_id
       JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       JOIN source_snapshots ss ON ss.id = p.snapshot_id
       WHERE p.government_id = ?1 AND p.meeting_date <= ?2
         AND ${currentReading(versions)}
         AND p.snapshot_id = (SELECT MAX(q.snapshot_id) FROM page_meeting_extractions q
                              WHERE q.essential_location_id = p.essential_location_id
                                AND q.extractor_version = p.extractor_version)
       ORDER BY p.meeting_date DESC, p.id
       LIMIT ?3`,
    )
    .bind(governmentId, until, limit)
    .all<StoredPageRow & { read_at: string }>();
  return withSiteTakedowns(db, results);
}
