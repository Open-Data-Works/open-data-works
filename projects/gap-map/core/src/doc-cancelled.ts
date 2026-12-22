/**
 * Whether a meeting document's page 1 says the meeting on `date` was cancelled (tasks/odw-v-
 * meeting-flags). Nothing writes a flag from it: every load rewrites `meetings.cancelled`.
 * scripts/agenda-pdf-cancelled.mjs runs it over stored agenda PDFs. NOT READY to act on its own: 94 of
 * 100 fresh hits were right, below 95%. It takes a notice about one part of the meeting ("4:00 PM
 * Special Meeting - Cancelled") for the whole (docs/audits/meeting-flags-2026-12-22).
 *
 * Narrower than classifyDocText's `not_held` (meetings-doc-text.ts), which only holds a link back
 * and so also takes postponements and date changes. Conservative:
 *   - the page's head must name the meeting's own day;
 *   - the words must be a notice's ("Notice of Cancellation", "MEETING CANCELLED", "the meeting has
 *     been cancelled") or a stamp in capitals near the top, never "cancelled" about anything else;
 *   - a day named beside the words must be the meeting's: "December 23 meeting cancelled" on the
 *     December 9 agenda is about another meeting.
 * @module
 */
import { namedDays, namedMonths } from "./meeting-flags.js";

/** The head: a notice says so at the top, an agenda's items about other meetings come later. */
const HEAD_CHARS = 700;
/** A lone CANCELLED in capitals counts only this near the top, where a clerk stamps it. */
const STAMP_CHARS = 250;
/** Characters on each side of the words in which a named day must be the meeting's. */
const NEAR_CHARS = 70;

const CANCELLED = "cancel{1,2}ed";
const NOTICE_RE = new RegExp(
  [
    "\\bnotice\\s+of\\s+(?:[a-z]+\\s+){0,4}?cancel{1,2}ation\\b(?!\\s+of\\s+(?!(?:[a-z]+\\s+){0,5}?(?:meetings?|sessions?|hearings?)\\b))",
    "\\b(?:meeting|session)\\s+cancel{1,2}ation(?:\\s+notice)?\\b",
    "\\bcancel{1,2}ation\\s+notice\\b",
    `\\b(?:meeting|session)\\s*[-–—:*(]*\\s*(?:(?:has|have)\\s+been|is|was|will\\s+be)?\\s*${CANCELLED}\\b`,
    `\\b(?:meeting|session)\\b[^.;]{0,90}?\\s(?:has\\s+been|is|was|will\\s+be)\\s+${CANCELLED}\\b`,
  ].join("|"),
  "gi",
);
const STAMP_RE = /(?<![A-Za-z])CANCEL{1,2}ED(?![A-Za-z])/g;
/** Before the words: another meeting, a denial or a condition ("If the meeting is cancelled ..."). */
const NOT_THIS_RE =
  /\b(?:not|never|if|unless|when|in\s+the\s+event|should|previous(?:ly)?|last|next|future|replac\w+|reschedul\w+\s+from|instead\s+of|in\s+lieu\s+of|discuss\w*|consider\w*|approv\w*|motion)\b[^.]*$/i;
/** After the words: "will be cancelled if a quorum is not present". */
const CONDITION_AFTER_RE = /^[^.]{0,40}?\b(?:if|unless|should|in\s+the\s+event)\b/i;
/** A thing, not a meeting: "Notice of Contract Cancellation", "CANCELLED WARRANTS", "ITEM 5 CANCELED". */
const THING =
  "(?:contracts?|agreements?|leases?|warrants?|che(?:ck|que)s?|bonds?|permits?|licen[cs]es?|polic(?:y|ies)|insur\\w+|tax(?:es)?|purchase\\s+orders?|projects?|events?|items?(?:\\s+\\w{1,3})?)";
