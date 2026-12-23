// "On the agenda" on a town page (GET /v1/governments/:id/agenda): what was on the latest meetings'
// agendas, in the government's own words, and the results the record lists. Read-only, from the
// tables the nightly files use; every item passes the files' own gate (agendaItemPublishableSql) and
// carries its label (agendaCheckSql).
//
// A result belongs to the motion, not the matter: a motion to deny can pass. So the recorded action
// always travels with it, and `basis` says when the platform listed no motion result and we only
// read one from the action's words ("Denied"): the page then shows the words alone. A result we only
// worked out from the votes (CivicClerk's flag was unclear), or one its own action contradicts, is
// given as unclear.
import { agendaCheckSql, agendaItemPublishableSql, type AgendaCheck } from "./agenda-crosscheck.js";
import { outcomeReading, outcomeSourceSql, type OutcomeSource } from "./agenda-outcome.js";
import { isGoverningBody } from "./governing-name.js";
import { meetingBodyKey } from "./meetings-summary.js";
import { screenMeetingName, screenPublicText } from "./name-screen.js";
import { PUBLISHED_MEETINGS_FROM } from "./public-site.js";
import { publicTextSql } from "./public-title.js";
import { isPrivateUrl } from "./refused-urls.js";

/** Meetings listed with their items, and how many of them may be ahead (the soonest). */
export const TOWN_AGENDA_MEETINGS = 5;
export const TOWN_AGENDA_UPCOMING = 2;
/** Items listed per meeting; the rest are counted and the official agenda is linked. */
export const TOWN_AGENDA_ITEMS = 100;
/**
 * Decisions shown; how many of them are the council's or governing board's own newest, when it has
 * that many (chief's rule 2026-12-23); and how many any other body may take.
 */
export const TOWN_AGENDA_DECISIONS = 5;
export const TOWN_AGENDA_GOVERNING = 3;
export const TOWN_AGENDA_PER_BODY = 2;
/**
 * The held meetings searched for decisions: the newest, and the governing body's newest among the
 * last HELD_LOOKBACK, since a city's committees can fill weeks. Then the decided items read from each.
 */
const DECISION_MEETINGS = 30;
/** Governing body meetings with a clear result, however far back in the lookback. */
const GOVERNING_MEETINGS = 6;
const HELD_LOOKBACK = 150;
const DECISIONS_PER_MEETING = 20;
/** A meeting this far ahead may be listed when its agenda is out. */
const AHEAD_DAYS = 30;
/** Other meetings listed for one matter; `same_matter_total` counts them all. */
export const SAME_MATTER_MAX = 10;

/** Each check label (AGENDA_CHECKS, written for the files' readers) in the page's plain words. */
export const AGENDA_CHECK_WORDS: Record<AgendaCheck, { label: string; means: string }> = {
  matched: {
    label: "Matched to the agenda",
    means: "we found it on the meeting's published agenda, under the same number.",
  },
  not_matched: {
    label: "Not matched to the agenda",
    means:
      "we compared it with the published agenda and could not match its number and wording. Most of these are on the agenda; open the official agenda before you rely on one.",
  },
  not_checked: {
    label: "Not compared yet",
    means: "we have not compared it with the agenda as it is now, or could not read the agenda.",
  },
  not_needed: {
    label: "Same records as the agenda",
    means: "the meeting site makes its agenda from the same records we read.",
  },
};

