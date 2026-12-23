// "On the agenda" on a town page (GET /v1/governments/:id/agenda): what was on the latest meetings'
// agendas, in the government's own words, and what was decided when the record says so. Read-only,
// from the tables the nightly files use; every item passes the files' own gate
// (agendaItemPublishableSql) and shows its label (agendaCheckSql).
//
// An outcome belongs to the motion, not the matter: a motion to deny can pass. So the recorded
// action always travels with the outcome, and nothing here says what a town "decided" beyond it.
import { agendaCheckSql, agendaItemPublishableSql, type AgendaCheck } from "./agenda-crosscheck.js";
import { MEETINGS_FROM } from "./public-site.js";
import { screenMeetingName, screenPublicText } from "./name-screen.js";
import { publicTextSql } from "./public-title.js";

/** Meetings listed with their items. */
export const TOWN_AGENDA_MEETINGS = 5;
/** Items listed per meeting; the rest are counted and the official agenda is linked. */
export const TOWN_AGENDA_ITEMS = 100;
/** Decisions shown, and how many of them one body may take: a busy committee must not fill the list. */
export const TOWN_AGENDA_DECISIONS = 5;
export const TOWN_AGENDA_PER_BODY = 2;
/** The newest held meetings searched for decisions, and the decided items read from them. */
const DECISION_MEETINGS = 30;
const DECISION_ROWS = 300;
/** A meeting this far ahead may be listed when its agenda is out. */
const AHEAD_DAYS = 30;
/** Other entries listed for one matter. */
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

export interface TownAgendaItem {
  id: number;
  number: string | null;
  title: string;
  matter_file: string | null;
  action: string | null;
  /** passed | failed | other, of the recorded motion; null when the record lists none. */
  outcome: string | null;
  check: AgendaCheck;
}
export interface TownAgendaEntry extends TownAgendaItem {
  date: string;
  body: string;
  agenda_url: string | null;
  minutes_url: string | null;
}
export interface TownAgendaDecision extends TownAgendaEntry {
  /** The same matter at this government's other meetings, newest first. */
  same_matter: TownAgendaEntry[];
}
export interface TownAgendaMeeting {
  date: string;
  body: string;
  upcoming: boolean;
  agenda_url: string | null;
  minutes_url: string | null;
  /** When its items were last read from the meeting site. */
  read_on: string | null;
  items_total: number;
  items_with_outcome: number;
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
  date: string;
  meeting_name: string | null;
  agenda_url: string | null;
  minutes_url: string | null;
}
interface ItemRow extends TownAgendaItem {
  meeting_id: number;
  platform: string;
  matter_id: string | null;
}

const MEETING_COLS = `m.id, m.meeting_date date,
  COALESCE(${publicTextSql("meeting", "m", "body")}, ${publicTextSql("meeting", "m", "title")}) AS meeting_name,
  COALESCE(m.agenda_url, m.detail_url) agenda_url, m.minutes_url`;
const HAS_ITEMS = `EXISTS (SELECT 1 FROM agenda_items ai WHERE ai.meeting_id = m.id
  AND ${agendaItemPublishableSql("ai")})`;
const ITEM_COLS = `ai.id, ai.meeting_id, ai.platform, ai.matter_id, ai.item_number number, ai.outcome,
  ${publicTextSql("item", "ai", "title")} AS title,
  ${publicTextSql("item", "ai", "matter_file")} AS matter_file,
  ${publicTextSql("item", "ai", "action")} AS action`;
const IN_LIST = "(SELECT value FROM json_each(?1))";

const publicItem = (r: ItemRow): TownAgendaItem => ({
  id: r.id,
  number: r.number,
  title: r.title,
  matter_file: screenPublicText(r.matter_file),
  action: screenPublicText(r.action),
  outcome: r.outcome,
  check: r.check,
});
const bodyName = (m: MeetingRow) => screenMeetingName(m.meeting_name) ?? "Meeting";
const publicEntry = (r: ItemRow, m: MeetingRow): TownAgendaEntry => ({
  ...publicItem(r),
  date: m.date,
  body: bodyName(m),
  agenda_url: m.agenda_url,
  minutes_url: m.minutes_url,
});

/** Newest first; one entry per matter, at most TOWN_AGENDA_PER_BODY per body. */
export function pickDecisions<
  T extends { id: number; platform: string; matter_id: string | null; body: string },
