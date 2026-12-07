// AgendaCenter agenda PDFs → agenda items (lane B, migration 0024 tables, platform `agendacenter`).
// CivicPlus AgendaCenter publishes each agenda as a PDF only. scripts/agenda-items-load.mjs fetches
// it politely, reads it HERE, in the container, and posts the result (readAgendaPdf → an
// AgendaPdfPost, core/src/agenda-items.ts) to the api, which stores that JSON and shapes it.
// A separate entry point (`@gap-map/core/agenda-pdf`), never imported by index.ts or anything it
// imports: pdf.js is large and the api worker must not carry it (agenda-pdf-boundary.test.ts).
// Pure parsing, no LLM: the PDF's text layer is read with pdf.js (unpdf) into positioned lines, and
// the agenda's printed outline (1. / I. / A. / a. / i. / 6.1 / (a)) is rebuilt from the markers
// and their indents.
//
// What is kept follows the other platforms (core/src/agenda-items.ts): only numbered rows are items;
// a numbered row whose children are numbered and whose title names a section ("NEW BUSINESS",
// "Consent Agenda:", "Old Business –") is a heading, not an item, and becomes its children's
// section. Bullets, notices, member lists and unnumbered text are dropped (counted). Many
// AgendaCenter "agendas" are whole packets (minutes, staff reports follow): reading stops at the
// adjournment, when the top-level numbering starts over (the minutes repeat the agenda), or at the
// first later page with no outline at all.
import { getDocumentProxy } from "unpdf";
import {
  AGENDA_PDF_POST_FORMAT,
  AgendaInputError,
  AgendaParseError,
  MAX_AGENDA_PDF_BYTES,
  checkAgendaPdfPost,
  looksLikeHeading,
  type AgendaPdfPost,
  looksLikeItemGroup,
  type ParsedAgenda,
  type ParsedAgendaItem,
} from "./agenda-items.js";

/** Pages read from one PDF: an agenda is at the front of a packet. */
export const MAX_AGENDA_PDF_PAGES = 8;
export { MAX_AGENDA_PDF_BYTES };
/**
 * The parser's version, recorded in every AgendaPdfPost: bump it when a change alters what is read
 * from the same PDF, so stored readings can be told apart.
 */
export const AGENDA_PDF_PARSER_VERSION = "agenda-pdf/2026-12-05.2";

const MAX_TITLE = 2000;
const MAX_SECTION = 500;

/** One run of text as the PDF places it. */
export interface PdfTextPart {
  x: number;
  w: number;
  s: string;
}

/** One printed line: the text runs of a page that share a baseline, left to right. */
export interface PdfLine {
  page: number;
  y: number;
  /** Font height of the line's first run. */
  h: number;
  parts: PdfTextPart[];
}

// ── PDF → lines ─────────────────────────────────────────────────────────────────────────────

interface TextItemLike {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  height?: unknown;
}

