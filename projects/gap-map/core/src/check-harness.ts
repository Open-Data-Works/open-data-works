// The accuracy-check harness (Desk task odw-v-check-harness, ruling odw-efficiency-ratchet-2026-12-21).
// Every hand check repeats the same steps: a seeded draw, a polite fetch, verdicts that need no
// reader, blind reader sheets for the rest, a tally with its Wilson interval and the benchmark JSON
// that /accuracy renders. This module holds those steps as pure functions; GET /admin/check-sample
// runs the draw and scripts/check-harness.mjs runs the rest (fetch with check-fetch's etiquette,
// triage, sheets, tally). Readers judge only the rows a rule cannot settle with certainty.
//
// A rule decides a row only when the answer is certain:
// - nothing to read: robots, a wall, no answer, too large, a redirect loop, any HTTP error but a
//   dead page; a host whose crawling is paused (Municode): not judged, as every check has done;
// - a dead page (404 or 410) for a location or website: wrong (`dead_404`), as the checks counted it;
// - Legistar: a stored row today's parser drops from the live agenda is not an item (wrong,
//   `not_an_item`; 40 of 40 such rows were headings in the 2026-12-21 check); a row whose title,
//   number, outcome, attachments and (empty) section equal the live answer's on a flat, fully
//   numbered agenda is right (`exact_flat`).
// Anything else, a mismatch included, goes to the readers: a mismatch can be the platform's later
// edit, not our error.

import {
  MAX_ITEM_ATTACHMENTS,
  isItemNumber,
  looksLikeHeading,
  parseLegistarItems,
  plainText,
  agendaItemsUrl,
  type ParsedAgendaItem,
} from "./agenda-items.js";
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import type { VendorCategory } from "./vendors.js";
import { extractOutboundLinksWithText } from "./html.js";
import { pageFeatures } from "./page-features.js";
import {
  meetingEvidence,
  meetingPacket,
  meetingRecordAndAgenda,
  meetingSourceEvidence,
  meetingSourcePacket,
  type EvidencePage,
  type EvidenceUrl,
} from "./check-meetings.js";
import { PACKET_MINUTES_KIND, outdatedPacketMinutesSql } from "./packet-minutes-kind.js";
import { MEETING_PLATFORMS, isRefreshSince, type MeetingPlatform } from "./meetings.js";
import { isAccuracyBenchmark, type AccuracyBenchmark } from "./release-v1.js";
import { wilson } from "./trust.js";

// ── Seeded keys ─────────────────────────────────────────────────────────────────────────────

/**
 * The seeded orders the checks use, each kept so a later check can reproduce an earlier draw:
 * `lcg2` (websites since 2026-12-14 on governments.rowid, agenda items and votes on their id),
 * `knuth` (essentials since 2026-12-14, on the location id), `lcg1` (findings).
 */
export const SEED_KEYS = ["lcg2", "knuth", "lcg1"] as const;
export type SeedKeyKind = (typeof SEED_KEYS)[number];

const P31 = 2147483647n;
const KNUTH_MULT = 2654435761n;
const KNUTH_MOD = 4294967291n;

/** Seeds are dates (YYYYMMDD) in practice; any positive integer under 10^9 is accepted. */
export function isCheckSeed(seed: unknown): seed is number {
  return typeof seed === "number" && Number.isInteger(seed) && seed > 0 && seed < 1_000_000_000;
}

function assertSeed(seed: number): void {
  if (!isCheckSeed(seed))
    throw new Error(`seed must be a positive integer under 10^9: ${String(seed)}`);
}

/** The key of one id under a seeded order; the SQL twin is seedKeySql (tested to agree). */
export function seedKey(kind: SeedKeyKind, id: number | bigint, seed: number): bigint {
  assertSeed(seed);
  const x = BigInt(id);
  if (x < 0n) throw new Error(`id must not be negative: ${id}`);
  const s = BigInt(seed);
  switch (kind) {
    case "lcg2":
      return (((x * 48271n + s) % P31) * ((x * 16807n + s + 1n) % P31)) % P31;
    case "knuth":
      return ((x + s) * KNUTH_MULT) % KNUTH_MOD;
    case "lcg1":
      return (x * 1103515245n + s) % P31;
  }
}

/**
 * The SQL expression of a seeded key over `idExpr` (a column, never user text). The seed is
 * validated and written in as a number: it takes part in the arithmetic.
 */
export function seedKeySql(kind: SeedKeyKind, idExpr: string, seed: number): string {
  assertSeed(seed);
  if (!/^[a-z_][a-z0-9_.]*$/i.test(idExpr)) throw new Error(`not a column: ${idExpr}`);
  switch (kind) {
    case "lcg2":
      return `((((${idExpr}*48271 + ${seed}) % 2147483647) * ((${idExpr}*16807 + ${seed + 1}) % 2147483647)) % 2147483647)`;
    case "knuth":
      return `(((${idExpr} + ${seed}) * 2654435761) % 4294967291)`;
    case "lcg1":
      return `((${idExpr}*1103515245 + ${seed}) % 2147483647)`;
  }
}

/** How a key reads in a benchmark's method text, generated from the same formula. */
export function seedKeyText(kind: SeedKeyKind, idName: string, seed: number): string {
  assertSeed(seed);
  switch (kind) {
    case "lcg2":
      return `key ((${idName}*48271 + ${seed}) mod 2147483647) * ((${idName}*16807 + ${seed + 1}) mod 2147483647) mod 2147483647`;
    case "knuth":
      return `key ((${idName} + ${seed}) * 2654435761) mod 4294967291`;
    case "lcg1":
      return `key (${idName}*1103515245 + ${seed}) mod 2147483647`;
  }
}

/**
 * The first `n` rows in seeded order (key, then id), leaving out `exclude` (ids drawn by an earlier
 * check). The order is the frame SQL's, so a draw from a rows file (findings) and a draw by the
 * route agree.
 */
export function drawSeeded<T>(
  rows: readonly T[],
  opts: {
    kind: SeedKeyKind;
    seed: number;
    n: number;
    idOf: (row: T) => number;
    exclude?: ReadonlySet<number>;
  },
): T[] {
  if (!Number.isInteger(opts.n) || opts.n < 1) throw new Error(`n must be a positive integer`);
  const keyed = rows
    .filter((r) => !opts.exclude?.has(opts.idOf(r)))
    .map((r) => ({ r, id: opts.idOf(r), k: seedKey(opts.kind, opts.idOf(r), opts.seed) }));
  keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.id - b.id));
  return keyed.slice(0, opts.n).map((x) => x.r);
}

// ── Check types ─────────────────────────────────────────────────────────────────────────────

/** The checks the route draws (findings draw from a rows file: their frames are their own SQL). */
export const CHECK_TYPES = [
  "websites",
  "essentials",
  "agenda_items",
  "meeting_sources",
  "meetings",
  "packet_minutes",
] as const;
export type CheckType = (typeof CHECK_TYPES)[number];
/**
 * Types judged on several pages (check-meetings.ts), drawn per platform from the sources first
 * loaded since a time: `since` and `platform` are required.
 */
export const MEETING_CHECK_TYPES = ["meeting_sources", "meetings"] as const;
export type MeetingCheckType = (typeof MEETING_CHECK_TYPES)[number];
export function isMeetingCheckType(v: unknown): v is MeetingCheckType {
  return typeof v === "string" && (MEETING_CHECK_TYPES as readonly string[]).includes(v);
}

