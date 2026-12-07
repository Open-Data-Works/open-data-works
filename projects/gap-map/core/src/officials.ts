// Local officials roster (migration 0027, docs/research/officials-roster/README.md). A person is
// an official of ONE government; roll-call names link to them through official_vote_names.
// Matching never guesses: a Legistar person id (per client, per government) first, then the exact
// normalized name within the government; surname-only and title-only names go to review. The
// loader reads only what ODW already stores (live votes, LIVE_VOTE_SQL, and their raw answers in
// R2): it never asks a platform. official_terms are not written here (offices and terms come from
// Legistar /officerecords and roster pages, later tasks).
import {
  AGENDA_ITEMS_FLOW,
  LIVE_VOTE_SQL,
  legistarItemPeople,
  legistarVotePersonIds,
} from "./agenda-items.js";

/** officials.status (code-owned, no CHECK). The loader writes only "observed". */
export const OFFICIAL_STATUSES = ["observed", "verified", "retired"] as const;
export type OfficialStatus = (typeof OFFICIAL_STATUSES)[number];

/** official_vote_names.match_rule (code-owned). "reviewed" is a person's decision: never overwritten. */
export const OFFICIAL_MATCH_RULES = [
  "vendor_id",
  "exact_name",
  "reviewed",
  "not_a_person",
  "review",
] as const;
export type OfficialMatchRule = (typeof OFFICIAL_MATCH_RULES)[number];

/** What normalizeOfficialName makes of a name. Only "full" names may create an official. */
export const OFFICIAL_NAME_FORMS = [
  "full",
  "initials_only",
  "surname_only",
  "title_only",
  "not_a_person",
] as const;
export type OfficialNameForm = (typeof OFFICIAL_NAME_FORMS)[number];

/** The loader's passes, each with its own cursor (README "Matching"). */
export const OFFICIALS_LOAD_PHASES = ["legistar_votes", "legistar_items", "civicclerk"] as const;
export type OfficialsLoadPhase = (typeof OFFICIALS_LOAD_PHASES)[number];

export function isOfficialsLoadPhase(v: unknown): v is OfficialsLoadPhase {
  return typeof v === "string" && (OFFICIALS_LOAD_PHASES as readonly string[]).includes(v);
}

/**
 * Units per load page: Legistar items with votes (legistar_votes), Legistar meetings
 * (legistar_items), or CivicClerk meeting sources (civicclerk). Each Legistar unit is at most a
 * few R2 reads, so a page stays well inside a Worker's subrequest limit.
 */
export const MAX_OFFICIALS_LOAD_PAGE = 50;

// ── Names ──────────────────────────────────────────────────────────────────────────────────

/** Name suffixes: kept in the key (father and son stay apart) and never a given name. */
const SUFFIXES = new Set([
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "v",
  "md",
  "pe",
  "phd",
  "esq",
  "dds",
  "cpa",
]);

/** Leading role and honorific words, lifted into roleHint. Longer forms first. */
const ROLE_RE =
  /^(vice[ -]mayor|deputy mayor|mayor pro[ -]tem(?:pore)?|mayor|council president|council ?member|councilman|councilwoman|councilor|councillor|commissioner|alderman|alderwoman|alderperson|alder|ald\.?|supervisor|vice[ -]chair(?:man|woman|person)?|chairman|chairwoman|chairperson|chair|vice[ -]president|president|trustee|legislator|honorable|hon\.?|dr\.?)(?:\s+|$)/i;

/** A trailing party-and-district hint: "(D-5)", "(R - At Large)". */
const PARTY_DISTRICT_RE = /\s*\(\s*([A-Za-z]{1,3})\s*-\s*([A-Za-z0-9]+(?: [A-Za-z0-9]+)?)\s*\)\s*$/;

