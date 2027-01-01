// Agenda items (lane B, migration 0024): what a meeting takes up and decides, read from the API
// platforms of the meetings index — Legistar EventItems (+ per-item votes), CivicClerk
// /v1/Meetings/{agendaId} (items, attachments, minutes motions with named votes) and eScribe agenda
// pages. scripts/agenda-items-load.mjs fetches politely and posts each raw response to the api,
// which stores it (R2 + source_snapshots) before it is shaped here into agenda_items,
// agenda_item_votes and agenda_item_attachments. Desk ruling odw-agenda-finance-tables-approved;
// research note odw-depth-meeting-topics (docs/research/meeting-topics on its branch).
//
// Only items a platform numbers or links to a matter are kept: headers, notices, bullets and
// signature lines are dropped (about 20% of raw rows in the research sample were not items).
// Item type and topic come from the platform's matter type plus keyword rules (`rules-v1`), never
// an LLM call; `topic_tag_source` records which tagger set the topic so a better one can replace
// it later, and it is not published.
import type { DropReason, PassedGate, SectionChange } from "./reshape-gate.js";
import {
  carryVerdict,
  currentVerdict,
  type CurrentVerdict,
  judgedHash,
  type JudgedItem,
  verdictFate,
  type VerdictFate,
  verdictHolds,
} from "./agenda-verdict-carry.js";
import { AI_CONFIDENCE, isAiEvidence, isAiReaderVersion, type AiEvidence } from "./ai-reader.js";
import { clientOpenSql } from "./client-refusals.js";
import { consentMotionsFor } from "./consent-motions.js";
import { storeUploadedSnapshot } from "./directory.js";
import { recordFlowRun } from "./flow-runs.js";
import { sameAgendaPdfSql } from "./website-move-log.js";
import { PLATFORM_REFUSAL_FLOW } from "./platform-refusal.js";
import { MAX_MEETING_RESPONSE_BYTES } from "./meeting-limits.js";
import type { MeetingPlatform } from "./meetings.js";
import { CIVICCLERK_VOTE_LISTS, normalizeVote } from "./vote-values.js";

// ── Vocabularies (code-owned; migration 0024 has no CHECKs) ─────────────────────────────────

/**
 * The meeting platforms whose agenda items we read. AgendaCenter serves each agenda as a PDF only:
 * the loader reads the PDF's text in the container (`@gap-map/core/agenda-pdf`, pdf.js) and posts
 * the items it found as an AgendaPdfPost; the api never reads a PDF.
 */
export const AGENDA_ITEM_PLATFORMS = [
  "legistar",
  "civicclerk",
  "escribe",
  "agendacenter",
] as const satisfies readonly MeetingPlatform[];
export type AgendaItemPlatform = (typeof AGENDA_ITEM_PLATFORMS)[number];

/** What an item does. */
export const AGENDA_ITEM_TYPES = [
  "procedural",
  "ceremonial",
  "zoning",
  "budget",
  "contract",
  "appointment",
  "ordinance",
  "resolution",
  "report",
  "other",
] as const;
export type AgendaItemType = (typeof AGENDA_ITEM_TYPES)[number];

/** What an item is about: 12 subject buckets plus other. */
export const AGENDA_ITEM_TOPICS = [
  "procedural",
  "ceremonial",
  "land_use_housing",
  "budget_finance",
  "public_safety",
  "transportation_infrastructure",
  "utilities_environment",
  "parks_library_culture",
  "health_human_services",
  "personnel_governance",
  "technology_admin",
  "economic_development",
  "other",
] as const;
export type AgendaItemTopic = (typeof AGENDA_ITEM_TOPICS)[number];

/** A recorded result. NULL in D1 = nothing recorded yet (agenda stage). */
export const AGENDA_ITEM_OUTCOMES = ["passed", "failed", "other"] as const;
export type AgendaItemOutcome = (typeof AGENDA_ITEM_OUTCOMES)[number];

export const AGENDA_VOTE_VALUES = ["yes", "no", "abstain", "absent", "recused", "other"] as const;
export type AgendaVoteValue = (typeof AGENDA_VOTE_VALUES)[number];

/** The rule tagger's name, stored with every tag it sets (item_type_source, topic_tag_source). */
export const AGENDA_TAGGER = "rules-v1";
/** item_type_source when the platform's own matter type decided the type. */
export const MATTER_TYPE_SOURCE = "matter_type";

/** What a posted response holds: a meeting's items, or one Legistar item's votes. */
export const AGENDA_RESPONSE_KINDS = ["items", "votes"] as const;
export type AgendaResponseKind = (typeof AGENDA_RESPONSE_KINDS)[number];

export const AGENDA_ITEMS_FLOW = "agenda_items_load";

/**
 * Why a stored item is marked superseded (migration 0025; rows are never deleted, readers skip
 * marked ones): `not_listed` — a later successful read of its meeting no longer lists it (a heading
 * a fixed parser now drops, or an item the platform removed); `empty_heading` — the backfill
 * (backfillAgendaItems) found a stored row that is an empty section heading by today's rules.
 */
export const AGENDA_SUPERSEDED_REASONS = ["not_listed", "empty_heading"] as const;
export type AgendaSupersededReason = (typeof AGENDA_SUPERSEDED_REASONS)[number];
/**
 * Which item a stored vote's roll call was taken on (migration 0026). Legistar's
 * /eventitems/{id}/votes can answer with another item's roll call (VoteEventItemId):
 * - direct: taken on the requested item (or the answer names no item);
 * - inherited: taken on another item of the same meeting, a shared consent vote. Live, as
 *   CivicClerk items inherit the motion of their consent section that covers them;
 * - misattributed: taken on an item not in that meeting's items. Kept as evidence, never deleted,
 *   and skipped by every reader (LIVE_VOTE_SQL).
 * NULL (CivicClerk votes, Legistar votes not yet re-shaped) reads as live.
 */
export const AGENDA_VOTE_ATTRIBUTIONS = ["direct", "inherited", "misattributed"] as const;
export type AgendaVoteAttribution = (typeof AGENDA_VOTE_ATTRIBUTIONS)[number];

/** SQL condition on an agenda_item_votes alias `v`: the vote is one readers count. */
export const LIVE_VOTE_SQL = "(v.attribution IS NULL OR v.attribution != 'misattributed')";

export const AGENDA_LOAD_OUTCOMES = [
  "loaded",
  "parse_failed",
  "fetch_failed",
  "no_agenda",
] as const;
export type AgendaLoadOutcome = (typeof AGENDA_LOAD_OUTCOMES)[number];

/** Most items kept from one meeting (a 1,000-row agenda is a parser or platform fault). */
export const MAX_AGENDA_ITEMS = 500;
/**
 * Most attachments kept per item. 1,293 stored items sat at exactly 40 and a
 * Legistar matter was seen with 61 (2026-12-14 re-check): 200 is a ceiling for a runaway answer,
 * not a number real matters reach.
 */
export const MAX_ITEM_ATTACHMENTS = 200;
/** Most votes kept per motion. */
export const MAX_MOTION_VOTES = 60;
/** Days after a meeting before a read counts as final for --pending (minutes are in by then). */
export const AGENDA_SETTLE_DAYS = 14;
/** GET /admin/agenda-items/meetings page size cap. */
export const MAX_AGENDA_MEETINGS_PAGE = 500;
/**
 * AgendaCenter: an agenda read before its meeting (it may still change) is asked for again after
 * this many days, not on every run.
 */
export const AGENDA_PDF_RECHECK_DAYS = 3;
/** GET /admin/agenda-items/rollcalls page size cap. */
export const MAX_ROLLCALLS_PAGE = 500;
/**
 * The roll-call pass (scripts/agenda-rollcalls.mjs): an item whose roll-call read failed (fetch or
 * parse) is offered again ROLLCALL_RETRY_DAYS after the last failure, and no more after
 * ROLLCALL_MAX_FAILURES failures (a removed item, a tenant that walls us: never hammered).
 */
export const ROLLCALL_RETRY_DAYS = 7;
export const ROLLCALL_MAX_FAILURES = 3;

const MAX_TITLE = 2000;
const MAX_TEXT = 500;

export function isAgendaItemPlatform(value: unknown): value is AgendaItemPlatform {
  return typeof value === "string" && (AGENDA_ITEM_PLATFORMS as readonly string[]).includes(value);
}

// ── URLs ────────────────────────────────────────────────────────────────────────────────────

const LEGISTAR_API = "https://webapi.legistar.com/v1";

/**
 * The URL that lists a meeting's items. `ref` is the platform's key for the meeting's agenda:
 * Legistar EventId and eScribe meeting id (both = meetings.vendor_event_id) or CivicClerk's
 * agendaId (from its event listing; not the event id).
 */
export function agendaItemsUrl(platform: AgendaItemPlatform, tenant: string, ref: string): string {
  switch (platform) {
    case "agendacenter":
      // The PDF's address carries the date as well as the id: read meetings.agenda_url.
      throw new Error("AgendaCenter items are read from the meeting's agenda_url");
    case "legistar":
      if (!/^\d{1,12}$/.test(ref)) throw new Error(`Legistar event id must be numeric: ${ref}`);
      return `${LEGISTAR_API}/${encodeURIComponent(tenant)}/events/${ref}/eventitems?Attachments=1`;
    case "civicclerk":
      if (!/^\d{1,12}$/.test(ref)) throw new Error(`CivicClerk agenda id must be numeric: ${ref}`);
      return `https://${tenant}.api.civicclerk.com/v1/Meetings/${ref}`;
    case "escribe":
      return `https://${tenant}.escribemeetings.com/Meeting.aspx?Id=${encodeURIComponent(ref)}&Agenda=Agenda&lang=English`;
  }
}

/** Legistar's per-item roll call. */
export function legistarVotesUrl(tenant: string, eventItemId: string): string {
  if (!/^\d{1,12}$/.test(eventItemId)) throw new Error(`bad Legistar event item id ${eventItemId}`);
  return `${LEGISTAR_API}/${encodeURIComponent(tenant)}/eventitems/${eventItemId}/votes`;
}

/**
 * Whether a posted items URL is this meeting's: the exact URL agendaItemsUrl builds for its
 * vendor_event_id (Legistar, eScribe), or the tenant's /v1/Meetings/{n} (CivicClerk, whose agendaId
 * the loader reads from the listing). One government's items never land on another's meeting.
 */
export function itemsUrlMatchesMeeting(
  platform: AgendaItemPlatform,
  tenant: string,
  vendorEventId: string,
  url: string,
  agendaUrl: string | null = null,
): boolean {
  // AgendaCenter: the agenda PDF the meetings index recorded for this meeting, and nothing else.
  if (platform === "agendacenter") return agendaUrl !== null && url === agendaUrl;
  if (platform === "civicclerk") {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    return (
      u.protocol === "https:" &&
      u.hostname.toLowerCase() === `${tenant}.api.civicclerk.com` &&
      /^\/v1\/Meetings\/\d{1,12}$/.test(u.pathname) &&
      u.search === ""
    );
  }
  try {
    return url === agendaItemsUrl(platform, tenant, vendorEventId);
  } catch {
    return false;
  }
}

// ── Parsed shapes ───────────────────────────────────────────────────────────────────────────

export interface ParsedAgendaVote {
  motionSeq: number;
  motion: string | null;
  personName: string;
  vote: AgendaVoteValue;
  voteRaw: string | null;
  /** Legistar: the VoteEventItemId the roll call was taken on (null when the answer names none). */
  sourceItemId?: string | null;
}

export interface ParsedAgendaAttachment {
  vendorAttachmentId: string;
  label: string | null;
  /** Null where the platform gives no lasting public link (CivicClerk). */
  url: string | null;
}

export interface ParsedAgendaItem {
  vendorItemId: string;
  itemNumber: string | null;
  sequence: number | null;
  section: string | null;
  title: string;
  matterId: string | null;
  matterFile: string | null;
  matterType: string | null;
  matterStatus: string | null;
  action: string | null;
  outcome: AgendaItemOutcome | null;
  outcomeRaw: string | null;
  votes: ParsedAgendaVote[];
  attachments: ParsedAgendaAttachment[];
}

export interface ParsedAgenda {
  items: ParsedAgendaItem[];
  /** Rows the platform listed that are not items (headers, notices, unnumbered text). */
  dropped: number;
  /** False when the response is not a layout the parser knows (an eScribe page with no items). */
  recognized: boolean;
  /**
   * Ids of rows the answer lists that are known not to be items (CivicClerk template headings and
   * placeholder rows): a stored row with one of these ids is marked superseded even when the
   * answer then lists no item at all (a placeholder-only agenda), which a read listing nothing
   * otherwise never does.
   */
  notItems?: string[];
  /** CivicClerk: why each row of the answer that is no item is none, by row id. */
  unlisted?: ReadonlyMap<string, DropReason>;
}

export class AgendaParseError extends Error {}

// ── AgendaCenter: the loader's reading of an agenda PDF ────────────────────────────────────

/**
 * Format tag of an AgendaPdfPost. The api never reads a PDF (pdf.js would add ~0.6 MB gzipped to
 * its bundle): scripts/agenda-items-load.mjs reads it in the container with
 * `@gap-map/core/agenda-pdf` and posts this JSON as the items answer, which is stored in R2 +
 * source_snapshots as the answer (raw PDFs are not stored in bulk: Desk ruling
 * odw-agendacenter-gate) and shaped like any other platform's.
 */
export const AGENDA_PDF_POST_FORMAT = "agendacenter-pdf-items/1";
/** Largest agenda PDF the loader reads (packets over it are recorded too_large, never read). */
export const MAX_AGENDA_PDF_BYTES = 20_000_000;
/** Items one post may carry: a real agenda's first pages hold far fewer. */
export const MAX_AGENDA_PDF_POST_ITEMS = 1000;
const MAX_PDF_ITEM_TITLE = 2000;
const MAX_PDF_ITEM_SECTION = 500;

/** One item as the PDF reading found it: only what a printed outline says. */
export interface AgendaPdfPostItem {
  /** The outline path ("3/b"), stable across re-reads of the same agenda. */
  id: string;
  number: string | null;
  section: string | null;
  title: string;
  // An AI reading (core/src/agenda-ai.ts, .claude/rules/ai-readers.md) also records where each
  // item was read and how sure the reader is; the rule reader leaves these out.
  /** PDF page the title was read from (1-based). */
  page?: number;
  /** Ids of the text lines the title was copied from (the lines the reader was shown). */
  lines?: number[];
  /** Those lines' text as the reader was shown them. */
  quote?: string;
  /** Evidence band (AI_CONFIDENCE in core/src/ai-reader.ts). */
  evidence?: AiEvidence;
  /** The band's prior; the hand check measures the real accuracy per band. */
  confidence?: number;
}

/** What an AI reading adds to an AgendaPdfPost: the call's usage and cost, and what it dropped. */
export interface AgendaPdfPostAi {
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  pages_left_out: number;
  rejected: Record<string, number | undefined>;
}

/** What the loader posts for one AgendaCenter agenda (body of kind "items"). */
export interface AgendaPdfPost {
  format: typeof AGENDA_PDF_POST_FORMAT;
  /** The parser that read it (AGENDA_PDF_PARSER_VERSION), so a later reading can be compared. */
  parser: string;
  /** The PDF read: its hash and size are the provenance of every item (the PDF is not stored). */
  pdf: { sha256: string; bytes: number; pages: number | null };
  items: AgendaPdfPostItem[];
  /** Outline rows read and left out (headings over unnumbered text, notices). */
  dropped: number;
  /** Why no items were read (no text layer, no numbered items, minutes): items is then empty. */
  error: string | null;
  /** Present on AI readings only (parser starts "ai:"). */
  ai?: AgendaPdfPostAi;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown, max: number): v is string | null =>
  v === null || (typeof v === "string" && v.length >= 1 && v.length <= max);

/**
 * Checks a posted AgendaPdfPost's shape and returns it. Throws AgendaInputError (a loader bug,
 * answered 400 before anything is stored) on anything else.
 */
export function checkAgendaPdfPost(body: string): AgendaPdfPost {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    throw new AgendaInputError("AgendaCenter answer is not JSON (post the loader's reading)");
  }
  const bad = (why: string): never => {
    throw new AgendaInputError(`AgendaCenter answer: ${why}`);
  };
  if (!isObj(v)) return bad("not an object");
  if (v.format !== AGENDA_PDF_POST_FORMAT) bad(`format must be ${AGENDA_PDF_POST_FORMAT}`);
  if (typeof v.parser !== "string" || v.parser.length === 0 || v.parser.length > 100)
    bad("parser is required");
  const pdf = v.pdf;
  if (
    !isObj(pdf) ||
    typeof pdf.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(pdf.sha256) ||
    !Number.isInteger(pdf.bytes) ||
    (pdf.bytes as number) < 1 ||
    (pdf.bytes as number) > MAX_AGENDA_PDF_BYTES ||
    !(pdf.pages === null || (Number.isInteger(pdf.pages) && (pdf.pages as number) >= 0))
  )
    bad("pdf must be {sha256, bytes, pages}");
  if (!Number.isInteger(v.dropped) || (v.dropped as number) < 0) bad("dropped must be ≥ 0");
  if (!optStr(v.error, 200)) bad("error must be a short string or null");
  if (!Array.isArray(v.items)) return bad("items must be a list");
  if (v.items.length > MAX_AGENDA_PDF_POST_ITEMS)
    bad(`more than ${MAX_AGENDA_PDF_POST_ITEMS} items`);
  if (v.error !== null && v.items.length > 0) bad("an answer with an error carries no items");
  const ids = new Set<string>();
  for (const it of v.items as Record<string, unknown>[]) {
    if (
      !isObj(it) ||
      typeof it.id !== "string" ||
      !/^\S{1,60}$/.test(it.id) ||
      !optStr(it.number, 60) ||
      !optStr(it.section, MAX_PDF_ITEM_SECTION) ||
      typeof it.title !== "string" ||
      it.title.trim().length === 0 ||
      it.title.length > MAX_PDF_ITEM_TITLE
    )
      bad("each item must be {id, number, section, title}");
    if (
      (it.page !== undefined && !(Number.isInteger(it.page) && (it.page as number) >= 1)) ||
      (it.lines !== undefined &&
        !(
          Array.isArray(it.lines) &&
          it.lines.length >= 1 &&
          it.lines.length <= 40 &&
          it.lines.every((l) => Number.isInteger(l) && (l as number) >= 0)
        )) ||
      (it.quote !== undefined &&
        !(typeof it.quote === "string" && it.quote.length >= 1 && it.quote.length <= 25_000)) ||
      (it.evidence !== undefined && !isAiEvidence(it.evidence)) ||
      (it.confidence !== undefined &&
        !(isAiEvidence(it.evidence) && it.confidence === AI_CONFIDENCE[it.evidence]))
    )
      bad("item page, lines, quote, evidence and confidence must be valid when present");
    if (ids.has(it.id as string)) bad(`item id ${String(it.id)} repeats`);
    ids.add(it.id as string);
  }
  const ai = v.ai;
  const aiReading = typeof v.parser === "string" && isAiReaderVersion(v.parser);
  if (ai !== undefined || aiReading) {
    const num = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;
    if (
      !aiReading ||
      !isObj(ai) ||
      !num(ai.input_tokens) ||
      !num(ai.output_tokens) ||
      !num(ai.cost_usd) ||
      !num(ai.pages_left_out) ||
      !isObj(ai.rejected)
    )
      bad("an AI reading (parser ai:...) carries ai {input_tokens, output_tokens, cost_usd, ...}");
  }
  // The framework's rule: every AI-read item says where it was read and how it was judged; a
  // rule reading carries none of it (so the two can never be confused).
  const provenance = ["page", "lines", "quote", "evidence", "confidence"] as const;
  for (const it of v.items as Record<string, unknown>[]) {
    const has = provenance.filter((k) => it[k] !== undefined).length;
    if (aiReading && has !== provenance.length)
      bad("every AI-read item carries page, lines, quote, evidence and confidence");
    if (!aiReading && has > 0) bad("only an AI reading (parser ai:...) carries item provenance");
  }
  return v as unknown as AgendaPdfPost;
}

/**
 * A stored AgendaPdfPost as a ParsedAgenda. A reading that found no items is an AgendaParseError
 * carrying the loader's reason (recorded parse_failed, never an empty agenda).
 */
export function agendaPdfPostToParsed(body: string): ParsedAgenda {
  const post = checkAgendaPdfPost(body);
  if (post.error !== null) throw new AgendaParseError(post.error);
  if (post.items.length === 0) throw new AgendaParseError("no numbered items");
  return {
    items: post.items.map((it, i) => ({
      vendorItemId: it.id,
      itemNumber: it.number,
      sequence: i + 1,
      section: it.section,
      title: it.title,
      matterId: null,
      matterFile: null,
      matterType: null,
      matterStatus: null,
      action: null,
      outcome: null,
      outcomeRaw: null,
      votes: [],
      attachments: [],
    })),
    dropped: post.dropped,
    recognized: true,
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  // Typographic entities CivicClerk titles carry ("Mayor&rsquo;s Report", "Reports &ndash; Board
  // Members", Wis. Stats. "&sect;19.85"): stored undecoded until 2026-12-02.
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  sbquo: "\u201a",
  bdquo: "\u201e",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  bull: "\u2022",
  middot: "\u00b7",
  sect: "\u00a7",
  para: "\u00b6",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  deg: "\u00b0",
  frac12: "\u00bd",
  frac14: "\u00bc",
  frac34: "\u00be",
  eacute: "\u00e9",
  ntilde: "\u00f1",
  shy: "",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Markup to one line of text; null when empty. */
export function plainText(v: unknown, max = MAX_TITLE): string | null {
  if (typeof v !== "string") return null;
  const t = decodeEntities(v.replace(/<[^>]*>/g, " "))
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > 0 ? t.slice(0, max) : null;
}

function str(v: unknown, max = MAX_TEXT): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return plainText(v, max);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AgendaParseError("response is not JSON");
  }
}

function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/**
 * Whether an agenda number is a real item number: "2.13", "E.1", "(a)", "10", "IV.", "b)". Not a
 * bullet ("•"), a time ("9:30 a.m. -"), a word or empty. Letters alone count only as an outline
 * mark (≤ 3 letters followed by "." or ")", or in parentheses).
 */
export function isItemNumber(n: string | null): boolean {
  if (!n) return false;
  const t = n.trim();
  if (t.length === 0 || t.length > 24 || /[\s:]/.test(t)) return false;
  // Parts are joined by ".", "-" or ".-" (Coral Gables FL on Legistar: "E.-1.").
  if (!/^\(?[A-Za-z0-9]+(?:(?:\.-|[.-])[A-Za-z0-9]+)*[.)]?$/.test(t)) return false;
  if (/\d/.test(t)) return true;
  // Outline marks run together, capitals then lower case (Glencoe IL on Legistar: "VIII.h.",
  // "II.a."): a capital letter or two, or a roman numeral, over a lower-case letter or roman
  // numeral. "a.m.", "P.M." and "U.S." are not (one case throughout).
  const marks = /^([A-Z]{1,4})(?:\.-?|-)([a-z]{1,4})[.)]?$/.exec(t);
  if (
    marks &&
    !ABBREVIATION_RE.test(t) &&
    (marks[1]!.length <= 2 || ROMAN_RE.test(marks[1]!)) &&
    (marks[2]!.length === 1 || ROMAN_RE.test(marks[2]!))
  )
    return true;
  // Bare capital letters: Dallas numbers its items "M", "AA".
  if (/^[A-Z]{1,2}$/.test(t)) return true;
  // Roman numerals past three letters: Ledyard CT's "VIII." (bare in capitals, else marked).
  if (ROMAN_RE.test(t.replace(/^\(|[.)]$/g, "")) && (/^[IVX]+$/.test(t) || /[.)]$/.test(t)))
    return true;
  return /^\(?[A-Za-z]{1,3}[.)]$|^\([A-Za-z]{1,3}\)$/.test(t);
}

/** Abbreviations written like outline marks, in any case: "A.m.", "P.m.", "E.g.", "I.e.", "U.s.". */
const ABBREVIATION_RE = /^(?:a\.m|p\.m|e\.g|i\.e|u\.s|n\.b|c\.f)\.?$/i;

/** A roman numeral from 1 to 39, all capitals or all lower case ("VIII", "xiv"). */
const ROMAN_RE = /^(?:X{0,3}(?:IX|IV|V?I{0,3})|x{0,3}(?:ix|iv|v?i{0,3}))$/;

/**
 * A Legistar `EventItemAgendaNumber` read as the item's number. Two printings hid real numbers
 * (accuracy re-check 2026-12-21): a consent asterisk before or after the number (Galveston Co TX
 * "*24.", "ALL ITEMS MARKED WITH A SINGLE ASTERISK (*) ARE PART OF THE CONSENT AGENDA"; "8.*",
 * "16.1*"), and spaces between the parts ("28 - A", "5. A."). The asterisk marks consent, not the
 * number, so it is dropped; the spaces are closed up. Only when the result is an item number and
 * every part is short (digits, one letter or a roman numeral): "SEC. 1.", "No. 5" and "AM - 1" stay
 * as they were (a word's abbreviation is no outline mark).
 * Anything else is returned trimmed, as before.
 */
export function legistarItemNumber(raw: unknown): string | null {
  const n = str(raw, 40);
  if (n === null) return null;
  const unstarred = n.replace(/^\*(?=[A-Za-z0-9(])|(?<=[A-Za-z0-9.)])\*$/, "");
  const parts = unstarred.split(/\s*(?:\.-|[.-])\s*/).filter((p) => p !== "");
  const closed = unstarred.replace(/\s*(\.-|[.-])\s*/g, "$1").replace(/\s+$/, "");
  const shortParts = parts.every(
    (p) => /^\(?\d{1,4}[A-Za-z]?\)?$/.test(p) || /^[A-Za-z]\)?$/.test(p) || ROMAN_RE.test(p),
  );
  for (const candidate of [unstarred, closed])
    if (candidate !== n && isItemNumber(candidate) && shortParts) return candidate;
  return n;
}

/**
 * An empty section heading's title: ALL CAPS, short, no digits ("PUBLIC SAFETY SERVICES",
 * "ADJOURNMENT"). A capitalised item that names a number ("ORDINANCE NO. 5 AMENDING ZONING") is
 * not one.
 */
export function looksLikeHeading(title: string | null): boolean {
  return (
    title !== null &&
    title.length <= 60 &&
    /[A-Z]/.test(title) &&
    !/[a-z]/.test(title) &&
    !/\d/.test(title)
  );
}

/**
 * A section's name, as agendas print the headings items sit under: "Report of Committees", "Old
 * Business", "Action Items", "Presentations", "Public Hearings". An act ("Call to Order",
 * "Adjourn", "Report of the City Manager") is not one.
 */
const SECTION_NAME_RE =
  /^(reports? (of|from|to) (the )?(standing )?(committees?|boards?( and commissions)?|commissions?)|(old|new|unfinished|other|general|regular) business|(action|informational|information|discussion|special|consent|business) items|consent (agenda|calendar)|presentations?|proclamations?( and (presentations|recognitions))?|public hearings?|communications|announcements|committee reports?|correspondence)[.:]?$/i;

