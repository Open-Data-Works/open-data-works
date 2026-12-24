/**
 * Document-text check for self-hosted meeting rows (tasks/odw-meetings-doc-text-check, after
 * page-v13). A site can link the wrong document under a name that fits its row: Port Vue PA's
 * "Agenda – February 3rd, 2025" is Gordon Borough's agenda. No page rule can see that, so the
 * document itself is read: scripts/meetings-doc-text.mjs fetches an agenda or minutes PDF
 * (robots, ≥ 2 s per host, the run stops at the first 429), stores it raw in R2 (source
 * MEETING_DOCUMENT_SOURCE, PUT /admin/meetings/documents) and posts its page-1 text here (POST
 * /admin/meetings/doc-texts). Each answer is one `flow_runs` row (flow MEETINGS_DOC_TEXT_FLOW,
 * subject = the URL, status DOC_TEXT_STATUSES, failure_reason DOC_TEXT_REASONS, detail = the
 * snapshot id and up to DOC_TEXT_MAX_CHARS of page-1 text): the generic run ledger, no migration.
 *
 * The verdict is not stored: the publish gate (meetings-links.ts withPublishDecisions) judges the
 * stored text against each row with classifyDocText, so a better rule re-judges every document
 * without fetching it again. A link whose text contradicts its row is dropped like a dead link.
 * A link never read is unaffected.
 * @module
 */
import { wordFileKind } from "./word-file.js";
import { COMPATIBLE_TYPES, datesIn, meetingTypes, withoutPostedDates } from "./meetings-page.js";
import { storeUploadedSnapshot, type UploadedSnapshot } from "./directory.js";
import { sha256Hex } from "./sources.js";
import { nameForms, normalizeText, type GovernmentIdentity } from "./website-assess.js";

export const MEETINGS_DOC_TEXT_FLOW = "meetings_doc_text";
/** source_snapshots.source of a stored agenda or minutes file. */
export const MEETING_DOCUMENT_SOURCE = "meeting_pdfs";
/** Largest file the check reads or stores (bytes). */
export const MAX_MEETING_DOCUMENT_BYTES = 10 * 1024 * 1024;
/** All stored meeting documents together stay under this (bytes): R2 well under $5 a month. */
export const MEETING_DOCUMENTS_BUDGET_BYTES = 6 * 1024 ** 3;
/** Page-1 text kept per document (characters). */
export const DOC_TEXT_MAX_CHARS = 4_000;
/** Most answers one POST /admin/meetings/doc-texts may carry. */
export const MAX_DOC_TEXTS_POST = 50;
const MAX_URL = 2000;
/**
 * URLs (or ids) per lookup, sent as one JSON value: D1 binds at most 100 values, and a value is at
 * most 2 MB (500 URLs of MAX_URL are 1 MB).
 */
export const LOOKUP_CHUNK = 500;

/** read: page 1 has text. unreadable: stored but no text (a scan), or neither a PDF nor a Word file (not_pdf). not_read: not fetched. */
export const DOC_TEXT_STATUSES = ["read", "unreadable", "not_read"] as const;
export type DocTextStatus = (typeof DOC_TEXT_STATUSES)[number];
export const DOC_TEXT_REASONS = [
  "ok",
  "no_text",
  "not_pdf",
  "parse_error",
  "blocked_robots",
  "blocked_waf",
  "rate_limited",
  "http_error",
  "no_answer",
  "too_large",
  "over_budget",
] as const;
export type DocTextReason = (typeof DOC_TEXT_REASONS)[number];
export const DOC_TEXT_REASON_STATUS: Record<DocTextReason, DocTextStatus> = {
  ok: "read",
  no_text: "unreadable",
  not_pdf: "unreadable",
  parse_error: "unreadable",
  blocked_robots: "not_read",
  blocked_waf: "not_read",
  rate_limited: "not_read",
  http_error: "not_read",
  no_answer: "not_read",
  too_large: "not_read",
  over_budget: "not_read",
};

// ── The verdict ─────────────────────────────────────────────────────────────────────────────

export const DOC_TEXT_VERDICTS = ["fits", "contradicts", "unreadable", "no_signal"] as const;
export type DocTextVerdictKind = (typeof DOC_TEXT_VERDICTS)[number];
export const DOC_TEXT_CONTRADICTIONS = [
  "other_government",
  "other_date",
  "other_type",
  "not_held",
  "other_kind",
  "not_a_meeting",
] as const;
export type DocTextContradiction = (typeof DOC_TEXT_CONTRADICTIONS)[number];
export type DocTextVerdict =
  | { verdict: "fits" | "unreadable" | "no_signal" }
  | { verdict: "contradicts"; reason: DocTextContradiction; detail: string };

/** The row fields a document is judged against. */
export interface DocTextRow {
  meeting_date: string;
  title: string | null;
  body: string | null;
}
export type DocTextGovernment = GovernmentIdentity;

/** The page's head: title block, government, meeting and date (characters). */
const HEADER_CHARS = 600;
/** Fewer letters than this on page 1 is a scan or a cover image: nothing to judge. */
const MIN_LETTERS = 20;
/**
 * A date this many days from the row's still names the row's meeting in a not-held sentence
 * ("the September 29 meeting is cancelled" beside a row of the 28th is about it).
 */
const DATE_SLACK_DAYS = 1;
/**
 * page-v16: a document fits only when it names the row's own date. A day's slack (meant for a
 * meeting past midnight or a slip) let the wrong date through in 2 of the 4 errors of the docgate
 * 300-row check: Wysox PA's "09-28-25" minutes read September 29 (the 28th was a Sunday). A
 * document naming only the next or previous day contradicts.
 */