/** Types the script handles: the routed ones plus `rows` (a finding's sample, from a file). */
export type HarnessType = CheckType | "rows";

export function isCheckType(v: unknown): v is CheckType {
  return typeof v === "string" && (CHECK_TYPES as readonly string[]).includes(v);
}

/** The agenda platforms the harness can check (Legistar: its web API is the official record). */
export const CHECK_AGENDA_PLATFORMS = ["legistar"] as const;
export type CheckAgendaPlatform = (typeof CHECK_AGENDA_PLATFORMS)[number];

/** The most rows one draw returns (golden path: every list endpoint is bounded). */
export const MAX_CHECK_SAMPLE = 500;

export interface CheckTypeSpec {
  dataset: AccuracyBenchmark["dataset"];
  key: SeedKeyKind;
  /** The id the key runs over, as the method text names it. */
  keyId: string;
  measure: string;
  bar: number;
  /** The frame in words, for the method text. */
  frame: string;
}

export const CHECK_TYPE_SPECS: Record<CheckType, CheckTypeSpec> = {
  websites: {
    dataset: "directory",
    key: "lcg2",
    keyId: "governments.rowid",
    measure: "The URL is the government's official website",
    bar: 0.97,
    frame: "active governments with government_websites.status found",
  },
  essentials: {
    dataset: "directory",
    key: "knuth",
    keyId: "location id",
    measure: "The location serves the category for this government",
    bar: 0.95,
    frame:
      "governments whose essential in the category is published (government_essentials status found, its confirmed location)",
  },
  agenda_items: {
    dataset: "agenda_items",
    key: "lcg2",
    keyId: "id",
    measure: "Title, number, section, outcome, attachments",
    bar: 0.95,
    frame: "live agenda items of the platform (superseded_at IS NULL)",
  },
  meeting_sources: {
    dataset: "meetings",
    key: "lcg2",
    keyId: "meeting_sources.id",
    measure: "The meetings portal belongs to this government",
    bar: 0.95,
    frame: "active meeting sources of the platform whose first meeting was first seen since",
  },
  meetings: {
    dataset: "meetings",
    key: "lcg2",
    keyId: "meetings.id",
    measure: "Date, body, links open the right document, and it is a real meeting",
    bar: 0.95,
    frame:
      "meetings not withdrawn of active sources of the platform whose first meeting was first seen since",
  },
  packet_minutes: {
    dataset: "meetings",
    key: "lcg2",
    keyId: "meeting_documents.id",
    measure: "The page is the minutes of this board for this date",
    bar: 0.95,
    frame: `links to minutes our software found inside a later packet (kind ${PACKET_MINUTES_KIND}) of meetings the platform lists no minutes for`,
  },
};

export interface CheckSampleQuery {
  type: CheckType;
  seed: number;
  n: number;
  category?: VendorCategory;
  platform?: CheckAgendaPlatform | MeetingPlatform;
  /** Meetings types: only sources with no meeting first seen before this UTC time. */
  since?: string;
}

/** A query's problems, or [] (the route answers 400 with them). */
export function checkSampleProblems(q: {
  type?: unknown;
  seed?: unknown;
  n?: unknown;
  category?: unknown;
  platform?: unknown;
  since?: unknown;
}): string[] {
  const out: string[] = [];
  if (!isCheckType(q.type)) out.push(`type must be one of ${CHECK_TYPES.join(", ")}`);
  if (!isCheckSeed(q.seed)) out.push("seed must be a positive integer under 10^9");
  if (typeof q.n !== "number" || !Number.isInteger(q.n) || q.n < 1 || q.n > MAX_CHECK_SAMPLE)
    out.push(`n must be an integer from 1 to ${MAX_CHECK_SAMPLE}`);
  if (q.type === "essentials") {
    if (!(ESSENTIAL_CATEGORIES as readonly unknown[]).includes(q.category))
      out.push(`category must be one of ${ESSENTIAL_CATEGORIES.join(", ")}`);
  } else if (q.category !== undefined) out.push("category is for type essentials only");
  if (q.type === "agenda_items") {
    if (!(CHECK_AGENDA_PLATFORMS as readonly unknown[]).includes(q.platform))
      out.push(`platform must be one of ${CHECK_AGENDA_PLATFORMS.join(", ")}`);
  } else if (isMeetingCheckType(q.type)) {
    if (!(MEETING_PLATFORMS as readonly unknown[]).includes(q.platform))
      out.push(`platform must be one of ${MEETING_PLATFORMS.join(", ")}`);
  } else if (q.platform !== undefined)
    out.push(`platform is for types agenda_items, ${MEETING_CHECK_TYPES.join(", ")} only`);
  if (isMeetingCheckType(q.type)) {
    if (!isRefreshSince(q.since)) out.push("since must be an ISO UTC time (2026-12-21T08:00:00Z)");
  } else if (q.since !== undefined)
    out.push(`since is for types ${MEETING_CHECK_TYPES.join(", ")} only`);
  return out;
}

/**
 * A source loaded for the first time since `since`: it holds a meeting and none first seen before.
 * An older source is left at its first old meeting (index on meeting_source_id), so the cost is
 * about the new sources' own meetings.
 */
const NEW_SOURCE_SQL = `s.platform = ? AND s.status = 'active'
    AND EXISTS (SELECT 1 FROM meetings x WHERE x.meeting_source_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM meetings x WHERE x.meeting_source_id = s.id
      AND x.first_seen_at < ?)`;

/**
 * The draw's SQL: the frame keyed and cut to n first, then the columns joined for those rows only
 * (a select-list subquery over the whole frame would run once per frame row). Read-only.
 */