const THING_BESIDE_RE = new RegExp(
  `\\b${THING}\\W*cancel\\w*|\\bcancel\\w*(?:\\s+notice)?\\s+(?:from\\s+|of\\s+)?${THING}\\b`,
  "i",
);
/** One part of a meeting. It counts only when the row is that part ("Work Session"). */
const PART_RE =
  /\b(work(?:\s+|-)?(?:session|shop)|(?:executive|closed|study|special|pre-?\w*)\s+session|(?:public\s+)?hearing)s?\W*(?:(?:has|have|is|was|will)\s+(?:been\s+|be\s+)?)?cancel/i;
/** A body named as the one whose meeting is cancelled. */
const BODY_RE =
  /((?:[A-Z][\w&'’.-]*\s+){1,5}(?:Board|Commission|Committee|Council|Authority|BOARD|COMMISSION|COMMITTEE|COUNCIL|AUTHORITY))\s+(?:(?:regular|special)\s+)?(?:meeting|MEETING)\s+(?:(?:has|have|is|was|will)\s+(?:been\s+|be\s+)?)?cancel/i;
const ORDINAL_DAY_RE = /\b(\d{1,2})(?:st|nd|rd|th)\b/gi;

const words = (t: string) =>
  new Set(
    (t.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter(
      (w) =>
        !/^(?:the|and|for|city|town|county|village|township|regular|special|meeting|board|commission|committee|authority)$/.test(
          w,
        ),
    ),
  );

/** `text` from the last day it names on, the nearest to the words that follow; all of it if none. */
function fromNearestDay(text: string): { days: string[]; tail: string } {
  const parts = text.split(" ");
  for (let i = parts.length - 1; i >= 0; i--) {
    const tail = parts.slice(i).join(" ");
    const days = namedDays(tail);
    if (days.length > 0) return { days, tail };
  }
  return { days: [], tail: text };
}

/** Whether what stands around the words is about the meeting on `date`. */
function isThisMeeting(said: string, after: string, date: string): boolean {
  const day = date.slice(5);
  const { days, tail } = fromNearestDay(said);
  if (days.length > 0 && !days.includes(day)) return false;
  // "January meeting cancelled", "the 23rd meeting is cancelled": another one, with no full day.
  if (namedMonths(tail).some((m) => m !== Number(date.slice(5, 7)))) return false;
  if ([...tail.matchAll(ORDINAL_DAY_RE)].some((m) => Number(m[1]) !== Number(date.slice(8))))
    return false;
  if (days.length > 0) return true;
  const later = namedDays(after);
  return later.length === 0 || later.includes(day);
}

/**
 * The words that say so, or null. `listed` is the row's title and body: with it, a notice about one
 * part of the meeting ("work session") or another body's meeting is told apart.
 */
export function docSaysCancelled(pageText: string, date: string, listed = ""): string | null {
  const text = pageText.replace(/\s+/g, " ").trim();
  const head = text.slice(0, HEAD_CHARS);
  if (!namedDays(head).includes(date.slice(5))) return null;
  const matches = [...head.matchAll(NOTICE_RE), ...head.slice(0, STAMP_CHARS).matchAll(STAMP_RE)];
  for (const m of matches) {
    const end = m.index + m[0].length;
    const before = head.slice(Math.max(0, m.index - NEAR_CHARS), m.index);
    const after = head.slice(end, end + NEAR_CHARS);
    const said = `${before}${m[0]}`;
    if (NOT_THIS_RE.test(before) || /\bnot\b/i.test(m[0])) continue;
    if (CONDITION_AFTER_RE.test(after)) continue;
    if (THING_BESIDE_RE.test(`${said}${after.slice(0, 30)}`)) continue;
    const part = PART_RE.exec(said)?.[1];
    if (part && !listed.toLowerCase().includes(part.toLowerCase().replace(/\s+/g, " "))) continue;
    const body = BODY_RE.exec(said)?.[1];
    if (body && listed.trim()) {
      const own = words(listed);
      const named = [...words(body)];
      if (named.length > 0 && !named.some((w) => own.has(w))) continue;
    }
    if (!isThisMeeting(said, after, date)) continue;
    return m[0];
  }
  return null;
}
