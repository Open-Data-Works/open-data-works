// The takedown list: names removed because that person asked (docs/CONTENT-POLICY.md). It lives in
// flow_runs, never in git: one active row per meeting, whose `detail` holds the exact words to
// remove. publicTextSql takes them out of everything that meeting shows (its name, documents,
// agenda items and motions) for a page, a receipt or a file; the stored original is never changed.
//
// Kept per meeting, not per item: a revised agenda can renumber its items, and an item's section
// often repeats another item's title, so a name removed from one row would come back in another.
//
// The rows read from a government's own website have no meeting id, and every re-read of the page
// makes new ones. Their names are kept per government, under a second flow: they go from the boards
// and link texts of all its rows, whichever page or read they come from. These are matched in code
// (withSiteTakedowns), as whole names in any case or punctuation, so a re-read cannot bring one
// back and one government can have any number.

/** flow_runs.flow; subject_id is the meeting id. Status `active` applies, `lifted` does not. */
export const TAKEDOWN_FLOW = "takedown";
/** The same for own-website rows (page_meeting_extractions); subject_id is the government id. */
export const SITE_TAKEDOWN_FLOW = "takedown_site";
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

/** The same in code, for a list entry of either kind. */
const remove = (place: Place, text: string, words: readonly string[]): string =>
  isSite(place) ? removeNames(text, words) : removeWords(text, words);

/** The same in code: what the public text of a listed meeting must read. */
export const removeWords = (text: string, words: readonly string[]): string =>
  words.reduce((t, w) => (w ? t.split(w).join(TAKEDOWN_MASK) : t), text);

export class TakedownInputError extends Error {}

export interface TakedownTarget {
  meetingId?: unknown;
  /** An agenda item: its meeting is the one listed. */
  itemId?: unknown;
  /** An own-website row (`extraction_id` in the files): its government's website is listed. */
  extractionId?: unknown;
  /** A government's own website, for a row that is gone since. */
  governmentId?: unknown;
}

/** What a list entry covers: one platform meeting, or one government's own-website rows. */
type Place = { meeting_id: number } | { government_id: string };
const isSite = (p: Place): p is { government_id: string } => "government_id" in p;
const keyOf = (p: Place): [flow: string, subject: string] =>
  isSite(p) ? [SITE_TAKEDOWN_FLOW, p.government_id] : [TAKEDOWN_FLOW, String(p.meeting_id)];
export const takedownName = (p: { meeting_id?: number; government_id?: string }): string =>
  p.government_id === undefined
    ? `meeting ${p.meeting_id}`
    : `the own website of government ${p.government_id}`;

async function placeOf(db: D1Database, t: TakedownTarget): Promise<Place> {
  const given = Object.entries({
    meeting_id: t.meetingId,
    item_id: t.itemId,
    extraction_id: t.extractionId,
    government_id: t.governmentId,
  }).filter(([, v]) => v !== undefined);
  const [name, id] = given[0] ?? [];
  if (given.length !== 1)
    throw new TakedownInputError(
      "send meeting_id, item_id, extraction_id or government_id, one of them",
    );
  if (name === "government_id") {
    if (typeof id !== "string" || !/^\d{1,12}$/.test(id))
      throw new TakedownInputError("government_id must be a text of digits");
    return { government_id: id };
  }
  if (!Number.isInteger(id) || (id as number) < 1)
    throw new TakedownInputError("the id must be a positive integer");
  if (name === "meeting_id") return { meeting_id: id as number };
  if (name === "item_id") {
    const row = await db
      .prepare("SELECT meeting_id FROM agenda_items WHERE id = ?1")
      .bind(id)
      .first<{ meeting_id: number }>();
    if (!row) throw new TakedownInputError(`no agenda item ${String(id)}`);
    return row;
  }
  const row = await db
    .prepare("SELECT government_id FROM page_meeting_extractions WHERE id = ?1")
    .bind(id)
    .first<{ government_id: string }>();
  if (!row) throw new TakedownInputError(`no own-website row ${String(id)}`);
  return row;
}

/** The boards and link texts of a government's own-website rows, every read of them. */
async function siteTextsOf(db: D1Database, governmentId: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT DISTINCT body, title FROM page_meeting_extractions WHERE government_id = ?1")
    .bind(governmentId)
    .all<{ body: string | null; title: string | null }>();
  return results.flatMap((r) => [r.body, r.title]).filter((t): t is string => !!t);
}

