/**
 * Whether a platform's own record says a meeting was cancelled (tasks/odw-v-meeting-flags, after
 * the 2026-12-22 check of new meetings). The listing parsers (meetings.ts) set `cancelled` with
 * `recordSaysCancelled`; before, each tested its title with one pattern that knew two spellings.
 * In production on 2026-12-22 that pattern
 *   - missed "Cancelation", "CANCELLD", "_CANCELED_", "NOTICEOFCANCELLATION", "... - Cancel" and
 *     Spanish notices, Legistar bodies ("Rules Committee - CANCELLED"), and the "Notice of
 *     Cancellation" document eScribe lists on a meeting it never renames;
 *   - flagged held meetings whose title is a business item ("Request for Cancellation of Taxes").
 * The flag comes from the listing itself, so the next load gives the same answer, and
 * reshapeMeetings applies it to stored rows with no new read.
 *
 * Conservative: a title in a newly read spelling, or a document's label, that names dates must name
 * the meeting's own (titleSaysCancelled has the exception and why). Postponed and
 * rescheduled meetings are not read as cancelled unless the record also says cancelled.
 * @module
 */

const MONTHS = [
  "jan(?:uary)?",
  "feb(?:ruary)?",
  "mar(?:ch)?",
  "apr(?:il)?",
  "may",
  "june?",
  "july?",
  "aug(?:ust)?",
  "sept?(?:ember)?",
  "oct(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?",
];

/**
 * A cancellation word, spelled as platforms' clerks spell it: cancelled, canceled, cancellled,
 * cancelld, cancele, cancellation, cancelation, cxld, cancelada, cancelación. It may run on from
 * the word before it ("NOTICEOFCANCELLATION", "2026CANCELED").
 */
const CANCEL_WORD =
  "(?:cancel{1,3}(?:ed|d|ation|e)(?![a-z])|cxld(?![a-z])|cancelad[oa](?![a-z])|cancelaci[oó]n(?![a-z]))";
const CANCEL_WORD_RE = new RegExp(CANCEL_WORD, "i");
/** The plural names a schedule or a page section as often as a meeting: only "Meeting Cancellations". */
const MEETING_CANCELLATIONS_RE = /\bmeeting cancel{1,2}ations\b/i;
/** "Cancel" alone counts only as a label: "CANCEL - Sewer Committee", "May 2026 - Cancel", "Cancel Notice". */
const CANCEL_LABEL_RE =
  /^\W*cancel\s*[-–—:]|[-–—:]\s*cancel\W*$|\bcancel notice\b|\bnotice to cancel\b/i;

/** Words for a meeting or the body that holds it. */
const MEETING_WORDS =
  "(?:meetings?|hearings?|sessions?|workshops?|boards?|commissions?|(?:sub)?committees?|councils?|authorit(?:y|ies)|reuni[oó]n)";

/**
 * The cancellation of a thing, which a held meeting takes up: "Request for Cancellation of Taxes",
 * "Public hearing on cancellation of franchise agreement". Up to three words may stand between. Not
 * when the phrase goes on to name a meeting or its body: "Cancellation of Tax Board Meeting".
 */
const CANCELLED_THING_RE = new RegExp(
  // The words between never name a meeting, its body or a reason: "Cancellation of Board of
  // Elections", "Cancellation of Meeting Due to Election".
  `\\bcancel{1,2}ations?\\s+of\\s+(?:(?!(?:${MEETING_WORDS}|due|for|because)\\b)(?=[\\w'&-]*\\w)[\\w'&-]+\\s+){0,3}?` +
    "(?:tax(?:es)?|assessments?|contracts?|agreements?|leases?|franchises?|warrants?|che(?:ck|que)s|bonds?|debts?|liens?|permits?|licen[cs]es?|polic(?:y|ies)|easements?|elections?|encumbrances?|purchase orders?)\\b" +
    `(?!(?:[\\s,/]+(?!(?:at|between|by|for|from|on|per|to|with)\\b)[\\w'&]+){0,4}?[\\s,/]+${MEETING_WORDS}\\b)`,
  "gi",
);

const pad = (n: number) => String(n).padStart(2, "0");