export function checkSampleSql(q: CheckSampleQuery): { sql: string; binds: (string | number)[] } {
  const problems = checkSampleProblems(q);
  if (problems.length) throw new Error(problems.join("; "));
  switch (q.type) {
    case "websites": {
      const k = seedKeySql("lcg2", "g.rowid", q.seed);
      return {
        sql: `WITH f AS (
  SELECT g.rowid AS r, g.id AS government_id, ${k} AS k
  FROM governments g JOIN government_websites gw ON gw.government_id = g.id
  WHERE g.is_active = 1 AND gw.status = 'found'
  ORDER BY k, r LIMIT ?)
SELECT f.r AS row_id, f.government_id, g.name, g.state, g.county_name, g.gov_type,
       gw.website_url AS url, gw.candidate_id
FROM f JOIN governments g ON g.id = f.government_id
JOIN government_websites gw ON gw.government_id = f.government_id
ORDER BY f.k, f.r`,
        binds: [q.n],
      };
    }
    case "essentials": {
      const k = seedKeySql("knuth", "l.id", q.seed);
      return {
        sql: `WITH f AS (
  SELECT l.id AS location_id, ${k} AS k
  FROM government_essentials ge JOIN essential_locations l ON l.id = ge.location_id
  WHERE ge.status = 'found' AND ge.category = ?
  ORDER BY k, location_id LIMIT ?)
SELECT f.location_id AS row_id, f.location_id, l.government_id, g.name, g.state, l.category,
       l.url, l.host_kind
FROM f JOIN essential_locations l ON l.id = f.location_id
JOIN governments g ON g.id = l.government_id
ORDER BY f.k, f.location_id`,
        binds: [q.category!, q.n],
      };
    }
    case "agenda_items": {
      const k = seedKeySql("lcg2", "i.id", q.seed);
      return {
        sql: `WITH f AS (
  SELECT i.id AS item_id, ${k} AS k
  FROM agenda_items i
  WHERE i.superseded_at IS NULL AND i.platform = ?
  ORDER BY k, item_id LIMIT ?)
SELECT f.item_id AS row_id, f.item_id, i.government_id, g.name, g.state, i.platform,
       s.tenant, m.vendor_event_id, i.meeting_id, i.vendor_item_id, i.item_number, i.section,
       i.title, i.outcome, i.outcome_raw,
       (SELECT json_group_array(a.vendor_attachment_id) FROM agenda_item_attachments a
         WHERE a.agenda_item_id = f.item_id) AS attachment_ids
FROM f JOIN agenda_items i ON i.id = f.item_id
JOIN meetings m ON m.id = i.meeting_id
JOIN meeting_sources s ON s.id = m.meeting_source_id
JOIN governments g ON g.id = i.government_id
ORDER BY f.k, f.item_id`,
        binds: [q.platform!, q.n],
      };
    }
    case "meeting_sources": {
      const k = seedKeySql("lcg2", "s.id", q.seed);
      return {
        sql: `WITH f AS (
  SELECT s.id AS source_id, ${k} AS k
  FROM meeting_sources s
  WHERE ${NEW_SOURCE_SQL}
  ORDER BY k, source_id LIMIT ?)
SELECT f.source_id AS row_id, f.source_id, s.government_id, g.name, g.state, g.gov_type,
       g.county_name, g.population, s.platform, s.tenant, s.portal_url, gw.website_url,
       (SELECT COUNT(*) FROM meetings m WHERE m.meeting_source_id = s.id) AS meetings,
       (SELECT MAX(m.meeting_date) FROM meetings m WHERE m.meeting_source_id = s.id) AS latest_date,
       (SELECT json_group_array(b) FROM (SELECT DISTINCT m.body AS b FROM meetings m
         WHERE m.meeting_source_id = s.id AND m.body IS NOT NULL ORDER BY b LIMIT 15)) AS bodies,
       (SELECT m.agenda_url FROM meetings m WHERE m.meeting_source_id = s.id
         AND m.agenda_url IS NOT NULL ORDER BY m.meeting_date DESC, m.id LIMIT 1) AS agenda_url
FROM f JOIN meeting_sources s ON s.id = f.source_id
JOIN governments g ON g.id = s.government_id
LEFT JOIN government_websites gw ON gw.government_id = s.government_id
ORDER BY f.k, f.source_id`,
        binds: [q.platform!, q.since!, q.n],
      };
    }
    case "meetings": {
      const k = seedKeySql("lcg2", "m.id", q.seed);
      return {
        sql: `WITH src AS (
  SELECT s.id FROM meeting_sources s WHERE ${NEW_SOURCE_SQL}),
f AS (
  SELECT m.id AS meeting_id, ${k} AS k
  FROM src CROSS JOIN meetings m ON m.meeting_source_id = src.id
  LEFT JOIN meeting_details d ON d.meeting_id = m.id
  WHERE d.withdrawn_at IS NULL
  ORDER BY k, meeting_id LIMIT ?)
SELECT f.meeting_id AS row_id, f.meeting_id, s.id AS source_id, m.government_id, g.name, g.state,
       g.gov_type, s.platform, s.tenant, s.portal_url, m.vendor_event_id, m.body, m.title,
       m.meeting_date, m.meeting_time, m.cancelled, m.agenda_url, m.minutes_url, m.video_url,
       m.detail_url, m.first_seen_at
FROM f JOIN meetings m ON m.id = f.meeting_id
JOIN meeting_sources s ON s.id = m.meeting_source_id
JOIN governments g ON g.id = m.government_id
ORDER BY f.k, f.meeting_id`,
        binds: [q.platform!, q.since!, q.n],
      };
    }
    case "packet_minutes": {
      const k = seedKeySql("lcg2", "d.id", q.seed);
      return {
        // The run is the one of the file the link came from: a later run can name another packet.
        sql: `WITH f AS (
  SELECT d.id AS document_id, ${k} AS k
  FROM meeting_documents d CROSS JOIN meetings m ON m.id = d.meeting_id
  WHERE d.kind = ? AND NOT ${outdatedPacketMinutesSql("d", "m")}
  ORDER BY k, document_id LIMIT ?)
SELECT f.document_id AS row_id, f.document_id, m.id AS meeting_id, m.government_id, g.name, g.state,
       g.gov_type, m.platform, m.body, m.meeting_date, d.url,
       (SELECT p.meeting_date FROM flow_runs r
         JOIN meetings p ON p.id = json_extract(r.detail, '$.packet_meeting_id')
         WHERE r.flow = 'packet_minutes' AND r.subject_id = CAST(m.id AS TEXT)
           AND r.method = 'snapshot:' || d.snapshot_id LIMIT 1) AS packet_date
FROM f JOIN meeting_documents d ON d.id = f.document_id
JOIN meetings m ON m.id = d.meeting_id
JOIN governments g ON g.id = m.government_id
ORDER BY f.k, f.document_id`,
        binds: [PACKET_MINUTES_KIND, q.n],
      };
    }
  }
}

/** One drawn row: `row_id` is what the key ran over; the rest is the type's columns. */
export type CheckRow = Record<string, unknown> & { row_id: number };

/** The address to fetch for a row, or null when it is not fetched (a paused host, no URL). */
export function fetchUrlOf(type: HarnessType, row: CheckRow): string | null {
  if (type === "agenda_items") {
    const tenant = row["tenant"];
    const event = row["vendor_event_id"];
    if (typeof tenant !== "string" || typeof event !== "string") return null;
    try {
      return agendaItemsUrl("legistar", tenant, event);
    } catch {
      return null;
    }
  }
  if (isMeetingCheckType(type)) return evidenceUrlsOf(type, row)[0]?.url ?? null;
  const url = row["url"];
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  if (type === "essentials" && pausedHost(url)) return null;
  // The page is ours to turn to; two finds in one packet are one download.
  if (type === "packet_minutes") return url.replace(/#.*$/, "");
  return url;
}

/** Every page a row is judged on, its main one first (one page, except the meetings types). */
export function evidenceUrlsOf(type: HarnessType, row: CheckRow): EvidenceUrl[] {
  if (type === "meeting_sources") return meetingSourceEvidence(row);
  if (type === "meetings") return meetingEvidence(row);
  const url = fetchUrlOf(type, row);
  return url === null ? [] : [{ role: "record", url }];
}

/**
 * Hosts whose pages are not fetched for a check while their crawling is paused (.claude/rules/
 * sources.md: Municode met a challenge on 2026-12-06).
 */
export const PAUSED_CHECK_HOSTS = ["municode.com"] as const;

function pausedHost(url: string): string | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return PAUSED_CHECK_HOSTS.find((h) => host === h || host.endsWith(`.${h}`)) ?? null;
}

// ── Triage ──────────────────────────────────────────────────────────────────────────────────

/** What check-fetch recorded for one URL (fetch.json), with the body when one was read. */
export interface CheckFetch {
  outcome: string;
  finalUrl?: string;
  contentType?: string;
  /** Where check-harness saved the body, relative to the check's folder. */
  file?: string;
  body?: string;
}