/** A heading that goes on from a page above: "RESOLUTIONS CONTINUED", "CONSENT AGENDA (CONT'D)". */
const CONTINUED_HEADING_RE = /\b(continued|cont'?d|cont\.)\W*$/i;

/**
 * Whether a title names a group of items ("Action Items", "ACTION ITEMS:", "Consent Agenda"): a
 * heading, never an item, even in an agenda with no other sections (Dane Co WI on Legistar: "D.
 * Action Items" with nothing under it; Appleton WI: "6. Action Items" over un-numbered matters).
 */
export function looksLikeItemGroup(title: string | null): boolean {
  if (title === null) return false;
  const t = title.trim();
  return (
    /^(action|informational|information|discussion|business|consent) items[.:]?$/i.test(t) ||
    /^consent (agenda|calendar)[.:]?$/i.test(t) ||
    // Dane Co WI: "E. Items Requiring Committee Action", printed with nothing under it.
    /^items (requiring|needing|for) (\w+ )?action[.:]?$/i.test(t)
  );
}

/**
 * A heading row whose title runs on past a line break into an explanation (St Paul MN: "CONSENT
 * AGENDA\r\nItems listed under the Consent Agenda will be enacted by one motion ..."; Oklahoma Co
 * OK: "Consent Agenda\r\nItems on the consent agenda are routine ..."): its first line, when that
 * line names a section. Null for a one-line title, or one whose first line is anything else:
 * notices print the same way ("MISSION STATEMENT\r\nThe City ...", "NOTICE TO PERSONS WITH A
 * DISABILITY\r\n...", 157 stored answers checked 2026-12-03), and so do acts ("APPROVAL OF THE
 * CONSENT CALENDAR\r\nPUBLIC COMMENT ON ...").
 */
function sectionFirstLine(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const lines = v.split(/\r\n|\r|\n|<br\s*\/?>/i).map((l) => plainText(l));
  const first = lines.find((l) => l !== null) ?? null;
  if (first === null || lines.indexOf(first) === lines.length - 1) return null;
  const rest = lines
    .slice(lines.indexOf(first) + 1)
    .filter((l) => l !== null)
    .join(" ");
  // The rest must read as an explanation (a sentence), not as the item itself ("Public
  // Hearing\r\nOrdinance 2026-14 rezoning 123 Main St" is one numbered item, kept whole).
  if (!/[.!?](\s|$)|\b(will|shall|may|are|is|have been|must)\b/i.test(rest)) return null;
  if (ACT_RE.test(first) || NOTICE_LINE_RE.test(first)) return null;
  const named =
    SECTION_NAME_RE.test(first) ||
    looksLikeItemGroup(first) ||
    // Words before the name only in capitals: "LEGISLATIVE HEARING CONSENT AGENDA".
    /^(consent (agenda|calendar)|ordinances|resolutions|public hearings?)[.:]?$/i.test(first) ||
    (!/[a-z]/.test(first) &&
      /^([A-Z&/,' -]{1,40} )?(CONSENT (AGENDA|CALENDAR)|ORDINANCES|RESOLUTIONS|PUBLIC HEARINGS?)[.:]?$/.test(
        first,
      ));
  return named ? first.slice(0, MAX_TEXT) : null;
}

/** A notice's or instruction's first line: "NOTICE OF PUBLIC HEARINGS", "Speaker sign-up for ...". */
const NOTICE_LINE_RE =
  /\b(notice|note|sign[- ]?up|speakers?|instructions?|information|how to|participat\w*|comments? on)\b/i;

/**
 * A row printed with no number, or only a dash where the number would be (Castle Rock CO: "-",
 * "TOWN MANAGER'S REPORT"): the heading pass reads both alike. A bullet ("•") or a time stays a
 * list line.
 */
function unnumbered(n: string | null): boolean {
  return n === null || /^[-\u2013\u2014]$/.test(n.trim()) || SECTION_MARK_RE.test(n.trim());
}

/** A section's own mark, never an item's number: "SEC. 7." (Clark Co NV). */
const SECTION_MARK_RE = /^sec(tion)?\.?\s*\d{1,2}\.?$/i;

/** An empty row of a sectioned agenda that is a heading: ALL CAPS (looksLikeHeading) or a section's name. */
function looksLikeEmptySection(title: string | null): boolean {
  return looksLikeHeading(title) || (title !== null && SECTION_NAME_RE.test(title.trim()));
}

/** "2." → "2", "(a)" → "a", "E.1" → "E.1": the stem children's numbers start with. */
function numberStem(n: string): string {
  return n
    .trim()
    .replace(/^\(/, "")
    .replace(/[.)]+$/, "");
}

/**
 * Whether `child` is numbered under `stem` (both lower case): "2" over "2.1", "e" over "e-3", and
 * a heading of letters over the same letters with digits run on (Baldwin Co AL: "ES" over "ES1",
 * "BA" over "BA1"; letters over letters, "A" over "AA", is not one: Dallas numbers items so).
 */
function numberedUnder(stem: string, child: string): boolean {
  if (child.length <= stem.length || !child.startsWith(stem)) return false;
  const rest = child.slice(stem.length);
  // Letters over letters run on with digits (Baldwin Co AL "ES" / "ES1"); digits over digits run
  // on with a letter or two ("3" over "3A", "3B": Pflugerville TX "2. Regular Agenda" over "2A.").
  return (
    /^[.-]/.test(rest) ||
    (/^[a-z]+$/.test(stem) && /^\d+$/.test(rest)) ||
    (/^\d+$/.test(stem) && /^[a-z]{1,2}$/.test(rest))
  );
}

/** A consent heading: "CONSENT", "CONSENT AGENDA", "Consent Calendar:". */
const CONSENT_HEADING_RE = /^\W*consent\b(?!.*\bcontinued\b)/i;

/** A section row numbered with a word (Fort Lauderdale FL: "PRES", "OSR", "OFR"), not a mark. */
const WORD_NUMBER_RE = /^[A-Za-z]{3,8}$/;

/**
 * Splits rows into section headers and items by their numbers: a numbered row with no matter whose
 * stem prefixes another row's number ("2." over "2.1", "E." over "E.1", "10" over "10.2") is a
 * header; each item's section is the header with the longest matching stem. A row numbered with a
 * bare word and no matter heads the rows numbered under it ("PRES" over "PRES-1"; the word alone
 * is no item number). Where several headers share the stem, the item's is the nearest one printed
 * above it (`orderOf`): City of Orange CA prints a closed session and a regular session in one
 * event, both numbered "1." to "5."; Ann Arbor MI prints "DC Unfinished Business - Council:" and
 * "DC New Business - Council:"; Brazoria Co TX prints its consent departments as "H. Engineer"
 * under "H. CONSENT". With none above, or no order, the first in the answer, as before.
 */
function sectionsByNumber<T extends { itemNumber: string | null; matterId: string | null }>(
  rows: T[],
  titleOf: (r: T) => string,
  /** Rows that record a decision: never taken for an empty section heading. */
  decided: (r: T) => boolean = () => false,
  opts: {
    /** A row's place in the printed agenda, or null when it has none (the minutes' rows). */
    orderOf?: (r: T) => number | null;
    /** Read word-numbered rows as headings (Legistar). */
    wordHeads?: boolean;
    /** Rows with files of their own (eScribe): never taken for an empty section heading. */
    filed?: (r: T) => boolean;
  } = {},
): {
  headers: Set<T>;
  sectionOf: (r: T) => string | null;
  headerOf: (r: T) => T | null;
  /** The word-numbered rows taken for headings ("PRES"). */
  wordHeaders: Set<T>;
  /** Headers whose only rows are letter-suffixed ("3." over "3A."): no proof of sections. */
  suffixOnly: Set<T>;
} {
  const stems = rows.map((r) => (isItemNumber(r.itemNumber) ? numberStem(r.itemNumber!) : null));
  const wordHeaders = new Set<T>();
  const headers = new Set<T>();
  const suffixOnly = new Set<T>();
  const headerStems: [string, string, T][] = [];
  const orderOf = opts.orderOf ?? (() => null);
  rows.forEach((r, i) => {
    const word = r.itemNumber?.trim() ?? "";
    if (!opts.wordHeads || r.matterId || stems[i] || !WORD_NUMBER_RE.test(word)) return;
    // Only a heading's own shape, never a motion ("MOTN", "Motion to approve ...") or a row that
    // records a vote.
    if (decided(r) || !looksLikeRowHeading(titleOf(r))) return;
    const lower = word.toLowerCase();
    const under = (s: string | null) =>
      s !== null && s.toLowerCase().startsWith(lower) && /^[.-]\d/.test(s.slice(lower.length));
    if (stems.some(under)) {
      headers.add(r);
      wordHeaders.add(r);
      headerStems.push([lower, titleOf(r), r]);
    }
  });
  rows.forEach((r, i) => {
    const stem = stems[i];
    if (!stem || r.matterId) return;
    const lower = stem.toLowerCase();
    // Letter-suffixed rows ("3A.") are headed by a digit row ("3.") only when that row reads as a
    // heading: no recorded result (its vote is its own), a heading's shape, not an act ("2. Roll
    // Call"; approving the minutes still heads the minutes). Such a header says nothing about the
    // agenda being laid out in sections (suffixOnly), so it does not turn every ALL-CAPS act into
    // an empty section.
    const title = headingText(titleOf(r));
    const asHeading =
      !decided(r) &&
      looksLikeRowHeading(titleOf(r)) &&
      !(ACT_RE.test(title) && !MINUTES_HEADING_RE.test(title));
    let dotted = false;
    let suffixed = false;
    stems.forEach((s, j) => {
      if (j === i || s === null) return;
      const child = s.toLowerCase();
      if (!numberedUnder(lower, child)) return;
      if (/^\d+$/.test(lower) && /^[a-z]{1,2}$/.test(child.slice(lower.length))) suffixed = true;
      else dotted = true;
    });
    if (dotted || (suffixed && asHeading)) {
      headers.add(r);
      headerStems.push([lower, titleOf(r), r]);
      if (!dotted) suffixOnly.add(r);
    } else if (suffixed && decided(r) && looksLikeItemGroup(title)) {
      // The consent block's vote is recorded on its heading (Fort Bragg CA: "5. CONSENT
      // CALENDAR", adopted, over "5A".."5I"): it heads them and stays an item with its result.
      headerStems.push([lower, titleOf(r), r]);
    }
  });
  // An agenda laid out in sections also prints empty ones ("4. PUBLIC SAFETY SERVICES" with no
  // items under it this time): a top-level number with no matter and a heading-like title is one.
  if (headers.size > suffixOnly.size) {
    rows.forEach((r, i) => {
      const stem = stems[i];
      const title = titleOf(r);
      if (
        stem &&
        !r.matterId &&
        !/[.-]/.test(stem) &&
        !decided(r) &&
        !opts.filed?.(r) &&
        looksLikeEmptySection(title)
      ) {
        headers.add(r);
      }
    });
  }
  const keyOf = new Map(headerStems.map((h) => [h[2], h[0]] as const));
  /** Whether a row numbered at its level, not under `key`, is printed between two places. */
  const foreignBetween = (key: string, from: number, to: number) =>
    rows.some((x, j) => {
      const xAt = orderOf(x);
      if (xAt === null || xAt <= from || xAt >= to) return false;
      const st = stems[j]?.toLowerCase() ?? keyOf.get(x) ?? null;
      return st !== null && st !== key && !numberedUnder(key, st);
    });
  /** The headings numbered `key` printed above `at`, nearest first, back to the first one with
   * another number of its level printed between (one run of the number). */
  const runAbove = (key: string, at: number): T[] => {
    const above = headerStems
      .map(([k, , x]): [number | null, T] => [k === key ? orderOf(x) : null, x])
      .filter((e): e is [number, T] => e[0] !== null && e[0] < at)
      .sort((a, b) => b[0] - a[0]);
    const out: T[] = [];
    let below = at;
    for (const [xAt, x] of above) {
      if (foreignBetween(key, xAt, below)) break;
      out.push(x);
      below = xAt;
    }
    return out;
  };
  const headerOf = (r: T): T | null => {
    const i = rows.indexOf(r);
    const stem = stems[i]?.toLowerCase();
    if (!stem) return null;
    let best: [string, string, T] | null = null;
    for (const h of headerStems) {
      if (numberedUnder(h[0], stem) && (!best || h[0].length > best[0].length)) best = h;
    }
    if (!best) return null;
    const at = orderOf(r);
    if (at === null) return best[2];
    // Of the headers that share the stem, the nearest one printed above the row. A heading
    // repeated after a page break ("CA CONSENT AGENDA CONTINUED") or a row that records the
    // block's vote ("H. Approve consent agenda", passed) goes on with the one above it in the
    // same run of the number; with none (North Richland Hills TX: a regular meeting's "B.
    // CONSIDER APPROVAL OF CONSENT AGENDA ITEMS", passed, after a work session's "B. FUTURE
    // AGENDA ITEMS"), it stands.
    const goesOn = (x: T) => decided(x) || CONTINUED_HEADING_RE.test(titleOf(x).trim());
    let nearest: T | null = null;
    let nearestAt = -Infinity;
    for (const h of headerStems) {
      const hAt = h[0] === best[0] ? orderOf(h[2]) : null;
      if (hAt !== null && hAt <= at && hAt > nearestAt) {
        nearest = h[2];
        nearestAt = hAt;
      }
    }
    if (!nearest) return best[2];
    if (!goesOn(nearest)) return nearest;
    return runAbove(best[0], nearestAt).find((x) => !goesOn(x)) ?? nearest;
  };
  // A subheading printed under a consent heading with its number ("H. CONSENT", then "H.
  // Engineer" over H.19, Brazoria Co TX) keeps the consent heading in the section: the items
  // still pass in one vote. Only within one run of the number: an earlier session's "3. CONSENT
  // CALENDAR", with "4." and "1." printed between, is not a later "3."'s parent.
  const consentParent = (h: T): T | null => {
    const key = keyOf.get(h);
    const hAt = orderOf(h);
    if (key === undefined || hAt === null || CONSENT_HEADING_RE.test(titleOf(h))) return null;
    return (
      runAbove(key, hAt)
        .filter((x) => !decided(x))
        .find((x) => CONSENT_HEADING_RE.test(titleOf(x))) ?? null
    );
  };
  const sectionOf = (r: T): string | null => {
    const h = headerOf(r);
    if (!h) return null;
    const parent = consentParent(h);
    const name = parent ? `${titleOf(parent).trim()} — ${titleOf(h).trim()}` : titleOf(h);
    return name.slice(0, MAX_TEXT);
  };
  return { headers, sectionOf, headerOf, wordHeaders, suffixOnly };
}

/**
 * An act of the meeting, not a heading over items: "Adopt Agenda", "Approval of Minutes", "Call
 * to Order", "Roll Call", "Adjourn". Vicksburg MS numbers "4. Adopt Agenda" and then letters the
 * items of the sections after it ("A." under "Routine Agenda:"): the act heads none of them.
 */
const ACT_RE =
  /^(adopt|approv|accept|amend|call(ing)? (to|the meeting to) order|call meeting to order|roll call|invocation|pledge|prayer|moment of silence|adjourn|recess|reconvene|welcome|opening|closing|motion|vote|consider(ation)? (of )?(the )?(agenda|minutes)|(lunch|dinner)( break)?$|break$)/i;

/**
 * The kind of each numbered row's number, read in agenda order: "digit", "letter" or "roman". A
 * number is roman only in an agenda that prints "II" (in the same case), and a single "I", "V" or
 * "X" right after the letter before it ("H." then "I.") stays a letter.
 */
function numberKinds<T extends { itemNumber: string | null }>(
  numbered: T[],
): Map<T, "digit" | "letter" | "roman"> {
  const stems = numbered.map((r) => numberStem(r.itemNumber!));
  const upper = stems.includes("II");
  const lower = stems.includes("ii");
  const kinds = new Map<T, "digit" | "letter" | "roman">();
  let lastLetter: string | null = null;
  numbered.forEach((r, i) => {
    const st = stems[i]!;
    if (/^\d/.test(st)) return kinds.set(r, "digit");
    const roman =
      ROMAN_RE.test(st) &&
      ((upper && /^[IVX]+$/.test(st)) || (lower && /^[ivx]+$/.test(st))) &&
      !(
        st.length === 1 &&
        lastLetter !== null &&
        st.charCodeAt(0) === lastLetter.charCodeAt(lastLetter.length - 1) + 1
      );
    if (roman) return kinds.set(r, "roman");
    lastLetter = st;
    return kinds.set(r, "letter");
  });
  return kinds;
}

/**
 * Sections whose items restart their numbering (Dane Co WI on Legistar: "G. Reports to Committee"
 * then "1.", "2."; Ledyard CT: "VIII. OLD BUSINESS" then "1."), read in agenda order: a numbered
 * row with no matter, no recorded result and a heading's title (not an act: "4. Adopt Agenda")
 * whose next numbered row is "1" / "a" / "i" of another kind (digits, letters, roman numerals) is
 * a section, and the rows of that other kind up to the next row of its own kind are its items.
 */
function restartSections<T extends { itemNumber: string | null; matterId: string | null }>(
  rows: T[],
  sequenceOf: (r: T) => unknown,
  titleOf: (r: T) => string = () => "",
  decided: (r: T) => boolean = () => false,
): { headers: Set<T>; parent: Map<T, T>; continued: boolean; decidedHeads: Set<T> } {
  const seq = (r: T) => {
    const v = sequenceOf(r);
    return typeof v === "number" && Number.isFinite(v) ? v : Number.MAX_SAFE_INTEGER;
  };
  // The minutes' rows (no sequence, in an agenda whose rows have one) repeat the agenda's numbers
  // after its last heading: they sit under nothing (review: "B" again under "XII.").
  const sequenced = rows.some((r) => seq(r) !== Number.MAX_SAFE_INTEGER);
  const numbered = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => isItemNumber(r.itemNumber))
    .filter(({ r }) => !sequenced || seq(r) !== Number.MAX_SAFE_INTEGER)
    .sort((a, b) => seq(a.r) - seq(b.r) || a.i - b.i)
    .map(({ r }) => r);
  const kinds = numberKinds(numbered);
  // Every row of the agenda in its order (numbered or not), as `numbered` reads them.
  const inOrder = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !sequenced || seq(r) !== Number.MAX_SAFE_INTEGER)
    .sort((a, b) => seq(a.r) - seq(b.r) || a.i - b.i)
    .map(({ r }) => r);
  // Where each kind is first printed: a heading whose items keep running numbers must be of a
  // kind printed before theirs ("C." over "1."), never one nested under them ("7. REPORTS", "A.
  // MAYOR", "B. COUNCIL", "8." is not B's).
  // Kinds by case too: sub-letters ("a.", "b.") printed under digits are not the top-level "A.".
  const kindCase = (r: T) =>
    `${kinds.get(r)!}:${/[a-z]/.test(numberStem(r.itemNumber!)) ? "lower" : "upper"}`;
  const firstOf = new Map<string, number>();
  numbered.forEach((r, i) => {
    if (!firstOf.has(kindCase(r))) firstOf.set(kindCase(r), i);
  });
  const kind = (r: T) => kinds.get(r)!;
  const headers = new Set<T>();
  const parent = new Map<T, T>();
  let continued = false;
  // A group row that records the block's motion (Sitka AK: "IX. CONSENT AGENDA", passed, over
  // "A"): its items sit under it, and it stays an item with its result, its number unprefixed.
  const decidedHeads = new Set<T>();
  // A break the meeting takes ("C. LUNCH", "RECESS") sits inside a section: it ends none (Hernando
  // Co FL: petitions 6-14 after "C. LUNCH" are still B's).
  const isBreak = (r: T) => !r.matterId && isBreakTitle(titleOf(r));
  for (let i = 0; i < numbered.length - 1; i++) {
    const head = numbered[i]!;
    const next = numbered[i + 1]!;
    if (head.matterId || kind(head) === kind(next) || isBreak(head)) continue;
    const title = titleOf(head).trim();
    // Items under the heading either restart their numbers ("1", "a", "i") or keep the agenda's
    // running ones (West Allis: "D." over "2."; Sitka AK: "XI. UNFINISHED BUSINESS:" over "B"),
    // then the first of them must be a matter: a numbered heading over a bare number is no proof.
    const restarts = /^(1|a|i)$/i.test(numberStem(next.itemNumber!));
    // A decided row heads nothing (its result is its own), unless it names a group of items, or
    // the rows after it restart their numbers in another kind and its own numbering resumes
    // after them: Kane Co IL's "6. Executive Session" (passed) over "A.", "B.", then "7.". It
    // stays an item with its result (decidedHeads). With nothing of its kind after the run, the
    // run is no proof (Vicksburg MS letters its later sections' items under unnumbered headings).
    // The run must start right after the row, in agenda order (page breaks and blank rows
    // aside): an unnumbered heading in between ("5. Closed Session", passed, then "CONSENT
    // AGENDA" over "A.") is the run's heading, not the decided row.
    const resumes = () =>
      numbered.slice(i + 2).some((r) => kindCase(r) === kindCase(head) && !isBreak(r));
    const adjacent = () => {
      const from = inOrder.indexOf(head);
      const to = inOrder.indexOf(next);
      return (
        from >= 0 &&
        to > from &&
        inOrder.slice(from + 1, to).every((r) => /^(page break)?$/i.test(titleOf(r).trim()))
      );
    };
    if (decided(head) && !looksLikeItemGroup(title) && !(restarts && resumes() && adjacent()))
      continue;
    // Approving the minutes heads the minutes it approves (West Allis WI: "C. APPROVAL OF
    // MINUTES" over "1. July 2, 2026 AARB Minutes."); other acts head nothing.
    const named = headingText(title);
    // An opening act heads the rows printed right under it when they restart in another kind
    // and its own numbering resumes after them (Deltona FL: "3. INVOCATION AND PLEDGE TO THE
    // FLAG:" over "A.", then "4."; Rutherford Co NC: "I. Call To Order" over "A. Pledge of
    // Allegiance" ... "D. Agenda Approval", then "II."). The rows stay items. Vicksburg MS's
    // "4. Adopt Agenda", with "Routine Agenda:" printed before its "A.", heads nothing.
    // The rows under it must be acts too (the pledge, approving the agenda; Deltona's
    // invocation): Sonoma Co CA's "I. 9:00 A.M. CALL TO ORDER" heads no "1. Proclamation".
    const firstChild = headingText(titleOf(next).trim());
    const opening =
      OPENING_ACT_RE.test(named) &&
      (OPENING_ACT_RE.test(firstChild) ||
        ACT_RE.test(firstChild) ||
        /^agenda (approval|adoption)\b/i.test(firstChild)) &&
      !decided(head) &&
      restarts &&
      adjacent() &&
      resumes();
    // Approving something else heads the file it approves in the same way (Waukesha WI: "5.
    // Approval of Payments" right over "A.", a matter, then "6.").
    const overFile =
      /^(approv|accept|adopt)/i.test(named) &&
      !OWN_ACT_RE.test(named) &&
      !decided(head) &&
      restarts &&
      next.matterId !== null &&
      adjacent() &&
      resumes();
    const act = ACT_RE.test(named) && !MINUTES_HEADING_RE.test(named) && !opening && !overFile;
    if (act || (title !== "" && !looksLikeRowHeading(title))) continue;
    // A run that numbers itself from 1 under its own letters is proof too, matter or not (Contra
    // Costa: "6. PRESENTATIONS" over "PR.1", "PR.2", proclamations with no matter); "PR.3" first,
    // or a bare "2.", is not. Nor under an opening act a heading's name only starts with (Contra
    // Costa's special meeting: "2. Convene and Call To Order" over "D.1 Public Comment").
    const ownRun =
      /^[A-Za-z]{1,3}[.-]?0*1$/.test(numberStem(next.itemNumber!)) &&
      !/\b(convene|call(ed)? to order)\b/i.test(named);
    if (!restarts && !next.matterId && !ownRun) continue;
    // An empty row is no proof either (Legistar prints blank rows).
    if (!restarts && (title === "" || firstOf.get(kindCase(head))! > firstOf.get(kindCase(next))!))
      continue;
    if (!restarts) continued = true;
    if (decided(head)) decidedHeads.add(head);
    else headers.add(head);
    // Only rows of the first child's kind: under "VII." the letters, not the digits under them
    // ("A.", "1.", "2.", "B.", "1." is VII.A, A's 1, 2, VII.B, ...; never VII.1 twice).
    // Nor past a row of a kind printed above the head ("VIII." after "A. ROAD PROJECTS" ends it).
    const aboveCase = new Set(numbered.slice(0, i).map(kindCase));
    if (restarts) {
      // Up to the next row of the head's own kind and case: a sub-letter ("a." under "1.") is
      // passed over, not taken for "B."'s sibling.
      for (let j = i + 1; j < numbered.length; j++) {
        if (isBreak(numbered[j]!)) continue;
        if (kindCase(numbered[j]!) === kindCase(head)) break;
        const k = kind(numbered[j]!);
        if (k !== kind(next) && aboveCase.has(kindCase(numbered[j]!))) break;
        if (k === kind(next)) parent.set(numbered[j]!, head);
      }
    } else {
      // Running numbers: the head's run ends at a row of its own kind and case ("C." after "B.")
      // or of any kind and case printed above it; parts first printed under it ("a. Public
      // hearing on X" under "1.") are passed over.
      for (let j = i + 1; j < numbered.length; j++) {
        const row = numbered[j]!;
        const kc = kindCase(row);
        if (kc === kindCase(next)) parent.set(row, head);
        else if (isBreak(row)) continue;
        else if (kc === kindCase(head) || aboveCase.has(kc)) break;
      }
    }
  }
  if (headers.size === 0 && parent.size === 0)
    for (const [row, head] of sameKindRuns(numbered)) {
      parent.set(row, head);
      headers.add(head);
    }
  return { headers, parent, continued, decidedHeads };

  /**
   * Sections and items both numbered 1, 2, 3 (Sandy UT: "2. Program Year Updates" over "1.", "2.",
   * then "3. Regular Business" over "1."). Read only when the whole agenda fits: the rows with no
   * matter count 1, 2, 3, ... to the end, every matter counts on from a "1." right after one of
   * them, and that happens twice or more.
   */
  function sameKindRuns(all: T[]): Map<T, T> {
    const out = new Map<T, T>();
    let head: T | null = null;
    let heads = 0;
    let child = 0;
    let runs = 0;
    for (const r of all) {
      const st = numberStem(r.itemNumber!);
      if (!/^\d{1,2}$/.test(st)) return new Map<T, T>();
      if (!r.matterId) {
        if (Number(st) !== ++heads) return new Map<T, T>();
        head = r;
        child = 0;
        continue;
      }
      if (head === null || decided(head) || isCeremony(titleOf(head))) return new Map<T, T>();
      if (Number(st) !== ++child) return new Map<T, T>();
      if (child === 1) runs++;
      out.set(r, head);
    }
    return runs >= 2 ? out : new Map<T, T>();
  }
}

/**
 * A row between items that notes what happens, not a label over them: "Close Public Hearing",
 * "Open Public Hearing", "ITEM #13 MOVED FROM REGULAR CALENDAR TO CONSENT CALENDAR BY ADDENDUM".
 */