const FIT_SLACK_DAYS = 0;
/** datesIn reads 400 characters at a time: windows overlap so no date is cut in two. */
const DATE_WINDOW = 400;
const DATE_STEP = 340;

const MONTH_NAMES = [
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

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

/** Every full date the text names, read window by window (datesIn alone reads 400 characters). */
function allDates(text: string): string[] {
  const found = new Set<string>();
  for (let i = 0; i < Math.max(text.length, 1); i += DATE_STEP) {
    for (const d of datesIn(text.slice(i, i + DATE_WINDOW))) found.add(d);
  }
  // "the 3rd day of February, 2025", "the 3rd of February 2025": minutes' formal opening.
  const dayOf = new RegExp(
    `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s{1,3}(?:day\\s{1,3})?of\\s{1,3}(${MONTH_NAMES.join("|")})\\.?,?\\s{1,3}(\\d{4})(?!\\d)`,
    "gi",
  );
  for (const m of text.matchAll(dayOf)) {
    const month = MONTH_NAMES.findIndex((re) => new RegExp(`^(?:${re})$`, "i").test(m[2]!)) + 1;
    const iso = `${m[3]}-${String(month).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    if (month > 0 && !Number.isNaN(Date.parse(`${iso}T00:00:00Z`))) found.add(iso);
  }
  return [...found];
}

/**
 * Whether the text names the row's month and day with no year after them ("Monday, Feb. 3rd at
 * 7 PM", "the 3rd day of February", "2/3"): an agenda often leaves the year to its letterhead. A
 * month and day followed by a year is a full date, judged by allDates instead.
 */
function namesMonthDay(text: string, date: string): boolean {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const name = MONTH_NAMES[month - 1]!;
  const d = `0?${day}(?:st|nd|rd|th)?`;
  const noYear = `(?!\\d)(?!\\s{0,3}[,/.-]?\\s{0,3}\\d{2,4})`;
  const forms = [
    new RegExp(`(?<![a-z])${name}\\.?\\s{0,3}${d}${noYear}`, "i"),
    new RegExp(
      `(?<!\\d)${d}\\s{1,3}(?:(?:day\\s{1,3})?of\\s{1,3})?${name}(?![a-z])(?!\\.?,?\\s{0,3}\\d{4})`,
      "i",
    ),
    new RegExp(`(?<![\\d/])0?${month}/0?${day}(?![\\d/])`),
    // The row's own year in two digits: "Monday, December 17, 18" (Bainbridge OH).
    new RegExp(`(?<![a-z])${name}\\.?\\s{0,3}${d},?\\s{0,3}'?${date.slice(2, 4)}(?!\\d)`, "i"),
  ];
  return forms.some((re) => re.test(text));
}

/** Words before "Borough" / "Township" that name no place ("The Township", "Charter Township"). */
const NOT_A_PLACE = new Set(
  (
    "the a an of and or to for at in on by this that said our your their its charter civil metro " +
    "home rule regular special council board meeting meetings agenda agendas minutes new old " +
    "entire whole county state municipal joint adjoining neighboring local area first second " +
    "third class public notice hall building office offices manager secretary supervisors " +
    "commissioners trustees planning zoning"
  ).split(" "),
);
/** A municipality named in the title: "Borough of Gordon", "Village of X". */
const OF_PLACE_RE = /\b(?:city|town|township|twp|village|borough|boro) of (?:the )?([a-z][a-z]+)/g;
/**
 * "Gordon Borough Council", "Millen City Council": a name, its type and a governing body, with
 * nothing between them, in the title block only. A person before an office ("Colleen Gallo
 * Borough Clerk", "Kramer, Township Zoning Officer"), a label ("including: Borough Council") or a
 * building ("Mallard Ln Township Garage") is no government, nor is a seat on the body ("Steve
 * Hazlett Borough Council member") (2026-12-05 projection).
 */
const PLACE_BODY_RE =
  /(?<![\p{L}\p{N}][,:;–—-] ?)\b([A-Za-z][A-Za-z]+) (?:borough|boro|township|twp|village|city|town) (?:council|board|commission|commissioners|supervisors|trustees)\b(?! (?:president|vice|member|members|secretary|solicitor|chair|chairman|clerk|liaison|representative)\b)/giu;
const TITLE_BLOCK_CHARS = 150;
/** The start of the title block where a stamp ("APPROVED", "Page 1)") may stand. */
const TITLE_STAMP_CHARS = 20;
/** "Township of Athens Building": a place the meeting is held at, not the government holding it. */
const PLACE_BUILDING_AFTER_RE =
  /^\s*(?:[a-z]+\s+){0,2}?(?:building|hall|center|centre|office|offices|complex|library|park|garage|chambers|school)\b/;

/**
 * The document's own title: its first TITLE_BLOCK_CHARS characters, cut at the first numbered
 * item, approval item, announcement or next-meeting notice. A type or place named after those is
 * another meeting's minutes up for approval ("Approval of ... Special Meeting Minutes", Lyndon
 * Station), an item ("2. Committee of the Whole report", "Agreement with the Borough of Liberty")
 * or another meeting ("Next Work Session: February 17").
 */
function titleBlock(head: string): string {
  const block = head.slice(0, TITLE_BLOCK_CHARS);
  // A stamp or number before the title ("APPROVED", "ADOPTED", "1.") is no item: the search for
  // the title's end starts after it.
  const from = Math.min(TITLE_STAMP_CHARS, block.length);
  const end = block
    .slice(from)
    .search(
      /(?:^|\s)\d{1,2}[.)]\s|\b(?:app\W?r?ov|adopt|accept|announce|public\s+comment)\w*|\bnext\s+(?:\w+\s+){0,2}(?:meeting|session)/i,
    );
  return end >= 0 ? block.slice(0, from + end) : block;
}