/** HTML or text by its type, or (with no type) by the saved file's extension and first bytes. */
function isWebPage(f: CheckFetch): boolean {
  if (f.contentType) return /html|xml|text\/plain/i.test(f.contentType);
  if (f.file && !/\.(html?|xml|txt)$/i.test(f.file)) return false;
  const head = (f.body ?? "").slice(0, 8);
  return !(/^\s*%PDF-/.test(head) || head.startsWith("PK\u0003\u0004"));
}

export type AutoVerdict = "correct" | "wrong" | "not_judged";

export type Triage =
  | { decided: true; verdict: AutoVerdict; kind: string; rule: string }
  | { decided: false; reason: string; shadow?: ShadowCall };

/**
 * A candidate rule's call on a row the readers still judge. Shadow rules are how a rule earns its
 * place (ruling odw-efficiency-ratchet-2026-12-21, "graduate"): the tally reports how often each
 * one agreed with the final verdict, and one is moved to TRIAGE_RULES only after it has agreed on
 * every one of at least SHADOW_GRADUATION_ROWS judged rows. Readers never see a shadow call.
 */
export interface ShadowCall {
  rule: ShadowRule;
  verdict: "correct" | "wrong";
}

export const SHADOW_RULES = [
  "legistar_nearest_heading",
  "legistar_not_an_item",
  "meeting_record_and_agenda",
] as const;
export type ShadowRule = (typeof SHADOW_RULES)[number];
/** The judged rows (all agreeing) a shadow rule needs before it may decide rows by itself. */
export const SHADOW_GRADUATION_ROWS = 60;

/** The rules, named: a triage result's `rule` is one of these (completeness test). */
export const TRIAGE_RULES = [
  "paused_host",
  "not_fetched",
  "nothing_to_read",
  "dead_page",
  "legistar_unreadable",
  "legistar_exact_flat",
] as const;
export type TriageRule = (typeof TRIAGE_RULES)[number];

const auto = (verdict: AutoVerdict, kind: string, rule: TriageRule): Triage => ({
  decided: true,
  verdict,
  kind,
  rule,
});

/** Types whose row is a link we publish: a dead one is wrong. */
const PUBLISHED_LINK_TYPES: ReadonlySet<HarnessType> = new Set([
  "websites",
  "essentials",
  "packet_minutes",
]);

/** The verdict a row gets with no reader, or why a reader is needed. */
export function triageRow(type: HarnessType, row: CheckRow, fetched: CheckFetch | null): Triage {
  if (type === "essentials" && typeof row["url"] === "string" && pausedHost(row["url"]))
    return auto("not_judged", "paused_host", "paused_host");
  if (!fetched) return auto("not_judged", "not_fetched", "not_fetched");
  const o = fetched.outcome;
  if (o !== "fetched") {
    // A dead page is the answer for a page we publish; for a platform record (agenda items) or a
    // finding's source it means the record moved, which a reader cannot judge either.
    if ((o === "http_404" || o === "http_410") && PUBLISHED_LINK_TYPES.has(type))
      return auto("wrong", "dead_404", "dead_page");
    return auto("not_judged", o, "nothing_to_read");
  }
  if (type === "agenda_items") return triageLegistar(row, fetched.body ?? "");
  return { decided: false, reason: "page to read" };
}

/**
 * The meetings types' triage. The only certain case is that nothing could be read; everything else
 * goes to the readers, a dead link included (they see each page's outcome).
 */
export function triageEvidence(
  type: MeetingCheckType,
  row: CheckRow,
  evidence: readonly EvidencePage[],
): Triage {
  if (evidence.length === 0) return auto("not_judged", "not_fetched", "not_fetched");
  if (evidence.every((p) => p.outcome !== "fetched") && !evidence.some((p) => isDead(p.outcome)))
    return auto("not_judged", evidence[0]!.outcome, "nothing_to_read");
  const sure = type === "meetings" && meetingRecordAndAgenda(row, evidence);
  return {
    decided: false,
    reason: "pages to read",
    ...(sure
      ? { shadow: { rule: "meeting_record_and_agenda" as const, verdict: "correct" as const } }
      : {}),
  };
}

const isDead = (outcome: string) => outcome === "http_404" || outcome === "http_410";

/** The reader's packet for a meetings type. */
export function evidencePacket(
  type: MeetingCheckType,
  n: number,
  row: CheckRow,
  evidence: readonly EvidencePage[],
): Record<string, unknown> {
  return type === "meeting_sources"
    ? meetingSourcePacket(n, row, evidence)
    : meetingPacket(n, row, evidence);
}

/** A vendor id as text (D1 may hand a numeric id back as a number). */
const idText = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";

const fold = (s: unknown): string | null =>
  typeof s === "string" ? s.replace(/\s+/g, " ").trim() || null : null;

function storedAttachments(row: CheckRow): string[] | null {
  const raw = row["attachment_ids"];
  if (Array.isArray(raw)) return raw.map(String).sort();
  if (typeof raw !== "string") return null;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String).sort() : null;
  } catch {
    return null;
  }
}

/** The fields of a stored Legistar row that differ from today's parse of the live answer. */
export function legistarDifferences(row: CheckRow, live: ParsedAgendaItem): string[] {
  const diff: string[] = [];
  if (fold(row["title"]) !== fold(live.title)) diff.push("title");
  if (fold(row["item_number"]) !== fold(live.itemNumber)) diff.push("number");
  if (fold(row["section"]) !== fold(live.section)) diff.push("section");
  if ((row["outcome"] ?? null) !== live.outcome) diff.push("outcome");
  const stored = storedAttachments(row);
  const liveIds = live.attachments.map((a) => a.vendorAttachmentId).sort();
  if (stored === null || stored.join(",") !== liveIds.join(",")) diff.push("attachments");
  return diff;
}

/**
 * A drawn Legistar row as the parser on this branch reads the live answer, for checking a parser
 * change before it is deployed (`check-harness.mjs triage --as-parsed`): number, section, title,
 * outcome and attachments come from the parse, ids stay. Unchanged (marked `as_parsed: false`)
 * when the answer cannot be read or the parse does not list the row. A reshape that applies the
 * same parser writes these values to the same rows, so the verdicts carry over once the stored
 * rows equal them.
 */
export function asParsedRow(row: CheckRow, body: string): CheckRow {
  let parsed: ReturnType<typeof parseLegistarItems>;
  try {
    parsed = parseLegistarItems(body);
  } catch {
    return { ...row, as_parsed: false };
  }
  const id = idText(row["vendor_item_id"]);
  const live = parsed.items.find((i) => i.vendorItemId === id);
  if (!live) return { ...row, as_parsed: false };
  return {
    ...row,
    item_number: live.itemNumber,
    section: live.section,
    title: live.title,
    outcome: live.outcome,
    attachment_ids: live.attachments.map((a) => a.vendorAttachmentId),
    as_parsed: true,
  };
}

