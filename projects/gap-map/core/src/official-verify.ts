// Officials roster: verifying an observed voter (docs/research/officials-roster/README.md,
// "Verifying a name that appears only in votes"; migration 0027).
//
// An official is VERIFIED only where a stated governing term covers every date they are recorded
// voting: each vote date d has a term with start_date <= d <= end_date (both inclusive; an end the
// source does not state is open, as isCurrentRecord reads it). The terms are the second,
// independent source the README asks for (a Legistar office record in a governing body, or the
// government's own member list: a roster page, read through verifyTermOf), and each one carries
// its snapshot_id, so the evidence of a verification is the term rows whose
// verified_at it sets. Everything else stays observed and is counted by reason, never guessed.
//
// Reads only D1 (no platform request). Writes only officials.status/updated_at and
// official_terms.verified_at. A retired official is never touched. Dry run by default.
import { LIVE_VOTE_SQL } from "./agenda-items.js";
import { OFFICERECORDS_TERM_SOURCE, type OfficialBodyKind } from "./official-terms.js";
import { ROSTER_PAGE_SOURCE, rosterPageFor, rosterTermSpan } from "./roster-pages.js";

/**
 * official_terms.source values a verification may rely on: a source that states a seat and its
 * term (Legistar office records), or the government's own member list (a roster page, whose span
 * is rosterTermSpan's: from the first live vote in that body's meetings to the page's date).
 * "votes" (the observed span) never verifies itself.
 */
export const VERIFYING_TERM_SOURCES = [OFFICERECORDS_TERM_SOURCE, ROSTER_PAGE_SOURCE] as const;

/** The one body_kind whose terms verify an official (README "Bodies"). */
export const VERIFYING_BODY_KIND: OfficialBodyKind = "governing";

/** What judging one official found: "verified", or why it stays observed. */
export const OFFICIAL_VERIFY_OUTCOMES = [
  "verified",
  /** No live recorded vote: nothing to cover (e.g. created from a current seat alone). */
  "no_votes",
  /** No governing term with a stated start date. */
  "no_governing_term",
  /** A vote dated before every governing term starts. */
  "vote_before_term",
  /** A vote dated after every governing term has ended. */
  "vote_after_term",
  /** A vote dated in a gap between governing terms. */
  "vote_between_terms",
  /** A vote whose meeting date is not YYYY-MM-DD (cannot be compared, so not covered). */
  "unreadable_vote_date",
] as const;
export type OfficialVerifyOutcome = (typeof OFFICIAL_VERIFY_OUTCOMES)[number];

/** Governments judged per call at most. */
export const MAX_OFFICIALS_VERIFY_PAGE = 50;

export interface VerifyTerm {
  id: number;
  /** YYYY-MM-DD as stated; null = not stated (the term covers nothing). */
  startDate: string | null;
  /** YYYY-MM-DD as stated; null = not stated (open: covers every date from the start). */
  endDate: string | null;
}

