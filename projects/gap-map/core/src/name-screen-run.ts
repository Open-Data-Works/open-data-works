// Runs the private-name screen over stored agenda items (Desk task odw-build-name-screen):
// the idempotent, resumable backfill behind POST /admin/agenda-items/name-screen, also run after
// any loader pass (a changed title clears its screen, migration 0035, so it shows as under review
// until this has run again). Reads agenda_items.title and writes only title_public and
// name_screen; the original title is never changed. Results carry counts and ids, never titles.
import {
  NAME_SCREEN_REASONS,
  NAME_SCREEN_VERSION,
  officialNameKeys,
  screenItemTitle,
  type NameScreenReason,
} from "./name-screen.js";

export const MAX_NAME_SCREEN_PAGE = 500;
const WRITE_BATCH = 50;
/** Meetings per rescreen read. */
const RESCREEN_MEETINGS = 50;
/** Meetings per clearing write. */
const CLEAR_MEETINGS = 500;

export interface NameScreenRun {
  /** Rows screened in this page. */
  screened: number;
  /** Rows with a title_public: a name or contact masked, or the whole title withheld. */
  flagged: number;
  /** Rows whose whole title is withheld, by the class that withheld it (case-screen.ts). */
  withheld: { case: number; private: number; applicant: number };
  /** Rows with a phone number, email or plate masked. */
  contacts: number;
  /** Rows whose title changed under us and were left for the next run. */
  skipped: number;
  reasons: Record<NameScreenReason, number>;
  /** Pass as afterId for the next page; null when the pass is complete. */
  nextAfterId: number | null;
  dryRun: boolean;
  version: string;
}

export class NameScreenInputError extends Error {}

interface ItemRow {
  id: number;
  government_id: string;
  title: string;
  section: string | null;
  body: string | null;
  meeting_title: string | null;
  government: string | null;
}

/** The screen's input rows: the title and what the class rule reads. One key read per join. */
const ITEM_ROWS_SQL = `SELECT i.id, i.government_id, i.title, i.section, m.body,
         m.title meeting_title, g.name || ' ' || COALESCE(g.county_name, '') government
       FROM agenda_items i LEFT JOIN meetings m ON m.id = i.meeting_id
       LEFT JOIN governments g ON g.id = i.government_id`;

/**
 * A government's officials: the roster and the roll-call names linked to it (official_vote_names;
 * rows ruled not a person are left out). Raw vote rows are not scanned: that read is the whole
 * vote table of a large tenant on every page.
 */
export async function officialsOf(
  db: D1Database,
  governmentIds: string[],
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (governmentIds.length === 0) return out;
  const { results } = await db
    .prepare(
      `SELECT government_id g, display_name n FROM officials
         WHERE government_id IN (SELECT value FROM json_each(?1))
       UNION SELECT government_id, person_name FROM official_vote_names
         WHERE government_id IN (SELECT value FROM json_each(?1))
           AND match_rule <> 'not_a_person'`,
    )
    .bind(JSON.stringify(governmentIds))
    .all<{ g: string; n: string }>();
  const names = new Map<string, string[]>();
  for (const r of results) names.set(r.g, [...(names.get(r.g) ?? []), r.n]);
  for (const [g, list] of names) out.set(g, officialNameKeys(list));
  return out;
}

/**
 * Screens up to `limit` items after `afterId` whose screen is not the current version, in id
 * order. A second run over the same rows screens nothing (idempotent). A write is guarded by the
 * title and section it screened: a row the loader changed meanwhile keeps its cleared screen.
 */
export async function screenAgendaTitles(
  db: D1Database,
  opts: { afterId?: number; limit?: number; dryRun?: boolean } = {},
): Promise<NameScreenRun> {
  const afterId = opts.afterId ?? 0;
  const limit = opts.limit ?? MAX_NAME_SCREEN_PAGE;
  const dryRun = opts.dryRun ?? false;
  if (!Number.isInteger(afterId) || afterId < 0)
    throw new NameScreenInputError("after_id must be a non-negative integer");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_NAME_SCREEN_PAGE)
    throw new NameScreenInputError(`limit must be an integer 1-${MAX_NAME_SCREEN_PAGE}`);

  const { results: rows } = await db
    .prepare(
      `${ITEM_ROWS_SQL}
       WHERE i.id > ?1 AND i.name_screen IS NOT ?2 ORDER BY i.id LIMIT ?3`,
    )
    .bind(afterId, NAME_SCREEN_VERSION, limit)
    .all<ItemRow>();
  return {
    ...(await screenRows(db, rows, dryRun)),
    nextAfterId: rows.length === limit ? (rows[rows.length - 1] as ItemRow).id : null,
    dryRun,
    version: NAME_SCREEN_VERSION,
  };
}

