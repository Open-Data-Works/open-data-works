// The board and the link text of an own-website meeting, as shown to the public: the one reading of
// page_meeting_extractions.body and .title every public surface uses. The board is what the page's
// heading names, so it can differ from the document's (PAGE_BODY_CHECK).
import { rowBody } from "./meetings-page.js";

/**
 * The blind check behind showing the board: 80 rows with a board drawn from all page-v18 rows with an
 * agenda or minutes link, read against the document
 * (docs/audits/own-website-board-names-2026-12-23.md).
 */
export const PAGE_BODY_CHECK = {
  checkedOn: "2026-12-23",
  correct: 55,
  judged: 58,
  unsettled: 5,
  notOpened: 17,
} as const;

const MONTH =
  "(?:january|february|march|april|may|june|july|august|september|october|november|december)";
/** Page words before a board's name: "Archived", "Links to", "View the 2026", "April 2026 –". */
const PAGE_LEAD_RE = new RegExp(
  `^(?:archived?|approved|draft|links?\\s+to|view(?:\\s+the)?|${MONTH}\\s+(?:19|20)\\d{2}|(?:19|20)\\d{2}|[-–—:|,])(?:\\s+|$)`,
  "i",
);
/** Words of a page's list of documents: a "board" holding one is a heading, not a name. */
const DOCUMENT_WORD_RE = /\b(?:agendas?|minutes|packets?)\b/i;

/**
 * The board to show for a row, or null: the heading's name without page words, and none when the
 * row's own link text names another board ("Water and Sewer Committee Meeting" under "City Council").
 */
export function publicPageBody(body: string | null, title: string | null): string | null {
  let name = (body ?? "").replace(/\s+/g, " ").trim();
  for (let next = name.replace(PAGE_LEAD_RE, ""); next !== name; ) {
    name = next;
    next = name.replace(PAGE_LEAD_RE, "");
  }
  if (name === "" || DOCUMENT_WORD_RE.test(name)) return null;
  return rowBody(name, title ?? "").body;
}

/** The text of the row's link as the page shows it, on one line. */
export function publicPageTitle(title: string | null): string | null {
  return (title ?? "").replace(/\s+/g, " ").trim() || null;
}