export interface OfficialJudgement {
  outcome: OfficialVerifyOutcome;
  /** Terms covering at least one vote date (only when verified). */
  coveringTermIds: number[];
  /** Vote dates no term covers, oldest first. */
  uncovered: string[];
  /** Verified, and some covering term states no end date (or a placeholder one, OPEN_END_FROM on). */
  openEnded: boolean;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An end date on or after this is a placeholder (some clients write 2099-12-31 or 9999-12-31 for
 * "no end"). It still covers as stated; it is only counted with the open-ended verifications.
 */
export const OPEN_END_FROM = "2100-01-01";

/**
 * A stored term as the rule reads it. A Legistar office record: its dates as stated. A roster
 * page: rosterTermSpan, from the official's first live vote in a meeting the government's
 * ROSTER_PAGES entry names (meetingBodies) to the page's fetched_at; no entry, no such vote, or
 * no snapshot date: it covers nothing.
 */
export function verifyTermOf(
  t: {
    id: number;
    government_id: string;
    source: string;
    start_date: string | null;
    end_date: string | null;
    fetched_at: string | null;
  },
  firstInBody: ReadonlyMap<string, string> | undefined,
): VerifyTerm {
  if (t.source !== ROSTER_PAGE_SOURCE) {
    return { id: t.id, startDate: t.start_date, endDate: t.end_date };
  }
  const entry = rosterPageFor(t.government_id);
  if (!entry || !t.fetched_at) return { id: t.id, startDate: null, endDate: null };
  let first: string | null = null;
  for (const b of entry.meetingBodies) {
    const d = firstInBody?.get(b);
    if (d !== undefined && (first === null || d < first)) first = d;
  }
  return { id: t.id, ...rosterTermSpan(first, t.fetched_at) };
}

function covers(t: VerifyTerm, d: string): boolean {
  return t.startDate !== null && t.startDate <= d && (t.endDate === null || d <= t.endDate);
}

/**
 * The rule, as a pure function: verified iff there is at least one vote date and every vote date
 * lies inside some governing term with a stated start (union of terms: a gap between two terms is
 * not covered). `terms` must already be the official's governing terms from a verifying source.
 */
export function judgeOfficial(
  voteDates: readonly string[],
  terms: readonly VerifyTerm[],
): OfficialJudgement {
  const dates = [...new Set(voteDates)].sort();
  const stated = terms.filter(
    (t) =>
      t.startDate !== null &&
      ISO_DATE.test(t.startDate) &&
      (t.endDate === null || ISO_DATE.test(t.endDate)),
  );
  const none = (outcome: OfficialVerifyOutcome, uncovered: string[] = []): OfficialJudgement => ({
    outcome,
    coveringTermIds: [],
    uncovered,
    openEnded: false,
  });
  if (dates.length === 0) return none("no_votes");
  if (stated.length === 0) return none("no_governing_term", dates);
  const unreadable = dates.filter((d) => !ISO_DATE.test(d));
  if (unreadable.length > 0) return none("unreadable_vote_date", unreadable);
  const covering = new Set<number>();
  const uncovered: string[] = [];
  for (const d of dates) {
    const hit = stated.filter((t) => covers(t, d));
    if (hit.length === 0) uncovered.push(d);
    for (const t of hit) covering.add(t.id);
  }
  if (uncovered.length > 0) {
    const before = uncovered.some((d) => stated.every((t) => d < t.startDate!));
    const after = uncovered.some((d) => stated.every((t) => t.endDate !== null && t.endDate < d));
    return none(
      before ? "vote_before_term" : after ? "vote_after_term" : "vote_between_terms",
      uncovered,
    );
  }
  const ids = [...covering].sort((a, b) => a - b);
  return {
    outcome: "verified",
    coveringTermIds: ids,
    uncovered: [],
    openEnded: stated.some(
      (t) => covering.has(t.id) && (t.endDate === null || t.endDate >= OPEN_END_FROM),
    ),
  };
}

export interface VerifyOfficialsOptions {
  /** Governments with an id greater than this (cursor; "" = from the start). */
  afterGovernmentId?: string;
  /** Governments per call, 1..MAX_OFFICIALS_VERIFY_PAGE. */
  limit?: number;
  /** Defaults to true: counts and examples, writes nothing. */
  dryRun?: boolean;
  now?: Date;
}

export interface VerifyOfficialsResult {
  dryRun: boolean;
  governments: number;
  /** Repeat with afterGovernmentId = this until it is null. */
  nextAfterGovernmentId: string | null;
  /** Officials judged (observed or verified). */
  officials: number;
  /** Retired officials: never judged, never touched. */
  retired: number;
  byOutcome: Record<OfficialVerifyOutcome, number>;
  /** Verified where some covering term states no end date, or a placeholder one (≥ OPEN_END_FROM). */
  verifiedOpenEnded: number;
  /** observed → verified (or would be). */
  newlyVerified: number;
  /** verified → observed: their evidence no longer covers every vote date. */
  unverified: number;
  /** official_terms.verified_at set (or that would be). */
  termsMarked: number;
  /** official_terms.verified_at cleared: the term no longer covers a vote of a verified official. */
  termsCleared: number;
  examples: {
    officialId: number;
    governmentId: string;
    name: string;
    outcome: OfficialVerifyOutcome;
    voteDates: number;
    firstVote: string | null;
    lastVote: string | null;
    uncovered: string[];
  }[];
}

function emptyResult(dryRun: boolean): VerifyOfficialsResult {
  const byOutcome = Object.fromEntries(OFFICIAL_VERIFY_OUTCOMES.map((o) => [o, 0])) as Record<
    OfficialVerifyOutcome,
    number
  >;
  return {
    dryRun,
    governments: 0,
    nextAfterGovernmentId: null,
    officials: 0,
    retired: 0,
    byOutcome,
    verifiedOpenEnded: 0,
    newlyVerified: 0,
    unverified: 0,
    termsMarked: 0,
    termsCleared: 0,
    examples: [],
  };
}

/** Examples kept per outcome (all outcomes but verified also go in, so reasons can be read). */
const EXAMPLES_PER_OUTCOME = 5;

/**
 * Judges every official of one page of governments (ordered by id) and, unless dryRun, writes the
 * verdict: officials.status observed ↔ verified, and official_terms.verified_at on the governing
 * terms that cover a vote (an already set verified_at is kept, so a re-run changes nothing).
 */
export async function verifyOfficials(
  db: D1Database,
  opts: VerifyOfficialsOptions = {},
): Promise<VerifyOfficialsResult> {
  const dryRun = opts.dryRun ?? true;
  const after = opts.afterGovernmentId ?? "";
  const limit = opts.limit ?? MAX_OFFICIALS_VERIFY_PAGE;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_OFFICIALS_VERIFY_PAGE) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_OFFICIALS_VERIFY_PAGE}`);
  }
  const at = (opts.now ?? new Date()).toISOString();
  const out = emptyResult(dryRun);

  const { results: govRows } = await db
    .prepare(
      `SELECT DISTINCT government_id FROM officials WHERE government_id > ?1
       ORDER BY government_id LIMIT ?2`,
    )
    .bind(after, limit)
    .all<{ government_id: string }>();
  const govs = govRows.map((g) => g.government_id);
  out.governments = govs.length;
  out.nextAfterGovernmentId = govs.length === limit ? govs[govs.length - 1]! : null;
  if (govs.length === 0) return out;
  const govJson = JSON.stringify(govs);

  const { results: officials } = await db
    .prepare(
      `SELECT id, government_id, display_name, status FROM officials
       WHERE government_id IN (SELECT value FROM json_each(?1)) ORDER BY id`,
    )
    .bind(govJson)
    .all<{ id: number; government_id: string; display_name: string; status: string }>();

  // Distinct meeting dates of each official's live votes (not misattributed, not on a superseded
  // item: migration 0025, every reader skips those), through official_vote_names (a name is
  // linked per government, platform and client, so the meeting's source must match all three).
  const { results: voteRows } = await db
    .prepare(
      `SELECT DISTINCT n.official_id, m.meeting_date, m.body
       FROM official_vote_names n
       JOIN meeting_sources s ON s.government_id = n.government_id AND s.platform = n.platform
                             AND s.tenant = n.tenant
       JOIN meetings m ON m.government_id = s.government_id AND m.meeting_source_id = s.id
       JOIN agenda_items i ON i.government_id = m.government_id AND i.meeting_id = m.id
       JOIN agenda_item_votes v ON v.agenda_item_id = i.id AND v.person_name = n.person_name
       WHERE n.government_id IN (SELECT value FROM json_each(?1)) AND n.official_id IS NOT NULL
         AND i.superseded_at IS NULL AND ${LIVE_VOTE_SQL}`,
    )
    .bind(govJson)
    .all<{ official_id: number; meeting_date: string; body: string | null }>();
  const datesOf = new Map<number, string[]>();
  /** official → meeting body → that official's first live vote date in it (roster terms). */
  const firstInBody = new Map<number, Map<string, string>>();
  for (const r of voteRows) {
    const list = datesOf.get(r.official_id) ?? [];
    list.push(r.meeting_date);
    datesOf.set(r.official_id, list);
    if (r.body !== null && ISO_DATE.test(r.meeting_date)) {
      const byBody = firstInBody.get(r.official_id) ?? new Map<string, string>();
      const first = byBody.get(r.body);
      if (first === undefined || r.meeting_date < first) byBody.set(r.body, r.meeting_date);
      firstInBody.set(r.official_id, byBody);
    }
  }

  // Governing terms from a verifying source, plus any term of such a source already marked (so a
  // mark that no longer holds, e.g. after a re-shape changed its body_kind, can be cleared). Terms
  // of other sources are never read or written here.
  const { results: termRows } = await db
    .prepare(
      `SELECT t.id, t.official_id, t.government_id, t.source, t.start_date, t.end_date,
              t.verified_at, ss.fetched_at,
              (t.body_kind IS NOT NULL AND t.body_kind = ?3) AS verifying
       FROM official_terms t LEFT JOIN source_snapshots ss ON ss.id = t.snapshot_id
       WHERE t.government_id IN (SELECT value FROM json_each(?1))
         AND t.source IN (SELECT value FROM json_each(?2))
         AND (t.body_kind = ?3 OR t.verified_at IS NOT NULL)`,
    )
    .bind(govJson, JSON.stringify(VERIFYING_TERM_SOURCES), VERIFYING_BODY_KIND)
    .all<{
      id: number;
      official_id: number;
      government_id: string;
      source: string;
      fetched_at: string | null;
      start_date: string | null;
      end_date: string | null;
      verified_at: string | null;
      verifying: number;
    }>();
  const termsOf = new Map<number, typeof termRows>();
  for (const t of termRows) {
    const list = termsOf.get(t.official_id) ?? [];
    list.push(t);
    termsOf.set(t.official_id, list);
  }

  const writes: D1PreparedStatement[] = [];
  const shown = new Map<OfficialVerifyOutcome, number>();
  for (const o of officials) {
    if (o.status === "retired") {
      out.retired++;
      continue;
    }
    out.officials++;
    const dates = [...new Set(datesOf.get(o.id) ?? [])].sort();
    const terms = termsOf.get(o.id) ?? [];
    const j = judgeOfficial(
      dates,
      terms.filter((t) => t.verifying === 1).map((t) => verifyTermOf(t, firstInBody.get(o.id))),
    );
    out.byOutcome[j.outcome]++;
    if (j.openEnded) out.verifiedOpenEnded++;
    const n = shown.get(j.outcome) ?? 0;
    if (n < EXAMPLES_PER_OUTCOME) {
      shown.set(j.outcome, n + 1);
      out.examples.push({
        officialId: o.id,
        governmentId: o.government_id,
        name: o.display_name,
        outcome: j.outcome,
        voteDates: dates.length,
        firstVote: dates[0] ?? null,
        lastVote: dates[dates.length - 1] ?? null,
        uncovered: j.uncovered.slice(0, 5),
      });
    }

    const verified = j.outcome === "verified";
    const status = verified ? "verified" : "observed";
    if (status !== o.status) {
      if (verified) out.newlyVerified++;
      else if (o.status === "verified") out.unverified++;
      writes.push(
        db
          .prepare(
            `UPDATE officials SET status = ?1, updated_at = ?2 WHERE id = ?3 AND status = ?4`,
          )
          .bind(status, at, o.id, o.status),
      );
    }
    const keep = new Set(j.coveringTermIds);
    for (const t of terms) {
      if (keep.has(t.id) && t.verified_at === null) {
        out.termsMarked++;
        writes.push(
          db
            .prepare(`UPDATE official_terms SET verified_at = ?1, updated_at = ?1 WHERE id = ?2`)
            .bind(at, t.id),
        );
      } else if (!keep.has(t.id) && t.verified_at !== null) {
        out.termsCleared++;
        writes.push(
          db
            .prepare(`UPDATE official_terms SET verified_at = NULL, updated_at = ?1 WHERE id = ?2`)
            .bind(at, t.id),
        );
      }
    }
  }
  if (!dryRun) {
    for (let i = 0; i < writes.length; i += 50) await db.batch(writes.slice(i, i + 50));
  }
  return out;
}
