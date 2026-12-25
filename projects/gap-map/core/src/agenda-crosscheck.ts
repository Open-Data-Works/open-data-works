// CivicClerk agenda cross-check (lane B, agenda items; Desk task odw-agenda-items-civicclerk-crosscheck).
// A CivicClerk meeting's item tree is what its clerk built in the platform, and it does not always
// match the agenda the clerk published: Palm Beach's tree numbered an item 24 where the PDF printed
// 10, San Juan Co WA's tree was an unedited template ("APPROVAL OF MINUTES: MONTH DD, YYYY"). So
// each CivicClerk meeting's live items are read against the text of its published agenda PDF
// (meetings.agenda_url), and every published item says what came of it (agendaCheckSql). A template
// tree is not published (agendaItemPublishableSql).
//
// The PDF is fetched politely by scripts/agenda-crosscheck.mjs (through scripts/check-fetch.mjs,
// robots first), its text taken out with pdftotext there (a Worker cannot), and both are posted to
// POST /admin/agenda-items/crosscheck: the PDF is stored raw in R2 + source_snapshots (source
// `agenda_pdf_civicclerk`) before anything is judged, and the verdict is a flow_runs row (flow
// `agenda_crosscheck`, subject `meeting:<id>`) that names the tree it judged (treeKey). No new
// table: a verdict for an older tree does not count. Nothing here publishes anything.
import { storeUploadedSnapshot } from "./directory.js";
import { recordFlowRun } from "./flow-runs.js";
import { sameAgendaPdfSql } from "./website-move-log.js";
import {
  AGENDA_ITEMS_FLOW,
  PLATFORM_TOKEN_RE,
  civicClerkOutlineNumbers,
  civicClerkTreeText,
  stripPlatformTokens,
} from "./agenda-items.js";

export const AGENDA_CROSSCHECK_FLOW = "agenda_crosscheck";
/**
 * What a read of the PDF concludes. Items are labelled from it (AGENDA_CHECKS).
 * `template`: the tree is the tenant's unedited agenda template (isTemplateTree), never publishable
 * and counted apart from the mismatches a parser or matcher could fix.
 */
export const AGENDA_CROSSCHECK_VERDICTS = ["match", "mismatch", "template", "unreadable"] as const;
export type AgendaCrosscheckVerdict = (typeof AGENDA_CROSSCHECK_VERDICTS)[number];
/** Every flow_runs status this flow writes: the verdicts plus a fetch the script could not make. */
export const AGENDA_CROSSCHECK_STATUSES = [...AGENDA_CROSSCHECK_VERDICTS, "fetch_failed"] as const;
export const AGENDA_CROSSCHECK_SOURCE = "agenda_pdf_civicclerk";
/** Largest agenda PDF stored and judged (a whole packet larger than this is not an agenda). */
export const MAX_CROSSCHECK_PDF_BYTES = 8_000_000;
/** Most extracted text accepted with it. */
export const MAX_CROSSCHECK_TEXT_CHARS = 2_000_000;
/** Below this much normalised text the PDF is a scan or an empty shell: `unreadable`. */
export const MIN_READABLE_CHARS = 200;
/** Words of an item's title that must appear in the PDF (the whole title when shorter). */
export const TITLE_PREFIX_WORDS = 10;
/** A failed fetch is retried after this many days (pending listing). */
export const CROSSCHECK_RETRY_DAYS = 7;
export const MAX_CROSSCHECK_PAGE = 500;
const MAX_LISTED = 10;
/**
 * Most items not found that a verdict names: all of them for nearly every agenda, so each item can be
 * told apart from the meeting. Over it only `missingCount` is whole.
 */
export const MAX_MISSING_LISTED = 500;

export class CrosscheckInputError extends Error {}

/** Lowercase letters and digits, every other run of characters one space; accents dropped. */
export function normalizeAgendaText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * "4.1" → ["4", "1"]; "(a)" → ["a"]; "IV." → ["iv"]; "1a" and "1.a" → ["1", "a"] (Brookline MA
 * prints "4a" where the tree says 4.a): digits and letters run together are two parts.
 */
function numberParts(n: string): string[] {
  return normalizeAgendaText(n.replace(/(\d)(?=[A-Za-z])|([A-Za-z])(?=\d)/g, "$1$2 "))
    .split(" ")
    .filter(Boolean);
}

export interface CrosscheckItem {
  itemNumber: string | null;
  title: string;
  /** The heading the item sits under: a PDF may print it with no number over the item's own. */
  section?: string | null;
}

export interface CrosscheckMiss {
  itemNumber: string | null;
  title: string;
  /** title: the title is not in the PDF; number: it is, but not after the item's number. */
  reason: "title" | "number";
}

export interface CrosscheckResult {
  verdict: AgendaCrosscheckVerdict;
  items: number;
  found: number;
  missing: CrosscheckMiss[];
  /** Numbered lines of the PDF ("3.", "6.12)") the tree has no item or section for. */
  pdfNumbersNotInTree: string[];
}

/** Title words the item's number must be printed right before. */
const NUMBER_LEAD_WORDS = 5;

/** One part of a printed number: digits (with letters run on: "4a"), letters, a roman numeral. */
const PART = "(?:\\d{1,3}[A-Za-z]?|[A-Za-z]{1,2}|[ivxlcdmIVXLCDM]{1,8})";
const LINE_NUMBER_RE = new RegExp(`^\\s*(\\(?)(${PART}(?:\\.${PART}){0,3})([.)]?)(\\s+)(\\S.*)$`);

/**
 * A PDF line's printed number and the rest of the line ("   4.    Resolution ..." → "4"; "(1)
 * Call To Order" → "1"; "4.a Approve" → "4 a"; "4a. First Reading" → "4 a"), or null. A number of
 * letters alone must be followed by "." or ")" ("A.", "IV."), or by a gap of three spaces or more
 * ("a    Lourdes Catholic School"), so a line's first word ("To consider", "Warren County") is not
 * taken for one.
 */
function lineNumber(line: string): { num: string; rest: string } | null {
  const m = LINE_NUMBER_RE.exec(line);
  if (!m) return null;
  const [, open, num, close, gap, rest] = m as unknown as string[];
  if (open && close !== ")") return null;
  if (!close && /^[A-Za-z]+$/.test(num!) && gap!.length < 3) return null;
  return { num: numberParts(num!).join(" "), rest: rest! };
}

/**
 * The numbered starts of a line: its own start, and each column after a gap of three spaces or
 * more (Burlington VT's packet prints "Subject        2.1. Adopt Minutes").
 */
function numberedStarts(lines: string[], i: number): { num: string; rest: string }[] {
  const line = lines[i]!;
  const out: { num: string; rest: string }[] = [];
  const first = lineNumber(line) ?? afterCitation(lines, i);
  if (first) out.push(first);
  for (const m of line.matchAll(/\S\s{3,}(?=\S)/g)) {
    const col = lineNumber(line.slice(m.index + m[0].length));
    if (col) out.push(col);
  }
  return out;
}

/**
 * A line that opens with the tail of the sentence above it, one token holding a digit and closed
 * by ".", then an outline number and its title (Erath Co TX: "... PER GOVERNMENT CODE CHAPTER" /
 * "551.0411. 1. Pledge of Allegiance."). Group 1 is the line's indent, group 2 the token.
 */
const CITATION_LEAD_RE = /^(\s*)(\S*\d\S*\.)\s+(?=\(?[\dA-Za-z]{1,3}[.)]\s)/;

/**
 * The number printed after a wrapped citation at the start of line `i` (CITATION_LEAD_RE), read
 * as a numbered line's, or null. The line above must be printed text on the same page, as a
 * sentence wraps; a word ("Item. 1.") or several ("Chapter 551.0411. 1.") before the number are
 * not a citation's tail.
 */
function afterCitation(lines: string[], i: number): { num: string; rest: string } | null {
  const line = lines[i]!;
  if (i === 0 || line.includes("\f") || lines[i - 1]!.trim() === "") return null;
  const m = CITATION_LEAD_RE.exec(line);
  if (!m) return null;
  return lineNumber(m[1]! + line.slice(m[0].length));
}

/**
 * A committee's abbreviation printed before a number that restarts in each committee's section
 * (Brecksville OH: "B&G 1.", "FIN 1.", "LEG 1."): one capitalised token of up to six letters or
 * "&", then a digit number closed by "." or ")" ("JUNE 10 2026" and "ROOM 201" are not). The
 * number and title are read as a numbered line's.
 */
const ABBREVIATED_NUMBER_RE = /^(\s*)([A-Z][A-Z&]{0,5})\s+(?=\d{1,3}[.)]\s)/;

interface AbbreviatedLine {
  prefix: string;
  num: string;
  rest: string;
}

/**
 * The PDF's abbreviated numbered lines by line index, when it prints two or more (a numbering
 * scheme, not one capitalised word before a number: "NOTE 3. ..."). Each must be one of
 * the tree's items (crosscheckAgenda claims them as items are found), or it is a line the tree
 * lacks.
 */
function abbreviatedLines(lines: string[]): Map<number, AbbreviatedLine> {
  const found = new Map<number, AbbreviatedLine>();
  for (const [i, line] of lines.entries()) {
    if (lineNumber(line)) continue;
    const m = ABBREVIATED_NUMBER_RE.exec(line);
    if (!m) continue;
    const own = lineNumber(m[1]! + line.slice(m[0].length));
    if (!own || !/^\d/.test(own.num)) continue;
    found.set(i, { prefix: m[2]!, num: own.num, rest: own.rest });
  }
  return found.size >= 2 ? found : new Map<number, AbbreviatedLine>();
}

/** A line that prints only a number closed by "." or ")" ("      1.", "(2)"). */
const BARE_NUMBER_RE = new RegExp(`^\\s*(\\(?)(${PART}(?:\\.${PART}){0,3})([.)])\\s*$`);

/**
 * A line that prints only digits with one lowercase letter run on and nothing to close them
 * ("    1e", Clallam Co WA): a list number. Digits alone ("12") are a page number, and "4A" an
 * exhibit or room label, never one.
 */
const BARE_RUN_ON_RE = /^\s*(\d{1,2}[a-z])\s*$/;

/** The number of a line that prints only a number, as normalised parts, or null. */
function bareNumber(line: string): { num: string } | null {
  const runOn = BARE_RUN_ON_RE.exec(line);
  if (runOn) return { num: numberParts(runOn[1]!).join(" ") };
  const m = BARE_NUMBER_RE.exec(line);
  if (!m || (m[1] && m[3] !== ")")) return null;
  return { num: numberParts(m[2]!).join(" ") };
}

/**
 * A number printed alone on line `i` with its title on the next line, one blank line allowed
 * between (Hamden CT: "      1." over "MAYOR ADAM SENDROFF'S PRESENTATION ..."). The title line may
 * open with its own list's first number ("1. May 13th, 2026": a minutes row named as a one-entry
 * list), never with another number: "1." over "2. Budget hearing" is not the budget hearing's.
 * `at` is the title line.
 */
function bareNumberStart(
  lines: string[],
  i: number,
): { num: string; rest: string; at: number } | null {
  const bare = bareNumber(lines[i]!);
  if (!bare) return null;
  let at = i + 1;
  if (at < lines.length && lines[at]!.trim() === "") at++;
  if (at >= lines.length || lines[at]!.trim() === "" || bareNumber(lines[at]!)) return null;
  const own = lineNumber(lines[at]!);
  if (own && !["1", "a", "i"].includes(own.num)) return null;
  // A list that goes on ("a." then "b.") is the item's children, not its one-entry title: look
  // for the list's next entry, whatever its indent, until the item's own next sibling or another
  // number printed alone.
  if (own) {
    const next = { "1": "2", a: "b", i: "ii" }[own.num as "1" | "a" | "i"];
    const bareParts = bare.num.split(" ");
    const following = nextNumber(bareParts[bareParts.length - 1]!);
    for (let k = at + 1; k < lines.length; k++) {
      if (bareNumber(lines[k]!)) break;
      const n = lineNumber(lines[k]!)?.num;
      if (n === next) return null;
      if (n !== undefined && following !== null && n.split(" ").pop() === following) break;
    }
  }
  return { num: bare.num, rest: own ? own.rest : lines[at]!.trim(), at };
}

/**
 * "d" for digits, "r" for roman numerals of two letters or more ("VII"), "a" for other letters:
 * what siblings share. "VII." over "E." is a parent, not a sibling (Jo Daviess Co IL).
 */