/**
 * Clears the screen of these meetings' items, so they show as under review and the nightly export
 * waits. Run it before a write that changes a meeting's body or title: if what follows fails, the
 * next name-screen pass still finds them.
 */
export async function clearMeetingScreens(
  db: D1Database,
  meetingIds: readonly number[],
): Promise<void> {
  for (let i = 0; i < meetingIds.length; i += CLEAR_MEETINGS)
    await db
      .prepare(
        `UPDATE agenda_items SET name_screen = NULL
         WHERE meeting_id IN (SELECT value FROM json_each(?1)) AND name_screen IS NOT NULL`,
      )
      .bind(JSON.stringify(meetingIds.slice(i, i + CLEAR_MEETINGS)))
      .run();
}

/** Screens every item of these meetings again: their body or title changed, which the rule reads. */
export async function rescreenMeetings(
  db: D1Database,
  meetingIds: readonly number[],
): Promise<number> {
  let screened = 0;
  for (let i = 0; i < meetingIds.length; i += RESCREEN_MEETINGS) {
    const { results } = await db
      .prepare(
        `${ITEM_ROWS_SQL}
         WHERE i.meeting_id IN (SELECT value FROM json_each(?1)) ORDER BY i.id`,
      )
      .bind(JSON.stringify(meetingIds.slice(i, i + RESCREEN_MEETINGS)))
      .all<ItemRow>();
    if (results.length > 0) screened += (await screenRows(db, results, false)).screened;
  }
  return screened;
}

async function screenRows(
  db: D1Database,
  rows: readonly ItemRow[],
  dryRun: boolean,
): Promise<Omit<NameScreenRun, "nextAfterId" | "dryRun" | "version">> {
  const officials = await officialsOf(db, [...new Set(rows.map((r) => r.government_id))]);
  const reasons = Object.fromEntries(NAME_SCREEN_REASONS.map((r) => [r, 0])) as Record<
    NameScreenReason,
    number
  >;
  const writes: D1PreparedStatement[] = [];
  const withheld = { case: 0, private: 0, applicant: 0 };
  let flagged = 0;
  let contacts = 0;
  for (const r of rows) {
    const res = screenItemTitle(
      r.title,
      {
        body: r.body,
        meetingTitle: r.meeting_title,
        section: r.section,
        government: r.government,
      },
      officials.get(r.government_id),
    );
    if (res.titlePublic !== null) flagged++;
    if (res.withheld) withheld[res.withheld]++;
    else for (const k of res.names.reasons) reasons[k]++;
    if (res.contacts) contacts++;
    writes.push(
      db
        .prepare(
          `UPDATE agenda_items SET title_public = ?1, name_screen = ?2
           WHERE id = ?3 AND title = ?4 AND section IS ?5`,
        )
        .bind(res.titlePublic, NAME_SCREEN_VERSION, r.id, r.title, r.section),
    );
  }
  let skipped = 0;
  if (!dryRun) {
    for (let i = 0; i < writes.length; i += WRITE_BATCH) {
      const out = await db.batch(writes.slice(i, i + WRITE_BATCH));
      skipped += out.filter((o) => o.meta.changes === 0).length;
    }
  }
  return { screened: rows.length, flagged, withheld, contacts, skipped, reasons };
}

export interface NameScreenStatus {
  version: string;
  items: number;
  /** Items whose screen is the current version. */
  current: number;
  /** Items not yet at this version; the nightly export refuses while there are any. */
  pending: number;
  /** Current items with a masked or withheld title. */
  masked: number;
}

export async function nameScreenStatus(db: D1Database): Promise<NameScreenStatus> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) items, COALESCE(SUM(name_screen = ?1), 0) cur,
              COALESCE(SUM(name_screen = ?1 AND title_public IS NOT NULL), 0) masked
       FROM agenda_items`,
    )
    .bind(NAME_SCREEN_VERSION)
    .first<{ items: number; cur: number; masked: number }>();
  const items = r?.items ?? 0;
  const current = r?.cur ?? 0;
  return {
    version: NAME_SCREEN_VERSION,
    items,
    current,
    pending: items - current,
    masked: r?.masked ?? 0,
  };
}