function triageLegistar(row: CheckRow, body: string): Triage {
  let raw: unknown;
  let parsed: ReturnType<typeof parseLegistarItems>;
  try {
    raw = JSON.parse(body);
    parsed = parseLegistarItems(body);
  } catch {
    return auto("not_judged", "unreadable_answer", "legistar_unreadable");
  }
  const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const id = idText(row["vendor_item_id"]);
  const listed = rows.some((r) => String(r?.["EventItemId"]) === id);
  // Gone from the agenda: the platform changed it after our read; a reader says what it was.
  if (!listed) return { decided: false, reason: "row no longer in the live agenda" };
  const live = parsed.items.find((i) => i.vendorItemId === id);
  // Shadow rule `legistar_not_an_item` (40 of 40 such rows were headings in the 2026-12-21 check):
  // today's parser drops the row. Not certain: the platform may have edited the agenda after our
  // read, or the parser may have regressed.
  if (!live)
    return {
      decided: false,
      reason: "today's parser does not read the row as an item",
      shadow: { rule: "legistar_not_an_item", verdict: "wrong" },
    };
  const diff = legistarDifferences(row, live);
  if (diff.length)
    return { decided: false, reason: `differs from the live answer: ${diff.join(", ")}` };
  // Equality with today's parse proves only what the parse copies verbatim. An outcome read from
  // action text, a title or attachment list at the parser's cap would be equal and still wrong.
  const me = rows.find((r) => String(r["EventItemId"]) === id) ?? {};
  if (!copiedVerbatim(me, live))
    return { decided: false, reason: "outcome, title or attachments not copied verbatim" };
  // Flat: no row dropped (no heading rows), every row numbered as printed and none shaped like a
  // heading, no section anywhere. There the section (none) and the number need no judgement.
  const flat =
    parsed.dropped === 0 &&
    parsed.items.length === rows.length &&
    parsed.items.every((i) => i.section === null) &&
    rows.every((r) => {
      const n = fold(r["EventItemAgendaNumber"]);
      return isItemNumber(n) && !looksLikeHeading(plainText(r["EventItemTitle"]));
    }) &&
    parsed.items.every(
      (i) =>
        fold(i.itemNumber) ===
        fold(
          rows.find((r) => String(r["EventItemId"]) === i.vendorItemId)?.["EventItemAgendaNumber"],
        ),
    );
  if (flat) return auto("correct", "exact_flat", "legistar_exact_flat");
  const shadow = nearestHeadingCall(row, rows, parsed);
  return {
    decided: false,
    reason: "sectioned agenda: section and number need a reader",
    ...(shadow ? { shadow } : {}),
  };
}

/** Outcome from the pass flag alone, the whole title, every public attachment: no guess, no cap. */
function copiedVerbatim(raw: Record<string, unknown>, live: ParsedAgendaItem): boolean {
  const action = plainText(raw["EventItemActionName"]);
  const flag = raw["EventItemPassedFlag"];
  if (action !== null) return false;
  const outcome = flag === 1 ? "passed" : flag === 0 ? "failed" : null;
  if (live.outcome !== outcome) return false;
  if (fold(plainText(raw["EventItemTitle"], Number.MAX_SAFE_INTEGER)) !== fold(live.title))
    return false;
  const visible = Array.isArray(raw["EventItemMatterAttachments"])
    ? (raw["EventItemMatterAttachments"] as Record<string, unknown>[]).filter(
        (a) => a?.["MatterAttachmentShowOnInternetPage"] !== false,
      ).length
    : 0;
  return visible < MAX_ITEM_ATTACHMENTS && live.attachments.length === visible;
}

/**
 * Shadow rule `legistar_nearest_heading` (2026-12-21 back-test: 11 rows, all judged right): every
 * field equals the live answer, the number is printed as stored, and the stored section is the
 * nearest row above the item that is not an item, printed in capitals. Not yet certain: a
 * capitalised row can be an act or a notice rather than a heading.
 */
function nearestHeadingCall(
  row: CheckRow,
  rows: Record<string, unknown>[],
  parsed: ReturnType<typeof parseLegistarItems>,
): ShadowCall | null {
  const id = idText(row["vendor_item_id"]);
  const me = rows.find((r) => String(r["EventItemId"]) === id);
  const seqOf = (r: Record<string, unknown> | undefined) =>
    typeof r?.["EventItemAgendaSequence"] === "number" ? r["EventItemAgendaSequence"] : null;
  const at = seqOf(me);
  const section = fold(row["section"]);
  if (at === null || section === null) return null;
  if (fold(row["item_number"]) !== fold(me?.["EventItemAgendaNumber"])) return null;
  const items = new Set(parsed.items.map((i) => i.vendorItemId));
  let nearest: Record<string, unknown> | null = null;
  for (const r of rows) {
    const s = seqOf(r);
    if (s === null || s >= at || items.has(String(r["EventItemId"]))) continue;
    if (nearest === null || s > seqOf(nearest)!) nearest = r;
  }
  const heading = fold(plainText(nearest?.["EventItemTitle"]));
  if (heading === null || heading !== heading.toUpperCase() || !/[A-Z]/.test(heading)) return null;
  // It only ever calls a row right: a capitalised notice between the heading and the item makes
  // the nearest row differ from a correct section, so a differing row proves nothing.
  return heading === section ? { rule: "legistar_nearest_heading", verdict: "correct" } : null;
}

// ── Reader packets ──────────────────────────────────────────────────────────────────────────

/** The benchmark field that names a judged row, for the types whose earlier rows a draw leaves out. */
const CHECKED_ID_FIELD: Partial<Record<HarnessType, string>> = {
  websites: "government_id",
  essentials: "location_id",
  agenda_items: "agenda_item_id",
  packet_minutes: "document_id",
};
/** The field a benchmark names a type's rows by, so that a later draw leaves them out. */
export const checkedIdFieldOf = (type: HarnessType): string => CHECKED_ID_FIELD[type] ?? "row_id";

/** The id of a drawn row as the benchmarks name it (a website by its government). */
export const checkedIdOf = (type: HarnessType, row: CheckRow): string =>
  idText(type === "websites" ? row["government_id"] : row.row_id);

/**
 * The ids earlier checks judged, read from the committed benchmarks (docs/benchmarks/*.json, their
 * `rows`): the list of drawn ids, kept by the tally itself. A website row is one that names a
 * government and no essential's location. Empty for a type draws do not leave out.
 */
export function checkedIds(type: HarnessType, benchmarks: readonly unknown[]): Set<string> {
  const field = CHECKED_ID_FIELD[type];
  const out = new Set<string>();
  if (!field) return out;
  for (const b of benchmarks) {
    const f = (b ?? {}) as { kind?: unknown; rows?: unknown };
    if (f.kind !== "accuracy" || !Array.isArray(f.rows)) continue;
    for (const r of f.rows as (Record<string, unknown> | null)[]) {
      if (!r || (type === "websites" && r["location_id"] !== undefined)) continue;
      const id = idText(r[field]);
      if (id) out.add(id);
    }
  }
  return out;
}

/** Packet limits: as the 2026-12-20 extracts (text near 3,500 characters, 90 links). */
export const PACKET_TEXT_CHARS = 3500;
/**
 * The page's last characters, footer included (`text` leaves the footer out): its address and county
 * settle which of two same-named places a page is about (the 2026-12-22 check read two wrong).
 */
export const PACKET_PAGE_END_CHARS = 300;
export const PACKET_LINKS = 90;
export const PACKET_HEADINGS = 40;
/** Agenda rows shown on each side of the row judged (centred on it, never cut from the top). */
export const PACKET_AGENDA_WINDOW = 40;
/** Title characters shown for the rows around the judged one (its own: 400). */
export const PACKET_AGENDA_TITLE = 160;