/** One recorded result. A matter can have several at one meeting (an amendment, then the item). */
export interface TownAgendaResult {
  /** passed | failed | other (the platform's flag does not say); null when only an action is listed. */
  outcome: string | null;
  /** motion: the platform's own result. action: read from the action's words, no motion result listed. */
  basis: "motion" | "action" | null;
  action: string | null;
}
export interface TownAgendaItem {
  id: number;
  number: string | null;
  title: string;
  matter_file: string | null;
  results: TownAgendaResult[];
  check: AgendaCheck;
}
interface MeetingLinks {
  date: string;
  /** Local start time as stored (HH:MM); the page leaves out placeholders (clockText). */
  time: string | null;
  body: string;
  upcoming: boolean;
  agenda_url: string | null;
  /** The platform's page for the meeting. */
  page_url: string | null;
  minutes_url: string | null;
}
export type TownAgendaEntry = TownAgendaItem & MeetingLinks;
export interface TownAgendaDecision extends TownAgendaEntry {
  /** The same matter at this government's other meetings, newest first, SAME_MATTER_MAX at most. */
  same_matter: TownAgendaEntry[];
  same_matter_total: number;
}
export interface TownAgendaMeeting extends MeetingLinks {
  /** The date of the newest stored answer its items come from; unchanged items keep an older one. */
  items_as_of: string | null;
  items_total: number;
  /** Items for which the record lists a result or an action. */
  items_with_result: number;
  items: TownAgendaItem[];
}
export interface TownAgenda {
  id: string;
  decisions: TownAgendaDecision[];
  /**
   * The most decisions listed from one body (any but the governing one); null when no such limit
   * applied, because only one body decided anything.
   */
  decisions_per_body: number | null;
  /** At least this many are the governing body's newest; null when we could not tell which it is. */
  decisions_governing: number | null;
  meetings: TownAgendaMeeting[];
  checks: { key: AgendaCheck; label: string; means: string }[];
}

interface MeetingRow {
  id: number;
  source_id: number;
  date: string;
  time: string | null;
  meeting_name: string | null;
  agenda_url: string | null;
  page_url: string | null;
  minutes_url: string | null;
}
/** An item's place in its meeting, without its text. */
interface PlaceRow {
  id: number;
  meeting_id: number;
  matter_id: string | null;
  sequence: number | null;
  /** 1 when the record lists a result or an action. */
  recorded: number;
  read_on: string | null;
}
interface TextRow {
  id: number;
  meeting_id: number;
  number: string | null;
  title: string;
  matter_file: string | null;
  action: string | null;
  outcome: string | null;
  source: OutcomeSource | null;
  check: AgendaCheck;
}
interface DecidedRow {
  id: number;
  meeting_id: number;
  platform: string;
  matter_id: string | null;
  title: string;
  /** 1 when agenda-items.ts tagged it procedural. */
  tagged: number;
  outcome: string | null;
  action: string | null;
  source: OutcomeSource | null;
}

const MEETING_COLS = `m.id, m.meeting_source_id source_id, m.meeting_date date, m.meeting_time time,
  COALESCE(${publicTextSql("meeting", "m", "body")}, ${publicTextSql("meeting", "m", "title")}) AS meeting_name,
  m.agenda_url, m.detail_url page_url, m.minutes_url`;
const HAS_ITEMS = `EXISTS (SELECT 1 FROM agenda_items ai WHERE ai.meeting_id = m.id
  AND ${agendaItemPublishableSql("ai")})`;
const NEWEST_FIRST = "m.meeting_date DESC, m.meeting_time DESC, m.id DESC";
const AGENDA_ORDER = "ai.sequence IS NULL, ai.sequence, ai.id";
const SOURCE = `(${outcomeSourceSql("ai")})`;
const PROCEDURAL = "(COALESCE(ai.item_type, '') = 'procedural')";
/** The platform's pass or fail, or one we read from the action; not our count of the votes. */
const CLEAR_RESULT = `(ai.outcome IN ('passed', 'failed') AND ${SOURCE} <> 'vote')`;
/**
 * An action with a word for putting off, amending or failing. Only a sieve, so that these are counted
 * apart in SQL; decidesItem reads the action properly.
 */
const HEDGED = `(${[
  "refer",
  "recommit",
  "remand",
  "assign",
  "sent back",
  "accepted to",
  "tabl",
  "continu",
  "withdr",
  "postpon",
  "defer",
  "hold",
  "held",
  "laid",
  "lay",
  "carried over",
  "no action",
  "off ",
  "removed from",
  "cycle",
  "amend",
  "fail",
]
  .map((w) => `COALESCE(ai.action, '') LIKE '%${w}%'`)
  .join(" OR ")})`;