const partKind = (p: string) =>
  /^\d+$/.test(p) ? "d" : /^[ivxlcdm]{2,}$/.test(p) && !DOUBLED_LETTER_RE.test(p) ? "r" : "a";

/**
 * A lettered list's entries past "z" ("cc", "dd", "ll", "mm", "vv"): letters, though their
 * letters are roman ones. "ii" and "xx" stay roman numerals.
 */
const DOUBLED_LETTER_RE = /^(?!ii$|xx$)([a-z])\1$/;

/**
 * Whether the item is printed at the start of a line, its number right before the title's first
 * words `lead` (that line and the next four, compared without spaces: line-end hyphenation, "Co
 * nsider"). The line prints either the whole number ("4.1.") or, for a nested item, its last part
 * alone ("A." under "4.", "1." under "II.") under its parent: the nearest numbered line above that
 * is not a sibling must print the parent's number (whole or its last part). A tree's "6.2" is not
 * the PDF's "7.2", nor a "2." printed under "7.", nor a number in body prose.
 */
function printedAtLineStart(
  lines: string[],
  parts: string[],
  lead: Lead,
  section: string,
  abbreviated: Map<number, AbbreviatedLine> = new Map(),
  claimed: Set<number> = new Set(),
  otherTitle: (label: string) => boolean = () => false,
  soleChild: (parts: string[]) => boolean = () => false,
): boolean {
  const whole = parts.join(" ");
  const last = parts[parts.length - 1]!;
  const parent = parts.slice(0, -1);
  for (let i = 0; i < lines.length; i++) {
    const starts: { num: string; rest: string; at?: number; abbreviated?: boolean }[] =
      numberedStarts(lines, i);
    if (starts.length === 0) {
      const bare = bareNumberStart(lines, i);
      if (bare) starts.push(bare);
      const prefixed = abbreviated.get(i);
      // Each abbreviated line is one item's: a second item with the same title takes the next.
      if (prefixed && !claimed.has(i))
        starts.push({ num: prefixed.num, rest: prefixed.rest, abbreviated: true });
    }
    for (let s = 0; s < starts.length; s++) {
      const line = starts[s]!;
      // The line the title starts on: this one, or the next for a number printed alone.
      const at = line.at ?? i;
      const num = line.num;
      // A column start counts only for the whole number: "Subject   2.1. Adopt Minutes".
      const alone = s === 0 && parent.length > 0 && num === last;
      if (num !== whole && !alone) continue;
      // The title may wrap or break into bullets ("4. Committee Priorities / • Emergency ..."),
      // or run on beside a presenter column ("Approval of the     (Jane Doe, Clerk)" / "budget").
      // A file number may stand between the number and the title (Hyattsville MD: "4.a.
      // 2027-107 Approval of Minutes"), as may a presenter column to its right.
      const titled = (text: string) =>
        startsWithLead(
          normalizeAgendaText([text, ...lines.slice(at + 1, at + 5)].join(" ")),
          lead,
        ) || startsWithLead(leftColumn(lines, at, text), lead);
      // So may a short label set off by dashes (Ontario Co NY: "A. Kate Ott - Resolution -
      // Authorization ..."; Smithtown NY: "2. 4166 - The Award ...") or a "SUBJECT:" label, on
      // the number's line or under a department line (Oxnard CA).
      const subject = afterSubjectLabel(lines, at, line.rest);
      if (
        !titled(line.rest) &&
        !titled(line.rest.replace(FILE_NUMBER_RE, "")) &&
        !titled(line.rest.replace(LEAD_TIME_RE, "")) &&
        !afterDashLabels(line.rest, otherTitle).some(titled) &&
        (subject === null || !titled(subject))
      )
        continue;
      if (num === whole || underParent(lines, i, last, parent, section, soleChild(parent))) {
        // Only the abbreviated start claims its line: a column start on it does not.
        if (line.abbreviated) claimed.add(i);
        return true;
      }
    }
  }
  return soleChild(parts) && printedUnnumbered(lines, parent, lead);
}

/**
 * Whether a row that is its parent's only child is printed with no number of its own, its title
 * on the line right after its parent's numbered line, blank lines aside (Prescott AZ: "4.     LEGAL
 * MATTERS" over its one row, the executive-session notice, that the tree letters 4.A). With no
 * sibling the letter tells nothing the order does not; with one, the PDF left out which is which.
 * The parent's line prints its whole number, and the title's line no number at all.
 */
function printedUnnumbered(lines: string[], parent: string[], lead: Lead): boolean {
  const whole = parent.join(" ");
  for (let i = 0; i < lines.length; i++) {
    if (lineNumber(lines[i]!)?.num !== whole) continue;
    let k = i + 1;
    while (k < lines.length && lines[k]!.trim() === "") k++;
    if (k >= lines.length) continue;
    const text = lines[k]!;
    if (lineNumber(text) || bareNumber(text)) continue;
    const below = normalizeAgendaText(lines.slice(k, k + 5).join(" "));
    if (startsWithLead(below, lead) || startsWithLead(leftColumn(lines, k, text), lead))
      return true;
  }
  return false;
}

/**
 * What a dash label looks like: a name, a department, a kind of item or a file number, at most
 * DASH_LABEL_WORDS words, each capitalised or holding a digit ("Kate Ott", "Resolution",
 * "Planning", "4166", "Public Hearing"). "Approve minutes" is a title, not a label.
 */