/** Text runs of one page grouped into lines (same baseline within a third of the font height). */
export function groupLines(page: number, items: readonly TextItemLike[]): PdfLine[] {
  const lines: PdfLine[] = [];
  for (const it of items) {
    if (typeof it.str !== "string" || it.str.trim() === "" || !Array.isArray(it.transform)) {
      continue;
    }
    const t = it.transform as number[];
    const x = Number(t[4]);
    const y = Number(t[5]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const h = Math.abs(Number(it.height)) || Math.abs(Number(t[3])) || 10;
    const w = Number(it.width) || 0;
    const tol = Math.max(2, h / 3);
    let line = lines.find((l) => Math.abs(l.y - y) <= tol);
    if (!line) {
      line = { page, y, h, parts: [] };
      lines.push(line);
    }
    line.parts.push({ x, w, s: it.str });
  }
  for (const l of lines) l.parts.sort((a, b) => a.x - b.x);
  lines.sort((a, b) => b.y - a.y);
  for (const l of lines) l.h = Math.round(l.h * 10) / 10;
  return lines;
}

/**
 * The text lines of a PDF's first `maxPages` pages, top to bottom. Throws AgendaParseError when the
 * bytes are not a PDF pdf.js can open.
 */
export async function pdfTextLines(
  bytes: Uint8Array,
  maxPages = MAX_AGENDA_PDF_PAGES,
): Promise<{ pages: number; lines: PdfLine[] }> {
  let doc: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    // pdf.js takes ownership of (detaches) the buffer it is given: pass a copy.
    doc = await getDocumentProxy(bytes.slice());
  } catch (err) {
    throw new AgendaParseError(
      `not a readable PDF: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
    );
  }
  try {
    const lines: PdfLine[] = [];
    const n = Math.min(doc.numPages, maxPages);
    for (let p = 1; p <= n; p++) {
      let items: TextItemLike[];
      try {
        const page = await doc.getPage(p);
        items = (await page.getTextContent()).items as TextItemLike[];
      } catch (err) {
        // A broken page is the document's fault: keep the pages before it, or fail the parse.
        if (p === 1) {
          throw new AgendaParseError(
            `unreadable PDF page: ${err instanceof Error ? err.message : String(err)}`.slice(
              0,
              200,
            ),
          );
        }
        break;
      }
      lines.push(...groupLines(p, items));
    }
    return { pages: doc.numPages, lines };
  } finally {
    await doc.loadingTask.destroy();
  }
}

// ── Lines → items ───────────────────────────────────────────────────────────────────────────

/** A line's text, runs joined with a space where the PDF leaves a gap. */
export function lineText(l: PdfLine): string {
  let s = "";
  let end: number | null = null;
  for (const p of l.parts) {
    if (end !== null && p.x - end > Math.max(1, l.h * 0.15) && !/\s$/.test(s) && !/^\s/.test(p.s)) {
      s += " ";
    }
    s += p.s;
    end = p.x + p.w;
  }
  return s.replace(/\s+/g, " ").trim();
}

function lineRight(l: PdfLine): number {
  const last = l.parts[l.parts.length - 1]!;
  return last.x + last.w;
}

type Kind =
  | "arabic"
  | "upper"
  | "lower"
  | "uroman"
  | "lroman"
  | "p-arabic"
  | "p-upper"
  | "p-lower"
  | "p-lroman"
  | "p-uroman"
  | `dotted${number}`;

interface Marker {
  /** The marker as printed, punctuation stripped ("6", "c", "IV", "6.1"). */
  stem: string;
  /** The kinds it can be ("I" is a roman one or the letter after H). */
  kinds: Kind[];
  /** Its value per kind (roman "IV" = 4, letter "I" = 9). */
  values: Partial<Record<Kind, number>>;
  /** Text after the marker. */
  rest: string;
  /** Characters the marker and its following space take on the line. */
  length: number;
}

const ROMAN_VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50 };

function romanValue(s: string): number | null {
  const u = s.toUpperCase();
  if (!/^(?:XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/.test(u) || u === "") return null;
  let total = 0;
  for (let i = 0; i < u.length; i++) {
    const v = ROMAN_VALUES[u[i]!]!;
    const next = i + 1 < u.length ? ROMAN_VALUES[u[i + 1]!]! : 0;
    total += v < next ? -v : v;
  }
  return total;
}

function letterValue(s: string): number | null {
  if (/^[A-Za-z]$/.test(s)) return s.toUpperCase().charCodeAt(0) - 64;
  // "AA", "BB": the letters again, doubled.
  if (/^([A-Za-z])\1$/.test(s)) return 26 + s.toUpperCase().charCodeAt(0) - 64;
  return null;
}

const MARKER_RE =
  /^(?:\((\d{1,3}|[A-Za-z]{1,5})\)|((?:\d{1,3}|[A-Z]{1,2})(?:\.\d{1,3}){1,3}|\d{1,3}(?:\.(?:[A-Z]{1,4}|[a-z]{1,4})){1,2})\.?|(\d{1,3})[.)]|([A-Za-z]{1,5})[.)])(?=\s|$)/;

const ITEM_WORD_RE = /^item\s*(?:#|no\.?)?\s*(\d{1,3})[.):]?(?=\s|$)/i;

/** The outline marker a line starts with, if any. Exported for tests. */
export function parseMarker(text: string): Marker | null {
  // "ITEM 3.", "Item # 1", "Item No. 4": the word is part of the marker.
  const word = ITEM_WORD_RE.exec(text);
  if (word) {
    const rest = text.slice(word[0].length).trim();
    return {
      stem: word[1]!,
      kinds: ["arabic"],
      values: { arabic: Number(word[1]) },
      rest,
      length: text.length - rest.length,
    };
  }
  // "6A)", "12B)": sub-items lettered onto their parent's number (Florida City FL).
  const sub = /^(\d{1,3})([A-Z])\)(?=\s|$)/.exec(text);
  if (sub) {
    const rest = text.slice(sub[0].length).trim();
    return {
      stem: `${sub[1]}${sub[2]}`,
      kinds: ["dotted1"],
      values: { dotted1: letterValue(sub[2]!)! },
      rest,
      length: text.length - rest.length,
    };
  }
  const m = MARKER_RE.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length).trim();
  const length = text.length - rest.length;
  const kinds: Kind[] = [];
  const values: Partial<Record<Kind, number>> = {};
  const add = (k: Kind, v: number | null) => {
    if (v === null) return;
    kinds.push(k);
    values[k] = v;
  };
  if (m[1] !== undefined) {
    const s = m[1];
    if (/^\d+$/.test(s)) add("p-arabic", Number(s));
    else {
      const lower = s === s.toLowerCase();
      add(lower ? "p-lroman" : "p-uroman", romanValue(s));
      if (s.length <= 2) add(lower ? "p-lower" : "p-upper", letterValue(s));
    }
    return kinds.length ? { stem: s, kinds, values, rest, length } : null;
  }
  if (m[2] !== undefined) {
    // "6.1", "E.1", and CivicPlus's generated "3.I." / "3.A." sub-items.
    const parts = m[2].split(".");
    const tail = parts[parts.length - 1]!;
    add(
      `dotted${parts.length - 1}`,
      /^\d+$/.test(tail) ? Number(tail) : (romanValue(tail) ?? letterValue(tail)),
    );
    return kinds.length ? { stem: m[2], kinds, values, rest, length } : null;
  }
  if (m[3] !== undefined) {
    add("arabic", Number(m[3]));
    return { stem: m[3], kinds, values, rest, length };
  }
  const s = m[4]!;
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null; // "Mr.", "No.", "Inc."
  const lower = s === s.toLowerCase();
  add(lower ? "lroman" : "uroman", romanValue(s));
  if (s.length <= 2) add(lower ? "lower" : "upper", letterValue(s));
  return kinds.length ? { stem: s, kinds, values, rest, length } : null;
}

/** Lines that are never agenda text: page numbers and "Page 2 of 7". */
const PAGE_LINE_RE = /^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?$/i;
const BULLET_RE =
  /^[\u2022\u25aa\u25cf\u25e6\u2023\u2043\u25a0\u25a1\u2013\u2014\u2219\uf0b7\uf0a7*-]\s*/;
/** The meeting's end: "Adjournment", "Motion to adjourn"; not "Adjourn to Executive Session" or an "Adjourned public hearing". */
const ADJOURN_RE =
  /^(?:motion to )?adjourn(?:ment)?\b(?![\s\-\u2013\u2014:]*(?:to|into|until|for)\b)/i;
/** Words a wrapped line can end on (the item goes on). */
const OPEN_END_RE =
  /(?:[,;:(&/\-\u2013\u2014]|\b(?:and|or|of|the|to|for|by|with|a|an|in|on|at|from|as|that|re|regarding))$/i;
/** A table-of-contents leader: "Call to Order ........ 1". */
const LEADER_RUN_RE = /\s*[.\u2026][.\u2026\s]*\S{0,5}\s*$/;

/** A leader run inside a line: four dots or more, or ellipses ("…….………"). */
const MID_LEADER_RE = /(?:\.\s?){4,}|\u2026(?:\s?[.\u2026])+/;

/**
 * A line without its table-of-contents leader ("Call to Order ........ 1", "Request…..C-8"), or
 * without what a leader runs to ("Call meeting to order…….………Chairman [Name]", Wilkes Co NC).
 */
function stripLeader(text: string): string {
  const mid = MID_LEADER_RE.exec(text);
  if (mid) {
    let at = mid.index;
    while (at > 0 && /[.\s\u2026]/.test(text[at - 1]!)) at--;
    if (/[A-Za-z]{2}/.test(text.slice(0, at))) return text.slice(0, at);
  }
  const m = LEADER_RUN_RE.exec(text);
  if (!m) return text;
  const run = m[0];
  return /\u2026|(?:\.\s?){4}/.test(run) ? text.slice(0, m.index) : text;
}
/**
 * A stray full stop before a title or a heading, an invisible glyph (Ector Co TX: "1. . Public
 * Participation", ".SPECIAL PRESENTATIONS"): dropped before a space, or before a heading in
 * capitals; ".NET framework upgrade" keeps it.
 */
function stripStrayDot(s: string): string {
  return s.replace(/^\.\s+(?=\S)/, "").replace(/^\.(?=[A-Z])(?!.*[a-z])/, "");
}
/** A heading that names the document, not a section: "AGENDA", "Meeting Agenda:". */
const DOCUMENT_WORD_RE =
  /^(?:(?:meeting|revised|amended|tentative|preliminary|official|draft)\s+)*agenda$/i;
/** The section a heading line names; "" for one that names the document (no section). */
function sectionName(text: string): string {
  const t = stripStrayDot(text.replace(/[\s:\-\u2013\u2014]+$/, "")).slice(0, MAX_SECTION);
  return DOCUMENT_WORD_RE.test(t) ? "" : t;
}
/** Words a heading run over two lines breaks after ("... PUBLIC HEARING IF / APPLICATION IS ..."). */
const HEADING_OPEN_END_RE =
  /(?:\b(?:and|or|of|the|to|for|if|in|on|at|by|with|from)|[,&\-\u2013])$/i;
/** A slot printed with nothing in it: "Old Business - None", "CONSENT AGENDA – NONE", "(NONE)". */
const NONE_RE = /(?:\s[-\u2013\u2014:]\s*|\s*\(\s*)none\s*\)?\.?$/i;
/** The title of minutes printed after the agenda in a packet ("Ordinance Committee Minutes"). */
const MINUTES_TITLE_RE = /^(?:draft\s+)?(?:[A-Za-z&'\u2019.-]+\s+){1,6}minutes$/i;
const NOT_MINUTES_TITLE_RE = /\b(?:approv\w*|review\w*|previous|reading|adopt\w*|correct\w*|of)\b/i;
/** CivicPlus lists a meeting's documents as an outline: "December 1, 2026 Council Agenda Packet". */
const DOCUMENT_ITEM_RE = /\b(?:agenda|packet|meeting materials)\b/i;
const NOT_DOCUMENT_ITEM_RE =
  /\b(?:consent|items?|future|additions?|changes?|approv\w*|adopt\w*|modif\w*|review\w*)\b/i;

/** A subject line under an item's title. */
const SUBJECT_RE = /^(?:re|regarding|subject)\s*:/i;
/** CivicPlus's generated agendas list each item's files under "Documents:". */
const DOCUMENTS_RE = /^documents:?$/i;
/** A start time printed before the number ("6:00 pm 1. Call Meeting to Order", Becker MN). */
const TIME_PART_RE = /^\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s?m\.?)?$/i;

interface OpenItem {
  kind: Kind;
  value: number;
  markerX: number;
  titleX: number;
  stem: string;
  path: string;
  lines: string[];
  page: number;
  y: number;
  h: number;
  right: number;
  /** No more lines join the title (a non-joining line came after it). */
  closed: boolean;
  parent: OpenItem | null;
  children: number;
  index: number;
  /** The unnumbered heading line above its list, if any. */
  sectionLine: string | null;
  /** How many times the top-level numbering started over before it: keys items of such lists. */
  restartIndex: number;
  /** Unnumbered lines dropped under it before the next item (text a group name heads). */
  heads: number;
  /** Which rival outline it belongs to. */
  segment: number;
  /** Where the text after a label ("ACTION ITEM:  Approval of ...") starts on its first line. */
  afterLabelX: number | null;
}

interface Level {
  kind: Kind;
  x: number;
  /** Where the marker ends: roman numerals are often set flush right ("VIII." left of "I."). */
  end: number;
  last: number;
  item: OpenItem;
}

/**
 * A line without a right-hand column set far apart from its text ("D. Declaration of a Quorum
 * ... Councilman Alexander", Barnwell Co SC prints who presents each item): the text runs up to the
 * first wide gap after the title starts. The gap after a tabbed marker ("1.      Pledge") is kept.
 */
export function cutColumn(l: PdfLine, mid = Infinity): PdfLine {
  if (l.parts.length < 2) return l;
  const mk = parseMarker(lineText(l));
  let k = 0;
  if (mk) {
    while (
      k < l.parts.length - 1 &&
      lineText({ ...l, parts: l.parts.slice(0, k + 1) }).length <= mk.length
    ) {
      k++;
    }
  }
  const wide = Math.max(30, 2.5 * l.h);
  for (let j = k + 1; j < l.parts.length; j++) {
    const prev = l.parts[j - 1]!;
    // A type label in capitals, then the title tabbed to a column in the left half ("5. REQUEST
    // FOR APPROVAL      LYNX FY 2026/2027 Funding Agreement", Altamonte Springs FL): kept.
    const label = j === k + 1 && /^[A-Z][A-Z &/-]{2,30}:?$/.test(prev.s.trim());
    if (label && l.parts[j]!.x < mid) continue;
    if (l.parts[j]!.x - (prev.x + prev.w) > wide) return { ...l, parts: l.parts.slice(0, j) };
  }
  return l;
}

/**
 * Runs of a right-hand column (who presents an item, "VOTE"; Burley ID, Hines OR): the last run
 * of a line, in the right half of the page's text, set apart by more than a space, and sharing its
 * left or right edge with two or more such runs or lines that hold only a run there ("P&Z
 * Administrator" under a presenter's name). A justified line's last word is a space apart; a run
 * no other line lines up with is the title's own.
 */
export function columnRuns(lines: readonly PdfLine[]): Set<PdfTextPart> {
  const out = new Set<PdfTextPart>();
  const byPage = new Map<number, PdfLine[]>();
  for (const l of lines) byPage.set(l.page, [...(byPage.get(l.page) ?? []), l]);
  for (const page of byPage.values()) {
    const left = Math.min(...page.map((l) => l.parts[0]!.x));
    const right = Math.max(...page.map(lineRight));
    const mid = (left + right) / 2;
    const found: { part: PdfTextPart; alone: boolean }[] = [];
    for (const l of page) {
      const last = l.parts[l.parts.length - 1]!;
      if (last.x <= mid) continue;
      if (l.parts.length === 1) {
        found.push({ part: last, alone: true });
        continue;
      }
      const before = l.parts[l.parts.length - 2]!;
      if (last.x - (before.x + before.w) >= 0.8 * l.h) found.push({ part: last, alone: false });
    }
    for (const c of found) {
      if (c.alone) continue;
      const peers = found.filter(
        (o) =>
          o !== c &&
          (Math.abs(o.part.x - c.part.x) <= 2 ||
            Math.abs(o.part.x + o.part.w - (c.part.x + c.part.w)) <= 2),
      );
      if (peers.length >= 2) out.add(c.part);
    }
  }
  return out;
}

/** A line without its right-hand column run (a title run is never cut). */
function withoutColumn(l: PdfLine, column: Set<PdfTextPart>): PdfLine {
  const last = l.parts[l.parts.length - 1]!;
  if (l.parts.length < 2 || !column.has(last)) return l;
  const parts = l.parts.slice(0, -1);
  // Keep a title: a marker alone is no line.
  const kept = lineText({ ...l, parts });
  const mk = parseMarker(kept);
  if (mk && mk.rest === "") return l;
  return { ...l, parts };
}

/** The parent a dotted marker names: "6" of "6.1" and of "6A". */
function dottedPrefix(stem: string): string {
  return stem.includes(".") ? stem.slice(0, stem.lastIndexOf(".")) : stem.slice(0, -1);
}

/** Where a line's marker ends (its run's right edge, or estimated from character share). */
function markerEnd(l: PdfLine, marker: string): number {
  const first = l.parts[0]!;
  const t = first.s.trimEnd();
  if (t.length <= marker.length) return first.x + first.w;
  return first.x + (first.w * marker.length) / Math.max(1, first.s.length);
}

/** Where a line's title text starts: the run after the marker, else estimated from character share. */
function titleStart(l: PdfLine, markerLength: number): number {
  const first = l.parts[0]!;
  const firstText = first.s.trimEnd();
  if (firstText.length <= markerLength && l.parts.length > 1) return l.parts[1]!.x;
  const share = firstText.length > 0 ? Math.min(1, markerLength / first.s.length) : 0;
  return first.x + first.w * share;
}

/** On an item's first line, where the run after a label run ("ACTION ITEM:") starts. */
function afterLabel(l: PdfLine, markerLength: number): number | null {
  let k = 0;
  while (
    k < l.parts.length - 1 &&
    lineText({ ...l, parts: l.parts.slice(0, k + 1) }).length <= markerLength
  ) {
    k++;
  }
  const label = l.parts[k];
  const next = l.parts[k + 1];
  return label && next && /^[A-Z][A-Z &/]{2,30}:$/.test(label.s.trim()) ? next.x : null;
}

/** A parent's title that names a section rather than an act. */
function headingTitle(title: string): boolean {
  const t = title.replace(/[\s:\-\u2013\u2014]+$/, "");
  return (
    /[:\-\u2013\u2014]\s*$/.test(title) ||
    looksLikeHeading(t) ||
    looksLikeItemGroup(t) ||
    /^(?:(?:old|new|unfinished|continuing|other|general|regular|administrative) business|(?:non-?)?consent (?:agenda|calendar|items?)|public hearings?|presentations?|reports?|(?:action|discussion|business) items|items for (?:consideration|discussion|action)|discussion|communications|correspondence|announcements)$/i.test(
      t,
    )
  );
}

const GROUP_NAME_RE =
  /^(?:(?:old|new|unfinished|pending|ongoing|continuing|other|general|regular|administrative) business|consent (?:agenda|calendar|items?)|public hearings?|presentations?(?: and proclamations)?|proclamations?|(?:action|discussion|business|informational|information) items|items for (?:consideration|discussion|action)|communications|correspondence|ordinances|resolutions|reports)$/i;

/** A parent's title that names a group of what it lists ("Opposition Hearings", "Agreements & Contracts"). */
const GROUP_TAIL_RE =
  /^[A-Za-z&/,'\u2019 -]{0,40}\b(?:hearings|business|reports|items|matters|communications|presentations|appointments|agreements|contracts|considerations|resolutions|ordinances|applications|appearances?|updates|events|announcements|recognitions|review)$/i;

/** A line of minutes: what was moved, seconded and voted. */
const MINUTES_RE =
  /\b(?:seconded|moved to (?:approve|adopt|accept|table)|motion (?:carried|passed|failed)|vote:\s*\d|ayes?:\s*\d|called the [\w ,]{0,60}meeting to order)\b/i;

/** Words an agenda's own items use (scores rival outlines). */
const AGENDA_WORD_RE =
  /\b(?:call(?:ed)? to order|roll call|pledge|invocation|minutes|adjourn\w*|public comments?|consent|old business|new business|unfinished business|approval of (?:the )?agenda)\b/i;

/** Words an act starts with: "Approval of Minutes", "Review of ...", "Public Hearing ...". */
const ACT_START_RE =
  /^(?:approv|consider|discuss|review|adopt|accept|update|report|present|public|call|roll|pledge|invocation|request|motion|resolution|ordinance|appoint|award|authoriz|amend|confirm|ratif|hearing|second|first|final|vote|elect|swear|recogni|proclam|introduc|acknowledg)/i;
/** A slot where the body hears something, an item even with text under it: "COMMITTEE REPORTS". */
const SLOT_RE = /\b(?:reports?|announcements|updates|comments|minutes|news|remarks)$/i;
/** An office or department named as a heading: "Community Development", "OFFICE OF THE MAYOR". */
const ORG_UNIT_RE =
  /^(?:office of (?:the )?[A-Za-z\u2019' ]{2,30}|[A-Za-z\u2019'& ]{0,30}\b(?:development|department|division|services|works|administration))$/i;

/**
 * A title that names a group of things or an office rather than an act: a short plural noun
 * phrase ("Maine DMR Aquaculture Renewals", "APPLICATIONS") or an office or department
 * ("Community Development"). An act ("Approval of Minutes", "Review of Bids") is never one.
 */
function groupOfThings(title: string): boolean {
  const t = title.trim();
  if (t === "" || /\d/.test(t) || ACT_START_RE.test(t)) return false;
  if (ORG_UNIT_RE.test(t)) return true;
  const words = t.split(/\s+/);
  const last = words[words.length - 1]!;
  return (
    // Short: "Lowndes County Sheriff Eddie Hawkins" is a person, not a group.
    words.length <= 4 &&
    /^[A-Za-z&/\u2019' -]+$/.test(t) &&
    /[a-z]{2}s$/i.test(last) &&
    !/(?:ss|us|is|ics)$/i.test(last) &&
    !/\b(?:of|for|to|on|with|by)\b/i.test(t)
  );
}

/** An agenda row that is no item: "No Agenda" (CivicPlus lists one when a board posts none). */
const PLACEHOLDER_RE = /^(?:no agenda|agenda not available|no items?|none|tbd|n\/a)[.!]?$/i;

/** An office before a name: "COMMISSIONER SUTHERLAND", a member roster's line. */
const MEMBER_TITLE_RE =
  /^(?:commissioner|mayor|vice[- ]mayor|council\s?(?:member|man|woman)|alderm[ae]n|alderwoman|trustee|chair(?:man|woman|person)?|supervisor|selectm[ae]n|selectwoman|judge)\s+(\S+(?:\s+\S+){0,2})$/i;
const NOT_A_NAME_RE =
  /\b(?:and|of|the|for|to|comments?|reports?|business|items?|session|updates?|remarks|announcements)\b|[\d&:]/i;

/** A line that names a member: "COMMISSIONER SUTHERLAND", not "MAYOR AND COUNCIL COMMENTS". */
function memberLine(text: string): boolean {
  const m = MEMBER_TITLE_RE.exec(text.trim());
  return m !== null && !NOT_A_NAME_RE.test(m[1]!);
}

/** An unnumbered line that heads a list: ALL CAPS and short, or a section's name. */
function sectionHeadingLine(text: string): boolean {
  // A rule of dashes or underscores is no heading; nor is a member's name (a roster's line).
  if (!/[A-Za-z]{2}/.test(text) || memberLine(text)) return false;
  return looksLikeHeading(text.replace(/\(S\)/g, "S")) || headingTitle(text.replace(/[:\s]+$/, ""));
}

/**
 * The agenda's items from its PDF lines. Throws AgendaParseError when there is no text layer
 * (a scanned agenda): that is not an agenda with no items.
 */
export function parseAgendaPdfLines(lines: readonly PdfLine[]): ParsedAgenda {
  if (!lines.some((l) => /[A-Za-z]{2}/.test(lineText(l)))) {
    throw new AgendaParseError("no text layer (scanned PDF)");
  }
  // CivicPlus prints the lines a page break cut again at the top of the next page (St Anthony
  // MN, East Peoria IL): the copy is skipped, and the lines it copies are no running feet.
  const reprinted = reprintedLines(lines);
  // Running heads and feet: the same text (digits aside) on two or more pages.
  const pagesByText = new Map<string, Set<number>>();
  for (const l of lines) {
    if (reprinted.has(l)) continue;
    const key = lineText(l).replace(/\d+/g, "#");
    const set = pagesByText.get(key) ?? new Set<number>();
    set.add(l.page);
    pagesByText.set(key, set);
  }
  const pageCount = new Set(lines.map((l) => l.page)).size;
  const top = new Map<number, number>();
  const bottom = new Map<number, number>();
  for (const l of lines) {
    top.set(l.page, Math.max(top.get(l.page) ?? -1e9, l.y));
    bottom.set(l.page, Math.min(bottom.get(l.page) ?? 1e9, l.y));
  }
  // Only in the top or bottom band of a page: an agenda's own lines recur in a packet's minutes.
  const repeated = (l: PdfLine) =>
    pageCount > 1 &&
    (l.y >= (top.get(l.page) ?? 0) - 60 || l.y <= (bottom.get(l.page) ?? 0) + 60) &&
    (pagesByText.get(lineText(l).replace(/\d+/g, "#"))?.size ?? 0) > 1;
  // The text block's right margin: the 90th percentile of line ends (a running head or a page
  // number set further right, or a presenters' column, does not count).
  const column = columnRuns(lines);
  /** The middle of each page's text block: a column that starts left of it is the title's. */
  const pageMid = new Map<number, number>();
  {
    const lo = new Map<number, number>();
    const hi = new Map<number, number>();
    for (const l of lines) {
      lo.set(l.page, Math.min(lo.get(l.page) ?? 1e9, l.parts[0]!.x));
      hi.set(l.page, Math.max(hi.get(l.page) ?? -1e9, lineRight(l)));
    }
    for (const [page, left] of lo) pageMid.set(page, (left + hi.get(page)!) / 2);
  }
  const pageRight = new Map<number, number>();
  const rights = new Map<number, number[]>();
  for (const l of lines) {
    rights.set(l.page, [...(rights.get(l.page) ?? []), lineRight(withoutColumn(l, column))]);
  }
  for (const [page, list] of rights) {
    list.sort((a, b) => a - b);
    pageRight.set(page, list[Math.floor(0.9 * (list.length - 1))]!);
  }

  const items: OpenItem[] = [];
  const stack: Level[] = [];
  let dropped = 0;
  let last: OpenItem | null = null;
  let topSeen = 0;
  let stopped = false;
  const pageHadMarker = new Map<number, boolean>();
  const tol = 14;
  /** The unnumbered heading line the current top-level list sits under (Williamsburg Co SC). */
  let sectionLine: string | null = null;
  /** Lines dropped since the heading line: a document title far above the list is not one. */
  let sectionAge = 0;
  let sectionCount = 0;
  /** Times the top-level numbering started over under a heading (the ids' "sN/" prefix). */
  let restarts = 0;
  /** Rival outlines: a top-level list that is no continuation of the one before starts another. */
  let segment = 0;
  /** Lines that record what was done (moved, seconded, vote counts): minutes, not an agenda. */
  let minutesLines = 0;
  /** A heading-like unnumbered line (anywhere on the line) since the last item. */
  let headingSinceItem: string | null = null;
  /** The last top-level value seen, across heading lines. */
  let lastTop = -1;
  /** Left edge of the top-level outline, once one is seen. */
  let outlineX: number | null = null;
  /** Top-level items opened under the current heading line. */
  let sectionItems = 0;
  /** A bulleted line since the last item: a list right under it belongs to the bullet. */
  let bulletSinceItem = false;
  /** A line of a meeting's file list ("Documents:", CivicPlus) was seen. */
  let sawDocuments = false;
  /** The line before, as read: an item's, a heading line, or other text. */
  let prev: { line: PdfLine; kind: "item" | "heading" | "text"; text: string } | null = null;
  const pageLeft = new Map<number, number>();
  for (const l of lines) pageLeft.set(l.page, Math.min(pageLeft.get(l.page) ?? 1e9, l.parts[0]!.x));

  const open = (
    l: PdfLine,
    mk: Marker,
    kind: Kind,
    value: number,
    parentLevel: Level | null,
  ): OpenItem => {
    const parent = parentLevel?.item ?? null;
    // A heading line far above the list (a document title, a member roster) heads nothing; once
    // it heads an item, text between the items does not end it.
    if (!parent && sectionAge > 1 && sectionItems === 0) sectionLine = null;
    if (!parent) sectionItems++;
    const item: OpenItem = {
      kind,
      value,
      markerX: l.parts[0]!.x,
      titleX: titleStart(l, mk.length),
      stem: mk.stem,
      path: kind.startsWith("dotted") ? mk.stem : parent ? `${parent.path}.${mk.stem}` : mk.stem,
      lines: mk.rest ? [mk.rest] : [],
      page: l.page,
      y: l.y,
      h: l.h,
      right: lineRight(l),
      closed: false,
      parent,
      children: 0,
      index: items.length,
      sectionLine: parent ? null : sectionLine,
      restartIndex: restarts,
      heads: 0,
      segment,
      afterLabelX: afterLabel(l, mk.length),
    };
    if (parent) parent.children++;
    items.push(item);
    return item;
  };

  for (let i = 0; i < lines.length && !stopped; i++) {
    let l = lines[i]!;
    if (reprinted.has(l)) continue;
    if (l.parts.length > 1 && TIME_PART_RE.test(l.parts[0]!.s.trim())) {
      let k = 0;
      while (k < l.parts.length - 1 && TIME_PART_RE.test(l.parts[k]!.s.trim())) k++;
      if (parseMarker(lineText({ ...l, parts: l.parts.slice(k) }))) {
        l = { ...l, parts: l.parts.slice(k) };
      }
    }
    l = cutColumn(withoutColumn(l, column), pageMid.get(l.page));
    // A later page with no outline at all: the agenda has ended (a packet's staff reports).
    if (i > 0 && l.page !== lines[i - 1]!.page && items.length > 0) {
      const prevPage = lines[i - 1]!.page;
      if (prevPage > 1 && !pageHadMarker.get(prevPage)) break;
    }
    const text = stripLeader(lineText(l));
    if (text === "" || PAGE_LINE_RE.test(text) || (repeated(lines[i]!) && !parseMarker(text)))
      continue;
    const x = l.parts[0]!.x;
    const before = prev;
    const close = (k: "heading" | "text") =>
      before !== null &&
      before.kind === k &&
      before.line.page === l.page &&
      before.line.y - l.y > 0 &&
      before.line.y - l.y <= l.h * 1.6;
    prev = { line: l, kind: "text", text };

    // A wrapped title: the line before ran to the margin (or ends mid-phrase) and this one sits
    // under the title text, not left of the marker.
    if (last && !last.closed) {
      const samePage = l.page === last.page;
      const gap = samePage ? last.y - l.y : 0;
      const prevText = last.lines[last.lines.length - 1] ?? "";
      const full = last.right >= (pageRight.get(last.page) ?? 0) - 72;
      // Under the title, or under the text after its label when the line before ends mid-phrase
      // ("ACTION ITEM:  Approval of ... Agreement – / Albertsons, and ...").
      const under =
        x > last.markerX + 2 &&
        (x <= last.titleX + 10 ||
          (last.afterLabelX !== null &&
            Math.abs(x - last.afterLabelX) <= 3 &&
            OPEN_END_RE.test(prevText)));
      const near = samePage ? gap > 0 && gap <= last.h * 2.6 : true;
      // A line that starts with a marker never joins: a wrapped "A. Merante Contracting" is rarer
      // than "Reference:" / "New Business:" over a sub-item, or a run-on heading.
      // "RE: SOFTWARE ACCESS & USE AGREEMENT" under "CONSIDER APPROVAL ..." (Preble Co OH) says
      // what the item is about.
      const wraps =
        !parseMarker(text) &&
        (prevText === "" ||
          (full && !/[.!?]$/.test(prevText)) ||
          OPEN_END_RE.test(prevText) ||
          SUBJECT_RE.test(text));
      if (under && near && wraps && !BULLET_RE.test(text) && !DOCUMENTS_RE.test(text)) {
        prev.kind = "item";
        last.lines.push(text);
        last.y = l.y;
        last.page = l.page;
        last.right = lineRight(l);
        continue;
      }
    }

    const mk = parseMarker(text);
    let placed = false;
    const end = mk ? markerEnd(l, text.slice(0, mk.length).trim()) : 0;
    if (mk) {
      // Same kind at about the same indent: a sibling (prefer the one it follows in sequence).
      let match: { level: Level; kind: Kind; depth: number } | null = null as {
        level: Level;
        kind: Kind;
        depth: number;
      } | null;
      for (const want of [true, false]) {
        for (let d = stack.length - 1; d >= 0 && !match; d--) {
          const lv = stack[d]!;
          for (const k of mk.kinds) {
            if (k !== lv.kind) continue;
            // "6.2" follows "6.1", never "5.1".
            if (k.startsWith("dotted") && dottedPrefix(mk.stem) !== dottedPrefix(lv.item.stem)) {
              continue;
            }
            if (Math.abs(x - lv.x) > tol && Math.abs(end - lv.end) > 4) continue;
            if (want && mk.values[k] !== lv.last + 1) continue;
            match = { level: lv, kind: k, depth: d };
            break;
          }
        }
        if (match) break;
      }
      // CivicPlus repeats an item cut by a page break at the top of the next page.
      if (
        match &&
        mk.values[match.kind] === match.level.last &&
        match.level.item.lines[0] === mk.rest
      ) {
        continue;
      }
      if (match && match.depth === 0 && mk.values[match.kind]! <= match.level.last) {
        const repeat = items.some(
          (o) => !o.parent && o.lines[0]?.toLowerCase() === mk.rest.toLowerCase(),
        );
        if (headingSinceItem === null || repeat) {
          // The top-level numbering starts over: the minutes or a second document follow.
          stopped = true;
          break;
        }
        // A heading set apart from the outline ("REGULAR AGENDA", centred) over numbering that
        // starts over: a new section, as a heading at the left edge.
        sectionLine = headingSinceItem;
        sectionItems = 0;
        sectionAge = 0;
        sectionCount++;
        stack.length = 0;
        topSeen = 0;
        match = null;
      }
      if (match) {
        const value = mk.values[match.kind]!;
        stack.length = match.depth + 1;
        match.level.last = value;
        if (match.depth === 0) lastTop = value;
        const parent = match.depth > 0 ? stack[match.depth - 1]! : null;
        const item = open(l, mk, match.kind, value, parent);
        match.level.item = item;
        last = item;
        placed = true;
      } else {
        // A new level: deeper than the open item, or a fresh top level.
        // The levels it would close; closed only if the line turns out to be an item.
        let depth: number = stack.length;
        while (depth > 0 && x <= stack[depth - 1]!.x + 3) depth--;
        let kind = mk.kinds[0]!;
        // "I" / "i" opens a roman list; any other ambiguous letter is a letter.
        if (mk.kinds.length > 1) {
          kind = mk.values[mk.kinds[0]!] === 1 ? mk.kinds[0]! : mk.kinds[1]!;
        }
        const value = mk.values[kind]!;
        let parentLevel = depth > 0 ? stack[depth - 1]! : null;
        let ok = true;
        if (kind.startsWith("dotted")) {
          // "6.1" sits under item 6: its prefix must name an open item, at any indent ("6A)" is
          // printed under "6." at the same indent).
          const prefix = dottedPrefix(mk.stem);
          const at = stack.findIndex((lv) => lv.item.path === prefix);
          ok = at >= 0;
          if (ok) {
            depth = at + 1;
            parentLevel = stack[at]!;
          }
        } else if (parentLevel !== null && kind === "uroman" && parentLevel.kind !== "uroman") {
          // "I. CALL TO ORDER" set under rule 3 of a numbered list of meeting rules (St.
          // Augustine Beach FL): roman numerals head an outline, they do not nest under one.
          ok = value === 1;
          if (ok) {
            segment++;
            depth = 0;
            parentLevel = null;
            topSeen = 0;
            lastTop = -1;
            outlineX = null;
            sectionLine = null;
          }
        } else if (parentLevel !== null) {
          // A nested list starts at its first value ("a.", "i.", "1."): a mid-text "D. Smith" does not.
          // One right under a bulleted line is the bullet's ("• Binders will contain: a) ... b) ...").
          ok =
            (value <= 1 || (kind === "arabic" && value === 0)) &&
            !(bulletSinceItem && depth === stack.length);
        } else if (topSeen > 0) {
          // A second top-level list (Oxford PA prints numbered meeting rules, then the agenda
          // in roman numerals): a rival outline. Each is read; the one that reads as an
          // agenda is kept (below).
          ok = value <= 1 || (kind === "arabic" && value === 0);
          if (ok) {
            segment++;
            depth = 0;
            topSeen = 0;
            lastTop = -1;
            outlineX = null;
            sectionLine = null;
          }
        } else {
          // "C. Cory Jenkins - Ph ..." is no list; after a heading line the numbering may go on
          // (Russell Co VA: REPORTS 1-4, REQUESTS 5-8).
          ok = value <= 1 || (kind === "arabic" && value === 0) || value === lastTop + 1;
        }
        if (ok) {
          if (parentLevel === null) {
            // A fresh list under a heading that numbers over: its items' ids keep apart.
            if (topSeen === 0 && lastTop >= 0 && value <= lastTop) restarts++;
            topSeen++;
            lastTop = value;
            outlineX = outlineX === null ? x : Math.min(outlineX, x);
          }
          // After a heading line, a list that starts over with an item already read is a second
          // copy of the agenda (a packet's minutes): the agenda has ended.
          if (
            parentLevel === null &&
            sectionCount > 0 &&
            items.some((o) => !o.parent && o.lines[0]?.toLowerCase() === mk.rest.toLowerCase())
          ) {
            stopped = true;
            break;
          }
          const level: Level = { kind, x, end, last: value, item: null as unknown as OpenItem };
          stack.length = depth;
          stack.push(level);
          level.item = open(l, mk, kind, value, parentLevel);
          last = level.item;
          placed = true;
        }
      }
    }
    if (placed) {
      sectionAge = 0;
      headingSinceItem = null;
      bulletSinceItem = false;
      prev.kind = "item";
      pageHadMarker.set(l.page, true);
      if (last && ADJOURN_RE.test(last.lines[0] ?? "")) stopped = true;
      continue;
    }
    // An unnumbered heading at the outline's left edge ("ORDINANCE(S)" over "1. ... 2. ..."): the
    // lists under it start their numbering over.
    const left = outlineX ?? (pageLeft.get(l.page) ?? 0) + 8;
    // The title of minutes that follow the agenda, centred at the top of a later page.
    if (
      !mk &&
      items.length > 0 &&
      l.page > 1 &&
      !pageHadMarker.get(l.page) &&
      x > (pageLeft.get(l.page) ?? 0) + 60 &&
      MINUTES_TITLE_RE.test(text) &&
      !NOT_MINUTES_TITLE_RE.test(text)
    ) {
      break;
    }
    // The last line of a paragraph in capitals ("SEVERABILITY AND AN EFFECTIVE DATE.", Anna
    // Maria FL) is no heading.
    const paragraphEnd = /[.;,]$/.test(text) && close("text");
    if (!mk && x <= left + 6 && sectionHeadingLine(text) && !paragraphEnd) {
      if (items.length > 0 && ADJOURN_RE.test(text)) break;
      prev.kind = "heading";
      // A heading run over two lines (Amherst NH: "... PUBLIC HEARING IF / APPLICATION IS
      // ACCEPTED AS COMPLETE:") is one.
      if (close("heading") && sectionItems === 0 && HEADING_OPEN_END_RE.test(before!.text)) {
        prev.text = `${before!.text} ${text}`;
      }
      sectionLine = sectionName(prev.text);
      sectionItems = 0;
      sectionAge = 0;
      sectionCount++;
      stack.length = 0;
      topSeen = 0;
      if (last) last.closed = true;
      dropped++;
      continue;
    }
    if (!mk && sectionHeadingLine(text)) headingSinceItem = sectionName(text);
    // A member roster ("MINGUS" / "COMMISSIONER SUTHERLAND") ends no heading: it heads nothing.
    if (!mk && memberLine(text) && sectionItems === 0) sectionLine = null;
    if (BULLET_RE.test(text)) bulletSinceItem = true;
    if (DOCUMENTS_RE.test(text)) sawDocuments = true;
    if (MINUTES_RE.test(text)) minutesLines++;
    // Anything else (notices, bullets, member lists, descriptions): not an item.
    if (last) {
      last.closed = true;
      last.heads++;
    }
    sectionAge++;
    dropped++;
  }

  // Marker-only lines took no title; a parent whose title names a section is a heading.
  const kept: ParsedAgendaItem[] = [];
  const seen = new Map<string, number>();
  const title = (it: OpenItem) =>
    stripStrayDot(stripLeader(it.lines.join(" ").replace(/\s+/g, " ")).trim()).slice(0, MAX_TITLE);
  // A parent whose title names a section; or a childless one that is only a group's name
  // ("C. PRESENTATIONS" over unnumbered text): headings, not items.
  // A trailing note in parentheses does not change what a title names ("Consent Agenda (Roll Call)").
  // A time allotment ("NEW BUSINESS – 5 MIN") and a trailing note in parentheses do not change
  // what a title names ("Consent Agenda (Roll Call)").
  // Nor does a start time ("General Business - 6:05", Chichester NH).
  const bare = (it: OpenItem) =>
    title(it)
      .replace(/\s*[-\u2013\u2014]\s*\d+\s*min(?:ute)?s?\.?$/i, "")
      .replace(
        /\s*[-\u2013\u2014]\s*\d{1,2}(?::\d{2}\s*(?:[ap]\.?\s?m\.?)?|\s*[ap]\.?\s?m\.?)$/i,
        "",
      )
      .replace(/\s*\([^)]*\)\s*$/, "")
      .replace(/[\s:]+$/, "");
  // "Business Applications – Permanent License": the group before the dash.
  const lead = (it: OpenItem) => bare(it).split(/\s+[-\u2013\u2014]\s+/)[0]!;
  // "Adult/Youth Sports – Staff Reports", "Action to be Taken – Consent Agenda": the group after it.
  const tail = (it: OpenItem) =>
    bare(it)
      .split(/\s+[-\u2013\u2014]\s+/)
      .pop()!;
  const groupTail = (t: string) =>
    GROUP_TAIL_RE.test(t) ||
    GROUP_NAME_RE.test(t) ||
    /^(?:non-?)?consent (?:agenda|calendar)$/i.test(t);
  // "OTHER ACTION ITEMS / ORDINANCES / RESOLUTIONS", "Board Discussion/New Business".
  const slashParts = (it: OpenItem) => bare(it).split(/\s*\/\s*/);
  const heading = (it: OpenItem) =>
    // "ACTION ITEMS" names a group even with nothing under it (Anna Maria FL); a "Consent
    // agenda" with nothing under it is taken up (Maple Grove MN).
    (looksLikeItemGroup(bare(it)) && !/consent/i.test(bare(it))) ||
    (it.children > 0
      ? headingTitle(title(it)) ||
        headingTitle(bare(it)) ||
        GROUP_TAIL_RE.test(bare(it)) ||
        GROUP_TAIL_RE.test(lead(it)) ||
        (tail(it) !== bare(it) && groupTail(tail(it))) ||
        (slashParts(it).length > 1 &&
          slashParts(it).every((p) => headingTitle(p) || GROUP_NAME_RE.test(p))) ||
        /^items\b.{0,60}\baction$/i.test(bare(it)) ||
        groupOfThings(bare(it))
      : it.heads > 0 &&
        (GROUP_NAME_RE.test(bare(it)) ||
          slashParts(it).some((p) => GROUP_NAME_RE.test(p)) ||
          // "V. APPLICATIONS" over a note, "6. OFFICE OF THE MAYOR" over "Appointments": an
          // ALL-CAPS group or office heading over unnumbered text.
          (looksLikeHeading(bare(it)) && groupOfThings(bare(it)) && !SLOT_RE.test(bare(it)))));
  // Minutes posted as the agenda (Bloomville OH): their numbered lines are fund balances and
  // motions, not items.
  if (minutesLines >= 3) throw new AgendaParseError("minutes, not an agenda");
  // Of rival outlines, keep the one that reads most like an agenda (call to order, roll call,
  // minutes, adjournment ...); on a tie, the one with more items, then the first.
  const score = new Map<number, number>();
  const size = new Map<number, number>();
  for (const it of items) {
    size.set(it.segment, (size.get(it.segment) ?? 0) + 1);
    if (AGENDA_WORD_RE.test(title(it))) score.set(it.segment, (score.get(it.segment) ?? 0) + 1);
  }
  let best = 0;
  for (const seg of size.keys()) {
    const better =
      (score.get(seg) ?? 0) - (score.get(best) ?? 0) ||
      (size.get(seg) ?? 0) - (size.get(best) ?? 0);
    if (better > 0) best = seg;
  }
  for (const it of items) {
    const t = title(it);
    if (it.segment !== best) {
      dropped++;
      continue;
    }
    if (
      !/[A-Za-z]{2}/.test(t) ||
      PLACEHOLDER_RE.test(t) ||
      (it.children === 0 && NONE_RE.test(t)) ||
      heading(it)
    ) {
      dropped++;
      continue;
    }
    // The section: the nearest heading above it, else the parent item's title.
    let section: string | null = null;
    for (let p = it.parent; p; p = p.parent) {
      if (heading(p)) {
        section = sectionName(title(p));
        break;
      }
    }
    if (section === null && it.parent) section = title(it.parent);
    if (section === null) {
      for (let p: OpenItem | null = it; p; p = p.parent) if (!p.parent) section = p.sectionLine;
    }
    let root: OpenItem = it;
    while (root.parent) root = root.parent;
    // Cut before the duplicate suffix, so a long id keeps its "#n" and stays unique.
    let id = (root.restartIndex > 0 ? `s${root.restartIndex}/${it.path}` : it.path).slice(0, 55);
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    if (n > 1) id = `${id}#${n}`;
    kept.push({
      vendorItemId: id,
      itemNumber: it.stem,
      sequence: kept.length + 1,
      section: section ? section.slice(0, MAX_SECTION) : null,
      title: t.replace(/[\s\-\u2013\u2014]+$/, ""),
      matterId: null,
      matterFile: null,
      matterType: null,
      matterStatus: null,
      action: null,
      outcome: null,
      outcomeRaw: null,
      votes: [],
      attachments: [],
    });
  }
  // CivicPlus's outline of a meeting's files ("1. December 1, 2026 Council Meeting Agenda Packet",
  // "Documents: ...PDF"; Summit NJ, Brighton UT): the agenda is in a file it lists, not here.
  const documentItems = kept.filter(
    (k) =>
      DOCUMENT_ITEM_RE.test(k.title) &&
      !ACT_START_RE.test(k.title) &&
      !NOT_DOCUMENT_ITEM_RE.test(k.title),
  ).length;
  if (sawDocuments && kept.length > 0 && documentItems * 2 >= kept.length) {
    throw new AgendaParseError("a list of documents, not an agenda");
  }
  return { items: kept, dropped, recognized: kept.length > 0 };
}

/**
 * Lines a page break cut that CivicPlus prints again at the top of the next page: the next page
 * starts (after at most a few header lines) with two or more lines equal to the previous page's
 * last ones (before at most a few footer lines).
 */
function reprintedLines(lines: readonly PdfLine[]): Set<PdfLine> {
  const byPage = new Map<number, PdfLine[]>();
  for (const l of lines) {
    const list = byPage.get(l.page) ?? [];
    list.push(l);
    byPage.set(l.page, list);
  }
  const out = new Set<PdfLine>();
  for (const [page, cur] of byPage) {
    const before = byPage.get(page - 1);
    if (!before) continue;
    const a = before.map(lineText);
    const b = cur.map(lineText);
    let best = { k: 0, s: 0 };
    const top = Math.max(...cur.map((l) => l.y));
    // The copy starts at the top of the page, not with a footer both pages print.
    for (let s = 0; s < Math.min(4, b.length) && cur[s]!.y >= top - 150; s++) {
      for (let i = Math.max(0, a.length - 40); i < a.length; i++) {
        let k = 0;
        while (i + k < a.length && s + k < b.length && a[i + k] === b[s + k]) k++;
        // The copy must run to the previous page's end (a footer of up to 4 lines may follow).
        if (k > best.k && i + k >= a.length - 4) best = { k, s };
      }
    }
    if (best.k >= 2) for (let j = 0; j < best.k; j++) out.add(cur[best.s + j]!);
  }
  return out;
}

/** An agenda PDF's items: text lines of its first pages, then the outline. */
export async function parseAgendaPdf(bytes: Uint8Array): Promise<ParsedAgenda> {
  const { lines } = await pdfTextLines(bytes);
  return parseAgendaPdfLines(lines);
}

/**
 * Reads an agenda PDF into what the loader posts to the api. A PDF the parser cannot read (a scan,
 * no numbered outline, minutes posted as the agenda, damaged) is an answer with `error` set and no
 * items, so the api records it parse_failed; any other error (a bug) throws.
 */
export async function readAgendaPdf(bytes: Uint8Array): Promise<AgendaPdfPost> {
  if (bytes.byteLength > MAX_AGENDA_PDF_BYTES) {
    throw new RangeError(`agenda PDF over ${MAX_AGENDA_PDF_BYTES} bytes`);
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const base = {
    format: AGENDA_PDF_POST_FORMAT as typeof AGENDA_PDF_POST_FORMAT,
    parser: AGENDA_PDF_PARSER_VERSION,
    pdf: { sha256, bytes: bytes.byteLength, pages: null as number | null },
  };
  let parsed: ParsedAgenda;
  try {
    const { pages, lines } = await pdfTextLines(bytes);
    base.pdf.pages = pages;
    parsed = parseAgendaPdfLines(lines);
  } catch (err) {
    if (!(err instanceof AgendaParseError)) throw err;
    return { ...base, items: [], dropped: 0, error: err.message.slice(0, 200) };
  }
  if (!parsed.recognized) {
    return { ...base, items: [], dropped: parsed.dropped, error: "no numbered items" };
  }
  const post: AgendaPdfPost = {
    ...base,
    items: parsed.items.map((it) => ({
      id: it.vendorItemId,
      number: it.itemNumber || null,
      section: it.section || null,
      title: it.title,
    })),
    dropped: parsed.dropped,
    error: null,
  };
  // A reading the api would refuse (too many items, an id or title out of bounds) would be
  // re-downloaded and refused on every run: it is a parse failure of this PDF instead.
  try {
    checkAgendaPdfPost(JSON.stringify(post));
  } catch (err) {
    if (!(err instanceof AgendaInputError)) throw err;
    const why = err.message.replace(/^AgendaCenter answer: /, "");
    return {
      ...base,
      items: [],
      dropped: parsed.dropped,
      error: `unusable outline: ${why}`.slice(0, 200),
    };
  }
  return post;
}