/** The last PACKET_PAGE_END_CHARS characters a page shows, its footer included. */
function pageEnd(html: string): string {
  const all = html
    .replace(/<(script|style|noscript|svg|template|select)\b[\s\S]*?(<\/\1>|$)/gi, " ")
    .replace(/<!--[\s\S]*?(-->|$)/g, " ");
  return pageFeatures(`<p>${all.replace(/<[^>]*>/g, " ")}</p>`).text.slice(-PACKET_PAGE_END_CHARS);
}

/**
 * What a reader sees for one row: the stored values and an extract of the source. Never another
 * reader's verdict or the triage's reason (blind). Item and page text stay out of git.
 */
export function readerPacket(
  type: HarnessType,
  n: number,
  row: CheckRow,
  fetched: CheckFetch,
): Record<string, unknown> {
  const stored: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (k !== "row_id" && k !== "k") stored[k] = v;
  const base = { n, stored, finalUrl: fetched.finalUrl ?? null };
  const body = fetched.body ?? "";
  if (type === "agenda_items") return { ...base, ...legistarWindow(row, body) };
  if (!isWebPage(fetched))
    return {
      ...base,
      document: fetched.contentType ?? null,
      file: fetched.file ?? null,
      note: "not a web page: read the saved file in the check's folder",
    };
  const f = pageFeatures(body);
  const links = extractOutboundLinksWithText(
    body,
    fetched.finalUrl ?? (typeof row["url"] === "string" ? row["url"] : ""),
  )
    .slice(0, PACKET_LINKS)
    .map((l) => `${l.text || "(no text)"} -> ${l.url}`);
  return {
    ...base,
    title: f.title,
    headings: f.headings.slice(0, PACKET_HEADINGS),
    text: f.text.slice(0, PACKET_TEXT_CHARS),
    textCut: f.text.length > PACKET_TEXT_CHARS,
    pageEnd: pageEnd(body),
    links,
  };
}

/**
 * The agenda around the judged row: PACKET_AGENDA_WINDOW rows on each side, and above them every
 * row without a matter file. A section's heading is one of those, and it can stand hundreds of
 * matters above its item (two rows of the 2026-12-21 check could not be judged for that).
 */
function legistarWindow(
  row: CheckRow,
  body: string,
): { agenda: Record<string, unknown>[]; rowsLeftOutAbove: number } {
  let rows: Record<string, unknown>[] = [];
  try {
    const v: unknown = JSON.parse(body);
    if (Array.isArray(v)) rows = v as Record<string, unknown>[];
  } catch {
    return { agenda: [], rowsLeftOutAbove: 0 };
  }
  const ordered = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const sa = a.r["EventItemAgendaSequence"];
      const sb = b.r["EventItemAgendaSequence"];
      const x = typeof sa === "number" ? sa : Number.MAX_SAFE_INTEGER;
      const y = typeof sb === "number" ? sb : Number.MAX_SAFE_INTEGER;
      return x - y || a.i - b.i;
    })
    .map((x) => x.r);
  const id = idText(row["vendor_item_id"]);
  const at = Math.max(
    0,
    ordered.findIndex((r) => String(r["EventItemId"]) === id),
  );
  const from = Math.max(0, at - PACKET_AGENDA_WINDOW);
  const above = ordered.slice(0, from).filter((r) => !r["EventItemMatterId"]);
  const shown = [...above, ...ordered.slice(from, at + PACKET_AGENDA_WINDOW + 1)];
  const agenda = shown.map((r) => ({
    judged: String(r["EventItemId"]) === id,
    seq: r["EventItemAgendaSequence"] ?? null,
    number: r["EventItemAgendaNumber"] ?? null,
    title: (plainText(r["EventItemTitle"], 400) ?? "").slice(
      0,
      String(r["EventItemId"]) === id ? 400 : PACKET_AGENDA_TITLE,
    ),
    matterType: r["EventItemMatterType"] ?? null,
    passed: r["EventItemPassedFlagName"] ?? null,
    action: r["EventItemActionName"] ?? null,
    // Attachment ids for the judged row; a count for the others (they are context).
    attachments: ((list: string[]) => (String(r["EventItemId"]) === id ? list : list.length))(
      Array.isArray(r["EventItemMatterAttachments"])
        ? (r["EventItemMatterAttachments"] as Record<string, unknown>[])
            .filter((a) => a?.["MatterAttachmentShowOnInternetPage"] !== false)
            .map((a) => String(a?.["MatterAttachmentId"]))
        : [],
    ),
  }));
  return { agenda, rowsLeftOutAbove: from - above.length };
}

// ── Minutes inside a later packet ───────────────────────────────────────────────────────────

/** Characters of each page a reader sees. */
export const PACKET_MINUTES_PAGE_CHARS = 4000;
/** Rows whose claimed date is wrong on purpose, when a draw does not say how many. */
export const DEFAULT_CONTROLS = 12;

/** The page a find's link opens at (`#page=N`), or null. */
export function packetPageOf(row: CheckRow): number | null {
  const m = typeof row["url"] === "string" ? /#page=([1-9]\d*)$/.exec(row["url"]) : null;
  return m ? Number(m[1]) : null;
}

/** The pages a reader sees for a find: its own, and one on each side. */
export const packetPagesOf = (row: CheckRow): number[] => {
  const p = packetPageOf(row);
  return p === null ? [] : [p - 1, p, p + 1].filter((x) => x >= 1);
};

/**
 * Turns the rows past the first `n` into controls, real finds claimed for the date of the later
 * meeting whose packet they are in, and mixes them in by a seeded order. A reader who says "correct"
 * without reading is caught by them. A row whose packet's date is unknown cannot be one.
 */
export function withControls(rows: readonly CheckRow[], n: number, seed: number): CheckRow[] {
  const mixed = [
    ...rows.slice(0, n),
    ...rows
      .slice(n)
      .filter((r) => typeof r["packet_date"] === "string")
      .map((r) => ({ ...r, control: true, claimed_date: r["packet_date"] })),
  ];
  return mixed.length
    ? drawSeeded(mixed, { kind: "lcg1", seed, n: mixed.length, idOf: (r) => r.row_id })
    : [];
}

/**
 * What a reader sees for a find: the claim and the pages' text. Not the address or the packet's
 * date: they would show which rows are controls.
 */
export function packetMinutesPacket(
  n: number,
  row: CheckRow,
  texts: readonly { page: number; text: string }[],
): Record<string, unknown> {
  return {
    n,
    claim: {
      government: row["name"],
      state: row["state"],
      gov_type: row["gov_type"],
      board: row["body"],
      minutes_of: row["claimed_date"] ?? row["meeting_date"],
      starts_on_page: packetPageOf(row),
    },
    pages: texts.map((t) => ({
      page: t.page,
      text: t.text.slice(0, PACKET_MINUTES_PAGE_CHARS),
      ...(t.text.length > PACKET_MINUTES_PAGE_CHARS ? { cut: true } : {}),
      ...(t.text === "" ? { note: "no text on this page" } : {}),
    })),
  };
}

/** What reading a find's saved file gave: null when it is a PDF nobody can open. */
export type PacketRead =
  | { pdf: false }
  | { pdf: true; pages: number; texts: { page: number; text: string }[] }
  | null;

/**
 * A find's triage. Its link must open a PDF that has the page: the finder read text there, so an
 * answer without it is a broken link (wrong), as a 404 is. A file that cannot be read, or has no
 * text now, is not judged.
 */