const DASH_LABEL_WORDS = 4;
function looksLikeLabel(label: string): boolean {
  const words = label.trim().split(/\s+/).filter(Boolean);
  return (
    words.length <= DASH_LABEL_WORDS &&
    words.every((w) => /^[\p{Lu}\d&(#]/u.test(w) || /^(of|and|the|for)$/.test(w))
  );
}

/** Most words of a label printed before a title (afterSubjectLabel). */
const LABEL_WORDS = 6;
const LABEL_DASH_RE = /^(\S.*?)\s+[-\u2013\u2014]\s+/;
const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/**
 * A line's text after one, then two short labels set off by a dash: "Kate Ott - Resolution -
 * Authorization ..." → ["Resolution - Authorization ...", "Authorization ..."]. A label is at
 * shaped like one (looksLikeLabel): a sentence that runs into " - " is not one; nor is the start of another
 * item's title (`isTitle`: "1. Approve minutes - Approve the contract" is the minutes' line).
 */
function afterDashLabels(rest: string, isTitle: (label: string) => boolean): string[] {
  const out: string[] = [];
  let text = rest.trim();
  for (let k = 0; k < 2; k++) {
    const m = LABEL_DASH_RE.exec(text);
    if (!m || !looksLikeLabel(m[1]!) || isTitle(m[1]!)) break;
    text = text.slice(m[0].length);
    out.push(text);
  }
  return out;
}

/**
 * The text after a "SUBJECT:" label that opens the item (Oxnard CA: "1.   SUBJECT: Presentation
 * ..."), or follows a short department line under its number ("1.   Public Works Department" /
 * "SUBJECT: Ventura County ..."), read up to the next numbered line; null when there is none.
 */
function afterSubjectLabel(lines: string[], at: number, rest: string): string | null {
  const parts = [rest.trim()];
  for (let k = at + 1; k < Math.min(lines.length, at + 3); k++) {
    // The item's own lines only: no other number (printed alone too), blank line or page break.
    const l = lines[k]!;
    if (lineNumber(l) || bareNumber(l) || l.trim() === "" || l.includes("\f")) break;
    parts.push(l.trim());
  }
  const joined = parts.join(" ");
  const m = /^(.{0,60}?)\s*\bsubject:\s*/i.exec(joined);
  if (!m || wordCount(m[1]!) > LABEL_WORDS) return null;
  return joined.slice(m[0].length);
}

/**
 * Whether a dash label opens with another item's title (its first three words, compared without
 * spaces): then it is that item's text, not a label. A one-word label ("Administration -
 * Approval - Minutes ...", Clovis CA) that only starts another title ("Approval of ...") stays one.
 */
function startsAnotherTitle(label: string, item: CrosscheckItem, items: CrosscheckItem[]): boolean {
  const own = normalizeAgendaText(label).replace(/ /g, "");
  if (!own) return false;
  return items.some((other) => {
    if (other === item) return false;
    const words = normalizeAgendaText(other.title).split(" ").filter(Boolean);
    const lead = words.slice(0, Math.min(3, words.length)).join("");
    return lead !== "" && own.startsWith(lead);
  });
}

/** A time printed before an item's title: "5:15 PM ", "10:30 a.m. " (Mitchell SD). */
const LEAD_TIME_RE = /^\d{1,2}:\d{2}\s*(?:[ap]\.?\s?m\.?)?\s+/i;

/**
 * A file number printed before an item's title: "2027-107 ", "ID 26-1234: ", "Res. 26/12 ",
 * "BOC-01-010826 " (Abington PA: letters, a hyphen, then the number).
 */
const FILE_NUMBER_RE =
  /^(?:(?:id|file|res|ord)\.?\s*#?\s*)?[A-Za-z]{0,6}-?\d[\w]*[-/][\w-/]*\d[\w]*:?\s+/i;

/**
 * Whether a line printing the item's number (whole or its last part) has the whole title prefix in
 * its title column (leftColumn), for a title a presenter column splits.
 */
function titleInColumn(lines: string[], parts: string[], compactPrefix: Lead): boolean {
  const whole = parts.join(" ");
  const last = parts[parts.length - 1]!;
  return lines.some((l, i) => {
    const line = lineNumber(l);
    if (!line || (line.num !== whole && line.num !== last)) return false;
    return (
      startsWithLead(leftColumn(lines, i, line.rest.replace(FILE_NUMBER_RE, "")), compactPrefix) ||
      startsWithLead(leftColumn(lines, i, line.rest), compactPrefix)
    );
  });
}

/**
 * A title's first words as a line start is compared: compact (spaces dropped, so a word broken
 * at a line end still starts it), or, for a title holding a platform token, a pattern over the
 * spaced text (titlePattern).
 */
type Lead = string | RegExp;

const startsWithLead = (normalized: string, lead: Lead) =>
  typeof lead === "string"
    ? normalized.replace(/ /g, "").startsWith(lead)
    : lead.test(` ${normalized} `);

/** Most words a platform token stands for: a body's name ("Board of County Commissioners"). */
export const TOKEN_MAX_WORDS = 4;

/**
 * Fewest words after a token that opens a title: "[AGENDA_OFFICIAL_BODY] Comments" read as any
 * words then "comments" would take "9. Public Comments".
 */
export const MIN_WORDS_AFTER_LEADING_TOKEN = 3;

/**
 * Whether a title's words (titleWords) are read with the token's place open: it holds a token,
 * and one that opens it is followed by MIN_WORDS_AFTER_LEADING_TOKEN words or more. Otherwise it
 * is read as its words alone, which a printed body name before them breaks (held back).
 */
function tokenPatternOk(words: (string | null)[]): boolean {
  if (!words.includes(null)) return false;
  return (
    words[0] !== null || words.filter((w) => w !== null).length >= MIN_WORDS_AFTER_LEADING_TOKEN
  );
}

/** Whether a title holds a platform token (PLATFORM_TOKEN_RE). */
const hasPlatformToken = (title: string) => title.search(PLATFORM_TOKEN_RE) >= 0;

/**
 * A title's normalised words, with null where the raw title holds a platform token
 * (PLATFORM_TOKEN_RE): "Minutes from the [AGENDA_OFFICIAL_BODY] Meeting" → ["minutes", "from",
 * "the", null, "meeting"].
 */
function titleWords(raw: string): (string | null)[] {
  const out: (string | null)[] = [];
  const pieces = raw.split(PLATFORM_TOKEN_RE);
  for (const [k, piece] of pieces.entries()) {
    if (k > 0 && out[out.length - 1] !== null) out.push(null);
    out.push(...normalizeAgendaText(piece).split(" ").filter(Boolean));
  }
  return out;
}

/**
 * The words of a title (titleWords) up to `count` real words, as a pattern over spaced normalised
 * text wrapped in spaces: each token stands for 0 to TOKEN_MAX_WORDS words. `anchored` for a line
 * start. A token after the last word kept is dropped.
 */
function titlePattern(words: (string | null)[], count: number, anchored: boolean): RegExp {
  const kept: (string | null)[] = [];
  let real = 0;
  for (const w of words) {
    if (w !== null && real === count) break;
    kept.push(w);
    if (w !== null) real++;
  }
  while (kept.length > 0 && kept[kept.length - 1] === null) kept.pop();
  const body = kept
    .map((w) => (w === null ? `(?: [\\p{L}\\p{N}]+){0,${TOKEN_MAX_WORDS}}` : ` ${escapeRe(w)}`))
    .join("");
  return new RegExp(`${anchored ? "^" : ""}${body}(?= )`, "u");
}

/**
 * The title column of a numbered line and the lines under it, with what stands right of a gap of
 * three spaces or more dropped (a presenter or department column: Rolesville NC's "3.c
 * Proclamation —     Mayor Pro Tem" / "Veterans Day"), up to the next numbered line.
 */
function leftColumn(lines: string[], at: number, rest: string): string {
  const cut = (t: string) => t.trim().split(/\s{3,}/)[0] ?? "";
  const parts = [cut(rest)];
  for (let k = at + 1; k < Math.min(lines.length, at + 5); k++) {
    if (lineNumber(lines[k]!)) break;
    parts.push(cut(lines[k]!));
  }
  return normalizeAgendaText(parts.join(" "));
}

/**
 * Whether a numbered line could be a list number: anything but a number of three digits with
 * nothing to close it and one space after ("368 LLC, owner": a wrapped line that opens with a
 * street number or a company's). "2 Bar" in an unpunctuated list is still one.
 */
function isListNumberLine(text: string): boolean {
  if (bareNumber(text)) return true;
  const m = LINE_NUMBER_RE.exec(text);
  if (m === null) return false;
  return !(/^\d{3}$/.test(m[2]!) && m[3] === "" && m[4]!.length === 1);
}

/**
 * Whether a line that opens with a number is the run-on of the sentence above it, not an outline
 * line: West Bloomfield MI's "a) Approval of Adoption of the Ordinance ... to Amend Chapter" /
 * "26 of the Charter Township ..." (tasks/odw-agenda-lettered-lines). The number is one to three
 * digits with nothing around it ("26", not "26." or "(26)"), one space after it, then a lowercase
 * word; the line right above it is on the same page and stops mid-sentence (a letter, digit,
 * comma, hyphen or open parenthesis), and it starts left of that line, as a wrap goes back under its
 * parent's text. "26 Main Street ...", a line under a full stop, a line at the same column as the
 * line above, or the next number after the nearest numbered line at its own column stays a number
 * (an unpunctuated outline: "1 call to order" / "2 new business").
 */
function opensRunOn(lines: string[], k: number): boolean {
  const text = lines[k]!;
  if (k === 0 || text.includes("\f")) return false;
  const m = /^\s*(\d{1,3}) (\p{Ll})/u.exec(text);
  if (!m) return false;
  const above = lines[k - 1]!.replace(/\f/g, "").trimEnd();
  if (above.trim() === "" || !/[\p{L}\p{N},\-(]$/u.test(above)) return false;
  // A wrap goes back left of the line it continues (under its parent's text); an outline line
  // printed at the same column as the line above is a line of its own ("1 call to order" /
  // "2 new business").
  const indent = (l: string) => /^\s*/.exec(l.replace(/\f/g, ""))![0].length;
  const mine = indent(text);
  if (mine >= indent(above)) return false;
  // Nor the next number of the nearest numbered line at its own column ("2 new business" ...
  // "    a) ..." / "3 adjournment").
  for (let j = k - 1; j >= 0; j--) {
    const l = lines[j]!;
    if (Math.abs(indent(l) - mine) > 1) continue;
    const n = lineNumber(l) ?? bareNumber(l);
    if (!n) continue;
    return nextNumber(n.num) !== m[1];
  }
  return true;
}

/**
 * Whether the item's last part is a roman numeral under a letter ("A." over "i.", "ii.",
 * Greenwood Village CO): then "i", "v" and "x" printed alone are roman siblings, and the letter
 * beside them is the parent. A lone "i" counts only under a parent other than "h" (a ninth letter).
 */
function romanUnderLetter(last: string, parent: string[]): boolean {
  const up = parent[parent.length - 1];
  if (up === undefined || !/^[a-z]$/.test(up) || !/^[ivxlcdm]+$/.test(last)) return false;
  return last.length >= 2 || (last === "i" && up !== "h");
}

const ROMAN_NUMERALS = [
  "",
  ..."i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi xvii xviii xix xx".split(" "),
];

/** Whether a numbered line's first letter is a capital ("upper"), a small letter, or neither. */
function letterCase(line: string): "upper" | "lower" | null {
  const c = /\p{L}/u.exec(line)?.[0];
  if (c === undefined) return null;
  return c === c.toUpperCase() ? "upper" : "lower";
}

/** "iv" → "iii", "ii" → "i"; null for "i" and anything past "xx". */
function previousRoman(n: string): string | null {
  const k = ROMAN_NUMERALS.indexOf(n);
  return k > 1 ? ROMAN_NUMERALS[k - 1]! : null;
}

/**
 * The item's parent line, found upward from line `at`: the nearest numbered line indented less
 * (pdftotext -layout keeps the agenda's indentation); in a flat layout, the nearest numbered line
 * of the other kind (letters vs digits), siblings skipped. It must print the parent's number,
 * whole or its last part. Anything else (no such line, a flat run of one kind) is not under it.
 * Lines indented more than the item (a sibling's children, a wrapped line) are passed over. The
 * siblings just before the item ("w)" then "v)", "u)") may drift left of it (a page break,
 * Tahlequah OK; a column shift, Prescott AZ) as long as they run unbroken back to the parent.
 */
function underParent(
  lines: string[],
  at: number,
  last: string,
  parent: string[],
  section: string,
  parentIsSole = false,
): boolean {
  const indent = (l: string) => /^\s*/.exec(l.replace(/\f/g, ""))![0].length;
  const mine = indent(lines[at]!);
  const roman = romanUnderLetter(last, parent);
  // The sibling next in line is a sibling whatever its letters look like ("hh)" above "ii)" in a
  // doubled-letter list, "i." above "ii."). Otherwise, in a roman list, only numerals of two
  // letters or more are roman: "C." beside "ii." is a letter parent, not a sibling.
  const lastKind = roman ? "r" : partKind(last);
  const kind = (p: string) =>
    p === last || p === expect ? lastKind : roman && /^[ivxlcdm]{2,}$/.test(p) ? "r" : partKind(p);
  const before = (n: string | null) => (roman && n !== null ? previousRoman(n) : previousNumber(n));
  // The sibling a line may be: the one just before this item, then the one before that, ...
  // ("e." then "d.", "c."). A smaller number that is not next in line ("7." over "12.") is a
  // parent-level line, never passed over.
  let expect = before(last);
  const isParent = (num: string) => num === parent.join(" ") || num === parent[parent.length - 1];
  const isGrandparent = (num: string) =>
    num === parent.slice(0, -1).join(" ") || num === parent[parent.length - 2];
  let flat: string | null = null;
  // Only the nearest less indented unnumbered line may name the section.
  let sectionOpen = section !== "";
  // The siblings run unbroken back to the list's first number ("3." over "2." over "1."): then
  // the section's name may be printed at the list's own indent above it (Shady Shores TX prints
  // "CONSENT AGENDA" flush left over its flush-left "1.", "2.").
  let chainDone = before(last) === null;
  // Only prose may stand between that line and the list: another heading ends the search.
  let flushOpen = true;
  // A sibling at the item's own indent that is not next in line: the chain back to the parent
  // is broken, so a less indented sibling above is their section, not the item's sibling.
  let seenOwnSibling = false;
  for (let k = at - 1; k >= 0; k--) {
    const text = lines[k]!;
    // A number printed alone on its line is a numbered line too (Hamden's bare "2." over its
    // list's own "1. June 10th").
    const line = opensRunOn(lines, k) ? null : (lineNumber(text) ?? bareNumber(text));
    if (!line) {
      if (
        flushOpen &&
        chainDone &&
        flat === null &&
        !seenOwnSibling &&
        section !== "" &&
        text.trim() !== "" &&
        indent(text) <= mine + 1
      ) {
        if (isSectionLine(text, section)) return true;
        if (!isProseLine(text)) flushOpen = false;
      }
      // A section printed with no number over its items (Delta Co CO: "COUNTY CLERK - TERI
      // STEPHENSON" over "1.", "2." where the tree letters it E): the line must be that section's
      // name, the nearest less indented line above, with no other heading number passed.
      if (sectionOpen && text.trim() !== "" && indent(text) < mine) {
        if (flat === null && isSectionLine(text, section)) return true;
        sectionOpen = false;
      }
      continue;
    }
    const num = line.num;
    // "I." in an uppercase letter list is a letter, not the "i." before a lowercase "ii.".
    const caseClash = roman && num.length === 1 && letterCase(text) !== letterCase(lines[at]!);
    const own = !num.includes(" ") && kind(num) === kind(last) && !caseClash;
    // At least two columns less: a page break can shift a line by one ("B." at 9, "C." at 10),
    // or a sibling be printed less indented ("d." at 6 over "e." at 9, Ascension Parish LA).
    if (indent(text) < mine - 1) {
      if (isParent(num)) return true;
      // The parent is its own parent's only row, printed with no number (printedUnnumbered:
      // Prescott's notice under "4."): its lines' letters are printed under the grandparent.
      if (parentIsSole && parent.length > 1 && isGrandparent(num)) return true;
      // The parent printed flat beside the item, under this less indented grandparent (Pinehurst
      // NC: "     A." and "     1." under "4."): the grandparent must be the parent's own.
      if (flat !== null && isParent(flat) && parent.length > 1 && isGrandparent(num)) return true;
      // A sibling printed less indented continues the chain only when no sibling at the item's
      // own indent broke it (Ascension's lone "e."; "2." above "1.", "3." is their section).
      if (num !== expect || seenOwnSibling) return false;
      expect = before(num);
      if (expect === null) chainDone = true;
      sectionOpen = false;
      continue;
    }
    // More than a column right of the item: a sibling's child or a wrapped line (Hancock Co MS's
    // "  1." under "F)" beside "G)"), neither a sibling nor a parent.
    // A parent-level number stays one wherever it is printed: the parent itself, or the parent's
    // next sibling ("    4." between "a." and "b." under "3."), never a child list's restart.
    if (indent(text) > mine + 1 && !parentLevelLine(lines, k, num, parent, mine)) continue;
    if (own) {
      if (num === expect) {
        expect = before(num);
        if (expect === null) chainDone = true;
        continue;
      }
      if (isListNumberLine(text)) seenOwnSibling = true;
    }
    if (flat === null && (num.includes(" ") || kind(num) !== kind(last) || caseClash)) flat = num;
  }
  return flat !== null && isParent(flat);
}

/**
 * Whether line `k`, printed right of the item (indent above `mine` + 1), is a parent-level line
 * that was shifted (a page break, a header): it prints the parent's next sibling's number, so it
 * ends the parent's list (it can only refuse, never stand in for the parent: a child list may
 * restart with the parent's own number, "     1." under "a." under "2."), and it is alone at its indent, with no numbered line at that indent between it and
 * the nearest line at the item's own indent above. "    4." between "a." and "b." under "3." is
 * one; "  8." closing a sibling's own list "  1." ... "  7." (Hancock Co MS) is not.
 */
function parentLevelLine(
  lines: string[],
  k: number,
  num: string,
  parent: string[],
  mine: number,
): boolean {
  const up = parent[parent.length - 1];
  if (up === undefined || num.includes(" ") || num !== nextNumber(up)) return false;
  const indent = (l: string) => /^\s*/.exec(l.replace(/\f/g, ""))![0].length;
  const its = indent(lines[k]!);
  for (let j = k - 1; j >= 0; j--) {
    const l = lines[j]!;
    if (!(lineNumber(l) ?? bareNumber(l))) continue;
    const ind = indent(l);
    if (ind <= mine + 1) return true;
    if (Math.abs(ind - its) <= 1) return false;
  }
  return true;
}

/**
 * A line of running prose between a section's name and its list (Shady Shores' "Each item listed
 * on the consent agenda is considered ..."): four words or more, mostly lowercase. "REGULAR
 * AGENDA", "Consent Agenda" or "None." is not.
 */
function isProseLine(text: string): boolean {
  const upper = (text.match(/\p{Lu}/gu) ?? []).length;
  const lower = (text.match(/\p{Ll}/gu) ?? []).length;
  return lower > upper && wordCount(text) >= 4;
}

/** The sibling number after `n`: "11" → "12", "d" → "e", else null ("z", "iv"). */
function nextNumber(n: string): string | null {
  if (/^\d+$/.test(n)) return String(Number(n) + 1);
  if (/^[a-y]$/.test(n)) return String.fromCharCode(n.charCodeAt(0) + 1);
  if (n === "z") return "aa";
  if (/^([a-y])\1$/.test(n)) return String.fromCharCode(n.charCodeAt(0) + 1).repeat(2);
  return null;
}

/**
 * The sibling number before `n`: "12" → "11", "e" → "d", and past "z" a lettered list doubles
 * its letters (Tahlequah OK: "z)", "aa)", "bb)"): "aa" → "z", "cc" → "bb"; else null ("1", "a",
 * "iv").
 */
function previousNumber(n: string | null): string | null {
  if (n === null) return null;
  if (/^\d+$/.test(n)) return Number(n) > 1 ? String(Number(n) - 1) : null;
  if (/^[a-z]$/.test(n) && n !== "a") return String.fromCharCode(n.charCodeAt(0) - 1);
  if (n === "aa") return "z";
  if (/^([b-z])\1$/.test(n)) return String.fromCharCode(n.charCodeAt(0) - 1).repeat(2);
  return null;
}

/**
 * Whether a PDF line is the section's name, exactly (case and punctuation aside), or that name
 * after a time printed in front of it ("8:30 AM  COUNTY CLERK"). "PUBLIC HEARINGS CONTINUED FROM
 * OCTOBER" is not "Public Hearings".
 */
function isSectionLine(text: string, section: string): boolean {
  const name = normalizeAgendaText(section);
  const line = normalizeAgendaText(text.replace(/^\s*\d{1,2}:\d{2}\s*(?:[ap]\.?m\.?)?/i, ""));
  return name !== "" && line === name;
}

/**
 * The item's own heading, as the PDF prints it, from a section that may hold outer names before it
 * ("Liquor Licenses: 1. Renewals", withOuterHeadings in agenda-items.ts). An outer name is taken off
 * only where it is a row of the raw tree and the whole is not: "Presentations: Planning" typed as
 * one name stays whole.
 */
export function ownHeading(section: string, treeNames: ReadonlySet<string>): string {
  let rest = section;
  while (!treeNames.has(normalizeAgendaText(rest))) {
    let cut = rest.indexOf(": ");
    while (cut >= 0 && !treeNames.has(normalizeAgendaText(rest.slice(0, cut))))
      cut = rest.indexOf(": ", cut + 1);
    if (cut < 0) return section;
    rest = rest.slice(cut + 2);
  }
  return rest;
}

/**
 * A numbered agenda line of the PDF, as normalised parts ("6 12", "4 a"), or null: digits with
 * dots (letters run on or after a dot: "4a.", "4.a"), in parentheses ("(3)"), closed by "." or ")",
 * or by a gap of two spaces or more ("10   Resolution ..."). What the tree must account for.
 */
function pdfNumberedLine(line: string): string | null {
  const m = /^\s*(\(?)(\d{1,2}[a-z]?(?:\.(?:\d{1,3}[a-z]?|[a-z]))*)([.)]?)(\s+)\S/i.exec(line);
  if (!m) return null;
  const [, open, num, close, gap] = m as unknown as string[];
  if (open && close !== ")") return null;
  if (!close && gap!.length < 2) return null;
  return numberParts(num!).join(" ");
}

/** Shortest line above that counts as running prose: a line that wrapped filled the column. */
const MIN_PROSE_LINE_CHARS = 40;

const ONES =
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** 15 → "fifteen", 25 → "twentyfive" (hyphen and space dropped); null past 99. */
function numberWord(n: number): string | null {
  if (n >= 1 && n <= 19) return ONES[n - 1]!;
  if (n >= 20 && n <= 99)
    return TENS[Math.floor(n / 10) - 2]! + (n % 10 ? ONES[(n % 10) - 1]! : "");
  return null;
}

/** Words a code citation follows: "LDC Section" / "3.07.03.C.", "§" / "2103.A.4". */
const CITATION_WORD_RE = /(?:\bsection|\bsec\.|§)$/i;

/**
 * Whether PDF line `at`, which starts with what looks like a number, is the wrapped rest of a
 * sentence instead. Layout alone cannot tell (a lowercase sub-item under a long unpunctuated title
 * lines up the same way), so the number must have one of the shapes a sentence wraps with, each
 * tied to the line above:
 * - a count in parentheses, "(15)", where the line above ends in its word ("fifteen", not
 *   "written" for 10) or prints
 *   the count before it ("(1) an introductory presentation, (2) small group activities, and");
 * - a number closing a parenthesis the line above opened in its last three words and left open,
 *   "4)" under "Ald. Shelton (District";
 * - a citation under "Section" or "§" with three parts or more or a letter part, "3.07.03.C."
 *   under "LDC Section" ("6.4" is an outline number, and a title may end in "Development Code").
 * A plain "8." or "6.4" is never excused. Also all of: the line above is on the same page, running
 * prose that stops mid-sentence (at least MIN_PROSE_LINE_CHARS long, more lowercase letters than
 * capitals, ending in a letter, digit, comma, hyphen or open parenthesis); this line starts at that
 * paragraph's own text column, give or take one; and the words after the number start in
 * lowercase.
 */
function continuesProse(lines: string[], at: number): boolean {
  if (lines[at]!.includes("\f")) return false;
  const m = /^(\s*)(\(?)([\w.]+?)(\.?\)|\.)?\s+(\S)/u.exec(lines[at]!);
  if (!m || !/\p{Ll}/u.test(m[5]!)) return false;
  const [, lead, open, num, close] = m as unknown as string[];
  let k = at - 1;
  while (k >= 0 && lines[k]!.trim() === "" && !lines[k]!.includes("\f")) k--;
  // pdftotext starts each page's first line with a form feed: that line is on this page, a blank
  // one with it means the line above is on the page before.
  if (k < 0 || lines[k]!.replace(/\f/g, "").trim() === "") return false;
  const above = lines[k]!.replace(/\f/g, "").trimEnd();
  if (above.trim().length < MIN_PROSE_LINE_CHARS) return false;
  if (!/[\p{L}\p{N},\-\u2010-\u2014(#§]$/u.test(above)) return false;
  // A heading in capitals, a lowercase word or two aside ("PUBLIC HEARINGS (cont'd)"): prose is
  // mostly lowercase.
  const upper = (above.match(/\p{Lu}/gu) ?? []).length;
  const lower = (above.match(/\p{Ll}/gu) ?? []).length;
  if (upper >= lower) return false;
  // The column its text starts at: after its own number when it has one ("2. General ...").
  const own = lineNumber(above);
  const textColumn = own ? above.length - own.rest.length : /^\s*/.exec(above)![0].length;
  if (Math.abs(lead!.length - textColumn) > 1) return false;
  if (open && close === ")" && /^\d+$/.test(num!)) {
    const n = Number(num);
    const word = numberWord(n);
    const words = normalizeAgendaText(above).split(" ");
    const last = words.at(-1) ?? "";
    const lastTwo = words.slice(-2).join("");
    return (
      (word !== null && (last === word || lastTwo === word)) ||
      (n > 1 && above.includes(`(${n - 1})`))
    );
  }
  if (!open && close === ")") {
    const tail = above.trim().split(/\s+/).slice(-3).join(" ");
    return tail.lastIndexOf("(") > tail.lastIndexOf(")");
  }
  const citeParts = num!.split(".").filter(Boolean);
  if (
    !open &&
    (citeParts.length >= 3 ||
      (citeParts.length >= 2 && citeParts.some((p) => /^[A-Za-z]$/.test(p))))
  ) {
    return CITATION_WORD_RE.test(above.trim());
  }
  return false;
}

/** What the meeting's raw tree prints besides its numbers (civicClerkTreeText). */
export interface CrosscheckTree {
  /**
   * Every row in agenda order, sections included: its outline number, its name, the text of
   * its description and content, and how many rows sit under it.
   */
  rows: { number: string | null; title: string; text?: string; kids?: number }[];
}

/** Fewest words of a numbered line a row's name must hold for it to count as printed. */
export const MIN_TREE_TEXT_WORDS = 4;
/** Most words of a numbered line compared against the tree's text (the line may wrap after). */
const TREE_TEXT_WORDS = 8;

/** The acts an agenda opens with, the whole name or its start ("Call to Order and Roll Call"). */
const OPENING_ACT_RE =
  /^(call(ing)? (the meeting |meeting )?to order|roll call|pledge of allegiance|invocation)\b/;
/**
 * The act an agenda closes with, the whole name: "Adjournment", "ADJOURN:", "Adjournment of the
 * Wednesday, November 18, 2026, meeting" (Green Bay WI); not "Adjourn to Closed Session" nor
 * "Adjourned hearing from October 5".
 */
const CLOSING_ACT_RE = /^adjourn(ment)?( of .*)?$/;

/**
 * A row's name as a line start is compared: its first NUMBER_LEAD_WORDS words, no spaces, after a
 * number the name itself starts with (Excelsior Springs MO names a row "1. Proclamation ...").
 */
const leadOf = (title: string) =>
  normalizeAgendaText(title.replace(/^\s*\(?\d{1,3}[.)]\s+/, ""))
    .split(" ")
    .filter(Boolean)
    .slice(0, NUMBER_LEAD_WORDS)
    .join("");

/** How many leading characters lineIndex files lines by. */
const LEAD_KEY_CHARS = 6;

/**
 * Each line's text after its number when it has one, normalised (`spaced`) and without spaces
 * (`compact`), and the lines filed by the compact text's first LEAD_KEY_CHARS characters, so a
 * row's line is found without reading every line once per row (a packet of 40,000 lines under a
 * tree of 2,000 rows).
 */
function lineIndex(lines: string[]) {
  const spacedRests: string[] = [];
  const compact: string[] = [];
  const byKey = new Map<string, number[]>();
  for (const [i, text] of lines.entries()) {
    // A row's line may print two numbers ("a.   1. Approval of ..." in Abington PA's packet).
    const own = lineNumber(text);
    const inner = own ? lineNumber(own.rest) : null;
    const rest = normalizeAgendaText(
      inner && /^\d+$/.test(inner.num) ? inner.rest : own ? own.rest : text,
    );
    spacedRests.push(rest);
    const c = rest.replace(/ /g, "");
    compact.push(c);
    if (c.length >= LEAD_KEY_CHARS) {
      const key = c.slice(0, LEAD_KEY_CHARS);
      const list = byKey.get(key);
      if (list) list.push(i);
      else byKey.set(key, [i]);
    }
  }
  return { spacedRests, compact, byKey };
}

/** The first line whose text (lineIndex) starts with `lead`; -1 when none does. */
function lineStartingWith(index: ReturnType<typeof lineIndex>, lead: string): number {
  if (!lead) return -1;
  if (lead.length >= LEAD_KEY_CHARS) {
    for (const i of index.byKey.get(lead.slice(0, LEAD_KEY_CHARS)) ?? []) {
      if (index.compact[i]!.startsWith(lead)) return i;
    }
    return -1;
  }
  return index.compact.findIndex((c) => c.startsWith(lead));
}

/**
 * Where the agenda itself is printed in the PDF, as line indexes: `start` its opening act's line,
 * `end` its adjournment's, each null when not known. A PDF may be the whole packet, or carry
 * call-in steps and notices before the agenda and after it (Kent Co MD's "1. Dial ...", Prescott
 * AZ's executive-session grounds "(5) ... (6) ...", Islamorada FL's "1. Public comment should be
 * submitted ..."). `start` is known only when the tree's first row is an opening act whose line
 * (at a line start) comes before every other row's first line; `end` only when its last row is
 * the adjournment and a line whose whole text is an adjournment ("5. Adjourn", not "3. Adjourn
 * to Closed Session") comes after every other row's first line (so a truncated tree's last row,
 * or an adjournment named inside another row, is never taken for the end).
 */
function agendaBounds(
  lines: string[],
  rows: CrosscheckTree["rows"],
  index: ReturnType<typeof lineIndex>,
  rowAt: number[],
): { start: number | null; end: number | null } {
  const namedIdx = rows.flatMap((r, k) => (normalizeAgendaText(r.title) !== "" ? [k] : []));
  if (namedIdx.length < 2) return { start: null, end: null };
  const named = namedIdx.map((k) => rows[k]!);
  const first = named[0]!;
  const last = named[named.length - 1]!;
  const at = namedIdx.map((k) => rowAt[k]!);
  const others = at.slice(1, -1).filter((i) => i >= 0);
  let start: number | null = null;
  if (OPENING_ACT_RE.test(normalizeAgendaText(first.title)) && at[0]! >= 0) {
    if (others.every((i) => i > at[0]!)) start = at[0]!;
  }
  if (!CLOSING_ACT_RE.test(normalizeAgendaText(last.title))) return { start, end: null };
  const latest = others.reduce((a, b) => Math.max(a, b), start ?? 0);
  for (let i = latest + 1; i < lines.length; i++) {
    if (CLOSING_ACT_RE.test(index.spacedRests[i]!)) return { start, end: i };
  }
  return { start, end: null };
}

/** How a line prints its number: "(" before it or not, and what closes it ("." / ")" / ""). */
function numberStyle(line: string): string | null {
  const m = /^\s*(\(?)\d[\w.]*?([.)]?)\s/.exec(line.replace(/\f/g, ""));
  return m ? `${m[1]}${m[2]}` : null;
}

/**
 * Whether a numbered line outside the agenda's bounds could still be one of its rows, never
 * excused:
 * - a number of several parts whose parent the tree numbers ("7.1" where it has 7);
 * - before the opening row: any number, in an agenda whose rows are numbered in digits (a closed
 *   session printed above the regular session's "1. Call to Order" is one of its items);
 * - after the closing row, in the same style as its line: a number past that row's own ("11."
 *   under "10. Adjournment"), or, when it has no digit number, past the tree's highest top-level
 *   number ("3." under an unnumbered "Adjournment" after "1.", "2."). "(5)" under "4.
 *   ADJOURNMENT" is another style: Prescott AZ's list of executive-session grounds.
 */
function continuesNumbering(
  num: string,
  line: string,
  edgeLine: string,
  tree: { rows: CrosscheckTree["rows"]; numbers: string[][] },
  before: boolean,
): boolean {
  const parts = num.split(".");
  if (parts.length > 1) {
    const parent = parts.slice(0, -1).join(".");
    return tree.numbers.some((p) => p.join(".") === parent);
  }
  if (!/^\d+$/.test(num)) return false;
  const tops = tree.numbers.filter((p) => p.length === 1 && /^\d+$/.test(p[0]!)).map(Number);
  if (before) return tops.length > 0;
  const named = tree.rows.filter((r) => normalizeAgendaText(r.title) !== "");
  const row = named[named.length - 1];
  const own = row?.number ? numberParts(row.number) : [];
  const ownDigit = own.length === 1 && /^\d+$/.test(own[0]!) ? Number(own[0]) : null;
  const edgeStyle = numberStyle(edgeLine);
  if (edgeStyle !== null && numberStyle(line) !== edgeStyle) return false;
  const ceiling = ownDigit ?? (tops.length > 0 ? Math.max(...tops) : null);
  return ceiling === null ? false : Number(num) > ceiling;
}

/** Most numbered lines the tree's text is searched for (each search reads the whole text). */
export const MAX_TREE_TEXT_LINES = 400;

/** What lineInTreeText reads: each row's name and text, plus what the check already used. */
interface TreeHay {
  /** Lowercased name and text of each row, one string each (punctuation kept). */
  hays: string[];
  /** Each numbered row's name, normalised and spaced. */
  numberedTitles: string[];
  /** Every number the tree and its items print, as parts. */
  numbers: string[][];
  /** Character ranges already taken, by hay. */
  used: Map<number, [number, number][]>;
  /** Each row's first line in the PDF (lineIndex), -1 when not printed at a line start. */
  rowAt: number[];
  /** Searches left (MAX_TREE_TEXT_LINES). */
  budget: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the tree itself holds the text of a numbered line (`num` + `rest`, the words after its
 * number): a row's name holds its first MIN_TREE_TEXT_WORDS to TREE_TEXT_WORDS words, whole words
 * (an item the tree numbers in its title, "1. Proclamation for GIS Day 2026"; a row it leaves
 * unnumbered, Carmel CA's "1) CLOSED SESSION PURSUANT TO ..."), or a row's name or description
 * prints the line's number as a list number ("2." / "2)" / "6.3") right before its words (a list
 * in a row's name, Abington PA's "1. Approval of October meeting minutes 2. General Items"; a
 * variance list in an item's description). Not words alone in a description (a staff memo quotes
 * other items), nor a number in running text ("Attachment 2 Grants"). Never:
 * - the start of a numbered row's title: that row prints under its own number (Clovis CA prints
 *   "2." and "3. Consider Approval, Res. 26-___, CUP2026-..." for two permits; the tree has one);
 * - a number in the tree's own digit numbering at any depth: a "3." where the tree numbers rows
 *   1 and 2 (or VI.1 and VI.2, printed "1.", "2." under "VI."), "6.3" beside 6.1 and 6.2: a row
 *   it lacks.
 * Each place in the tree accounts for one line (one minutes row is not two minutes items).
 */
function lineInTreeText(num: string, rest: string, at: number, tree: TreeHay): boolean {
  const words = normalizeAgendaText(rest).split(" ").filter(Boolean).slice(0, TREE_TEXT_WORDS);
  if (words.length === 0) return false;
  const parts = num.split(".");
  const kind = (x: string) => (/^\d+$/.test(x) ? "d" : "a");
  const lastKind = kind(parts[parts.length - 1]!);
  const parent = parts.slice(0, -1).join(".");
  const sibling = tree.numbers.some(
    (p) =>
      p.length >= parts.length &&
      kind(p[p.length - 1]!) === lastKind &&
      (lastKind === "d" || p.length > 1) &&
      p.slice(p.length - parts.length, -1).join(".") === parent,
  );
  if (sibling) return false;
  // Only the row the line is printed under: the nearest row whose own line is at or above it.
  let row = -1;
  for (let k = 0; k < tree.rowAt.length; k++) {
    const r = tree.rowAt[k]!;
    if (r >= 0 && r <= at && (row < 0 || r >= tree.rowAt[row]!)) row = k;
  }
  if (row < 0) return false;
  const phrase = words.join(" ");
  if (tree.numberedTitles.some((t) => t.startsWith(` ${phrase} `) || t === ` ${phrase} `))
    return false;
  if (tree.budget <= 0) return false;
  tree.budget--;
  const wordsRe = words.map(escapeRe).join("[^\\p{L}\\p{N}]+");
  const numRe = parts.map(escapeRe).join("\\.");
  const close = parts.length > 1 ? "[.)]?" : "[.)]";
  const listed = new RegExp(
    `(?:^|[^\\p{L}\\p{N}.])${numRe}${close}[^\\p{L}\\p{N}]*(${wordsRe})(?![\\p{L}\\p{N}])`,
    "gu",
  );
  const plain = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${wordsRe})(?![\\p{L}\\p{N}])`, "gu");
  // A place is the words' character range: no later line may take any part of it again.
  const take = (re: RegExp, hays: number[]): boolean => {
    for (const h of hays) {
      const hay = tree.hays[h]!;
      const used = tree.used.get(h) ?? [];
      re.lastIndex = 0;
      for (let m = re.exec(hay); m; m = re.exec(hay)) {
        const end = m.index + m[0].length;
        const start = end - m[1]!.length;
        if (!used.some(([a, b]) => start < b && a < end)) {
          used.push([start, end]);
          tree.used.set(h, used);
          return true;
        }
        re.lastIndex = m.index + 1;
      }
    }
    return false;
  };
  // Hays 2k and 2k+1 are row k's name and text (treeHayOf).
  if (take(listed, [2 * row, 2 * row + 1])) return true;
  if (words.length < MIN_TREE_TEXT_WORDS) return false;
  return take(plain, [2 * row]);
}

/** The tree as lineInTreeText reads it. */
function treeHayOf(tree: CrosscheckTree, numbers: string[][], rowAt: number[]): TreeHay {
  return {
    hays: tree.rows.flatMap((r) => [
      r.title
        .toLowerCase()
        .normalize("NFKD")
        .replace(/\p{M}+/gu, ""),
      (r.text ?? "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/\p{M}+/gu, ""),
    ]),
    numberedTitles: tree.rows
      .filter((r) => r.number)
      .map((r) => ` ${normalizeAgendaText(r.title)} `),
    numbers,
    used: new Map<number, [number, number][]>(),
    rowAt,
    budget: MAX_TREE_TEXT_LINES,
  };
}

/**
 * Reads a meeting's live items against its published agenda's text (pdftotext -layout). Each
 * item's title (its first TITLE_PREFIX_WORDS words) must appear in the text, right after the
 * item's number when it has one (the whole number "4.1" or its last part: "4.A" printed as "A.");
 * and every numbered line of the PDF ("6.", "6.12)") must be a number the tree prints: one of
 * `treeNumbers` (every outline number of the raw tree, sections and dropped rows included) or of
 * the items, whole or as a leading or trailing part (a section "4." over "4.1"; "1." printed under
 * "II." for "II.1"), unless it is the wrapped rest of a sentence (continuesProse: "fifteen" /
 * "(15) minutes"). No line is excused for looking like a heading: an ALL-CAPS item is common on
 * CivicClerk, and the raw tree already holds its empty sections. Any miss is a mismatch: the
 * check errs toward holding a tree back, never toward publishing it.
 */
export function crosscheckAgenda(
  items: CrosscheckItem[],
  text: string,
  treeNumbers: string[] = [],
  tree: CrosscheckTree | null = null,
): CrosscheckResult {
  const norm = normalizeAgendaText(text);
  const empty = {
    items: items.length,
    found: 0,
    missing: [],
    pdfNumbersNotInTree: [],
  };
  if (norm.length < MIN_READABLE_CHARS) return { verdict: "unreadable", ...empty };
  const hay = ` ${norm} `;
  const lines = text.replace(/\u200b|\u200c|\u200d|\ufeff/g, "").split(/\r?\n/);
  const compactHay = norm.replace(/ /g, "");
  const abbreviated = abbreviatedLines(lines);
  const claimed = new Set<number>();
  const missing: CrosscheckMiss[] = [];
  // Titles the raw tree holds with a platform token, by their stripped text: an item stored
  // stripped (stripPlatformTokens) is read with the token's place left open.
  // Keyed by the row's number too: a row of another number with the same words is not it.
  const tokenKey = (n: string | null, title: string) => `${n ?? ""}|${normalizeAgendaText(title)}`;
  const tokenTitles = new Map<string, (string | null)[]>();
  for (const r of tree?.rows ?? []) {
    if (!hasPlatformToken(r.title)) continue;
    tokenTitles.set(tokenKey(r.number, stripPlatformTokens(r.title)), titleWords(r.title));
  }
  const treeNames = new Set((tree?.rows ?? []).map((r) => normalizeAgendaText(r.title)));
  // Every number the tree and the items print, for a row with no sibling (printedUnnumbered).
  const allNumbers = [...treeNumbers, ...items.map((i) => i.itemNumber ?? "")]
    .filter(Boolean)
    .map((n) => numberParts(n).join(" "));
  // Only from the raw tree: the items alone leave out its sections and dropped rows.
  const soleChild = (parts: string[]) => {
    if (tree === null || parts.length < 2) return false;
    const own = parts.join(" ");
    const up = parts.slice(0, -1).join(" ");
    return !allNumbers.some((q) => {
      const qp = q.split(" ");
      return qp.length === parts.length && qp.slice(0, -1).join(" ") === up && q !== own;
    });
  };
  let found = 0;
  for (const item of items) {
    const tokenWords = hasPlatformToken(item.title)
      ? titleWords(item.title)
      : tokenTitles.get(tokenKey(item.itemNumber, item.title));
    const open = tokenWords && tokenPatternOk(tokenWords) ? tokenWords : undefined;
    const words = (open ?? normalizeAgendaText(item.title).split(" ")).filter(
      (w): w is string => !!w,
    );
    const prefix = words.slice(0, TITLE_PREFIX_WORDS).join(" ");
    if (!prefix) {
      missing.push({ itemNumber: item.itemNumber, title: item.title, reason: "title" });
      continue;
    }
    // A title with a token is matched on the spaced text only (titlePattern): no compact match,
    // where the token's words could not be counted.
    const compactPrefix: Lead = open
      ? titlePattern(open, TITLE_PREFIX_WORDS, true)
      : prefix.replace(/ /g, "");
    const parts = item.itemNumber ? numberParts(item.itemNumber) : [];
    const lead: Lead = open
      ? titlePattern(open, NUMBER_LEAD_WORDS, true)
      : words.slice(0, NUMBER_LEAD_WORDS).join("");
    const numbered =
      parts.length > 0 &&
      printedAtLineStart(
        lines,
        parts,
        lead,
        ownHeading(item.section ?? "", treeNames),
        abbreviated,
        claimed,
        (label) => startsAnotherTitle(label, item, items),
        soleChild,
      );
    // Line-end hyphenation ("Ordi- nance") breaks the spaced match: the compact text still has it.
    // A title split by a presenter column is found by its numbered line's title column.
    const titleFound =
      (open
        ? titlePattern(open, TITLE_PREFIX_WORDS, false).test(hay)
        : hay.includes(` ${prefix} `) || compactHay.includes(prefix.replace(/ /g, ""))) ||
      (numbered && titleInColumn(lines, parts, compactPrefix));
    if (!titleFound) {
      missing.push({ itemNumber: item.itemNumber, title: item.title, reason: "title" });
      continue;
    }
    if (parts.length > 0 && !numbered) {
      missing.push({ itemNumber: item.itemNumber, title: item.title, reason: "number" });
      continue;
    }
    found++;
  }
  // Every numbered line of the PDF must be one of the tree's numbers or a section over them.
  const printed = new Set<string>();
  for (const n of [...items.map((i) => i.itemNumber), ...treeNumbers]) {
    const parts = n ? numberParts(n) : [];
    for (let k = 1; k <= parts.length; k++) {
      printed.add(parts.slice(0, k).join("."));
      printed.add(parts.slice(k - 1).join("."));
    }
  }
  const index = tree ? lineIndex(lines) : null;
  const rowAt = tree && index ? tree.rows.map((r) => lineStartingWith(index, leadOf(r.title))) : [];
  const bounds = tree && index ? agendaBounds(lines, tree.rows, index, rowAt) : null;
  const numbers = [...new Set([...treeNumbers, ...items.map((i) => i.itemNumber ?? "")])]
    .filter(Boolean)
    .map((n) => numberParts(n));
  const treeHay = tree ? treeHayOf(tree, numbers, rowAt) : null;
  const notInTree: string[] = [];
  for (const [i, line] of lines.entries()) {
    const parts = pdfNumberedLine(line);
    if (parts === null) continue;
    const num = parts.replace(/ /g, ".");
    if (printed.has(num)) continue;
    if (continuesProse(lines, i)) continue;
    // Before the agenda's opening act or after its adjournment: a notice or a packet page.
    if (tree && bounds) {
      const before = bounds.start !== null && i < bounds.start;
      const after = bounds.end !== null && i > bounds.end;
      const edge = before ? bounds.start : after ? bounds.end : null;
      if (
        edge !== null &&
        !continuesNumbering(num, line, lines[edge]!, { rows: tree.rows, numbers }, before)
      )
        continue;
    }
    // Text the tree itself holds (an item's own list, a row it prints with no number).
    const own = lineNumber(line);
    if (treeHay && own && lineInTreeText(num, own.rest, i, treeHay)) continue;
    if (!notInTree.includes(num)) notInTree.push(num);
  }
  // An abbreviated line no item claimed ("B&G 3." where the tree has B&G 1 and 2) is one the tree
  // lacks: printed numbers restart per committee, so the tree's numbers elsewhere cannot cover it.
  for (const [i, a] of abbreviated) {
    const key = `${a.prefix} ${a.num.replace(/ /g, ".")}`;
    if (!claimed.has(i) && !notInTree.includes(key)) notInTree.push(key);
  }
  const verdict: AgendaCrosscheckVerdict =
    items.length > 0 && missing.length === 0 && notInTree.length === 0 ? "match" : "mismatch";
  return {
    verdict,
    items: items.length,
    found,
    missing,
    pdfNumbersNotInTree: notInTree,
  };
}

// ── Template trees and section-only topics (crosscheck-v2) ──────────────────────────────────

/**
 * A blank a template leaves for the clerk to fill: a run of three or more underscores standing for
 * a word or more ("held on ____ at ____", a row named "______", "__/__/2026"), or a date
 * placeholder ("MONTH DD, YYYY", "XX/XX/XXXX", "MM/DD/YYYY"). Underscores run on to other
 * characters are a number still to be assigned, printed so on the agenda (Clovis CA's "Res.
 * 26-___"), and "2026_04" is a file number.
 */
const TEMPLATE_BLANK_RE =
  /(?:^|[\s(:,])_{3,}(?=$|[\s.,;:)/])|(?:^|\s)_{2,}\/_{2,}\/|\b(?:month\s+dd,?\s+yyyy|xx\/xx\/(?:xx){1,2}|mm\/dd\/(?:yy){1,2})\b/i;

export function hasTemplateBlank(title: string): boolean {
  return TEMPLATE_BLANK_RE.test(title.trim());
}

/**
 * Fewest other meetings of the same tenant that must hold a row's exact title for the row to count
 * as copied from the tenant's template (the backfill cross-check found unedited trees repeating in
 * at least 3: Clallam Co WA, Clarksville TN, Watertown MA).
 */
export const TEMPLATE_MIN_MEETINGS = 3;

/**
 * Whether a tree is the tenant's unedited agenda template, not this meeting's agenda: every item is
 * a template row (its title holds a blank, or `repeatedTitles` lists it: the exact title is live in
 * at least TEMPLATE_MIN_MEETINGS other meetings of the tenant), the read is a mismatch, and either
 * nothing of it is printed in the PDF, or a row holds a blank (the PDF prints the template's
 * standing lines, filled in, beside rows the tree left blank: Watertown's email line). A tree that
 * matches is never a template (a standing agenda with one "Other business ____" row is real); one
 * row that is neither blank nor repeated makes a real tree.
 */
export function isTemplateTree(
  items: CrosscheckItem[],
  result: Pick<CrosscheckResult, "verdict" | "found">,
  repeatedTitles: ReadonlySet<string>,
): boolean {
  // A tree that matches its PDF is the published agenda: only a mismatch can be a template.
  if (items.length === 0 || result.verdict !== "mismatch") return false;
  const blank = items.map((i) => hasTemplateBlank(i.title));
  if (!items.every((i, k) => blank[k] || repeatedTitles.has(i.title))) return false;
  return result.found === 0 || blank.some(Boolean);
}

/** The verdict recorded: `template` for a template tree (isTemplateTree), else the read's. */
export function templateVerdict(
  items: CrosscheckItem[],
  result: Pick<CrosscheckResult, "verdict" | "found">,
  repeatedTitles: ReadonlySet<string>,
): AgendaCrosscheckVerdict {
  return isTemplateTree(items, result, repeatedTitles) ? "template" : result.verdict;
}

/**
 * The numbered topics a raw tree holds with no row under them and no item of that number: a
 * sectioned CivicClerk agenda prints them ("1. Call to Order", Ada OK's "5. Discussion of and
 * action on appointment to fill vacancy in Ward 1", Burlington VT's topics 3 to 9), and the parser
 * keeps them as sections, not items. Recorded with each verdict, so a `match` (every item right)
 * is not read as "every printed topic is an item".
 */
export function sectionOnlyTopics(
  items: CrosscheckItem[],
  tree: CrosscheckTree | null,
): { number: string; title: string }[] {
  if (!tree) return [];
  const itemNumbers = new Set(items.map((i) => i.itemNumber).filter(Boolean));
  return tree.rows
    .filter(
      (r) =>
        r.number !== null &&
        r.kids === 0 &&
        !itemNumbers.has(r.number) &&
        // A blank-named row ("5. ______") is a template line the parser drops, not a topic.
        /[\p{L}\p{N}]/u.test(r.title),
    )
    .map((r) => ({ number: r.number!, title: r.title }));
}

/**
 * Titles of `titles` that are live, word for word, in at least TEMPLATE_MIN_MEETINGS other meetings
 * of the meeting's tenant (its meeting source).
 */
async function repeatedTenantTitles(
  db: D1Database,
  meetingId: number,
  titles: string[],
): Promise<Set<string>> {
  // ≤ 100 bound parameters a statement: the meeting id twice, then the titles.
  const distinct = [...new Set(titles)].slice(0, 90);
  if (distinct.length === 0) return new Set();
  const { results } = await db
    .prepare(
      `SELECT i.title t FROM agenda_items i JOIN meetings m ON m.id = i.meeting_id
       WHERE m.meeting_source_id = (SELECT meeting_source_id FROM meetings WHERE id = ?1)
         AND i.meeting_id <> ?2 AND i.superseded_at IS NULL
         AND i.title IN (${distinct.map((_, k) => `?${k + 3}`).join(", ")})
       GROUP BY i.title HAVING COUNT(DISTINCT i.meeting_id) >= ${TEMPLATE_MIN_MEETINGS}`,
    )
    .bind(meetingId, meetingId, ...distinct)
    .all<{ t: string }>();
  return new Set(results.map((r) => r.t));
}

// ── D1 ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The tree a verdict is about: how many live items the meeting has and the latest successful
 * items read (flow_runs id of agenda_items_load). Every re-read makes a new key, even one whose
 * response repeats an earlier file (deduplicated to an old snapshot, so snapshot ids cannot tell);
 * a backfill that marks a heading superseded changes the count; and a read that rewrote items but
 * failed before recording its run still moves the newest updated_at.
 */
export const treeKeySql = (meetingId: string) =>
  `((SELECT COUNT(*) FROM agenda_items x
     WHERE x.meeting_id = ${meetingId} AND x.superseded_at IS NULL) || ':' ||
    COALESCE((SELECT MAX(r.id) FROM flow_runs r WHERE r.flow = '${AGENDA_ITEMS_FLOW}'
                AND r.subject_id = 'meeting:' || CAST(${meetingId} AS INTEGER) AND r.status = 'loaded'
                AND r.method = 'items'), 0) || ':' ||
    COALESCE((SELECT MAX(u.updated_at) FROM agenda_items u
              WHERE u.meeting_id = ${meetingId} AND u.superseded_at IS NULL), ''))`;

/** The latest verdict row (not a fetch failure) for a meeting. */
export const latestVerdictSql = (meetingId: string) =>
  `(SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = '${AGENDA_CROSSCHECK_FLOW}'
      AND f2.subject_id = 'meeting:' || CAST(${meetingId} AS INTEGER)
      AND f2.status IN (${AGENDA_CROSSCHECK_VERDICTS.map((v) => `'${v}'`).join(", ")}))`;

/**
 * The rule readers of AgendaCenter agenda PDFs whose readings may be published: each passed a blind
 * check on agendas nobody had opened, of the items AND of what the agendas are missing
 * (docs/audits/agendacenter-rules-2026-12-23). Add a version only after its own check; until then
 * what it reads stays out of every public file. An AI reader's version never goes here.
 * 2026-12-24.1 is the checked 2026-12-23.2 with one kind of wrong section cleared: on 1,645 PDFs it
 * accepts the same agendas with the same numbers and titles, and only sets 34 wrong sections to none
 * (same doc). The older version loaded nothing.
 * What .1 loaded was then checked itself, blind (AGENDA_PDF_CHECK). 2026-12-24.5 only refuses more:
 * a packet's file list. Of the 307 agendas .1 accepts there it refuses 2, both such lists, and reads
 * the others the same. (.4 did the same but for one spelling, and loaded nothing.)
 */
export const AGENDA_PDF_CHECKED_PARSERS = [
  "agenda-pdf/2026-12-24.1",
  "agenda-pdf/2026-12-24.5",
] as const;
/** The check of stored items: items judged and right; agendas judged and with no business entry missed. */
export const AGENDA_PDF_CHECK = {
  checkedOn: "2026-12-23",
  items: 100,
  itemsRight: 99,
  agendas: 50,
  agendasComplete: 48,
  source: "docs/audits/agendacenter-rules-2026-12-23/README.md",
} as const;
/** The fault that check found and what we did: said wherever the check's rates are said. */
export const AGENDA_PDF_FAULT_NOTE =
  "Of the first 456 agendas we read, we found 4 that were a list of the meeting's files, not its " +
  "agenda. We now refuse such lists";

/**
 * When a verdict's PDF was read, over a flow_runs alias: a verdict carried over a reshape
 * (agenda-verdict-carry.ts) keeps the date of the original check. Never date a verdict by ran_at.
 */
export const verdictCheckedAtSql = (alias: string) =>
  `COALESCE(json_extract(${alias}.detail, '$.carriedFrom.checkedAt'), ${alias}.ran_at)`;

/**
 * How an item was compared with the agenda its government published: the public `agenda_check`
 * column. The words are for a reader of the files; the data dictionary and receipts print them.
 */
export const AGENDA_CHECKS = {
  matched: "found on its meeting's published agenda (PDF), under the same number",
  not_matched:
    "compared with the published agenda and not found there with this number and wording, or in a " +
    "meeting with many differences where the comparison does not say which items it found. Most of " +
    "these are on the agenda; open the meeting's `agenda_url` before you rely on one",
  not_checked:
    "not compared with the agenda as it is now: new, changed since the last comparison, or with no " +
    "agenda PDF we could read (none linked, a scan, too large, not reachable). A few may come from " +
    "a template the clerk never filled in",
  not_needed:
    "the platform (Legistar, eScribe) publishes the agenda from the same records we read, so we do " +
    "not make this comparison",
  read_from_pdf:
    "read from the government's agenda PDF (AgendaCenter) by our own rules. These are the items we " +
    "could read, and the agenda may list more, so open the meeting's `agenda_url` for the whole of " +
    `it. In our check of ${AGENDA_PDF_CHECK.checkedOn}, ${AGENDA_PDF_CHECK.itemsRight} of ` +
    `${AGENDA_PDF_CHECK.items} items were right and ${AGENDA_PDF_CHECK.agendasComplete} of ` +
    `${AGENDA_PDF_CHECK.agendas} agendas missed no item of business. ${AGENDA_PDF_FAULT_NOTE}. A meeting ` +
    "with no items here can still have an agenda: we leave out the ones we may misread",
} as const;
export type AgendaCheck = keyof typeof AGENDA_CHECKS;

/**
 * Characters of a title that tie a miss to its item: half of the 120 UTF-16 units a verdict keeps,
 * so a title with characters of two units is never cut shorter than this on one side only.
 */
const MISS_TITLE_CHARS = 60;

/** Bump with any change to how an item gets its label: no stored row changes when the rule does. */
export const AGENDA_CHECK_VERSION = "2";

function checkedAlias(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`bad alias ${alias}`);
  return alias;
}

/**
 * An item's AGENDA_CHECKS label, as SQL over an agenda_items alias. It needs a verdict for the item
 * tree as it is now and the agenda the meeting now links to (a re-read or a revised PDF needs a new
 * check); anything else on CivicClerk is `not_checked`. AgendaCenter items are read from the agenda
 * PDF itself, so there is nothing to compare them with: `read_from_pdf`. In a meeting that does not
 * match as a whole, an item is `not_matched` when the verdict names it among the misses, by number
 * and the first MISS_TITLE_CHARS of its title. A verdict that names fewer misses than it counted
 * cannot tell its items apart, so all of them are `not_matched`.
 */
export function agendaCheckSql(alias: string): string {
  const mid = `${checkedAlias(alias)}.meeting_id`;
  return `(CASE WHEN ${alias}.platform = 'agendacenter' THEN 'read_from_pdf'
    WHEN ${alias}.platform <> 'civicclerk' THEN 'not_needed'
    ELSE COALESCE((
      SELECT CASE f.status WHEN 'match' THEN 'matched' WHEN 'mismatch' THEN
        CASE WHEN json_array_length(f.detail, '$.missing') = json_extract(f.detail, '$.missingCount')
              AND NOT EXISTS (SELECT 1 FROM json_each(f.detail, '$.missing') x
                WHERE json_extract(x.value, '$.number') IS ${alias}.item_number
                  AND substr(json_extract(x.value, '$.title'), 1, ${MISS_TITLE_CHARS})
                    = substr(${alias}.title, 1, ${MISS_TITLE_CHARS}))
          THEN 'matched' ELSE 'not_matched' END END
      FROM flow_runs f JOIN meetings gm ON gm.id = ${mid}
      WHERE f.id = ${latestVerdictSql(mid)}
        AND json_extract(f.detail, '$.treeKey') = ${treeKeySql(mid)}
        AND json_extract(f.detail, '$.url') = gm.agenda_url), 'not_checked') END)`;
}

/**
 * The publishing gate, as SQL over an agenda_items alias: a live item, unless it was read from an
 * AgendaCenter PDF and that reading does not stand, or its meeting's latest cross-check found the clerk's unedited
 * template. A template stays out even when that verdict is stale or a later PDF was a scan: only a
 * comparison that read the agenda can clear it.
 * An AgendaCenter reading stands while it is its meeting's newest, a reader in
 * AGENDA_PDF_CHECKED_PARSERS made it, and the meeting still links the PDF it read. A PDF is asked for
 * again only when it may have changed, so a later refusal is of a changed agenda: the items we read
 * before it may be gone, and are held back.
 * Every export of agenda items must filter with it and show agendaCheckSql beside each item: an item
 * here is one the platform lists, not one known to match the agenda.
 */
export function agendaItemPublishableSql(alias: string): string {
  const mid = `${checkedAlias(alias)}.meeting_id`;
  return `(${alias}.superseded_at IS NULL
    AND (${alias}.platform <> 'agendacenter' OR EXISTS (
      SELECT 1 FROM flow_runs f JOIN meetings gm ON gm.id = ${mid}
      WHERE f.id = (SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = '${AGENDA_ITEMS_FLOW}'
          AND f2.subject_id = 'meeting:' || CAST(${mid} AS INTEGER)
          AND f2.status IN ('loaded', 'parse_failed') AND f2.method = 'items')
        AND f.status = 'loaded'
        AND json_extract(f.detail, '$.parser') IN (${AGENDA_PDF_CHECKED_PARSERS.map((v) => `'${v}'`).join(", ")})
        AND ${sameAgendaPdfSql("json_extract(f.detail, '$.url')", "substr(gm.agenda_url, 1, 500)")}))
    AND (${alias}.platform <> 'civicclerk' OR NOT EXISTS (
      SELECT 1 FROM flow_runs f WHERE f.status = 'template' AND f.id = (
        SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = '${AGENDA_CROSSCHECK_FLOW}'
          AND f2.subject_id = 'meeting:' || CAST(${mid} AS INTEGER)
          AND f2.status IN ('match', 'mismatch', 'template')))))`;
}

export interface CrosscheckMeetingRow {
  meetingId: number;
  tenant: string;
  vendorEventId: string;
  meetingDate: string;
  agendaUrl: string;
  treeKey: string;
}

export interface CrosscheckMeetingsQuery {
  afterId: number;
  limit: number;
  /** Leave out meetings whose current tree has a verdict, or whose fetch failed recently. */
  pendingOnly: boolean;
  tenant: string | null;
  /** Only meetings whose latest verdict (for any tree) is this one: re-reading after a matcher change. */
  verdict?: AgendaCrosscheckVerdict | null;
}

/** CivicClerk meetings with live items and a published agenda, held by `now`, in id order. */
export async function listCrosscheckMeetings(
  db: D1Database,
  q: CrosscheckMeetingsQuery,
  now: Date = new Date(),
): Promise<CrosscheckMeetingRow[]> {
  const limit = Math.min(Math.max(q.limit, 1), MAX_CROSSCHECK_PAGE);
  const today = now.toISOString().slice(0, 10);
  const retryAfter = new Date(now.getTime() - CROSSCHECK_RETRY_DAYS * 86_400_000).toISOString();
  const pending = q.pendingOnly
    ? `AND NOT EXISTS (SELECT 1 FROM flow_runs f WHERE f.id = ${latestVerdictSql("m.id")}
                         AND json_extract(f.detail, '$.treeKey') = ${treeKeySql("m.id")}
                         AND json_extract(f.detail, '$.url') = m.agenda_url)
       AND NOT EXISTS (SELECT 1 FROM flow_runs f WHERE f.flow = '${AGENDA_CROSSCHECK_FLOW}'
                         AND f.subject_id = 'meeting:' || m.id AND f.status = 'fetch_failed'
                         AND f.ran_at >= ?4)`
    : "";
  const { results } = await db
    .prepare(
      `SELECT m.id, s.tenant, m.vendor_event_id, m.meeting_date, m.agenda_url,
              ${treeKeySql("m.id")} tree_key
       FROM meetings m JOIN meeting_sources s ON s.id = m.meeting_source_id
       WHERE m.platform = 'civicclerk' AND m.id > ?1 AND m.agenda_url IS NOT NULL
         AND m.meeting_date <= ?2 AND s.status <> 'shared'
         AND (?3 IS NULL OR s.tenant = ?3)
         AND (?5 IS NULL OR (SELECT f.status FROM flow_runs f
                             WHERE f.id = ${latestVerdictSql("m.id")}) = ?5)
         AND EXISTS (SELECT 1 FROM agenda_items i WHERE i.meeting_id = m.id
                       AND i.superseded_at IS NULL)
         ${pending}
       ORDER BY m.id LIMIT ${limit}`,
    )
    .bind(q.afterId, today, q.tenant, q.pendingOnly ? retryAfter : null, q.verdict ?? null)
    .all<{
      id: number;
      tenant: string;
      vendor_event_id: string;
      meeting_date: string;
      agenda_url: string;
      tree_key: string;
    }>();
  return results.map((r) => ({
    meetingId: r.id,
    tenant: r.tenant,
    vendorEventId: r.vendor_event_id,
    meetingDate: r.meeting_date,
    agendaUrl: r.agenda_url,
    treeKey: r.tree_key,
  }));
}

export interface CrosscheckInput {
  meetingId: number;
  url: string;
  contentType: string;
  pdf: Uint8Array;
  /** The PDF's text as pdftotext gives it. */
  text: string;
}

export interface CrosscheckFailureInput {
  meetingId: number;
  url: string;
  reason: string;
}

export interface CrosscheckRecord extends CrosscheckResult {
  snapshotId: number;
  duplicate: boolean;
  treeKey: string;
}

interface CrosscheckMeeting {
  id: number;
  platform: string;
  vendor_event_id: string;
  agenda_url: string | null;
  tenant: string;
}

async function crosscheckMeeting(db: D1Database, id: number, url: string) {
  const m = await db
    .prepare(
      `SELECT m.id, m.platform, m.vendor_event_id, m.agenda_url, s.tenant
       FROM meetings m JOIN meeting_sources s ON s.id = m.meeting_source_id WHERE m.id = ?`,
    )
    .bind(id)
    .first<CrosscheckMeeting>();
  if (!m) throw new CrosscheckInputError(`unknown meeting_id ${id}`);
  if (m.platform !== "civicclerk") {
    throw new CrosscheckInputError(`meeting ${id} is on ${m.platform}: only CivicClerk is checked`);
  }
  if (!m.agenda_url || url !== m.agenda_url) {
    throw new CrosscheckInputError(`url is not meeting ${id}'s published agenda`);
  }
  return m;
}

/**
 * Stores the PDF raw (R2 + source_snapshots), judges the meeting's live items against its text
 * and records the verdict for the tree as it is now. Nothing else changes.
 */
export async function recordAgendaCrosscheck(
  db: D1Database,
  bucket: R2Bucket,
  input: CrosscheckInput,
  now: Date = new Date(),
): Promise<CrosscheckRecord> {
  const m = await crosscheckMeeting(db, input.meetingId, input.url);
  if (input.pdf.byteLength === 0 || input.pdf.byteLength > MAX_CROSSCHECK_PDF_BYTES) {
    throw new CrosscheckInputError(`pdf must be 1..${MAX_CROSSCHECK_PDF_BYTES} bytes`);
  }
  if (input.text.length > MAX_CROSSCHECK_TEXT_CHARS) {
    throw new CrosscheckInputError(`text over ${MAX_CROSSCHECK_TEXT_CHARS} characters`);
  }
  const head = new TextDecoder().decode(input.pdf.subarray(0, 5));
  if (head !== "%PDF-") throw new CrosscheckInputError("pdf is not a PDF file");
  const snap = await storeUploadedSnapshot(
    db,
    bucket,
    {
      source: AGENDA_CROSSCHECK_SOURCE,
      sourceUrl: input.url,
      filename: `${m.tenant.replace(/[^a-zA-Z0-9.-]+/g, "_").slice(0, 60)}-${m.vendor_event_id.replace(/[^0-9a-zA-Z]+/g, "_").slice(0, 20)}.pdf`,
      contentType: input.contentType || "application/pdf",
    },
    input.pdf.slice().buffer,
    now,
  );
  const [items, key] = await db.batch([
    db
      .prepare(
        `SELECT item_number, title, section FROM agenda_items
         WHERE meeting_id = ? AND superseded_at IS NULL ORDER BY sequence, id`,
      )
      .bind(m.id),
    db.prepare(`SELECT ${treeKeySql("?1")} k`).bind(m.id),
  ]);
  type ItemRow = { item_number: string | null; title: string; section: string | null };
  const rows = (items as { results?: ItemRow[] } | undefined)?.results ?? [];
  const treeKey = String(
    ((key as { results?: { k: string }[] } | undefined)?.results ?? [])[0]?.k ?? "0:0",
  );
  const tree = await rawTreeNumbers(db, bucket, m.id);
  const checked = rows.map((r) => ({
    itemNumber: r.item_number,
    title: r.title,
    section: r.section,
  }));
  const read = crosscheckAgenda(checked, input.text, tree.numbers, tree.tree);
  // Only a tree that could be a template costs the tenant lookup: every row unprinted, or blanks.
  const maybeTemplate =
    read.verdict !== "unreadable" &&
    checked.length > 0 &&
    (read.found === 0 || checked.some((i) => hasTemplateBlank(i.title)));
  const repeated = maybeTemplate
    ? await repeatedTenantTitles(
        db,
        m.id,
        checked.filter((i) => !hasTemplateBlank(i.title)).map((i) => i.title),
      )
    : new Set<string>();
  const result: CrosscheckResult = {
    ...read,
    verdict: templateVerdict(checked, read, repeated),
  };
  const sectionOnly = sectionOnlyTopics(checked, tree.tree);
  await recordFlowRun(db, {
    flow: AGENDA_CROSSCHECK_FLOW,
    subjectId: `meeting:${m.id}`,
    status: result.verdict,
    method: "pdf",
    detail: {
      snapshotId: snap.snapshotId,
      url: input.url,
      treeKey,
      treeSnapshotId: tree.snapshotId,
      items: result.items,
      found: result.found,
      missing: result.missing.slice(0, MAX_MISSING_LISTED).map((x) => ({
        number: x.itemNumber,
        title: x.title.slice(0, 120),
        reason: x.reason,
      })),
      missingCount: result.missing.length,
      pdfNumbersNotInTree: result.pdfNumbersNotInTree.slice(0, MAX_LISTED),
      pdfNumbersNotInTreeCount: result.pdfNumbersNotInTree.length,
      sectionOnly: sectionOnly
        .slice(0, MAX_LISTED)
        .map((x) => ({ number: x.number, title: x.title.slice(0, 120) })),
      sectionOnlyCount: sectionOnly.length,
    },
  });
  return { ...result, snapshotId: snap.snapshotId, duplicate: snap.duplicate, treeKey };
}

/**
 * Every outline number of the meeting's raw CivicClerk tree, and its rows' names and text, read
 * from R2: the response its latest successful items read stored (flow agenda_items_load).
 * Sections and rows the parser does not keep are printed on the agenda too. Empty (only the
 * items' own numbers count, no line is excused by the tree's text) when that file cannot be read.
 */
async function rawTreeNumbers(
  db: D1Database,
  bucket: R2Bucket,
  meetingId: number,
): Promise<{ snapshotId: number | null; numbers: string[]; tree: CrosscheckTree | null }> {
  const row = await db
    .prepare(
      `SELECT s.id, s.r2_key FROM flow_runs f
       JOIN source_snapshots s ON s.id = json_extract(f.detail, '$.snapshotId')
       WHERE f.flow = ? AND f.subject_id = ? AND f.status = 'loaded' AND f.method = 'items'
       ORDER BY f.id DESC LIMIT 1`,
    )
    .bind(AGENDA_ITEMS_FLOW, `meeting:${meetingId}`)
    .first<{ id: number; r2_key: string }>();
  const none = { snapshotId: null, numbers: [], tree: null };
  if (!row) return none;
  try {
    const obj = await bucket.get(row.r2_key);
    if (!obj) return none;
    const raw = await obj.text();
    return {
      snapshotId: row.id,
      numbers: civicClerkOutlineNumbers(raw),
      tree: civicClerkTreeText(raw),
    };
  } catch {
    return none;
  }
}

/** A PDF the script could not fetch or read (robots, a wall, not a PDF, too large). */
export async function recordAgendaCrosscheckFailure(
  db: D1Database,
  input: CrosscheckFailureInput,
): Promise<void> {
  const m = await crosscheckMeeting(db, input.meetingId, input.url);
  if (!/^[a-z0-9_:.-]{1,60}$/i.test(input.reason)) {
    throw new CrosscheckInputError(
      "reason must be a short token (http_404, robots, too_large, ...)",
    );
  }
  await recordFlowRun(db, {
    flow: AGENDA_CROSSCHECK_FLOW,
    subjectId: `meeting:${m.id}`,
    status: "fetch_failed",
    method: "pdf",
    failureReason: input.reason,
    detail: { url: input.url.slice(0, 500) },
  });
}

/** Validates the body of `POST /admin/agenda-items/crosscheck`. */
export function parseCrosscheckPost(
  body: unknown,
):
  | { ok: true; kind: "pdf"; input: CrosscheckInput }
  | { ok: true; kind: "failure"; input: CrosscheckFailureInput }
  | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const meetingId = b.meeting_id;
  if (typeof meetingId !== "number" || !Number.isInteger(meetingId) || meetingId < 1) {
    return { ok: false, error: "meeting_id must be a positive integer" };
  }
  if (typeof b.url !== "string" || !/^https:\/\//.test(b.url) || b.url.length > 2000) {
    return { ok: false, error: "url must be an https URL" };
  }
  if (b.failure !== undefined) {
    if (typeof b.failure !== "string") return { ok: false, error: "failure must be a string" };
    return { ok: true, kind: "failure", input: { meetingId, url: b.url, reason: b.failure } };
  }
  if (typeof b.pdf_base64 !== "string" || b.pdf_base64.length === 0) {
    return { ok: false, error: "pdf_base64 (or failure) is required" };
  }
  if (b.pdf_base64.length > Math.ceil(MAX_CROSSCHECK_PDF_BYTES / 3) * 4 + 4) {
    return { ok: false, error: `pdf over ${MAX_CROSSCHECK_PDF_BYTES} bytes` };
  }
  if (typeof b.text !== "string") return { ok: false, error: "text must be a string" };
  let pdf: Uint8Array;
  try {
    const bin = atob(b.pdf_base64);
    pdf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) pdf[i] = bin.charCodeAt(i);
  } catch {
    return { ok: false, error: "pdf_base64 is not base64" };
  }
  return {
    ok: true,
    kind: "pdf",
    input: {
      meetingId,
      url: b.url,
      contentType: typeof b.content_type === "string" ? b.content_type.slice(0, 200) : "",
      pdf,
      text: b.text,
    },
  };
}

export interface AgendaCrosscheckStatus {
  /** CivicClerk meetings the cross-check reads: live items, a published agenda, already held. */
  meetings: number;
  /** Their latest verdict for the current tree; stale = a verdict for an older tree. */
  match: number;
  mismatch: number;
  /** An unedited template tree (isTemplateTree): held, and not a parser or matcher defect. */
  template: number;
  unreadable: number;
  stale: number;
  unchecked: number;
  /** Meetings whose latest run is a fetch failure, by reason. */
  fetchFailed: Record<string, number>;
  /** Live items the gate lets through, by platform. */
  publishableItems: Record<string, number>;
}

/** Read-only counts for the cross-check and the publishing gate. */
export async function agendaCrosscheckStatus(
  db: D1Database,
  now: Date = new Date(),
): Promise<AgendaCrosscheckStatus> {
  const today = now.toISOString().slice(0, 10);
  const [verdicts, failures, publishable] = await db.batch([
    db
      .prepare(
        `SELECT CASE WHEN f.id IS NULL THEN 'unchecked'
                   WHEN json_extract(f.detail, '$.treeKey') <> ${treeKeySql("m.id")}
                     OR json_extract(f.detail, '$.url') IS NOT m.agenda_url THEN 'stale'
                   ELSE f.status END k, COUNT(*) n
       FROM meetings m JOIN meeting_sources s ON s.id = m.meeting_source_id
       LEFT JOIN flow_runs f ON f.id = ${latestVerdictSql("m.id")}
       WHERE m.platform = 'civicclerk' AND m.agenda_url IS NOT NULL AND s.status <> 'shared'
         AND m.meeting_date <= ?1
         AND EXISTS (SELECT 1 FROM agenda_items i WHERE i.meeting_id = m.id
                       AND i.superseded_at IS NULL)
       GROUP BY k`,
      )
      .bind(today),
    db.prepare(
      `SELECT f.failure_reason k, COUNT(*) n FROM flow_runs f
       WHERE f.flow = '${AGENDA_CROSSCHECK_FLOW}' AND f.status = 'fetch_failed'
         AND f.id = (SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = f.flow
                       AND f2.subject_id = f.subject_id AND f2.method IS NOT 'carried')
       GROUP BY k`,
    ),
    db.prepare(
      `SELECT i.platform k, COUNT(*) n FROM agenda_items i
       WHERE ${agendaItemPublishableSql("i")} GROUP BY i.platform`,
    ),
  ]);
  const rows = (r: unknown) =>
    ((r as { results?: { k: string | null; n: number }[] } | undefined)?.results ?? []) as {
      k: string | null;
      n: number;
    }[];
  const v = Object.fromEntries(rows(verdicts).map((r) => [r.k ?? "unknown", Number(r.n)]));
  const n = (k: string) => v[k] ?? 0;
  return {
    meetings: Object.values(v).reduce((a, b) => a + b, 0),
    match: n("match"),
    mismatch: n("mismatch"),
    template: n("template"),
    unreadable: n("unreadable"),
    stale: n("stale"),
    unchecked: n("unchecked"),
    fetchFailed: Object.fromEntries(rows(failures).map((r) => [r.k ?? "unknown", Number(r.n)])),
    publishableItems: Object.fromEntries(
      rows(publishable).map((r) => [r.k ?? "unknown", Number(r.n)]),
    ),
  };
}

/**
 * The hours (UTC, "HH:MM") the cross-check leaves to the daily backup (04:00, which can take D1
 * offline for some minutes) and the nightly public files (from 04:45): it neither starts nor goes on.
 */
export const CROSSCHECK_QUIET_UTC = { from: "03:45", to: "06:45" } as const;

export function inCrosscheckQuietHours(now: Date): boolean {
  const at = now.toISOString().slice(11, 16);
  return at >= CROSSCHECK_QUIET_UTC.from && at < CROSSCHECK_QUIET_UTC.to;
}

/**
 * Whether a fetch outcome (scripts/lib/polite-fetch.mjs) is the vendor refusing us: a wall, or a
 * 401, 403 or 429. A URL robots.txt disallows was never asked for, so it is recorded, not a refusal.
 */
export function isCrosscheckRefusal(outcome: string): boolean {
  return /^(wall_.*|http_(401|403|429))$/.test(outcome);
}

/** Meeting ids from an --ids file: whole numbers apart by spaces or lines, in order, each once. */
export function parseMeetingIds(text: string): number[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) throw new CrosscheckInputError("no meeting ids in it");
  const bad = words.find((w) => !/^[1-9]\d{0,14}$/.test(w));
  if (bad !== undefined)
    throw new CrosscheckInputError(`"${bad.slice(0, 40)}" is not a meeting id`);
  return [...new Set(words.map(Number))];
}

export interface CrosscheckRunTotals {
  meetings: number;
  match: number;
  mismatch: number;
  template?: number;
  unreadable: number;
  noAnswer: number;
  failures: Record<string, number>;
}

/** The last line a cross-check run prints. A problem: refused, the vendor down, or our own errors. */
export function crosscheckReport(run: {
  now: Date;
  minutes: number;
  due: number;
  totals: CrosscheckRunTotals;
  /** Why it ended early: max_minutes, quiet_hours, vendor_down, db_busy, refused:<outcome>. */
  stopped: string | null;
}): { line: string; problem: boolean } {
  const { totals: t, stopped } = run;
  const errors = t.failures["script_error"] ?? 0;
  const problems = [
    ...(stopped?.startsWith("refused:") ? [`the vendor refused us (${stopped.slice(8)})`] : []),
    ...(stopped === "vendor_down" ? ["the vendor did not answer"] : []),
    ...(stopped === "db_busy" ? ["the database was busy, so the run stopped"] : []),
    ...(errors > 0 ? [`${errors} meetings failed in our own code or api`] : []),
  ];
  const failed = Object.entries(t.failures).map(([k, n]) => `${k} ${n}`);
  const line =
    `${problems.length > 0 ? `PROBLEM ${problems.join("; ")}. ` : ""}` +
    `agenda check ${run.now.toISOString().slice(0, 16)}Z, ${Math.round(run.minutes)} min: ` +
    `${t.meetings} of ${run.due} due read; match ${t.match}, mismatch ${t.mismatch}, ` +
    `template ${t.template ?? 0}, unreadable ${t.unreadable}, no answer ${t.noAnswer}` +
    `${failed.length > 0 ? `; not read: ${failed.join(", ")}` : ""}` +
    `${stopped === "max_minutes" || stopped === "quiet_hours" ? `; stopped at ${stopped}, the rest is due next time` : ""}`;
  return { line, problem: problems.length > 0 };
}
