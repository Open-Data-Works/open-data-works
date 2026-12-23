// "On the agenda" on a town page (GET /v1/governments/:id/agenda): what was on the latest meetings'
// agendas, in the government's own words, and the results the record lists. Read-only, from the
// tables the nightly files use; every item passes the files' own gate (agendaItemPublishableSql) and
// carries its label (agendaCheckSql).
//
// A result belongs to the motion, not the matter: a motion to deny can pass. So the recorded action
// always travels with it, and `basis` says when the platform listed no motion result and we only
// read one from the action's words ("Denied"): the page then shows the words alone.
import { agendaCheckSql, agendaItemPublishableSql, type AgendaCheck } from "./agenda-crosscheck.js";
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
/** Decisions shown, and how many one body may take when there are several bodies. */
export const TOWN_AGENDA_DECISIONS = 5;
export const TOWN_AGENDA_PER_BODY = 2;
/** The newest held meetings searched for decisions, and the decided items read from each. */
const DECISION_MEETINGS = 30;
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
  items_with_result: number;
  items: TownAgendaItem[];
}
export interface TownAgenda {
  id: string;
  decisions: TownAgendaDecision[];
  meetings: TownAgendaMeeting[];
  checks: { key: AgendaCheck; label: string; means: string }[];
}

interface MeetingRow {
  id: number;
  source_id: number;
  date: string;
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
  outcome: string | null;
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
  basis: "motion" | "action" | null;
  check: AgendaCheck;
}
interface DecidedRow {
  id: number;
  meeting_id: number;
  platform: string;
  matter_id: string | null;
  title: string;
}

const MEETING_COLS = `m.id, m.meeting_source_id source_id, m.meeting_date date,
  COALESCE(${publicTextSql("meeting", "m", "body")}, ${publicTextSql("meeting", "m", "title")}) AS meeting_name,
  m.agenda_url, m.detail_url page_url, m.minutes_url`;
const HAS_ITEMS = `EXISTS (SELECT 1 FROM agenda_items ai WHERE ai.meeting_id = m.id
  AND ${agendaItemPublishableSql("ai")})`;