/** The first municipality the title names that is not this one, or null. */
function otherGovernment(head: string, ownWords: Set<string>): string | null {
  const hits: [number, string][] = [];
  const block = titleBlock(head).replace(/\s+/g, " ");
  const norm = normalizeText(block);
  for (const m of norm.matchAll(OF_PLACE_RE)) {
    const after = norm.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (PLACE_BUILDING_AFTER_RE.test(after)) continue;
    hits.push([m.index, m[1]!]);
  }
  for (const m of block.matchAll(PLACE_BODY_RE)) hits.push([m.index, m[1]!.toLowerCase()]);
  const others = hits.filter(([, w]) => !NOT_A_PLACE.has(w) && !ownWords.has(w));
  others.sort((a, b) => a[0] - b[0]);
  return others[0]?.[1] ?? null;
}

/** Whether the page names this government (any of its name forms, or run together). */
function namesGovernment(
  text: string,
  gov: DocTextGovernment,
): {
  named: boolean;
  words: Set<string>;
} {
  const forms = nameForms(gov);
  const norm = normalizeText(text);
  const compactText = norm.replace(/ /g, "");
  const words = new Set(forms.names.flatMap((n) => n.trim().split(" ")).filter(Boolean));
  const named =
    forms.names.some((n) => norm.includes(n)) ||
    forms.phrases.some((p) => norm.includes(p)) ||
    forms.compacts.some((c) => compactText.includes(c));
  return { named, words };
}

const ORDINALS = (
  "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth " +
  "fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth"
).split(" ");
const ORDINAL_RE = new RegExp(
  `\\b(?:(twenty|thirty)[\\s-]?)?(${ORDINALS.join("|")}|twentieth|thirtieth)\\b(?=\\s{1,3}(?:day\\s{1,3})?of\\b)`,
  "gi",
);
/** An ordinal word after a month name: "February third, 2025". */
const MONTH_ORDINAL_RE = new RegExp(
  `(?<![a-z])(${MONTH_NAMES.join("|")})\\.?\\s{1,3}(?:(twenty|thirty)[\\s-]?)?(${ORDINALS.join("|")}|twentieth|thirtieth)\\b`,
  "gi",
);
/** Month names as typed wrong in the documents read (2026-12-05 projection, review). */
const MISSPELT_MONTHS: [RegExp, string][] = [
  [/\b(?:febuary|feburary|febraury|febrary|februray)\b/gi, "February"],
  [/\bfebr\.(?=\s{0,3}\d)/gi, "Feb."],
  [/\b(?:janaury|januray|janurary)\b/gi, "January"],
  [/\b(?:auguat|agust|augest)\b/gi, "August"],
  [/\b(?:septmber|septemer|setpember|sepember)\b/gi, "September"],
  [/\b(?:ocotber|octobre|octber)\b/gi, "October"],
  [/\b(?:novmber|novemebr|novemeber)\b/gi, "November"],
  [/\b(?:decmber|decemeber|decemebr)\b/gi, "December"],
];

/**
 * The text as dates are read from it: a scanner's letter O among digits ("12/O4/2O25", La Paz
 * County AZ) as a zero, a comma set off by spaces ("February 3 , 2025": pdf.js items joined with
 * spaces) and spaces around a date's slashes ("4 /3/2024") closed up, a scanner's l before a digit
 * ("the l3th day") as a one, misspelt month names and ordinal words before "of" ("the third day of") read.
 */
