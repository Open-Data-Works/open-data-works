// Is this packet page the first page of the minutes of one given date? Pure functions, tested by
// minutes-text.test.mjs. Text comes from pdftotext (one string per page).
const MONTHS =
  "january february march april may june july august september october november december".split(
    " ",
  );
/** How much of a page counts as its top, in characters after folding spaces. */
const TOP = 900;
/** A running head: the first line or two. */
const HEAD = 80;

export const fold = (s) => s.replace(/\s+/g, " ").trim();

/** The ways a page writes 2026-05-07: "May 7, 2026", "7th day of May", "5/7/26", "05.07.2026". */
export function datePattern(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const mon = `${MONTHS[m - 1].slice(0, 3)}(?:${MONTHS[m - 1].slice(3)}|t)?\\.?`;
  const yr = `(?:${y}|${String(y).slice(2)})`;
  return new RegExp(
    // A year that follows must be this one.
    `\\b${mon} ?0?${d}(?:st|nd|rd|th)?(?![\\da-z])(?!,? ?(?:19|20)(?!${String(y).slice(2)})\\d\\d)` +
      `|\\b0?${d}(?:st|nd|rd|th)? (?:day )?(?:of )?${mon},? ?${y}\\b` +
      `|\\b0?${m}[/.-]0?${d}[/.-]${yr}\\b`,
    "i",
  );
}

/** Words of a meeting that has happened: an agenda lists "Call to order", minutes say "called". */
const HELD = [
  /\b(?:was |were )?called (?:the |this |to )[^.]{0,80}\border\b|\bcalled to order\b/i,
  /\b(?:members?|council ?members?|commissioners?|trustees|selectmen|supervisors|staff|also|others?|those) (?:were )?(?:present|absent|in attendance|attending)\b|\bpresent ?:|\babsent ?:|\bin attendance\b/i,
  /\bmoved\b|\bmotion (?:was )?(?:made|by|carried|passed|to)\b|\bseconded\b|\bmade (?:a|the) motion\b/i,
  /\bmet in (?:regular|special|open)\b|\bmeeting (?:was held|convened|opened|came to order)\b/i,
  /\bled the pledge\b|\bpledge of allegiance was\b|\bgave the invocation\b/i,
  /\b(?:ayes?|yeas?|nays?|all in favor|unanimous(?:ly)?)\b/i,
];

const ANY_DATE = new RegExp(
  `\\b(?:${MONTHS.join("|")}) \\d{1,2}(?:st|nd|rd|th)?,? \\d{4}\\b|\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b`,
  "i",
);
/** Text that ends in "Approve Minutes from the Board Meeting (", just before a date. */
const APPROVES = /\b(?:approv\w*|accept\w*|adopt\w*)\b[^.]{0,30}\bminutes\b[^.]{0,60}$/i;

/** Another body's heading (a library board's minutes sit in many packets), unless it is `board`. */
const OTHER_BODY =
  /\b(library|planning|zoning|parks?|recreation|housing|airport|school|cemetery|historic\w*|appeals|adjustment|health|ditch|personnel|finance|museum|tourism|arts)\b(?:(?!\b(?:city|town|village|county|township)\b)[^.]){0,30}\b(?:board|commission|committee|council|directors|trustees)\b/i;
const otherBody = (heading, board) => {
  const m = OTHER_BODY.exec(heading);
  return m !== null && !board.toLowerCase().includes(m[1].toLowerCase());
};
/** A ruling on a case tells of a past meeting too. */
const RULING = /\bfindings of fact\b|\bbe it (?:ordered|ordained|resolved)\b/i;

/**
 * The first page (1-based) that opens the minutes of `iso`, or null. The date must be in the top
 * of the page, no later meeting's date before it (that is the packet's own heading), and two kinds
 * of past-tense meeting words, or one with the word "minutes" in the top, must follow.
 */
export function findMinutesPage(pages, iso, packetIso, board = "") {
  const date = datePattern(iso);
  const packet = datePattern(packetIso);
  for (let i = 0; i < pages.length; i++) {
    const text = fold(pages[i]);
    const top = text.slice(0, TOP);
    const at = date.exec(top);
    if (!at) continue;
    const own = packet.exec(top);
    // "Minutes of May 7" on the packet's own agenda or a cover memo comes after its own date.
    if (own && own.index < at.index) continue;
    // A line that approves this date's minutes, under another date's heading: that other meeting's.
    if (ANY_DATE.test(top.slice(0, at.index)) && APPROVES.test(top.slice(0, at.index))) continue;
    // A running head with another date ("Council Committee Minutes May 12, 2026"), then a list of
    // coming events with ours: a page of that other meeting's minutes.
    const head = ANY_DATE.exec(top.slice(0, HEAD));
    if (
      head &&
      at.index >= HEAD &&
      !date.test(head[0]) &&
      /\bminutes\b/i.test(top.slice(0, head.index))
    )
      continue;
    if (RULING.test(top) || otherBody(top.slice(0, at.index + at[0].length + 80), board)) continue;
    const says = /\bminutes\b/i.test(top);
    // An agenda line "approve the minutes of May 7" is about the minutes, not the minutes.
    const about =
      /\b(?:approv\w*|accept\w*|adopt\w*|consider\w*|review)\b[^.]{0,60}\bminutes\b/i.exec(top);
    const held = HELD.filter((re) => re.test(text + " " + fold(pages[i + 1] ?? "").slice(0, TOP)));
    const here = HELD.filter((re) => re.test(text));
    if (about && about.index < at.index && here.length < 3) continue;
    // An ordinance's record of its vote has a date, a motion and a second too: the page must also
    // say it is minutes, or that the meeting was called to order or met.
    const opens = says || HELD[0].test(text) || HELD[3].test(text);
    if (opens && (here.length >= 2 || (says && here.length >= 1 && held.length >= 2)))
      return { page: i + 1, says_minutes: says, signs: here.length };
  }
  return null;
}

/** Pages with almost no text: a scan we cannot read without OCR. */
export const scannedPages = (pages) => pages.filter((p) => fold(p).length < 40).length;
