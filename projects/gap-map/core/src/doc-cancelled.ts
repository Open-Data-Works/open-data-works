/**
 * Whether a meeting document's page 1 says the meeting on `date` was cancelled (tasks/odw-v-
 * meeting-flags). UNDER TEST: nothing writes a flag from it. scripts/agenda-pdf-cancelled.mjs runs
 * it over stored agenda PDFs for a blind check (docs/audits/meeting-flags-2026-12-22).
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
import { namedDays } from "./meeting-flags.js";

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
/** Beside the words: another meeting, or a condition ("If the meeting is cancelled ..."). */
const NOT_THIS_RE =
  /\b(?:if|unless|when|in\s+the\s+event|should|previous(?:ly)?|last|next|future|replac\w+|reschedul\w+\s+from|instead\s+of|in\s+lieu\s+of|discuss\w*|consider\w*|approv\w*|motion)\b[^.]*$/i;

/** The words that say so, or null. */
export function docSaysCancelled(pageText: string, date: string): string | null {
  const text = pageText.replace(/\s+/g, " ").trim();
  const head = text.slice(0, HEAD_CHARS);
  const day = date.slice(5);
  if (!namedDays(head).includes(day)) return null;
  const matches = [...head.matchAll(NOTICE_RE), ...head.slice(0, STAMP_CHARS).matchAll(STAMP_RE)];
  for (const m of matches) {
    const before = head.slice(Math.max(0, m.index - NEAR_CHARS), m.index);
    if (NOT_THIS_RE.test(before)) continue;
    const near = `${before}${m[0]}${head.slice(m.index + m[0].length, m.index + m[0].length + NEAR_CHARS)}`;
    const days = namedDays(near);
    if (days.length > 0 && !days.includes(day)) continue;
    return m[0];
  }
  return null;
}