function forDates(text: string): string {
  let out = text
    .replace(/(?<=\d)[Oo](?=[\d/.-])|(?<=[\d/.-])[Oo](?=\d)/g, "0")
    .replace(/(?<=\d)\s+,\s*(?=\d)/g, ", ")
    .replace(/\bl(?=\d(?:st|nd|rd|th)\b)/g, "1")
    .replace(/(?<![\d/])(\d{1,2})\s?\/\s?(\d{1,2})\s?\/\s?(\d{4})(?![\d/])/g, "$1/$2/$3");
  for (const [re, month] of MISSPELT_MONTHS) out = out.replace(re, month);
  const number = (tens: string | undefined, unit: string): string => {
    const lower = unit.toLowerCase();
    const n = lower === "twentieth" ? 20 : lower === "thirtieth" ? 30 : ORDINALS.indexOf(lower) + 1;
    const base = tens?.toLowerCase() === "thirty" ? 30 : tens ? 20 : 0;
    return String(base + n);
  };
  return out
    .replace(ORDINAL_RE, (_m: string, tens: string | undefined, unit: string) => number(tens, unit))
    .replace(
      MONTH_ORDINAL_RE,
      (_m: string, month: string, tens: string | undefined, unit: string) =>
        `${month} ${number(tens, unit)}`,
    );
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** Words before a date that make it another meeting's or a stamp (lookback, characters). */
const OTHER_MEETING_LOOKBACK = 160;
/** Minutes up for approval: "Approve Minutes of previous meeting (8/14/2023)", "App.oval of the minutes from". */
const APPROVAL_BEFORE_RE =
  /(?:\bapp\W?r?ov\w*|\badopt\w*|\baccept\w*)\b[\s\S]{0,80}?\bminutes?\b[^.]{0,120}$/i;
/**
 * Another meeting named right before its date: minutes listed or moved for approval ("6. Meeting
 * Minutes: a. A motion to approve the July 14, 2026, Agenda Meeting Minutes", Mendota's "3.
 * Minutes a. October 30, 2024 ...") and the next meeting ("Next Meeting ● Monday, (10/13/2023)").
 */
const LISTED_BEFORE_RE =
  /(?:\bapprov\w*(?:\s+(?:of|the))*|\bminutes?\s*(?:[:–—-]|\bfrom\b|\b[a-z]\.)|\bnext\s+(?:\w+\s+){0,2}meeting\b[^.]{0,30})\W{0,6}$/i;
/** A posting certificate, a file version or a print stamp ("Version 5/2/2026 8:47:00 AM"). */
const STAMP_BEFORE_RE = /\b(?:posted|certify|certified|version|printed)\b[\s\S]{0,100}$/i;
const DATE_LIKE_RE = new RegExp(
  `(?:\\b((?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?)\\.?,?\\s{1,3})?` +
    `(?:(?<![a-z])(?:${MONTH_NAMES.join("|")})\\.?\\s{0,3}\\d{1,2}(?:st|nd|rd|th)?,?\\s{0,3}\\d{4}` +
    `|\\d{1,2}(?:st|nd|rd|th)?\\s{1,3}(?:${MONTH_NAMES.join("|")})\\.?,?\\s{1,3}\\d{4}` +
    `|(?<![\\d/.-])\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{2,4}(?![\\d/.-]))`,
  "gi",
);

/**
 * `head` with the dates blanked that name no meeting of this document: minutes up for approval,
 * posting, version and print stamps, and a date whose weekday it does not fall on (the
 * document's own typo: East Pittsburgh's "TUESDAY, OCTOBER 15, 2026" for October 20). Only the
 * head's other dates are thinned this way, so it can only take a contradiction away.
 */
function withoutOtherMeetingDates(head: string): string {
  return head.replace(DATE_LIKE_RE, (match: string, weekday: string | undefined, at: number) => {
    const before = head.slice(Math.max(0, at - OTHER_MEETING_LOOKBACK), at);
    if ([APPROVAL_BEFORE_RE, LISTED_BEFORE_RE, STAMP_BEFORE_RE].some((re) => re.test(before))) {
      return " ";
    }
    if (weekday) {
      const [d] = allDates(match.slice(weekday.length));
      const named = WEEKDAYS.indexOf(weekday.slice(0, 3).toLowerCase());
      if (d && named >= 0 && new Date(`${d}T00:00:00Z`).getUTCDay() !== named) return " ";
    }
    return match;
  });
}

/**
 * A notice in the document's title that the meeting was not held as listed, in a notice's own
 * form: "NOTICE OF CITY COUNCIL MEETING DATE CHANGE" (Hamburg MN's "agenda" for October 9, moved
 * to the 16th), "MEETING CANCELLED", "Special Meeting - Postponed", a title opening "CANCELLED".
 * Words that only mention a change ("Rescheduled from January 27", "Postponed items",
 * "Cancellation of Contract hearing", "(change of meeting date)") are a meeting's own agenda.
 */
const NOT_HELD_TITLE_RE =
  /\bnotice\s{1,3}of\s{1,3}(?:[a-z]+\s{1,3}){0,4}?(?:cancel\w*|postpone\w*|(?:meeting\s{1,3})?date\s{1,3}change|change\s{1,3}(?:of|in)\s{1,3}(?:the\s{1,3})?(?:meeting\s{1,3})?date)\b|\b(?:meetings?|sessions?)\s{0,3}(?:[-–—:]\s{0,3})?(?:cancel(?:l)?ed|postponed)\b|\bmeeting\s{1,3}date\s{1,3}change\b|^\W{0,3}(?:cancel(?:l)?ed|postponed)\b/i;
/**
 * A sentence in the head saying a meeting was not held: "There was no workshop meeting of the
 * Supervisors in November 2024" (Mt Joy PA's "minutes"), "No meeting was held on ...", "The
 * February 3 meeting has been cancelled". It counts only when its window names the row's month
 * and no other month or date (notHeldSentence): minutes announcing "There will be no meeting in
 * July" are about July, and "postponed to February 10" names two dates.
 */
const NOT_HELD_HEAD_RE =
  /\bthere\s{1,3}(?:was|will\s{1,3}be)\s{1,3}no\s{1,3}(?:[a-z]+\s{1,3}){0,3}meetings?\b|\bno\s{1,3}(?:[a-z]+\s{1,3}){0,2}meetings?\s{1,3}(?:was|were|will\s{1,3}be)\s{1,3}held\b|\b(?:meet[a-z]*|sessions?)\b(?:\s{1,3}[^\s.]+){0,14}?\s{1,3}(?:has\s{1,3}been|have\s{1,3}been|is|was|were)\s{1,3}(?:cancel(?:l)?ed|postponed)\b/gi;
/** Characters before and after a not-held sentence's match that are read as its window. */
const NOT_HELD_BEFORE = 40;
const NOT_HELD_AFTER = 80;

/** A not-held sentence in the head that is about the row's own meeting, or null. */
function notHeldSentence(head: string, date: string): string | null {
  const month = Number(date.slice(5, 7));
  const monthRe = (i: number) => new RegExp(`(?<![a-z])${MONTH_NAMES[i]!}(?![a-z])`, "i");
  for (const m of head.matchAll(NOT_HELD_HEAD_RE)) {
    const start = Math.max(0, m.index - NOT_HELD_BEFORE);
    let before = head.slice(start, m.index);
    const stop = before.search(/[.!?]\s[^.!?]*$/);
    if (stop >= 0) before = before.slice(stop + 2);
    let after = head.slice(m.index + m[0].length, m.index + m[0].length + NOT_HELD_AFTER);
    const end = after.search(/[.!?](?:\s|$)/);
    if (end >= 0) after = after.slice(0, end);
    const window = forDates(`${before}${m[0]}${after}`);
    if (!monthRe(month - 1).test(window)) continue;
    if (MONTH_NAMES.some((_, i) => i !== month - 1 && monthRe(i).test(window))) continue;
    if (allDates(window).some((d) => daysApart(d, date) > DATE_SLACK_DAYS)) continue;
    return m[0];
  }
  return null;
}

/**
 * A school district's own meeting on the town's page ("SANDGATE, VERMONT TOWN SCHOOL DISTRICT
 * MEETING", linked from Sandgate VT's town meetings page): the Census counts a school district as
 * another government. Only "school district" directly followed by a meeting word, with no sentence
 * end between them. A "School Committee" or "Board of Education" is left alone: in New England it
 * is often the town's own body.
 */
const SCHOOL_DISTRICT_TITLE_RE =
  /\bschool\s{1,3}district\s{1,3}(?:(?:annual|special|regular|board|public|budget)\s{1,3}){0,3}(?:meeting|minutes|agenda|hearing)\b/i;
/** A title that also names the government's own body, or a joint meeting, is its meeting too. */
const OWN_BODY_TITLE_RE =
  /\b(?:joint|council|select\s?(?:board|men)|town\s{1,3}(?:board|meeting)|village\s{1,3}board|supervisors|commissioners?|trustees|alder(?:men|persons)|mayor)\b/i;

/**
 * A notice that members may be at some event together ("NOTICE OF POTENTIAL QUORUM ... invited to
 * participate in an event", Tijeras NM), filed among the agendas. A committee's agenda that only
 * warns of a council quorum is that committee's meeting: any sign of an agenda or minutes keeps it.
 */
const QUORUM_NOTICE_RE =
  /\bnotice\s{1,3}of\s{1,3}(?:an?\s{1,3})?(?:potential|possible)\s{1,3}quorum\b/i;
const AGENDA_SIGN_RE =
  /\b(?:agendas?|minutes|roll\s?call|adjourn\w*|call(?:ed)?\s[^.]{0,40}?\bto\s{1,3}order)\b/i;

/**
 * What only minutes say, in the past tense of a meeting held: "Called to order by Linda Walinsky"
 * or "called to order at 7:01", "A motion was made", "seconded by Mike", "Present were", "was not
 * in attendance", "adjourned at". An agenda says "Meeting Called to Order", "Roll Call - Present:"
 * and "Approval of Minutes": a bare "Present:" label counts for nothing. Each is one kind of sign;
 * a document needs MINUTES_SIGNS of them.
 */
const MINUTES_SIGN_RES = [
  /\bcalled\s[^.]{0,40}?\bto\s+order\s+(?:by\b|at\s+\d)/gi,
  /\bmotion\s+(?:was\s+)?(?:made|carried|passed)\b|\bmoved\s+and\s+seconded\b|\ball\s+ayes\b/gi,
  /\b(?:seconded|2nd)\s+by\b/gi,
  /\b(?:were|was)\s+(?:present|absent)\b|\bpresent\s+were\b|\bnot\s+in\s+attendance\b/gi,
  /\badjourned\s+at\b/gi,
];
const MINUTES_SIGNS = 2;
/** A sign followed this closely by a blank ("Seconded by ____") is a form's, to be filled in. */
const BLANK_AFTER_RE = /^\W{0,6}_{2,}/;

/**
 * Whether a document linked as the agenda reads as minutes (Cressona PA's "Agenda – October 7th,
 * 2025" serves that meeting's minutes): MINUTES_SIGNS kinds of minutes language in the head, none
 * of them a form's blank, and no "agenda" anywhere in the head (an agenda form under a letterhead
 * says AGENDA after it). Minutes that say "Approval of the Agenda" are missed: a missed catch,
 * never a correct agenda withheld.
 */
function readsAsMinutes(head: string): boolean {
  if (/\bagendas?\b/i.test(head)) return false;
  const signs = MINUTES_SIGN_RES.filter((re) =>
    [...head.matchAll(re)].some(
      (m) => !BLANK_AFTER_RE.test(head.slice(m.index + m[0].length, m.index + m[0].length + 10)),
    ),
  );
  return signs.length >= MINUTES_SIGNS;
}

/**
 * Pure: whether a document's page-1 text fits the row it is linked from. Conservative: a
 * contradiction needs both the row's value missing from the whole page AND another value in the
 * page's head (its first HEADER_CHARS characters), checked in this order:
 *   - other_government: the page never names this government, and its head names another
 *     municipality ("Gordon Borough Council" for Port Vue). A county or authority is no other
 *     government; a head naming none (a logo image) proves nothing. A title that is a school
 *     district's own meeting (SCHOOL_DISTRICT_TITLE_RE) is one, whatever place it names.
 *   - other_date: no date on the page is the row's (full dates, or its month and day with no
 *     year; page-v16: no day's slack), and the head names a full date that is not (a posting
 *     date is skipped).
 *   - other_type: the row names a meeting type the page never names, and the head names another
 *     one that cannot be the same meeting (a special meeting, for a "Committee of the Whole" row).
 *   - not_held (checked first, after the scan test): the title block is a cancellation,
 *     postponement or date-change notice (NOT_HELD_TITLE_RE), or a head sentence says the row's
 *     own meeting was not held (notHeldSentence). The document is a notice, not the meeting's
 *     agenda or minutes.
 *   - other_kind (page-v16, only when `kind` says the link is the agenda): the page reads as
 *     minutes (readsAsMinutes). Minutes under a minutes link and agendas are not judged by kind:
 *     many minutes keep the agenda's headings ("Council Meeting Agenda ... Call to Order – 7:01pm").
 *   - not_a_meeting: the page is a notice that a quorum may be at an event (QUORUM_NOTICE_RE),
 *     with no sign of an agenda or minutes.
 * A page with fewer than MIN_LETTERS letters (a scan) is `unreadable`, never a contradiction.
 * Otherwise `fits` when the page names the row's date, else `no_signal`.
 */
export function classifyDocText(
  row: DocTextRow,
  gov: DocTextGovernment,
  pageText: string,
  kind?: "agenda" | "minutes",
): DocTextVerdict {
  const text = pageText.replace(/\s+/g, " ").trim();
  if ((text.match(/[a-z]/gi) ?? []).length < MIN_LETTERS) return { verdict: "unreadable" };
  const head = text.slice(0, HEADER_CHARS);

  const notice =
    NOT_HELD_TITLE_RE.exec(titleBlock(head))?.[0] ?? notHeldSentence(head, row.meeting_date);
  if (notice) return { verdict: "contradicts", reason: "not_held", detail: notice };

  const quorum = QUORUM_NOTICE_RE.exec(head)?.[0];
  if (quorum && !AGENDA_SIGN_RE.test(text)) {
    return { verdict: "contradicts", reason: "not_a_meeting", detail: quorum };
  }

  const title = titleBlock(head);
  if (SCHOOL_DISTRICT_TITLE_RE.test(title) && !OWN_BODY_TITLE_RE.test(title)) {
    return { verdict: "contradicts", reason: "other_government", detail: "school district" };
  }

  const own = namesGovernment(text, gov);
  if (!own.named) {
    const other = otherGovernment(head, own.words);
    if (other) return { verdict: "contradicts", reason: "other_government", detail: other };
  }

  const dated = withoutPostedDates(forDates(text));
  const near = (d: string) => daysApart(d, row.meeting_date) <= FIT_SLACK_DAYS;
  const hasDate = allDates(dated).some(near) || namesMonthDay(dated, row.meeting_date);
  if (!hasDate) {
    const headDates = allDates(withoutOtherMeetingDates(withoutPostedDates(forDates(head))));
    // The row's month and day in another year is a year typo on one side, not another meeting.
    const sameDay = (d: string) => d.slice(5) === row.meeting_date.slice(5);
    const other = headDates.find((d) => !near(d) && !sameDay(d));
    if (other && !headDates.some(near)) {
      return { verdict: "contradicts", reason: "other_date", detail: other };
    }
  }

  const rowTypes = meetingTypes(`${row.title ?? ""} ${row.body ?? ""}`);
  if (rowTypes.size > 0) {
    const pageTypes = meetingTypes(text);
    // "Council Meeting and Work Session": one document for two meetings names no other one.
    const combined = /\b(?:meeting|session|hearing)s?\s*(?:and|&|\/|\+)\s/i.test(title);
    const headTypes = combined ? new Set<string>() : meetingTypes(title);
    const shared = [...rowTypes].some((t) => pageTypes.has(t));
    const clash = [...headTypes].find((h) =>
      [...rowTypes].every((r) => r !== h && !COMPATIBLE_TYPES.has(`${h} ${r}`)),
    );
    if (!shared && clash) return { verdict: "contradicts", reason: "other_type", detail: clash };
  }

  if (kind === "agenda" && readsAsMinutes(head)) {
    return { verdict: "contradicts", reason: "other_kind", detail: "minutes" };
  }

  return { verdict: hasDate ? "fits" : "no_signal" };
}

// ── Storing the file ────────────────────────────────────────────────────────────────────────

/** A refusal of PUT /admin/meetings/documents, with the HTTP status to answer. */
export class MeetingDocumentError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 507,
  ) {
    super(message);
  }
}