const TEXT_COLS = `ai.id, ai.meeting_id, ai.item_number number,
  ai.outcome, ${SOURCE} source,
  ${publicTextSql("item", "ai", "title")} AS title,
  ${publicTextSql("item", "ai", "matter_file")} AS matter_file,
  ${publicTextSql("item", "ai", "action")} AS action,
  ${agendaCheckSql("ai")} AS "check"`;
const IN_LIST = "(SELECT value FROM json_each(?1))";
const rowsOf = <T>(r: { results: unknown[] } | undefined): T[] => (r?.results ?? []) as T[];

const publicUrl = (u: string | null) => (isPrivateUrl(u) ? null : u);
const bodyName = (m: MeetingRow) => screenMeetingName(m.meeting_name) ?? "Meeting";
const meetingLinks = (m: MeetingRow, today: string): MeetingLinks => ({
  date: m.date,
  time: m.time,
  body: bodyName(m),
  upcoming: m.date > today,
  agenda_url: publicUrl(m.agenda_url),
  page_url: publicUrl(m.page_url),
  minutes_url: publicUrl(m.minutes_url),
});

/** One matter at one meeting: the first row's words, and every distinct result of all its rows. */
function publicItem(rows: readonly TextRow[]): TownAgendaItem {
  const first = rows[0]!;
  const results = new Map<string, TownAgendaResult>();
  for (const r of rows) {
    if (r.outcome === null && !r.action) continue;
    const x: TownAgendaResult = {
      outcome: isUnclear(r) ? "other" : r.outcome,
      basis: r.source === null ? null : r.source === "action" ? "action" : "motion",
      action: screenPublicText(r.action),
    };
    results.set(JSON.stringify(x), x);
  }
  // The agenda row and the minutes row can give the same action, one of them without the motion's
  // result: the row that has the result says it all.
  const all = [...results.values()];
  const kept = all.filter(
    (x, i) =>
      x.basis === "motion" ||
      !all.some((y, j) => y.action === x.action && (y.basis === "motion" || j < i)),
  );
  return {
    id: first.id,
    number: first.number,
    title: first.title,
    matter_file: screenPublicText(first.matter_file),
    results: kept,
    check: first.check,
  };
}

/**
 * One meeting's items in agenda order, each with the ids of its rows. Legistar can list a matter
 * again in the minutes, with the result and no place on the agenda (sequence null): such a row joins
 * the matter's agenda row instead of showing as a second item, and minutes rows of a matter that is
 * not on the agenda join each other. A matter placed on the agenda twice stays two items.
 */
export function foldMinutesRows<
  T extends { id: number; matter_id: string | null; sequence: number | null },
>(rows: readonly T[]): T[][] {
  const placed = new Map<string, T[]>();
  const out: T[][] = [];
  for (const r of rows) {
    const first = r.sequence === null && r.matter_id !== null ? placed.get(r.matter_id) : undefined;
    if (first) {
      first.push(r);
      continue;
    }
    const group = [r];
    out.push(group);
    if (r.matter_id !== null && !placed.has(r.matter_id)) placed.set(r.matter_id, group);
  }
  return out;
}

const APPROVE =
  "^\\W*(?:motion to |consider(?:ation)?(?: of| to)? |discussion and )?(?:approv|accept|adopt)\\w*(?: of)?";
const DATE =
  "(?:(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4})";
/** The words a past meeting is named with; any other word gives the title a subject of its own. */
const MEETING_WORD =
  "the|of|from|and|regular|special|called|joint|public|city|town|township|village|county|borough|council|commission|commissioners|committee|board|trustees|supervisors|selectmen|planning|zoning|p&z|work|workshop|session|business|monthly";