>(rows: readonly T[]): T[] {
  const matters = new Set<string>();
  const perBody = new Map<string, number>();
  const out: T[] = [];
  for (const r of rows) {
    if (out.length === TOWN_AGENDA_DECISIONS) break;
    const key = r.matter_id ? `${r.platform}:${r.matter_id}` : `item:${r.id}`;
    const n = perBody.get(r.body) ?? 0;
    if (matters.has(key) || n >= TOWN_AGENDA_PER_BODY) continue;
    matters.add(key);
    perBody.set(r.body, n + 1);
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
  const ahead = new Date(now.getTime() + AHEAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  const gov = await db
    .prepare("SELECT id FROM governments WHERE id = ?1 AND is_active = 1")
    .bind(id)
    .first<{ id: string }>();
  if (!gov) return null;
  const checks = (Object.keys(AGENDA_CHECK_WORDS) as AgendaCheck[]).map((key) => ({
    key,
    ...AGENDA_CHECK_WORDS[key],
  }));

  const recent = (
    await db
      .prepare(
        `SELECT ${MEETING_COLS} ${MEETINGS_FROM} AND m.meeting_date <= ?2 AND ${HAS_ITEMS}
         ORDER BY m.meeting_date DESC, m.id DESC LIMIT ${DECISION_MEETINGS}`,
      )
      .bind(id, ahead)
      .all<MeetingRow>()
  ).results;
  if (recent.length === 0) return { id: gov.id, decisions: [], meetings: [], checks };
  const byId = new Map(recent.map((m) => [m.id, m]));
  const listed = recent.slice(0, TOWN_AGENDA_MEETINGS);
  const held = recent.filter((m) => m.date <= today);

  const [itemRows, countRows, decidedRows] = await db.batch([
    db
      .prepare(
        `SELECT ${ITEM_COLS}, ${agendaCheckSql("ai")} AS "check" FROM agenda_items ai
         WHERE ai.id IN (SELECT id FROM (
             SELECT ai.id, ROW_NUMBER() OVER (PARTITION BY ai.meeting_id
                      ORDER BY ai.sequence IS NULL, ai.sequence, ai.id) n
             FROM agenda_items ai
             WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")})
           WHERE n <= ${TOWN_AGENDA_ITEMS})
         ORDER BY ai.meeting_id, ai.sequence IS NULL, ai.sequence, ai.id`,
      )
      .bind(JSON.stringify(listed.map((m) => m.id))),
    db
      .prepare(
        `SELECT ai.meeting_id, COUNT(*) n, SUM(ai.outcome IS NOT NULL) decided,
                (SELECT MAX(substr(sn.fetched_at, 1, 10)) FROM source_snapshots sn
                 WHERE sn.id = MAX(ai.snapshot_id)) read_on
         FROM agenda_items ai
         WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")}
         GROUP BY ai.meeting_id`,
      )
      .bind(JSON.stringify(listed.map((m) => m.id))),
    db
      .prepare(
        `SELECT ${ITEM_COLS} FROM agenda_items ai JOIN meetings m ON m.id = ai.meeting_id
         WHERE ai.meeting_id IN ${IN_LIST} AND ${agendaItemPublishableSql("ai")}
           AND ai.outcome IN ('passed', 'failed') AND COALESCE(ai.item_type, '') <> 'procedural'
         ORDER BY m.meeting_date DESC, m.id DESC, ai.sequence IS NULL, ai.sequence, ai.id
         LIMIT ${DECISION_ROWS}`,
      )
      .bind(JSON.stringify(held.map((m) => m.id))),
  ]);

  const picked = pickDecisions(
    ((decidedRows?.results ?? []) as unknown as ItemRow[]).map((r) => ({
      ...r,
      body: bodyName(byId.get(r.meeting_id)!),
    })),
  );
  const entries = await decisionEntries(db, id, ahead, picked);

  const counts = new Map(
    (
      (countRows?.results ?? []) as {
        meeting_id: number;
        n: number;
        decided: number;
        read_on: string | null;
      }[]
    ).map((r) => [r.meeting_id, r]),
  );
  const items = (itemRows?.results ?? []) as unknown as ItemRow[];
  return {
    id: gov.id,
    decisions: entries,
    meetings: listed.map((m) => ({
      date: m.date,
      body: bodyName(m),
      upcoming: m.date > today,
      agenda_url: m.agenda_url,
      minutes_url: m.minutes_url,
      read_on: counts.get(m.id)?.read_on ?? null,
      items_total: counts.get(m.id)?.n ?? 0,
      items_with_outcome: counts.get(m.id)?.decided ?? 0,
      items: items.filter((r) => r.meeting_id === m.id).map(publicItem),
    })),
    checks,
  };
}

/** The picked decisions with their labels, and each one's matter at the government's other meetings. */
async function decisionEntries(
  db: D1Database,
  governmentId: string,
  ahead: string,
  picked: readonly ItemRow[],
): Promise<TownAgendaDecision[]> {
  if (picked.length === 0) return [];
  // The platform's own matter id, not its printed number: that is what the index is on (the unary
  // + keeps SQLite from reading every item of the government instead).
  const keys = picked.map((p) => ({ id: p.id, platform: p.platform, matter: p.matter_id }));
  const rows = (
    await db
      .prepare(
        `WITH k AS (SELECT json_extract(value, '$.id') id, json_extract(value, '$.platform') platform,
                           json_extract(value, '$.matter') matter FROM json_each(?2)),
              f AS (SELECT k.id pick, k.id FROM k
                    UNION SELECT k.id, x.id FROM k JOIN agenda_items x
                      ON x.platform = k.platform AND x.matter_id = k.matter
                    WHERE +x.government_id = ?1)
         SELECT f.pick, ${ITEM_COLS}, ${agendaCheckSql("ai")} AS "check", mt.date, mt.meeting_name,
                mt.agenda_url, mt.minutes_url
         FROM f JOIN agenda_items ai ON ai.id = f.id
         JOIN (SELECT ${MEETING_COLS} ${MEETINGS_FROM} AND m.meeting_date <= ?3
                 AND m.id IN (SELECT y.meeting_id FROM f JOIN agenda_items y ON y.id = f.id)) mt
           ON mt.id = ai.meeting_id
         WHERE ${agendaItemPublishableSql("ai")}
         ORDER BY mt.date DESC, ai.id DESC`,
      )
      .bind(governmentId, JSON.stringify(keys), ahead)
      .all<ItemRow & MeetingRow & { pick: number }>()
  ).results;
  return picked.flatMap((p) => {
    const own = rows.find((r) => r.pick === p.id && r.id === p.id);
    if (!own) return [];
    return [
      {
        ...publicEntry(own, own),
        same_matter: rows
          .filter((r) => r.pick === p.id && r.id !== p.id)
          .slice(0, SAME_MATTER_MAX)
          .map((r) => publicEntry(r, r)),
      },
    ];
  });
}