/** Every stored text a public read of the meeting can show; null when there is no such meeting. */
async function meetingTextsOf(db: D1Database, meetingId: number): Promise<string[] | null> {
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

async function textsOf(db: D1Database, place: Place): Promise<string[] | null> {
  if (!isSite(place)) return meetingTextsOf(db, place.meeting_id);
  const texts = await siteTextsOf(db, place.government_id);
  return texts.length > 0 ? texts : null;
}

/** The source of a pattern that finds a word in any spacing, quote or dash style, and accent encoding. */
function anyFormSource(word: string): string {
  const pattern = (w: string) =>
    w
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+")
      .replace(/['‘’ʼ`]/g, "['‘’ʼ`]")
      .replace(/["“”]/g, '["“”]')
      .replace(/[-‐‑–—]/g, "[-‐‑–—]");
  return `(?:${pattern(word.normalize("NFC"))}|${pattern(word.normalize("NFD"))})`;
}
/** The same in any case. */
const anyForm = (word: string): RegExp => new RegExp(anyFormSource(word), "giu");

/** A whole name in any form: "Ann Lee" is not in "Ann Leeds". */
const wholeName = (word: string, atEnd = false): RegExp =>
  new RegExp(
    (/^[\p{L}\p{N}]/u.test(word) ? "(?<![\\p{L}\\p{M}\\p{N}])" : "") +
      anyFormSource(word) +
      (atEnd ? "$" : /[\p{L}\p{M}\p{N}]$/u.test(word) ? "(?![\\p{L}\\p{M}\\p{N}])" : ""),
    "giu",
  );

/** The extractor keeps this much of a link text (meetings-page.ts), so a name can be cut there. */
export const PAGE_TITLE_MAX = 300;
/** A cut name is taken out from this many characters of it. */
const CUT_NAME_MIN = 3;

/** An own-website text without the removed names. */
export function removeNames(text: string, names: readonly string[]): string {
  let out = text;
  for (const n of names) out = out.replace(wholeName(n), TAKEDOWN_MASK);
  if (text.length < PAGE_TITLE_MAX) return out;
  for (const n of names)
    for (let k = n.length - 1; k >= CUT_NAME_MIN; k--) {
      const cut = out.replace(wholeName(n.slice(0, k).trim(), true), TAKEDOWN_MASK);
      if (cut !== out) return cut;
    }
  return out;
}

/** Own-website rows with `public_body` and `public_title`: the two texts a public surface shows. */
export async function withSiteTakedowns<
  T extends { government_id: string; body: string | null; title: string | null },
>(
  db: D1Database,
  rows: readonly T[],
): Promise<(T & { public_body: string | null; public_title: string | null })[]> {
  if (rows.length === 0) return [];
  const { results } = await db
    .prepare(
      "SELECT subject_id, detail FROM flow_runs WHERE flow = ?1 AND status = 'active' ORDER BY id",
    )
    .bind(SITE_TAKEDOWN_FLOW)
    .all<{ subject_id: string; detail: string }>();
  const names = new Map(
    results.map((r) => [r.subject_id, (JSON.parse(r.detail) as { words: string[] }).words]),
  );
  return rows.map((r) => {
    const removed = names.get(r.government_id) ?? [];
    const shown = (t: string | null) => (t === null ? null : removeNames(t, removed));
    return { ...r, public_body: shown(r.body), public_title: shown(r.title) };
  });
}

/** A spelling, and the two a record may use later: capitals and Title Case. */
const forms = (w: string): string[] => [
  w,
  w.toUpperCase(),
  w.toLowerCase().replace(/(?<![\p{L}\p{M}\p{N}])\p{L}/gu, (c) => c.toUpperCase()),
];

const activeWords = async (db: D1Database, place: Place): Promise<string[]> => {
  const row = await db
    .prepare(
      `SELECT detail FROM flow_runs WHERE flow = ?1 AND subject_id = ?2 AND status = 'active'
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(...keyOf(place))
    .first<{ detail: string }>();
  return row ? (JSON.parse(row.detail) as { words: string[] }).words : [];
};

/** Up to 50 (other) meetings of the same government whose stored text holds one of the spellings. */
async function otherMeetings(
  db: D1Database,
  place: Place,
  governmentId: string,
  spellings: readonly string[],
): Promise<number[]> {
  const has = (...columns: string[]) =>
    `EXISTS (SELECT 1 FROM json_each(?2) w WHERE instr(${columns
      .map((c) => `COALESCE(${c}, '')`)
      .join(" || char(10) || ")}, w.value) > 0)`;
  const { results } = await db
    .prepare(
      `SELECT id FROM (
         SELECT m.id FROM meetings m WHERE m.government_id = ?1 AND ${has("m.body", "m.title")}
         UNION SELECT i.meeting_id FROM agenda_items i WHERE i.government_id = ?1
           AND ${has("i.title", "i.section", "i.matter_file", "i.action", "i.outcome_raw")}
         UNION SELECT i.meeting_id FROM agenda_items i
           JOIN agenda_item_votes v ON v.agenda_item_id = i.id
           WHERE i.government_id = ?1 AND ${has("v.motion")}
         UNION SELECT l.meeting_id FROM meetings m JOIN meeting_documents l ON l.meeting_id = m.id
           WHERE m.government_id = ?1 AND ${has("l.label")}
         UNION SELECT i.meeting_id FROM agenda_items i
           JOIN agenda_item_attachments l ON l.agenda_item_id = i.id
           WHERE i.government_id = ?1 AND ${has("l.label")})
       WHERE id <> ?3 ORDER BY id DESC LIMIT 50`,
    )
    .bind(governmentId, JSON.stringify(spellings), isSite(place) ? 0 : place.meeting_id)
    .all<{ id: number }>();
  return results.map((r) => r.id);
}

/** ran_at moves, so the nightly's change check sees it. */
const liftStatement = (db: D1Database, place: Place, at: string) =>
  db
    .prepare(
      `UPDATE flow_runs SET status = 'lifted', ran_at = ?3
       WHERE flow = ?1 AND subject_id = ?2 AND status = 'active'`,
    )
    .bind(...keyOf(place), at);

/** One entry's state: `meeting_id`, or `government_id` for its own-website rows. */
export interface TakedownCheck {
  meeting_id?: number;
  government_id?: string;
  places: number;
  missed: number;
}

/**
 * Removes a name from a meeting (or from a government's own-website rows), beside any removed there
 * before. Each word is looked for in its text in any case. For a meeting it is stored as spelled
 * there, in capitals and in Title Case, so a name the government adds later is covered too, and one
 * that is part of a longer word is refused. For own-website rows the name itself is stored and only
 * whole names count. A word that is not there is refused. Errors never repeat a word. `other_meetings`: this government's meetings that
 * hold the name as well (a continued hearing, a second source); each needs its own request.
 * `own_website`: how many texts of its own-website rows hold it and still show it; over 0, send the
 * same words with government_id.
 */
export async function addTakedown(
  db: D1Database,
  input: TakedownTarget & { words: unknown },
): Promise<
  Place & { words: number; places: number; other_meetings: number[]; own_website: number }
> {
  const { words } = input;
  if (
    !Array.isArray(words) ||
    words.length < 1 ||
    !words.every((w): w is string => typeof w === "string" && w.trim().length >= 2)
  )
    throw new TakedownInputError("words must be a list of texts of 2 or more characters");
  const place = await placeOf(db, input);
  const name = takedownName(place);
  const texts = await textsOf(db, place);
  if (!texts) throw new TakedownInputError(isSite(place) ? `no rows from ${name}` : `no ${name}`);

  const before = await activeWords(db, place);
  const spelled = new Set(before);
  const asked = new Set<string>();
  words.forEach((raw, n) => {
    const word = raw.trim();
    const where = `word ${n + 1}`;
    if (TAKEDOWN_MASK.toLowerCase().includes(word.toLowerCase()))
      throw new TakedownInputError(`${where} is part of the text that replaces a name`);
    const found = texts.flatMap((t) =>
      [...t.matchAll(isSite(place) ? wholeName(word) : anyForm(word))].map((m) => ({
        text: m[0],
        inside:
          !isSite(place) &&
          ((/^[\p{L}\p{N}]/u.test(m[0]) && /[\p{L}\p{N}]$/u.test(t.slice(0, m.index))) ||
            (/[\p{L}\p{N}]$/u.test(m[0]) && /^[\p{L}\p{N}]/u.test(t.slice(m.index + m[0].length)))),
      })),
    );
    if (found.length === 0) throw new TakedownInputError(`${where} is not in the text of ${name}`);
    if (found.some((f) => f.inside))
      throw new TakedownInputError(
        `${where} is also part of a longer word in ${name}: send the full name`,
      );
    for (const f of found.flatMap((f) => forms(f.text))) {
      if (!isSite(place)) spelled.add(f);
      asked.add(f);
    }
    if (isSite(place)) spelled.add(word.replace(/\s+/g, " ").toLowerCase());
  });
  if (!isSite(place) && spelled.size > MAX_TAKEDOWN_WORDS)
    throw new TakedownInputError(
      `${name} would have ${spelled.size} spellings to remove; ${MAX_TAKEDOWN_WORDS} is the most`,
    );
  // Longest first: a surname listed beside the full name must not break it up.
  const all = [...spelled].sort((a, b) => b.length - a.length);
  const at = new Date().toISOString();
  // The same list again changes nothing, so it must not look new to the nightly or the Zenodo gate.
  const changed = all.length > before.length;
  // One batch: a failed insert must not leave the earlier names showing.
  if (changed)
    await db.batch([
      liftStatement(db, place, at),
      db
        .prepare(
          "INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at) VALUES (?1, ?2, 'active', ?3, ?4)",
        )
        .bind(...keyOf(place), JSON.stringify({ words: all }), at),
    ]);
  const governmentId = isSite(place)
    ? place.government_id
    : (await db
        .prepare("SELECT government_id FROM meetings WHERE id = ?1")
        .bind(place.meeting_id)
        .first<{ government_id: string }>())!.government_id;
  const site: Place = { government_id: governmentId };
  const removed = await activeWords(db, site);
  return {
    ...place,
    words: all.length,
    places: texts.filter((t) => remove(place, t, all) !== t).length,
    other_meetings: await otherMeetings(db, place, governmentId, [...asked]),
    own_website: (await siteTextsOf(db, governmentId)).filter((t) =>
      words.some((w: string) => removeNames(t, removed).search(wholeName(w.trim())) >= 0),
    ).length,
  };
}

/**
 * List entries a person must look at: a name may show again (`missed`), or the government's text
 * no longer holds it as listed (`places` 0; not for own-website rows, whose pages drop old
 * meetings). The daily report raises them; ids and counts only.
 */
export async function takedownsToCheck(db: D1Database): Promise<TakedownCheck[]> {
  return (await listTakedowns(db))
    .filter((t) => t.missed > 0 || (t.places === 0 && t.government_id === undefined))
    .map(({ words: _words, since: _since, ...t }) => t);
}

/** Takes a meeting, or an own website, off the list: all its text shows as published again. */
export async function liftTakedown(
  db: D1Database,
  target: TakedownTarget,
): Promise<Place & { lifted: number }> {
  const place = await placeOf(db, target);
  const r = await liftStatement(db, place, new Date().toISOString()).run();
  return { ...place, lifted: r.meta.changes };
}

/**
 * The list, without the words. `places` counts the stored texts of the meeting (or website) that hold one
 * today: 0 means the government changed its record, so look whether the name is there in another spelling.
 * `missed` counts the texts that still show one in a form that is not stored: send the words again.
 */
export async function listTakedowns(
  db: D1Database,
): Promise<(TakedownCheck & { since: string; words: number })[]> {
  const { results } = await db
    .prepare(
      `SELECT flow, subject_id, detail, ran_at FROM flow_runs
       WHERE flow IN (?1, ?2) AND status = 'active' ORDER BY id DESC LIMIT 200`,
    )
    .bind(TAKEDOWN_FLOW, SITE_TAKEDOWN_FLOW)
    .all<{ flow: string; subject_id: string; detail: string; ran_at: string }>();
  const out: (TakedownCheck & { since: string; words: number })[] = [];
  for (const r of results) {
    const { words } = JSON.parse(r.detail) as { words: string[] };
    const place: Place =
      r.flow === SITE_TAKEDOWN_FLOW
        ? { government_id: r.subject_id }
        : { meeting_id: Number(r.subject_id) };
    const texts = (await textsOf(db, place)) ?? [];
    const places = texts.filter((t) => remove(place, t, words) !== t).length;
    const missed = isSite(place)
      ? 0 // every form of the name is matched
      : texts.filter((t) => words.some((w) => anyForm(w).test(removeWords(t, words)))).length;
    out.push({ ...place, since: r.ran_at, words: words.length, places, missed });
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