const MEETING_WORDS = `(?: (?:${MEETING_WORD}))*`;
const ROUTINE_RES = [
  new RegExp(
    `^\\W*(?:motion to |meeting )?adjourn(?:ment)?\\s*(?:\\(.*\\)|at .*|(?:to|until) ${DATE})?\\W*$`,
    "i",
  ),
  // "limiting public comment to three minutes" is not about a meeting's minutes.
  /^\W*(?:motion to )?(?:approv\w*|accept\w*|adopt\w*)\b.*(?<!\b\d{1,3}\)?[ -]|\b(?:one|two|three|four|five|six|ten|fifteen|twenty|thirty|sixty)[ -])\bminutes\W*$/i,
  new RegExp(`${APPROVE}${MEETING_WORDS} minutes (?:of|from|for)\\b`, "i"),
  new RegExp(`${APPROVE}${MEETING_WORDS} ${DATE}${MEETING_WORDS} meeting\\W*$`, "i"),
  new RegExp(`${APPROVE}${MEETING_WORDS} meeting(?: of| on| held|,| [-–])* ${DATE}\\W*$`, "i"),
  new RegExp(
    `${APPROVE}(?: today['’]s| this)?${MEETING_WORDS}(?: ${DATE},?)?(?: (?:consent|meeting|regular|amended|revised|final))* agenda(?: items? [\\w ,&-]{1,30}?)?(?: as (?:amended|presented|written|submitted|revised|posted))?\\W*$`,
    "i",
  ),
];
/**
 * Approving, setting or going into a meeting's own business, whatever the form: "Resolution approving
 * the June 4 Policy Committee minutes", "Motion to go into closed session". One word at a time, so
 * a long list of dates cannot make it slow. Not "approve a contract to record the minutes".
 */
const MEETING_ACT_RE = new RegExp(
  "\\b(?:(?:approv|adopt|accept|relat|certif|authoriz|conven|reconven|sett?|establish|enter|go|amend)(?:e|ing|al|y|ying|ance)?" +
    `(?:[ ,]+(?:${MEETING_WORD}|an?|its|to|in|into|general|consent|meeting|annual|public|hearing|ordinance|policy|plan|amended|revised|` +
    "(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)(?:[a-z]*\\.)?|january|february|march|april|august|september|october|november|december|" +
    "\\d[\\d/.-]*(?:st|nd|rd|th)?))*" +
    "[ ,]+(?:minutes|(?:closed|executive|open) session|meeting (?:dates|calendar|schedule)|" +
    "agenda(?=\\W*$| \\(| as | (?:to|by) (?:add|includ|remov|amend|delet|mov)))|(?:resolution|motion) to (?:recess|adjourn))\\b",
  "i",
);
/** The words that name a meeting's own business (what agenda-items.ts tags `procedural`). */
const OWN_BUSINESS_RE =
  /\b(?:call to order|roll call|pledge|invocation|adjourn\w*|minutes|agenda|calendar|schedule|meetings?|request to speak|public comment|citizen comment|announcements?|closed session|executive session|open session|recess|moment of silence)\b/i;
const SUBSTANCE_RE =
  /\b(?:(?:ordinance|resolution|contract|agreement|grant|lease|purchase|policy|rules)(?! (?:\w+ )?(?:sub)?(?:committee|commission|board))|authoriz\w*|amend(?:ing|ment)|limiting|public hearing(?! (?:meeting )?minutes))\b/i;
