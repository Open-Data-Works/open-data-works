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
export const AGENDA_PDF_PARSER_VERSION = "agenda-pdf/2026-12-24.3";

const MAX_TITLE = 2000;
/** A page's right margin is never taken to be left of this (points; a letter page is 612 wide). */
const MIN_RIGHT_MARGIN = 400;
const MAX_SECTION = 500;

/** One run of text as the PDF places it. */
export interface PdfTextPart {
  x: number;
  w: number;
  s: string;
  /** pdf.js's name for the run's font: only whether two runs share it says anything. */
  f?: string;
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
  fontName?: unknown;
}

/** An ordinal's ending set as a superscript ("July 9" + "th"): it belongs to the line it rises from. */
const ORDINAL_RE = /^(?:st|nd|rd|th)$/i;

/** Text runs of one page grouped into lines (same baseline within a third of the font height). */
export function groupLines(page: number, items: readonly TextItemLike[]): PdfLine[] {
  const lines: PdfLine[] = [];
  const raised: { x: number; y: number; h: number; part: PdfTextPart }[] = [];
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
    const f = typeof it.fontName === "string" ? it.fontName : undefined;
    const ordinal = ORDINAL_RE.test(it.str.trim());
    if (ordinal) raised.push({ x, y, h, part: { x, w, s: it.str.trim(), ...(f ? { f } : {}) } });
    if (ordinal) continue;
    let line = lines.find((l) => Math.abs(l.y - y) <= tol);
    if (!line) {
      line = { page, y, h, parts: [] };
      lines.push(line);
    }
    line.parts.push({ x, w, s: it.str, ...(f ? { f } : {}) });
  }
  for (const o of raised) {
    // Right after a digit on the line it rises from (or sits on); else a line of its own.
    const host = lines.find(
      (l) =>
        o.y - l.y >= -2 &&
        o.y - l.y <= l.h * 0.8 &&
        l.parts.some((p) => /\d\s*$/.test(p.s) && Math.abs(p.x + p.w - o.x) <= l.h * 0.6),
    );
    if (!host) {
      const same = lines.find((l) => Math.abs(l.y - o.y) <= 2);
      if (same) same.parts.push(o.part);
      else lines.push({ page, y: o.y, h: o.h, parts: [o.part] });
      continue;
    }
    const digit = host.parts.find(
      (p) => /\d\s*$/.test(p.s) && Math.abs(p.x + p.w - o.x) <= host.h * 0.6,
    )!;
    digit.s = `${digit.s.trimEnd()}${o.part.s}`;
    digit.w = Math.max(digit.w, o.x + o.part.w - digit.x);
  }
  for (const l of lines) l.parts.sort((a, b) => a.x - b.x);
  // The superscript took the gap before the next word: "July 30" + "th" + "as the next meeting".
  for (const l of lines) {
    for (let j = 1; j < l.parts.length; j++) {
      const a = l.parts[j - 1]!;
      if (/\d(?:st|nd|rd|th)$/i.test(a.s) && /^\w/.test(l.parts[j]!.s)) a.s += " ";
    }
  }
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
  // "10.New Business": no space after the number (St. Charles MO); "3.III" is a sub-item.
  const close = /^(\d{1,2})[.)](?=[A-Z][a-z]{2}|(?![IVXL]+\b)[A-Z]{3})/.exec(text);
  if (close) {
    return {
      stem: close[1]!,
      kinds: ["arabic"],
      values: { arabic: Number(close[1]) },
      rest: text.slice(close[0].length).trim(),
      length: close[0].length,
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

/**
 * What a printed line was read as: an item's title, a heading, an unnumbered heading that heads
 * nothing yet, a line that starts with a marker but fits no list, a running head or foot, a file's
 * name, other text, or skipped (page numbers, anything after the agenda's end).
 */
type LineRead =
  | "file"
  | "item"
  | "heading"
  | "loose-heading"
  | "marker"
  | "running"
  | "text"
  | "skipped";

/** A line end that is an abbreviation or an initial, not a sentence's end: "Inc.", "St.", "J.". */
const ABBREVIATION_END_RE =
  /(?:\b(?:Inc|Co|Corp|Ltd|St|Ave|Rd|Dr|Blvd|Mr|Mrs|Ms|No|Nos|Ord|Res|Dept|Sec|Jr|Sr|vs|v|approx|etc)|\b[A-Z])\.$/;

/** Whether the first word of the next line would not have fitted at the end of the line before. */
function noRoomFor(right: number, next: PdfLine, text: string, margin: number): boolean {
  const width = lineRight(next) - next.parts[0]!.x;
  const perChar = width / Math.max(1, text.length);
  const word = text.split(" ")[0]!.length + 1;
  return right + word * perChar > margin - 2;
}

/** Lines that are never agenda text: page numbers and "Page 2 of 7". */
const PAGE_LINE_RE = /^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?$/i;
const BULLET_RE =
  /^[\u2022\u25aa\u25cf\u25e6\u2023\u2043\u25a0\u25a1\u2013\u2014\u2219\uf0b7\uf0a7*-]\s*/;
/** The meeting's end: "Adjournment", "Motion to adjourn"; not "Adjourn to Executive Session" or an "Adjourned public hearing". */
const ADJOURN_RE =
  /^(?:motion to )?adjourn(?:ment)?\b(?![\s\-\u2013\u2014:]*(?:to|into|until|for)\b)/i;
/** Words a wrapped line can end on (the item goes on); "Swearing-In" ends. */
const OPEN_END_RE =
  /(?:[,;:(&/\-\u2013\u2014]|(?<!-)\b(?:and|or|of|the|to|for|by|with|a|an|in|on|at|from|as|that|re|regarding))$/i;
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
  return DOCUMENT_WORD_RE.test(t) || /\bmeeting agenda$/i.test(t) ? "" : t;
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
/** A line that is a file's name. */
const FILE_LINE_RE = /\S\s?\.(?:pdf|docx?|xlsx?|pptx?|jpe?g|png)$/i;
/** CivicPlus's generated agendas list each item's files under "Documents:". */
const DOCUMENTS_RE = /^documents:?$/i;
/** A clock time and nothing else: "7:30 PM", "6:00-6:15 p.m.". */
const CLOCK_RE =
  /^\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s?m\.?)?(?:\s*[-\u2013\u2014]\s*\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s?m\.?)?)?$/i;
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
  /** Indexes (in the parsed lines) of the printed lines its title was read from. */
  at: number[];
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

/**
 * A line without the start time printed in a column of its own between the number and the title
 * ("1.   7:30 PM   Call to Order", Lexington MA).
 */
export function withoutTimeColumn(l: PdfLine): PdfLine {
  const mk = parseMarker(lineText(l));
  if (!mk || !/^\d/.test(mk.rest)) return l;
  for (let k = 0; k < l.parts.length - 1; k++) {
    const head = parseMarker(lineText({ ...l, parts: l.parts.slice(0, k + 1) }));
    // "3.  12  Elm Street variance": a bare number is the title's own.
    if (!head || !CLOCK_RE.test(head.rest) || !/:\d\d|[ap]\.?\s?m\b/i.test(head.rest)) continue;
    if (CLOCK_RE.test(l.parts[k + 1]!.s.trim())) continue;
    const text = lineText({ ...l, parts: l.parts.slice(0, k + 1) });
    const first = l.parts[0]!;
    const marker = { ...first, s: text.slice(0, head.length).trim() };
    marker.w = Math.min(first.w, marker.s.length * l.h * 0.5);
    return { ...l, parts: [marker, ...l.parts.slice(k + 1)] };
  }
  return l;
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

/** An agenda PDF's items, and why the reading may be wrong (empty: nothing found against it). */
export interface ParsedAgendaPdf extends ParsedAgenda {
  doubts: AgendaPdfDoubt[];
}

/**
 * The agenda's items from its PDF lines. Throws AgendaParseError when there is no text layer
 * (a scanned agenda): that is not an agenda with no items.
 */
export function parseAgendaPdfLines(lines: readonly PdfLine[]): ParsedAgendaPdf {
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
  // The text block's right margin: the rightmost place two lines or more end at (a running
  // head or a page number set further right alone, or a presenters' column, does not count).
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
    // The rightmost place two lines or more end at: a line set further right alone is no margin.
    let margin = list[list.length - 1]!;
    for (let j = list.length - 1; j > 0; j--) {
      if (list[j]! - list[j - 1]! <= 25) {
        margin = list[j]!;
        break;
      }
    }
    // A page of short lines shows no margin: its widest title did not run out of room.
    pageRight.set(page, Math.max(margin, MIN_RIGHT_MARGIN));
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
  let lineIndex = 0;
  /** What each line was read as, for the doubts (agendaPdfDoubt). */
  const reads: LineRead[] = lines.map(() => "skipped");
  /** A line of a meeting's file list ("Documents:", CivicPlus) was seen. */
  let sawDocuments = false;
  /** The numbering started over and what follows was not read. */
  let unreadList = false;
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
      at: [lineIndex],
      segment,
      afterLabelX: afterLabel(l, mk.length),
    };
    if (parent) parent.children++;
    items.push(item);
    return item;
  };

  for (let i = 0; i < lines.length && !stopped; i++) {
    let l = lines[i]!;
    lineIndex = i;
    if (reprinted.has(l)) continue;
    if (l.parts.length > 1 && TIME_PART_RE.test(l.parts[0]!.s.trim())) {
      let k = 0;
      while (k < l.parts.length - 1 && TIME_PART_RE.test(l.parts[k]!.s.trim())) k++;
      if (parseMarker(lineText({ ...l, parts: l.parts.slice(k) }))) {
        l = { ...l, parts: l.parts.slice(k) };
      }
    }
    l = cutColumn(withoutColumn(withoutTimeColumn(l), column), pageMid.get(l.page));
    // A later page with no outline at all: the agenda has ended (a packet's staff reports).
    if (i > 0 && l.page !== lines[i - 1]!.page && items.length > 0) {
      const prevPage = lines[i - 1]!.page;
      if (prevPage > 1 && !pageHadMarker.get(prevPage)) break;
    }
    const text = stripLeader(lineText(l));
    if (text === "" || PAGE_LINE_RE.test(text)) continue;
    if (repeated(lines[i]!) && !parseMarker(text)) {
      reads[i] = "running";
      continue;
    }
    // A file's name under "Documents:", numbered or not ("17. PH CDBG APPLICATION APPROVAL.PDF").
    if (FILE_LINE_RE.test(text)) {
      if (DOCUMENTS_RE.test(prev?.text ?? "")) sawDocuments = true;
      if (last) last.closed = true;
      reads[i] = "file";
      continue;
    }
    reads[i] = "text";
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
    let joins = false;
    if (last && !last.closed) {
      const prevText = last.lines[last.lines.length - 1] ?? "";
      // Under the title, or under the text after its label when the line before ends mid-phrase
      // ("ACTION ITEM:  Approval of ... Agreement – / Albertsons, and ...").
      const under =
        x > last.markerX + 2 &&
        (x <= last.titleX + 10 ||
          (last.afterLabelX !== null &&
            Math.abs(x - last.afterLabelX) <= 3 &&
            OPEN_END_RE.test(prevText)));
      // A wrapped line set flush with the marker, tight under it.
      const flush = Math.abs(x - last.markerX) <= 2;
      const samePage = l.page === last.page;
      const gap = samePage ? last.y - l.y : 0;
      const near = samePage ? gap > 0 && gap <= last.h * 2.6 : true;
      const tight = samePage && gap > 0 && gap <= last.h * 1.5;
      // The line before ran out of room for this one's first word: the break is the page's, not
      // the writer's.
      const ranOut = noRoomFor(last.right, l, text, pageRight.get(last.page) ?? 0);
      const sentence = /[.!?]$/.test(prevText) && !ABBREVIATION_END_RE.test(prevText);
      // "RE: SOFTWARE ACCESS & USE AGREEMENT" under "CONSIDER APPROVAL ..." (Preble Co OH) says
      // what the item is about.
      const wraps =
        prevText === "" ||
        (ranOut && !sentence) ||
        // A line that starts in lower case right under the title goes on with it.
        (tight && !sentence && /^[a-z]{2}/.test(text)) ||
        OPEN_END_RE.test(prevText) ||
        SUBJECT_RE.test(text);
      joins =
        ((under && near && wraps) || (flush && tight && ranOut && !sentence)) &&
        // A dash can start a wrapped line ("... submitted by [Name] / – Acme LLC"), when
        // the line before had no room for it.
        (!BULLET_RE.test(text) ||
          (ranOut && tight && Math.abs(x - last.titleX) <= 3 && /^[\u2013\u2014]\s/.test(text))) &&
        !DOCUMENTS_RE.test(text) &&
        !(flush && sectionHeadingLine(text));
    }
    const join = () => {
      reads[i] = "item";
      prev!.kind = "item";
      last!.lines.push(text);
      last!.at.push(i);
      last!.y = l.y;
      last!.page = l.page;
      last!.right = lineRight(l);
    };
    // A line that starts with a marker joins only when it opens no item (below): "11.27.26 from
    // BL Companies" under "... invoice, Dated".
    if (joins && !parseMarker(text)) {
      join();
      continue;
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
          // The top-level numbering starts over: the minutes or a second document follow; unless
          // nothing says so, when it can be this agenda's next list (Carlisle IA letters the items
          // under each bulleted heading).
          if (!repeat) unreadList = true;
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
      reads[i] = "item";
      sectionAge = 0;
      headingSinceItem = null;
      bulletSinceItem = false;
      prev.kind = "item";
      pageHadMarker.set(l.page, true);
      if (last && ADJOURN_RE.test(last.lines[0] ?? "")) stopped = true;
      continue;
    }
    if (mk && joins) {
      join();
      continue;
    }
    if (mk) reads[i] = "marker";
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
      reads[i] = "heading";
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
    if (!mk && sectionHeadingLine(text)) {
      headingSinceItem = sectionName(text);
      reads[i] = "loose-heading";
    }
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
  /** The line each kept item starts on. */
  const printedAt: number[] = [];
  const keep = (
    at: number,
    id: string,
    itemNumber: string | null,
    section: string | null,
    itemTitle: string,
  ) => {
    printedAt.push(at);
    kept.push({
      vendorItemId: id,
      itemNumber,
      sequence: kept.length + 1,
      section: section ? section.slice(0, MAX_SECTION) : null,
      title: itemTitle,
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
  };
  const seen = new Map<string, number>();
  const title = (it: OpenItem) =>
    stripStrayDot(stripLeader(it.lines.join(" ").replace(/\s+/g, " ")).trim())
      // The label of a link to the item's file.
      .replace(/\s*\(view\)$/i, "")
      .slice(0, MAX_TITLE);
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
  const read = unnumberedEntries({
    lines,
    reads,
    items: items.filter((it) => it.segment === best),
    titleOf: title,
    heading,
    right: (page) => pageRight.get(page) ?? 0,
  });
  /** Numbered group names with nothing printed under them ("5. ACTION ITEMS"): listed entries. */
  const bareSlots = read.bareSlots;
  for (const it of items) {
    const t = title(it);
    if (it.segment !== best) {
      dropped++;
      continue;
    }
    if (
      !/[A-Za-z]{2}|[A-Za-z]\s?&\s?[A-Za-z]/.test(t) ||
      PLACEHOLDER_RE.test(t) ||
      (it.children === 0 && NONE_RE.test(t)) ||
      (heading(it) && !bareSlots.has(it))
    ) {
      dropped++;
      continue;
    }
    // The section: the nearest heading above it, else the parent item's title.
    let section: string | null = null;
    for (let p = it.parent; p; p = p.parent) {
      if (heading(p)) {
        // A numbered "IV. AGENDA" is a section of the outline, not the document's title.
        section = sectionName(title(p)) || title(p);
        break;
      }
    }
    if (section === null && it.parent) section = title(it.parent);
    if (section === null) {
      for (let p: OpenItem | null = it; p; p = p.parent) if (!p.parent) section = p.sectionLine;
      // "ROLL CALL" printed right above "1. ..." is an entry before the list, never its heading.
      if (section && HOUSEKEEPING_RE.test(section)) section = null;
    }
    let root: OpenItem = it;
    while (root.parent) root = root.parent;
    // Cut before the duplicate suffix, so a long id keeps its "#n" and stays unique.
    let id = (root.restartIndex > 0 ? `s${root.restartIndex}/${it.path}` : it.path).slice(0, 55);
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    if (n > 1) id = `${id}#${n}`;
    keep(it.at[0]!, id, it.stem, section, t.replace(/[\s\-\u2013\u2014]+$/, ""));
  }
  read.entries.forEach((e, n) => keep(e.at, `u${n + 1}`, null, e.section, e.title));
  // In the order printed.
  const order = kept.map((_, i) => i).sort((a, b) => printedAt[a]! - printedAt[b]!);
  kept.splice(0, kept.length, ...order.map((i, n) => ({ ...kept[i]!, sequence: n + 1 })));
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
  const doubts = agendaPdfDoubts({
    lines,
    reads,
    items: items.filter((it) => it.segment === best),
    titleOf: title,
    kept: kept.map((k) => ({ title: k.title, section: k.section })),
    // A heading with nothing numbered under it stands over entries that were not read.
    column,
    emptyHeading:
      items.some(
        (it) =>
          it.segment === best &&
          it.children === 0 &&
          heading(it) &&
          !NONE_RE.test(title(it)) &&
          !bareSlots.has(it) &&
          !read.filled.has(it),
      ) || read.unplaced,
    readLines: read.lines,
    right: (page) => pageRight.get(page) ?? 0,
  });
  if (unreadList && !doubts.includes("numbering_gap")) doubts.push("numbering_gap");
  return { items: kept, dropped, recognized: kept.length > 0, doubts };
}

// ── Doubts ──────────────────────────────────────────────────────────────────────────────────

/**
 * Why a reading is refused whole (Desk task: AgendaCenter by rules, 2026-12-23). Every past check
 * of this reader missed 95% on a long tail of layouts; each of these marks one in which its errors
 * sat, so an agenda with any of them is not read rather than guessed.
 */
export const AGENDA_PDF_DOUBTS = [
  /** The outline's numbers skip or start past the first one: an item was not read. */
  "numbering_gap",
  /** A line starts with a marker that fits no list of the outline. */
  "stray_marker",
  /** A line under a title looks like its next line, but the break may be the writer's. */
  "title_may_go_on",
  /** A title ends or starts mid-phrase, or holds a file name, a time or an address. */
  "title_shape",
  /** Text set in a second column beside the titles. */
  "second_column",
  /** Unnumbered lines at the outline's own edge: entries or headings we cannot place. */
  "unnumbered_entries",
  /** Entries before the first item, after the last one or under a heading were not read. */
  "unread_entries",
  /** The numbered lines are rules, notices or instructions. */
  "not_agenda_text",
  /** Too few items to tell an agenda's outline from another numbered list. */
  "too_few_items",
] as const;
export type AgendaPdfDoubt = (typeof AGENDA_PDF_DOUBTS)[number];

/** A line that is an entry of an agenda's own, set without a number: "PUBLIC COMMENT:". */
const UNREAD_ENTRY_RE =
  /^(?:(?:public|citizens?.{0,2}|audience|visitors?|open) (?:comments?|participation|forum|input|hearings?)|(?:approval|review|acceptance|adoption|reading) of\b.*|(?:approve|accept|adopt|review)\b.*\bminutes\b.*|minutes|(?:(?:old|new|unfinished|other|continued|general)(?: (?:and|&|\/) (?:old|new|other))? business)|consent (?:agenda|calendar|items?)|presentations?|proclamations?|(?:committee|staff|council|board|department|officers?.?|manager.{0,2}|mayor.{0,2}|treasurer.{0,2}|chair\w*.{0,2}) (?:reports?|comments?|updates?)|reports?|correspondence|communications|announcements|resolutions?|ordinances?|applications?(?: to be reviewed)?|executive session|additions\/deletions)\b[^.]{0,40}$/i;
/** Entries the outline cannot hold: "A. #109-2026" (a number, no title), "Agenda Item # 1". */
const WORDLESS_ENTRY_RE = /^(?:[A-Za-z0-9]{1,2}[.)]\s*#\s?\d[\d-]*$|agenda item\s*(?:#|no\b))/i;
const BULLET_OR_TIME_RE =
  /^(?:[\u2022\u25aa\u25cf\u25e6\u2023\u25a0\u25a1\u27a2\uf0b7\uf0a7*]\s*|\d{1,2}:\d{2}\s*(?:[ap]\.?\s?m\.?)?\s*[-\u2013]?\s*)+/i;

/** What may stand in a column beside a title: its page in the packet, a link's label. */
const PAGE_REFERENCE_RE =
  /^[.\u2026\s]*(?:\(?(?:pages?|pgs?|pp?)\b\.?\s*(?:no\.?)?\s*)?[\d\s\-\u2013,]*\)?$|^\(view\)$/i;
/** A note under a title that names what it is: "Presenter: ...". */
const NOTE_LABEL_RE =
  /^(?:presenters?|presented by|staff(?: contact)?|sponsors?|recommend(?:ation|ed action)|motion|action|documents?|attachments?|background|summary)\s*:/i;
/** The rest of a title in brackets, not a note: "(Application 2025-23)". */
const CASE_NOTE_RE =
  /^\((?:applications?|app|case|file|permit|petition|docket|resolution|ordinance|bill|no)\b\.?[^)]*\d/i;
/** Words run together, or letters a scan misread: "PublichearingontheFY28", "\\/V". */
const GARBLED_RE = /[A-Za-z]{22}|[a-z]{14}[A-Z]|[\\|~^{}]|\bltems?\b/;
/** An entry numbered in a way the outline does not read: "1(a). ...", "(b). ...", "D-1: ...". */
const SUB_ENTRY_RE = /^(?:\d{0,2}\s?\([a-z0-9]{1,2}\)\.?|[A-Z]{1,2}-?\d{1,2}\s?[:.)])\s*[A-Z\d]/;
/** A second entry inside a title: "Non-Public session ...: Adjournment: Next meeting". */
const SECOND_ENTRY_RE = /[:;.]\s+adjourn(?:ment)?\b(?!\s+(?:to|into|until))/i;
const FILE_NAME_RE = /\.(?:pdf|docx?|xlsx?|pptx?|jpe?g|png)\b/i;
/** Rules, notices and instructions printed as a numbered list. */
const NOTICE_RE =
  /\b(?:pursuant to (?:chapter|the open|m\.?g\.?l|section)|hereby (?:advised|given|notified)|in accordance with the open|please (?:note|mute|contact|call|state|silence|limit|sign)|(?:speakers?|persons?|members of the public|anyone|individuals|citizens) (?:must|shall|may|will|should|wishing)|webinar|passcode|meeting id|dial[- ]in|https?:|www\.|raise your hand|time limit|minutes per (?:person|speaker))\b/i;

/** A comment period with its time limit is an item: "Public Comments (Please limit to 3 minutes)". */
const COMMENT_SLOT_RE = /\b(?:comments?|public participation|public forum|open forum|citizens?)\b/i;

function agendaPdfDoubts(p: {
  lines: readonly PdfLine[];
  reads: readonly LineRead[];
  items: readonly OpenItem[];
  titleOf: (it: OpenItem) => string;
  kept: readonly { title: string; section: string | null }[];
  emptyHeading: boolean;
  /** Runs read as a right-hand column, cut off the titles. */
  column: ReadonlySet<PdfTextPart>;
  /** The right margin of a page's text. */
  right: (page: number) => number;
  /** Lines read as unnumbered entries, or known to be none (unnumberedEntries). */
  readLines: ReadonlySet<number>;
}): AgendaPdfDoubt[] {
  const out = new Set<AgendaPdfDoubt>();
  const { lines, reads, items } = p;
  if (items.length === 0 || p.kept.length === 0) return [];
  const agendaWords = items.filter((it) => AGENDA_WORD_RE.test(p.titleOf(it))).length;
  if (p.kept.length < 2 || items.length < 3) out.add("too_few_items");
  // No call to order, minutes, comments or adjournment, and no such line or title ("AGENDA") on
  // the page the list starts on: the streets of an ordinance in a packet (Hempstead NY).
  if (
    agendaWords === 0 &&
    !lines.some(
      (l) =>
        l.page === items[0]!.page &&
        (AGENDA_WORD_RE.test(lineText(l)) || /\bagenda\b/i.test(lineText(l))),
    )
  ) {
    out.add("not_agenda_text");
  }

  // Numbering: every list counts 1, 2, 3 ... (a list under a later heading may go on counting).
  const lists = new Map<string, OpenItem[]>();
  for (const it of items) {
    const key = `${it.parent?.index ?? "top"}|${it.parent ? "" : it.restartIndex}|${it.kind}`;
    lists.set(key, [...(lists.get(key) ?? []), it]);
  }
  for (const list of lists.values()) {
    if (list[0]!.value > 1) out.add("numbering_gap");
    for (let i = 1; i < list.length; i++) {
      if (list[i]!.value !== list[i - 1]!.value + 1) out.add("numbering_gap");
    }
  }
  // One parent, two kinds of children: a list we split or a stray marker.
  const kinds = new Map<number, Set<string>>();
  for (const it of items) {
    const k = it.parent?.index ?? -1;
    kinds.set(k, (kinds.get(k) ?? new Set()).add(it.kind));
  }
  if ([...kinds.values()].some((k) => k.size > 1)) out.add("stray_marker");

  const first = items[0]!.at[0]!;
  const end = items[items.length - 1]!;
  const lastLine = end.at[end.at.length - 1]!;
  const ownerOf = new Map<number, OpenItem>();
  for (const it of items) for (const i of it.at) ownerOf.set(i, it);
  const topX = Math.min(...items.filter((it) => !it.parent).map((it) => it.markerX));
  let open: OpenItem | null = null;
  for (let i = first; i <= Math.min(lastLine + 1, lines.length - 1); i++) {
    const l = lines[i]!;
    const text = lineText(l);
    const owner = ownerOf.get(i);
    if (owner) {
      open = owner;
      // Text set apart on the title's line that is no page number: a second column.
      const wide = Math.max(30, 2.5 * l.h);
      for (let j = 1; j < l.parts.length; j++) {
        const a = l.parts[j - 1]!;
        const b = l.parts[j]!;
        if (b.x - (a.x + a.w) <= wide) continue;
        const before = lineText({ ...l, parts: l.parts.slice(0, j) });
        const mk = parseMarker(before);
        if (mk && (mk.rest === "" || CLOCK_RE.test(mk.rest))) continue;
        if (CLOCK_RE.test(before)) continue;
        const after = lineText({ ...l, parts: l.parts.slice(j) });
        if (!PAGE_REFERENCE_RE.test(after)) {
          out.add("second_column");
          break;
        }
      }
      // A run cut off the title as a column that stands only a few spaces off it: a justified
      // line's last word can look the same.
      const cut = l.parts[l.parts.length - 1]!;
      if (p.column.has(cut) && !PAGE_REFERENCE_RE.test(cut.s.trim())) out.add("second_column");
      continue;
    }
    if (i > lastLine && end && ADJOURN_RE.test(p.titleOf(end))) break;
    if (p.readLines.has(i)) {
      open = null;
      continue;
    }
    const read = reads[i]!;
    if (read === "marker" && i < lastLine) out.add("stray_marker");
    // A running head is known by its text with the digits aside: "Subdivision Phase 3, a 33-lot ..."
    // under a title is its next line, not a foot (Lebanon TN).
    if (read !== "text" && read !== "loose-heading" && read !== "running") {
      if (read !== "skipped") open = null;
      continue;
    }
    const x = l.parts[0]!.x;
    if (open && i > 0 && ownerOf.has(i - 1) && lines[i - 1]!.page === l.page) {
      const above = lines[i - 1]!;
      const gap = above.y - l.y;
      const sameFont =
        above.parts[above.parts.length - 1]!.f === l.parts[0]!.f && Math.abs(above.h - l.h) < 0.6;
      const under = x >= open.markerX - 16 && x <= open.titleX + 40;
      const starts =
        BULLET_RE.test(text) ||
        DOCUMENTS_RE.test(text) ||
        (/^\(/.test(text) && !CASE_NOTE_RE.test(text)) ||
        NOTE_LABEL_RE.test(text);
      // "2. Old Business" over "Status of current complaints": a slot's name, short and whole.
      const name = p.titleOf(open);
      const slot =
        open.at.length === 1 &&
        name.length <= 45 &&
        lineRight(above) < p.right(above.page) * 0.65 &&
        (AGENDA_WORD_RE.test(name) || headingTitle(name) || GROUP_NAME_RE.test(name));
      const inColumn = Math.abs(x - open.titleX) <= 8;
      // In lower case right under the title: its next line, wherever it is set (a time column
      // between the number and the title, Lexington MA).
      if (gap > 0 && gap <= l.h * 1.7 && x > open.markerX && /^[a-z]{2,}\s/.test(text)) {
        out.add("title_may_go_on");
      }
      if (gap > 0 && gap <= l.h * (inColumn ? 2.6 : 1.7) && sameFont && under && !starts && !slot) {
        out.add("title_may_go_on");
      }
    }
    if (read === "running") continue;
    // Entries of a list the outline does not hold: "1(a). Engineer Comments", "D-1: 721 Powell Dr".
    if (i < lastLine && SUB_ENTRY_RE.test(text)) out.add("stray_marker");
    if (i < lastLine && x <= topX + 3 && /[A-Za-z]{2}/.test(text)) out.add("unnumbered_entries");
    if (i < lastLine && read === "loose-heading") out.add("unnumbered_entries");
  }

  // The last line of a page ran to the margin and the next page's first text did not join it.
  for (const it of items) {
    const at = it.at[it.at.length - 1]!;
    const l = lines[at]!;
    const next = lines.findIndex(
      (o, i) => i > at && reads[i] !== "skipped" && reads[i] !== "running",
    );
    if (next < 0 || lines[next]!.page === l.page || ownerOf.has(next)) continue;
    const t = lineText(l);
    if (lineRight(l) >= p.right(l.page) - 72 && !/[.!?)]$/.test(t)) out.add("title_may_go_on");
  }

  if (
    p.emptyHeading ||
    lines.slice(first, lastLine + 1).some((l) => WORDLESS_ENTRY_RE.test(lineText(l))) ||
    unreadAround(lines, first, lastLine, topX, ADJOURN_RE.test(p.titleOf(end)), p.readLines)
  ) {
    out.add("unread_entries");
  }

  let notices = 0;
  for (const k of p.kept) {
    const t = k.title;
    if (NOTICE_RE.test(k.section ?? "") || /\d{3}[-.]\d{4}\b/.test(k.section ?? "")) notices++;
    if (NOTICE_RE.test(t) && !(t.length < 110 && COMMENT_SLOT_RE.test(t))) notices++;
    // A list of the meeting's files ("1. Agenda - May 5, 2026 Meeting", "b. Attachments").
    if (
      /^(?:(?:meeting |final |draft |regular )*agenda(?: packet)?\s*[-\u2013\u2014:]?\s*(?:\d|(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.? \d)|.{0,60}\bmeeting agenda$|attachments?\b|exhibits?\b|supporting documents?\b)/i.test(
        t,
      ) ||
      /^(?:attachments?|exhibits?|supporting documents?|documents?)\b/i.test(k.section ?? "")
    ) {
      out.add("title_shape");
    }
    if (
      OPEN_END_RE.test(t.replace(/\s*:$/, "")) ||
      FILE_NAME_RE.test(t) ||
      GARBLED_RE.test(t) ||
      SECOND_ENTRY_RE.test(t) ||
      /^\d{1,2}:\d{2}\b/.test(t) ||
      // An outline over the agenda's own numbers: "3. 17. Public Hearing CDBG ..." (Old Orchard ME).
      /^\d{1,3}\.\s/.test(t) ||
      /[^.]\.$/.test((k.section ?? "").replace(/\b(?:Inc|Co|Dept|St|No)\.$/, "")) ||
      // Digits the PDF sets apart: "October 5th, 202 6".
      /\b(?:20\d \d|2 0\d\d|20 \d\d)\b/.test(t) ||
      /^[a-z,;.)\]]/.test(t) ||
      /_{4}/.test(t) ||
      t.length > 700 ||
      unclosed(t) ||
      unclosed(k.section ?? "") ||
      OPEN_END_RE.test((k.section ?? "").replace(/[:\s\-\u2013\u2014]+$/, ""))
    ) {
      out.add("title_shape");
    }
  }
  if (notices > 0) out.add("not_agenda_text");
  return AGENDA_PDF_DOUBTS.filter((d) => out.has(d));
}

/** An agenda's opening and closing lines, often left without a number. */
const HOUSEKEEPING_RE =
  /^(?:(?:the )?(?:meeting )?call(?:ing)?(?: the)?(?: meeting)? to order|roll call|(?:the )?pledge(?: of allegiance)?|invocation|moment of silence|salute to the flag|prayer|(?:establish|determin\w+)[\w ]{0,20}quorum|introductions?(?= of (?:guests|visitors|staff|others|members)|\W*$))\b[^.]{0,60}$/i;
/** A sentence about an entry, not one: "Public Comment may be submitted in the following ways:". */
const SENTENCE_RE =
  /\b(?:may|must|shall|will|is|are|can|should|please|welcome[ds]?|following|requires?)\b/i;
/** "CITY MANAGER'S REPORT", "Planning Commissioner Reports". */
const SLOT_LINE_RE = /^[A-Za-z&/,'\u2019 -]{3,50}\b(?:reports?|comments|announcements|updates)$/i;
/** How a paragraph on public comment starts: "Members of the public may speak ...". */
const HOW_TO_COMMENT_RE =
  /^(?:\(|\*|note:? )?(?:(?:the |any )?members? of the (?:public|audience)|(?:any |all )?(?:persons?|individuals?|citizens?|residents?|speakers?|those|anyone) (?:who|wishing|may|must|shall|will|should|are asked)|each (?:speaker|person)|(?:public )?comments (?:are|will|may|must|shall)|the public (?:may|is)|at this time|this (?:is|time|portion)|please)\b/i;
/** Nothing was listed: "None", "Nothing at this time", "N/A". */
const NOTHING_RE =
  /^(?:[-\u2013\u2014(]\s*)?(?:none\b.{0,20}|nothing\b.{0,30}|n\/?a\.?|no items?\.?)\)?$/i;

/** An entry printed without a number: "PUBLIC COMMENT", or a bullet under "4. New Business". */
interface UnnumberedEntry {
  at: number;
  title: string;
  section: string | null;
}

/**
 * Entries printed without a number, among or around the numbered ones. Read only when every line
 * about them is accounted for: each is a kind of entry agendas are known to list
 * (UNREAD_ENTRY_RE, HOUSEKEEPING_RE), whole on one line, with no unread text under it. One line that
 * is not makes `clean` false and none is read: the doubts then refuse the agenda as before.
 */
function unnumberedEntries(p: {
  lines: readonly PdfLine[];
  reads: readonly LineRead[];
  items: readonly OpenItem[];
  titleOf: (it: OpenItem) => string;
  heading: (it: OpenItem) => boolean;
  right: (page: number) => number;
}): {
  entries: UnnumberedEntry[];
  lines: ReadonlySet<number>;
  bareSlots: ReadonlySet<OpenItem>;
  filled: ReadonlySet<OpenItem>;
  /** Unnumbered entries or headings stand among the items and were not all read. */
  unplaced: boolean;
} {
  const { lines, reads, items } = p;
  const entries: UnnumberedEntry[] = [];
  const known = new Set<number>();
  const bareSlots = new Set<OpenItem>();
  const filled = new Set<OpenItem>();
  const none = { entries: [], lines: known, bareSlots, filled, unplaced: false };
  if (items.length === 0) return none;
  const ownerOf = new Map<number, OpenItem>();
  for (const it of items) for (const i of it.at) ownerOf.set(i, it);
  const first = items[0]!.at[0]!;
  const end = items[items.length - 1]!;
  const last = end.at[end.at.length - 1]!;
  const page1 = lines.slice(0, first).map(lineText);
  const skipped = (i: number) =>
    reads[i] === "running" ||
    reads[i] === "file" ||
    PAGE_LINE_RE.test(lineText(lines[i]!)) ||
    lineText(lines[i]!).trim() === "";

  const bare = (i: number) =>
    stripLeader(lineText(lines[i]!)).replace(BULLET_OR_TIME_RE, "").trim();
  const isEntry = (i: number) => {
    const t = bare(i).replace(/[\s:]+$/, "");
    return (
      !SENTENCE_RE.test(t) &&
      (UNREAD_ENTRY_RE.test(t) ||
        SLOT_LINE_RE.test(t) ||
        HOUSEKEEPING_RE.test(t) ||
        ADJOURN_RE.test(t))
    );
  };

  // Lines that are no entries wherever they stand.
  let inFiles = false;
  for (let i = first; i < lines.length && lines[i]!.page <= lines[last]!.page + 1; i++) {
    if (ownerOf.has(i)) {
      inFiles = false;
      continue;
    }
    const l = lines[i]!;
    const text = lineText(l);
    const above = i > 0 && lines[i - 1]!.page === l.page ? lines[i - 1]! : null;
    if (DOCUMENTS_RE.test(text)) inFiles = true;
    // A file's name run over two lines under "Documents:".
    const nextFile = lines
      .slice(i + 1, i + 3)
      .some((n, k) => !ownerOf.has(i + 1 + k) && FILE_LINE_RE.test(lineText(n)));
    if (inFiles && (DOCUMENTS_RE.test(text) || FILE_LINE_RE.test(text))) known.add(i);
    // What reads as an entry is one, wherever it stands: nothing below may set it aside.
    else if (isEntryLine(i)) continue;
    else if (inFiles && nextFile) known.add(i);
    // A link, and the rest of one.
    else if (/^https?:\/\/\S+$|^www\.\S+$/i.test(text)) known.add(i);
    else if (
      text.length < 300 &&
      /^\S+[/-]\S+$/.test(text) &&
      above &&
      /https?:\/\/\S+$/.test(lineText(above))
    )
      known.add(i);
    else if (/^yes\s+no$/i.test(text)) known.add(i);
    // The head of a later page: the body, the date or "Page Two", as page 1 has them.
    else if (l.page > lines[first]!.page && laterHead(i)) known.add(i);
    // A paragraph's later line can look like a heading ("Residential (R-2) zoning district ...").
    else if (
      reads[i] === "loose-heading" &&
      above &&
      /[a-z]{2}/.test(text) &&
      reads[i - 1] === "text" &&
      Math.abs(above.parts[0]!.x - l.parts[0]!.x) <= 3 &&
      above.y - l.y <= l.h * 1.6 &&
      lineRight(above) >= p.right(l.page) - 90
    ) {
      known.add(i);
    }
  }
  function laterHead(i: number): boolean {
    const l = lines[i]!;
    let n = 0;
    for (let j = i - 1; j >= 0 && lines[j]!.page === l.page; j--) {
      if (ownerOf.has(j) || ++n > 3) return false;
    }
    const text = lineText(l).trim();
    const fold = (t: string) =>
      t
        .replace(/[^A-Za-z0-9]+/g, " ")
        .trim()
        .toLowerCase();
    const has = (t: string) => t.length > 5 && page1.some((o) => fold(o).includes(t));
    return (
      has(fold(text)) ||
      /^page\s+(?:\d+|two|three|four|five)$/i.test(text) ||
      (/\bagenda\b/i.test(text) &&
        /\b(?:20\d\d|page \d+|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b/i.test(text) &&
        !/\bapprov|\b(?:discuss|review|consider|adopt)/i.test(text))
    );
  }

  /** Whole on its line: it had room to go on and does not end mid-phrase, and stands alone. */
  const whole = (i: number) => {
    const l = lines[i]!;
    const t = bare(i);
    const wide = Math.max(30, 2.5 * l.h);
    return (
      lineRight(l) < p.right(l.page) - 60 &&
      !OPEN_END_RE.test(t.replace(/\s*:$/, "")) &&
      !unclosed(t) &&
      l.parts.every((b, j) => j === 0 || b.x - (l.parts[j - 1]!.x + l.parts[j - 1]!.w) <= wide)
    );
  };

  /** The next line with text that is no running line, or -1. */
  const next = (i: number) => {
    let j = i + 1;
    while (j < lines.length && (skipped(j) || known.has(j))) j++;
    return j < lines.length ? j : -1;
  };

  // Numbered group names with nothing numbered under them: nothing printed, or bullets.
  const bulletLines = new Set<number>();
  for (const it of items) {
    if (it.children > 0 || !p.heading(it) || NONE_RE.test(p.titleOf(it))) continue;
    const from = it.at[it.at.length - 1]!;
    const under: number[] = [];
    for (let j = next(from); j >= 0 && !ownerOf.has(j) && !isEntryLine(j); j = next(j))
      under.push(j);
    if (it === end) {
      // After the last item the page's notices follow: only a list set right under it is its own.
      if (under.length > 0) continue;
    }
    if (under.length === 0 || (under.length === 1 && NOTHING_RE.test(bare(under[0]!)))) {
      // An entry set in under it is its list, not the next entry.
      const n = next(from);
      if (under.length === 0 && n >= 0 && !ownerOf.has(n) && setIn(n, it)) continue;
      if (under.length === 0) bareSlots.add(it);
      else filled.add(it);
      for (const j of under) bulletLines.add(j);
      continue;
    }
    const got: { at: number; parts: string[]; x: number; textX: number; last: number }[] = [];
    let ok = true;
    for (const j of under) {
      const l = lines[j]!;
      const text = lineText(l);
      const open = got[got.length - 1];
      if (BULLET_RE.test(text)) {
        const t = text.replace(BULLET_RE, "").trim();
        // A note ("Three minute limit") or a fact ("Applicant: ..."), not an entry.
        if (
          (SENTENCE_RE.test(t) && !/\?$/.test(t)) ||
          /\blimit|^[A-Z][\w ]{2,25}:\s|^(?:open|close|staff report)\b/i.test(t)
        )
          ok = false;
        // One level of bullets: a list under a bullet is not placed.
        if (open && Math.abs(open.x - l.parts[0]!.x) > 3) ok = false;
        const second = l.parts.length > 1 && BULLET_RE.test(`${l.parts[0]!.s.trim()} `);
        got.push({
          at: j,
          parts: [t],
          x: l.parts[0]!.x,
          textX: second ? l.parts[1]!.x : l.parts[0]!.x + l.h,
          last: j,
        });
        continue;
      }
      const above = open ? lines[open.last]! : null;
      const wraps =
        open !== undefined &&
        above !== null &&
        above.page === l.page &&
        above.y - l.y <= l.h * 1.7 &&
        l.parts[0]!.x > open.x + 3 &&
        l.parts[0]!.x <= open.textX + 10 &&
        noRoomFor(lineRight(above), l, text, p.right(l.page));
      if (!wraps) ok = false;
      else {
        open.parts.push(text);
        open.last = j;
      }
    }
    // An entry right after the bullets may be the last one's second line.
    const after = next(under[under.length - 1]!);
    if (after >= 0 && !ownerOf.has(after)) ok = false;
    if (!ok || got.length === 0) continue;
    filled.add(it);
    for (const j of under) bulletLines.add(j);
    for (const g of got) {
      const t = g.parts.join(" ").replace(/\s+/g, " ").trim();
      if (NOTHING_RE.test(t)) continue;
      entries.push({ at: g.at, title: t, section: sectionName(p.titleOf(it)) || null });
    }
  }
  function isEntryLine(j: number): boolean {
    return !BULLET_RE.test(lineText(lines[j]!)) && isEntry(j);
  }

  // From the first entry before the list to the one that ends the agenda.
  let from = first;
  for (let i = first - 1; i >= 0 && lines[i]!.page === lines[first]!.page; i--) {
    if (isEntry(i)) from = i;
  }
  // The line right above the first entry, set as it is, may be an entry we do not know.
  let headless = false;
  if (from < first && from > 0) {
    const [above, l] = [lines[from - 1]!, lines[from]!];
    headless =
      above.page === l.page &&
      Math.abs(above.parts[0]!.x - l.parts[0]!.x) <= 3 &&
      !known.has(from - 1) &&
      !DOCUMENT_WORD_RE.test(bare(from - 1)) &&
      !/\d{4}|\d:\d\d|:$/.test(lineText(above)) &&
      !/[.!)]$/.test(lineText(above));
  }
  let to = last;
  if (!ADJOURN_RE.test(p.titleOf(end))) {
    for (let i = last + 1; i < lines.length && lines[i]!.page <= lines[last]!.page + 1; i++) {
      if (!isEntryLine(i)) continue;
      const adjourns = ADJOURN_RE.test(bare(i));
      // "STAFF REPORT" at the top of a later page is as likely a document bound behind the agenda;
      // it counts only when the agenda is seen to go on, to its adjournment.
      const report = lines[i]!.page > lines[last]!.page && SLOT_LINE_RE.test(bare(i));
      if (adjourns || !report) to = i;
      if (adjourns) break;
    }
  }
  // What stands under a comment period and is no entry: the paragraph that says how to comment.
  const aside = new Set<number>();
  for (let i = from; i <= to; i++) {
    if (ownerOf.has(i) || !isEntryLine(i) || !COMMENT_SLOT_RE.test(bare(i))) continue;
    let full = false;
    for (let j = next(i); j >= 0 && j <= to; j = next(j)) {
      const l = lines[j]!;
      const text = lineText(l).trim();
      if (ownerOf.has(j) || isEntryLine(j) || BULLET_RE.test(text) || lines[i]!.page !== l.page) {
        break;
      }
      // It starts as a sentence about speaking; a later line goes on in lower case.
      const starts = HOW_TO_COMMENT_RE.test(text) && SENTENCE_RE.test(text) && text.length > 40;
      const above = lines[j - 1]!;
      if (!starts && !(full && above.y - l.y <= l.h * 1.8 && /^[a-z(]/.test(text))) break;
      full = lineRight(l) >= p.right(l.page) - 90;
      aside.add(j);
    }
  }
  /** Line i is set in under a numbered entry, about where its title or its list would stand. */
  function setIn(i: number, it: OpenItem): boolean {
    const x = lines[i]!.parts[0]!.x;
    return x >= it.markerX + 8 && x <= it.markerX + 60;
  }
  // Where an entry stands: null at the edge of the numbered list, the group's name when it is set in
  // right under one ("G. Reports to the Select Board"), undefined anywhere else. A label on the
  // right ("Staff Report") or a line under an act is no entry we can place.
  const edge = Math.min(...items.filter((it) => !it.parent).map((it) => it.markerX));
  const over = (i: number): string | null | undefined => {
    if (i < first) return null;
    let j = i - 1;
    while (j > first && !ownerOf.has(j)) j--;
    const it = ownerOf.get(j)!;
    const t = p.titleOf(it);
    const bareGroup = it.children === 0 && (p.heading(it) || /^reports\b|\breports$/i.test(t));
    const opens = HOUSEKEEPING_RE.test(t) && HOUSEKEEPING_RE.test(bare(i));
    if (setIn(i, it) && lines[j]!.page === lines[i]!.page && (bareGroup || opens)) {
      return sectionName(t) || null;
    }
    if (Math.abs(lines[i]!.parts[0]!.x - edge) > 3) return undefined;
    // At the edge right under a bare group name: one of its entries, or the next one?
    const own = HOUSEKEEPING_RE.test(bare(i)) || COMMENT_SLOT_RE.test(bare(i));
    return bareGroup && !own && !GROUP_NAME_RE.test(bare(i)) ? undefined : null;
  };
  let clean = !headless;
  let unplaced = false;
  const plain: UnnumberedEntry[] = [];
  const plainLines: number[] = [];
  for (let i = from; i <= to; i++) {
    if (ownerOf.has(i) || skipped(i) || known.has(i) || bulletLines.has(i) || aside.has(i))
      continue;
    const inside = i > first && i < last;
    if (!isEntryLine(i)) {
      // A heading over numbered items is their section; text between the items is judged by the
      // doubts; before and after them, anything else may be an entry we do not know.
      const heads = ownerOf.get(next(i));
      if (reads[i] === "heading" && heads && heads.at[0] === next(i)) continue;
      // A heading at the outline's edge over no item: what it names or lists was not read.
      if (inside && reads[i] === "heading") unplaced = true;
      if (!inside && !memberLine(bare(i)) && !NOTHING_RE.test(bare(i))) clean = false;
      continue;
    }
    const n = next(i);
    const below = n < 0 ? undefined : ownerOf.get(n);
    const t = bare(i).replace(/[\s:\-\u2013\u2014]+$/, "");
    const slot = HOUSEKEEPING_RE.test(t) || COMMENT_SLOT_RE.test(t) || ADJOURN_RE.test(t);
    const group = !slot && (GROUP_NAME_RE.test(t) || headingTitle(t) || looksLikeItemGroup(t));
    // A heading over numbered items.
    if (reads[i] === "heading" && below && below.at[0] === n && !below.parent) {
      if (below.sectionLine === sectionName(bare(i)) && !slot) continue;
    }
    const nothing = n >= 0 && NOTHING_RE.test(bare(n));
    if (!whole(i)) {
      clean = false;
      continue;
    }
    if (group && below && reads[i] !== "heading") clean = false;
    // Text under an entry may be the rest of it, its list, or an entry we do not know. Only an
    // adjournment may have anything after it.
    let m = n;
    while (m >= 0 && aside.has(m)) m = next(m);
    if (!ADJOURN_RE.test(t) && m >= 0 && !ownerOf.has(m) && !nothing && !isEntryLine(m)) {
      clean = false;
    }
    const section = ADJOURN_RE.test(t) ? null : over(i);
    if (section === undefined) clean = false;
    // Over numbered items it may be their heading; and what the outline took for a heading of
    // later items is not an entry too.
    if (!slot && !section && m >= 0 && ownerOf.has(m)) clean = false;
    // At the edge between two items of one section: does the section go on after it?
    if (i > first && section === null && !ADJOURN_RE.test(t)) {
      const after = items.find((it) => !it.parent && it.at[0]! > i);
      if (after?.sectionLine) clean = false;
    }
    const name = sectionName(bare(i));
    if (!HOUSEKEEPING_RE.test(t) && name && items.some((it) => it.sectionLine === name)) {
      clean = false;
    }
    plainLines.push(i);
    if (nothing) {
      plainLines.push(n);
      continue;
    }
    if (NONE_RE.test(t) || NOTHING_RE.test(t) || /^agenda(?: items?)?$/i.test(t)) continue;
    plain.push({ at: i, title: t, section: section ?? null });
  }
  if (clean) {
    entries.push(...plain);
    for (const i of plainLines) known.add(i);
    for (const i of aside) known.add(i);
  }
  for (const i of bulletLines) known.add(i);
  entries.sort((a, b) => a.at - b.at);
  return { entries, lines: known, bareSlots, filled, unplaced: unplaced || !clean };
}

/**
 * Whether entries stand before the first item or after the last one that were not read. An
 * unnumbered call to order, roll call or pledge before the list, or an "Adjourn" right after it, is
 * no loss; "PUBLIC COMMENT:", a timed line or a second numbered list is.
 */
function unreadAround(
  lines: readonly PdfLine[],
  first: number,
  last: number,
  left: number,
  adjourned: boolean,
  /** Lines read already, as unnumbered entries. */
  known: ReadonlySet<number>,
): boolean {
  const bare = (l: PdfLine) =>
    lineText(l)
      .replace(BULLET_OR_TIME_RE, "")
      .replace(/[\s:]+$/, "");
  // Entries with a time each; one read and one not is a list only partly read.
  let timed = 0;
  let timedUnread = 0;
  for (let i = 0; i < first; i++) {
    const l = lines[i]!;
    const t = bare(l);
    if (/^\d{1,2}:\d{2}\s*(?:[ap]\.?\s?m\.?)?\s+[A-Z]/i.test(lineText(l)) && /[a-z]{3}/i.test(t)) {
      timed++;
      if (!known.has(i)) timedUnread++;
    }
    if (known.has(i)) continue;
    if (UNREAD_ENTRY_RE.test(t) || ADJOURN_RE.test(t)) return true;
  }
  if (timed > 1 && timedUnread > 0) return true;
  if (adjourned || [...known].some((i) => i > last && ADJOURN_RE.test(bare(lines[i]!)))) {
    return false;
  }
  const page = lines[last]!.page;
  // Right under the last item and at the outline's edge: an entry without its number.
  const next = lines[last + 1];
  if (
    !known.has(last + 1) &&
    next?.page === page &&
    Math.abs(next.parts[0]!.x - left) <= 3 &&
    lines[last]!.y - next.y <= next.h * 2.6 &&
    !ADJOURN_RE.test(bare(next))
  ) {
    return true;
  }
  // The agenda has no end yet and its next page has no text (a scan).
  if (last + 1 < lines.length && lines.slice(last + 1).every((l) => l.page > page + 1)) return true;
  let after = 0;
  for (let i = last + 1; i < lines.length && lines[i]!.page <= page + 1; i++) {
    if (known.has(i)) continue;
    const text = lineText(lines[i]!);
    const t = bare(lines[i]!);
    if (t === "" || PAGE_LINE_RE.test(t)) continue;
    after++;
    if (ADJOURN_RE.test(t)) return after > 3;
    if (UNREAD_ENTRY_RE.test(t)) return true;
    const mk = parseMarker(text);
    if (mk && /[A-Za-z]{3}/.test(mk.rest)) return true;
  }
  return false;
}

/** Whether a title opens a bracket it never closes: its next line was not read. */
function unclosed(t: string): boolean {
  return (t.match(/\(/g)?.length ?? 0) > (t.match(/\)/g)?.length ?? 0);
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
  let parsed: ParsedAgendaPdf;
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
  // A layout this reader gets wrong is refused whole, not guessed.
  if (parsed.doubts.length > 0) {
    return {
      ...base,
      items: [],
      dropped: parsed.dropped,
      error: `layout not read: ${parsed.doubts.join(", ")}`,
    };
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