export function triagePacketMinutes(row: CheckRow, fetched: CheckFetch, read: PacketRead): Triage {
  if (fetched.outcome !== "fetched") return triageRow("packet_minutes", row, fetched);
  if (read === null) return auto("not_judged", "unreadable_file", "nothing_to_read");
  if (!read.pdf) return auto("wrong", "not_a_pdf", "dead_page");
  if ((packetPageOf(row) ?? Infinity) > read.pages) return auto("wrong", "page_gone", "dead_page");
  return read.texts.some((t) => t.text !== "")
    ? { decided: false, reason: "page to read" }
    : auto("not_judged", "no_text", "nothing_to_read");
}

export interface ControlTally {
  /** Controls the readers were given. */
  of: number;
  /** How many each reader called wrong, as they are ("uncertain" is not caught). */
  caught: [number, number];
  /** Controls a reader called correct: that reader cannot be relied on. */
  missed: { reader: "a" | "b"; n: number }[];
}
/** Each reader's own answers on the controls, so that one careful reader cannot cover for another. */
export function tallyControls(
  controls: ReadonlySet<number>,
  a: readonly ReaderAnswer[],
  b: readonly ReaderAnswer[],
): ControlTally {
  const of = (list: readonly ReaderAnswer[]) => list.filter((x) => controls.has(x.n));
  const caught = (list: readonly ReaderAnswer[]) =>
    of(list).filter((x) => x.verdict === "wrong").length;
  const missed = (reader: "a" | "b", list: readonly ReaderAnswer[]) =>
    of(list)
      .filter((x) => x.verdict === "correct")
      .map((x) => ({ reader, n: x.n }));
  return {
    of: of(a).length,
    caught: [caught(a), caught(b)],
    missed: [...missed("a", a), ...missed("b", b)],
  };
}

// ── Readers and tally ───────────────────────────────────────────────────────────────────────

/** A reader's answer for one packet: wrong and uncertain count against; unreadable is not judged. */
export const READER_VERDICTS = ["correct", "wrong", "uncertain", "unreadable"] as const;
export type ReaderVerdict = (typeof READER_VERDICTS)[number];

export interface ReaderAnswer {
  n: number;
  verdict: ReaderVerdict;
  kind?: string;
}

/** A reader's file, checked: every packet answered once with a known verdict. */
export function parseReaderAnswers(json: unknown, expected: readonly number[]): ReaderAnswer[] {
  if (!Array.isArray(json)) throw new Error("reader answers must be a JSON array");
  const out = new Map<number, ReaderAnswer>();
  for (const a of json as unknown[]) {
    const o = (typeof a === "object" && a !== null ? a : {}) as Record<string, unknown>;
    const n = o["n"];
    const v = o["verdict"];
    if (typeof n !== "number" || !Number.isInteger(n)) throw new Error(`answer without n`);
    if (!(READER_VERDICTS as readonly unknown[]).includes(v))
      throw new Error(`row ${n}: verdict must be one of ${READER_VERDICTS.join(", ")}`);
    if (out.has(n)) throw new Error(`row ${n} answered twice`);
    out.set(n, {
      n,
      verdict: v as ReaderVerdict,
      ...(typeof o["kind"] === "string" && o["kind"] ? { kind: o["kind"] } : {}),
    });
  }
  const missing = expected.filter((n) => !out.has(n));
  if (missing.length) throw new Error(`rows not answered: ${missing.join(", ")}`);
  const extra = [...out.keys()].filter((n) => !expected.includes(n));
  if (extra.length) throw new Error(`rows not in the sheet: ${extra.join(", ")}`);
  return expected.map((n) => out.get(n)!);
}

/** Verdicts that send a row to a third reading even when both readers agree (12-20 practice). */
export const THIRD_READING_ON = ["wrong", "uncertain"] as const;

/** Rows that need a third reading: every disagreement, and (with `onFail`) every failed row. */
export function thirdReadingNeeded(
  a: readonly ReaderAnswer[],
  b: readonly ReaderAnswer[],
  opts: { onFail?: boolean } = {},
): number[] {
  const byN = new Map(b.map((x) => [x.n, x]));
  return a
    .filter((x) => {
      const y = byN.get(x.n);
      if (!y || y.verdict !== x.verdict) return true;
      return opts.onFail === true && (THIRD_READING_ON as readonly string[]).includes(x.verdict);
    })
    .map((x) => x.n);
}

export interface FinalVerdict {
  n: number;
  row_id: number;
  verdict: "correct" | "wrong" | "not_judged";
  kind?: string;
  /** `rule:<name>` or `readers`, `third`. */
  decided_by: string;
}

export interface CheckTally {
  drawn: number;
  judged: number;
  correct: number;
  pct: number | null;
  wilson: { low: number; high: number } | null;
  /** Every not-judged row counted wrong. */
  worstCase: { correct: number; of: number };
  failureKinds: Record<string, number>;
  notJudgedKinds: Record<string, number>;
  readers: { rows: number; agreed: number; disagreed: number; third_readings: number };
  /** Per shadow rule: judged rows it called, and how many agreed with the final verdict. */
  shadow: Record<string, { called: number; agreed: number; disagreed: number[] }>;
  /** Run card (ruling odw-efficiency-ratchet-2026-12-21): what needed judgement. */
  runCard: {
    rows: number;
    decided_by_rule: Record<string, number>;
    reader_rows: number;
    /** Before the harness every drawn row went to both readers. */
    reader_rows_before: number;
    reader_row_saving_pct: number | null;
  };
}

const countBy = (xs: string[]) => {
  const out: Record<string, number> = {};
  for (const x of xs) out[x] = (out[x] ?? 0) + 1;
  return Object.fromEntries(
    Object.entries(out).sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)),
  );
};

/**
 * Final verdicts: the triage's where it decided, else the readers' (agreed) or the third reading.
 * Throws when a row the readers disagree on has no third reading.
 */
export function combineVerdicts(input: {
  rows: readonly { n: number; row_id: number; triage: Triage }[];
  readerA: readonly ReaderAnswer[];
  readerB: readonly ReaderAnswer[];
  third?: readonly ReaderAnswer[];
}): FinalVerdict[] {
  const a = new Map(input.readerA.map((x) => [x.n, x]));
  const b = new Map(input.readerB.map((x) => [x.n, x]));
  const t = new Map((input.third ?? []).map((x) => [x.n, x]));
  const missing: number[] = [];
  const out: FinalVerdict[] = input.rows.map(({ n, row_id, triage }) => {
    if (triage.decided)
      return {
        n,
        row_id,
        verdict: triage.verdict,
        ...(triage.verdict === "correct" ? {} : { kind: triage.kind }),
        decided_by: `rule:${triage.rule}`,
      };
    const third = t.get(n);
    const x = a.get(n);
    const y = b.get(n);
    let pick: ReaderAnswer | undefined;
    let by = "readers";
    if (third) {
      pick = third;
      by = "third";
    } else if (x && y && x.verdict === y.verdict) pick = x.kind ? x : y;
    if (!pick) {
      missing.push(n);
      return { n, row_id, verdict: "not_judged", decided_by: "missing" };
    }
    const verdict =
      pick.verdict === "correct"
        ? "correct"
        : pick.verdict === "unreadable"
          ? "not_judged"
          : "wrong";
    const kind =
      verdict === "correct"
        ? undefined
        : (pick.kind ?? (pick.verdict === "uncertain" ? "uncertain" : pick.verdict));
    return { n, row_id, verdict, ...(kind ? { kind } : {}), decided_by: by };
  });
  if (missing.length)
    throw new Error(`readers disagree with no third reading on rows: ${missing.join(", ")}`);
  return out;
}

