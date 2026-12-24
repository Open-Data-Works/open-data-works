// The takedown list: names removed because that person asked (docs/CONTENT-POLICY.md). It lives in
// flow_runs, never in git: one active row per meeting, whose `detail` holds the exact words to
// remove. publicTextSql takes them out of everything that meeting shows (its name, documents,
// agenda items and motions) for a page, a receipt or a file; the stored original is never changed.
//
// Kept per meeting, not per item: a revised agenda can renumber its items, and an item's section
// often repeats another item's title, so a name removed from one row would come back in another.

/** flow_runs.flow; subject_id is the meeting id. Status `active` applies, `lifted` does not. */
export const TAKEDOWN_FLOW = "takedown";
/** What stands where a removed name was. */
export const TAKEDOWN_MASK = "[name removed on request]";
/** Spellings one meeting can hold, over all requests: the SQL nests one replace() for each. */
export const MAX_TAKEDOWN_WORDS = 20;

/** SQL for `text` as the public may see it: the words removed from `meetingId` replaced. */
export function withTakedownsSql(meetingId: string, text: string): string {
  let out = text;
  for (let n = 0; n < MAX_TAKEDOWN_WORDS; n++)
    // replace() with an empty pattern returns the text unchanged.
    out = `replace(${out}, COALESCE(json_extract(td.detail, '$.words[${n}]'), ''), '${TAKEDOWN_MASK}')`;
  // The IN list is read once per statement; the inner query runs only for a listed meeting.
  return `CASE WHEN ${meetingId} IN (SELECT CAST(subject_id AS INTEGER) FROM flow_runs
             WHERE flow = '${TAKEDOWN_FLOW}' AND status = 'active')
         THEN (SELECT ${out} FROM flow_runs td
               WHERE td.flow = '${TAKEDOWN_FLOW}' AND td.subject_id = CAST(${meetingId} AS TEXT)
                 AND td.status = 'active' ORDER BY td.id DESC LIMIT 1)
         ELSE ${text} END`;
}

/** The same in code: what the public text of a listed meeting must read. */
export const removeWords = (text: string, words: readonly string[]): string =>
  words.reduce((t, w) => (w ? t.split(w).join(TAKEDOWN_MASK) : t), text);

export class TakedownInputError extends Error {}

export interface TakedownTarget {
  meetingId?: unknown;
  /** An agenda item: its meeting is the one listed. */
  itemId?: unknown;
}

async function meetingOf(db: D1Database, { meetingId, itemId }: TakedownTarget): Promise<number> {
  if ((meetingId === undefined) === (itemId === undefined))
    throw new TakedownInputError("send meeting_id or item_id, one of them");
  const id = meetingId ?? itemId;
  if (!Number.isInteger(id) || (id as number) < 1)
    throw new TakedownInputError("the id must be a positive integer");
  if (itemId === undefined) return id as number;
  const row = await db
    .prepare("SELECT meeting_id FROM agenda_items WHERE id = ?1")
    .bind(id)
    .first<{ meeting_id: number }>();
  if (!row) throw new TakedownInputError(`no agenda item ${String(id)}`);
  return row.meeting_id;
}

/** Every stored text a public read of the meeting can show; null when there is no such meeting. */
async function textsOf(db: D1Database, meetingId: number): Promise<string[] | null> {
  const res = await db.batch<Record<string, string | null>>([
    db.prepare("SELECT body, title FROM meetings WHERE id = ?1").bind(meetingId),
    db.prepare("SELECT label FROM meeting_documents WHERE meeting_id = ?1").bind(meetingId),
    db
      .prepare(
        `SELECT title, section, matter_file, action, outcome_raw FROM agenda_items
         WHERE meeting_id = ?1`,
      )
      .bind(meetingId),
    db
      .prepare(
        `SELECT DISTINCT v.motion FROM agenda_items i
         JOIN agenda_item_votes v ON v.agenda_item_id = i.id WHERE i.meeting_id = ?1`,
      )
      .bind(meetingId),
    db
      .prepare(
        `SELECT l.label FROM agenda_items i
         JOIN agenda_item_attachments l ON l.agenda_item_id = i.id WHERE i.meeting_id = ?1`,
      )
      .bind(meetingId),
  ]);
  if (!res[0]?.results.length) return null;
  return res
    .flatMap((r) => r.results.flatMap((row) => Object.values(row)))
    .filter((t) => !!t) as string[];
}