const NOTE_LABEL_RE =
  /^(open|opens|close|closes|closed|reopen|continue[sd]?|items?\s*(#|nos?\.?)?\s*\d)\b|\baddendum\b|\badded\b|\bmoved\b/i;

/**
 * A slot for speakers: "PUBLIC COMMENTS ON AGENDA ITEMS (...)", "Comments by the General Public",
 * "CITIZENS TO BE HEARD", "OPEN FORUM", "COUNCIL COMMENTS". Agendas print other business right after
 * it with no heading of its own (McKinney TX: "Election of Officers"; El Dorado Co CA: hearings
 * after "OPEN FORUM"), so it heads only what is said there (isSpeakerItem). A name that joins it to
 * something else ("PUBLIC COMMENTS AND PUBLIC HEARINGS", "COUNCILMEMBER REPORTS AND COMMENTS"), an
 * officer's comments ("COMMENTS BY THE COUNTY EXECUTIVE") and a mention of comment in another
 * heading ("PUBLIC HEARINGS (Public Comment)") are sections like any other. "Changes to Consent
 * Agenda", printed the same way over the first item (Seminole Co FL), is such a step too.
 */
const SPEAKER_SLOT_RE = new RegExp(
  "^(?:[ivx]+\\.\\s+)?(?:" +
    "(?:(?:general|open|oral|written|scheduled|unscheduled|additional|initial|final|first|second|opening|closing|non-?agenda)\\s+)*" +
    "(?:public|applicants?['\\u2019]?s?|citizens?['\u2019]?s?['\u2019]?|audience|residents?['\u2019]?|(?:city\\s+|town\\s+|county\\s+)?council(?:\\s?members?)?['\u2019]?|board(?:\\s?members?)?['\u2019]?|commission(?:ers?)?['\u2019]?)\\s+" +
    "(?:comments?|forum|input|participation|testimony|appearances)(?:\\s+(?:period|session|time))?" +
    "|(?:general\\s+)?comments\\s+(?:by|from)\\s+(?:the\\s+)?(?:general\\s+)?(?:public|citizens|audience|residents|council(?:\\s?members)?|board(?:\\s?members)?)" +
    "|(?:oral|public|citizens?)\\s+communications|public\\s+speakers|call\\s+to\\s+the\\s+public" +
    "|citizens\\s+to\\s+be\\s+heard|hearing\\s+of\\s+citizens|open\\s+forum" +
    "|applicant\\s+(?:presentation|rebuttal)|changes\\s+to\\s+(?:the\\s+)?(?:consent\\s+)?(?:agenda|calendar)" +
    ")(?=\\s*(?:$|[(:./\u2013\u2014-]|(?:on|for|regarding|about)\\b))" +
    "|^(?:during\\s+this\\s+time,?\\s+)?members\\s+of\\s+the\\s+public\\s+(?:are\\s+invited|may|wishing)\\b",
  "i",
);

/**
 * A matter that belongs to a slot for speakers: the comment period itself (Riverside CA: "To comment
 * on ... you are invited to participate"), its speakers (Columbia MO: type "Scheduled Public
 * Comment"), or letters received. Read from the start of its title: a staff item can mention public
 * comment further on.
 */
function isSpeakerItem(title: string, matterType: string | null): boolean {
  return /\bcomments?\b|\bspeakers?\b|\| *(late |written )?(correspondence|communications?)\b(?! (tower|system|equipment))|\bappear(ing|ances?)\b|\bpublic (participation|input|forum|testimony)\b|\bopen forum\b|\bcitizens?\b.*\bheard?\b|\bhearing of citizens\b/i.test(
    `| ${(matterType ?? "").replace(/^[A-Z]{2,3}- ?/, "")} | ${title.slice(0, 120)}`,
  );
}

/**
 * A heading that goes on past a slot for speakers printed under it: a part of the agenda that holds
 * items. Any other ("PRESENTATIONS", "COMMITTEE REPORTS") may simply be empty, with the slot after
 * it, and an act on the agenda (OWN_ACT_RE) heads the act alone.
 */
const HOLDS_SLOT_RE =
  /\b(agenda|calendar|hearings?|(?<!(old|unfinished) )business|work ?session|action items?)\b/i;

/** An applicant's own step ("Applicant Rebuttal"): it belongs to one item by its nature. */
const APPLICANT_SLOT_RE = /^applicant/i;

/** A slot for speakers printed this often is printed per item, not once for the meeting. */
const SLOT_PER_ITEM = 3;

/**
 * "Consideration of approval of the following budget amendments submitted by ...:". A sentence is
 * a notice ("The following items are routine and will be enacted by one motion:").
 */
const LIST_LEAD_RE =
  /^(?!.*\b(is|are|was|were|be|been|has|have|will|shall|may|must|can|should)\b).*\bthe following\b[^:]{0,120}:\s*$/i;

/**
 * A step of the business under a section, not a group of its items: "Staff Presentation", "Public
 * Testimony", "Council Discussion", "Questions of Staff".
 */
const PROCEDURE_LABEL_RE =
  /^((staff|applicant|public|council|board|commission|appellant)('s)? (report|presentation|testimony|comments?|discussion|deliberations?|questions?|rebuttal|motion|vote|input)|questions? (of|for) staff|rebuttal)[.:]?$/i;

/** A document named by its number: "ORDINANCE NO. 15", "RESOLUTION 2026.15", "BILL #7". */
const DOCUMENT_REF_RE =
  /\b(ordinance|resolution|bill|case|file|contract|agreement|no\.|#)\s*(no\.?\s*)?#?\s*\d/i;

/** An act that opens a meeting: "Call to Order", "INVOCATION AND PLEDGE", "Roll Call". */
const OPENING_ACT_RE =
  /^(call(ing)? (the meeting |meeting )?to order|invocation|pledge|prayer|opening|moment of silence|roll call)\b/i;

/** A break in the meeting, the whole title: "LUNCH", "Lunch Break", "RECESS", "Break". */
const BREAK_RE = /^((lunch|dinner)( break| recess)?|break|recess)$/i;

/**
 * An act on the meeting itself, voted, that heads nothing: "ADOPTION OF AGENDA", "MOTION TO APPROVE
 * THE AGENDA", "Amendments to the agenda", "ADOPTION OF THE INFORMATION PACKETS", "EXCUSE
 * ABSENCES". "Approval of the Consent Agenda" is not one.
 */
const OWN_ACT_RE =
  /\b(of|to|the|approve|adopt|amend) (meeting )?agenda\b|\binformation packets?\b|^excus/i;

/** "Approval of Minutes", "APPROVAL OF THE MINUTES": an act that heads the minutes under it. */
const MINUTES_HEADING_RE = /^approv\w* (of )?(the )?(prior |previous )?minutes\b/i;

/**
 * A heading Legistar prints as a row of its own with no matter (Riverside CA "COMMUNICATIONS",
 * Hayward CA "FUTURE AGENDA ITEMS", Sullivan Co NY "Resolutions", Denver "Parks, Art, and
 * Culture Committee", Toledo "COUNCILMAN HOBBS PRESENTS THE FOLLOWING 2 ITEMS FROM ..."): ALL
 * CAPS, or a short name with no digits that is not a sentence. Notes ("Comment heard under this
 * item will be limited ...", "NOTE: ...", "Page Break") and times or dates ("9:30 AM", "FOR
 * 11-9-2026") are not headings.
 */
function looksLikeRowHeading(title: string): boolean {
  const untimed = title
    .replace(/\s+/g, " ")
    .trim()
    // A time allotment is not part of the name: Redmond WA "Action Items - 25 minutes",
    // "PRESENTATIONS (Limited to 15 Minutes)".
    .replace(TIME_ALLOTMENT_RE, "");
  // A section's name may print its start time after it ("PUBLIC HEARINGS - 10 AM", Clark Co NV).
  const unclocked = untimed.replace(END_TIME_RE, "");
  if (unclocked !== untimed && SECTION_NAME_RE.test(unclocked)) return true;
  // Nor a start time before an ALL-CAPS name (Sonoma Co CA "9:00 A.M. CONSENT CALENDAR", "9:10
  // A.M. - PRESENTATIONS", Hollywood FL "2:00 PM TIME CERTAIN ITEM(S) (Or as soon ...)"). A timed
  // line in mixed case is a calendar entry, not a heading (Arapahoe Co CO "12:00 PM
  // Administrative Meeting with HR on Medical Advisory Committee and Survey").
  const t = untimed.replace(START_TIME_RE, "");
  if (t !== untimed && /[a-z]/.test(t.replace(/\([^)]*\)/g, ""))) return false;
  if (!/[A-Za-z]/.test(t) || /^page ?break$/i.test(t) || /https?:|@|www\./i.test(t)) return false;
  // An office with its number heads what it sponsors, like a department (Harris Co TX:
  // "Commissioner, Precinct 4" after "County Judge").
  if (OFFICE_LABEL_RE.test(t)) return true;
  // The items a heading spans, printed after its name (Riverside CA: "CLOSED SESSIONS - Item #
  // 9-14", "PUBLIC HEARING - Item # 8"): the name decides.
  // Only a name in capitals: "Close Public Hearing - Item 8" is a note on one item.
  const ranged = t.replace(ITEM_RANGE_RE, "");
  if (ranged !== t && ranged !== "") {
    // In mixed case only with a span of items ("Consent Calendar - Items 1-3"), never a note.
    const span = /items|#|\d\s*(?:[-\u2013\u2014,&]|through|to|and)\s*\d/i.test(
      t.slice(ranged.length),
    );
    return (
      (!/[a-z]/.test(ranged) || (span && !NOTE_LABEL_RE.test(ranged))) &&
      looksLikeRowHeading(ranged)
    );
  }
  // A name in capitals with a note in parentheses after it (Mat-Su AK: "AGENCY REPORTS (MSB
  // 2.12.082; Seven minutes per person)", "INTRODUCTIONS (For Public Hearing 10/20/26, ...)").
  // A note that reads as an instruction is not ("TIME ALLOCATION (Items will not be heard prior
  // to the time stated)").
  const noted = /^([^a-z()]*[A-Z][^a-z()]*?)\s*\(([^()]*)\)$/.exec(t);
  if (
    noted &&
    !/\b(will|shall|may|must|cannot|not)\b/i.test(noted[2]!) &&
    looksLikeHeading(noted[1]!.replace(/[^A-Z &/,'-]/g, ""))
  ) {
    return looksLikeRowHeading(noted[1]!);
  }
  if (/^(note|notes|please)\b/i.test(t)) return false;
  if (/\d{1,2}:\d{2}|\d[-/]\d|\b\d{1,2} ?[ap]\.? ?m\b|^\W*\d/i.test(t)) return false;
  if (!/[a-z]/.test(t)) return t.length <= 200;
  // An ALL-CAPS name before a colon heads what follows, however long the rest (Sitka AK: "SPECIAL
  // REPORTS: Government to Government, Municipal Boards/Commissions, ...").
  // Instructions are not ("PUBLIC COMMENT: Members of the public may address the Council ...").
  // The rest must name things ("Government to Government, Municipal Boards/Commissions"), most
  // of its words capitalised, not read as a sentence ("TELECONFERENCE NOTICE: Members of the
  // public who wish to participate remotely, see the instructions below").
  const named = /^([^:a-z]{4,60}):\s(.*)$/.exec(t);
  if (named && looksLikeHeading(named[1]!) && !/[.?!]$/.test(named[2]!)) {
    const words = named[2]!.replace(/\([^)]*\)/g, " ").match(/[A-Za-z]{4,}/g) ?? [];
    const capitalised = words.filter((w) => /^[A-Z]/.test(w)).length;
    if (words.length > 0 && capitalised / words.length >= 0.6) return t.length <= 200;
  }
  // A note is not ("TIME ALLOCATION (Items will not be heard prior to the time stated)"). A name
  // of a few capitalised words may end with a period (Westchester Co NY: "Acquisition &
  // Contract."; Windham ME: "New Business.", "Council Correspondence."); a note on what happened
  // may not ("Item Withdrawn.", "Hearing Closed.").
  const titled =
    /^[^.?!]+\.$/.test(t) &&
    t.split(/\s+/).length <= 4 &&
    !ACT_RE.test(t) &&
    (/\bsession\.$/i.test(t) || !NOTE_LABEL_RE.test(t)) &&
    !/\b(withdrawn|continued|tabled|postponed|deferred|cancell?ed|removed|pulled|approved|adopted|denied|failed|passed)\b|\b(closed|opened)\.$/i.test(
      t,
    ) &&
    (t.match(/[A-Za-z]+/g) ?? []).every((w) => /^[A-Z]/.test(w));
  return (
    t.length <= 80 &&
    !/\d/.test(t) &&
    (titled || !/[.?!]$/.test(t)) &&
    !/\b(will|shall|may|must|cannot)\b/i.test(t)
  );
}

/** A trailing start time: " - 10 AM", " - 6:30 p.m.". */
const END_TIME_RE = /\s*[-\u2013\u2014]\s*\d{1,2}(:\d{2})?\s*[ap]\.?\s?m\.?$/i;

/**
 * A district's row, alone or after its board's name: "District No. 3" (Oklahoma Co OK), "Board of
 * Commissioners - District 6" (DeKalb Co GA).
 */
const DISTRICT_ROW_RE =
  /^(?:[^\d:]{3,60}\s[-\u2013\u2014]\s*)?(?:district|precinct|ward)\s*(?:no\.?\s*|#\s*)?\d{1,2}$/i;

/**
 * A name in capitals that says it holds several items: "ROUTINE ACTION ITEMS", "SAME DAY
 * RESOLUTION(S)", "CONSENT AGENDA - APPROVAL OF MINUTES:" (Clark Co NV, Kansas City MO, El Paso TX).
 */
const VOTED_GROUP_RE =
  /^(?!.*[a-z])(.*\b(ACTION|CONSENT|ROUTINE) ITEMS|.*\w\(S\)|CONSENT (AGENDA|CALENDAR)\b.*)[.:]?$/;

/** A voted row that is an act of its own wherever the word stands: "COUNCIL VOTE TO EXTEND". */
const VOTED_ACT_RE = /\b(vote|motion|excus\w*|remov\w*|(executive|closed) session)\b/i;

/** The members a committee's heading names as its chairs: "FINANCE:  ROE, CHR.  POE, VICE CHR.". */
const CHAIR_RE = /[:.]\s*(\p{Lu}[\p{Lu}'\u2019 -]*),\s*(?:VICE\s+)?CH(?:AI)?R(?=[.,;]|\s*$)/gu;

/**
 * The last item number a heading says it covers: 18 for "ROUTINE ACTION ITEMS (4 \u2013 18):" and 40
 * for "CONSENT AGENDA: Items No. 5 through No. 40". Null when it prints no span.
 */
function lastOfSpan(title: string): number | null {
  const m =
    /(?:\(|\bitems?\s*)(?:items?\s*)?(?:#|nos?\.?)?\s*(\d{1,3})\s*(?:[-\u2013\u2014]|through|to)\s*(?:#|nos?\.?)?\s*(\d{1,3})\s*\)?\s*:?$/i.exec(
      title.trim(),
    );
  return m && Number(m[2]) >= Number(m[1]) ? Number(m[2]) : null;
}

/**
 * A numbered line on how to attend or comment, not an item: "Attend in-person at ...", "Call the
 * Zoom phone number 1-555-555-0100", "Email your comment to clerk@..." (Napa Co CA). It must both
 * say how to take part and give the address, link or phone number to do it with; a verb alone is
 * not enough ("Use Permit ... Staff: planner@example.org").
 */
function isAttendanceLine(title: string): boolean {
  return (
    /^(attend in[- ]person|(watch|listen|join|attend|view)( (the |this )?(live )?(meeting|stream))? (on|via|online|by (calling|phone)|using)\b|(use|call|dial) (into )?the (zoom|webex|teams|attendee|webinar)\b|e-?mail your comments?\b|via zoom\b)/i.test(
      title.trim(),
    ) &&
    /https?:|www\.|\S@\S|\bin[- ]person at\b|\bmeeting id\b|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/i.test(
      title,
    )
  );
}

/** Office titles that agendas print as sponsor rows, with or without a district number. */
const OFFICE_TITLE =
  "(?:commissioner|council\\s?(?:member|man|woman)|councilor|supervisor|alder(?:man|woman|person)?|constable|justice of the peace|legislator|trustee)";
/** "Commissioner, Precinct 4", "Precinct 2 Commissioner", "Supervisor, District 3", "Ward 5 Alderman". */
const OFFICE_LABEL_RE = new RegExp(
  `^(?:${OFFICE_TITLE},?\\s+(?:precinct|district|ward|pct\\.?)\\s*(?:no\\.?\\s*|#\\s*)?\\d{1,2}|(?:precinct|district|ward)\\s*(?:no\\.?\\s*|#\\s*)?\\d{1,2},?\\s+${OFFICE_TITLE})$`,
  "i",
);

/** The items a heading spans, after its name: " - Item # 9-14", " - Items 3 through 5", " (Item #8)". */
const ITEM_RANGE_RE =
  /\s*(?:[-\u2013\u2014:]\s*)?\(?\s*items?\s*(?:#|nos?\.?)?\s*\d{1,3}(?:\s*(?:[-\u2013\u2014,&]|through|to|and)\s*\d{1,3})*\s*\)?$/i;

/** A person's title before a surname: "Chairman", "Supervisor", "Vice Chair", "Mr.". */
const PERSON_TITLE =
  "(?:(?:vice[- ])?chair(?:man|woman|person)?|supervisor|commissioner|council\\s?(?:member|man|woman)|councilor|alder(?:man|woman|person)|legislator|(?:vice[- ])?mayor|president|trustee|select(?:man|woman)|judge|mr\\.?|mrs\\.?|ms\\.?|dr\\.?)";
/** A surname, with a first name or initial before it: "Doe", "Jane Doe", "J. Doe", "O'Neil-Smith". */
const PERSON_NAME =
  "(?:\\p{Lu}\\.\\s?|\\p{Lu}[\\p{Ll}'\u2019]+\\s)?\\p{Lu}[\\p{Ll}'\u2019]+(?:-\\p{Lu}[\\p{Ll}'\u2019]+)?";
const PERSON_TITLE_RE = new RegExp(`^${PERSON_TITLE}\\s+`, "iu");
const PERSON_NAME_RE = new RegExp(`^${PERSON_NAME}$`, "u");
const INITIAL_NAME_RE = new RegExp(`^\\p{Lu}\\.\\s?${PERSON_NAME}$`, "u");
/**
 * Words that name what a section holds, never a surname: "B. Resolutions", "A. Bids", "Vice Chair
 * Election" are sections, not people. Nouns ending like "-ions", "-ances", "-ments" are read the
 * same way.
 */
const SECTION_WORD_RE =
  /^(bids?|claims?|licen[cs]es?|bills?|permits?|grants?|awards?|contracts?|petitions?|purchases?|transfers?|budgets?|finance|personnel|other|general|miscellaneous|unfinished|old|new|consent|discussion|action|approvals?|elections?|nominations?|appointments?|reports?|minutes|hearings?|ordinances?|resolutions?|business|correspondence|announcements?|communications?|proclamations?|presentations?|appeals?|zoning|legislation|taxe?s?|planning|variances?|subdivisions?|easements?|leases?|deeds?|bonds?|fees?|rates?|policies|policy|projects?)$/i;
/** Endings of section nouns, read only after a bare initial ("B. Legislation", not a surname). */
const SECTION_SUFFIX_RE = /(ions?|ances?|ences?|ments?|ities|ures?)$/i;
/** "Chairman Doe", "Supervisor Jane Roe", "R. Doe", "Supervisor Pe\u00f1a". */
function isPerson(p: string): boolean {
  const last = p.split(/\s+/).pop() ?? "";
  if (SECTION_WORD_RE.test(last)) return false;
  const titled = PERSON_TITLE_RE.exec(p);
  if (titled) return PERSON_NAME_RE.test(p.slice(titled[0].length));
  return INITIAL_NAME_RE.test(p) && !SECTION_SUFFIX_RE.test(last);
}
/** Words a section's name ends with, never a surname ("Supervisor Reports", "Mayor Comments"). */
const NOT_A_NAME_RE =
  /\b(reports?|comments?|items?|matters?|business|announcements?|updates?|communications?|office|department|court|agenda|session|committee|board|council|precinct|district|ward|presentations?|proclamations?|recognitions?|appointments?|minutes|calendar|hearings?|remarks|concerns|requests?)\b/i;

/**
 * A row that names only the people who bring the items after it (Fresno Co CA: "Chairman Doe",
 * "Supervisor Roe and Supervisor Poe" between department rows; Westchester Co NY: "R. Doe" under
 * "Acquisition & Contract."): it heads nothing and ends nothing; the items stay under the heading
 * above it. An office with a district number is a heading (OFFICE_LABEL_RE).
 */
function isPersonLabel(title: string): boolean {
  const t = headingText(title).replace(/[.:]$/, "");
  if (t === "" || NOT_A_NAME_RE.test(t)) return false;
  const people = t.split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)/);
  return people.length <= 4 && people.every((p) => isPerson(p.trim()));
}

/**
 * How to attend, not a heading over items (Mat-Su AK: "WAYS TO PARTICIPATE IN THE ASSEMBLY
 * MEETING IF YOU CANNOT ATTEND IN PERSON:"; Ledyard CT: "In-Person: Council Chambers Town Hall
 * Annex Remote: ..."): it heads nothing and ends nothing.
 */
const ATTENDANCE_NOTICE_RE =
  /^(ways to (participate|attend|watch|view|join|comment)|how to (participate|attend|watch|view|join|comment)|in[- ]person\s*:|(remote|virtual|zoom|telephonic|teleconference)(ly)? (participation|attendance|access|meeting|option|instructions)\b|(remote|virtual|zoom|teleconference)\s*:|watch (the )?(meeting|live)\b|observe (the|this) meeting|join (the|this) meeting)/i;

/** A trailing time allotment: " - 25 minutes", "(10 Minutes)", "(Limited to 15 Minutes)". */
const TIME_ALLOTMENT_RE =
  /\s*(?:[-\u2013\u2014]\s*\d{1,3}\s*min(?:ute)?s?\.?|\((?:limited to\s+)?\d{1,3}\s*min(?:ute)?s?\.?\))$/i;

/**
 * An act that opens or closes a meeting, the whole title: "CALL TO ORDER", "PLEDGE OF
 * ALLEGIANCE", "Roll Call: Chair Binder, Santos, Affa" (Allentown PA), "Invocation and Pledge of
 * Allegiance", "ADJOURNMENT - City Council". Not "Pledge cards distribution program", a "roll call
 * vote", or an adjournment into another session ("Adjournment to Closed Session to consider:"),
 * which heads what it lists.
 */
const CEREMONY_RE =
  /^(call(ing)? (the meeting |meeting )?to order|roll call|invocation|pledge of allegiance|pledge to the flag|flag salute|salute to the flag|(opening )?prayer|moment of silence|adjourn(ment)?)\b/i;

function isCeremony(title: string): boolean {
  // A session's label before the act: Northfield MN "6:00 PM - REGULAR AGENDA CALL TO ORDER AND
  // ROLL CALL", Riverside CA "MAYOR CALLS MEETING TO ORDER".
  const t = headingText(title).replace(
    /^((regular|special|work|study)\s+(agenda|meeting|session)|(mayor|chair\w*|president)\s+calls(\s+the)?\s+meeting)\s*[-:\u2013\u2014]?\s*(?=call|to order)/i,
    (m) => (/calls/i.test(m) ? "call " : ""),
  );
  const m = CEREMONY_RE.exec(t);
  if (!m) return false;
  const rest = t.slice(m[0].length).trim();
  if (rest === "") return true;
  if (/^(to|into)\b/i.test(rest) || /^vote\b/i.test(rest)) return false;
  // "Call to Order and Announce Quorum is Present", "Roll Call: Chair ...", "- City Council",
  // "Invocation by Pastor ...", "Pledge of Allegiance led by ...", "Adjournment in Memory of ...".
  // "Roll Call of Members" / "of Legislators" / "of the Council" (Revere MA).
  return /^([:,;/&()\-\u2013\u2014]|and\b|by\b|led by\b|in (memory|honou?r)\b|of (the )?(members|legislators|council|board|commission(ers)?)\b)/i.test(
    rest,
  );
}

/**
 * The end of a section printed as a row: "END CONSENT AGENDA", "***End of Consent Items***" (Clark
 * Co NV), "End of Fire Chief Report" under "Fire Chief Report". It heads nothing and ends the
 * heading above it. "END OF YEAR REPORTS" names a section of its own.
 */
function isSectionEnd(title: string, outer: string | null): boolean {
  const m = /^end(\s+of)?\s+(the\s+)?(.+)$/i.exec(headingText(title));
  if (!m) return false;
  const rest = m[3]!.toLowerCase();
  if (
    /^(consent|public hearings?|scheduled|regular|closed|special|unfinished|new|old|business|agenda|items|presentations?)\b/.test(
      rest,
    )
  )
    return true;
  const words = (x: string) => x.toLowerCase().match(/[a-z]+/g) ?? [];
  const ended = words(rest).slice(0, 2);
  const open = new Set(words(outer ?? ""));
  return ended.length > 0 && ended.every((w) => open.has(w));
}

/**
 * A row's name as the act, break and end checks read it: rowHeadingName without a leading start
 * time ("10:30 A.M. RECESS" is a recess, "9:00 A.M. CALL TO ORDER" an act).
 */
function headingText(title: string): string {
  return rowHeadingName(title).replace(START_TIME_RE, "");
}

/**
 * Whether a timed row says an unnumbered heading's name again: "T. 10:00 A.M. Public Hearing or
 * soon thereafter" under "PUBLIC HEARING AGENDA" (Charlotte Co FL), "III. 6:05 PM Public Hearing
 * on the budget" under "PUBLIC HEARING" (Ashe Co NC). Such a row is the heading's own item, not
 * the next section. A timed row that is a heading itself ("9:00 A.M. PUBLIC HEARINGS") is not one.
 * Only a section's name counts, never a meeting's title ("REGULAR MEETING", then "A. 6:00 PM
 * Regular Meeting - Call to Order") or a body's.
 */
function restatesHeading(title: string, heading: string): boolean {
  const row = rowHeadingName(title);
  const rest = row.replace(START_TIME_RE, "");
  if (rest === row || looksLikeRowHeading(title) || /\bto order\b/i.test(rest)) return false;
  const section = headingText(heading).replace(/\s+(agenda|calendar)[.:]?$/i, "");
  if (!SECTION_NAME_RE.test(section)) return false;
  const words = (x: string) =>
    (x.toLowerCase().match(/[a-z]+/g) ?? []).map((w) => w.replace(/s$/, ""));
  const said = words(rest);
  return words(section).every((w, i) => said[i] === w);
}

/**
 * Whether a file says the name of the row it is printed under: "Adoption of Board of Health
 * Bylaws" over "Board of Health Bylaws", "City Manager Report" over "City Manager Written
 * Report". Two of the row's words at least, and more than half of them.
 */
function saysItsName(file: string, row: string): boolean {
  const words = (x: string) => new Set(x.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const said = words(file);
  const name = [...words(row)];
  const shared = name.filter((w) => said.has(w)).length;
  return shared >= 2 && shared > name.length / 2;
}

/** A leading start time: "9:00 A.M. ", "9:30 A.M. - ", "1:30 PM " (before letters). */
const START_TIME_RE = /^\d{1,2}:\d{2}\s*[ap]\.?\s?m\.?\s*(?:[-\u2013\u2014]\s*)?(?=[A-Za-z])/i;

/**
 * A break the meeting takes, the whole name: "LUNCH", "Lunch Break", "RECESS", "Break", "10:30
 * A.M. RECESS". It heads nothing and ends nothing: the section goes on after it (Hernando Co FL).
 */
function isBreakTitle(title: string): boolean {
  return BREAK_RE.test(headingText(title).replace(/[.:]$/, ""));
}

/**
 * A move to another body or session: "10:58 A.M. ADJOURN to reconvene as the Tehama County Board
 * of Supervisors", "RECESS to convene as the Air Pollution Control District". It heads nothing and
 * ends nothing (Tehama Co CA: items 25-34 stay under "REGULAR AGENDA").
 */
function isTransition(title: string): boolean {
  return /^(adjourn\w*|recess\w*)\b.*\b(re)?convene/i.test(headingText(title));
}

/** A row heading's name: "***BEGINNING OF CONSENTS***" → "BEGINNING OF CONSENTS". */
function rowHeadingName(title: string): string {
  return title
    .replace(/\s+/g, " ")
    .replace(/^[\s*_-]+|[\s*_-]+$/g, "")
    .slice(0, MAX_TEXT);
}

/**
 * The headings each Legistar row sits under, read in agenda order (EventItemAgendaSequence; the
 * minutes' rows, which have none, sit under nothing). A row with no matter and no recorded result
 * whose title is a heading starts a section:
 *  - `outer`, from an unnumbered row (Riverside "COMMUNICATIONS" over items 8–14): it runs until
 *    the next unnumbered heading;
 *  - `inner`, from a numbered row (Washoe Co "4. APPROVAL OF MINUTES", Dane Co "E. Referrals"):
 *    it heads only the unnumbered rows after it, up to the next numbered row (decided or not).
 * Numbered rows take `outer` only: a numbered row never sits under its numbered sibling ("II.
 * CONSIDERATION OF THE AGENDA" does not head "III."). `numberedHeads` are the numbered rows that
 * head at least one unnumbered matter: headings, not items.
 */
function runningHeadings<T extends { itemNumber: string | null; matterId: string | null }>(
  rows: T[],
  sequenceOf: (r: T) => unknown,
  titleOf: (r: T) => string,
  decided: (r: T) => boolean,
  /**
   * Where a row with no sequence of its own reads its heading (a minutes-only row, placed after
   * its minutes neighbour): it takes the headings in force there and changes none.
   */
  placeOf: (r: T) => number | null = () => null,
  /** The name of the numbered heading a numbered row is printed under. */
  numberedHeadingOf: (r: T) => string | null = () => null,
  /** Whether a matter is what is said in a slot for speakers (isSpeakerItem). */
  speaks: (r: T) => boolean = () => true,
): {
  /** `outerRow`: the unnumbered row that printed `outer`. */
  headingOf: Map<T, { outer: string | null; inner: string | null; outerRow: T | null }>;
  numberedHeads: Set<T>;
  bareItems: Set<T>;
  /** Timed top-level rows that say their unnumbered heading's name again: its items. */
  restated: Set<T>;
} {
  const sequenced = rows
    .map((r, i) => ({ r, i, s: sequenceOf(r) }))
    .filter((x): x is { r: T; i: number; s: number } => typeof x.s === "number")
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.r);
  const passive = new Set<T>();
  const ordered = rows
    .map((r, i) => {
      const s = sequenceOf(r);
      if (typeof s === "number") return { r, i, s };
      const at = sequenced.length > 0 ? placeOf(r) : null;
      if (at === null) return null;
      passive.add(r);
      return { r, i, s: at };
    })
    .filter((x): x is { r: T; i: number; s: number } => x !== null)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.r);
  // An agenda laid out in sections numbers them at its top level ("I.", "II.", ... over unnumbered
  // or differently numbered items): a heading row of that level ends any unnumbered heading above
  // it (Ledyard CT: "In-Person: ..." above "I. CALL TO ORDER" heads nothing after it). Only when
  // no row of that level is a matter: Riverside CA numbers its matters "3", "4" under
  // "COMMUNICATIONS", and a numbered act there ("1. Roll Call") leaves the heading as it is.
  const numberedInOrder = sequenced.filter((r) => isItemNumber(r.itemNumber));
  const kinds = numberKinds(numberedInOrder);
  const kindCase = (r: T) =>
    `${kinds.get(r)!}:${/[a-z]/.test(numberStem(r.itemNumber!)) ? "lower" : "upper"}`;
  const top = numberedInOrder[0] ? kindCase(numberedInOrder[0]) : null;
  // Digits at the top level are as often bare items as sections (Ann Arbor MI: "1 Policy Agenda
  // Feedback" under "UNFINISHED BUSINESS"): only roman numerals or letters count.
  // Letters that start again under each unnumbered heading are that heading's own list, not the
  // agenda's sections (Fontana CA: "CONSENT CALENDAR:", "A. Approval of Minutes", then "NEW
  // BUSINESS:", "A. None"): two first marks, each printed right under an unnumbered heading.
  // A call to order there opens a second meeting's sections, not a list (Keller TX: "PRE-COUNCIL
  // MEETING", "A. CALL TO ORDER", then "REGULAR MEETING", "A. CALL TO ORDER").
  const firstOfList = new Set(
    sequenced.filter((r, i) => {
      const head = sequenced[i - 1];
      return (
        head !== undefined &&
        isItemNumber(r.itemNumber) &&
        /^[ai]$/i.test(numberStem(r.itemNumber!)) &&
        kindCase(r) === top &&
        !isCeremony(titleOf(r)) &&
        unnumbered(head.itemNumber) &&
        !head.matterId &&
        looksLikeRowHeading(titleOf(head))
      );
    }),
  );
  const ownLists = firstOfList.size >= 2;
  const topIsSections =
    top !== null &&
    !ownLists &&
    !top.startsWith("digit") &&
    !numberedInOrder.some((r) => r.matterId && kindCase(r) === top);
  // A district heads the items after it when the agenda prints it before them: right under
  // another heading. After an item it says where that item is, so a numbered row before it must
  // read as a section, not as an item with no file ("1. Rezoning of Elm Street", "Ward 2").
  const districts = new Set(
    sequenced.filter(
      (r) =>
        !r.matterId && unnumbered(r.itemNumber) && DISTRICT_ROW_RE.test(headingText(titleOf(r))),
    ),
  );
  const firstDistrict = sequenced.findIndex((r) => districts.has(r));
  const beforeDistrict = sequenced[firstDistrict - 1];
  // A numbered row over its districts holds a file before the next numbered row.
  const holdsFile = (row: T): boolean => {
    const next = sequenced.slice(sequenced.indexOf(row) + 1);
    const stop = next.find((x) => x.matterId || isItemNumber(x.itemNumber));
    return stop !== undefined && stop.matterId !== null && !isItemNumber(stop.itemNumber);
  };
  const before = beforeDistrict ? headingText(titleOf(beforeDistrict)) : "";
  const headsDistricts =
    beforeDistrict !== undefined &&
    !beforeDistrict.matterId &&
    (unnumbered(beforeDistrict.itemNumber)
      ? looksLikeRowHeading(titleOf(beforeDistrict))
      : (looksLikeHeading(before) && holdsFile(beforeDistrict)) ||
        SECTION_NAME_RE.test(before) ||
        looksLikeItemGroup(before));
  if (!headsDistricts) districts.clear();
  // "A G E N D A" as the first line printed is the document's title, not a section (Maui Co HI).
  const firstPrinted = sequenced.find((r) => titleOf(r).trim() !== "");
  // Members named as a committee's chairs, then alone on a row over what they bring (Columbus OH).
  const chairs = new Set<string>();
  for (const r of sequenced)
    if (!r.matterId) for (const m of titleOf(r).matchAll(CHAIR_RE)) chairs.add(m[1]!.trim());
  const headingOf = new Map<
    T,
    { outer: string | null; inner: string | null; outerRow: T | null }
  >();
  const numberedHeads = new Set<T>();
  // Numbered rows with no matter under an unnumbered heading are its items only when their
  // numbers start again under it and none of them is a matter (Ann Arbor MI: "UNFINISHED
  // BUSINESS", "1 Policy Agenda Feedback"); after "1. Approve contract" (a matter) "2. Public
  // Comment" is the agenda's own act, not the section's.
  const bareItems = new Set<T>();
  let run: T[] = [];
  let runOk = false;
  const closeRun = () => {
    if (runOk) for (const x of run) if (!x.matterId) bareItems.add(x);
    run = [];
    runOk = false;
  };
  let outer: string | null = null;
  let outerRow: T | null = null;
  let outerAfterTop = false;
  let seenTop = false;
  // The heading an opening act of the top level closed ("PUBLIC HEARING", then "II. Pledge"): a
  // timed row that says its name again goes back to it (restatesHeading).
  let closedByAct: { name: string; row: T } | null = null;
  const restated = new Set<T>();
  // A matter under the heading: a row of the top level after it starts the next section.
  let matterSinceOuter = false;
  let inner: { name: string; row: T; stays: boolean } | null = null;
  // The last number a voted heading covers, when it prints one: the items after it are not its.
  let lastCovered: number | null = null;
  // An open slot for speakers (SPEAKER_SLOT_RE) and the heading it is printed under, if any: the
  // one right above it, with no item in between. Other business after the slot is that heading's.
  // A slot printed SLOT_PER_ITEM times or more is each item's own comment period: the heading goes
  // on past it, items or not (Seminole Co FL: "Applicant Comment", "Public Comment" after each
  // public hearing).
  const slotNames = new Map<string, number>();
  const slotName = (name: string) => headingText(name).toLowerCase();
  for (const r of ordered)
    if (!r.matterId && !passive.has(r) && SPEAKER_SLOT_RE.test(headingText(titleOf(r)))) {
      const n = slotName(titleOf(r));
      slotNames.set(n, (slotNames.get(n) ?? 0) + 1);
    }
  let slot: { row: T; under: { name: string; row: T } | null } | null = null;
  let itemSinceOuter = false;
  for (const r of ordered) {
    const numbered = isItemNumber(r.itemNumber);
    if (lastCovered !== null && numbered && parseInt(numberStem(r.itemNumber!), 10) > lastCovered) {
      closeRun();
      outer = null;
      lastCovered = null;
    }
    const atTop = numbered && topIsSections && !r.matterId && kindCase(r) === top;
    if (atTop && !passive.has(r)) {
      if (outer === null && closedByAct && restatesHeading(titleOf(r), closedByAct.name)) {
        outer = closedByAct.name;
        outerRow = closedByAct.row;
        outerAfterTop = true;
      }
      if (outer !== null && restatesHeading(titleOf(r), outer)) restated.add(r);
      // Only an act between them: any other section in between ends the heading for good.
      if (!isCeremony(titleOf(r))) closedByAct = null;
    }
    const other = r.matterId !== null && !speaks(r);
    const above =
      other && slot && slot.row === outerRow && outer !== null
        ? slot.under
        : outer !== null && outerRow !== null
          ? { name: outer, row: outerRow }
          : null;
    headingOf.set(r, {
      outer: above?.name ?? null,
      inner: other && inner && SPEAKER_SLOT_RE.test(inner.name) ? null : (inner?.name ?? null),
      outerRow: above?.row ?? null,
    });
    if (passive.has(r)) continue;
    if (numbered || r.matterId) itemSinceOuter = true;
    // A heading opened before the agenda's sections began ends at a section that reads as one: a
    // name in capitals ("I. MOTION CONSENT AGENDA") or the opening act ("A. Call To Order").
    // Plain rows of the top level printed right under it ("PROCLAMATIONS", then "A. Proclamation
    // ...", "B. ...") are its items.
    if (atTop) {
      const named = headingText(titleOf(r));
      if (restated.has(r)) {
        // Its own item: the heading goes on, up to the next row of the top level.
        outerAfterTop = true;
      } else if (
        outerAfterTop ||
        matterSinceOuter ||
        looksLikeHeading(named) ||
        isCeremony(titleOf(r)) ||
        SECTION_NAME_RE.test(named) ||
        MINUTES_HEADING_RE.test(named) ||
        looksLikeItemGroup(named)
      ) {
        if (outer !== null && outerRow && isCeremony(titleOf(r)))
          closedByAct = { name: outer, row: outerRow };
        closeRun();
        outer = null;
      }
      seenTop = true;
    }
    if (r.matterId && outer !== null) matterSinceOuter = true;
    if (!numbered && r.matterId && inner && !inner.stays) numberedHeads.add(inner.row);
    if (numbered && outer !== null) {
      if (run.length === 0) runOk = /^(1|a|i)$/i.test(numberStem(r.itemNumber!));
      if (r.matterId) runOk = false;
      run.push(r);
    }
    // Any numbered row ends the numbered heading before it.
    if (numbered) inner = null;
    if (r.matterId) continue;
    const title = titleOf(r);
    // A line that opens a list where the items' marks stand, with no number of its own, heads the
    // numbers after it (Galveston Co TX: "*" over "*47." to "*53."). Unmarked, such a line is most
    // often a notice ("... has been posted at the following location:").
    const listLead =
      !numbered &&
      !decided(r) &&
      /^[*\u2022\u00b7]$/.test(r.itemNumber?.trim() ?? "") &&
      LIST_LEAD_RE.test(title);
    // Breaks and moves to another body head nothing and end nothing, decided or not.
    if (isBreakTitle(title) || isTransition(title)) continue;
    if (unnumbered(r.itemNumber) && chairs.has(headingText(title))) continue;
    if (
      r === firstPrinted &&
      r.itemNumber === null &&
      /^A\s?G\s?E\s?N\s?D\s?A$/i.test(headingText(title))
    )
      continue;
    // A decided act ("Roll Call", action "Present"; "ADJOURN", passed) still ends the heading. A
    // consent block's motion row heads the block (Castle Rock CO: "-", "CONSENT CALENDAR",
    // "Approved on the Consent Calendar"); numbered, it is an item of its own (restartSections).
    // A numbered heading that records a vote heads the unnumbered matters under it as an undecided
    // one does, and stays an item, so its result is kept (Ashe Co NC: "III. Consent Agenda",
    // approved, over its minutes and leases; Hernando Co FL: "F. STANDARD AGENDA").
    // Not under an unnumbered heading still open, whose own row it is (Fontana CA: "A. Approval of
    // Minutes", adopted, over "CC-A" under "CONSENT CALENDAR:"), nor an act voted for itself
    // (Hernando Co FL: "D. ADOPTION OF THE INFORMATION PACKETS INTO EVIDENCE", over two elections).
    const voted =
      numbered &&
      decided(r) &&
      outer === null &&
      !firstOfList.has(r) &&
      !OWN_ACT_RE.test(headingText(title));
    // An unnumbered heading can record its block's vote: one that prints the items it covers
    // ("ROUTINE ACTION ITEMS (4 - 18):", Clark Co NV) or whose name says it holds several
    // (VOTED_GROUP_RE). Any other voted row is an act of its own, capitals or not (Duluth MN: "PUBLIC
    // COMMENTS", discussed, then requests that are not comments), except where a dash marks the
    // agenda's headings (Castle Rock CO: "-", "COUNCIL COMMENTS").
    const span = decided(r) ? lastOfSpan(title) : null;
    const named = headingText(title);
    const dashed = r.itemNumber !== null && !SECTION_MARK_RE.test(r.itemNumber.trim());
    const votedName =
      !ACT_RE.test(named) &&
      !VOTED_ACT_RE.test(named) &&
      (span !== null ||
        VOTED_GROUP_RE.test(named) ||
        (dashed && looksLikeHeading(named) && !NOTE_LABEL_RE.test(named)));
    if (
      decided(r) &&
      !voted &&
      !(unnumbered(r.itemNumber) && (isCeremony(title) || looksLikeItemGroup(named) || votedName))
    )
      continue;
    // An opening or closing act heads nothing; unnumbered, it also ends the heading above it
    // ("PLEDGE OF ALLEGIANCE" over Clark Co's items 1-6). A numbered one ("1. Roll Call" in a
    // "CLOSED SESSION") leaves the heading as it is. An end marker ends it.
    if (unnumbered(r.itemNumber) && (isCeremony(title) || isSectionEnd(title, outer))) {
      closedByAct = null;
      closeRun();
      outer = null;
      inner = null;
      continue;
    }
    // Of the numbered acts, a call to order heads the unnumbered rows printed under it (Columbia
    // MO: "I. CALL TO ORDER" over two closed-session matters); a roll call, pledge or adjournment
    // heads none (Contra Costa: "1. Roll Call and Introductions" over the minutes adopted).
    if (
      isCeremony(title) &&
      !/^call(ing)? (the meeting |meeting )?to order/i.test(headingText(title))
    )
      continue;
    // A statement that a section is empty ("No New Business", Oklahoma Co OK, then "Recess into
    // executive session" and its items) heads nothing and ends the heading above. Other rows that
    // start with "No" are read as any other ("NO WAKE ZONE HEARINGS").
    const statement = /^no\s+(\S.*)$/i.exec(headingText(title));
    const empty = statement?.[1]!.replace(/[.:]$/, "") ?? null;
    if (empty !== null && (SECTION_NAME_RE.test(empty) || looksLikeItemGroup(empty))) {
      if (unnumbered(r.itemNumber)) {
        closedByAct = null;
        closeRun();
        outer = null;
        inner = null;
      }
      continue;
    }
    // How to attend, and the people who bring the items after them, head nothing and end
    // nothing.
    if (
      unnumbered(r.itemNumber) &&
      (ATTENDANCE_NOTICE_RE.test(headingText(title)) || isPersonLabel(title))
    )
      continue;
    // A numbered row in capitals heads the unnumbered matters under it whatever digits its name
    // holds (Ledyard CT: "X. PREPARATIONS FOR FISCAL YEAR 2027/2028 BUDGET UPDATE"); a time is
    // no name.
    // A numbered row naming a document is an item ("ORDINANCE NO. 15 FIRST READING").
    if (numbered && DOCUMENT_REF_RE.test(title)) continue;
    const capsName =
      numbered &&
      looksLikeHeading(title.replace(/[\d/#.,:-]/g, "")) &&
      !/\d{1,2}:\d{2}/.test(title);
    if (!looksLikeRowHeading(title) && !capsName && !districts.has(r) && !listLead) continue;
    const name = rowHeadingName(title);
    if (!name) continue;
    if (numbered) {
      // A voted row numbered under a printed heading, over one file that says its name, is an
      // item and its file, not a heading: the file sits where the row does (Arapahoe Co CO:
      // "5.a Adoption of ... Bylaws", approved, over the bylaws, under "5. GENERAL BUSINESS
      // ITEMS"). Any other voted row heads its matters as before ("5.a Resolutions"), as does one
      // that names a group ("Consent Agenda", "Approval of Minutes").
      const named = headingText(title);
      const group =
        looksLikeItemGroup(named) || SECTION_NAME_RE.test(named) || MINUTES_HEADING_RE.test(named);
      const under: T[] = [];
      for (const x of voted && !group ? ordered.slice(ordered.indexOf(r) + 1) : []) {
        if (isItemNumber(x.itemNumber)) break;
        if (x.matterId) under.push(x);
      }
      const ownFile = under.length === 1 && saysItsName(titleOf(under[0]!), named);
      const parent = ownFile ? numberedHeadingOf(r) : null;
      inner = { name: parent ?? name, row: r, stays: voted };
    } else if (unnumbered(r.itemNumber) || listLead) {
      // Only a row with no number at all: a bullet or a time ("•", "9:30 a.m. -") is a list line.
      // A numbered heading over nothing but its districts is still a heading (DeKalb Co GA: "I. ITEMS
      // FOR DECISION BY THE BOARD" over "Board of Commissioners - District 2").
      if (districts.has(r) && inner && !inner.stays && holdsFile(inner.row))
        numberedHeads.add(inner.row);
      closeRun();
      const over =
        outer !== null && outerRow !== null && HOLDS_SLOT_RE.test(outer) && !OWN_ACT_RE.test(outer)
          ? { name: outer, row: outerRow }
          : null;
      const perItem =
        APPLICANT_SLOT_RE.test(name) || (slotNames.get(slotName(name)) ?? 0) >= SLOT_PER_ITEM;
      slot = SPEAKER_SLOT_RE.test(headingText(name))
        ? {
            row: r,
            under:
              itemSinceOuter && !perItem ? null : slot && slot.row === outerRow ? slot.under : over,
          }
        : null;
      itemSinceOuter = false;
      outer = name;
      outerRow = r;
      lastCovered = votedName ? span : null;
      closedByAct = null;
      outerAfterTop = seenTop;
      matterSinceOuter = false;
      inner = null;
    }
  }
  closeRun();
  return { headingOf, numberedHeads, bareItems, restated };
}

/**
 * An action that puts an item off rather than deciding it, read from its start: "HELD TO CALL OF
 * THE CHAIR" (Milwaukee, pass flag 1: the motion to hold passed, the item did not), "Hold on
 * Agenda" (Kansas City), "OFF CALENDAR" (San Bernardino), tabled, laid over, continued, referred,
 * deferred, withdrawn, "accepted to the BOC agenda and assigned" (Boston). An action that also
 * decides ("Approved and continued to Nov 4 for second reading", "held, approved on first
 * reading", "deferred/approved") is not one.
 */
export function isDeferralAction(action: string | null): boolean {
  const a = (action ?? "").trim().toLowerCase();
  // A decision after the hold is the result: "held, approved on first reading and moved to second
  // reading" (a hearing held, then a vote), "deferred/approved".
  if (/\b(approved|adopted|passed|carried|granted|confirmed|ratified)\b/.test(a)) return false;
  return /^(held|holds?|tabled|laid over|lay over|continued|postponed|deferred|withdrawn|re-?referred|referred|off (the )?calendar|removed from (the )?(agenda|calendar)|no action|accepted to|assigned to|sent back)\b/.test(
    a,
  );
}

/**
 * A Legistar item's result from its action text, for items with no pass flag (consent items:
 * "approved on the Consent Calendar"; Denver "placed upon final consideration and do pass").
 * Deferrals, referrals, withdrawals, "received and filed" and "no action" are no result.
 */
export function outcomeFromAction(action: string | null): AgendaItemOutcome | null {
  const a = (action ?? "").trim().toLowerCase();
  if (!a) return null;
  if (/\b(not (approved|adopted|passed)|denied|failed|rejected|defeated)\b/.test(a))
    return "failed";
  // Referral and filing, not a decision: "accepted to the BOC agenda and assigned" (Boston),
  // "accepted and placed on file".
  if (
    isDeferralAction(a) ||
    /\b(no action|tabled|withdrawn|referred|continued|postponed|deferred|assigned|placed on file|accepted to)\b/.test(
      a,
    )
  ) {
    return null;
  }
  if (/\b(approved|adopted|passed|do pass|carried|ratified|granted|accepted|confirmed)\b/.test(a)) {
    return "passed";
  }
  return null;
}

// ── Legistar ────────────────────────────────────────────────────────────────────────────────

/**
 * Legistar `GET /v1/<client>/events/<id>/eventitems?Attachments=1` (a JSON array, checked on San
 * José and Round Rock 2026-12-02). EventItemPassedFlag is 1 (Pass) / 0 (Fail) / null (no vote
 * recorded). A matter can appear twice (its agenda row and its minutes row): each EventItemId is a
 * row of its own.
 */
export function parseLegistarItems(text: string): ParsedAgenda {
  const data = parseJson(text);
  if (!Array.isArray(data)) throw new AgendaParseError("Legistar event items must be an array");
  type Row = { raw: Record<string, unknown>; itemNumber: string | null; matterId: string | null };
  const rows: Row[] = data.map((r) => {
    const raw = obj(r);
    const mid = raw.EventItemMatterId;
    return {
      raw,
      itemNumber: legistarItemNumber(raw.EventItemAgendaNumber),
      matterId: typeof mid === "number" && mid > 0 ? String(mid) : null,
    };
  });
  // A heading row's name is its first line when the title runs on into an explanation.
  const titleOf = (r: Row) =>
    (r.matterId ? null : sectionFirstLine(r.raw.EventItemTitle)) ??
    plainText(r.raw.EventItemTitle) ??
    "";
  // A row that records a result or action (a consent block's motion and roll call) is never
  // taken for an empty heading: its outcome and votes would otherwise leave the live data.
  const isDecided = (r: Row) =>
    r.raw.EventItemPassedFlag === 1 ||
    r.raw.EventItemPassedFlag === 0 ||
    str(r.raw.EventItemActionName) !== null;
  // A row's place in the agenda; a minutes row (no sequence) takes its matter's agenda row's.
  const seqOfRow = (r: Row): number | null => {
    const v = r.raw.EventItemAgendaSequence;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const seqOfMatter = new Map<string, number>();
  for (const r of rows) {
    const at = seqOfRow(r);
    if (r.matterId && at !== null && !seqOfMatter.has(r.matterId)) seqOfMatter.set(r.matterId, at);
  }
  const byNumber = sectionsByNumber(rows, titleOf, isDecided, {
    orderOf: (r) => seqOfRow(r) ?? (r.matterId ? (seqOfMatter.get(r.matterId) ?? null) : null),
    wordHeads: true,
  });
  const restart = restartSections(rows, (r) => r.raw.EventItemAgendaSequence, titleOf, isDecided);
  const headers = new Set([...byNumber.headers, ...restart.headers]);
  // A sectioned agenda's empty top-level rows named like sections are headings too (Dane Co: "F.
  // Presentations" with nothing under it this time); acts ("Call To Order") stay items. A row that
  // names a group of items ("D. Action Items") is a heading in any agenda, sectioned or not.
  const sectioned = [...headers].some((h) => !byNumber.suffixOnly.has(h));
  // A row with no agenda sequence (the minutes') reads its heading where the minutes print it:
  // after the nearest row above it in EventItemMinutesSequence that has an agenda place (Newark NJ: "7Ma"–"7Mq" motions, minutes-only, printed under the
  // agenda's last heading "MOTIONS", not under "7. RESOLUTIONS").
  const minutesOf = (r: Row): number | null => {
    const v = r.raw.EventItemMinutesSequence;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const anchors = rows
    .filter((r) => seqOfRow(r) !== null && minutesOf(r) !== null)
    .sort((a, b) => minutesOf(a)! - minutesOf(b)!);
  const placeOf = (r: Row): number | null => {
    const own = seqOfRow(r);
    if (own !== null) return own;
    // A minutes copy of an agenda row (Round Rock's second reading of H.1) has no
    // place here (sectionFor reads its item's section): only a matter the agenda does not list
    // reads the minutes' place.
    if (r.matterId && seqOfMatter.has(r.matterId)) return null;
    const m = minutesOf(r);
    if (m === null) return null;
    let above: Row | null = null;
    for (const a of anchors) if (minutesOf(a)! < m) above = a;
    return above ? seqOfRow(above)! + 0.5 : null;
  };
  // Headings printed as rows of their own (no number, or a number over un-numbered matters).
  const running = runningHeadings(
    rows,
    (r) => r.raw.EventItemAgendaSequence,
    titleOf,
    isDecided,
    placeOf,
    (r) => {
      const up = restart.parent.get(r);
      return (up ? titleOf(up).slice(0, MAX_TEXT) : byNumber.sectionOf(r)) || null;
    },
    (r) => isSpeakerItem(titleOf(r), str(r.raw.EventItemMatterType, 200)),
  );
  for (const r of running.numberedHeads) headers.add(r);
  for (const r of rows) {
    const stem = isItemNumber(r.itemNumber) ? numberStem(r.itemNumber!) : null;
    if (!stem || r.matterId || /[.-]/.test(stem)) continue;
    const title = titleOf(r);
    if (
      !isDecided(r) &&
      (looksLikeItemGroup(title) ||
        // "6. TABLED ITEMS" with nothing under it (Arapahoe Co CO).
        /^tabled items[.:]?$/i.test(title.trim()) ||
        (sectioned && looksLikeEmptySection(title)))
    )
      headers.add(r);
  }
  // An unnumbered heading printed below the item's numbered heading and above the item is the
  // nearer one (Coral Gables: "E. PUBLIC HEARINGS", then "ORDINANCES ON SECOND READING" over
  // "E.-1."). Where the site numbers items under a letter printed after them (its Board of
  // Adjustment: "NEW BUSINESS" over "F.-1.", "F.-2.", then "F. ADJOURNMENT"), the unnumbered
  // heading counts if it is printed below the last numbered heading above the item.
  const seqOf = placeOf;
  const numberedHeaders = rows.filter(
    (r) => headers.has(r) && isItemNumber(r.itemNumber) && seqOfRow(r) !== null,
  );
  const subheadingOf = (r: Row): string | null => {
    const h = running.headingOf.get(r);
    const at = seqOf(r);
    const outerAt = h?.outerRow ? seqOf(h.outerRow) : null;
    if (!h?.outer || at === null || outerAt === null) return null;
    // Only a heading's own shape: ALL CAPS or a section's name, never a note row printed between
    // items ("Close Public Hearing").
    // A committee's heading that names its chairs is read by its name (Columbus OH: "RULES &
    // POLICY:  ROE, CHR.  POE, VICE CHR.  ALL MEMBERS").
    const named = h.outer.search(CHAIR_RE) >= 0 ? h.outer.replace(/:.*$/, "") : h.outer;
    if (!looksLikeHeading(named) && !SECTION_NAME_RE.test(named.trim())) return null;
    // A heading repeated after a page break ("RESOLUTIONS CONTINUED", Fort Lauderdale FL) goes on
    // with the section above it; it does not open a new one.
    if (CONTINUED_HEADING_RE.test(h.outer.trim())) return null;
    const parent = byNumber.headerOf(r);
    const parentAt = parent ? seqOf(parent) : null;
    if (parentAt === null) return null;
    let above: number | null = null;
    if (parentAt < at) above = parentAt;
    else
      for (const x of numberedHeaders) {
        const xAt = seqOf(x)!;
        if (xAt < at && (above === null || xAt > above)) above = xAt;
      }
    // With no numbered heading printed above the item, an unnumbered row far above it (the
    // meeting's title) is no nearer than the item's own heading.
    return above !== null && outerAt > above ? h.outer.slice(0, MAX_TEXT) : null;
  };
  // Unnumbered label rows printed under a numbered section, over the items after them: the
  // departments of a consent calendar (Contra Costa CA: "9. CONSENT CALENDAR", then "Airport",
  // "C.1", ..., "Sheriff", "C.198"; Napa CA "Public Works"), the committees of a business
  // section (West Allis WI: "N. NEW AND PREVIOUS MATTERS", "ECONOMIC DEVELOPMENT COMMITTEE"),
  // the readings of a hearing section (North Port FL: "ORDINANCE - Second Reading:"). The
  // item's section is then "PARENT — Label", as for a consent heading's numbered subheadings
  // (Brazoria Co TX). Only where the section prints two labels or more (one row between items is
  // a note: "Close Public Hearing"), and never a person, a notice or an act.
  const isLabel = (r: Row): boolean => {
    if (r.matterId || !unnumbered(r.itemNumber) || isDecided(r) || seqOfRow(r) === null)
      return false;
    const title = titleOf(r).trim();
    const named = headingText(title);
    return (
      looksLikeRowHeading(title) &&
      !/:\s*\S/.test(title) &&
      !ATTENDANCE_NOTICE_RE.test(named) &&
      !isPersonLabel(title) &&
      !ACT_RE.test(named) &&
      !isCeremony(title) &&
      !isBreakTitle(title) &&
      !isTransition(title) &&
      !isSectionEnd(title, null) &&
      !CONTINUED_HEADING_RE.test(title) &&
      !NOTE_LABEL_RE.test(named) &&
      !PROCEDURE_LABEL_RE.test(named)
    );
  };
  // "End of Transportation" after the label "Transportation" ends it, and is no label itself.
  const labels: Row[] = [];
  for (const r of rows.filter(isLabel).sort((a, b) => seqOfRow(a)! - seqOfRow(b)!)) {
    const above = labels[labels.length - 1];
    if (!above || !isSectionEnd(titleOf(r), titleOf(above))) labels.push(r);
  }
  /** The rows each numbered heading heads (restartSections or numbering), for the label count. */
  const headedBy = new Map<Row, Row[]>();
  for (const r of rows) {
    if (!isItemNumber(r.itemNumber) || headers.has(r) || seqOfRow(r) === null) continue;
    const p = restart.parent.get(r) ?? byNumber.headerOf(r);
    if (p) headedBy.set(p, [...(headedBy.get(p) ?? []), r]);
  }
  const labelOf = (r: Row, parent: Row | null): string | null => {
    const at = seqOfRow(r);
    const pAt = parent ? seqOfRow(parent) : null;
    if (at === null || pAt === null || pAt >= at) return null;
    const last = Math.max(...(headedBy.get(parent!) ?? [r]).map((x) => seqOfRow(x)!));
    const within = labels.filter((l) => seqOfRow(l)! > pAt && seqOfRow(l)! < last);
    if (within.length < 2) return null;
    // The nearest label above the item, unless a numbered row is printed between them (the
    // label then belongs to that row's run).
    // An end marker between them ends the label too (Kane Co IL: "Transportation", its items,
    // "---END OF CONSENT AGENDA---", then items of the numbered heading alone).
    const nearest = within.filter((l) => seqOfRow(l)! < at).pop();
    if (!nearest) return null;
    const between = rows.some((x) => {
      const xAt = seqOfRow(x);
      return (
        xAt !== null &&
        xAt > seqOfRow(nearest)! &&
        xAt < at &&
        (isItemNumber(x.itemNumber)
          ? headers.has(x)
          : !x.matterId && isSectionEnd(titleOf(x), titleOf(nearest)))
      );
    });
    return between ? null : rowHeadingName(titleOf(nearest));
  };
  const sectionOf = (r: Row): string | null => {
    // Taken up outside the agenda, and numbered so (Coral Gables FL).
    if (/^non[- ]?agenda$/i.test(r.itemNumber?.trim() ?? "")) return null;
    const numbered = isItemNumber(r.itemNumber);
    // A row under a word heading ("PRES-1" under "PRES") is that heading's, not a restarted child
    // of the digit heading before it: restartSections does not read word numbers.
    const wordHead = numbered ? byNumber.headerOf(r) : null;
    const up =
      numbered && !(wordHead && byNumber.wordHeaders.has(wordHead))
        ? restart.parent.get(r)
        : undefined;
    const fromNumber = up
      ? titleOf(up).slice(0, MAX_TEXT) || null
      : numbered
        ? byNumber.sectionOf(r)
        : null;
    if (fromNumber) {
      const sub = !up && subheadingOf(r);
      if (sub) return sub;
      const label = labelOf(r, up ?? byNumber.headerOf(r));
      return label ? `${fromNumber} \u2014 ${label}`.slice(0, MAX_TEXT) : fromNumber;
    }
    // A numbered row sits only under an unnumbered heading, and a numbered row with no matter is
    // an act or heading of its own (Washoe "1. CALL TO ORDER" is not under the notices block).
    const h = running.headingOf.get(r);
    if (!h) return null;
    if (!numbered) return h.inner ?? h.outer;
    // A numbered row with no matter that is neither an act nor a heading itself is an item of
    // its section (Ann Arbor MI: "1 Policy Agenda Feedback and Discussion" under "UNFINISHED
    // BUSINESS"); "1. CALL TO ORDER" and "8. PUBLIC HEARING" are not.
    // Only under a section's own name: a meeting's title ("REGULAR SESSION") heads no act.
    const title = titleOf(r);
    if (r.matterId || running.restated.has(r)) return h.outer;
    // Only under a section's own name ("UNFINISHED BUSINESS"), never a meeting's title
    // ("REGULAR SESSION") or a body's ("BUDGET AND FINANCE COMMITTEE").
    return running.bareItems.has(r) &&
      SECTION_NAME_RE.test((h.outer ?? "").trim()) &&
      !ACT_RE.test(title.trim()) &&
      !looksLikeEmptySection(title)
      ? h.outer
      : null;
  };
  // Numbers that run on across headings stay as printed, when that leaves them unique (an agenda
  // that also restarts its numbers under some heading is prefixed throughout: "G.1", "D.23").
  // Only the items' numbers count: lettered headings repeated under each section ("A. Consent
  // Calendar Items" under "V.", "A. Items for Review" under "VI.") are dropped, so their letters
  // do not stop Newport Beach CA's 1.–17. from staying as printed.
  const children = [...restart.parent.keys()]
    .filter((r) => !headers.has(r))
    .map((r) => numberStem(r.itemNumber!).toLowerCase());
  const asPrinted = restart.continued && new Set(children).size === children.length;
  const numberOf = (r: Row): string | null => {
    const parentRow = restart.parent.get(r);
    const up =
      asPrinted || (parentRow && restart.decidedHeads.has(parentRow)) ? undefined : parentRow;
    return up ? `${numberStem(up.itemNumber!)}.${numberStem(r.itemNumber!)}` : r.itemNumber;
  };
  // A row with no agenda sequence is the minutes', not the agenda's: in an agenda whose rows have
  // one, such a row that records nothing (Dane Co's "CRC 2025 ANNUAL REPORT" document, attached in
  // the minutes) is not an agenda item. One that records a result stays: Round Rock's second-
  // reading adoption of H.1 is only on its minutes row.
  // A result is a pass flag or an action that decides (outcomeFromAction): an action name alone
  // is not one (Louisville's "amended" copies of agenda rows 4. and 5.; Annapolis's "Cosponsor
  // added"; audit docs/audits/agenda-items-2026-12.md).
  const sequenced = rows.some((r) => typeof r.raw.EventItemAgendaSequence === "number");
  const recordsResult = (r: Row) =>
    r.raw.EventItemPassedFlag === 1 ||
    r.raw.EventItemPassedFlag === 0 ||
    outcomeFromAction(str(r.raw.EventItemActionName)) !== null;
  const minutesOnly = (r: Row) =>
    sequenced && typeof r.raw.EventItemAgendaSequence !== "number" && !recordsResult(r);
  // A row the minutes add for a matter the agenda lists once is that item again, so it sits in the
  // item's section (Desk ruling 2026-12-22; blind readers failed "no section" in four checks). A
  // matter listed twice does not say which row it repeats.
  const agendaRowsOf = new Map<string, Row[]>();
  for (const r of rows)
    if (r.matterId && seqOfRow(r) !== null)
      agendaRowsOf.set(r.matterId, [...(agendaRowsOf.get(r.matterId) ?? []), r]);
  const sectionFor = (r: Row): string | null => {
    const own = sectionOf(r);
    if (own !== null || !r.matterId || seqOfRow(r) !== null) return own;
    const listed = agendaRowsOf.get(r.matterId) ?? [];
    if (listed.length !== 1) return null;
    // Moved, pulled or removed on the night ("Moved to Old Business", Columbia MO): the copy is
    // where it went, not where it was listed.
    const action = str(listed[0]!.raw.EventItemActionName) ?? "";
    if (/^(moved to (?!approv|adopt|amend)|removed\b|pulled\b)/i.test(action)) return null;
    // A consent block is voted as one: an item with a vote of its own was pulled from it, and the
    // minutes print it elsewhere (New Braunfels TX, Santa Clara CA).
    const section = sectionOf(listed[0]!);
    return /\bconsent\b/i.test(section ?? "") ? null : section;
  };
  const items: ParsedAgendaItem[] = [];
  let dropped = 0;
  for (const row of rows) {
    const e = row.raw;
    const id = typeof e.EventItemId === "number" ? String(e.EventItemId) : null;
    const title = plainText(e.EventItemTitle) ?? str(e.EventItemMatterName, MAX_TITLE);
    const numbered = isItemNumber(row.itemNumber);
    const howTo = !row.matterId && !isDecided(row) && isAttendanceLine(title ?? "");
    if (
      !id ||
      !title ||
      headers.has(row) ||
      (!row.matterId && !numbered) ||
      minutesOnly(row) ||
      howTo
    ) {
      dropped++;
      continue;
    }
    const flag = e.EventItemPassedFlag;
    const action = str(e.EventItemActionName);
    // The pass flag decides; with none, a consent item's result is in its action text only. A
    // passing motion to hold, table, continue or refer the item decides nothing about it
    // (Milwaukee: flag 1, "HELD TO CALL OF THE CHAIR").
    const fromAction = flag === 1 || flag === 0 ? null : outcomeFromAction(action);
    const outcome: AgendaItemOutcome | null =
      flag === 1
        ? isDeferralAction(action)
          ? null
          : "passed"
        : flag === 0
          ? "failed"
          : fromAction;
    const attachments: ParsedAgendaAttachment[] = [];
    const seen = new Set<string>();
    for (const a of Array.isArray(e.EventItemMatterAttachments)
      ? e.EventItemMatterAttachments
      : []) {
      const r = obj(a);
      const aid = typeof r.MatterAttachmentId === "number" ? String(r.MatterAttachmentId) : null;
      const url = httpsUrl(r.MatterAttachmentHyperlink);
      if (!aid || seen.has(aid) || attachments.length >= MAX_ITEM_ATTACHMENTS) continue;
      if (r.MatterAttachmentShowOnInternetPage === false) continue;
      seen.add(aid);
      attachments.push({
        vendorAttachmentId: aid,
        label: str(r.MatterAttachmentName),
        url,
      });
    }
    const seq = e.EventItemAgendaSequence;
    items.push({
      vendorItemId: id,
      itemNumber: numbered ? numberOf(row) : null,
      sequence: typeof seq === "number" && Number.isInteger(seq) ? seq : null,
      section: sectionFor(row),
      title,
      matterId: row.matterId,
      matterFile: str(e.EventItemMatterFile, 100),
      matterType: str(e.EventItemMatterType, 200),
      matterStatus: str(e.EventItemMatterStatus, 200),
      action: str(e.EventItemActionName),
      outcome,
      outcomeRaw: fromAction
        ? `action: ${action}`.slice(0, MAX_TEXT)
        : outcome
          ? (str(e.EventItemPassedFlagName, 100) ?? String(flag))
          : null,
      votes: [],
      attachments,
    });
    if (items.length >= MAX_AGENDA_ITEMS) break;
  }
  return { items, dropped, recognized: true };
}

/** Legistar `GET /v1/<client>/eventitems/<id>/votes`: one roll call, motion_seq 0. */
export function parseLegistarVotes(text: string): ParsedAgendaVote[] {
  const data = parseJson(text);
  if (!Array.isArray(data)) throw new AgendaParseError("Legistar votes must be an array");
  const votes: ParsedAgendaVote[] = [];
  const seen = new Set<string>();
  for (const r of data) {
    const v = obj(r);
    const name = str(v.VotePersonName, 200);
    const raw = str(v.VoteValueName, 100);
    // A member listed with no value cast nothing we can report.
    if (!name || !raw || seen.has(name) || votes.length >= MAX_MOTION_VOTES) continue;
    seen.add(name);
    const src = v.VoteEventItemId;
    votes.push({
      motionSeq: 0,
      motion: null,
      personName: name,
      vote: normalizeVote(raw),
      voteRaw: raw,
      sourceItemId:
        (typeof src === "number" && Number.isSafeInteger(src)) ||
        (typeof src === "string" && /^\d{1,12}$/.test(src.trim()))
          ? String(src).trim()
          : null,
    });
  }
  return votes;
}

/** A Legistar person id as a string: a positive safe integer (number or digits), else null. */
function legistarPersonId(v: unknown): string | null {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === "string" && /^\d{1,12}$/.test(v.trim()) && Number(v) > 0) return v.trim();
  return null;
}

/**
 * Each member of a raw Legistar votes answer -> their VotePersonId (null when the answer gives
 * none). Names are shaped exactly as parseLegistarVotes shapes them, so they equal
 * agenda_item_votes.person_name. The first id given for a name wins, as the first vote does there.
 */
export function legistarVotePersonIds(text: string): Map<string, string | null> {
  const data = parseJson(text);
  if (!Array.isArray(data)) throw new AgendaParseError("Legistar votes must be an array");
  const out = new Map<string, string | null>();
  for (const r of data) {
    const v = obj(r);
    const name = str(v.VotePersonName, 200);
    if (!name || out.has(name)) continue;
    out.set(name, legistarPersonId(v.VotePersonId));
  }
  return out;
}

/**
 * The movers and seconders of a raw Legistar items answer, with their person ids
 * (EventItemMoverId / EventItemSeconderId): one entry per distinct (name, id), named people only.
 */
export function legistarItemPeople(text: string): { name: string; personId: string | null }[] {
  const data = parseJson(text);
  if (!Array.isArray(data)) throw new AgendaParseError("Legistar event items must be an array");
  const seen = new Map<string, { name: string; personId: string | null }>();
  for (const r of data) {
    const raw = obj(r);
    for (const [nameKey, idKey] of [
      ["EventItemMover", "EventItemMoverId"],
      ["EventItemSeconder", "EventItemSeconderId"],
    ] as const) {
      const name = str(raw[nameKey], 200);
      if (!name) continue;
      const personId = legistarPersonId(raw[idKey]);
      const key = `${name}\u0000${personId ?? ""}`;
      if (!seen.has(key)) seen.set(key, { name, personId });
    }
  }
  return [...seen.values()];
}

/**
 * The class of a Legistar vote read for `requestedItemId` (AGENDA_VOTE_ATTRIBUTIONS).
 * `meetingItemIds` holds the vendor item ids we store for the requested item's meeting, live or
 * superseded. An answer that names no source item is taken as the requested item's own.
 */
export function classifyVoteSource(
  requestedItemId: string,
  sourceItemId: string | null | undefined,
  meetingItemIds: ReadonlySet<string>,
): AgendaVoteAttribution {
  if (sourceItemId === null || sourceItemId === undefined || sourceItemId === requestedItemId) {
    return "direct";
  }
  return meetingItemIds.has(sourceItemId) ? "inherited" : "misattributed";
}

/** Every EventItemId of a raw Legistar items answer, rows the parser drops included. */
export function legistarEventItemIds(text: string): string[] {
  try {
    const data: unknown = JSON.parse(text);
    if (!Array.isArray(data)) return [];
    return data
      .map((r) => obj(r).EventItemId)
      .filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id))
      .map(String);
  } catch {
    return [];
  }
}

/**
 * Latest loaded items answer (R2 key) of each meeting, by the agenda_items_load runs: its rows
 * include those the parser does not store (an unnumbered consent block that records the motion
 * and roll call, headings, minutes rows), which are still the meeting's items.
 */
async function latestItemsAnswers(
  db: D1Database,
  meetingIds: number[],
): Promise<Map<number, string>> {
  if (meetingIds.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT subject_id, r2_key FROM (
         SELECT f.subject_id, s.r2_key,
                ROW_NUMBER() OVER (PARTITION BY f.subject_id ORDER BY f.id DESC) rn
         FROM flow_runs f JOIN source_snapshots s ON s.id = json_extract(f.detail, '$.snapshotId')
         WHERE f.flow = ?1 AND f.status = 'loaded' AND f.method = 'items'
           AND f.subject_id IN (SELECT 'meeting:' || value FROM json_each(?2)))
       WHERE rn = 1`,
    )
    .bind(AGENDA_ITEMS_FLOW, JSON.stringify(meetingIds))
    .all<{ subject_id: string; r2_key: string }>();
  return new Map(results.map((r) => [Number(r.subject_id.slice("meeting:".length)), r.r2_key]));
}

/** The meeting's items for classifyVoteSource: stored ones plus every row of its latest answer. */
async function addAnswerItemIds(bucket: R2Bucket, r2Key: string | undefined, into: Set<string>) {
  if (!r2Key) return;
  try {
    const body = await bucket.get(r2Key);
    if (body) for (const id of legistarEventItemIds(await body.text())) into.add(id);
  } catch {
    // Stored items alone then: a roll call on a dropped row reads as misattributed, never lost.
  }
}

/** A roll call's non-direct votes by class, for flow_runs detail (empty when all are direct). */
function attributionCounts(rows: { attribution?: AgendaVoteAttribution }[]): {
  inherited?: number;
  misattributed?: number;
} {
  const n = (a: AgendaVoteAttribution) => rows.filter((r) => r.attribution === a).length;
  const inherited = n("inherited");
  const misattributed = n("misattributed");
  return {
    ...(inherited > 0 ? { inherited } : {}),
    ...(misattributed > 0 ? { misattributed } : {}),
  };
}

function httpsUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

// ── CivicClerk ──────────────────────────────────────────────────────────────────────────────

/**
 * CivicClerk `GET https://<tenant>.api.civicclerk.com/v1/Meetings/<agendaId>` (checked on Larimer
 * Co and Parker CO 2026-12-02): a tree of agenda objects. Sections (isSection, or rows with
 * children and no file number) give the heading; a non-section row with a file number
 * (agendaObjectItemNumber, "2026-2825") or an outline number is an item. After minutes,
 * minutesItemVotes lists each motion with passFail (1 = passed) and the names voting yes, no and
 * abstain. Item files come only as signed links that expire within a day, so their names and ids
 * are kept with no url.
 */
export function parseCivicClerkAgenda(text: string): ParsedAgenda {
  const data = obj(parseJson(text));
  if (!Array.isArray(data.items)) throw new AgendaParseError("CivicClerk meeting must have items");
  const parsed = civicClerkAgenda(data.items, false);
  // An agenda that numbers and files nothing (San Francisco's Health Commission committees) lists no
  // item by the rules above: there every named row with nothing under it is one, with no number.
  return parsed.items.length > 0 ? parsed : civicClerkAgenda(data.items, true);
}

function civicClerkAgenda(rows: unknown[], bare: boolean): ParsedAgenda {
  const items: ParsedAgendaItem[] = [];
  const headings = new Map<ParsedAgendaItem, Heading | null>();
  const votedHeads = new Set<ParsedAgendaItem>();
  const notItems: string[] = [];
  const unlisted = new Map<string, DropReason>();
  let dropped = 0;
  // Some boards build the whole agenda as numbered section rows with nothing under them (Parker
  // CO's advisory boards: "I. Call to Order", "IV. Committee Reports"): those rows are its items.
  // In an agenda that has real sections, an empty section ("PUBLIC COMMENTS", Lenoir NC's "IV.
  // Requests and Petitions of Citizens") is a heading printed with nothing under it this time.
  // A real section holds at least one row that becomes an item (an outline or file number); a
  // section holding only document labels ("Staff memo") does not make the agenda sectioned.
  const holdsItems = (kids: unknown[]): boolean =>
    kids.some((raw) => {
      const k = obj(raw);
      return (
        str(k.agendaObjectItemOutlineNumber, 24) !== null ||
        str(k.agendaObjectItemNumber, 100) !== null
      );
    });
  const hasSections = (list: unknown[]): boolean =>
    list.some((raw) => {
      const x = obj(raw);
      const kids = Array.isArray(x.childItems) ? x.childItems : [];
      return (
        kids.length > 0 &&
        (((x.isSection === 1 || x.isSection === true) && holdsItems(kids)) || hasSections(kids))
      );
    });
  const sectioned = hasSections(rows);
  // Some templates print one file number on many rows (Warren Co VA: 2026-536 on ten), headings
  // included: beside a section's name it says nothing about the row.
  const fileUses = new Map<string, number>();
  const countFiles = (list: unknown[]): void => {
    for (const x of list.map(obj)) {
      const no = str(x.agendaObjectItemNumber, 100);
      if (no) fileUses.set(no, (fileUses.get(no) ?? 0) + 1);
      if (Array.isArray(x.childItems)) countFiles(x.childItems);
    }
  };
  countFiles(rows);
  // A consent motion recorded on a section ("Approve Consent Agenda Items 4A through 4J") decides
  // every item under it that has no motion of its own: they inherit its result and named votes. Of
  // several, or of one that leaves items out, each item takes only those on it (consent-motions.ts).
  // Other section motions ("Close the public hearing") decide nothing about the items under them.
  const motionsOf = (x: Record<string, unknown>): unknown[] =>
    Array.isArray(x.minutesItemVotes) ? x.minutesItemVotes : [];
  const consentMotions = (x: Record<string, unknown>): unknown[] => {
    const ms = motionsOf(x);
    return ms.some((m) => /\bconsent\b/i.test(str(obj(m).motionName) ?? "")) ? ms : [];
  };
  type Inherited = (number: string | null) => unknown[];
  /** The outline numbers of the rows under a row, as the walk below gives them. */
  const numbersUnder = (rows: unknown[], outline: string | null): string[] =>
    rows.flatMap((raw) => {
      const x = obj(raw);
      const own = str(x.agendaObjectItemOutlineNumber, 24);
      const stem = own ? numberStem(own) : null;
      const number = stem ? civicClerkNumber(outline, stem) : null;
      const kids = Array.isArray(x.childItems) ? x.childItems : [];
      return [...(number ? [number] : []), ...numbersUnder(kids, number)];
    });
  const decidedUnder = (rows: unknown[]): boolean =>
    rows.some((raw) => {
      const x = obj(raw);
      return motionsOf(x).length > 0 || (Array.isArray(x.childItems) && decidedUnder(x.childItems));
    });
  const inheritFrom = (
    ms: unknown[],
    section: string | null,
    numbers: string[],
    decidedBelow = false,
  ): Inherited =>
    consentMotionsFor(ms, (m) => str(obj(m).motionName), section, numbers, decidedBelow);
  const walk = (
    list: unknown[],
    heading: Heading | null,
    outline: string | null,
    inherited: Inherited,
    underItem: boolean,
  ): void => {
    // The letters this list's rows already print ("b" of "b."): a row's run-on lines never take one.
    const section = heading?.name ?? null;
    const siblingStems = new Set(
      list
        .map((raw) => str(obj(raw).agendaObjectItemOutlineNumber, 24))
        .filter((n): n is string => n !== null)
        // "4d" (Brookline MA) prints the letter "d" run onto its parent's number.
        .flatMap((n) => {
          const stem = numberStem(n).toLowerCase();
          return [stem, stem.replace(/^\d+[.-]?/, "")];
        }),
    );
    for (const raw of list) {
      const x = obj(raw);
      const kids = Array.isArray(x.childItems) ? x.childItems : [];
      const name = civicClerkName(x.agendaObjectItemName);
      const fileNo = str(x.agendaObjectItemNumber, 100);
      const own = str(x.agendaObjectItemOutlineNumber, 24);
      const ownStem = own ? numberStem(own) : null;
      const number = ownStem ? civicClerkNumber(outline, ownStem) : null;
      const itemLike = kids.length === 0 && (bare || (own !== null && !sectioned));
      const isSection =
        ((x.isSection === 1 || x.isSection === true) && !itemLike) ||
        (kids.length > 0 && (!fileNo || civicClerkGroupRow(x, kids)));
      // A row with nothing under it and a motion of its own records a decision: an item, never an
      // empty heading (Hilton Head SC's "8. Adjournment" section row with its motion to adjourn),
      // as Legistar's decided rows. A section over items keeps heading them: its consent motion is
      // theirs (inherited below), and "Close the public hearing" decides none of them.
      const ownMotions = motionsOf(x);
      const childless = kids.every((k) => obj(k).isDeleted === true);
      const decided =
        childless &&
        (ownMotions.length > 0 || (typeof x.passFail === "number" && x.passFail !== 0));
      const id = typeof x.id === "number" ? String(x.id) : null;
      const leaveOut = (reason: DropReason) => {
        dropped++;
        if (id) unlisted.set(id, reason);
      };
      if (x.isDeleted === true) {
        leaveOut("deleted");
        // The rows under it go with it.
        const under = (rows: unknown[]): void => {
          for (const k of rows.map(obj)) {
            if (typeof k.id === "number") unlisted.set(String(k.id), "deleted");
            if (Array.isArray(k.childItems)) under(k.childItems);
          }
        };
        under(kids);
        continue;
      }
      // Under an item (not a section), a row with no outline number is a document label or note
      // ("Applicant Comments" under Huerfano Co's 4.a), not an agenda item.
      // A row that records a decision stays with no number too, there and at the top ("Agenda Order",
      // Gulfport MS, 6 to 1): its vote is public record. So does a top-level or section row with
      // nothing under it that carries a published file or, in a section row, a file number ("XIV.
      // Executive Session ...", filed 2026-566): the clerk filed it as business, where a bare "PUBLIC
      // COMMENTS" is a heading with nothing under it. A section's name beside a file number that other
      // rows carry too ("New Business") stays a heading.
      const ownFileNo =
        fileNo !== null && ((fileUses.get(fileNo) ?? 0) < 2 || !looksLikeEmptySection(name));
      const filed = childless && (ownFileNo || civicClerkHasFiles(x));
      const heads = isSection && !decided && !filed;
      // A row the platform files under an item, with a file number or files of its own: a resolution
      // (Asbury Park NJ) or an exhibit (Fishers IN), listed under that item with no number.
      const nested = underItem && !own && (fileNo !== null || civicClerkHasFiles(x));
      const unnumberedRow =
        !decided && !bare && ((!fileNo && !own && !filed) || (underItem && !own && !nested));
      if (heads || !id || !name || unnumberedRow) {
        leaveOut(heads ? "heading" : !name ? "no_name" : underItem && !own ? "note" : "no_number");
      } else if (
        !decided &&
        !(nested && civicClerkHasFiles(x)) &&
        kids.length === 0 &&
        civicClerkFileLabel(x, name, ownStem)
      ) {
        // A section's file, filed as a row of its own (Limestone Co TX: "5.a Exhibit" under "5.
        // Citizen's Comments"; audit docs/audits/agenda-items-2026-12.md).
        leaveOut("file_label");
        if (id) notItems.push(id);
      } else if (
        !decided &&
        // A pointer row that carries the agenda's files stays an item: its files are the agenda.
        ((isAgendaPlaceholder(name) && !civicClerkHasFiles(x)) ||
          (kids.length === 0 && !own && civicClerkTemplateHeading(x)) ||
          (kids.length === 0 && civicClerkBlankRow(x, name)))
      ) {
        // The vendor audit (docs/audits/2026-12-vendor-handcheck.md): Chaffee Co CO's lone "A. See
        // Uploaded Agenda" row, and Clifton NJ's department headings ("Legal", "Miscellaneous")
        // that its template prints under every section, each with a file number and nothing else.
        leaveOut("placeholder");
        notItems.push(id);
      } else if (items.length < MAX_AGENDA_ITEMS) {
        const itsMotions = ownMotions;
        const split =
          kids.length === 0 && ownStem !== null && number !== null
            ? civicClerkLetteredLines(x.agendaObjectItemName, ownStem, siblingStems)
            : null;
        const title = split?.title ?? civicClerkFullName(x.agendaObjectItemName) ?? name;
        const item = civicClerkItem(
          x,
          id,
          title,
          fileNo,
          number,
          section,
          itsMotions.length > 0 ? itsMotions : inherited(number),
        );
        items.push(item);
        headings.set(item, heading);
        // The lines the row's name folds in (tasks/odw-agenda-lettered-lines): each its own item,
        // with no file, attachments or motion of its own (the row's motion stays the row's). Lines
        // under the row's own text are its children ("9." over "9.a"), and take a consent motion
        // the row records, as rows under it do; lines that run on from the row's own letter are
        // its siblings ("8.c" then "8.d") and take what the row would inherit.
        if (split) {
          const mine = split.under ? consentMotions(x) : [];
          const lineNumber = (letter: string) =>
            civicClerkNumber(split.under ? number : outline, letter);
          const lineMotions =
            mine.length > 0
              ? inheritFrom(
                  mine,
                  number,
                  split.lines.map((l) => lineNumber(l.letter)),
                )
              : inherited;
          const lineRow = { sortOrder: x.sortOrder };
          for (const line of split.lines) {
            if (items.length >= MAX_AGENDA_ITEMS) break;
            const lineItem = civicClerkItem(
              lineRow,
              `${id}:${line.letter}`,
              line.title,
              null,
              lineNumber(line.letter),
              split.under ? stripPlatformTokens(title) || title : section,
              lineMotions(lineNumber(line.letter)),
            );
            items.push(lineItem);
            // Lines under the row's text have the row as their section, and it is listed.
            if (!split.under) headings.set(lineItem, heading);
          }
        }
      }
      if (kids.length > 0) {
        const at = items.length;
        const mine = consentMotions(x);
        // Rows nested under an item sit under that item as the agenda prints them (Amarillo's
        // "4.1" under "4. Discussion Items", not the outer "Call to Order").
        const from =
          mine.length > 0
            ? inheritFrom(mine, number, numbersUnder(kids, number), decidedUnder(kids))
            : inherited;
        const given = new Set<unknown>();
        const giving: Inherited = (n) => {
          const ms = from(n);
          for (const m of ms) given.add(m);
          return ms;
        };
        walk(kids, name ? { name, id, outer: heading } : heading, number, giving, !isSection);
        // A heading's own vote that no row under it took ("Approve" on a consent agenda, "Close the
        // public hearing") is listed on the heading itself, as published. It says nothing of the
        // rows under it: they name the heading as their section and get no result from it.
        const left = ownMotions.filter((m) => !given.has(m) && civicClerkSaysVote(m));
        const flagged = ownMotions.length === 0 && typeof x.passFail === "number" && !!x.passFail;
        if (isSection && !decided && id && name && (left.length > 0 || flagged)) {
          if (items.length >= MAX_AGENDA_ITEMS) continue;
          const row = left.length === ownMotions.length ? x : { ...x, passFail: 0 };
          const title = civicClerkFullName(x.agendaObjectItemName) ?? name;
          const head = civicClerkItem(row, id, title, fileNo, number, section, left);
          items.splice(at, 0, head);
          headings.set(head, heading);
          votedHeads.add(head);
          if (unlisted.delete(id)) dropped--;
        }
      }
    }
  };
  walk(rows, null, null, () => [], false);
  return {
    items: inAgendaOrder(withOuterHeadings(items, headings, votedHeads)),
    dropped,
    recognized: true,
    notItems,
    unlisted,
  };
}

/** A row that heads others, and the one it sits under. */
interface Heading {
  name: string;
  id: string | null;
  outer: Heading | null;
}

/**
 * One section name is kept per item, the nearest. Where that leaves an outer heading's text nowhere
 * in the meeting ("Liquor Licenses" over "1. Renewals" over the renewals), the section reads both,
 * in the source's own words: "Liquor Licenses: 1. Renewals" (chief's ruling, 2026-12-24).
 */
function withOuterHeadings(
  items: ParsedAgendaItem[],
  headings: ReadonlyMap<ParsedAgendaItem, Heading | null>,
  /** Headings listed for a vote or files of their own: still named over the rows under them. */
  heads: ReadonlySet<ParsedAgendaItem>,
): ParsedAgendaItem[] {
  const rows = items.filter((i) => !heads.has(i));
  const ids = new Set(rows.map((i) => i.vendorItemId));
  const fold = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const shown = new Set(rows.flatMap((i) => [fold(i.title), fold(i.section ?? "")]));
  return items.map((item) => {
    let section = item.section;
    const added = new Set<string>();
    for (let h = headings.get(item)?.outer; h && section !== null; h = h.outer) {
      const name = h.name.slice(0, MAX_TEXT);
      const key = fold(name);
      if ((h.id !== null && ids.has(h.id)) || shown.has(key) || added.has(key)) continue;
      // "CONSENT AGENDA - TRAFFIC" under "CONSENT AGENDA" names it already.
      if (fold(section).startsWith(`${key} `)) continue;
      added.add(key);
      section = `${name.replace(/[\s:]+$/, "")}: ${section}`;
    }
    return section === item.section ? item : { ...item, section };
  });
}

/**
 * CivicClerk's sortOrder counts within one heading: the rows under "6. Consent Agenda" can carry
 * lower numbers than those under "2. Presentations", or start again at 1 (700 of 1,698 stored
 * answers, 2026-12). The answer's tree is the order the agenda prints. Items come here in tree
 * order: where their sortOrder rises all the way it is kept, else every item of the meeting gets
 * its place in the agenda (1, 2, 3 ...), so sorting by sequence gives the answer's own order. Where
 * the platform gives two rows of one heading the same sortOrder, that is the order it lists them in,
 * which their printed numbers can contradict (11 of those answers).
 */
function inAgendaOrder(items: ParsedAgendaItem[]): ParsedAgendaItem[] {
  const rises = items.every((it, i) => {
    const before = i === 0 ? -Infinity : (items[i - 1]?.sequence ?? null);
    return it.sequence !== null && before !== null && it.sequence > before;
  });
  return rises ? items : items.map((it, i) => ({ ...it, sequence: i + 1 }));
}

/**
 * A row that only points to the agenda kept elsewhere: "See Uploaded Agenda" (74 CivicClerk rows
 * in the vendor audit), "See attachments for agenda and packet. This agenda is posted on behalf
 * of ...". A title that only mentions an attachment ("Liquor License Renewals: see attached
 * list") is an item.
 */
const AGENDA_PLACEHOLDER_RE =
  /^(?:please\s+)?see\s+(?:the\s+)?(?:(?:uploaded|attached|posted)\s+agenda(?:\s+packet)?\.?$|attachments?\s+for\s+(?:the\s+)?(?:full\s+)?agenda\b)/i;

export function isAgendaPlaceholder(title: string | null): boolean {
  return title !== null && AGENDA_PLACEHOLDER_RE.test(title.trim());
}

/** Most words in a CivicClerk template heading (Clifton NJ's longest: "Tax Collector"). */
const MAX_HEADING_WORDS = 4;

/**
 * Words that make a short underlined CivicClerk row an item, not a department heading: it names
 * something the meeting receives. North Ridgeville OH's correspondence line
 * "<u>Administrative Approvals</u>" (the approvals staff granted, reported to the Planning
 * Commission) has a file number and nothing else, as Clifton NJ's headings ("Legal",
 * "Administration") do; its title is what tells them apart (tasks/odw-civicclerk-heading-exclusion).
 */
const ITEM_WORD_RE =
  /\b(?:approvals?|reports?|minutes|correspondence|proclamations?|appointments?|presentations?|petitions?)\b/i;

/** Inline wrappers a CivicClerk name may carry around its text (font size, colour, emphasis). */
const NAME_WRAPPER_RE = /<\/?(?:span|font|strong|b|em|i|p)\b[^>]*>|&nbsp;/gi;

/**
 * A CivicClerk row that is a heading from the agenda template, not an item: its whole name is
 * underlined ("<span style=...><u>Legal</u></span>", Clifton NJ), it names nothing the meeting
 * receives (ITEM_WORD_RE), and it has no description, no content, no published file and no motion. The caller also requires no outline number and no
 * rows under it. An underlined row carrying any of those is an item.
 */
function civicClerkTemplateHeading(x: Record<string, unknown>): boolean {
  if (civicClerkHasFiles(x)) return false;
  const raw = typeof x.agendaObjectItemName === "string" ? x.agendaObjectItemName : "";
  const bare = raw
    .slice(0, MAX_TEXT * 2)
    .replace(NAME_WRAPPER_RE, "")
    .trim();
  // A heading is a department's name, a few words with no number ("Legal", "Tax Collector"): an
  // underlined resolution or a numbered matter is an item.
  const inner = /^<u\b[^>]*>([^<]*)<\/u>$/i.exec(bare)?.[1]?.trim();
  if (!inner || /\d/.test(inner) || inner.split(/\s+/).length > MAX_HEADING_WORDS) return false;
  // A department's name, not a line the meeting receives. Words that also name an office or a
  // template's section ("Communications", "Claims", "Resolutions") are left out on purpose.
  if (ITEM_WORD_RE.test(inner)) return false;
  return !plainText(x.agendaObjectItemDescription) && !plainText(x.agendaObjectItemHtmlContent);
}

/**
 * A CivicClerk row named with no letter or digit ("______", "."), with no description, content or
 * published file: a blank line of the agenda template, not an item (Watertown MA prints none of
 * them; 241 backfill mismatches missed only such a row, crosscheck-v2). The caller also requires
 * no rows under it and no motion.
 */
function civicClerkBlankRow(x: Record<string, unknown>, name: string): boolean {
  if (/[\p{L}\p{N}]/u.test(name) || civicClerkHasFiles(x)) return false;
  return !plainText(x.agendaObjectItemDescription) && !plainText(x.agendaObjectItemHtmlContent);
}

/**
 * A CivicClerk row that groups numbered rows under a section and decides nothing itself: St.
 * Lucie Co FL's department rows ("11.A PLANNING & DEVELOPMENT SERVICES" over "1.", "2.", ...),
 * Grove City OH's "C.1 City of Grove City" over the positions it appoints. It has a file number
 * (so it is not taken for a section by its shape) but no motion, no result, no published file, no
 * description or content, every row under it is numbered or filed, and its name is a heading's:
 * ALL CAPS or a few words with no digit. A row with any of those, or a sentence for a name
 * (Amarillo TX's "4. Discussion Items - City Council will discuss"), stays an item over its rows.
 */
function civicClerkGroupRow(x: Record<string, unknown>, kids: unknown[]): boolean {
  const motions = Array.isArray(x.minutesItemVotes) ? x.minutesItemVotes : [];
  if (motions.length > 0 || (typeof x.passFail === "number" && x.passFail !== 0)) return false;
  if (civicClerkHasFiles(x)) return false;
  if (plainText(x.agendaObjectItemDescription) || plainText(x.agendaObjectItemHtmlContent))
    return false;
  const live = kids.map(obj).filter((k) => k.isDeleted !== true);
  if (civicClerkHeadsLooseRows(x, live)) return true;
  // Every row under it is numbered: an outline number, or a name that starts with an outline
  // mark (Grove City's "a. Electric Service Technician"). A file number alone is no proof: rows
  // under an item that carry only one are its labels (Huerfano Co's "Applicant Comments").
  if (
    live.length === 0 ||
    !live.every(
      (k) =>
        str(k.agendaObjectItemOutlineNumber, 24) !== null ||
        OUTLINE_MARK_NAME_RE.test(civicClerkName(k.agendaObjectItemName) ?? ""),
    )
  )
    return false;
  // "1. Renewals" (Adams Co CO): the mark is the row's, not a number in its name.
  const printed = civicClerkName(x.agendaObjectItemName) ?? "";
  const name = printed.replace(OUTLINE_MARK_NAME_RE, "");
  // Over nothing but file labels the row would vanish with its text: it stays an item.
  if (name === "" || (name !== printed && !live.some(becomesItem))) return false;
  return (
    looksLikeHeading(name) ||
    (!/\d/.test(name) && name.split(/\s+/).length <= MAX_HEADING_WORDS) ||
    // A longer name that can only head a list. One of the rows under it must be an item with
    // nothing below, so the name stays on the page as that item's section, and say what it is
    // about: "a. Administration" under "the following budget amendments:" means nothing alone.
    (GROUP_LEAD_RE.test(name) &&
      live.some(
        (k) =>
          becomesItem(k) &&
          (civicClerkName(k.agendaObjectItemName) ?? "").split(/\s+/).length > MAX_LABEL_WORDS,
      ))
  );
}

/**
 * A name of more than MAX_HEADING_WORDS words that heads the rows under it: "Consent Agenda (Items
 * 1-9)", "Report from the Public Safety Committee", "Consider the following special event permits:".
 * One act is no list: "Consent Item: Approve ...", "Consent Agenda Item 4 - ...", "with the
 * following firm:".
 */
const GROUP_LEAD_RE =
  /^(?:all )?(?:consent (?:agenda|calendar|items)\b(?! item\b)|reports? (?:from|of) (?:the )?(?:[a-z&,-]+ ){1,5}(?:committee|commission|board)$)|^[^\d]*\b(?:following(?:\b[^\d.;]*s)?|as follows) ?:$/i;

/** Under a lead-in, a row of at most this many words may be only an office's name. */
const MAX_LABEL_WORDS = 3;

/** A row with nothing under it that the walk lists as an item: named, filed or numbered, no label. */
function becomesItem(k: Record<string, unknown>): boolean {
  const name = civicClerkName(k.agendaObjectItemName);
  const own = str(k.agendaObjectItemOutlineNumber, 24);
  const kids = Array.isArray(k.childItems) ? k.childItems : [];
  return (
    typeof k.id === "number" &&
    name !== null &&
    (own !== null || str(k.agendaObjectItemNumber, 100) !== null) &&
    kids.length === 0 &&
    !(k.isSection === 1 || k.isSection === true) &&
    !civicClerkFileLabel(k, name, own ? numberStem(own) : null) &&
    !civicClerkBlankRow(k, name) &&
    !civicClerkTemplateHeading(k) &&
    !isAgendaPlaceholder(name)
  );
}

/** What a section of loose rows is called: a kind of business, or the office that brings it. */
const LOOSE_SECTION_WORD =
  "(?:minutes|bills|claims|resolutions|ordinances|proclamations|appointments|re-?appointments|" +
  "petitions|communications|correspondence|contracts|agreements|bids|grants|permits|licenses|" +
  "renewals|public hearings|presentations|personnel|policy|legislation|finance|budget|engineering|" +
  "public works|streets|utilities|parks|recreation|planning|zoning|community development|" +
  "public safety|administration|human resources|(?:city|town|village|county|deputy (?:city|town)) " +
  "(?:clerk|manager|attorney|administrator))";

/**
 * A closed list, not any short name: under "Safety/pedestrian traffic signals" or "Signs and
 * handouts" an unnumbered row was a note on the matter (read by hand, 2026-12-24).
 */
const LOOSE_HEADING_RE = new RegExp(
  "^(?:(?:any )?other(?: items| business)?(?: ?[-–—] ?consent)?|consent(?: agenda| calendar| items)?|" +
    "(?:new|old|unfinished|additional|general) business|" +
    "from the (?:mayor|council|board|city manager|town manager|village manager|administrator)|" +
    "(?:mayor|county executive|county board chair|board chair)['’]s appointments?|" +
    `${LOOSE_SECTION_WORD}(?:(?:, and |, | and | & )${LOOSE_SECTION_WORD})*):?$`,
  "i",
);

/** An unnumbered row that explains, instructs or names a paper instead of naming business. */
const LOOSE_NOTE_RE =
  /^(?:notes?\b|notice\b|in accordance|pursuant|please|the public|members of|public comment|this |if you |(?:applicant|staff) (?:comments?|presentation|report)$|presentation slides?$|exhibit \w{1,3}$)/i;

/**
 * A short heading over rows with a file number and no outline number: "Other –
 * Consent" over "Ordinance No. 1068: ...", "Bills & Claims" over "Warrant Register: ...". Taken for
 * an item, it made the parser drop those rows as its labels, and the real business with them.
 */
function civicClerkHeadsLooseRows(
  x: Record<string, unknown>,
  live: Record<string, unknown>[],
): boolean {
  const name = civicClerkName(x.agendaObjectItemName) ?? "";
  if (!LOOSE_HEADING_RE.test(name.replace(OUTLINE_MARK_NAME_RE, "")) || live.length === 0)
    return false;
  return live.every(
    (k) =>
      str(k.agendaObjectItemOutlineNumber, 24) === null &&
      becomesItem(k) &&
      !LOOSE_NOTE_RE.test(civicClerkName(k.agendaObjectItemName) ?? ""),
  );
}

/** A name that starts with an outline mark: "a. Electric Service Technician", "2) Police Officer". */
const OUTLINE_MARK_NAME_RE = /^\s*(?:[a-z]|[0-9]{1,2}|[ivx]{1,4})[.)]\s/i;

/**
 * The whole name of a file label: "Exhibit", "Attachments", "Staff Report", "Staff memo". "Staff
 * Reports" (plural) is left out: agendas print it as the item where staff report (replay of 200
 * CivicClerk answers: "7.A Staff Reports" under "Staff Reports").
 */
const FILE_LABEL_RE =
  /^(?:exhibits?|attachments?|staff (?:report|memos?|memorandum)|backup(?: material)?|supporting documents?)\.?$/i;

/**
 * A CivicClerk row that only labels a file (FILE_LABEL_RE), numbered at most with a single letter
 * of its own ("a."), with no description or content. The caller also requires no rows under it
 * and no motion.
 */
function civicClerkFileLabel(
  x: Record<string, unknown>,
  name: string,
  ownStem: string | null,
): boolean {
  // A row with text of its own ("Monthly report from the Town Manager ...") is an item.
  if (plainText(x.agendaObjectItemDescription) || plainText(x.agendaObjectItemHtmlContent))
    return false;
  return FILE_LABEL_RE.test(name.trim()) && (ownStem === null || /^[A-Za-z]$/.test(ownStem));
}

/** Whether a CivicClerk row carries a published file (kept with an item, so never dropped). */
function civicClerkHasFiles(x: Record<string, unknown>): boolean {
  const files = Array.isArray(x.attachmentsList) ? x.attachmentsList : [];
  return files.some((a) => {
    const r = obj(a);
    return r.isPublished !== false && r.isDeleted !== true;
  });
}

/**
 * A CivicClerk row's outline number under its parent's: "A" under "4" is "4.A". A row whose own
 * number already starts with its parent's is not prefixed again: Bethel AK's "4.1" under "4."
 * is "4.1", not "4.4.1"; Brookline MA's "4a" under "4." is "4a".
 */
function civicClerkNumber(outline: string | null, own: string): string {
  if (!outline) return own;
  const o = outline.toLowerCase();
  const lower = own.toLowerCase();
  if (lower.startsWith(o)) {
    const rest = lower.slice(o.length);
    if (
      /^[.-]/.test(rest) ||
      (/\d$/.test(o) && /^[a-z]/.test(rest)) ||
      (/[a-z]$/.test(o) && /^\d/.test(rest))
    )
      return own;
  }
  return `${outline}.${own}`;
}

/**
 * A CivicClerk row's name as a heading: the text before a list pasted into it (Winnebago Co WI:
 * "Human Resources Update - Mark Habeck, Director of H.R.<ul><li>Electronic Applications</li>
 * ..." is "Human Resources Update - Mark Habeck, Director of H.R."). A name that is only a list
 * keeps its text.
 */
function civicClerkName(v: unknown): string | null {
  if (typeof v !== "string") return plainText(v);
  const cut = v.search(/<(ul|ol|li)\b/i);
  const name = (cut > 0 ? plainText(v.slice(0, cut)) : null) ?? plainText(v);
  // A name that is only a token stays as stored: the cross-check cannot find it, so its meeting
  // is held, never a row silently dropped.
  return name === null ? null : stripPlatformTokens(name) || name;
}

/** The whole of a CivicClerk row's name, a list pasted into it included: an item's title. */
function civicClerkFullName(v: unknown): string | null {
  const name = plainText(v);
  return name === null ? null : stripPlatformTokens(name) || name;
}

/** Whether a motion records anything: words, a result or a named vote. */
function civicClerkSaysVote(m: unknown): boolean {
  const x = obj(m);
  return (
    str(x.motionName) !== null ||
    (typeof x.passFail === "number" && x.passFail !== 0) ||
    CIVICCLERK_VOTE_LISTS.some(([key]) => Array.isArray(x[key]) && x[key].length > 0)
  );
}

/**
 * A CivicClerk placeholder the platform fills in when it prints the agenda, left unrendered in
 * the tree (tasks/odw-crosscheck-matcher-fixes): Clovis CA's "Minutes from the December 15, 2025
 * [AGENDA_OFFICIAL_BODY] Meeting." is printed "... 2025, Council Meeting.", and its notes hold
 * [EVENT_TIME] and [EVENT_DATE_DAY]. Upper-case words joined by underscores in square brackets;
 * "[TBD]" or "[Draft]" is the clerk's own text.
 */
export const PLATFORM_TOKEN_RE = /\[[A-Z]+(?:_[A-Z]+)+\]/g;

/**
 * A title with its platform tokens taken out (PLATFORM_TOKEN_RE): the value is not in the answer
 * (the meeting's body name is not among its fields, and the PDF may print a shorter one:
 * "Council" for Clovis's "City Council"), so the title says less rather than something the agenda
 * did not print. The punctuation the token stood between is closed up: "2026, [X], Meeting." →
 * "2026, Meeting.". The cross-check reads the token's place from the raw tree.
 */
export function stripPlatformTokens(title: string): string {
  if (title.search(PLATFORM_TOKEN_RE) < 0) return title;
  const stripped = title
    .replace(PLATFORM_TOKEN_RE, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/([,;:])(?:\s*[,;:])+/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim()
    // A token that opened the title leaves its label's colon: "[RESOLUTION_FORMATTED_NUMBER]: A
    // Resolution ..." → "A Resolution ...".
    .replace(/^[,;:]\s*/, "");
  // ... and its dash (tasks/odw-v1-final-export): "[MEETING_TIME] - City Council convenes" →
  // "City Council convenes". Only after a token that opened the title: Bondurant IA's clerk types
  // "- Resolution ..." itself. A dash before a digit ("-5 degrees") is text, not a separator.
  return /^\s*\[[A-Z]+(?:_[A-Z]+)+\]/.test(title)
    ? stripped.replace(/^[-–—](?=\s|\p{L}|$)\s*/u, "")
    : stripped;
}

/**
 * A line that starts with a letter: "a. ", "a) ", "(a) ", "hh. " (a letter doubled past z). Group
 * 1 or 3 is the letter, 5 the text.
 */
const LETTERED_LINE_RE = /^(?:\((([a-z])\2?)\)|(([a-z])\4?)[.)])\s+(\S.*)$/i;
/** A line that starts with any outline mark: digits, a letter or a roman numeral. */
const OUTLINE_LINE_RE = /^\(?(?:\d{1,3}|([a-z])\1?|[ivx]{1,6})[.)]\s/i;

/** "a" → 0, "z" → 25, "aa" → 26, "hh" → 33: a lettered list's position. */
function letterIndex(letter: string): number {
  const code = letter.toLowerCase().charCodeAt(0) - 97;
  return letter.length === 1 ? code : 26 + code;
}

/**
 * The lettered lines a CivicClerk row's name folds in, when the agenda prints them one per line
 * (tasks/odw-agenda-lettered-lines): Clovis CA's "9." is "Consider items associated with ...
 * <br>a. Consider Approval ...<br>b. ...<br>c. ..." (its own text, then lines under it: `under`),
 * and Bristol CT's "c." is "c. Resolution ...<br>d. Resolution ...<br>... hh. ..." (its own
 * letter first, then its siblings' letters run on; the row's title keeps that first line whole).
 * Null unless the name is lines (`<br>`, a paragraph or block end) whose every line after the
 * first lettered one is lettered, all in one case, in order with none missing: from "a" under
 * text that has no outline mark of its own, or from the row's own letter (in its case), at least
 * two lettered lines either way, and none a letter a sibling already prints. Anything else stays
 * one item as the platform stores it: a wrapped line, a trailing "Suggested Action:", letters run
 * inline in a sentence, roman numerals, a list (civicClerkName keeps a list's lead), a run-on
 * whose first line introduces a list ("the following:") or whose only extra line is "i", "v" or
 * "x" (a roman sub-line).
 */
function civicClerkLetteredLines(
  raw: unknown,
  ownStem: string,
  siblingStems: Set<string>,
): { title: string; under: boolean; lines: { letter: string; title: string }[] } | null {
  if (typeof raw !== "string" || /<(ul|ol|li)\b/i.test(raw)) return null;
  const lines = raw
    .split(/<br\b[^>]*>|<\/(?:p|div|h[1-6])\s*>|\r?\n/i)
    .map((l) => plainText(l))
    .filter((l): l is string => l !== null);
  const first = lines.findIndex((l) => LETTERED_LINE_RE.test(l));
  if (first < 0 || lines.length - first < 2) return null;
  const lettered: { letter: string; title: string }[] = [];
  for (const l of lines.slice(first)) {
    const m = LETTERED_LINE_RE.exec(l);
    if (!m) return null;
    lettered.push({ letter: (m[1] ?? m[3])!, title: m[5]! });
  }
  const lower = lettered[0]!.letter === lettered[0]!.letter.toLowerCase();
  if (lettered.some((l) => (l.letter === l.letter.toLowerCase()) !== lower)) return null;
  const start = letterIndex(lettered[0]!.letter);
  if (lettered.some((l, i) => letterIndex(l.letter) !== start + i)) return null;
  const lead = lines.slice(0, first);
  if (lead.length > 0) {
    // Text, then lines under it from "a".
    if (start !== 0 || lead.some((l) => OUTLINE_LINE_RE.test(l))) return null;
    return { title: lead.join(" ").slice(0, MAX_TITLE), under: true, lines: lettered };
  }
  // The row's own letter, then its siblings'. The row keeps its line as printed, its letter
  // repeated after the row's number ("c.   c. Resolution ..."), as the stored title had it.
  // In the row's own case: "a." over "A. ...<br>B. ..." is the row's own list (Wausau WI), not
  // its siblings.
  if (lettered[0]!.letter !== ownStem) return null;
  // A first line that introduces a list ("Approve the following:") holds the lines after it; a
  // lone "i", "v" or "x" after "h", "u" or "w" may be a roman sub-line, not a sibling.
  if (/:$/.test(lines[first]!)) return null;
  const rest = lettered.slice(1);
  if (rest.length === 1 && /^[ivx]$/i.test(rest[0]!.letter)) return null;
  if (rest.some((l) => siblingStems.has(l.letter.toLowerCase()))) return null;
  return { title: lines[first]!, under: false, lines: rest };
}

/**
 * Every outline number a CivicClerk tree prints, as parseCivicClerkAgenda composes them ("4",
 * "4.A", "4.J.1"), sections and rows the parser does not keep included ("1. Call to Order" with
 * nothing under it): what the cross-check reads a published agenda's numbered lines against.
 */
export function civicClerkOutlineNumbers(text: string): string[] {
  const data = obj(parseJson(text));
  if (!Array.isArray(data.items)) throw new AgendaParseError("CivicClerk meeting must have items");
  const out: string[] = [];
  const walk = (list: unknown[], outline: string | null): void => {
    for (const raw of list) {
      const x = obj(raw);
      if (x.isDeleted === true) continue;
      const own = str(x.agendaObjectItemOutlineNumber, 24);
      const ownStem = own ? numberStem(own) : null;
      const number = ownStem ? civicClerkNumber(outline, ownStem) : null;
      if (number) out.push(number);
      if (Array.isArray(x.childItems)) walk(x.childItems, number);
    }
  };
  walk(data.items, null);
  return out;
}

/** Most text civicClerkTreeText keeps of one tree (names and descriptions together). */
export const MAX_TREE_TEXT = 300_000;

/**
 * What a raw CivicClerk tree prints besides its numbers, for the agenda cross-check: every row in
 * agenda order (sections and rows the parser drops included) with its outline number, its name,
 * the text of its description and content, and how many rows sit under it. Deleted rows are left
 * out, as civicClerkOutlineNumbers leaves them.
 */
export function civicClerkTreeText(text: string): {
  rows: { number: string | null; title: string; text: string; kids: number }[];
} {
  const data = obj(parseJson(text));
  if (!Array.isArray(data.items)) throw new AgendaParseError("CivicClerk meeting must have items");
  const rows: { number: string | null; title: string; text: string; kids: number }[] = [];
  let size = 0;
  const walk = (list: unknown[], outline: string | null): void => {
    for (const raw of list) {
      const x = obj(raw);
      if (x.isDeleted === true) continue;
      const own = str(x.agendaObjectItemOutlineNumber, 24);
      const ownStem = own ? numberStem(own) : null;
      const number = ownStem ? civicClerkNumber(outline, ownStem) : null;
      const room = () => Math.max(MAX_TREE_TEXT - size, 0);
      // Names are kept whole (each at most MAX_TITLE): the cross-check reads the first and last.
      const title = plainText(x.agendaObjectItemName) ?? "";
      const body = [x.agendaObjectItemDescription, x.agendaObjectItemHtmlContent]
        .map((v) => plainText(v, MAX_TREE_TEXT) ?? "")
        .filter(Boolean)
        .join(" ")
        .slice(0, room());
      size += body.length;
      const children = Array.isArray(x.childItems) ? x.childItems : [];
      // The rows under it (deleted ones left out): a numbered row with none is a topic printed
      // with nothing under it (sectionOnlyTopics).
      const kids = children.filter((k) => obj(k).isDeleted !== true).length;
      rows.push({ number, title, text: body, kids });
      walk(children, number);
    }
  };
  walk(data.items, null);
  return { rows };
}

function civicClerkItem(
  x: Record<string, unknown>,
  id: string,
  title: string,
  fileNo: string | null,
  number: string | null,
  section: string | null,
  motions: unknown[],
): ParsedAgendaItem {
  const votes: ParsedAgendaVote[] = [];
  let lastPassFail: unknown = 0;
  let lastMotion: string | null = null;
  for (let seq = 0; seq < motions.length; seq++) {
    const motion = obj(motions[seq]);
    const name = str(motion.motionName);
    lastPassFail = motion.passFail;
    lastMotion = name;
    const seen = new Set<string>();
    for (const [key, vote] of CIVICCLERK_VOTE_LISTS) {
      const people = Array.isArray(motion[key]) ? (motion[key] as unknown[]) : [];
      for (const p of people) {
        const person = str(p, 200);
        if (!person || seen.has(person) || seen.size >= MAX_MOTION_VOTES) continue;
        seen.add(person);
        votes.push({ motionSeq: seq, motion: name, personName: person, vote, voteRaw: key });
      }
    }
  }
  // The item's own pass/fail, else its last motion's. Only 1 is known to mean "passed".
  const pf = typeof x.passFail === "number" && x.passFail !== 0 ? x.passFail : lastPassFail;
  // CivicClerk also stores passFail -1 on motions the minutes record as approved (10,202 stored
  // rows, 2026-12): the flag says nothing, so the motion's own words and its recorded vote decide.
  // An approving motion that more members voted for than against passed; one with no vote
  // recorded, a tie or a recommendation stays "other", never guessed.
  const last = motions.length > 0 ? obj(motions[motions.length - 1]) : null;
  const tally = (key: string): number =>
    new Set(
      (last && Array.isArray(last[key]) ? (last[key] as unknown[]) : [])
        .map((p) => str(p, 200))
        .filter(Boolean),
    ).size;
  const approvedByVote =
    typeof pf === "number" &&
    pf < 0 &&
    motionApproves(lastMotion) &&
    tally("yesVotes") > tally("noVotes");
  // Flag 0 is also the platform's blank, so a defeat is read from the vote alone: more members
  // against than for ("Approve", 2 to 3). A tie, or no vote recorded, gives no result.
  const failedByVote = pf === 0 && tally("noVotes") > tally("yesVotes");
  const outcome: AgendaItemOutcome | null =
    pf === 1 || approvedByVote
      ? "passed"
      : failedByVote
        ? "failed"
        : typeof pf === "number" && pf !== 0
          ? "other"
          : null;
  const attachments: ParsedAgendaAttachment[] = [];
  const seen = new Set<string>();
  for (const a of Array.isArray(x.attachmentsList) ? x.attachmentsList : []) {
    const r = obj(a);
    const aid = typeof r.id === "number" ? String(r.id) : null;
    if (!aid || seen.has(aid) || r.isPublished === false || r.isDeleted === true) continue;
    if (attachments.length >= MAX_ITEM_ATTACHMENTS) break;
    seen.add(aid);
    attachments.push({ vendorAttachmentId: aid, label: str(r.fileName), url: null });
  }
  const seq = x.sortOrder;
  return {
    vendorItemId: id,
    itemNumber: number,
    sequence: typeof seq === "number" && Number.isInteger(seq) ? seq : null,
    section: section?.slice(0, MAX_TEXT) ?? null,
    // The lines a row's name folds in are cut from the raw name: strip them too.
    title: stripPlatformTokens(title) || title,
    matterId: null,
    matterFile:
      str(x.ordinanceFormattedNumber, 100) ?? str(x.resolutionFormattedNumber, 100) ?? fileNo,
    matterType: str(x.agendaObjItemCategoryTypeDesc, 200),
    matterStatus: null,
    action: lastMotion,
    outcome,
    outcomeRaw: outcome ? `passFail=${String(pf)}` : null,
    votes,
    attachments,
  };
}

const MOTION_APPROVES_RE =
  /\b(approve|approved|adopt|adopted|grant|granted|accept|accepted|carried|ratify|ratified)\b/;
// A word that makes the motion something other than the item's own approval: a referral, a
// recommendation, a deferral, a denial or a failure ("Approve and forward to Council",
// "Approve postponement", "Motion to approve failed"). Prefix matches catch the noun forms.
const MOTION_NOT_A_RESULT_RE =
  /\b(not|den(y|ied|ial)|disapprov|without|tabl|defer|continu|refer|forward|recommend|postpone|withdr[ae]w|reject|rescind|reconsider|fail)|\b(ref|rec)\b/;

/** A CivicClerk motion name that approves the item itself ("Approve", "Grant as amended"). */
function motionApproves(name: string | null): boolean {
  const n = (name ?? "").toLowerCase();
  return MOTION_APPROVES_RE.test(n) && !MOTION_NOT_A_RESULT_RE.test(n);
}

// ── eScribe ─────────────────────────────────────────────────────────────────────────────────

// Single- or double-quoted, with or without a trailing space (Hollister vs Coronado layouts).
const ESCRIBE_ITEM_RE = /<div[^>]*class=['"]AgendaItem AgendaItem(\d+)\s*['"]/gi;
const ESCRIBE_COUNTER_RE = /class=['"]AgendaItemCounter['"][^>]*>([\s\S]*?)<\/div>/i;
const ESCRIBE_LEVEL_RE = /<h(\d)\b[^>]*TitleHeader/i;
const ESCRIBE_TITLE_RE = /class=['"]AgendaItemTitle['"][^>]*>([\s\S]*?)<\/div>/i;
const ESCRIBE_DOC_RE =
  /<a\b[^>]*href=["'](?:\.\/)?filestream\.ashx\?DocumentId=(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;

// After the last item the page carries the selected-item panel (Teton Co WY): one list of every
// item's files, each tagged with its item's id. The last item must not take them (its own list
// ends before the panel), so an item's text stops where the panel starts.
const ESCRIBE_PANEL_RE = /class=['"][^'"]*\bAgendaItemSelectedDetails\w*/i;

function escribeItemChunk(html: string, start: number, end: number): string {
  const chunk = html.slice(start, end);
  const panel = ESCRIBE_PANEL_RE.exec(chunk);
  return panel ? chunk.slice(0, panel.index) : chunk;
}

/**
 * eScribe `Meeting.aspx?Id=<id>&Agenda=Agenda&lang=English` (HTML, checked on Hollister CA
 * 2026-12-02): each item is a `div.AgendaItem AgendaItem<n>` with a counter ("6.1") and a title;
 * its files are `filestream.ashx?DocumentId=` links (each listed twice, for desktop and phone).
 * The agenda view records no outcome. A page with no item markup (an agenda not yet published, a
 * PDF-only agenda: Raleigh's advisory boards, or a layout we do not read) is recognized: false,
 * recorded as parse_failed so a later run reads it again.
 */
export function parseEscribeAgenda(html: string, tenant: string): ParsedAgenda {
  const starts = [...html.matchAll(ESCRIBE_ITEM_RE)];
  if (starts.length === 0) return { items: [], dropped: 0, recognized: false };
  const base = `https://${tenant}.escribemeetings.com/`;
  type Row = {
    id: string;
    itemNumber: string | null;
    matterId: null;
    title: string | null;
    attachments: ParsedAgendaAttachment[];
    /** The title's heading level (2 for a top-level row, 3 under it), when the page says. */
    level: number | null;
  };
  const rows: Row[] = [];
  starts.forEach((m, i) => {
    const chunk = escribeItemChunk(html, m.index, starts[i + 1]?.index ?? html.length);
    const counter = ESCRIBE_COUNTER_RE.exec(chunk);
    const title = ESCRIBE_TITLE_RE.exec(chunk);
    const attachments: ParsedAgendaAttachment[] = [];
    const seen = new Set<string>();
    for (const d of chunk.matchAll(ESCRIBE_DOC_RE)) {
      const docId = d[1]!;
      if (seen.has(docId) || attachments.length >= MAX_ITEM_ATTACHMENTS) continue;
      seen.add(docId);
      attachments.push({
        vendorAttachmentId: docId,
        label: plainText(d[2], MAX_TEXT),
        url: `${base}filestream.ashx?DocumentId=${docId}`,
      });
    }
    rows.push({
      id: m[1]!,
      itemNumber: counter ? plainText(counter[1], 40) : null,
      matterId: null,
      title: title ? plainText(title[1]) : null,
      attachments,
      level: Number(ESCRIBE_LEVEL_RE.exec(chunk)?.[1] ?? NaN) || null,
    });
  });
  const { headers, sectionOf, numberOf, parentOf } = escribeSections(rows);
  const items: ParsedAgendaItem[] = [];
  const headings = new Map<ParsedAgendaItem, Heading | null>();
  const heads = new Set<ParsedAgendaItem>();
  const headingOf = (r: Row): Heading | null => {
    const up = parentOf(r);
    if (!up) return null;
    return up.title ? { name: up.title, id: up.id, outer: headingOf(up) } : headingOf(up);
  };
  let dropped = 0;
  const seenIds = new Set<string>();
  rows.forEach((r, i) => {
    // A heading over rows, or a row with no number, keeps the files published on it: listed itself.
    const files = r.attachments.length > 0;
    const heading = headers.has(r);
    if (!r.title || (!files && (heading || !isItemNumber(r.itemNumber))) || seenIds.has(r.id)) {
      dropped++;
      return;
    }
    if (items.length >= MAX_AGENDA_ITEMS) return;
    seenIds.add(r.id);
    const item: ParsedAgendaItem = {
      vendorItemId: r.id,
      itemNumber: isItemNumber(r.itemNumber) ? numberOf(r) : null,
      sequence: i + 1,
      section: sectionOf(r),
      title: r.title,
      matterId: null,
      matterFile: null,
      matterType: null,
      matterStatus: null,
      action: null,
      outcome: null,
      outcomeRaw: null,
      votes: [],
      attachments: r.attachments,
    };
    items.push(item);
    headings.set(item, headingOf(r));
    if (heading) heads.add(item);
  });
  return { items: withOuterHeadings(items, headings, heads), dropped, recognized: true };
}

/**
 * eScribe sections. When every row carries its heading level, structure decides: a row followed by
 * a deeper one is a section (Saline Co KS: "F. Informational Items" over items numbered "1." again),
 * its items are numbered under it ("F.1") and carry its title; an empty heading-like top-level row
 * in a sectioned agenda is a section too. Otherwise the numbers decide (sectionsByNumber).
 */
function escribeSections<
  R extends {
    itemNumber: string | null;
    matterId: null;
    title: string | null;
    attachments: readonly unknown[];
    level: number | null;
  },
>(
  rows: R[],
): {
  headers: Set<R>;
  sectionOf: (r: R) => string | null;
  numberOf: (r: R) => string | null;
  /** The heading row a row sits under, when the page's heading levels say. */
  parentOf: (r: R) => R | null;
} {
  // A row with files of its own is business, whatever its name (Beaumont CA's "N. CITY TREASURER
  // REPORT" with three fund reports): never an empty heading.
  const filed = (r: R): boolean => r.attachments.length > 0;
  const levels = rows.map((r) => r.level);
  if (rows.length === 0 || levels.some((l) => l === null)) {
    const byNumber = sectionsByNumber(rows, (r) => r.title ?? "", undefined, { filed });
    return { ...byNumber, numberOf: (r) => r.itemNumber, parentOf: () => null };
  }
  const headers = new Set<R>();
  const parent = new Map<R, R>();
  const stack: R[] = [];
  rows.forEach((r, i) => {
    if (levels[i + 1] !== undefined && levels[i + 1]! > levels[i]!) headers.add(r);
    while (stack.length > 0 && stack[stack.length - 1]!.level! >= r.level!) stack.pop();
    const up = stack[stack.length - 1];
    if (up && headers.has(up)) parent.set(r, up);
    stack.push(r);
  });
  // Every row at one level says nothing about structure: the numbers decide ("6." over "6.1").
  if (headers.size === 0) {
    const byNumber = sectionsByNumber(rows, (r) => r.title ?? "", undefined, { filed });
    return { ...byNumber, numberOf: (r) => r.itemNumber, parentOf: () => null };
  }
  {
    const top = Math.min(...levels.map((l) => l!));
    for (const r of rows) {
      if (
        r.level === top &&
        !headers.has(r) &&
        !filed(r) &&
        isItemNumber(r.itemNumber) &&
        looksLikeEmptySection(r.title)
      ) {
        headers.add(r);
      }
    }
  }
  const numberOf = (r: R): string | null => {
    const own = isItemNumber(r.itemNumber) ? numberStem(r.itemNumber!) : null;
    const up = parent.get(r);
    const upNumber = up ? numberOf(up) : null;
    if (!own || !upNumber) return r.itemNumber;
    const upStem = numberStem(upNumber);
    const nested =
      own.toLowerCase().startsWith(upStem.toLowerCase()) && /^[.-]/.test(own.slice(upStem.length));
    return nested ? r.itemNumber : `${upStem}.${own}`;
  };
  return {
    headers,
    sectionOf: (r) => parent.get(r)?.title?.slice(0, MAX_TEXT) ?? null,
    parentOf: (r) => parent.get(r) ?? null,
    numberOf,
  };
}

/** The items parser for a platform's raw response. */
export function parseAgendaItems(
  platform: AgendaItemPlatform,
  tenant: string,
  body: string,
): ParsedAgenda {
  switch (platform) {
    case "legistar":
      return parseLegistarItems(body);
    case "civicclerk":
      return parseCivicClerkAgenda(body);
    case "escribe":
      return parseEscribeAgenda(body, tenant);
    case "agendacenter":
      return agendaPdfPostToParsed(body);
  }
}

// ── Tagging: platform matter type + keyword rules (rules-v1, from the research's classify.py) ──

const TYPE_RULES: [AgendaItemType, RegExp][] = [
  [
    "procedural",
    /\b(call to order|roll call|pledge|invocation|adjourn|approval of (the )?(agenda|minutes)|approve (the )?minutes|minutes of|minutes|meeting (dates|calendar|schedule)|request to speak|public comment|citizen comment|announcements?|closed session|executive session|consent (agenda|calendar)$|recess|moment of silence)\b/i,
  ],
  [
    "ceremonial",
    /\b(proclamation|recogni\w*|commendation|honou?ring|in memory|retirement of|employee of the month|award (presentation|ceremony)|presentation of (an |the )?awards?|service awards?)\b/i,
  ],
  [
    "ordinance",
    /\b(ordinance|an ord\.?|bill no|first reading|second reading|code amendment|amending (chapter|title|section))\b/i,
  ],
  [
    "zoning",
    /\b(zon(e|ing)|rezon\w*|plat\b|subdivision|site plan|variance|conditional use|special use|land use|annex\w*|planned (unit )?development|PUD|comprehensive plan|historic|certificate of appropriateness)\b/i,
  ],
  [
    "budget",
    /\b(budget|appropriat\w*|fiscal year|tax (rate|levy)|millage|bond|financial report|audit|revenue|expenditure|warrants?|claims|bills payable|payroll|capital improvement|fee schedule|fees?\b|certification of funds|distribution|schedule of values|assessment)\b/i,
  ],
  [
    "contract",
    /\b(contract|agreement|award(ing)? of bid|bid award|purchase|procure\w*|change order|task order|professional services|memorandum of understanding|MOU|lease|grant (application|agreement|award)|accept(ance of)? (a |the )?grant)\b/i,
  ],
  [
    "appointment",
    /\b(appoint\w*|reappoint\w*|nominat\w*|confirm(ation)? of|vacanc\w*|board and commission|oath of office|swearing[- ]in|sworn)\b/i,
  ],
  ["resolution", /\bresolution\b/i],
  [
    "report",
    /\b(reports?|presentations?|updates?|briefing|discussion|workshop|study session|statistics)\b/i,
  ],
];

const MATTER_TYPE_RULES: [AgendaItemType, RegExp][] = [
  ["ordinance", /ordinance/i],
  ["resolution", /resolution/i],
  ["appointment", /appoint/i],
  ["ceremonial", /proclam|ceremon|recogn|presentation of award/i],
  ["procedural", /minutes|roll call|public comment/i],
  ["contract", /contract|agreement|bid|purchas/i],
  ["zoning", /zoning|land use|planning|plat|variance/i],
  ["budget", /budget|appropriation|financ|claims|warrant/i],
  ["report", /report|presentation|informational|discussion|communication|update|briefing/i],
];

/** Precedence when several types match: clear procedure first, then substance, then instrument. */
const TYPE_ORDER: AgendaItemType[] = [
  "procedural",
  "ceremonial",
  "zoning",
  "budget",
  "contract",
  "appointment",
  "ordinance",
  "resolution",
  "report",
];

const TOPIC_RULES: [AgendaItemTopic, RegExp][] = [
  [
    "procedural",
    /\b(call to order|roll call|pledge|invocation|adjourn|minutes|public comment|announcements?|closed session|executive session|recess|request to speak|meeting dates)\b/i,
  ],
  [
    "ceremonial",
    /\b(proclamation|recogni\w*|commendation|honou?r|in memory|retirement|(awareness|appreciation|history|heritage|pride) (month|week)\b|day\b.*(proclaim|observ))/i,
  ],
  [
    "land_use_housing",
    /\b(zon(e|ing)|rezon|plat\b|subdivision|site plan|variance|conditional use|special use|land use|annex|development|housing|affordable|homeless|building permit|historic)/i,
  ],
  [
    "budget_finance",
    /\b(budget|appropriat|fiscal|tax(es|ation|able)?\b|millage|bond|audit|revenue|expenditure|warrants?|claims|payable|payroll|investment|financial|fee schedule|rates?\b)/i,
  ],
  [
    "public_safety",
    /\b(police|sheriff|fire\b|constable|search and rescue|ems|emergency|911|jail|detention|crime|public safety|ambulance|court|probation|animal control)/i,
  ],
  [
    "transportation_infrastructure",
    /\b(street|road|highway|traffic|transit|bus\b|sidewalk|bridge|paving|pavement|airport|parking|bike|pedestrian|intersection|signal|right[- ]of[- ]way|drainage|stormwater|infrastructure|capital project)/i,
  ],
  [
    "utilities_environment",
    /\b(water|sewer|wastewater|utility|utilities|electric|solid waste|trash|recycl|landfill|environment|climate|energy|solar|tree|flood|lighting)/i,
  ],
  [
    "parks_library_culture",
    /\b(park|playground|pavilion|recreation|library|museum|arts?\b|festival|pool|trail|golf|senior center|community center)/i,
  ],
  [
    "health_human_services",
    /\b(health|mental|foster|youth|dss\b|behavioral|human services|social services|medicaid|opioid|substance|child|veteran|aging|public assistance)/i,
  ],
  [
    "personnel_governance",
    /\b(appoint|reappoint|board|commission(er)?s?\b|committee|employee|personnel|salary|compensation|labor|union|collective bargaining|charter|election|ethics|legislative|policy|rules of procedure|attorney|litigation|settlement|claim of)/i,
  ],
  [
    "technology_admin",
    /\b(software|technology|IT (services|department|support|equipment)|computer|network|vehicle|equipment|insurance|facility|facilities|building maintenance)/i,
  ],
  [
    "economic_development",
    /\b(economic development|incentive|abatement|tif\b|tax increment|business|downtown|redevelopment|tourism)/i,
  ],
];

export interface AgendaItemTags {
  itemType: AgendaItemType;
  itemTypeSource: string;
  topic: AgendaItemTopic;
  topicTagSource: string;
}

/**
 * Type and topic for an item from its title and the platform's matter type. Measured in the
 * research at about 71% (type) and 67% (topic) on held-out items: good enough to sort, not to
 * publish as fact, which is why topic_tag_source stays unpublished.
 */
export function tagAgendaItem(title: string, matterType: string | null): AgendaItemTags {
  const hits = new Set<AgendaItemType>();
  for (const [t, re] of TYPE_RULES) if (re.test(title)) hits.add(t);
  let fromMatter: AgendaItemType | null = null;
  if (matterType) {
    for (const [t, re] of MATTER_TYPE_RULES) {
      if (re.test(matterType)) {
        fromMatter = t;
        break;
      }
    }
  }
  const titleOnly = new Set(hits);
  if (fromMatter) hits.add(fromMatter);
  const itemType = TYPE_ORDER.find((t) => hits.has(t)) ?? "other";
  const topic = TOPIC_RULES.find(([, re]) => re.test(title))?.[0] ?? "other";
  return {
    itemType,
    itemTypeSource:
      fromMatter === itemType && !titleOnly.has(itemType) ? MATTER_TYPE_SOURCE : AGENDA_TAGGER,
    topic,
    topicTagSource: AGENDA_TAGGER,
  };
}

// ── D1 ──────────────────────────────────────────────────────────────────────────────────────

export class AgendaInputError extends Error {}

export interface AgendaResponseInput {
  meetingId: number;
  kind: AgendaResponseKind;
  url: string;
  contentType: string;
  body: string;
  /** kind "votes": the Legistar EventItemId the roll call is for. */
  vendorItemId?: string;
}

export interface AgendaFailureInput {
  meetingId: number;
  kind: AgendaResponseKind;
  url: string;
  reason: string;
  /** kind "votes": the Legistar EventItemId whose roll call could not be read. */
  vendorItemId?: string;
}

export interface AgendaLoadResult {
  outcome: AgendaLoadOutcome;
  snapshotId: number | null;
  duplicate: boolean;
  /** Items kept from the response. */
  items: number;
  inserted: number;
  updated: number;
  dropped: number;
  votes: number;
  attachments: number;
  /** Stored items of the meeting this read no longer lists, now marked superseded. */
  superseded: number;
  /**
   * Legistar: items with a recorded result (EventItemPassedFlag set), whose roll call the loader
   * may fetch next. Empty for other platforms (their votes come with the items) and for votes posts.
   */
  voteItemIds: string[];
  error?: string;
}

interface MeetingRef {
  id: number;
  government_id: string;
  platform: string;
  vendor_event_id: string;
  agenda_url: string | null;
  tenant: string;
  status: string;
}

async function loadMeeting(
  db: D1Database,
  id: number,
): Promise<MeetingRef & { platform: AgendaItemPlatform }> {
  const m = await db
    .prepare(
      `SELECT m.id, m.government_id, m.platform, m.vendor_event_id, m.agenda_url, s.tenant, s.status
       FROM meetings m JOIN meeting_sources s ON s.id = m.meeting_source_id WHERE m.id = ?`,
    )
    .bind(id)
    .first<MeetingRef>();
  if (!m) throw new AgendaInputError(`unknown meeting_id ${id}`);
  if (!isAgendaItemPlatform(m.platform)) {
    throw new AgendaInputError(
      `meeting ${id} is on ${m.platform}: agenda items are not read there`,
    );
  }
  if (m.status === "shared") {
    throw new AgendaInputError(
      `meeting ${id}'s source is shared by several governments, or held as another's`,
    );
  }
  return m as MeetingRef & { platform: AgendaItemPlatform };
}

function safeName(text: string): string {
  return text.replace(/[^a-zA-Z0-9.-]+/g, "_").slice(0, 80);
}

/** Runs statements in batches of 50; the changes each made. */
async function runBatched(db: D1Database, statements: D1PreparedStatement[]): Promise<number[]> {
  const changes: number[] = [];
  for (let i = 0; i < statements.length; i += 50) {
    const out = (await db.batch(statements.slice(i, i + 50))) as { meta?: { changes?: number } }[];
    for (const o of out) changes.push(o.meta?.changes ?? 0);
  }
  return changes;
}

function emptyResult(outcome: AgendaLoadOutcome): AgendaLoadResult {
  return {
    outcome,
    snapshotId: null,
    duplicate: false,
    items: 0,
    inserted: 0,
    updated: 0,
    dropped: 0,
    votes: 0,
    attachments: 0,
    superseded: 0,
    voteItemIds: [],
  };
}

/**
 * One raw response from the loader: stored raw (R2 + source_snapshots, source
 * `agenda_items_<platform>` or `agenda_votes_legistar`), then shaped. Items are upserted by
 * (meeting, vendor item id); an unchanged row keeps the snapshot it was read from. Stored items a
 * later successful read no longer lists are marked superseded (migration 0025), never deleted.
 */
export async function recordAgendaResponse(
  db: D1Database,
  bucket: R2Bucket,
  input: AgendaResponseInput,
  now: Date = new Date(),
): Promise<AgendaLoadResult> {
  const m = await loadMeeting(db, input.meetingId);
  let itemRowId: number | null = null;
  if (input.kind === "items") {
    if (!itemsUrlMatchesMeeting(m.platform, m.tenant, m.vendor_event_id, input.url, m.agenda_url)) {
      throw new AgendaInputError(`url is not meeting ${m.id}'s agenda: ${input.url}`);
    }
  } else {
    if (m.platform !== "legistar" || !input.vendorItemId) {
      throw new AgendaInputError("votes are posted for Legistar items only, with vendor_item_id");
    }
    let expected: string;
    try {
      expected = legistarVotesUrl(m.tenant, input.vendorItemId);
    } catch {
      throw new AgendaInputError(`bad vendor_item_id ${input.vendorItemId}`);
    }
    if (input.url !== expected) throw new AgendaInputError(`url is not ${expected}`);
    const row = await db
      .prepare(
        `SELECT id FROM agenda_items
         WHERE meeting_id = ? AND vendor_item_id = ? AND superseded_at IS NULL`,
      )
      .bind(m.id, input.vendorItemId)
      .first<{ id: number }>();
    if (!row) {
      throw new AgendaInputError(`item ${input.vendorItemId} is not on meeting ${m.id}`);
    }
    itemRowId = row.id;
  }
  const data = new TextEncoder().encode(input.body);
  if (data.byteLength > MAX_MEETING_RESPONSE_BYTES) {
    throw new AgendaInputError(`response over ${MAX_MEETING_RESPONSE_BYTES} bytes`);
  }
  // AgendaCenter: the loader's reading of the PDF. A malformed post is the loader's fault (400),
  // checked before anything is stored; a reading that found no items is recorded parse_failed below.
  const pdf = m.platform === "agendacenter";
  // Which PDF was read, by which parser: listAgendaMeetings leaves out what need not be read again.
  const pdfRead =
    pdf && input.kind === "items"
      ? { parser: checkAgendaPdfPost(input.body).parser, url: input.url.slice(0, 500) }
      : null;
  const at = now.toISOString();
  const source = input.kind === "items" ? `agenda_items_${m.platform}` : "agenda_votes_legistar";
  const ext = m.platform === "escribe" && input.kind === "items" ? "html" : "json";
  const snap = await storeUploadedSnapshot(
    db,
    bucket,
    {
      source,
      sourceUrl: input.url,
      // AgendaCenter's tenant is an origin: its host names the file.
      filename: `${safeName(pdf ? m.tenant.replace(/^https?:\/\//, "") : m.tenant)}-${safeName(input.vendorItemId ?? m.vendor_event_id)}-${at
        .slice(11, 19)
        .replace(/:/g, "")}.${ext}`,
      contentType: input.contentType || "application/octet-stream",
    },
    data.buffer as ArrayBuffer,
    now,
  );
  const subjectId = `meeting:${m.id}`;
  const fail = async (error: string): Promise<AgendaLoadResult> => {
    await recordFlowRun(db, {
      flow: AGENDA_ITEMS_FLOW,
      subjectId,
      status: "parse_failed",
      method: input.kind,
      failureReason: error.slice(0, 200),
      detail: {
        snapshotId: snap.snapshotId,
        url: input.url.slice(0, 500),
        ...(pdfRead ?? {}),
        ...(input.kind === "votes" ? { item: input.vendorItemId } : {}),
      },
    });
    return {
      ...emptyResult("parse_failed"),
      snapshotId: snap.snapshotId,
      duplicate: snap.duplicate,
      error,
    };
  };

  if (input.kind === "votes") {
    let votes: ParsedAgendaVote[];
    try {
      votes = parseLegistarVotes(input.body);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    // Each vote is classed by the item Legistar says its roll call was taken on (migration 0026):
    // another item of this meeting is a shared (consent) vote, any other item a misattribution.
    const meetingItems = new Set((await itemIds(db, m.id)).keys());
    await addAnswerItemIds(bucket, (await latestItemsAnswers(db, [m.id])).get(m.id), meetingItems);
    const rows: VoteRow[] = votes.map((vote) => ({
      itemId: itemRowId!,
      vote,
      attribution: classifyVoteSource(input.vendorItemId!, vote.sourceItemId, meetingItems),
    }));
    // Only the item's own roll call replaces any stored votes. Another item's (inherited or
    // misattributed) replaces only votes that are classed and either misattributed or taken on
    // the same item (that roll call corrected upstream). It never replaces the item's own votes,
    // another source's inherited votes, or unclassified ones (stored before migration 0026): their
    // members' votes would be overwritten with votes on another item and the rest pruned.
    const newSources = [...new Set(rows.flatMap((r) => r.vote.sourceItemId ?? []))];
    const keepStored =
      rows.length > 0 &&
      rows.every((r) => r.attribution !== "direct") &&
      (await db
        .prepare(
          `SELECT 1 FROM agenda_item_votes
           WHERE agenda_item_id = ?1
             -- NULL-safe: an unclassified vote (attribution NULL) always blocks.
             AND NOT (COALESCE(attribution, '') = 'misattributed'
                      OR (COALESCE(attribution, '') = 'inherited'
                          AND COALESCE(source_vendor_item_id, '')
                              IN (SELECT value FROM json_each(?2))))
           LIMIT 1`,
        )
        .bind(itemRowId!, JSON.stringify(newSources))
        .first()) !== null;
    // An empty roll call (votes being re-entered upstream) never erases a recorded one.
    const replace = rows.length > 0 && !keepStored;
    const writes = keepStored
      ? []
      : voteStatements(db, replace ? [itemRowId!] : [], rows, snap.snapshotId, at);
    // With replace, the last statement removes stale votes: not counted as written.
    const changes = await runBatched(db, writes);
    const changed = (replace ? changes.slice(0, -1) : changes).reduce((a, b) => a + b, 0);
    await recordFlowRun(db, {
      flow: AGENDA_ITEMS_FLOW,
      subjectId,
      status: "loaded",
      method: "votes",
      detail: {
        snapshotId: snap.snapshotId,
        item: input.vendorItemId,
        votes: votes.length,
        ...attributionCounts(rows),
        ...(keepStored ? { kept: "stored" } : {}),
      },
    });
    return {
      ...emptyResult("loaded"),
      snapshotId: snap.snapshotId,
      duplicate: snap.duplicate,
      votes: changed,
    };
  }

  let parsed: ParsedAgenda;
  try {
    parsed = parseAgendaItems(m.platform, m.tenant, input.body);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  // eScribe: an agenda not yet published, a PDF-only agenda or a layout we do not read.
  // AgendaCenter: a PDF with text but no numbered outline (a notice, a cancellation).
  if (!parsed.recognized) return fail(pdf ? "no numbered items" : "no item markup");

  const { inserted, updated, votes, attachments, superseded, truncated } = await shapeAgendaItems(
    db,
    m,
    parsed,
    snap.snapshotId,
    at,
  );
  const voteItemIds =
    m.platform === "legistar"
      ? parsed.items.filter((i) => i.outcome !== null).map((i) => i.vendorItemId)
      : [];
  await recordFlowRun(db, {
    flow: AGENDA_ITEMS_FLOW,
    subjectId,
    status: "loaded",
    method: "items",
    detail: {
      snapshotId: snap.snapshotId,
      duplicate: snap.duplicate,
      items: parsed.items.length,
      inserted,
      updated,
      dropped: parsed.dropped,
      votes,
      attachments,
      superseded,
      ...(truncated ? { truncated: true } : {}),
      ...(pdfRead ?? {}),
    },
  });
  return {
    outcome: "loaded",
    snapshotId: snap.snapshotId,
    duplicate: snap.duplicate,
    items: parsed.items.length,
    inserted,
    updated,
    dropped: parsed.dropped,
    votes,
    attachments,
    superseded,
    voteItemIds,
  };
}

/** Bound parameters per statement (D1 allows 100). */
const MAX_BOUND_PARAMS = 96;
/** Most attachment and vote rows one response writes (keeps a POST well inside D1's per-invocation query budget). */
export const MAX_RESPONSE_ATTACHMENTS = 3000;
export const MAX_RESPONSE_VOTES = 3000;

/** One multi-row INSERT per chunk of rows, each chunk within MAX_BOUND_PARAMS. */
function multiRow(
  db: D1Database,
  rows: unknown[][],
  sql: (values: string) => string,
): D1PreparedStatement[] {
  if (rows.length === 0) return [];
  const width = rows[0]!.length;
  const per = Math.floor(MAX_BOUND_PARAMS / width);
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map(() => `(${Array(width).fill("?").join(", ")})`).join(", ");
    out.push(db.prepare(sql(values)).bind(...chunk.flat()));
  }
  return out;
}

/** A tag source the rules may replace: none yet, the rules (any version) or the matter type. */
const RULES_OWNED = (col: string) =>
  `(agenda_items.${col} IS NULL OR agenda_items.${col} LIKE 'rules-%' OR agenda_items.${col} = '${MATTER_TYPE_SOURCE}')`;

/**
 * Writes one parsed answer's items into the live tables: items upserted, items of the meeting the
 * answer no longer lists marked superseded (never deleted; an answer listing nothing marks
 * nothing), CivicClerk votes and every item's files. Shared by a fresh read
 * (recordAgendaResponse) and a re-shape from the stored answer (reshapeAgendaItems).
 */
async function shapeAgendaItems(
  db: D1Database,
  m: MeetingRef,
  parsed: ParsedAgenda,
  snapshotId: number,
  at: string,
  /** Leave the rows the answer no longer lists live (a no-drop reshape). */
  keepUnlisted = false,
): Promise<{
  inserted: number;
  updated: number;
  votes: number;
  attachments: number;
  superseded: number;
  truncated: boolean;
}> {
  const { rows, inserted, updated } = await upsertItems(db, m, parsed.items, snapshotId, at);
  // Items of this meeting the read no longer lists are marked, never deleted. A read that lists
  // nothing at all (an agenda taken down for a revision) marks nothing.
  // Rows the answer names as no item (parsed.notItems) are marked even then: the answer lists
  // them, so it was not taken down.
  const notItems = parsed.notItems ?? [];
  const superseded =
    keepUnlisted || (parsed.items.length === 0 && notItems.length === 0)
      ? 0
      : ((
          await db
            .prepare(
              parsed.items.length > 0
                ? `UPDATE agenda_items SET superseded_at = ?1, superseded_reason = 'not_listed',
                                         superseded_snapshot_id = ?2
                   WHERE meeting_id = ?3 AND superseded_at IS NULL
                     AND vendor_item_id NOT IN (SELECT value FROM json_each(?4))`
                : `UPDATE agenda_items SET superseded_at = ?1, superseded_reason = 'not_listed',
                                         superseded_snapshot_id = ?2
                   WHERE meeting_id = ?3 AND superseded_at IS NULL
                     AND vendor_item_id IN (SELECT value FROM json_each(?4))`,
            )
            .bind(
              at,
              snapshotId,
              m.id,
              JSON.stringify(
                parsed.items.length > 0 ? parsed.items.map((i) => i.vendorItemId) : notItems,
              ),
            )
            .run()
        ).meta?.changes ?? 0);
  // Every item's votes and files in a few multi-row statements, not two per item.
  const voteRows: VoteRow[] = [];
  const files: { itemId: number; file: ParsedAgendaAttachment }[] = [];
  const votedItems: number[] = [];
  for (const item of parsed.items) {
    const id = rows.get(item.vendorItemId);
    if (id === undefined) continue;
    // CivicClerk votes come with the items, so the response is the whole truth for them;
    // Legistar's come in separate roll-call posts and are left alone here.
    if (m.platform === "civicclerk") votedItems.push(id);
    for (const vote of item.votes) voteRows.push({ itemId: id, vote });
    for (const file of item.attachments) files.push({ itemId: id, file });
  }
  const votesCut = voteRows.length > MAX_RESPONSE_VOTES;
  const truncated = votesCut || files.length > MAX_RESPONSE_ATTACHMENTS;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const voteWrites = voteStatements(
    db,
    votesCut ? [] : votedItems,
    voteRows.slice(0, MAX_RESPONSE_VOTES),
    snapshotId,
    at,
  );
  const voteChanges = await runBatched(db, voteWrites);
  const votes = sum(votedItems.length > 0 && !votesCut ? voteChanges.slice(0, -1) : voteChanges);
  const attachments = sum(
    await runBatched(
      db,
      attachmentStatements(db, files.slice(0, MAX_RESPONSE_ATTACHMENTS), snapshotId, at),
    ),
  );
  return { inserted, updated, votes, attachments, superseded, truncated };
}

async function upsertItems(
  db: D1Database,
  m: MeetingRef,
  items: ParsedAgendaItem[],
  snapshotId: number,
  at: string,
): Promise<{ rows: Map<string, number>; inserted: number; updated: number }> {
  const before = await itemIds(db, m.id);
  // One row per item id: a repeated key inside one multi-row upsert is an SQLite error.
  const seen = new Set<string>();
  items = items.filter((it) => !seen.has(it.vendorItemId) && seen.add(it.vendorItemId));
  const rows = items.map((it) => {
    const tags = tagAgendaItem(it.title, it.matterType);
    return [
      m.id,
      m.government_id,
      m.platform,
      it.vendorItemId,
      it.itemNumber,
      it.sequence,
      it.section,
      it.title,
      it.matterId,
      it.matterFile,
      it.matterType,
      it.matterStatus,
      it.action,
      it.outcome,
      it.outcomeRaw,
      tags.itemType,
      tags.itemTypeSource,
      tags.topic,
      tags.topicTagSource,
      snapshotId,
      at,
      at,
    ];
  });
  const statements = multiRow(
    db,
    rows,
    (values) =>
      `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                 sequence, section, title, matter_id, matter_file, matter_type,
                                 matter_status, action, outcome, outcome_raw, item_type,
                                 item_type_source, topic, topic_tag_source, snapshot_id,
                                 first_seen_at, updated_at)
       VALUES ${values}
       ON CONFLICT (meeting_id, vendor_item_id) DO UPDATE SET
         item_number = excluded.item_number, sequence = excluded.sequence,
         section = excluded.section, title = excluded.title, matter_id = excluded.matter_id,
         matter_file = excluded.matter_file, matter_type = excluded.matter_type,
         matter_status = excluded.matter_status, action = excluded.action,
         outcome = excluded.outcome, outcome_raw = excluded.outcome_raw,
         snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at,
         -- Listed again: no longer superseded.
         superseded_at = NULL, superseded_reason = NULL, superseded_snapshot_id = NULL,
         -- A tag set by another tagger (a later, better one) is never overwritten by the rules;
         -- a rules tag is replaced when the rules (or their version) now say something else.
         item_type = CASE WHEN ${RULES_OWNED("item_type_source")}
                          THEN excluded.item_type ELSE agenda_items.item_type END,
         item_type_source = CASE WHEN ${RULES_OWNED("item_type_source")}
                                 THEN excluded.item_type_source
                                 ELSE agenda_items.item_type_source END,
         topic = CASE WHEN ${RULES_OWNED("topic_tag_source")}
                      THEN excluded.topic ELSE agenda_items.topic END,
         topic_tag_source = CASE WHEN ${RULES_OWNED("topic_tag_source")}
                                 THEN excluded.topic_tag_source
                                 ELSE agenda_items.topic_tag_source END
       WHERE item_number IS NOT excluded.item_number OR sequence IS NOT excluded.sequence
          OR section IS NOT excluded.section OR title IS NOT excluded.title
          OR matter_id IS NOT excluded.matter_id OR matter_file IS NOT excluded.matter_file
          OR matter_type IS NOT excluded.matter_type
          OR matter_status IS NOT excluded.matter_status OR action IS NOT excluded.action
          OR outcome IS NOT excluded.outcome OR outcome_raw IS NOT excluded.outcome_raw
          OR agenda_items.superseded_at IS NOT NULL
          OR (${RULES_OWNED("item_type_source")} AND (item_type IS NOT excluded.item_type
              OR item_type_source IS NOT excluded.item_type_source))
          OR (${RULES_OWNED("topic_tag_source")} AND (topic IS NOT excluded.topic
              OR topic_tag_source IS NOT excluded.topic_tag_source))`,
  );
  const changes = (await runBatched(db, statements)).reduce((a, b) => a + b, 0);
  const inserted = items.filter((it) => !before.has(it.vendorItemId)).length;
  return { rows: await itemIds(db, m.id), inserted, updated: changes - inserted };
}

async function itemIds(db: D1Database, meetingId: number): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(`SELECT id, vendor_item_id FROM agenda_items WHERE meeting_id = ?`)
    .bind(meetingId)
    .all<{ id: number; vendor_item_id: string }>();
  return new Map(results.map((r) => [r.vendor_item_id, r.id]));
}

/** attribution: Legistar roll calls only (AGENDA_VOTE_ATTRIBUTIONS); CivicClerk votes leave it out. */
type VoteRow = { itemId: number; vote: ParsedAgendaVote; attribution?: AgendaVoteAttribution };

/**
 * Upserts the votes, then removes votes of the same items the response no longer lists (minutes
 * corrected, motions reordered), so one person never holds two votes on one motion.
 */
function voteStatements(
  db: D1Database,
  itemIds: number[],
  votes: VoteRow[],
  snapshotId: number,
  at: string,
): D1PreparedStatement[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  const rows: unknown[][] = [];
  for (const { itemId, vote: v, attribution } of votes) {
    const key = `${itemId}|${v.motionSeq}|${v.personName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
    rows.push([
      itemId,
      v.motionSeq,
      v.motion,
      v.personName,
      v.vote,
      v.voteRaw,
      v.sourceItemId ?? null,
      attribution ?? null,
      snapshotId,
      at,
    ]);
  }
  const upserts = multiRow(
    db,
    rows,
    (values) =>
      `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, motion, person_name, vote,
                                      vote_raw, source_vendor_item_id, attribution, snapshot_id,
                                      updated_at)
       VALUES ${values}
       ON CONFLICT (agenda_item_id, motion_seq, person_name) DO UPDATE SET
         motion = excluded.motion, vote = excluded.vote, vote_raw = excluded.vote_raw,
         source_vendor_item_id = excluded.source_vendor_item_id,
         attribution = excluded.attribution,
         snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at
       WHERE motion IS NOT excluded.motion OR vote IS NOT excluded.vote
          OR vote_raw IS NOT excluded.vote_raw
          OR source_vendor_item_id IS NOT excluded.source_vendor_item_id
          OR attribution IS NOT excluded.attribution`,
  );
  if (itemIds.length === 0) return upserts;
  const stale = db
    .prepare(
      `DELETE FROM agenda_item_votes
       WHERE agenda_item_id IN (SELECT value FROM json_each(?1))
         AND (agenda_item_id || '|' || motion_seq || '|' || person_name)
             NOT IN (SELECT value FROM json_each(?2))`,
    )
    .bind(JSON.stringify(itemIds), JSON.stringify(keys));
  return [...upserts, stale];
}

function attachmentStatements(
  db: D1Database,
  files: { itemId: number; file: ParsedAgendaAttachment }[],
  snapshotId: number,
  at: string,
): D1PreparedStatement[] {
  const seen = new Set<string>();
  const rows: unknown[][] = [];
  for (const { itemId, file: a } of files) {
    const key = `${itemId}|${a.vendorAttachmentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push([itemId, a.vendorAttachmentId, a.label, a.url, snapshotId, at]);
  }
  return multiRow(
    db,
    rows,
    (values) =>
      `INSERT INTO agenda_item_attachments (agenda_item_id, vendor_attachment_id, label, url,
                                            snapshot_id, updated_at)
       VALUES ${values}
       ON CONFLICT (agenda_item_id, vendor_attachment_id) DO UPDATE SET
         label = excluded.label, url = excluded.url, snapshot_id = excluded.snapshot_id,
         updated_at = excluded.updated_at
       WHERE label IS NOT excluded.label OR url IS NOT excluded.url`,
  );
}

/**
 * Reasons that are the platform's answer, not a failure to get one: CivicClerk lists the event with
 * no agenda (or a file only), or lists it no more. Logged with the status `no_agenda`.
 */
export const NO_AGENDA_REASONS = ["no_agenda", "not_listed"] as const;
const isNoAgenda = (reason: string) => (NO_AGENDA_REASONS as readonly string[]).includes(reason);

/** Items the loader could not get (a wall, robots, 404, no agenda): logged, nothing else changes. */
export async function recordAgendaFetchFailure(
  db: D1Database,
  input: AgendaFailureInput,
): Promise<void> {
  const m = await loadMeeting(db, input.meetingId);
  if (!/^[a-z0-9_:.-]{1,60}$/i.test(input.reason)) {
    throw new AgendaInputError("reason must be a short token (http_404, robots, wall_403, ...)");
  }
  if (input.kind === "votes") {
    // The roll-call pass counts failures per item (listPendingRollcalls): the item must be named
    // and be one of this meeting's.
    if (m.platform !== "legistar" || !input.vendorItemId) {
      throw new AgendaInputError("votes failures are for Legistar items, with vendor_item_id");
    }
    const row = await db
      .prepare(`SELECT 1 ok FROM agenda_items WHERE meeting_id = ? AND vendor_item_id = ?`)
      .bind(m.id, input.vendorItemId)
      .first<{ ok: number }>();
    if (!row) throw new AgendaInputError(`item ${input.vendorItemId} is not on meeting ${m.id}`);
  }
  await recordFlowRun(db, {
    flow: AGENDA_ITEMS_FLOW,
    subjectId: `meeting:${m.id}`,
    status: input.kind === "items" && isNoAgenda(input.reason) ? "no_agenda" : "fetch_failed",
    method: input.kind,
    failureReason: input.reason,
    detail: {
      url: input.url.slice(0, 500),
      ...(input.kind === "votes" ? { item: input.vendorItemId } : {}),
    },
  });
}

/** Validates the body of `POST /admin/agenda-items/responses`. */
export function parseAgendaPost(
  body: unknown,
):
  | { ok: true; kind: "response"; input: AgendaResponseInput }
  | { ok: true; kind: "failure"; input: AgendaFailureInput }
  | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const id = b.meeting_id;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
    return { ok: false, error: "meeting_id must be a positive integer" };
  }
  const kind = b.kind ?? "items";
  if (kind !== "items" && kind !== "votes") {
    return { ok: false, error: `kind must be one of ${AGENDA_RESPONSE_KINDS.join(", ")}` };
  }
  if (typeof b.url !== "string" || b.url.length === 0 || b.url.length > 2000) {
    return { ok: false, error: "url is required" };
  }
  const vendorItemId = b.vendor_item_id;
  if (
    vendorItemId !== undefined &&
    (typeof vendorItemId !== "string" || vendorItemId.length > 40)
  ) {
    return { ok: false, error: "vendor_item_id must be a short string" };
  }
  if (typeof b.failure === "string") {
    return {
      ok: true,
      kind: "failure",
      input: {
        meetingId: id,
        kind,
        url: b.url,
        reason: b.failure,
        ...(typeof vendorItemId === "string" ? { vendorItemId } : {}),
      },
    };
  }
  if (typeof b.body !== "string") {
    return { ok: false, error: "body (the raw response text) or failure is required" };
  }
  return {
    ok: true,
    kind: "response",
    input: {
      meetingId: id,
      kind,
      url: b.url,
      contentType: typeof b.content_type === "string" ? b.content_type.slice(0, 200) : "",
      body: b.body,
      ...(typeof vendorItemId === "string" ? { vendorItemId } : {}),
    },
  };
}

// ── What to load ────────────────────────────────────────────────────────────────────────────

export interface AgendaMeetingRow {
  meetingId: number;
  governmentId: string;
  platform: AgendaItemPlatform;
  tenant: string;
  vendorEventId: string;
  meetingDate: string;
  /** The agenda file the index recorded (AgendaCenter reads its items from this PDF). */
  agendaUrl: string | null;
  /** Last time this meeting's items were loaded (flow agenda_items_load), or null. */
  itemsLoadedAt: string | null;
  /** The government's people, for a run that reads the biggest first. */
  population: number | null;
}

export interface AgendaMeetingsQuery {
  now?: Date;
  platform: AgendaItemPlatform | null;
  state: string | null;
  since: string;
  until: string;
  /** Only meetings not read AGENDA_SETTLE_DAYS or more after they were held. */
  pendingOnly: boolean;
  /**
   * Today (YYYY-MM-DD): leave out a meeting whose reads since it settled keep failing, or keep
   * finding no agenda, until the gap
   * after the last one has passed (1, 2, 4, 8, then 16 days). Omitted = ask every time.
   */
  retryOn?: string;
  /**
   * With pendingOnly, for AgendaCenter: the parser that will read the PDFs
   * (AGENDA_PDF_PARSER_VERSION). Leaves out an agenda file already read after its meeting (two days
   * on by date: ran_at is UTC, meeting_date local, and an evening run in UTC is still the day
   * before in the west), or less
   * than AGENDA_PDF_RECHECK_DAYS ago, when that read loaded items (any parser) or this same parser
   * (or one whose refusals stand, AGENDA_PDF_REFUSALS_STAND) refused it. An agenda PDF carries no outcomes, so nothing arrives later to read it again for.
   */
  pdfParser?: { version: string; now: Date } | undefined;
  /** Only governments of at most this many people. */
  maxPopulation?: number;
  /** Only governments with no current agenda item, on any platform. */
  withoutItems?: boolean;
  /**
   * Only meetings with an agenda link whose agenda no run has had an answer for, whatever it was; a
   * server error (5xx) is none until the third day of them. Only on active sources, and not of a client that
   * stopped its platform (platform-refusal.ts) in the last NEVER_ASKED_REFUSED_DAYS: the run would ask
   * it first again, and stop again.
   */
  neverAsked?: boolean;
  afterId: number;
  /** Last meeting id to look at, so one query covers a slice of the table. Omitted = no bound. */
  throughId?: number;
  limit: number;
}

/**
 * AgendaCenter parser versions that read what an earlier one read and only refuse more: what the
 * earlier one refused stays refused, so those PDFs are not downloaded again.
 */
export const AGENDA_PDF_REFUSALS_STAND: Readonly<Record<string, readonly string[]>> = {
  "agenda-pdf/2026-12-24.5": ["agenda-pdf/2026-12-24.1", "agenda-pdf/2026-12-24.4"],
};

/** neverAsked: a meeting the server failed on this many days is left alone. */
export const NEVER_ASKED_MAX_ERRORS = 3;
export const NEVER_ASKED_REFUSED_DAYS = 30;
const SERVER_ERROR = `(f.status = 'fetch_failed' AND COALESCE(f.failure_reason, '') LIKE 'http_5%')`;

/**
 * Meetings whose items the loader should read: on an agenda-item platform, held between since
 * and until, not cancelled or withdrawn, on an unshared source; in meeting id order (page on with
 * afterId).
 */
export async function listAgendaMeetings(
  db: D1Database,
  q: AgendaMeetingsQuery,
): Promise<AgendaMeetingRow[]> {
  const limit = Math.min(Math.max(q.limit, 1), MAX_AGENDA_MEETINGS_PAGE);
  const platforms = q.platform ? [q.platform] : [...AGENDA_ITEM_PLATFORMS];
  const extra: (string | number)[] = [];
  const param = (v: string | number) => `?${7 + platforms.length + extra.push(v)}`;
  const slice = q.throughId === undefined ? "" : `AND m.id <= ${param(q.throughId)}`;
  let pdfDone = "";
  if (q.pdfParser !== undefined) {
    const { version } = q.pdfParser;
    const refusers = [version, ...(AGENDA_PDF_REFUSALS_STAND[version] ?? [])].map(param).join(", ");
    const recent = param(
      new Date(q.pdfParser.now.getTime() - AGENDA_PDF_RECHECK_DAYS * 86_400_000).toISOString(),
    );
    pdfDone = `AND (?6 = 0 OR m.platform != 'agendacenter' OR NOT EXISTS (
               SELECT 1 FROM flow_runs f WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || m.id
                 AND f.method = 'items'
                 AND (f.status = 'loaded' OR (f.status = 'parse_failed'
                        AND json_extract(f.detail, '$.parser') IN (${refusers})))
                 AND ${sameAgendaPdfSql("json_extract(f.detail, '$.url')", "substr(m.agenda_url, 1, 500)")}
                 AND (substr(f.ran_at, 1, 10) > date(m.meeting_date, '+1 day') OR f.ran_at > ${recent})))`;
  }
  const small =
    q.maxPopulation === undefined ? "" : `AND g.population <= ${param(q.maxPopulation)}`;
  const without = q.withoutItems
    ? `AND NOT EXISTS (SELECT 1 FROM agenda_items i
                        WHERE i.government_id = m.government_id AND i.superseded_at IS NULL)`
    : "";
  const neverAsked = q.neverAsked
    ? `AND m.agenda_url IS NOT NULL AND s.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM flow_runs f WHERE f.flow = ?1
                         AND f.subject_id = 'meeting:' || m.id AND f.method = 'items'
                         AND NOT ${SERVER_ERROR})
         AND (SELECT COUNT(DISTINCT substr(f.ran_at, 1, 10)) FROM flow_runs f WHERE f.flow = ?1
                AND f.subject_id = 'meeting:' || m.id AND f.method = 'items')
             < ${NEVER_ASKED_MAX_ERRORS}
         AND NOT EXISTS (SELECT 1 FROM flow_runs p, json_each(p.detail, '$.refusals') r
                         WHERE p.flow = '${PLATFORM_REFUSAL_FLOW}' AND p.subject_id = m.platform
                           AND p.ran_at > ${param(
                             new Date(
                               (q.now ?? new Date()).getTime() -
                                 NEVER_ASKED_REFUSED_DAYS * 86_400_000,
                             ).toISOString(),
                           )}
                           AND json_extract(r.value, '$.tenant') = s.tenant)`
    : "";
  // Another parser's refusal says nothing about what this one will read: no gap for it.
  const refusals =
    q.pdfParser === undefined
      ? ""
      : `AND NOT (m.platform = 'agendacenter' AND f.status = 'parse_failed')`;
  const gap =
    q.retryOn === undefined
      ? ""
      : `AND NOT EXISTS (
               SELECT 1 FROM flow_runs f WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || m.id
                 AND f.status IN ('fetch_failed', 'parse_failed', 'no_agenda') AND f.method = 'items'
                 AND substr(f.ran_at, 1, 10) >= date(m.meeting_date, '+${AGENDA_SETTLE_DAYS} days')
                 ${refusals}
               GROUP BY f.subject_id
               HAVING date(substr(MAX(f.ran_at), 1, 10),
                           '+' || (1 << MIN(COUNT(*) - 1, 4)) || ' days') > ${param(q.retryOn)})`;
  const { results } = await db
    .prepare(
      `SELECT m.id meeting_id, m.government_id, m.platform, s.tenant, m.vendor_event_id,
              m.meeting_date, m.agenda_url, g.population,
              (SELECT MAX(f.ran_at) FROM flow_runs f
               WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || m.id AND f.status = 'loaded'
                 AND f.method = 'items') items_loaded_at
       FROM meetings m
       JOIN meeting_sources s ON s.id = m.meeting_source_id
       JOIN governments g ON g.id = m.government_id
       LEFT JOIN meeting_details d ON d.meeting_id = m.id
       WHERE m.platform IN (${platforms.map((_, i) => `?${i + 8}`).join(", ")})
         AND s.status != 'shared' AND m.cancelled = 0 AND d.withdrawn_at IS NULL
         AND ${clientOpenSql("s", q.now ?? new Date())}
         AND (m.platform != 'agendacenter' OR m.agenda_url IS NOT NULL)
         AND m.meeting_date >= ?2 AND m.meeting_date <= ?3
         AND (?4 IS NULL OR g.state = ?4)
         AND m.id > ?5
         -- Pending: not read AGENDA_SETTLE_DAYS or more after the meeting. Outcomes and roll calls
         -- arrive with the minutes, often a week or two after the meeting, so an earlier read
         -- (agenda not yet out, outcomes not yet recorded) does not count. Whole days also absorb
         -- the gap between ran_at (UTC) and meeting_date (local).
         AND (?6 = 0 OR NOT EXISTS (
               SELECT 1 FROM flow_runs f WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || m.id
                 AND f.status = 'loaded' AND f.method = 'items'
                 AND substr(f.ran_at, 1, 10) >= date(m.meeting_date, '+${AGENDA_SETTLE_DAYS} days')))
         ${pdfDone}
         ${small}
         ${without}
         ${neverAsked}
         ${slice}
         ${gap}
       ORDER BY m.id LIMIT ?7`,
    )
    .bind(
      AGENDA_ITEMS_FLOW,
      q.since,
      q.until,
      q.state,
      q.afterId,
      q.pendingOnly ? 1 : 0,
      limit,
      ...platforms,
      ...extra,
    )
    .all<{
      meeting_id: number;
      government_id: string;
      platform: AgendaItemPlatform;
      tenant: string;
      vendor_event_id: string;
      meeting_date: string;
      agenda_url: string | null;
      items_loaded_at: string | null;
      population: number | null;
    }>();
  return results.map((r) => ({
    meetingId: r.meeting_id,
    governmentId: r.government_id,
    platform: r.platform,
    tenant: r.tenant,
    vendorEventId: r.vendor_event_id,
    meetingDate: r.meeting_date,
    agendaUrl: r.agenda_url,
    itemsLoadedAt: r.items_loaded_at,
    population: r.population,
  }));
}

// ── Roll calls still to read (Legistar) ────────────────────────────────────────────────────

/**
 * Which logged votes failures say something about the item, not about webapi.legistar.com.
 * Walls (`wall_*`) and robots answers (`robots*`) are the host's: ignored here, so an outage or a
 * block never uses up good items (both scripts log them per item). A 5xx or a parse failure delays
 * the item ROLLCALL_RETRY_DAYS; only answers that are the item's own (a 4xx, too large, redirected
 * elsewhere, a body that does not parse) count toward ROLLCALL_MAX_FAILURES.
 */
const HOST_FAILURE = `(substr(f.failure_reason, 1, 5) = 'wall_' OR substr(f.failure_reason, 1, 6) = 'robots')`;
const ITEM_RETRY_FAILURE = `(f.status = 'parse_failed' OR (f.status = 'fetch_failed' AND NOT ${HOST_FAILURE}))`;
const ITEM_FINAL_FAILURE = `(f.status = 'parse_failed' OR (f.status = 'fetch_failed'
  AND (substr(f.failure_reason, 1, 6) = 'http_4' OR f.failure_reason IN ('too_large', 'redirected_off_host', 'redirected_off_tenant'))))`;

export interface PendingRollcall {
  /** agenda_items.id: the pass pages on with afterId = the last one. */
  agendaItemId: number;
  meetingId: number;
  tenant: string;
  /** Legistar EventItemId: the roll call is GET legistarVotesUrl(tenant, vendorItemId). */
  vendorItemId: string;
  meetingDate: string;
}

export interface PendingRollcallsQuery {
  state: string | null;
  /** Meeting dates, inclusive; null = no bound. */
  since: string | null;
  until: string | null;
  afterId: number;
  limit: number;
}

/**
 * Legistar items with a recorded result whose roll call is still to read, in agenda_items.id order.
 * The roll-call pass's cursor is this state in D1, not a file: an item leaves the list once a
 * `votes` read of it is logged (flow agenda_items_load, subject meeting:<id>, detail.item), so a
 * pass stopped anywhere and started again — from this session, another one or a CI runner —
 * resumes with the items still to read. A read counts when it found votes, when it was made
 * AGENDA_SETTLE_DAYS or more after the meeting (minutes are in), or, for an empty early read,
 * until those days have passed (then one more read). Failed reads are offered again
 * ROLLCALL_RETRY_DAYS after the last one, and never after ROLLCALL_MAX_FAILURES of the item's own
 * (host walls and robots blocks never count: ITEM_FINAL_FAILURE). Run one pass at a time: two
 * concurrent passes would read the same items and double the rate on the host.
 */
export async function listPendingRollcalls(
  db: D1Database,
  q: PendingRollcallsQuery,
  now: Date = new Date(),
): Promise<PendingRollcall[]> {
  const limit = Math.min(Math.max(q.limit, 1), MAX_ROLLCALLS_PAGE);
  const today = now.toISOString().slice(0, 10);
  const retryAfter = new Date(now.getTime() - ROLLCALL_RETRY_DAYS * 86_400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT i.id agenda_item_id, i.meeting_id, s.tenant, i.vendor_item_id, m.meeting_date
       FROM agenda_items i
       JOIN meetings m ON m.id = i.meeting_id
       JOIN meeting_sources s ON s.id = m.meeting_source_id
       JOIN governments g ON g.id = i.government_id
       WHERE i.platform = 'legistar' AND i.outcome IS NOT NULL AND i.superseded_at IS NULL
         -- A result read from the action text (no pass flag) has no roll call to fetch.
         AND (i.outcome_raw IS NULL OR i.outcome_raw NOT LIKE 'action:%')
         AND s.status != 'shared' AND i.id > ?2 AND ${clientOpenSql("s", now)}
         AND (?3 IS NULL OR g.state = ?3)
         AND (?4 IS NULL OR m.meeting_date >= ?4)
         AND (?5 IS NULL OR m.meeting_date <= ?5)
         -- An item with a live roll call is done. Misattributed votes are none (migration 0026), so
         -- any read of an item without live votes counts as an empty one, whatever its run's vote
         -- count says (runs before 0026 counted misattributed votes): it holds until the meeting
         -- has settled, and a read made after that is final.
         AND NOT EXISTS (SELECT 1 FROM agenda_item_votes v
                         WHERE v.agenda_item_id = i.id AND ${LIVE_VOTE_SQL})
         AND NOT EXISTS (
               SELECT 1 FROM flow_runs f
               WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || i.meeting_id
                 AND f.method = 'votes' AND f.status = 'loaded'
                 AND json_extract(f.detail, '$.item') = i.vendor_item_id
                 AND (substr(f.ran_at, 1, 10) >= date(m.meeting_date, '+${AGENDA_SETTLE_DAYS} days')
                      OR ?6 < date(m.meeting_date, '+${AGENDA_SETTLE_DAYS} days')))
         AND NOT EXISTS (
               SELECT 1 FROM flow_runs f
               WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || i.meeting_id
                 AND f.method = 'votes' AND json_extract(f.detail, '$.item') = i.vendor_item_id
                 AND ${ITEM_RETRY_FAILURE} AND f.ran_at >= ?7)
         AND (SELECT COUNT(*) FROM flow_runs f
              WHERE f.flow = ?1 AND f.subject_id = 'meeting:' || i.meeting_id
                AND f.method = 'votes' AND json_extract(f.detail, '$.item') = i.vendor_item_id
                AND ${ITEM_FINAL_FAILURE}) < ${ROLLCALL_MAX_FAILURES}
       ORDER BY i.id LIMIT ?8`,
    )
    .bind(AGENDA_ITEMS_FLOW, q.afterId, q.state, q.since, q.until, today, retryAfter, limit)
    .all<{
      agenda_item_id: number;
      meeting_id: number;
      tenant: string;
      vendor_item_id: string;
      meeting_date: string;
    }>();
  return results.map((r) => ({
    agendaItemId: r.agenda_item_id,
    meetingId: r.meeting_id,
    tenant: r.tenant,
    vendorItemId: r.vendor_item_id,
    meetingDate: r.meeting_date,
  }));
}

// ── Backfill (stored rows, no refetch) ──────────────────────────────────────────────────────

/** POST /admin/agenda-items/backfill page size cap. */
export const MAX_BACKFILL_PAGE = 1000;

export interface AgendaBackfillResult {
  scanned: number;
  /** Legistar items whose result changed by their stored action text (given one, or a hold's cleared). */
  outcomes: number;
  /** Rows marked superseded as empty section headings. */
  headings: number;
  dryRun: boolean;
  /** Pass as afterId for the next page; null when this page was the last. */
  nextAfterId: number | null;
  examples: { id: number; change: "outcome" | "heading"; title: string; value?: string }[];
}

/**
 * Applies today's rules to rows stored under older ones, without refetching anything: a Legistar
 * item with no result but an action that states one gets it (outcomeFromAction, outcome_raw
 * `action: ...`); a Legistar item "passed" by a motion to hold, table or refer it
 * (isDeferralAction) loses that result; a top-level, matter-less row of a meeting sectioned by
 * its numbers (a live row with a nested number, "2.1", has a section), on eScribe only, whose
 * title is a section's name or an ALL-CAPS heading (looksLikeEmptySection) and which has no file
 * is marked superseded
 * (`empty_heading`, evidence: the row's own snapshot). Legistar headings come from a re-read
 * through the parser. Rows are never deleted. Pages by agenda_items.id.
 */
export async function backfillAgendaItems(
  db: D1Database,
  q: { afterId: number; limit: number; dryRun: boolean },
  now: Date = new Date(),
): Promise<AgendaBackfillResult> {
  const limit = Math.min(Math.max(q.limit, 1), MAX_BACKFILL_PAGE);
  const { results } = await db
    .prepare(
      `SELECT i.id, i.platform, i.item_number, i.matter_id, i.matter_file, i.title, i.outcome,
              i.action, i.snapshot_id,
              EXISTS (SELECT 1 FROM agenda_item_attachments a WHERE a.agenda_item_id = i.id) filed,
              EXISTS (SELECT 1 FROM agenda_items x WHERE x.meeting_id = i.meeting_id
                        AND x.section IS NOT NULL AND x.superseded_at IS NULL
                        AND (rtrim(x.item_number, '.)') LIKE '%.%'
                             OR rtrim(x.item_number, '.)') LIKE '%-%')) sectioned
       FROM agenda_items i
       WHERE i.id > ?1 AND i.superseded_at IS NULL
       ORDER BY i.id LIMIT ?2`,
    )
    .bind(q.afterId, limit)
    .all<{
      id: number;
      platform: string;
      item_number: string | null;
      matter_id: string | null;
      matter_file: string | null;
      title: string;
      outcome: string | null;
      action: string | null;
      snapshot_id: number;
      filed: number;
      sectioned: number;
    }>();
  const at = now.toISOString();
  const writes: D1PreparedStatement[] = [];
  const examples: AgendaBackfillResult["examples"] = [];
  let outcomes = 0;
  let headings = 0;
  for (const r of results) {
    const topLevel =
      r.item_number !== null &&
      isItemNumber(r.item_number) &&
      !/[.-]/.test(numberStem(r.item_number));
    // eScribe only. A stored Legistar row cannot tell a department heading from a lettered section
    // (Contra Costa's numbered acts, #245): Legistar takes its headings from the parser on a
    // re-read, never from this backfill. CivicClerk trees are judged against their PDF.
    if (
      r.platform === "escribe" &&
      topLevel &&
      r.matter_id === null &&
      r.matter_file === null &&
      r.outcome === null &&
      r.action === null &&
      r.sectioned === 1 &&
      // The parser keeps a row with files of its own (escribeSections): so does this.
      r.filed === 0 &&
      looksLikeEmptySection(r.title)
    ) {
      headings++;
      if (examples.length < 20) examples.push({ id: r.id, change: "heading", title: r.title });
      writes.push(
        db
          .prepare(
            `UPDATE agenda_items SET superseded_at = ?, superseded_reason = 'empty_heading',
                                     superseded_snapshot_id = ?
             WHERE id = ? AND superseded_at IS NULL`,
          )
          .bind(at, r.snapshot_id, r.id),
      );
      continue;
    }
    // A passing motion to hold, table or refer an item is no result for it (Milwaukee "HELD TO
    // CALL OF THE CHAIR", pass flag 1).
    if (r.platform === "legistar" && r.outcome === "passed" && isDeferralAction(r.action)) {
      outcomes++;
      if (examples.length < 20) {
        examples.push({ id: r.id, change: "outcome", title: r.title.slice(0, 80), value: "none" });
      }
      writes.push(
        db
          .prepare(
            `UPDATE agenda_items SET outcome = NULL, outcome_raw = NULL, updated_at = ?
             WHERE id = ? AND outcome = 'passed'`,
          )
          .bind(at, r.id),
      );
      continue;
    }
    if (r.platform === "legistar" && r.outcome === null) {
      const outcome = outcomeFromAction(r.action);
      if (outcome) {
        outcomes++;
        if (examples.length < 20) {
          examples.push({
            id: r.id,
            change: "outcome",
            title: r.title.slice(0, 80),
            value: r.action ?? "",
          });
        }
        writes.push(
          db
            .prepare(
              `UPDATE agenda_items SET outcome = ?, outcome_raw = ?, updated_at = ?
               WHERE id = ? AND outcome IS NULL`,
            )
            .bind(outcome, `action: ${r.action}`.slice(0, MAX_TEXT), at, r.id),
        );
      }
    }
  }
  if (!q.dryRun) await runBatched(db, writes);
  return {
    scanned: results.length,
    outcomes,
    headings,
    dryRun: q.dryRun,
    nextAfterId: results.length === limit ? results[results.length - 1]!.id : null,
    examples,
  };
}

// ── Vote attribution re-shape (stored raw answers, no refetch) ──────────────────────────────

/** POST /admin/agenda-items/votes-attribution page size cap (items; one R2 read per answer). */
export const MAX_REATTRIBUTE_PAGE = 50;
/** R2 reads in flight at once during a re-shape page. */
const REATTRIBUTE_CONCURRENCY = 8;

export interface VoteReattributionResult {
  /** Legistar items with votes on this page. */
  scanned: number;
  /** Their vote rows. */
  votes: number;
  /** Vote rows by class, as re-read from their stored answers. */
  byClass: Record<AgendaVoteAttribution, number>;
  /** Rows whose stored source or class differs from the re-read (written unless dryRun). */
  changed: number;
  /** Rows left as they are: answer missing in R2, not a Legistar votes answer, unparseable, or
   *  the member is not in it. */
  unreadable: number;
  dryRun: boolean;
  /** Pass as afterId for the next page; null when this page was the last. */
  nextAfterId: number | null;
  /** Items with a non-direct vote (first 20 of the page), for hand checks. */
  examples: {
    itemId: number;
    meetingId: number;
    tenant: string | null;
    requested: string;
    source: string;
    attribution: AgendaVoteAttribution;
    votes: number;
  }[];
  unreadableExamples: { itemId: number; snapshotId: number; reason: string }[];
}

/**
 * Re-classes stored Legistar votes by the item their roll call was really taken on
 * (VoteEventItemId, classifyVoteSource), from the raw answer each vote row points at
 * (snapshot_id -> R2): nothing is fetched upstream. Only source_vendor_item_id, attribution and
 * updated_at change; no vote is deleted. The requested item is the row's own agenda item, never
 * the snapshot's URL (identical answers share one snapshot). Superseded items are classed too.
 * Pages by agenda_items.id.
 */
export async function reattributeLegistarVotes(
  db: D1Database,
  bucket: R2Bucket,
  q: { afterId: number; limit: number; dryRun: boolean },
  now: Date = new Date(),
): Promise<VoteReattributionResult> {
  const limit = Math.min(Math.max(q.limit, 1), MAX_REATTRIBUTE_PAGE);
  const { results: items } = await db
    .prepare(
      `SELECT i.id, i.meeting_id, i.vendor_item_id, s.tenant
       FROM agenda_items i
       JOIN meetings m ON m.id = i.meeting_id
       LEFT JOIN meeting_sources s ON s.id = m.meeting_source_id
       WHERE i.platform = 'legistar' AND i.id > ?1
         AND EXISTS (SELECT 1 FROM agenda_item_votes v WHERE v.agenda_item_id = i.id)
       ORDER BY i.id LIMIT ?2`,
    )
    .bind(q.afterId, limit)
    .all<{ id: number; meeting_id: number; vendor_item_id: string; tenant: string | null }>();
  const byClass: Record<AgendaVoteAttribution, number> = {
    direct: 0,
    inherited: 0,
    misattributed: 0,
  };
  const out: VoteReattributionResult = {
    scanned: items.length,
    votes: 0,
    byClass,
    changed: 0,
    unreadable: 0,
    dryRun: q.dryRun,
    nextAfterId: items.length === limit ? items[items.length - 1]!.id : null,
    examples: [],
    unreadableExamples: [],
  };
  if (items.length === 0) return out;

  const ids = JSON.stringify(items.map((i) => i.id));
  const meetingIds = JSON.stringify([...new Set(items.map((i) => i.meeting_id))]);
  const [voteRes, meetingRes] = await db.batch([
    db
      .prepare(
        `SELECT v.id, v.agenda_item_id, v.person_name, v.source_vendor_item_id, v.attribution,
                v.snapshot_id, ss.r2_key, ss.source
         FROM agenda_item_votes v JOIN source_snapshots ss ON ss.id = v.snapshot_id
         WHERE v.agenda_item_id IN (SELECT value FROM json_each(?1))
         ORDER BY v.id`,
      )
      .bind(ids),
    db
      .prepare(
        `SELECT meeting_id, vendor_item_id FROM agenda_items
         WHERE meeting_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(meetingIds),
  ]);
  type VoteRec = {
    id: number;
    agenda_item_id: number;
    person_name: string;
    source_vendor_item_id: string | null;
    attribution: string | null;
    snapshot_id: number;
    r2_key: string;
    source: string;
  };
  const votes = (voteRes as { results?: VoteRec[] } | undefined)?.results ?? [];
  const meetingItems = new Map<number, Set<string>>();
  for (const r of ((meetingRes as { results?: unknown[] } | undefined)?.results ?? []) as {
    meeting_id: number;
    vendor_item_id: string;
  }[]) {
    let set = meetingItems.get(r.meeting_id);
    if (!set) meetingItems.set(r.meeting_id, (set = new Set()));
    set.add(r.vendor_item_id);
  }

  // Rows of each meeting's latest items answer count as its items too (dropped consent blocks).
  const answerKeys = await latestItemsAnswers(db, [...new Set(items.map((i) => i.meeting_id))]);
  const meetingList = [...answerKeys.keys()];
  for (let i = 0; i < meetingList.length; i += REATTRIBUTE_CONCURRENCY) {
    await Promise.all(
      meetingList.slice(i, i + REATTRIBUTE_CONCURRENCY).map(async (id) => {
        let set = meetingItems.get(id);
        if (!set) meetingItems.set(id, (set = new Set()));
        await addAnswerItemIds(bucket, answerKeys.get(id), set);
      }),
    );
  }

  // Each stored answer once: member name -> the item its vote was taken on.
  const answers = new Map<number, Map<string, string | null> | string>();
  const snaps = [...new Map(votes.map((v) => [v.snapshot_id, v])).values()];
  for (let i = 0; i < snaps.length; i += REATTRIBUTE_CONCURRENCY) {
    await Promise.all(
      snaps.slice(i, i + REATTRIBUTE_CONCURRENCY).map(async (v) => {
        if (v.source !== "agenda_votes_legistar") {
          answers.set(v.snapshot_id, `snapshot source is ${v.source}`);
          return;
        }
        const obj = await bucket.get(v.r2_key);
        if (!obj) {
          answers.set(v.snapshot_id, "answer missing in R2");
          return;
        }
        try {
          const parsed = parseLegistarVotes(await obj.text());
          answers.set(
            v.snapshot_id,
            new Map(parsed.map((p) => [p.personName, p.sourceItemId ?? null])),
          );
        } catch (err) {
          answers.set(v.snapshot_id, err instanceof Error ? err.message : String(err));
        }
      }),
    );
  }

  const itemById = new Map(items.map((i) => [i.id, i]));
  const updates: { id: number; snap: number; s: string | null; a: AgendaVoteAttribution }[] = [];
  const perItem = new Map<number, { source: string; a: AgendaVoteAttribution; n: number }>();
  for (const v of votes) {
    out.votes++;
    const item = itemById.get(v.agenda_item_id)!;
    const answer = answers.get(v.snapshot_id);
    const unreadable = (reason: string) => {
      out.unreadable++;
      if (out.unreadableExamples.length < 20) {
        out.unreadableExamples.push({ itemId: item.id, snapshotId: v.snapshot_id, reason });
      }
    };
    if (answer === undefined || typeof answer === "string") {
      unreadable(answer ?? "answer not read");
      continue;
    }
    if (!answer.has(v.person_name)) {
      unreadable("member not in the answer");
      continue;
    }
    const source = answer.get(v.person_name) ?? null;
    const a = classifyVoteSource(
      item.vendor_item_id,
      source,
      meetingItems.get(item.meeting_id) ?? new Set(),
    );
    byClass[a]++;
    if (a !== "direct" && source !== null) {
      const seen = perItem.get(item.id);
      if (seen) seen.n++;
      else perItem.set(item.id, { source, a, n: 1 });
    }
    if (v.source_vendor_item_id !== source || v.attribution !== a) {
      out.changed++;
      updates.push({ id: v.id, snap: v.snapshot_id, s: source, a });
    }
  }
  for (const [itemId, e] of perItem) {
    if (out.examples.length >= 20) break;
    const item = itemById.get(itemId)!;
    out.examples.push({
      itemId,
      meetingId: item.meeting_id,
      tenant: item.tenant,
      requested: item.vendor_item_id,
      source: e.source,
      attribution: e.a,
      votes: e.n,
    });
  }
  if (!q.dryRun && updates.length > 0) {
    const at = now.toISOString();
    const writes: D1PreparedStatement[] = [];
    for (let i = 0; i < updates.length; i += 500) {
      writes.push(
        db
          .prepare(
            `UPDATE agenda_item_votes
             SET source_vendor_item_id = u.s, attribution = u.a, updated_at = ?2
             FROM (SELECT json_extract(value, '$.id') id, json_extract(value, '$.s') s,
                          json_extract(value, '$.a') a, json_extract(value, '$.snap') snap
                   FROM json_each(?1)) u
             -- A vote re-posted since this page read it carries its new answer's class already.
             WHERE agenda_item_votes.id = u.id AND agenda_item_votes.snapshot_id = u.snap`,
          )
          .bind(JSON.stringify(updates.slice(i, i + 500)), at),
      );
    }
    await db.batch(writes);
  }
  return out;
}

// ── Status (read-only) ──────────────────────────────────────────────────────────────────────

export interface AgendaPlatformStatus {
  platform: string;
  items: number;
  meetings: number;
  governments: number;
  matterLinked: number;
  withOutcome: number;
  passed: number;
  failed: number;
  withVotes: number;
  withAttachments: number;
}

export interface AgendaItemsStatus {
  platforms: AgendaPlatformStatus[];
  totals: {
    /** Items marked superseded (not counted anywhere else). */
    superseded: number;
    items: number;
    meetings: number;
    governments: number;
    /** Live votes: misattributed ones are left out (LIVE_VOTE_SQL). */
    votes: number;
    attachments: number;
    attachmentsWithUrl: number;
  };
  /** Every stored vote of a live item by attribution (unclassified = NULL: CivicClerk, not yet re-shaped). */
  votesByAttribution: Record<string, number>;
  byType: Record<string, number>;
  byTopic: Record<string, number>;
  /** agenda_items_load runs in the last 7 days, by kind and status. */
  recentLoads: { kind: string | null; status: string; runs: number; last: string | null }[];
  /** Meetings whose items were loaded vs meetings on agenda-item platforms. */
  meetingsLoaded: number;
  meetingsOnPlatforms: number;
}

type StatusRow = Record<string, unknown>;
const statusRows = (r: unknown) => (r as { results?: StatusRow[] } | undefined)?.results ?? [];
const statusNum = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const statusText = (v: unknown) => (typeof v === "string" ? v : null);
const statusTally = (r: unknown) =>
  Object.fromEntries(statusRows(r).map((x) => [statusText(x.k) ?? "untagged", statusNum(x.n)]));

// The status is read in parts, one small D1 call each (GET /admin/agenda-items/status?part=…).
// Asked as one 10-statement batch it took ~10 s of D1 time at 576k items and answered HTTP 500 in
// production (2026-12-05, tasks/odw-agenda-status-500): the platform GROUP BY alone read 1.0M
// rows in 5.5 s, and D1 stayed busy for the next requests. Keep each part to a few statements.

/** One platform's live items: meetings, governments, matter links, outcomes, votes, files. */
export async function agendaPlatformStatus(
  db: D1Database,
  platform: AgendaItemPlatform,
): Promise<AgendaPlatformStatus> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) items, COUNT(DISTINCT i.meeting_id) meetings,
              COUNT(DISTINCT i.government_id) governments,
              SUM(i.matter_id IS NOT NULL OR i.matter_file IS NOT NULL) matter_linked,
              SUM(i.outcome IS NOT NULL) with_outcome, SUM(i.outcome = 'passed') passed,
              SUM(i.outcome = 'failed') failed,
              SUM(EXISTS (SELECT 1 FROM agenda_item_votes v
                          WHERE v.agenda_item_id = i.id AND ${LIVE_VOTE_SQL})) with_votes,
              SUM(EXISTS (SELECT 1 FROM agenda_item_attachments a WHERE a.agenda_item_id = i.id))
                with_attachments
       FROM agenda_items i WHERE i.superseded_at IS NULL AND i.platform = ?1`,
    )
    .bind(platform)
    .first<StatusRow>();
  return {
    platform,
    items: statusNum(r?.items),
    meetings: statusNum(r?.meetings),
    governments: statusNum(r?.governments),
    matterLinked: statusNum(r?.matter_linked),
    withOutcome: statusNum(r?.with_outcome),
    passed: statusNum(r?.passed),
    failed: statusNum(r?.failed),
    withVotes: statusNum(r?.with_votes),
    withAttachments: statusNum(r?.with_attachments),
  };
}

/** Totals across platforms, and every stored vote of a live item by attribution. */
export async function agendaStatusTotals(
  db: D1Database,
): Promise<Pick<AgendaItemsStatus, "totals" | "votesByAttribution">> {
  const [items, attachments, attributions] = await db.batch([
    db.prepare(
      `SELECT SUM(superseded_at IS NULL) items, SUM(superseded_at IS NOT NULL) superseded,
              COUNT(DISTINCT CASE WHEN superseded_at IS NULL THEN meeting_id END) meetings,
              COUNT(DISTINCT CASE WHEN superseded_at IS NULL THEN government_id END) governments
       FROM agenda_items`,
    ),
    db.prepare(
      `SELECT COUNT(*) n, SUM(a.url IS NOT NULL) with_url FROM agenda_item_attachments a
         JOIN agenda_items i ON i.id = a.agenda_item_id WHERE i.superseded_at IS NULL`,
    ),
    // Live votes are every class but misattributed (LIVE_VOTE_SQL), so they are summed from this.
    db.prepare(
      `SELECT COALESCE(v.attribution, 'unclassified') k, COUNT(*) n
         FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
         WHERE i.superseded_at IS NULL GROUP BY 1`,
    ),
  ]);
  const it = statusRows(items)[0] ?? {};
  const att = statusRows(attachments)[0] ?? {};
  const votesByAttribution = statusTally(attributions);
  return {
    totals: {
      items: statusNum(it.items),
      meetings: statusNum(it.meetings),
      governments: statusNum(it.governments),
      votes: Object.entries(votesByAttribution)
        .filter(([k]) => k !== "misattributed")
        .reduce((a, [, n]) => a + n, 0),
      attachments: statusNum(att.n),
      attachmentsWithUrl: statusNum(att.with_url),
      superseded: statusNum(it.superseded),
    },
    votesByAttribution,
  };
}

/** Live items by rule tag: type and topic. */
export async function agendaStatusTags(
  db: D1Database,
): Promise<Pick<AgendaItemsStatus, "byType" | "byTopic">> {
  const [types, topics] = await db.batch([
    db.prepare(
      `SELECT item_type k, COUNT(*) n FROM agenda_items WHERE superseded_at IS NULL GROUP BY item_type`,
    ),
    db.prepare(
      `SELECT topic k, COUNT(*) n FROM agenda_items WHERE superseded_at IS NULL GROUP BY topic`,
    ),
  ]);
  return { byType: statusTally(types), byTopic: statusTally(topics) };
}

/** The last week's loads, and meetings loaded vs meetings on agenda-item platforms. */
export async function agendaStatusLoads(
  db: D1Database,
  now: Date = new Date(),
): Promise<Pick<AgendaItemsStatus, "recentLoads" | "meetingsLoaded" | "meetingsOnPlatforms">> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const inPlatforms = AGENDA_ITEM_PLATFORMS.map((p) => `'${p}'`).join(", ");
  const [loads, loaded, onPlatforms] = await db.batch([
    db
      .prepare(
        `SELECT method, status, COUNT(*) n, MAX(ran_at) last FROM flow_runs
           WHERE flow = ? AND ran_at >= ? GROUP BY method, status ORDER BY method, status`,
      )
      .bind(AGENDA_ITEMS_FLOW, weekAgo),
    db
      .prepare(
        `SELECT COUNT(DISTINCT subject_id) n FROM flow_runs
           WHERE flow = ? AND status = 'loaded' AND method = 'items'`,
      )
      .bind(AGENDA_ITEMS_FLOW),
    // As listAgendaMeetings: an AgendaCenter meeting with no agenda file has nothing to read.
    db.prepare(
      `SELECT COUNT(*) n FROM meetings WHERE platform IN (${inPlatforms})
         AND (platform != 'agendacenter' OR agenda_url IS NOT NULL)`,
    ),
  ]);
  return {
    recentLoads: statusRows(loads).map((r) => ({
      kind: statusText(r.method),
      status: statusText(r.status) ?? "unknown",
      runs: statusNum(r.n),
      last: statusText(r.last),
    })),
    meetingsLoaded: statusNum(statusRows(loaded)[0]?.n),
    meetingsOnPlatforms: statusNum(statusRows(onPlatforms)[0]?.n),
  };
}

/**
 * The whole status, part by part (platforms with no live items left out). Too much D1 work for
 * one Worker request at production size: the API serves it a part at a time; this is for tests
 * and scripts.
 */
export async function agendaItemsStatus(
  db: D1Database,
  now: Date = new Date(),
): Promise<AgendaItemsStatus> {
  const platforms: AgendaPlatformStatus[] = [];
  for (const p of [...AGENDA_ITEM_PLATFORMS].sort()) {
    const row = await agendaPlatformStatus(db, p);
    if (row.items > 0) platforms.push(row);
  }
  return {
    platforms,
    ...(await agendaStatusTotals(db)),
    ...(await agendaStatusTags(db)),
    ...(await agendaStatusLoads(db, now)),
  };
}

// ── Stored answers, read back (offline re-parse) ─────────────────────────────────────────────

/**
 * The largest stored agenda answer returned whole: the loader stores none larger
 * (MAX_MEETING_RESPONSE_BYTES).
 */
export const MAX_AGENDA_SNAPSHOT_BYTES = MAX_MEETING_RESPONSE_BYTES;

/**
 * The snapshot sources readAgendaSnapshot serves: every platform's items answers and Legistar's
 * votes answers (their VotePersonId keys the officials roster, core/src/officials.ts).
 */
export const AGENDA_SNAPSHOT_SOURCES: readonly string[] = [
  ...AGENDA_ITEM_PLATFORMS.map((p) => `agenda_items_${p}`),
  "agenda_votes_legistar",
];

/** One stored agenda-items answer, byte for byte, with where it came from. */
export interface AgendaSnapshot {
  snapshotId: number;
  source: string;
  sourceUrl: string;
  fetchedAt: string;
  body: string;
}

/**
 * A stored agenda answer (AGENDA_SNAPSHOT_SOURCES: `agenda_items_<platform>` or
 * `agenda_votes_legistar`) read back from R2, so a parser change can be measured on what was
 * fetched without asking the platform again. `not_found`: no such agenda snapshot, or its object is missing from R2; `too_large`: over
 * MAX_AGENDA_SNAPSHOT_BYTES (by the stored size, or by R2's when that is missing). Reads only.
 */
export async function readAgendaSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  snapshotId: number,
): Promise<AgendaSnapshot | "not_found" | "too_large"> {
  const row = await db
    .prepare(
      `SELECT id, source, source_url, r2_key, bytes, fetched_at FROM source_snapshots
        WHERE id = ?1 AND source IN (${AGENDA_SNAPSHOT_SOURCES.map((s) => `'${s}'`).join(", ")})`,
    )
    .bind(snapshotId)
    .first<{
      id: number;
      source: string;
      source_url: string;
      r2_key: string;
      bytes: number | null;
      fetched_at: string;
    }>();
  if (!row) return "not_found";
  if (typeof row.bytes === "number" && row.bytes > MAX_AGENDA_SNAPSHOT_BYTES) return "too_large";
  const obj = await bucket.get(row.r2_key);
  if (!obj) return "not_found";
  if (obj.size > MAX_AGENDA_SNAPSHOT_BYTES) return "too_large";
  return {
    snapshotId: row.id,
    source: row.source,
    sourceUrl: row.source_url,
    fetchedAt: row.fetched_at,
    body: await obj.text(),
  };
}

// ── Re-shape from the stored answer (no new read) ─────────────────────────────────────────────

/** Meetings scanned per page of reshapeAgendaItems (one R2 read and parse each). */
export const MAX_RESHAPE_PAGE = 25;

/** Changed rows a reshape page returns for reading by hand (all of them are counted). */
export const MAX_RESHAPE_SAMPLES = 40;

/** One row a reshape changes (or would change): the field values before and after. */
export interface ReshapeChange {
  meetingId: number;
  vendorItemId: string;
  title: string;
  /** "changed": number or section; "dropped": no longer listed (superseded); "listed": now an item. */
  kind: "changed" | "dropped" | "listed";
  before: { itemNumber: string | null; section: string | null } | null;
  after: { itemNumber: string | null; section: string | null } | null;
}

export interface ReshapeResult {
  dryRun: boolean;
  /** How many meetings the run is limited to; null: the whole platform. */
  limitedTo: number | null;
  /** Meetings looked at on this page. */
  scanned: number;
  /** Meetings whose latest answer is not final yet (read < AGENDA_SETTLE_DAYS after the
   * meeting): left to the loader's --pending re-read. */
  notFinal: number;
  /** Meetings with no stored items answer, or whose answer is missing or unparseable. */
  unreadable: number;
  /** Meetings whose live rows differ from today's parse of the stored answer. */
  meetingsChanged: number;
  rowsChanged: number;
  rowsDropped: number;
  /** keepDropped only: rows the answer no longer lists that stay items, for a later judgement. */
  rowsKept: number;
  /** The kept rows' ids (meeting and vendor item id; no text). */
  keptIds: { meetingId: number; vendorItemId: string }[];
  rowsListed: number;
  /**
   * CivicClerk: what becomes of each changed meeting's cross-check verdict (VERDICT_FATES,
   * agenda-verdict-carry.ts). All but `carried` leave the meeting to the cross-check.
   */
  verdicts: Record<VerdictFate, number>;
  /**
   * Every row whose section is lost, moved or gained, and every row dropped or listed, never
   * capped: what the gate samples from and an apply is held to (reshape-gate.ts).
   */
  sectionChanges: SectionChange[];
  /**
   * A write that met a meeting with changes its gate does not hold: that meeting and those after
   * it were not written, and nextAfterId points before it. Null otherwise.
   */
  refused: { meetingId: number; rows: SectionChange[] } | null;
  samples: ReshapeChange[];
  /** The last meeting id scanned: the next page's after_id; null when the scan is done. */
  nextAfterId: number | null;
}

/**
 * Platforms reshapeAgendaItems re-parses (eScribe items are read from rendered pages).
 * AgendaCenter is not one: its stored answer is the loader's reading, not the PDF, so a PDF
 * parser fix reaches stored rows by running the loader again.
 */
export const RESHAPE_PLATFORMS = ["legistar", "civicclerk", "escribe"] as const;
export type ReshapePlatform = (typeof RESHAPE_PLATFORMS)[number];

export function isReshapePlatform(value: unknown): value is ReshapePlatform {
  return (RESHAPE_PLATFORMS as readonly unknown[]).includes(value);
}

/**
 * Re-shapes one platform's meetings' items (Legistar unless `platform` says CivicClerk) from their
 * latest stored items answer with today's parser: no request to the platform, the same snapshot
 * (provenance unchanged). Only meetings whose answer is
 * final (fetched AGENDA_SETTLE_DAYS or more after the meeting) are re-shaped; later ones are the
 * loader's (--pending re-reads them). With dryRun, only counts and samples; otherwise the
 * changed meetings are written through the same path as a fresh read (shapeAgendaItems) and
 * logged as flow_runs method 'reshape' (never 'items', so the loader's own bookkeeping is
 * untouched). It writes only with a passed gate (reshape-gate.ts), and only meetings whose section
 * changes, row by row, are the gate's. Legistar roll calls (their own answers) are not touched; CivicClerk votes come in
 * the items answer and are re-written from the same one. A row the answer names as no item
 * (ParsedAgenda.notItems) is dropped even when the answer lists no item. Pages by meeting id.
 */
export async function reshapeAgendaItems(
  db: D1Database,
  bucket: R2Bucket,
  opts: {
    afterId: number;
    limit: number;
    platform?: ReshapePlatform;
    statementBudget?: number;
    /** Only these meetings (reshapeIds); no other is read or written. */
    meetingIds?: readonly number[] | null | undefined;
    /**
     * No-drop mode: rows today's parse no longer lists are left live as they are (their section
     * and number untouched) and reported in `keptIds`; only the rows it lists are written. They
     * stay live until a later read or a reshape without this flag supersedes them: reshape only
     * touches final meetings, which the loader's --pending usually no longer re-reads, so the ids
     * are the record of what to judge.
     */
    keepDropped?: boolean;
  } & ({ dryRun: true } | { dryRun: false; gate: PassedGate }),
  now: Date = new Date(),
): Promise<ReshapeResult> {
  const platform = opts.platform ?? "legistar";
  const gate = opts.dryRun ? null : opts.gate;
  if (gate && (gate.platform !== platform || gate.keepDropped !== (opts.keepDropped === true)))
    throw new Error("the reshape's gate is for another platform or mode");
  const only = opts.meetingIds ?? null;
  if (gate && JSON.stringify(gate.meetingIds) !== JSON.stringify(only))
    throw new Error("the reshape's gate is limited to other meetings");
  const limit = Math.min(Math.max(opts.limit, 1), MAX_RESHAPE_PAGE);
  const budget = Math.min(
    opts.statementBudget ?? RESHAPE_STATEMENT_BUDGET,
    RESHAPE_STATEMENT_BUDGET,
  );
  const { results: meetings } = await db
    .prepare(
      `SELECT m.id, m.government_id, m.platform, m.vendor_event_id, m.meeting_date, s.tenant,
              s.status
       FROM meetings m JOIN meeting_sources s ON s.id = m.meeting_source_id
       WHERE m.platform = ?3 AND s.status != 'shared' AND m.id > ?1
         ${only ? "AND m.id IN (SELECT value FROM json_each(?4))" : ""}
       ORDER BY m.id LIMIT ?2`,
    )
    .bind(opts.afterId, limit, platform, ...(only ? [JSON.stringify(only)] : []))
    .all<MeetingRef & { meeting_date: string }>();
  const out: ReshapeResult = {
    dryRun: opts.dryRun,
    limitedTo: only ? only.length : null,
    scanned: 0,
    notFinal: 0,
    unreadable: 0,
    meetingsChanged: 0,
    rowsChanged: 0,
    rowsDropped: 0,
    rowsKept: 0,
    keptIds: [],
    rowsListed: 0,
    verdicts: { carried: 0, items: 0, heading: 0, answer: 0, none: 0 },
    sectionChanges: [],
    refused: null,
    samples: [],
    nextAfterId: meetings.length === limit ? meetings[meetings.length - 1]!.id : null,
  };
  if (meetings.length === 0) return out;
  // Each meeting's latest loaded items answer (as latestItemsAnswers) and when that read ran. A
  // re-read whose answer was byte-identical re-uses the first snapshot (same sha256), so finality
  // is the read's ran_at, as the loader's --pending judges it, never the snapshot's fetched_at.
  const { results: answers } = await db
    .prepare(
      `SELECT subject_id, snapshot_id, r2_key, ran_at FROM (
         SELECT f.subject_id, s.id snapshot_id, s.r2_key, f.ran_at,
                ROW_NUMBER() OVER (PARTITION BY f.subject_id ORDER BY f.id DESC) rn
         FROM flow_runs f JOIN source_snapshots s ON s.id = json_extract(f.detail, '$.snapshotId')
         WHERE f.flow = ?1 AND f.status = 'loaded' AND f.method = 'items'
           AND f.subject_id IN (SELECT 'meeting:' || value FROM json_each(?2)))
       WHERE rn = 1`,
    )
    .bind(AGENDA_ITEMS_FLOW, JSON.stringify(meetings.map((m) => m.id)))
    .all<{ subject_id: string; snapshot_id: number; r2_key: string; ran_at: string }>();
  const answerOf = new Map(answers.map((a) => [Number(a.subject_id.slice("meeting:".length)), a]));
  const at = now.toISOString();
  const sample = (c: ReshapeChange) => {
    if (out.samples.length < MAX_RESHAPE_SAMPLES) out.samples.push(c);
  };
  // D1 caps the queries one invocation may run: a page stops once its writes pass a budget, and
  // the next page starts after the last meeting it finished.
  let statements = 0;
  for (const m of meetings) {
    if (statements > budget) {
      out.nextAfterId = meetings[out.scanned - 1]!.id;
      break;
    }
    out.scanned++;
    const answer = answerOf.get(m.id);
    if (!answer || !/^\d{4}-\d{2}-\d{2}$/.test(m.meeting_date)) {
      out.unreadable++;
      continue;
    }
    const settled = new Date(`${m.meeting_date}T00:00:00Z`);
    settled.setUTCDate(settled.getUTCDate() + AGENDA_SETTLE_DAYS);
    // "2026-13-01" has the shape and no date: unreadable, never a failed page.
    if (Number.isNaN(settled.getTime())) {
      out.unreadable++;
      continue;
    }
    if (answer.ran_at.slice(0, 10) < settled.toISOString().slice(0, 10)) {
      out.notFinal++;
      continue;
    }
    // An R2 error fails the page, and the caller asks again: counted as unreadable it would leave
    // the meeting out of a gate, or unwritten, without a word.
    const obj = await bucket.get(answer.r2_key);
    if (!obj) {
      out.unreadable++;
      continue;
    }
    const body = await obj.text();
    let parsed: ParsedAgenda;
    try {
      parsed = parseAgendaItems(platform, m.tenant, body);
    } catch {
      out.unreadable++;
      continue;
    }
    if (!parsed.recognized) {
      out.unreadable++;
      continue;
    }
    const notItems = new Set(parsed.notItems ?? []);
    // As upsertItems: one row per item id, the first wins.
    const seen = new Set<string>();
    const parsedItems = parsed.items.filter(
      (i) => !seen.has(i.vendorItemId) && seen.add(i.vendorItemId),
    );
    statements += 3;
    const { results: live } = await db
      .prepare(
        `SELECT id, vendor_item_id, item_number, sequence, section, title, matter_id, matter_file,
                matter_type, matter_status, action, outcome, outcome_raw, item_type,
                item_type_source, topic, topic_tag_source, superseded_at
         FROM agenda_items WHERE meeting_id = ?`,
      )
      .bind(m.id)
      .all<StoredItemRow>();
    const { results: files } = await db
      .prepare(
        `SELECT a.agenda_item_id, a.vendor_attachment_id, a.label, a.url
         FROM agenda_item_attachments a JOIN agenda_items i ON i.id = a.agenda_item_id
         WHERE i.meeting_id = ?`,
      )
      .bind(m.id)
      .all<{
        agenda_item_id: number;
        vendor_attachment_id: string;
        label: string | null;
        url: string | null;
      }>();
    const fileOf = new Map(files.map((f) => [`${f.agenda_item_id}|${f.vendor_attachment_id}`, f]));
    const stored = new Map(live.map((r) => [r.vendor_item_id, r]));
    const listed = new Set(parsedItems.map((i) => i.vendorItemId));
    // The files a write stores: shapeAgendaItems keeps the first MAX_RESPONSE_ATTACHMENTS in
    // answer order; files past the cut are never stored, so never counted as a change.
    const written = new Set<string>();
    for (const it of parsed.items) {
      for (const a of it.attachments) {
        if (written.size >= MAX_RESPONSE_ATTACHMENTS) break;
        written.add(`${it.vendorItemId}|${a.vendorAttachmentId}`);
      }
    }
    let changed = 0;
    let rowsChanged = 0;
    let itemsRewritten = false;
    const kept: ReshapeResult["keptIds"] = [];
    const changes: SectionChange[] = [];
    const rowSamples: ReshapeChange[] = [];
    const change = (
      kind: SectionChange["kind"],
      vendorItemId: string,
      before: string | null,
      after: string | null,
      dropped: Pick<SectionChange, "reason" | "title"> = {},
    ) =>
      changes.push({
        kind,
        meetingId: m.id,
        vendorItemId,
        snapshotId: answer.snapshot_id,
        tenant: m.tenant,
        before,
        after,
        ...dropped,
      });
    const pairs: { before: JudgedItem; after: JudgedItem }[] = [];
    for (const it of parsedItems) {
      const r = stored.get(it.vendorItemId);
      const after = { itemNumber: it.itemNumber, section: it.section };
      const base = {
        meetingId: m.id,
        vendorItemId: it.vendorItemId,
        title: it.title.slice(0, 120),
      };
      if (r)
        pairs.push({
          before: { itemNumber: r.item_number, title: r.title, section: r.section },
          after: {
            itemNumber: asStored(it.itemNumber),
            title: asStored(it.title) ?? "",
            section: asStored(it.section),
          },
        });
      if (!r || r.superseded_at !== null) {
        changed++;
        change("listed", it.vendorItemId, r?.section ?? null, asStored(it.section));
        rowSamples.push({
          ...base,
          kind: "listed",
          before: r ? { itemNumber: r.item_number, section: r.section } : null,
          after,
        });
      } else if (storedItemDiffers(r, it, fileOf, written)) {
        changed++;
        rowsChanged++;
        // Not a file alone: the row itself is written, and its updated_at moves.
        if (storedItemDiffers(r, it, fileOf, new Set())) itemsRewritten = true;
        rowSamples.push({
          ...base,
          kind: "changed",
          before: { itemNumber: r.item_number, section: r.section },
          after,
        });
        // As stored (storedItemDiffers): a cut character is no change of section.
        const now = asStored(it.section);
        if (r.section !== now)
          change(
            now === null ? "lost" : r.section === null ? "gained" : "moved",
            it.vendorItemId,
            r.section,
            now,
          );
      }
    }
    // As shapeAgendaItems: an answer listing nothing marks nothing but the rows it names as no
    // item.
    if (parsedItems.length > 0 || notItems.size > 0) {
      for (const r of live) {
        if (r.superseded_at !== null || listed.has(r.vendor_item_id)) continue;
        if (parsedItems.length === 0 && !notItems.has(r.vendor_item_id)) continue;
        if (opts.keepDropped) {
          kept.push({ meetingId: m.id, vendorItemId: r.vendor_item_id });
          continue;
        }
        changed++;
        change("dropped", r.vendor_item_id, r.section, null, {
          reason:
            parsed.unlisted?.get(r.vendor_item_id) ??
            (r.vendor_item_id.includes(":") ? "folded_line" : "not_in_answer"),
          title: r.title.slice(0, 120),
        });
        rowSamples.push({
          meetingId: m.id,
          vendorItemId: r.vendor_item_id,
          title: r.title.slice(0, 120),
          kind: "dropped",
          before: { itemNumber: r.item_number, section: r.section },
          after: null,
        });
      }
    }
    const outside = gate?.outside(changes) ?? [];
    if (outside.length > 0) {
      // Checked here, on the rows about to be written, not on an earlier dry run's.
      out.scanned--;
      out.refused = { meetingId: m.id, rows: outside };
      out.nextAfterId = out.scanned > 0 ? meetings[out.scanned - 1]!.id : opts.afterId;
      break;
    }
    out.rowsKept += kept.length;
    out.keptIds.push(...kept);
    if (changed === 0) continue;
    out.meetingsChanged++;
    out.rowsChanged += rowsChanged;
    out.rowsListed += changes.filter((c) => c.kind === "listed").length;
    out.rowsDropped += changes.filter((c) => c.kind === "dropped").length;
    out.sectionChanges.push(...changes);
    rowSamples.forEach(sample);
    // Read before the write below makes it a verdict for an older tree.
    let fate: VerdictFate = "none";
    let verdict: CurrentVerdict | null = null;
    let tree: ReturnType<typeof civicClerkTreeText> | null = null;
    const judgedNow = live
      .filter((r) => r.superseded_at === null)
      .map((r) => ({
        vendorItemId: r.vendor_item_id,
        itemNumber: r.item_number,
        title: r.title,
        section: r.section,
      }));
    if (platform === "civicclerk") {
      statements++;
      tree = civicClerkTreeText(body);
      verdict = await currentVerdict(db, m.id, judgedNow, tree);
      fate = verdictFate(
        verdict,
        answer.snapshot_id,
        !changes.some((c) => c.kind === "listed" || c.kind === "dropped"),
        pairs,
        tree,
      );
    }
    if (opts.dryRun) {
      if (platform === "civicclerk") out.verdicts[fate]++;
      continue;
    }
    const fileCount = parsedItems.reduce((n, i) => n + i.attachments.length, 0);
    statements += 5 + Math.ceil(parsedItems.length / 4) + Math.ceil(fileCount / 16);
    if (fate === "carried" && itemsRewritten) {
      statements++;
      const judged = await judgedHash(judgedNow, tree!);
      if (!(await carryVerdict(db, m.id, verdict!, judged, at))) fate = "none";
    }
    const shaped = await shapeAgendaItems(
      db,
      m,
      parsed,
      answer.snapshot_id,
      at,
      opts.keepDropped === true,
    );
    if (platform === "civicclerk") {
      statements++;
      // Another run wrote in between: the PDF is read again.
      if (fate === "carried" && !(await verdictHolds(db, m.id))) fate = "items";
      out.verdicts[fate]++;
    }
    await recordFlowRun(db, {
      flow: AGENDA_ITEMS_FLOW,
      subjectId: `meeting:${m.id}`,
      status: "loaded",
      method: "reshape",
      detail: {
        snapshotId: answer.snapshot_id,
        items: parsedItems.length,
        inserted: shaped.inserted,
        updated: shaped.updated,
        superseded: shaped.superseded,
        attachments: shaped.attachments,
        keepDropped: opts.keepDropped === true,
        kept: kept.length,
        gate: gate!.id,
        ...(platform === "civicclerk" ? { verdict: fate } : {}),
      },
    });
  }
  return out;
}

/**
 * D1 statements one reshape page may spend before it stops (D1 allows 1,000 queries an invocation
 * on the paid plan). Kept small: a page's writes come in one burst, and the live database was
 * overloaded twice on 2026-12-24 by a large write.
 */
const RESHAPE_STATEMENT_BUDGET = 200;

interface StoredItemRow {
  id: number;
  vendor_item_id: string;
  item_number: string | null;
  sequence: number | null;
  section: string | null;
  title: string;
  matter_id: string | null;
  matter_file: string | null;
  matter_type: string | null;
  matter_status: string | null;
  action: string | null;
  outcome: string | null;
  outcome_raw: string | null;
  item_type: string | null;
  item_type_source: string | null;
  topic: string | null;
  topic_tag_source: string | null;
  superseded_at: string | null;
}

/** Whether a rules-owned tag column may be rewritten (as RULES_OWNED in upsertItems). */
function rulesOwned(source: string | null): boolean {
  return source === null || source.startsWith("rules-") || source === MATTER_TYPE_SOURCE;
}

/** A text as D1 keeps it: one capped mid-character (half an emoji) has U+FFFD in its place. */
function asStored(x: string | null): string | null {
  return x === null ? null : new TextDecoder().decode(new TextEncoder().encode(x));
}

/**
 * Whether writing `it` would change the stored row: every column upsertItems writes (the rules'
 * tags only where the rules own them), and every file the answer lists (files are upserted,
 * never removed).
 */
function storedItemDiffers(
  r: StoredItemRow,
  it: ParsedAgendaItem,
  fileOf: Map<string, { label: string | null; url: string | null }>,
  written: Set<string>,
): boolean {
  const w = asStored;
  if (
    r.item_number !== w(it.itemNumber) ||
    r.sequence !== it.sequence ||
    r.section !== w(it.section) ||
    r.title !== w(it.title) ||
    r.matter_id !== it.matterId ||
    r.matter_file !== w(it.matterFile) ||
    r.matter_type !== w(it.matterType) ||
    r.matter_status !== w(it.matterStatus) ||
    r.action !== w(it.action) ||
    r.outcome !== it.outcome ||
    r.outcome_raw !== w(it.outcomeRaw)
  )
    return true;
  const tags = tagAgendaItem(it.title, it.matterType);
  if (
    rulesOwned(r.item_type_source) &&
    (r.item_type !== tags.itemType || r.item_type_source !== tags.itemTypeSource)
  )
    return true;
  if (
    rulesOwned(r.topic_tag_source) &&
    (r.topic !== tags.topic || r.topic_tag_source !== tags.topicTagSource)
  )
    return true;
  for (const a of it.attachments) {
    if (!written.has(`${it.vendorItemId}|${a.vendorAttachmentId}`)) continue;
    const f = fileOf.get(`${r.id}|${a.vendorAttachmentId}`);
    if (!f || f.label !== w(a.label) || f.url !== w(a.url)) return true;
  }
  return false;
}