export function tallyCheck(
  verdicts: readonly FinalVerdict[],
  readers: { a: readonly ReaderAnswer[]; b: readonly ReaderAnswer[]; thirdCount: number },
  shadows: readonly { n: number; shadow: ShadowCall }[] = [],
): CheckTally {
  const finalOf = new Map(verdicts.map((v) => [v.n, v.verdict]));
  const shadow: CheckTally["shadow"] = {};
  for (const { n, shadow: call } of shadows) {
    const final = finalOf.get(n);
    if (final === undefined || final === "not_judged") continue;
    const s = (shadow[call.rule] ??= { called: 0, agreed: 0, disagreed: [] });
    s.called++;
    if (final === call.verdict) s.agreed++;
    else s.disagreed.push(n);
  }
  const judged = verdicts.filter((v) => v.verdict !== "not_judged");
  const correct = judged.filter((v) => v.verdict === "correct").length;
  const bMap = new Map(readers.b.map((x) => [x.n, x.verdict]));
  const agreed = readers.a.filter((x) => bMap.get(x.n) === x.verdict).length;
  const readerRows = readers.a.length;
  return {
    drawn: verdicts.length,
    judged: judged.length,
    correct,
    pct: judged.length ? Math.round((correct / judged.length) * 1000) / 10 : null,
    wilson: wilson(correct, judged.length),
    worstCase: { correct, of: verdicts.length },
    failureKinds: countBy(
      verdicts.filter((v) => v.verdict === "wrong").map((v) => v.kind ?? "unspecified"),
    ),
    notJudgedKinds: countBy(
      verdicts.filter((v) => v.verdict === "not_judged").map((v) => v.kind ?? "unreadable"),
    ),
    readers: {
      rows: readerRows,
      agreed,
      disagreed: readerRows - agreed,
      third_readings: readers.thirdCount,
    },
    shadow,
    runCard: {
      rows: verdicts.length,
      decided_by_rule: countBy(
        verdicts.filter((v) => v.decided_by.startsWith("rule:")).map((v) => v.decided_by.slice(5)),
      ),
      reader_rows: readerRows,
      reader_rows_before: verdicts.length,
      reader_row_saving_pct: verdicts.length
        ? Math.round((1 - readerRows / verdicts.length) * 1000) / 10
        : null,
    },
  };
}

const kindsText = (k: Record<string, number>) =>
  Object.entries(k)
    .map(([x, c]) => `${x} ${c}`)
    .join("; ");

/**
 * The benchmark file /accuracy renders (release-v1.ts), from a tally. Method text is generated
 * from the type's spec and the rules that decided rows; rows carry ids and verdicts only.
 */
export function benchmarkOf(input: {
  type: CheckType;
  seed: number;
  checkedOn: string;
  scope: string;
  source: string;
  sample?: string;
  category?: string;
  tally: CheckTally;
  verdicts: readonly FinalVerdict[];
  idName: string;
  rowIds?: readonly unknown[];
  /** Who broke ties and what the score hides: goes into the notes, which /accuracy shows. */
  readerNote?: string;
  /** Ids of earlier draws left out before taking the first n (listed in the check's sample.json). */
  excluded?: number;
  /** The frame held fewer rows than asked: the sample is the whole frame. */
  exhausted?: boolean;
  /** Meetings types: the frame's start, and the rows drawn per platform. */
  since?: string;
  strata?: Record<string, number>;
  /** Rows with a wrong claim put among the readers' packets; not among the rows drawn. */
  controls?: ControlTally;
}): AccuracyBenchmark & Record<string, unknown> {
  const spec = CHECK_TYPE_SPECS[input.type];
  const t = input.tally;
  const ruled = Object.values(t.runCard.decided_by_rule).reduce((s, x) => s + x, 0);
  const strata = Object.entries(input.strata ?? {});
  const method = [
    `Seeded draw from the ${spec.frame}${input.since ? ` ${input.since}` : ""}${input.category ? ` (${input.category})` : ""}: ${seedKeyText(spec.key, spec.keyId, input.seed)}, ordered by key then id, ${input.excluded ? `leaving out ${input.excluded} ids drawn by earlier checks, ` : ""}${input.exhausted ? `all ${t.drawn} rows of the frame` : `first ${t.drawn}`} (GET /admin/check-sample).`,
    strata.length
      ? `Drawn per platform, the first rows of each in key order: ${strata.map(([p, c]) => `${p} ${c}`).join(", ")}; the platforms' shares of the sample are not their shares of the data.`
      : "",
    "Each source fetched once with projects/gap-map/scripts/check-harness.mjs fetch (check-fetch.mjs etiquette: project user agent, robots.txt obeyed, >= 2 s per host; walls recorded, never worked around).",
    ruled
      ? `${ruled} rows were settled by the harness's certain rules (core/src/check-harness.ts TRIAGE_RULES: ${Object.keys(t.runCard.decided_by_rule).join(", ")}); the other ${t.readers.rows} were judged by two readers blind to each other, with a third reading of ${t.readers.third_readings}.`
      : `Every row was judged by two readers blind to each other, with a third reading of ${t.readers.third_readings}.`,
    input.controls
      ? `Among them, not counted, were ${input.controls.of} controls: real minutes claimed for another date; the two readers caught ${input.controls.caught.join(" and ")}.`
      : "",
    "Unreadable rows are not judged; wrong and uncertain count against.",
  ]
    .filter((s) => s !== "")
    .join(" ");
  const notes = [
    Object.keys(t.failureKinds).length ? `Failures by kind: ${kindsText(t.failureKinds)}.` : "",
    Object.keys(t.notJudgedKinds).length
      ? `Not judged ${t.drawn - t.judged}: ${kindsText(t.notJudgedKinds)}. If every one were wrong: ${t.worstCase.correct}/${t.worstCase.of}.`
      : "",
    `Readers agreed on ${t.readers.agreed} of ${t.readers.rows} rows they read.`,
    input.readerNote ?? "",
  ]
    .filter((s) => s !== "")
    .join(" ");
  const out = {
    kind: "accuracy" as const,
    dataset: spec.dataset,
    scope: input.scope,
    measure: spec.measure,
    sample: input.sample ?? `accuracy-recheck-seed${input.seed}`,
    checked_on: input.checkedOn,
    drawn: t.drawn,
    judged: t.judged,
    correct: t.correct,
    bar: spec.bar,
    method,
    source: input.source,
    notes,
    readers: t.readers,
    run_card: Object.keys(t.shadow).length ? { ...t.runCard, shadow: t.shadow } : t.runCard,
    rows: input.verdicts.map((v, i) => ({
      [input.idName]: input.rowIds?.[i] ?? v.row_id,
      verdict: v.verdict,
      ...(v.kind ? { kind: v.kind } : {}),
      decided_by: v.decided_by,
    })),
  };
  if (!isAccuracyBenchmark(out)) throw new Error("benchmark failed its own validation");
  return out;
}

/** A finding's hand check (findings.ts FindingSample counts) from a tally. */
export function findingSampleOf(t: CheckTally): {
  n: number;
  agree: number;
  wilson95: [number, number] | null;
} {
  return {
    n: t.judged,
    agree: t.correct,
    wilson95: t.wilson ? [t.wilson.low, t.wilson.high] : null,
  };
}