/** Finds a word in any case, spacing, quote or dash style, and accent encoding. */
function anyForm(word: string): RegExp {
  const pattern = (w: string) =>
    w
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+")
      .replace(/['‘’ʼ`]/g, "['‘’ʼ`]")
      .replace(/["“”]/g, '["“”]')
      .replace(/[-‐‑–—]/g, "[-‐‑–—]");
  return new RegExp(`${pattern(word.normalize("NFC"))}|${pattern(word.normalize("NFD"))}`, "giu");
}

/** A spelling, and the two a record may use later: capitals and Title Case. */
const forms = (w: string): string[] => [
  w,
  w.toUpperCase(),
  w.toLowerCase().replace(/(?<![\p{L}\p{M}\p{N}])\p{L}/gu, (c) => c.toUpperCase()),
];

const activeWords = async (db: D1Database, meetingId: number): Promise<string[]> => {
  const row = await db
    .prepare(
      `SELECT detail FROM flow_runs WHERE flow = ?1 AND subject_id = ?2 AND status = 'active'
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(TAKEDOWN_FLOW, String(meetingId))
    .first<{ detail: string }>();
  return row ? (JSON.parse(row.detail) as { words: string[] }).words : [];
};

/** Up to 50 other meetings of the same government whose stored text holds one of the spellings. */
async function otherMeetings(
  db: D1Database,
  meetingId: number,
  spellings: readonly string[],
): Promise<number[]> {
  const has = (...columns: string[]) =>
    `EXISTS (SELECT 1 FROM json_each(?2) w WHERE instr(${columns
      .map((c) => `COALESCE(${c}, '')`)
      .join(" || char(10) || ")}, w.value) > 0)`;
  const gov = "(SELECT government_id FROM meetings WHERE id = ?1)";
  const { results } = await db
    .prepare(
      `SELECT id FROM (
         SELECT m.id FROM meetings m WHERE m.government_id = ${gov} AND ${has("m.body", "m.title")}
         UNION SELECT i.meeting_id FROM agenda_items i WHERE i.government_id = ${gov}
           AND ${has("i.title", "i.section", "i.matter_file", "i.action", "i.outcome_raw")}
         UNION SELECT i.meeting_id FROM agenda_items i
           JOIN agenda_item_votes v ON v.agenda_item_id = i.id
           WHERE i.government_id = ${gov} AND ${has("v.motion")}
         UNION SELECT l.meeting_id FROM meetings m JOIN meeting_documents l ON l.meeting_id = m.id
           WHERE m.government_id = ${gov} AND ${has("l.label")}
         UNION SELECT i.meeting_id FROM agenda_items i
           JOIN agenda_item_attachments l ON l.agenda_item_id = i.id
           WHERE i.government_id = ${gov} AND ${has("l.label")})
       WHERE id <> ?1 ORDER BY id DESC LIMIT 50`,
    )
    .bind(meetingId, JSON.stringify(spellings))
    .all<{ id: number }>();
  return results.map((r) => r.id);
}

/** ran_at moves, so the nightly's change check sees it. */
const liftStatement = (db: D1Database, meetingId: number, at: string) =>
  db
    .prepare(
      `UPDATE flow_runs SET status = 'lifted', ran_at = ?3
       WHERE flow = ?1 AND subject_id = ?2 AND status = 'active'`,
    )
    .bind(TAKEDOWN_FLOW, String(meetingId), at);

/**
 * Removes a name from a meeting, beside any removed there before. Each word is looked for in the
 * meeting's text in any case and stored as spelled there, in capitals and in Title Case, so a name
 * the government adds later is covered too. A word that is not there, or is only part of a longer
 * one, is refused. Errors never repeat a word. `other_meetings`: this government's meetings that
 * hold the name as well (a continued hearing, a second source); each needs its own request.
 */
export async function addTakedown(
  db: D1Database,
  input: TakedownTarget & { words: unknown },
): Promise<{ meeting_id: number; words: number; places: number; other_meetings: number[] }> {
  const { words } = input;
  if (
    !Array.isArray(words) ||
    words.length < 1 ||
    !words.every((w): w is string => typeof w === "string" && w.trim().length >= 2)
  )
    throw new TakedownInputError("words must be a list of texts of 2 or more characters");
  const id = await meetingOf(db, input);
  const texts = await textsOf(db, id);
  if (!texts) throw new TakedownInputError(`no meeting ${id}`);

  const before = await activeWords(db, id);
  const spelled = new Set(before);
  const asked = new Set<string>();
  words.forEach((raw, n) => {
    const word = raw.trim();
    const where = `word ${n + 1}`;
    if (TAKEDOWN_MASK.toLowerCase().includes(word.toLowerCase()))
      throw new TakedownInputError(`${where} is part of the text that replaces a name`);
    const found = texts.flatMap((t) =>
      [...t.matchAll(anyForm(word))].map((m) => ({
        text: m[0],
        inside:
          (/^[\p{L}\p{N}]/u.test(m[0]) && /[\p{L}\p{N}]$/u.test(t.slice(0, m.index))) ||
          (/[\p{L}\p{N}]$/u.test(m[0]) && /^[\p{L}\p{N}]/u.test(t.slice(m.index + m[0].length))),
      })),
    );
    if (found.length === 0)
      throw new TakedownInputError(`${where} is not in the text of meeting ${id}`);
    if (found.some((f) => f.inside))
      throw new TakedownInputError(
        `${where} is also part of a longer word in meeting ${id}: send the full name`,
      );
    for (const f of found.flatMap((f) => forms(f.text))) {
      spelled.add(f);
      asked.add(f);
    }
  });
  if (spelled.size > MAX_TAKEDOWN_WORDS)
    throw new TakedownInputError(
      `meeting ${id} would have ${spelled.size} spellings to remove; ${MAX_TAKEDOWN_WORDS} is the most`,
    );
  // Longest first: a surname listed beside the full name must not break it up.
  const all = [...spelled].sort((a, b) => b.length - a.length);
  const at = new Date().toISOString();
  // The same list again changes nothing, so it must not look new to the nightly or the Zenodo gate.
  const changed = all.length > before.length;
  // One batch: a failed insert must not leave the earlier names showing.
  if (changed)
    await db.batch([
      liftStatement(db, id, at),
      db
        .prepare(
          "INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at) VALUES (?1, ?2, 'active', ?3, ?4)",
        )
        .bind(TAKEDOWN_FLOW, String(id), JSON.stringify({ words: all }), at),
    ]);
  return {
    meeting_id: id,
    words: all.length,
    places: texts.filter((t) => removeWords(t, all) !== t).length,
    other_meetings: await otherMeetings(db, id, [...asked]),
  };
}

/**
 * Listed meetings a person must look at: a name may show again (`missed`), or the government's text
 * no longer holds it as listed (`places` 0). The daily report raises them; ids and counts only.
 */
export async function takedownsToCheck(
  db: D1Database,
): Promise<{ meeting_id: number; places: number; missed: number }[]> {
  return (await listTakedowns(db))
    .filter((t) => t.missed > 0 || t.places === 0)
    .map(({ meeting_id, places, missed }) => ({ meeting_id, places, missed }));
}

/** Takes a meeting off the list: all its text shows as published again. */
export async function liftTakedown(
  db: D1Database,
  target: TakedownTarget,
): Promise<{ meeting_id: number; lifted: number }> {
  const id = await meetingOf(db, target);
  const r = await liftStatement(db, id, new Date().toISOString()).run();
  return { meeting_id: id, lifted: r.meta.changes };
}

/**
 * The list, without the words. `places` counts the meeting's stored texts that hold one today: 0
 * means the government changed its record, so look whether the name is there in another spelling.
 * `missed` counts the texts that still show one in a form that is not stored: send the words again.
 */
export async function listTakedowns(
  db: D1Database,
): Promise<{ meeting_id: number; since: string; words: number; places: number; missed: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT subject_id, detail, ran_at FROM flow_runs
       WHERE flow = ?1 AND status = 'active' ORDER BY id DESC LIMIT 200`,
    )
    .bind(TAKEDOWN_FLOW)
    .all<{ subject_id: string; detail: string; ran_at: string }>();
  const out = [];
  for (const r of results) {
    const { words } = JSON.parse(r.detail) as { words: string[] };
    const meeting_id = Number(r.subject_id);
    const texts = (await textsOf(db, meeting_id)) ?? [];
    const places = texts.filter((t) => removeWords(t, words) !== t).length;
    const missed = texts.filter((t) =>
      words.some((w) => anyForm(w).test(removeWords(t, words))),
    ).length;
    out.push({ meeting_id, since: r.ran_at, words: words.length, places, missed });
  }
  return out;
}

// ── Names in built files ───────────────────────────────────────────────────────────────────────
// A card that reads a built file with names (stored-files.ts) has no meeting to list. Here the
// record is listed by its kind and official id, so the name itself is stored nowhere, and a rebuilt
// file stays covered. Whoever reads the file masks the listed records.

/** flow_runs.flow; subject_id is `kind:key`. Apart from TAKEDOWN_FLOW, whose ids are meetings. */
export const RECORD_TAKEDOWN_FLOW = "takedown_record";
/** Each kind of record that can be listed, and what its official id looks like. */
export const TAKEDOWN_RECORD_KINDS = {
  /** An EPA discharge permit: the sewage plants card. */
  permit: /^[A-Z]{2}[A-Z0-9]{7}$/,
} as const satisfies Record<string, RegExp>;
export type TakedownRecordKind = keyof typeof TAKEDOWN_RECORD_KINDS;

/** The kind and key of a request, or an error that says what is wrong with them. */
export function parseTakedownRecord(
  kind: unknown,
  key: unknown,
): { kind: TakedownRecordKind; key: string } {
  if (typeof kind !== "string" || !Object.hasOwn(TAKEDOWN_RECORD_KINDS, kind))
    throw new TakedownInputError(
      `kind must be one of: ${Object.keys(TAKEDOWN_RECORD_KINDS).join(", ")}`,
    );
  const known = kind as TakedownRecordKind;
  if (typeof key !== "string" || !TAKEDOWN_RECORD_KINDS[known].test(key))
    throw new TakedownInputError(`key must be the official id of the ${kind}`);
  return { kind: known, key };
}

/** Lists a record. Asking twice changes nothing. */
export async function addRecordTakedown(
  db: D1Database,
  kind: TakedownRecordKind,
  key: string,
): Promise<{ kind: string; key: string; added: number }> {
  const r = await db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, ran_at)
       SELECT ?1, ?2, 'active', ?3 WHERE NOT EXISTS
         (SELECT 1 FROM flow_runs WHERE flow = ?1 AND subject_id = ?2 AND status = 'active')`,
    )
    .bind(RECORD_TAKEDOWN_FLOW, `${kind}:${key}`, new Date().toISOString())
    .run();
  return { kind, key, added: r.meta.changes };
}

/** Takes a record off the list: it shows as published again. */
export async function liftRecordTakedown(
  db: D1Database,
  kind: TakedownRecordKind,
  key: string,
): Promise<{ kind: string; key: string; lifted: number }> {
  const r = await db
    .prepare(
      `UPDATE flow_runs SET status = 'lifted', ran_at = ?3
       WHERE flow = ?1 AND subject_id = ?2 AND status = 'active'`,
    )
    .bind(RECORD_TAKEDOWN_FLOW, `${kind}:${key}`, new Date().toISOString())
    .run();
  return { kind, key, lifted: r.meta.changes };
}

/** Every listed record. No LIMIT: a cut list would show a removed name again. */
export async function listRecordTakedowns(
  db: D1Database,
): Promise<{ kind: string; key: string; since: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT subject_id, ran_at FROM flow_runs WHERE flow = ?1 AND status = 'active' ORDER BY id`,
    )
    .bind(RECORD_TAKEDOWN_FLOW)
    .all<{ subject_id: string; ran_at: string }>();
  return results.map((r) => {
    const colon = r.subject_id.indexOf(":");
    return {
      kind: r.subject_id.slice(0, colon),
      key: r.subject_id.slice(colon + 1),
      since: r.ran_at,
    };
  });
}

/** The listed keys of one kind, for whoever reads that kind's file. */
export const recordKeysTakenDown = async (
  db: D1Database,
  kind: TakedownRecordKind,
): Promise<Set<string>> =>
  new Set((await listRecordTakedowns(db)).filter((r) => r.kind === kind).map((r) => r.key));