/** Where the business is only recorded or voted on: Mississippi boards "spread on the Minutes" a lease. */
const RECORDED_RE =
  /\bspread\w* (?:up)?on (?:the |its )?minutes\b|[-–—(:;,] ?roll call(?: vote)?\W*$/i;
/** "Ordinance setting rules for public comment": what is decided comes before the meeting word. */
function hasOwnSubject(title: string): boolean {
  const rest = title.replace(RECORDED_RE, "");
  const at = OWN_BUSINESS_RE.exec(rest)?.index;
  if (at === undefined) return rest !== title && rest.trim().split(/\s+/).length > 2;
  return SUBSTANCE_RE.test(rest.slice(0, at));
}

/**
 * A heading with nothing of its own to say ("Bills & Claims", "Other – Consent", "New Business",
 * "May 21, 2026"): platforms record a motion on it, but it names no decision.
 */
const HEADING_WORDS = new Set(
  (
    "an and of for the from in or approval approve approved " +
    "consent agenda calendar item items list other old new unfinished continued general regular special routine " +
    "business matters miscellaneous bill bills claim claims payable accounts warrants warrant vouchers voucher payroll register docket " +
    "monthly weekly quarterly annual report reports treasurers treasurer clerks financial finance personnel " +
    "resolution resolutions ordinance ordinances motion motions reading readings first second third public hearing hearings action " +
    "discussion consideration presentation presentations communications correspondence petitions " +
    "proclamations contracts comments updates announcements adjournment department departments committee committees council board commission staff " +
    "city town village county township"
  ).split(" "),
);
/** A date, unless it can be a number: "Resolution 10-26-12" is numbered, not dated. */
const BARE_DATE = new RegExp(
  `(?<!\\b(?:resolutions?|ordinances?|bills?|motions?)[ #:.no]{0,8})${DATE}`,
  "g",
);
export function isBareHeading(title: string): boolean {
  const rest = title
    .toLowerCase()
    .replace(BARE_DATE, " ")
    .replace(/['’]/g, "")
    .replace(/^\W*(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)]\s/, " ");
  // An amount or a number ("Resolution 26-104", "Claims $214,147.13") says which: not bare.
  return !/\d/.test(rest) && (rest.match(/\p{L}+/gu) ?? []).every((w) => HEADING_WORDS.has(w));
}

/**
 * Titles of the acts every meeting has (adjourning, approving past minutes or the agenda). They are
 * listed under their meeting like any item, but never picked as one of the latest decisions.
 * `tagged`: our tagger called the item procedural, which it does for any title with such a word in it.
 */
export const isRoutineTitle = (title: string, tagged = false): boolean =>
  isBareHeading(title) ||
  MEETING_ACT_RE.test(title) ||
  (!hasOwnSubject(title) && (tagged || ROUTINE_RES.some((re) => re.test(title))));

/**
 * Whether a result says the item itself was decided: not when it was put off, when the motion was
 * about an amendment, or when the record contradicts itself (agenda-outcome.ts).
 */
const decidesItem = (r: {
  outcome: string | null;
  action: string | null;
  source: OutcomeSource | null;
}): boolean =>
  (r.outcome === "passed" || r.outcome === "failed") &&
  !isUnclear(r) &&
  !["put_off", "subsidiary"].includes(outcomeReading(r.outcome, r.action));

/**
 * A result whose own words leave it unclear (outcomeSentence says so too): "passed" beside "Failed",
 * or a failed motion beside "Denied", which can mean either.
 */
function isUnclear(r: {
  outcome: string | null;
  action: string | null;
  source: OutcomeSource | null;
}) {
  if (r.source === "vote") return true;
  if (r.source !== "platform") return false;
  const reading = outcomeReading(r.outcome, r.action);
  return reading === "contradicts" || (r.outcome === "failed" && reading === "against");
}

/**
 * The latest decisions, newest first: one per matter (its newest, even when the body's share is
 * used up, so an older committee vote never stands for a later one). When the governing body decided
 * any, its newest TOWN_AGENDA_GOVERNING have a place first and any other body takes at most
 * TOWN_AGENDA_PER_BODY; with no governing body known, every body does. No limit when only one body
 * decided anything (`perBody` null).
 */
export function pickDecisions<
  T extends {
    id: number;
    source_id: number;
    matter_id: string | null;
    body: string;
    governing: boolean;
  },
>(rows: readonly T[]): { picked: T[]; perBody: number | null; governing: number | null } {
  const matters = new Set<string>();
  const newest = rows.filter((r) => {
    const matter = r.matter_id ? `${r.source_id}:${r.matter_id}` : `item:${r.id}`;
    return !matters.has(matter) && matters.add(matter);
  });
  const own = newest.filter((r) => r.governing);
  const bodyKey = (r: T) => (r.governing ? "" : meetingBodyKey(r.body));
  const oneBody = new Set(newest.map(bodyKey)).size <= 1;
  const picked = new Set<T>(own.slice(0, TOWN_AGENDA_GOVERNING));
  const taken = new Map<string, number>();
  for (const r of newest) {
    if (picked.size >= TOWN_AGENDA_DECISIONS) break;
    if (picked.has(r)) continue;
    const n = taken.get(bodyKey(r)) ?? 0;
    if (!r.governing && !oneBody && n >= TOWN_AGENDA_PER_BODY) continue;
    taken.set(bodyKey(r), n + 1);
    picked.add(r);
  }
  return {
    picked: newest.filter((r) => picked.has(r)),
    perBody: oneBody ? null : TOWN_AGENDA_PER_BODY,
    governing: own.length > 0 && !oneBody ? TOWN_AGENDA_GOVERNING : null,
  };
}

/** The section's data, or null for a government we do not list. Empty lists when we hold no items. */
export async function governmentAgenda(
  db: D1Database,
  id: string,
  now: Date = new Date(),
): Promise<TownAgenda | null> {
  const today = now.toISOString().slice(0, 10);
  const until = new Date(now.getTime() + AHEAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  // Most places have no items: two index look-ups settle them before any meeting is read. The
  // site comes first, so a place with only AgendaCenter items never has them all looked through.
  const gov = await db
    .prepare(
      `SELECT g.id, g.name, g.gov_type, EXISTS (SELECT 1 FROM meeting_sources s WHERE s.government_id = g.id
                 AND s.platform <> 'agendacenter')
               AND EXISTS (SELECT 1 FROM agenda_items ai WHERE ai.government_id = g.id
                 AND ai.superseded_at IS NULL AND ai.platform <> 'agendacenter') has_items
       FROM governments g WHERE g.id = ?1 AND g.is_active = 1`,
    )
    .bind(id)
    .first<{ id: string; name: string; gov_type: string; has_items: number }>();
  if (!gov) return null;
  const checks = (Object.keys(AGENDA_CHECK_WORDS) as AgendaCheck[]).map((key) => ({
    key,
    ...AGENDA_CHECK_WORDS[key],
  }));
  const none: TownAgenda = {
    id: gov.id,
    decisions: [],
    decisions_per_body: null,
    decisions_governing: null,
    meetings: [],
    checks,
  };
  if (!gov.has_items) return none;

  const [aheadRows, heldRows] = await db.batch([
    db
      .prepare(
        `SELECT ${MEETING_COLS} ${PUBLISHED_MEETINGS_FROM}
           AND m.meeting_date > ?2 AND m.meeting_date <= ?3 AND ${HAS_ITEMS}
         ORDER BY m.meeting_date, m.meeting_time, m.id LIMIT ${TOWN_AGENDA_UPCOMING}`,
      )
      .bind(id, today, until),
    db
      .prepare(
        `SELECT ${MEETING_COLS}, EXISTS (SELECT 1 FROM agenda_items ai WHERE ai.meeting_id = m.id
             AND ai.superseded_at IS NULL AND NOT ${PROCEDURAL} AND ${CLEAR_RESULT}) decided
           ${PUBLISHED_MEETINGS_FROM} AND m.meeting_date <= ?2 AND ${HAS_ITEMS}
         ORDER BY ${NEWEST_FIRST} LIMIT ${HELD_LOOKBACK}`,
      )
      .bind(id, today),
  ]);
  const ahead = rowsOf<MeetingRow>(aheadRows).reverse();
  const lookback = rowsOf<MeetingRow & { decided: number }>(heldRows);
  const governingIds = new Set(
    lookback.filter((m) => isGoverningBody(bodyName(m), gov.gov_type, gov.name)).map((m) => m.id),
  );
  const governingNewest = new Set(
    lookback
      .filter((m) => m.decided && governingIds.has(m.id))
      .slice(0, GOVERNING_MEETINGS)
      .map((m) => m.id),
  );
  const held = lookback.filter((m, i) => i < DECISION_MEETINGS || governingNewest.has(m.id));
  const listed = [...ahead, ...held.slice(0, TOWN_AGENDA_MEETINGS - ahead.length)];
  if (listed.length === 0) return none;
  const byId = new Map(held.map((m) => [m.id, m]));

  const [placeRows, decidedRows] = await db.batch([
    db
      .prepare(
        `SELECT ai.id, ai.meeting_id, ai.matter_id, ai.sequence,
                (ai.outcome IS NOT NULL OR COALESCE(ai.action, '') <> '') recorded,
                substr(sn.fetched_at, 1, 10) read_on
         FROM agenda_items ai LEFT JOIN source_snapshots sn ON sn.id = ai.snapshot_id
         WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")}
         ORDER BY ai.meeting_id, ${AGENDA_ORDER}`,
      )
      .bind(JSON.stringify(listed.map((m) => m.id))),
    // The first few of each meeting, so one long consent agenda cannot crowd out the rest, with the
    // procedural, the unclear and the put-off counted apart. A matter with a result or a put-off at a
    // later meeting of the lookback (its place `k` is lower) is left out here: an older vote never
    // stands for what happened later.
    db
      .prepare(
        `WITH back AS MATERIALIZED (SELECT key k, value id FROM json_each(?2))
         SELECT ai.id, ai.meeting_id, ai.platform, ai.matter_id, ai.outcome, ${SOURCE} source,
                ${PROCEDURAL} tagged, ${publicTextSql("item", "ai", "title")} AS title,
                ${publicTextSql("item", "ai", "action")} AS action
         FROM agenda_items ai JOIN meetings m ON m.id = ai.meeting_id
         JOIN back b ON b.id = m.id
         WHERE ai.id IN (SELECT id FROM (
             SELECT ai.id, ${CLEAR_RESULT} clear,
                    ROW_NUMBER() OVER (PARTITION BY ai.meeting_id, ${PROCEDURAL}, ${CLEAR_RESULT}, ${HEDGED}
                      ORDER BY ${AGENDA_ORDER}) n
             FROM agenda_items ai
             WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")}
               AND ai.outcome IS NOT NULL)
           WHERE clear AND n <= ${DECISIONS_PER_MEETING})
           AND (ai.matter_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM agenda_items later JOIN back lb ON lb.id = later.meeting_id
               JOIN meetings lm ON lm.id = later.meeting_id
             WHERE later.platform = ai.platform AND later.matter_id = ai.matter_id
               AND lb.k < b.k AND lm.meeting_source_id = m.meeting_source_id
               AND (later.outcome IS NOT NULL OR ${HEDGED.replaceAll("ai.", "later.")})
               AND ${agendaItemPublishableSql("later")}))
         ORDER BY ${NEWEST_FIRST}, ${AGENDA_ORDER}`,
      )
      .bind(JSON.stringify(held.map((m) => m.id)), JSON.stringify(lookback.map((m) => m.id))),
  ]);

  const places = rowsOf<PlaceRow>(placeRows);
  const folded = listed.map((m) => {
    const rows = places.filter((r) => r.meeting_id === m.id);
    const items = foldMinutesRows(rows);
    return {
      m,
      total: items.length,
      withResult: items.filter((g) => g.some((r) => r.recorded)).length,
      asOf: rows.reduce<string | null>(
        (a, r) => (r.read_on && (!a || r.read_on > a) ? r.read_on : a),
        null,
      ),
      items: items.slice(0, TOWN_AGENDA_ITEMS),
    };
  });
  const { picked, perBody, governing } = pickDecisions(
    rowsOf<DecidedRow>(decidedRows)
      .filter(
        (r) =>
          decidesItem(r) &&
          !isRoutineTitle(r.title, r.tagged === 1) &&
          !/^\W*(?:motion )?(?:to )?adjourn/i.test(r.action ?? ""),
      )
      .map((r) => {
        const m = byId.get(r.meeting_id)!;
        return {
          ...r,
          source_id: m.source_id,
          body: bodyName(m),
          governing: governingIds.has(m.id),
        };
      }),
  );

  const [textRows, matterRows] = await db.batch([
    db
      .prepare(`SELECT ${TEXT_COLS} FROM agenda_items ai WHERE ai.id IN ${IN_LIST}`)
      .bind(JSON.stringify(folded.flatMap((f) => f.items.flat().map((r) => r.id)))),
    matterStatement(db, id, until, picked),
  ]);
  const text = new Map(rowsOf<TextRow>(textRows).map((r) => [r.id, r]));
  const matters = rowsOf<MatterRow>(matterRows);

  return {
    ...none,
    decisions: picked.flatMap((p) => decisionOf(p, matters, today)),
    decisions_per_body: perBody,
    decisions_governing: governing,
    meetings: folded.map((f) => ({
      ...meetingLinks(f.m, today),
      items_as_of: f.asOf,
      items_total: f.total,
      items_with_result: f.withResult,
      items: f.items.map((g) => publicItem(g.flatMap((r) => text.get(r.id) ?? []))),
    })),
  };
}

interface Picked {
  id: number;
  meeting_id: number;
  platform: string;
  matter_id: string | null;
  source_id: number;
}
type MatterRow = TextRow & Omit<MeetingRow, "id"> & { pick: number };

/** The picked items, and every row of the same matter at the same source's published meetings. */
function matterStatement(
  db: D1Database,
  governmentId: string,
  until: string,
  picked: readonly Picked[],
): D1PreparedStatement {
  // The platform's own matter id, not its printed number: that is what the index is on (the unary
  // + keeps SQLite from reading every item of the government instead).
  const keys = picked.map((p) => ({
    id: p.id,
    platform: p.platform,
    matter: p.matter_id,
    source: p.source_id,
  }));
  return db
    .prepare(
      `WITH k AS (SELECT json_extract(value, '$.id') id, json_extract(value, '$.platform') platform,
                         json_extract(value, '$.matter') matter,
                         json_extract(value, '$.source') source FROM json_each(?2)),
            f AS (SELECT k.id pick, k.id, k.source FROM k
                  UNION SELECT k.id, x.id, k.source FROM k JOIN agenda_items x
                    ON x.platform = k.platform AND x.matter_id = k.matter
                  WHERE +x.government_id = ?1)
       SELECT f.pick, ${TEXT_COLS}, mt.source_id, mt.date, mt.time, mt.meeting_name, mt.agenda_url,
              mt.page_url, mt.minutes_url
       FROM f JOIN agenda_items ai ON ai.id = f.id
       JOIN (SELECT ${MEETING_COLS} ${PUBLISHED_MEETINGS_FROM} AND m.meeting_date <= ?3
               AND m.id IN (SELECT y.meeting_id FROM f JOIN agenda_items y ON y.id = f.id)) mt
         ON mt.id = ai.meeting_id AND mt.source_id = f.source
       WHERE ${agendaItemPublishableSql("ai")}
       ORDER BY mt.date DESC, mt.time DESC, ai.meeting_id DESC, ${AGENDA_ORDER}`,
    )
    .bind(governmentId, JSON.stringify(keys), until);
}

function decisionOf(p: Picked, rows: readonly MatterRow[], today: string): TownAgendaDecision[] {
  const byMeeting = new Map<number, MatterRow[]>();
  for (const r of rows)
    if (r.pick === p.id) byMeeting.set(r.meeting_id, [...(byMeeting.get(r.meeting_id) ?? []), r]);
  const entry = (g: MatterRow[]): TownAgendaEntry => ({
    ...publicItem(g),
    ...meetingLinks({ ...g[0]!, id: g[0]!.meeting_id }, today),
  });
  const own = byMeeting.get(p.meeting_id);
  if (!own) return [];
  byMeeting.delete(p.meeting_id);
  return [
    {
      ...entry(own),
      same_matter: [...byMeeting.values()].slice(0, SAME_MATTER_MAX).map(entry),
      same_matter_total: byMeeting.size,
    },
  ];
}