/** What the check stores and reads, by the file's own bytes: its extension and content type. */
export const MEETING_DOCUMENT_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
} as const;
export type MeetingDocumentKind = keyof typeof MEETING_DOCUMENT_TYPES;

export function meetingDocumentKind(bytes: Uint8Array): MeetingDocumentKind | null {
  const start = new TextDecoder().decode(bytes.subarray(0, 1024));
  return start.includes("%PDF-") ? "pdf" : wordFileKind(bytes);
}

/** The stored file's name: the URL's last path segment, made safe ("Agenda-Feb-3.pdf"). */
export function meetingDocumentFilename(url: string, kind: MeetingDocumentKind = "pdf"): string {
  let name = "";
  try {
    name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    name = "";
  }
  name = name
    .replace(/\.(?:pdf|docx?)$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 90);
  return `${name || "document"}.${kind}`;
}

/**
 * Stores an agenda or minutes file the check fetched, byte for byte, in R2 (source
 * MEETING_DOCUMENT_SOURCE) and registers it in source_snapshots. An identical file already stored
 * is not stored again. Refused: not a PDF or Word file, more than MAX_MEETING_DOCUMENT_BYTES, or a new file that
 * would take the source past MEETING_DOCUMENTS_BUDGET_BYTES (507: the run stops). The budget is
 * checked before each store, so concurrent uploads can pass it by at most one file each.
 */