const AGENDA_ORDER = "ai.sequence IS NULL, ai.sequence, ai.id";
/** outcome_raw 'action:...' marks a result the loader read from the action's words. */
const TEXT_COLS = `ai.id, ai.meeting_id, ai.item_number number, ai.outcome,
  CASE WHEN ai.outcome IS NULL THEN NULL WHEN ai.outcome_raw LIKE 'action:%' THEN 'action'
       ELSE 'motion' END basis,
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
    const x = { outcome: r.outcome, basis: r.basis, action: screenPublicText(r.action) };
    results.set(JSON.stringify(x), x);
  }
  return {
    id: first.id,
    number: first.number,
    title: first.title,
    matter_file: screenPublicText(first.matter_file),
    results: [...results.values()],
    check: first.check,
  };
}

/**
 * One meeting's items in agenda order, each with the ids of its rows. Legistar can list a matter
 * again in the minutes, with the result and no place on the agenda (sequence null): such a row joins
 * the matter's agenda row instead of showing as a second item.
 */
export function foldMinutesRows<
  T extends { id: number; matter_id: string | null; sequence: number | null },
>(rows: readonly T[]): T[][] {
  const placed = new Map<string, T[]>();
  const out: T[][] = [];
  for (const r of rows) {
    const agendaRow =
      r.sequence === null && r.matter_id !== null ? placed.get(r.matter_id) : undefined;
    if (agendaRow) {
      agendaRow.push(r);
      continue;
    }
    const group = [r];
    out.push(group);
    if (r.sequence !== null && r.matter_id !== null && !placed.has(r.matter_id))
      placed.set(r.matter_id, group);
  }
  return out;
}

const MONTH =
  "(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?\\b";
const ROUTINE_RES = [
  /^\W*(?:motion to )?adjourn(?:ment)?\s*(?:\(.*\)|at .*)?\W*$/i,
  /^\W*(?:approv\w*|accept\w*|adopt\w*)\b.*\bminutes\W*$/i,
  new RegExp(`^\\W*(?:approv\\w*|accept\\w*|adopt\\w*)\\b.*${MONTH}.*\\bmeeting\\W*$`, "i"),
  /^\W*(?:discussion and )?(?:approv\w*|accept\w*|adopt\w*)(?: of)?(?: the| today['’]s| this)?(?: (?:consent|meeting|regular))* agenda\W*$/i,
];
/**
 * Titles of the acts every meeting has (adjourning, approving past minutes or the agenda). They are
 * listed under their meeting like any item, but never picked as one of the latest decisions.
 */
export const isRoutineTitle = (title: string): boolean => ROUTINE_RES.some((re) => re.test(title));

/**
 * The latest decisions, newest first: one per matter (its newest, even when the body's share is
 * used up, so an older committee vote never stands for a later one) and at most
 * TOWN_AGENDA_PER_BODY per body, unless only one body decided anything.
 */
export function pickDecisions<
  T extends { id: number; source_id: number; matter_id: string | null; body: string },
>(rows: readonly T[]): T[] {
  const oneBody = new Set(rows.map((r) => meetingBodyKey(r.body))).size <= 1;
  const matters = new Set<string>();
  const perBody = new Map<string, number>();
  const out: T[] = [];
  for (const r of rows) {
    if (out.length === TOWN_AGENDA_DECISIONS) break;
    const matter = r.matter_id ? `${r.source_id}:${r.matter_id}` : `item:${r.id}`;
    if (matters.has(matter)) continue;
    matters.add(matter);
    const body = meetingBodyKey(r.body);
    const n = perBody.get(body) ?? 0;
    if (!oneBody && n >= TOWN_AGENDA_PER_BODY) continue;
    perBody.set(body, n + 1);
    out.push(r);
  }
  return out;
}

/** The section's data, or null for a government we do not list. Empty lists when we hold no items. */
export async function governmentAgenda(
  db: D1Database,
  id: string,
  now: Date = new Date(),
): Promise<TownAgenda | null> {
  const today = now.toISOString().slice(0, 10);
  const until = new Date(now.getTime() + AHEAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  // Most places have no items: one index look-up settles them before any meeting is read.
  const gov = await db
    .prepare(
      `SELECT g.id, EXISTS (SELECT 1 FROM agenda_items ai WHERE ai.government_id = g.id
                 AND ai.superseded_at IS NULL AND ai.platform <> 'agendacenter') has_items
       FROM governments g WHERE g.id = ?1 AND g.is_active = 1`,
    )
    .bind(id)
    .first<{ id: string; has_items: number }>();
  if (!gov) return null;
  const checks = (Object.keys(AGENDA_CHECK_WORDS) as AgendaCheck[]).map((key) => ({
    key,
    ...AGENDA_CHECK_WORDS[key],
  }));
  const none: TownAgenda = { id: gov.id, decisions: [], meetings: [], checks };
  if (!gov.has_items) return none;

  const [aheadRows, heldRows] = await db.batch([
    db
      .prepare(
        `SELECT ${MEETING_COLS} ${PUBLISHED_MEETINGS_FROM}
           AND m.meeting_date > ?2 AND m.meeting_date <= ?3 AND ${HAS_ITEMS}
         ORDER BY m.meeting_date, m.id LIMIT ${TOWN_AGENDA_UPCOMING}`,
      )
      .bind(id, today, until),
    db
      .prepare(
        `SELECT ${MEETING_COLS} ${PUBLISHED_MEETINGS_FROM} AND m.meeting_date <= ?2 AND ${HAS_ITEMS}
         ORDER BY m.meeting_date DESC, m.id DESC LIMIT ${DECISION_MEETINGS}`,
      )
      .bind(id, today),
  ]);
  const ahead = rowsOf<MeetingRow>(aheadRows).reverse();
  const held = rowsOf<MeetingRow>(heldRows);
  const listed = [...ahead, ...held.slice(0, TOWN_AGENDA_MEETINGS - ahead.length)];
  if (listed.length === 0) return none;
  const byId = new Map(held.map((m) => [m.id, m]));

  const [placeRows, decidedRows] = await db.batch([
    db
      .prepare(
        `SELECT ai.id, ai.meeting_id, ai.matter_id, ai.sequence, ai.outcome,
                substr(sn.fetched_at, 1, 10) read_on
         FROM agenda_items ai LEFT JOIN source_snapshots sn ON sn.id = ai.snapshot_id
         WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")}
         ORDER BY ai.meeting_id, ${AGENDA_ORDER}`,
      )
      .bind(JSON.stringify(listed.map((m) => m.id))),
    // The first few of each meeting, so one long consent agenda cannot crowd out the rest.
    db
      .prepare(
        `SELECT ai.id, ai.meeting_id, ai.platform, ai.matter_id,
                ${publicTextSql("item", "ai", "title")} AS title
         FROM agenda_items ai JOIN meetings m ON m.id = ai.meeting_id
         WHERE ai.id IN (SELECT id FROM (
             SELECT ai.id, ROW_NUMBER() OVER (PARTITION BY ai.meeting_id ORDER BY ${AGENDA_ORDER}) n
             FROM agenda_items ai
             WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")}
               AND ai.outcome IN ('passed', 'failed')
               AND COALESCE(ai.item_type, '') <> 'procedural')
           WHERE n <= ${DECISIONS_PER_MEETING})
         ORDER BY m.meeting_date DESC, m.id DESC, ${AGENDA_ORDER}`,
      )
      .bind(JSON.stringify(held.map((m) => m.id))),
  ]);

  const places = rowsOf<PlaceRow>(placeRows);
  const folded = listed.map((m) => {
    const rows = places.filter((r) => r.meeting_id === m.id);
    const items = foldMinutesRows(rows);
    return {
      m,
      total: items.length,
      withResult: items.filter((g) => g.some((r) => r.outcome !== null)).length,
      asOf: rows.reduce<string | null>(
        (a, r) => (r.read_on && (!a || r.read_on > a) ? r.read_on : a),
        null,
      ),
      items: items.slice(0, TOWN_AGENDA_ITEMS),
    };
  });
  const picked = pickDecisions(
    rowsOf<DecidedRow>(decidedRows)
      .filter((r) => !isRoutineTitle(r.title))
      .map((r) => {
        const m = byId.get(r.meeting_id)!;
        return { ...r, source_id: m.source_id, body: bodyName(m) };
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
       SELECT f.pick, ${TEXT_COLS}, mt.source_id, mt.date, mt.meeting_name, mt.agenda_url,
              mt.page_url, mt.minutes_url
       FROM f JOIN agenda_items ai ON ai.id = f.id
       JOIN (SELECT ${MEETING_COLS} ${PUBLISHED_MEETINGS_FROM} AND m.meeting_date <= ?3
               AND m.id IN (SELECT y.meeting_id FROM f JOIN agenda_items y ON y.id = f.id)) mt
         ON mt.id = ai.meeting_id AND mt.source_id = f.source
       WHERE ${agendaItemPublishableSql("ai")}
       ORDER BY mt.date DESC, ai.meeting_id DESC, ${AGENDA_ORDER}`,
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