/** The full dates a title or label names, as YYYY-MM-DD ("November 9, 2026", "11.18.25", "2026-11-09"). */
function fullDates(text: string): string[] {
  const out: string[] = [];
  const add = (y: string, m: number, d: string) => {
    const day = Number(d);
    if (m >= 1 && m <= 12 && day >= 1 && day <= 31)
      out.push(`${y.length === 2 ? `20${y}` : y}-${pad(m)}-${pad(day)}`);
  };
  MONTHS.forEach((name, i) => {
    const re = new RegExp(
      `(?<![a-z])${name}\\.?\\s{0,3}(\\d{1,2})(?:st|nd|rd|th)?,?\\s{1,3}(\\d{4})(?!\\d)`,
      "gi",
    );
    for (const m of text.matchAll(re)) add(m[2]!, i + 1, m[1]!);
  });
  for (const m of text.matchAll(/(?<!\d)(\d{4})([-/. ])(\d{1,2})\2(\d{1,2})(?!\d)/g))
    add(m[1]!, Number(m[3]), m[4]!);
  for (const m of text.matchAll(/(?<![\d./-])(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/g))
    add(m[4]!, Number(m[1]), m[3]!);
  return out;
}

/**
 * The days a text names, as MM-DD, with or without a year: the full dates, "November 4", "4 November
 * 2026", "11/4", "11-4", "20261104".
 */
export function namedDays(text: string): string[] {
  const out = fullDates(text).map((d) => d.slice(5));
  const add = (m: number, day: number) => {
    if (m >= 1 && m <= 12 && day >= 1 && day <= 31) out.push(`${pad(m)}-${pad(day)}`);
  };
  MONTHS.forEach((name, i) => {
    const after = new RegExp(`(?<![a-z])${name}\\.?\\s{0,3}(\\d{1,2})(?!\\d)`, "gi");
    const before = new RegExp(
      `(?<![\\d/.-])(\\d{1,2})(?:st|nd|rd|th)?\\s{1,3}(?:of\\s)?${name}(?![a-z])`,
      "gi",
    );
    for (const m of text.matchAll(after)) add(i + 1, Number(m[1]));
    // "November 4 December" names November 4, not 4 December.
    for (const m of text.replace(after, " ").matchAll(before)) add(i + 1, Number(m[1]));
  });
  for (const m of text.matchAll(/(?<![\d/.-])(\d{1,2})[-/.](\d{1,2})(?![\d/]|[-.]\d)/g))
    add(Number(m[1]), Number(m[2]));
  for (const m of text.matchAll(/(?<!\d)20\d{2}(\d{2})(\d{2})(?!\d)/g))
    add(Number(m[1]), Number(m[2]));
  // "11042026", "110426", "11 04 2026".
  for (const m of text.matchAll(/(?<!\d)(\d{2})(\d{2})(?:20)?\d{2}(?!\d)/g))
    add(Number(m[1]), Number(m[2]));
  for (const m of text.matchAll(/(?<!\d)(\d{1,2}) (\d{1,2}) (?:20)?\d{2}(?!\d)/g))
    add(Number(m[1]), Number(m[2]));
  return out;
}

/** The months a text names in words (1-12). "may" is a month only beside a number: "may be cancelled". */
export function namedMonths(text: string): number[] {
  return MONTHS.flatMap((name, i) => {
    const re =
      i === 4 ? /(?<![a-z])may\.?\s{1,3}\d/i : new RegExp(`(?<![a-z])${name}(?![a-z])`, "i");
    return re.test(text) ? [i + 1] : [];
  });
}

/**
 * Whether the text's dates leave room for the meeting on `date`: it names no date, or it names
 * this one. The same month and day in another year is a year typo ("01.01.25" on a January 1, 2026
 * meeting). With no day named, a month named in words must be the meeting's.
 */
function datesAllow(text: string, date: string): boolean {
  const days = namedDays(text);
  if (days.length > 0) return days.includes(date.slice(5));
  const months = namedMonths(text);
  return months.length === 0 || months.includes(Number(date.slice(5, 7)));
}

/** Underscores as spaces ("*OML_CANCELED_March 4, 2026"), runs of white space as one. */
const plain = (text: string) => text.replace(/[_\s]+/g, " ").trim();

/**
 * The spellings the parsers have always read ("cancelled", "canceled", "cancellation" as words of
 * their own). A title in one of them stays flagged whatever dates it names: on the stored rows, the
 * other date is mostly the next meeting's ("Cancelled. Next meeting January 6, 2027"), a posting
 * date or a new date, so the date test would have dropped about 140 flags, most of them right.
 */
const PLAIN_CANCELLED_RE = /\bcancel(?:l?ed|lation)\b/i;

/** The line without the things a held meeting cancels, or null when no cancellation is left. */
function cancellation(line: string): string | null {
  const rest = line.replace(CANCELLED_THING_RE, " ");
  return CANCEL_WORD_RE.test(rest) ||
    MEETING_CANCELLATIONS_RE.test(rest) ||
    CANCEL_LABEL_RE.test(rest)
    ? rest
    : null;
}

const MONTH_WORD = `(?:${MONTHS.join("|")})(?![a-z])\\.?`;
/**
 * A word that may stand between "no" and "meeting": a body, "regular", "scheduled", a month with its
 * day and year. Not a word that makes it something else the meeting lacks ("no agenda for this
 * meeting", "no workshop prior to the council meeting", "no public comment meeting"), another way
 * to meet ("no in-person meeting"), "a no business meeting", or a number ("TIRZ No IV Meeting").
 */
const NO_MEETING_WORD =
  `(?:${MONTH_WORD}(?:\\s\\d{1,2}(?:st|nd|rd|th)?,?)?(?:\\s\\d{4},?)?\\s|` +
  "(?!(?:agendas?|quorum|longer|minutes|video|audio|public|comments?|vot(?:e|ing)|action|business|" +
  "items?|new|in|virtual|physical|remote|live|online|zoom|hybrid|teams|webex|electronic|telephonic|" +
  "recordings?|broadcast|stream(?:ing)?|parking|kill|one|two|three|four|five|six|seven|eight|nine|ten|" +
  "[a-h]|first|second|third|fourth|at|for|from|on|or|during|prior|the|this|to|" +
  "with|[ivx]+|cancel\\w*)(?![a-z]))[a-z][\\w'&/]*,?\\s)";
/**
 * "No Meeting", "NO JULY 2026 BOA MEETING", "There will be no Planning Board meeting". Not "Zoning
 * Board No Meeting Agenda": an agenda is missing, and most of those meetings have minutes.
 */
const NO_MEETING_RE = new RegExp(
  `(?<![a-z0-9])no\\s(${NO_MEETING_WORD}{0,8}?)meetings?(?![a-z])` +
    "(?!\\s(?:agendas?|minutes|packets?|materials?|documents?|videos?|recordings?|links?|room|space|" +
    "summar(?:y|ies)|attachments?|transcripts?|notes?|next|(?:on|in|during)\\s(?:the\\s)?" +
    `(?!${MONTH_WORD}|\\d|mon|tues|wednes|thurs|fri|satur|sun|this)[a-z]))`,
  "i",
);
/** "NOT HELD - Parks Committee", "Meeting Not Held", "The Board will not meet on May 19". */
const NOT_HELD_RE =
  /^\W*not held\b|[-–—:(*]\s*not held\b|\bmeeting (?:was |is )?not held\b|\bmeeting did not (?:occur|take place)\b|\bwill not meet(?! at\b| in\b| until\b| before\b| virtual| remote| online)/i;
/** "Not held at City Hall": the place, not the meeting. */
const NOT_HELD_PLACE_RE = /^\W*(?:at|in (?!observance|honou?r|light)|virtually|remotely|online)\b/i;
/** Another gathering the title names: a work session is held when "no regular meeting" is. */
const OTHER_GATHERING_RE =
  /\b(?:sessions?|workshops?|work study|hearings?|retreats?|trainings?|forums?|tours?|town halls?|committee of the whole|joint|organi[sz]ational|special (?:called )?meeting|emergency meeting)\b/i;
/** Where a title goes on to the meeting that is held: "moved to November 18", ". The next meeting". */
const NEXT_MEETING_RE =
  /\bnext\b|;|(?<=\d{4}|[a-z]{5})\.\s|(?:\b(?:meeting )?(?:has been |was |is )?|[-,] )(?:moved|rescheduled|changed|postponed)\b|\bwill (?:now )?(?:meet|be held)\b|(?<=\d|[a-z]{3})[-–—,\s]+(?:the )?(?:regular )?meeting (?=[a-z]+\.? \d|\d)/i;
/** Words that name no particular meeting: "no regular meeting" may leave another one standing. */
const PLAIN_NO_MEETING_RE = new RegExp(`^(?:${MONTH_WORD}|\\d+(?:st|nd|rd|th)?,?|\\s)*$`, "i");

/**
 * Whether a title says there is no meeting on `date`: "Zoning Board - NO MEETING", "No July
 * Meeting", "NOT HELD - Parks Committee". Platforms list these as meetings with an agenda (the
 * notice). The dates that count are those from the words on, up to the next sentence: "Library
 * Board Agenda for August 11 - No Library Board meeting held in July" is an August meeting that
 * was held, and "will not meet on June 23. The next meeting is July 7" is about June 23.
 */
export function titleSaysNoMeeting(title: string | null, date: string): boolean {
  if (!title) return false;
  const line = plain(title);
  const no = NO_MEETING_RE.exec(line);
  const said = no ?? NOT_HELD_RE.exec(line);
  if (!said) return false;
  const rest = `${line.slice(0, said.index)} ${line.slice(said.index + said[0].length)}`;
  if (no) {
    // "Council Meeting (No Planning Commission Meeting)": the council meets.
    if (
      !PLAIN_NO_MEETING_RE.test(no[1]!) &&
      (OTHER_GATHERING_RE.test(rest) || /\bmeeting\b/i.test(line.slice(0, said.index)))
    )
      return false;
  } else {
    if (NOT_HELD_PLACE_RE.test(line.slice(said.index + said[0].length))) return false;
    // "Council Meeting (Executive Session - Not Held)", "Council Meeting - Parks Committee will not meet".
    const before = line.slice(0, said.index);
    const meeting = /\bmeeting\b(.*)/i.exec(before);
    if (
      meeting &&
      (OTHER_GATHERING_RE.test(meeting[1]!) ||
        (/will not meet/i.test(said[0]) && /[a-z]/i.test(meeting[1]!)))
    )
      return false;
  }
  // "February 5 Special Meeting for 02/02/2026 Meeting Not Held": the date right before is the one.
  const before = namedDays(line.slice(Math.max(0, said.index - 12), said.index));
  if (before.length > 0 && !before.includes(date.slice(5))) return false;
  const from = line.slice(said.index);
  const clause = from.split(NEXT_MEETING_RE)[0]!;
  const ownDates = namedDays(clause).length > 0 || namedMonths(clause).length > 0;
  return datesAllow(ownDates ? clause : line, date);
}

/** Whether a meeting's title says the meeting on `date` was cancelled, or that there is none. */
export function titleSaysCancelled(title: string | null, date: string): boolean {
  if (!title) return false;
  if (titleSaysNoMeeting(title, date)) return true;
  const rest = cancellation(plain(title));
  if (rest === null) return false;
  return (
    PLAIN_CANCELLED_RE.test(title.replace(CANCELLED_THING_RE, " ")) ||
    datesAllow(plain(title), date)
  );
}

const CANCELLATION_NOUN = "(?:cancel{1,3}ation|cancelaci[oó]n)";
/**
 * A label that is itself a notice, not a report or item that mentions a cancellation ("Cancelled
 * Checks Report", "Resolution approving cancellation of the interlocal"): it says cancellation
 * (of a meeting, if of anything), or sets the word off at either end, or ties it to a meeting.
 */
const NOTICE_LABEL_RE = new RegExp(
  [
    `${CANCELLATION_NOUN}(?![a-z])(?!\\s+(?:of|de)\\s+[a-z])`,
    `${CANCELLATION_NOUN}\\s+(?:of|de)\\s+(?:${MONTHS.join("|")})(?![a-z])`,
    `${CANCEL_WORD}\\s(?:[^\\s]+\\s){0,8}?${MEETING_WORDS}\\b`,
    `^\\W*${CANCEL_WORD}\\s*(?:[-–—:;,.|]|$)`,
    `${CANCEL_WORD}\\W*(?:\\(pdf\\)\\W*)?$`,
    `${MEETING_WORDS}\\s+(?:(?:is|was|has|been)\\s+){0,2}${CANCEL_WORD}`,
  ].join("|"),
  "i",
);

/** A paper about a cancellation, not a notice of one: "Cancellation Policy", "Tax Cancellation Request". */
const OTHER_PAPER_RE =
  /\b(?:resolutions?|ordinances?|polic(?:y|ies)|reports?|requests?|contracts?|agreements?|che(?:ck|que)s?|warrants?|registers?|projects?|invoices?|permits?)\b/i;

/**
 * Whether the label of a document listed on a meeting is a notice that the meeting on `date` was
 * cancelled. A document can be another meeting's, so its dates always count.
 */
export function labelSaysCancelled(label: string | null, date: string): boolean {
  if (!label) return false;
  const line = plain(label);
  const rest = cancellation(line);
  if (rest === null || OTHER_PAPER_RE.test(line) || !datesAllow(line, date)) return false;
  return (
    NOTICE_LABEL_RE.test(rest) || MEETING_CANCELLATIONS_RE.test(rest) || CANCEL_LABEL_RE.test(rest)
  );
}

/**
 * Whether a body's name carries the cancellation: "Rules Committee - CANCELLED", "NOTICE OF
 * MEETING CANCELLATION". A body is a standing name ("Viewable Agendas & Cancellations"), so the
 * word must be set off at its end, or the name must be a notice's.
 */
const BODY_CANCELLED_RE = new RegExp(
  `[-–—:(]\\s*${CANCEL_WORD}\\W*$|^\\W*notice of (?:meeting )?${CANCEL_WORD}\\W*$`,
  "i",
);

/** What a listing says about one meeting. */
export interface CancellationRecord {
  date: string;
  title?: string | null;
  body?: string | null;
  /** The labels of the documents listed on the meeting. */
  documentLabels?: readonly (string | null)[];
}

/** Whether a platform's listing says the meeting was cancelled: its title, body or a document's label. */
export function recordSaysCancelled(r: CancellationRecord): boolean {
  return (
    titleSaysCancelled(r.title ?? null, r.date) ||
    (!!r.body && BODY_CANCELLED_RE.test(plain(r.body))) ||
    (r.documentLabels ?? []).some((l) => labelSaysCancelled(l, r.date))
  );
}