export async function storeMeetingDocument(
  db: D1Database,
  bucket: R2Bucket,
  url: string,
  data: ArrayBuffer,
  now: Date = new Date(),
): Promise<UploadedSnapshot> {
  if (!httpUrl(url)) throw new MeetingDocumentError("url must be an http(s) URL", 400);
  if (data.byteLength === 0 || data.byteLength > MAX_MEETING_DOCUMENT_BYTES) {
    throw new MeetingDocumentError(`body must be 1..${MAX_MEETING_DOCUMENT_BYTES} bytes`, 400);
  }
  const kind = meetingDocumentKind(new Uint8Array(data));
  if (!kind) throw new MeetingDocumentError("body must be a PDF or a Word file", 400);
  const sha256 = await sha256Hex(data);
  const seen = await db
    .prepare(`SELECT 1 FROM source_snapshots WHERE source = ? AND sha256 = ?`)
    .bind(MEETING_DOCUMENT_SOURCE, sha256)
    .first();
  if (!seen) {
    const used = await db
      .prepare(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM source_snapshots WHERE source = ?`)
      .bind(MEETING_DOCUMENT_SOURCE)
      .first<{ bytes: number }>();
    if ((used?.bytes ?? 0) + data.byteLength > MEETING_DOCUMENTS_BUDGET_BYTES) {
      throw new MeetingDocumentError(
        `meeting documents budget reached (${MEETING_DOCUMENTS_BUDGET_BYTES} bytes)`,
        507,
      );
    }
  }
  return storeUploadedSnapshot(
    db,
    bucket,
    {
      source: MEETING_DOCUMENT_SOURCE,
      sourceUrl: url,
      // Always under its hash: two uploads of different files named "Agenda.pdf" at once must
      // never share a key (one would overwrite the other in R2 before either is registered).
      filename: `${sha256.slice(0, 12)}-${meetingDocumentFilename(url, kind)}`,
      contentType: MEETING_DOCUMENT_TYPES[kind],
    },
    data,
    now,
  );
}

// ── Recording ───────────────────────────────────────────────────────────────────────────────

export interface DocTextInput {
  url: string;
  status: DocTextStatus;
  reason: DocTextReason;
  /** The stored file (source_snapshots, MEETING_DOCUMENT_SOURCE); required when read. */
  snapshotId: number | null;
  pages: number | null;
  /** Page-1 text, at most DOC_TEXT_MAX_CHARS. */
  text: string;
  checkedAt: string;
}

export class DocTextError extends Error {}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

function httpUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_URL) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? v : null;
  } catch {
    return null;
  }
}

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** POST /admin/meetings/doc-texts {texts: [{url, status, reason, snapshot_id?, pages?, text?, checked_at?}]}. */
export function parseDocTexts(
  body: unknown,
  now: Date = new Date(),
): { ok: true; texts: DocTextInput[] } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const list = (body as Record<string, unknown>).texts;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: "texts must be a non-empty array" };
  }
  if (list.length > MAX_DOC_TEXTS_POST) {
    return { ok: false, error: `at most ${MAX_DOC_TEXTS_POST} texts per post` };
  }
  const texts: DocTextInput[] = [];
  for (const [i, raw] of list.entries()) {
    if (typeof raw !== "object" || raw === null) {
      return { ok: false, error: `texts[${i}] must be an object` };
    }
    const t = raw as Record<string, unknown>;
    const url = httpUrl(t.url);
    if (!url) return { ok: false, error: `texts[${i}].url must be an http(s) URL` };
    if (!isOneOf(DOC_TEXT_STATUSES, t.status)) {
      return {
        ok: false,
        error: `texts[${i}].status must be one of ${DOC_TEXT_STATUSES.join(", ")}`,
      };
    }
    if (!isOneOf(DOC_TEXT_REASONS, t.reason)) {
      return {
        ok: false,
        error: `texts[${i}].reason must be one of ${DOC_TEXT_REASONS.join(", ")}`,
      };
    }
    if (DOC_TEXT_REASON_STATUS[t.reason] !== t.status) {
      return {
        ok: false,
        error: `texts[${i}]: reason ${t.reason} goes with status ${DOC_TEXT_REASON_STATUS[t.reason]}`,
      };
    }
    const snapshotId = t.snapshot_id ?? null;
    if (snapshotId !== null && !isId(snapshotId)) {
      return { ok: false, error: `texts[${i}].snapshot_id must be a positive integer` };
    }
    if (t.status === "read" && snapshotId === null) {
      return {
        ok: false,
        error: `texts[${i}]: a read document needs the snapshot_id it was stored as`,
      };
    }
    const pages = t.pages ?? null;
    if (pages !== null && !(Number.isInteger(pages) && (pages as number) >= 0)) {
      return { ok: false, error: `texts[${i}].pages must be a non-negative integer` };
    }
    if (t.text !== undefined && typeof t.text !== "string") {
      return { ok: false, error: `texts[${i}].text must be a string` };
    }
    let checkedAt = now.toISOString();
    if (t.checked_at !== undefined) {
      const at = typeof t.checked_at === "string" ? Date.parse(t.checked_at) : NaN;
      if (!Number.isFinite(at) || at > now.getTime() + 5 * 60_000) {
        return {
          ok: false,
          error: `texts[${i}].checked_at must be an ISO time, not in the future`,
        };
      }
      checkedAt = new Date(at).toISOString();
    }
    texts.push({
      url,
      status: t.status,
      reason: t.reason,
      snapshotId: snapshotId,
      pages: pages as number | null,
      text: (t.text ?? "").slice(0, DOC_TEXT_MAX_CHARS),
      checkedAt,
    });
  }
  return { ok: true, texts };
}

const RUN_PARAMS = 6;
const RUNS_PER_STATEMENT = Math.floor(96 / RUN_PARAMS);

/**
 * One flow_runs row per answer (append-only: the latest row per URL stands). Every snapshot named
 * must be a stored meeting document, or nothing is written.
 */
export async function recordDocTexts(
  db: D1Database,
  texts: DocTextInput[],
): Promise<{ inserted: number; byStatus: Record<DocTextStatus, number> }> {
  const ids = [...new Set(texts.map((t) => t.snapshotId).filter((v): v is number => v !== null))];
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    const chunk = ids.slice(i, i + LOOKUP_CHUNK);
    const { results } = await db
      .prepare(
        `SELECT id FROM source_snapshots WHERE source = ? AND id IN (SELECT value FROM json_each(?))`,
      )
      .bind(MEETING_DOCUMENT_SOURCE, JSON.stringify(chunk))
      .all<{ id: number }>();
    const known = new Set(results.map((r) => r.id));
    const missing = chunk.find((id) => !known.has(id));
    if (missing !== undefined) {
      throw new DocTextError(`snapshot ${missing} is not a stored meeting document`);
    }
  }
  const byStatus: Record<DocTextStatus, number> = { read: 0, unreadable: 0, not_read: 0 };
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < texts.length; i += RUNS_PER_STATEMENT) {
    const chunk = texts.slice(i, i + RUNS_PER_STATEMENT);
    statements.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, failure_reason, detail, ran_at)
           VALUES ${chunk.map(() => `(${Array(RUN_PARAMS).fill("?").join(", ")})`).join(", ")}`,
        )
        .bind(
          ...chunk.flatMap((t) => [
            MEETINGS_DOC_TEXT_FLOW,
            t.url,
            t.status,
            t.reason,
            JSON.stringify({ snapshot_id: t.snapshotId, pages: t.pages, text: t.text }),
            t.checkedAt,
          ]),
        ),
    );
  }
  let inserted = 0;
  if (statements.length > 0) {
    for (const r of await db.batch(statements)) inserted += r.meta?.changes ?? 0;
  }
  for (const t of texts) byStatus[t.status]++;
  return { inserted, byStatus };
}