const NOT_A_PERSON_RES = [
  /\bvacan(?:t|cy)\b/,
  /^(?:seat|district|ward|position|place|post|member|at[- ]large)\s*(?:#|no\.?)?\s*\d*[a-z]?$/,
  /^(?:tbd|to be determined|unknown|none|n\/a|all|staff|clerk)$/,
];

function tidy(raw: string): string {
  return raw.normalize("NFC").replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
}

/**
 * A name that is not a person: a vacant seat, a seat or district label, a placeholder, a number,
 * a bare role word. Such a name never becomes an official.
 */
export function isNotAPerson(raw: string): boolean {
  const s = tidy(raw).toLowerCase();
  if (!/\p{L}/u.test(s)) return true;
  if (!s.includes(" ") && /\d/.test(s)) return true;
  return NOT_A_PERSON_RES.some((re) => re.test(s));
}

export interface NormalizedOfficialName {
  /** The comparison key within one government ("" when nothing of a name is left). */
  key: string;
  form: OfficialNameForm;
  /** A leading role word ("mayor", "ald", "vice mayor"), lowercased, without periods. */
  roleHint: string | null;
  /** From a trailing "(D-5)": "D". */
  party: string | null;
  /** From a trailing "(D-5)": "5". */
  district: string | null;
}

function keyOf(s: string): string {
  return s
    .toLowerCase()
    .replace(/\./g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-'",;:]+|[\s\-'",;:]+$/g, "")
    .trim();
}

const isSuffix = (token: string) => SUFFIXES.has(token.toLowerCase().replace(/[.,]/g, ""));

/**
 * The key two spellings of one person's name share within a government (README "Matching" step
 * 2): Unicode NFC, whitespace collapsed, case-folded, periods dropped, edge punctuation trimmed. A
 * trailing "(D-5)" becomes party and district hints and leading role words a role hint; then
 * "Last, First" is reordered only with exactly one comma and no suffix. Suffixes stay in the key.
 * Diacritics are kept: "José" and "Jose" are not merged.
 */
export function normalizeOfficialName(raw: string): NormalizedOfficialName {
  let s = tidy(raw);
  const none = { roleHint: null, party: null, district: null };
  if (isNotAPerson(s)) return { key: "", form: "not_a_person", ...none };

  let party: string | null = null;
  let district: string | null = null;
  const pd = PARTY_DISTRICT_RE.exec(s);
  if (pd) {
    party = pd[1]!.toUpperCase();
    district = pd[2]!;
    s = s.slice(0, pd.index).trim();
  }

  let roleHint: string | null = null;
  for (let m = ROLE_RE.exec(s); m; m = ROLE_RE.exec(s)) {
    roleHint ??= m[1]!.toLowerCase().replace(/\./g, "").replace(/-/g, " ");
    s = s.slice(m[0].length).trim();
  }

  const commas = s.split(",").length - 1;
  if (commas === 1) {
    const [last, first] = s.split(",").map((p) => p.trim()) as [string, string];
    const suffixed = [...last.split(" "), ...first.split(" ")].some(isSuffix);
    s = !suffixed && last && first ? `${first} ${last}` : `${last} ${first}`;
  } else if (commas > 1) {
    s = s.replace(/,/g, " ");
  }

  const key = keyOf(s);
  const hints = { roleHint, party, district };
  if (!key) return { key: "", form: roleHint ? "title_only" : "not_a_person", ...hints };
  const given = key.split(" ").filter((t) => !isSuffix(t));
  if (given.length < 2) return { key, form: "surname_only", ...hints };
  // "J. Smith", "J. R. Smith": only initials before the surname -> review, never a merge.
  if (given.slice(0, -1).every((t) => t.length === 1))
    return { key, form: "initials_only", ...hints };
  return { key, form: "full", ...hints };
}

// ── Loader ─────────────────────────────────────────────────────────────────────────────────

/** One roll-call name seen in one government, with the vendor's person id when an answer gave it. */
interface Observation {
  governmentId: string;
  platform: string;
  tenant: string;
  personName: string;
  vendorPersonId: string | null;
  snapshotId: number | null;
}

export interface OfficialsLoadResult {
  phase: OfficialsLoadPhase;
  dryRun: boolean;
  /** Units read on this page (see MAX_OFFICIALS_LOAD_PAGE). */
  scanned: number;
  /** Distinct (government, platform, tenant, name, id) seen. */
  names: number;
  /** Officials created (or that would be). */
  officialsCreated: number;
  /** Vendor ids recorded (or that would be). */
  vendorIdsAdded: number;
  /** official_vote_names rows inserted or changed (or that would be). */
  voteNamesWritten: number;
  /** Names whose row already said what this run would say. */
  unchanged: number;
  /** Names left alone because a person settled them (match_rule reviewed). */
  keptReviewed: number;
  /** The rule each name got on this page. */
  byRule: Record<OfficialMatchRule, number>;
  /** Stored answers that could not be read (missing in R2, not parseable). */
  unreadable: number;
  /** Legistar movers and seconders whose name is not a roll-call name of that government. */
  notVoters: number;
  /** Names sent to review that carry a vendor id: a later page may tie that id to a full name,
   *  so run each Legistar phase twice; the second pass's count is what is really left. */
  reviewAwaitingId: number;
  /** Names seen with two person ids (two people): kept in review until a person settles them. */
  conflicts: number;
  /** Pass as afterId for the next page; null when this page was the last. */
  nextAfterId: number | null;
  /** First 20 names sent to review on this page, for reading by hand. */
  reviewExamples: { governmentId: string; personName: string; reason: string }[];
  unreadableExamples: { snapshotId: number; reason: string }[];
}

function emptyLoadResult(phase: OfficialsLoadPhase, dryRun: boolean): OfficialsLoadResult {
  return {
    phase,
    dryRun,
    scanned: 0,
    names: 0,
    officialsCreated: 0,
    vendorIdsAdded: 0,
    voteNamesWritten: 0,
    unchanged: 0,
    keptReviewed: 0,
    byRule: { vendor_id: 0, exact_name: 0, reviewed: 0, not_a_person: 0, review: 0 },
    unreadable: 0,
    notVoters: 0,
    reviewAwaitingId: 0,
    conflicts: 0,
    nextAfterId: null,
    reviewExamples: [],
    unreadableExamples: [],
  };
}

const R2_CONCURRENCY = 8;

async function readAll<T>(
  bucket: R2Bucket,
  snaps: { id: number; r2_key: string }[],
  parse: (text: string) => T,
): Promise<Map<number, T | string>> {
  const out = new Map<number, T | string>();
  for (let i = 0; i < snaps.length; i += R2_CONCURRENCY) {
    await Promise.all(
      snaps.slice(i, i + R2_CONCURRENCY).map(async (s) => {
        try {
          const obj = await bucket.get(s.r2_key);
          if (!obj) return void out.set(s.id, "answer missing in R2");
          out.set(s.id, parse(await obj.text()));
        } catch (err) {
          out.set(s.id, err instanceof Error ? err.message : String(err));
        }
      }),
    );
  }
  return out;
}

function noteUnreadable(out: OfficialsLoadResult, snapshotId: number, reason: string) {
  out.unreadable++;
  if (out.unreadableExamples.length < 20) out.unreadableExamples.push({ snapshotId, reason });
}

/** legistar_votes: each vote row's name with the VotePersonId of the answer it was read from. */
async function legistarVoteObservations(
  db: D1Database,
  bucket: R2Bucket,
  afterId: number,
  limit: number,
  out: OfficialsLoadResult,
): Promise<Observation[]> {
  const { results: items } = await db
    .prepare(
      `SELECT i.id FROM agenda_items i
       WHERE i.platform = 'legistar' AND i.id > ?1
         AND EXISTS (SELECT 1 FROM agenda_item_votes v WHERE v.agenda_item_id = i.id)
       ORDER BY i.id LIMIT ?2`,
    )
    .bind(afterId, limit)
    .all<{ id: number }>();
  out.scanned = items.length;
  out.nextAfterId = items.length === limit ? items[items.length - 1]!.id : null;
  if (items.length === 0) return [];
  const { results: votes } = await db
    .prepare(
      `SELECT DISTINCT i.government_id, s.tenant, v.person_name, v.snapshot_id, ss.r2_key,
              ss.source
       FROM agenda_item_votes v
       JOIN agenda_items i ON i.id = v.agenda_item_id
       JOIN meetings m ON m.id = i.meeting_id
       JOIN meeting_sources s ON s.id = m.meeting_source_id
       JOIN source_snapshots ss ON ss.id = v.snapshot_id
       WHERE v.agenda_item_id IN (SELECT value FROM json_each(?1)) AND ${LIVE_VOTE_SQL}
       ORDER BY i.government_id, v.person_name, v.snapshot_id`,
    )
    .bind(JSON.stringify(items.map((i) => i.id)))
    .all<{
      government_id: string;
      tenant: string;
      person_name: string;
      snapshot_id: number;
      r2_key: string;
      source: string;
    }>();
  const snaps = [...new Map(votes.map((v) => [v.snapshot_id, v])).values()];
  const legistar = snaps.filter((s) => s.source === "agenda_votes_legistar");
  for (const s of snaps) {
    if (s.source !== "agenda_votes_legistar") {
      noteUnreadable(out, s.snapshot_id, `snapshot source is ${s.source}`);
    }
  }
  const answers = await readAll(
    bucket,
    legistar.map((s) => ({ id: s.snapshot_id, r2_key: s.r2_key })),
    legistarVotePersonIds,
  );
  for (const [id, a] of answers) if (typeof a === "string") noteUnreadable(out, id, a);
  return votes.map((v) => {
    const a = answers.get(v.snapshot_id);
    return {
      governmentId: v.government_id,
      platform: "legistar",
      tenant: v.tenant,
      personName: v.person_name,
      vendorPersonId: a && typeof a !== "string" ? (a.get(v.person_name) ?? null) : null,
      snapshotId: v.snapshot_id,
    };
  });
}

/** legistar_items: movers and seconders of each meeting's latest loaded items answer. */
async function legistarItemObservations(
  db: D1Database,
  bucket: R2Bucket,
  afterId: number,
  limit: number,
  out: OfficialsLoadResult,
): Promise<Observation[]> {
  const { results: meetings } = await db
    .prepare(
      `SELECT m.id, m.government_id, s.tenant FROM meetings m
       JOIN meeting_sources s ON s.id = m.meeting_source_id
       WHERE m.platform = 'legistar' AND m.id > ?1
         AND EXISTS (SELECT 1 FROM agenda_items i WHERE i.meeting_id = m.id)
       ORDER BY m.id LIMIT ?2`,
    )
    .bind(afterId, limit)
    .all<{ id: number; government_id: string; tenant: string }>();
  out.scanned = meetings.length;
  out.nextAfterId = meetings.length === limit ? meetings[meetings.length - 1]!.id : null;
  if (meetings.length === 0) return [];
  // The latest loaded items answer of each meeting (as agenda-items' latestItemsAnswers).
  const { results: latest } = await db
    .prepare(
      `SELECT subject_id, snapshot_id, r2_key FROM (
         SELECT f.subject_id, s.id snapshot_id, s.r2_key,
                ROW_NUMBER() OVER (PARTITION BY f.subject_id ORDER BY f.id DESC) rn
         FROM flow_runs f JOIN source_snapshots s ON s.id = json_extract(f.detail, '$.snapshotId')
         WHERE f.flow = ?1 AND f.status = 'loaded' AND f.method = 'items'
           AND f.subject_id IN (SELECT 'meeting:' || value FROM json_each(?2)))
       WHERE rn = 1`,
    )
    .bind(AGENDA_ITEMS_FLOW, JSON.stringify(meetings.map((m) => m.id)))
    .all<{ subject_id: string; snapshot_id: number; r2_key: string }>();
  const snapOf = new Map(
    latest.map((r) => [Number(r.subject_id.slice("meeting:".length)), r.snapshot_id]),
  );
  const answers = await readAll(
    bucket,
    [
      ...new Map(
        latest.map((r) => [r.snapshot_id, { id: r.snapshot_id, r2_key: r.r2_key }]),
      ).values(),
    ],
    legistarItemPeople,
  );
  for (const [id, a] of answers) if (typeof a === "string") noteUnreadable(out, id, a);

  const raw: Observation[] = [];
  for (const m of meetings) {
    const snap = snapOf.get(m.id);
    const a = snap === undefined ? undefined : answers.get(snap);
    if (!a || typeof a === "string") continue;
    for (const p of a) {
      raw.push({
        governmentId: m.government_id,
        platform: "legistar",
        tenant: m.tenant,
        personName: p.name,
        vendorPersonId: p.personId,
        snapshotId: snap!,
      });
    }
  }
  if (raw.length === 0) return [];
  // Only roll-call names: a mover is linked through the votes they cast in that government.
  const { results: voters } = await db
    .prepare(
      `SELECT DISTINCT i.government_id, v.person_name FROM agenda_item_votes v
       JOIN agenda_items i ON i.id = v.agenda_item_id
       WHERE v.person_name IN (SELECT value FROM json_each(?1))
         AND i.government_id IN (SELECT value FROM json_each(?2)) AND i.platform = 'legistar'
         AND ${LIVE_VOTE_SQL}`,
    )
    .bind(
      JSON.stringify([...new Set(raw.map((o) => o.personName))]),
      JSON.stringify([...new Set(raw.map((o) => o.governmentId))]),
    )
    .all<{ government_id: string; person_name: string }>();
  const isVoter = new Set(voters.map((v) => `${v.government_id}\u0000${v.person_name}`));
  return raw.filter((o) => {
    if (isVoter.has(`${o.governmentId}\u0000${o.personName}`)) return true;
    out.notVoters++;
    return false;
  });
}

/** civicclerk: every roll-call name of each CivicClerk meeting source (no vendor person ids). */
async function civicClerkObservations(
  db: D1Database,
  afterId: number,
  limit: number,
  out: OfficialsLoadResult,
): Promise<Observation[]> {
  const { results: sources } = await db
    .prepare(
      `SELECT id FROM meeting_sources WHERE platform = 'civicclerk' AND id > ?1
       ORDER BY id LIMIT ?2`,
    )
    .bind(afterId, limit)
    .all<{ id: number }>();
  out.scanned = sources.length;
  out.nextAfterId = sources.length === limit ? sources[sources.length - 1]!.id : null;
  if (sources.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT i.government_id, s.tenant, v.person_name
       FROM meeting_sources s
       -- government_id first: meetings is indexed by (government_id, meeting_date), not source.
       JOIN meetings m ON m.government_id = s.government_id AND m.meeting_source_id = s.id
       JOIN agenda_items i ON i.government_id = m.government_id AND i.meeting_id = m.id
       JOIN agenda_item_votes v ON v.agenda_item_id = i.id
       WHERE s.id IN (SELECT value FROM json_each(?1)) AND i.platform = 'civicclerk'
         AND ${LIVE_VOTE_SQL}
       ORDER BY i.government_id, v.person_name`,
    )
    .bind(JSON.stringify(sources.map((s) => s.id)))
    .all<{ government_id: string; tenant: string; person_name: string }>();
  return results.map((r) => ({
    governmentId: r.government_id,
    platform: "civicclerk",
    tenant: r.tenant,
    personName: r.person_name,
    vendorPersonId: null,
    snapshotId: null,
  }));
}

/** A rule's strength: a later page never replaces a row with a weaker rule. */
const RULE_RANK: Record<OfficialMatchRule, number> = {
  reviewed: 4,
  vendor_id: 3,
  exact_name: 2,
  not_a_person: 1,
  review: 0,
};

const k = (...parts: (string | number)[]) => parts.join("\u0000");

/**
 * Links the names of one page to officials (README "Matching"):
 * 1. A Legistar person id already recorded for (government, tenant) -> that official.
 * 2. Else a surname-only or title-only name -> review; a non-person -> not_a_person.
 * 3. Else the official with the same normalized name in that government (taking the vendor id
 *    when it has none for that tenant; a different id there means two people -> review), or a new
 *    official (status observed).
 * A stored row is replaced only by an equal or stronger rule, and a reviewed row never.
 */
async function applyObservations(
  db: D1Database,
  observations: Observation[],
  out: OfficialsLoadResult,
  now: Date,
): Promise<void> {
  const seen = new Set<string>();
  const obs = observations.filter((o) => {
    const key = k(o.governmentId, o.platform, o.tenant, o.personName, o.vendorPersonId ?? "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Names with an id first, full names before surname-only ones: an id seen with "Raul Lago"
  // then links "Mayor Lago" (same id) on the same page, and the id decides over an id-less sighting.
  const rank = (o: Observation) =>
    (o.vendorPersonId === null ? 2 : 0) +
    (normalizeOfficialName(o.personName).form === "full" ? 0 : 1);
  // Ties: the earliest stored answer first (its spelling names a new official), then by name.
  obs.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.snapshotId ?? 0) - (b.snapshotId ?? 0) ||
      (a.personName < b.personName ? -1 : a.personName > b.personName ? 1 : 0),
  );
  out.names = obs.length;
  if (obs.length === 0) return;
  const at = now.toISOString();
  const govs = JSON.stringify([...new Set(obs.map((o) => o.governmentId))]);

  const [offRes, vidRes, vnRes] = await db.batch([
    db
      .prepare(
        `SELECT id, government_id, name_key FROM officials
         WHERE government_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(govs),
    db
      .prepare(
        `SELECT official_id, government_id, platform, tenant, vendor_person_id
         FROM official_vendor_ids WHERE government_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(govs),
    db
      .prepare(
        `SELECT government_id, platform, tenant, person_name, official_id, match_rule
         FROM official_vote_names WHERE government_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(govs),
  ]);
  const rows = <T>(r: unknown) => (r as { results?: T[] } | undefined)?.results ?? [];

  // Officials by (government, name_key); ids < 0 are officials this page creates.
  const officials = new Map<string, number>();
  for (const o of rows<{ id: number; government_id: string; name_key: string }>(offRes)) {
    officials.set(k(o.government_id, o.name_key), o.id);
  }
  const byVendor = new Map<string, number>();
  const vendorOf = new Map<string, string>(); // (official, platform, tenant) -> vendor id
  for (const v of rows<{
    official_id: number;
    government_id: string;
    platform: string;
    tenant: string;
    vendor_person_id: string;
  }>(vidRes)) {
    byVendor.set(k(v.government_id, v.platform, v.tenant, v.vendor_person_id), v.official_id);
    vendorOf.set(k(v.official_id, v.platform, v.tenant), v.vendor_person_id);
  }
  const stored = new Map<string, { officialId: number | null; rule: OfficialMatchRule }>();
  for (const r of rows<{
    government_id: string;
    platform: string;
    tenant: string;
    person_name: string;
    official_id: number | null;
    match_rule: OfficialMatchRule;
  }>(vnRes)) {
    stored.set(k(r.government_id, r.platform, r.tenant, r.person_name), {
      officialId: r.official_id,
      rule: r.match_rule,
    });
  }

  const newOfficials: { tempId: number; governmentId: string; display: string; key: string }[] = [];
  const newVendorIds: {
    officialId: number;
    o: Observation;
  }[] = [];
  type Decision = { officialId: number | null; rule: OfficialMatchRule; conflict?: boolean };
  const decided = new Map<string, Decision & { o: Observation }>();
  const review = (o: Observation, reason: string, conflict = false): Decision => {
    if (out.reviewExamples.length < 20) {
      out.reviewExamples.push({ governmentId: o.governmentId, personName: o.personName, reason });
    }
    return { officialId: null, rule: "review", conflict };
  };
  // Every person id each name carries on this page: two ids under one name are two people.
  const idsOf = new Map<string, Set<string>>();
  for (const o of obs) {
    if (o.vendorPersonId === null) continue;
    const nk = k(o.governmentId, o.platform, o.tenant, o.personName);
    let set = idsOf.get(nk);
    if (!set) idsOf.set(nk, (set = new Set()));
    set.add(o.vendorPersonId);
  }
  const reviewed = new Set<string>();

  for (const o of obs) {
    const nameKey = k(o.governmentId, o.platform, o.tenant, o.personName);
    const n = normalizeOfficialName(o.personName);
    const prevStored = stored.get(nameKey);
    // A person's decision: create nothing for the name and claim no id with it.
    if (prevStored?.rule === "reviewed") {
      reviewed.add(nameKey);
      continue;
    }
    const ids = idsOf.get(nameKey);
    // A full name only ever reaches review through an id conflict (two people): that sticks
    // until a person settles it, so pages read in another order cannot flip it back.
    if (
      (ids && ids.size > 1) ||
      (prevStored?.rule === "review" && n.form === "full" && o.vendorPersonId !== null)
    ) {
      const why = ids && ids.size > 1 ? [...ids].join(", ") : "stored conflict";
      const d = review(o, `one name, two ${o.platform} person ids (${why})`, true);
      decided.set(nameKey, { o, ...d });
      continue;
    }
    const vendorKey =
      o.vendorPersonId === null ? null : k(o.governmentId, o.platform, o.tenant, o.vendorPersonId);
    let d: Decision;
    const known = vendorKey === null ? undefined : byVendor.get(vendorKey);
    if (n.form === "not_a_person") d = { officialId: null, rule: "not_a_person" };
    else if (known !== undefined) d = { officialId: known, rule: "vendor_id" };
    else if (n.form !== "full") d = review(o, n.form);
    else {
      let id = officials.get(k(o.governmentId, n.key));
      if (id === undefined) {
        id = -(newOfficials.length + 1);
        newOfficials.push({
          tempId: id,
          governmentId: o.governmentId,
          display: o.personName.replace(/\s+/g, " ").trim(),
          key: n.key,
        });
        officials.set(k(o.governmentId, n.key), id);
      }
      if (vendorKey === null) d = { officialId: id, rule: "exact_name" };
      else {
        const has = vendorOf.get(k(id, o.platform, o.tenant));
        if (has !== undefined && has !== o.vendorPersonId) {
          d = review(
            o,
            `same name, two ${o.platform} person ids (${has}, ${o.vendorPersonId})`,
            true,
          );
        } else {
          if (has === undefined) {
            newVendorIds.push({ officialId: id, o });
            vendorOf.set(k(id, o.platform, o.tenant), o.vendorPersonId!);
            byVendor.set(vendorKey, id);
          }
          d = { officialId: id, rule: "vendor_id" };
        }
      }
    }
    // A name stored under one id that now resolves to another official is two people.
    if (
      d.rule === "vendor_id" &&
      prevStored?.rule === "vendor_id" &&
      prevStored.officialId !== d.officialId
    ) {
      d = review(o, `one name, two ${o.platform} officials by person id`, true);
    }
    // One decision per name: a conflict wins, then the strongest rule (an id-less sighting never
    // undoes an id).
    const prev = decided.get(nameKey);
    if (!prev || (!prev.conflict && (d.conflict || RULE_RANK[d.rule] > RULE_RANK[prev.rule]))) {
      decided.set(nameKey, { o, ...d });
    }
  }

  // Write: officials first (their ids), then vendor ids and vote names.
  if (!out.dryRun && newOfficials.length > 0) {
    await runBatches(
      db,
      newOfficials.map((n) =>
        db
          .prepare(
            `INSERT INTO officials (government_id, display_name, name_key, status, created_at,
                                    updated_at)
             VALUES (?1, ?2, ?3, 'observed', ?4, ?4)
             ON CONFLICT (government_id, name_key) DO NOTHING`,
          )
          .bind(n.governmentId, n.display, n.key, at),
      ),
    );
    const { results: real } = await db
      .prepare(
        `SELECT id, government_id, name_key FROM officials
         WHERE government_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(govs)
      .all<{ id: number; government_id: string; name_key: string }>();
    const realId = new Map(real.map((r) => [k(r.government_id, r.name_key), r.id]));
    const map = new Map(newOfficials.map((n) => [n.tempId, realId.get(k(n.governmentId, n.key))]));
    const resolve = (id: number | null) => (id !== null && id < 0 ? (map.get(id) ?? null) : id);
    for (const v of newVendorIds) v.officialId = resolve(v.officialId)!;
    for (const d of decided.values()) d.officialId = resolve(d.officialId);
  }
  out.officialsCreated = newOfficials.length;

  const writes: D1PreparedStatement[] = [];
  for (const v of newVendorIds) {
    out.vendorIdsAdded++;
    writes.push(
      db
        .prepare(
          `INSERT INTO official_vendor_ids (official_id, government_id, platform, tenant,
                                            vendor_person_id, snapshot_id)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT (government_id, platform, tenant, vendor_person_id) DO NOTHING`,
        )
        .bind(
          v.officialId,
          v.o.governmentId,
          v.o.platform,
          v.o.tenant,
          v.o.vendorPersonId,
          v.o.snapshotId,
        ),
    );
  }
  out.keptReviewed = reviewed.size;
  out.byRule.reviewed = reviewed.size;
  for (const [nameKey, d] of decided) {
    const prev = stored.get(nameKey);
    if (d.conflict) out.conflicts++;
    else if (d.rule === "review" && d.o.vendorPersonId !== null) out.reviewAwaitingId++;
    if (!d.conflict && prev && RULE_RANK[prev.rule] > RULE_RANK[d.rule]) {
      out.unchanged++;
      out.byRule[prev.rule]++;
      continue;
    }
    out.byRule[d.rule]++;
    if (prev && prev.rule === d.rule && prev.officialId === d.officialId) {
      out.unchanged++;
      continue;
    }
    out.voteNamesWritten++;
    writes.push(
      db
        .prepare(
          `INSERT INTO official_vote_names (government_id, platform, tenant, person_name,
                                            official_id, match_rule, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT (government_id, platform, tenant, person_name) DO UPDATE SET
             official_id = excluded.official_id, match_rule = excluded.match_rule,
             updated_at = excluded.updated_at
           WHERE official_vote_names.match_rule != 'reviewed'`,
        )
        .bind(d.o.governmentId, d.o.platform, d.o.tenant, d.o.personName, d.officialId, d.rule, at),
    );
  }
  if (!out.dryRun) await runBatches(db, writes);
}

async function runBatches(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
}

/**
 * One page of the officials load: reads stored names (and, for Legistar, the raw answers they
 * came from) and links them to officials. Nothing is fetched upstream. dryRun counts without
 * writing. Re-running a page changes nothing. Page on with afterId = nextAfterId until null.
 */
export async function loadOfficials(
  db: D1Database,
  bucket: R2Bucket,
  q: { phase: OfficialsLoadPhase; afterId: number; limit: number; dryRun: boolean },
  now: Date = new Date(),
): Promise<OfficialsLoadResult> {
  const limit = Math.min(Math.max(Math.trunc(q.limit), 1), MAX_OFFICIALS_LOAD_PAGE);
  const out = emptyLoadResult(q.phase, q.dryRun);
  const obs =
    q.phase === "legistar_votes"
      ? await legistarVoteObservations(db, bucket, q.afterId, limit, out)
      : q.phase === "legistar_items"
        ? await legistarItemObservations(db, bucket, q.afterId, limit, out)
        : await civicClerkObservations(db, q.afterId, limit, out);
  await applyObservations(db, obs, out, now);
  return out;
}