export interface LatestDocText {
  status: DocTextStatus;
  reason: string | null;
  snapshotId: number | null;
  pages: number | null;
  text: string;
  checkedAt: string;
  /** Some answer, this or an earlier one, had the document itself: read, or unreadable (a scan). */
  opened: boolean;
}

/** The latest recorded answer for each URL (URLs never tried are absent). */
export async function latestDocTexts(
  db: D1Database,
  urls: Iterable<string>,
): Promise<Map<string, LatestDocText>> {
  const unique = [...new Set(urls)];
  const out = new Map<string, Omit<LatestDocText, "opened"> & { id: number }>();
  const opened = new Set<string>();
  for (let i = 0; i < unique.length; i += LOOKUP_CHUNK) {
    const chunk = unique.slice(i, i + LOOKUP_CHUNK);
    const { results } = await db
      .prepare(
        `SELECT id, subject_id, status, failure_reason, detail, ran_at FROM flow_runs
         WHERE flow = ? AND subject_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(MEETINGS_DOC_TEXT_FLOW, JSON.stringify(chunk))
      .all<{
        id: number;
        subject_id: string;
        status: string;
        failure_reason: string | null;
        detail: string | null;
        ran_at: string;
      }>();
    for (const r of results) {
      if (!isOneOf(DOC_TEXT_STATUSES, r.status)) continue;
      if (r.status !== "not_read") opened.add(r.subject_id);
      const prev = out.get(r.subject_id);
      if (prev && (prev.checkedAt > r.ran_at || (prev.checkedAt === r.ran_at && prev.id > r.id))) {
        continue;
      }
      let detail: { snapshot_id?: unknown; pages?: unknown; text?: unknown } = {};
      try {
        detail = JSON.parse(r.detail ?? "{}") as typeof detail;
      } catch {
        detail = {};
      }
      out.set(r.subject_id, {
        id: r.id,
        status: r.status,
        reason: r.failure_reason,
        snapshotId: isId(detail.snapshot_id) ? detail.snapshot_id : null,
        pages: Number.isInteger(detail.pages) ? (detail.pages as number) : null,
        text: typeof detail.text === "string" ? detail.text : "",
        checkedAt: r.ran_at,
      });
    }
  }
  return new Map(
    [...out].map(([url, { id: _id, ...rest }]) => [url, { ...rest, opened: opened.has(url) }]),
  );
}

/** One extraction row as documentsByGovernment weighs it: its live, unread document links. */
export interface DocumentCandidate {
  governmentId: string;
  meetingDate: string;
  /** Whether a document of the row or its government was opened before, readable or not. */
  opened: boolean;
  /** Live agenda and minutes links the gate keeps. */
  urls: string[];
}

const PDF_PATH_RE = /\.pdf(?:$|[?#])/i;

/**
 * Which documents to open so that the most governments get a first published meeting: for each
 * government none of whose documents was ever opened, up to `perGovernment`, each of another
 * meeting. Links that say PDF come first (only a PDF's text can be read), then the newest meetings
 * held by `today`. Governments come in id order, so the same rows always give the same plan.
 */
export function documentsByGovernment(
  rows: readonly DocumentCandidate[],
  perGovernment: number,
  today: string,
): Map<string, string[]> {
  const byGov = new Map<string, DocumentCandidate[]>();
  const opened = new Set<string>();
  for (const r of rows) {
    if (r.opened) opened.add(r.governmentId);
    byGov.set(r.governmentId, [...(byGov.get(r.governmentId) ?? []), r]);
  }
  const out = new Map<string, string[]>();
  for (const gov of [...byGov.keys()].sort()) {
    if (opened.has(gov)) continue;
    const best = byGov
      .get(gov)!
      .flatMap((r) => {
        const url = r.urls.find((u) => PDF_PATH_RE.test(u)) ?? r.urls[0];
        return url === undefined ? [] : [{ url, date: r.meetingDate, pdf: PDF_PATH_RE.test(url) }];
      })
      .sort(
        (a, b) =>
          Number(b.pdf) - Number(a.pdf) ||
          Number(b.date <= today) - Number(a.date <= today) ||
          b.date.localeCompare(a.date) ||
          a.url.localeCompare(b.url),
      );
    const urls: string[] = [];
    const dates = new Set<string>();
    for (const b of best) {
      if (urls.length >= perGovernment) break;
      if (dates.has(b.date) || urls.includes(b.url)) continue;
      dates.add(b.date);
      urls.push(b.url);
    }
    if (urls.length > 0) out.set(gov, urls);
  }
  return out;
}
