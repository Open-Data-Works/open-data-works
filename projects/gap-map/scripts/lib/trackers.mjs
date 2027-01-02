// Pure rules of the topic trackers (docs/research/trackers/README.md): search terms, change
// detection, quote checks, grouping and the published files. No network and no file access except
// readCsv's stream, so every rule is tested on small inputs.
import { createHash } from "node:crypto";

export const ROWS_FORMAT = "odw-tracker-rows/1";
export const META_FORMAT = "odw-tracker-meta/1";
export const NAME_MASK = "[name withheld]";
/** Every mask core's repoText writes: beside a private name also a contact, a home address, a plate. */
const MASKS = /\[(?:name|contact|address|plate) withheld\]/;
/**
 * An item's title and motion as published, kept in memory to match votes and tell matters apart. A
 * symbol, so no JSON file can carry it: these files go into a public repository.
 */
export const RAW = Symbol("text as published, never written");
export const EVIDENCE_LEVELS = {
  document:
    "The quote is word for word in the government's own document (agenda, packet, minutes or matter record), stored with its sha256.",
  record:
    "The quote is word for word in the meeting platform's official answer for the meeting, stored with its sha256.",
  partial:
    "Found by keyword, by its fields or through scanned text, not word for word. Never shown.",
};
export const DECISIONS = ["keep", "drop", "repeat"];

export const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** Rows of a CSV read as text chunks (RFC 4180), as objects keyed by the header. */
export async function* readCsv(chunks) {
  let header = null;
  let row = [];
  let field = "";
  let quoted = false;
  let pendingQuote = false; // a quote inside a quoted field: an escape or the field's end
  const done = () => {
    row.push(field);
    field = "";
    const r = row;
    row = [];
    if (!header) {
      header = r;
      return null;
    }
    if (r.length === 1 && r[0] === "") return null;
    if (r.length !== header.length)
      throw new Error(`csv row has ${r.length} fields, the header ${header.length}`);
    return Object.fromEntries(header.map((h, i) => [h, r[i]]));
  };
  for await (const chunk of chunks) {
    let i = 0;
    while (i < chunk.length) {
      if (pendingQuote) {
        pendingQuote = false;
        if (chunk[i] === '"') {
          field += '"';
          i++;
          continue;
        }
        quoted = false;
      }
      if (quoted) {
        const q = chunk.indexOf('"', i);
        if (q < 0) {
          field += chunk.slice(i);
          break;
        }
        field += chunk.slice(i, q);
        pendingQuote = true;
        i = q + 1;
        continue;
      }
      const c = chunk[i];
      if (c === '"' && field === "") quoted = true;
      else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n") {
        const o = done();
        if (o) yield o;
      } else if (c !== "\r") {
        let j = i + 1;
        while (j < chunk.length && !',\n\r"'.includes(chunk[j])) j++;
        field += chunk.slice(i, j);
        i = j;
        continue;
      }
      i++;
    }
  }
  if (quoted && !pendingQuote) throw new Error("csv ends inside a quoted field");
  if (field !== "" || row.length) {
    const o = done();
    if (o) yield o;
  }
}

/** Compiles a topic's search groups. A pattern is case-insensitive unless it starts with "(=)". */
export function compileSearch(groups) {
  const re = (p) => (p.startsWith("(=)") ? new RegExp(p.slice(3)) : new RegExp(p, "i"));
  return groups.map((g) => ({
    name: g.name,
    platforms: g.platforms ?? null,
    any: (g.any ?? []).map(re),
    all: (g.all ?? []).map(re),
    none: (g.none ?? []).map(re),
  }));
}

/** The name of the first search group an item's title falls in, or null. */
export function matchSearch(compiled, item) {
  for (const g of compiled) {
    if (g.platforms && !g.platforms.includes(item.platform)) continue;
    if (g.any.length && !g.any.some((r) => r.test(item.title))) continue;
    if (!g.all.every((r) => r.test(item.title))) continue;
    if (g.none.some((r) => r.test(item.title))) continue;
    return g.name;
  }
  return null;
}

/** What a judgement was made on: a new title, outcome or action means the item is read again. */
export function contentHash(item) {
  return createHash("sha256")
    .update([item.title, item.outcome || "", item.action ?? ""].map(oneLine).join("\n"))
    .digest("hex")
    .slice(0, 12);
}

const sha = (s) => createHash("sha256").update(s).digest("hex");
/**
 * What an item is known by when a re-read gives it a new id: its government and its title's
 * words. Kept in the judgement ledger, so an answer is never asked twice.
 */
export const titleKey = (i) => sha(`${i.government_id}|${wordsOf(i.title)}`).slice(0, 16);

const normalize = (s) =>
  oneLine(
    String(s ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&#39;|&rsquo;|&lsquo;|&apos;/gi, "'")
      .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
      .replace(/&[a-z]+;|&#\d+;/gi, " ")
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[‐-―]/g, "-"),
  );
/** Letters, digits, $ and . only, lower case: what "word for word" compares. */
export const wordsOf = (s) =>
  normalize(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}$.]+/gu, " ")
    .trim();

/** The text of a stored platform answer: every string of a JSON answer, else the page itself. */
export function answerText(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return wordsOf(body);
  }
  const out = [];
  const walk = (x) => {
    if (typeof x === "string") out.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") Object.values(x).forEach(walk);
  };
  walk(j);
  return wordsOf(out.join(" \n "));
}

/**
 * The votes a stored CivicClerk answer lists per item: the item's words and its motions, each with
 * its result. The mark 1 is passed; 0 is failed only when somebody voted (else the vote is not
 * recorded); anything else is unknown.
 */
export function votesOf(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  const count = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x.minutesItemVotes) && x.minutesItemVotes.length)
      out.push({
        name: wordsOf(String(x.agendaObjectItemName ?? "").replace(/<[^>]+>/g, " ")),
        motions: x.minutesItemVotes.map((v) => ({
          name: oneLine(v.motionName),
          yes: count(v.yesVotes),
          no: count(v.noVotes),
          result:
            v.passFail === 1
              ? "passed"
              : v.passFail === 0 && count(v.yesVotes) + count(v.noVotes) > 0
                ? "failed"
                : null,
        })),
      });
    Object.values(x).forEach(walk);
  };
  walk(j);
  return out;
}

/** The descriptions a stored CivicClerk answer gives its items: the item's words and the text. */
export function descriptionsOf(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    const text = normalize(x.agendaObjectItemDescription);
    // The published title ends where a list is pasted into the name (core's civicClerkName).
    const full = String(x.agendaObjectItemName ?? "");
    const name = wordsOf(full.replace(/<(ul|ol|li)\b.*/is, "")) || wordsOf(full);
    if (name) out.push({ name, text });
    Object.values(x).forEach(walk);
  };
  walk(j);
  return out;
}

/** One item's description; null when it has none, or two items share the title and differ. */
export function descriptionOf(descriptions, title) {
  const name = wordsOf(title);
  const own = new Set((descriptions ?? []).filter((d) => d.name === name).map((d) => d.text));
  return own.size === 1 ? [...own][0] || null : null;
}

const PUT_OFF = /^(motion )?(to )?(table|postpone|defer|continue)\b/i;
const STEP =
  /\b(amend(?! ?ed)|amendment|suspend|waive|open|close|emergency|substitute|reconsider\w*|table|postpone\w*|public hearing|first reading|refer)\b/i;
/**
 * The vote that decided an item, from the stored record: a motion to approve or adopt with a known
 * result, not a step on the way; else a motion to put the item off that passed. When several
 * disagree, the item passed. Null when there is none.
 */
export function decidingVote(votes, title) {
  const parts = oneLine(title).split(MASKS).map(wordsOf).filter((x) => x.length > 3); // prettier-ignore
  if (!parts.length) return null;
  const mine = (votes ?? []).filter((v) => parts.every((x) => v.name.includes(x)));
  const motions = mine.flatMap((v) => v.motions).filter((m) => m.result);
  const said = motions.filter((m) => APPROVED.test(m.name) && !STEP.test(m.name) && !NOT_SETTLED.test(m.name)); // prettier-ignore
  const putOff = motions.find((m) => m.result === "passed" && PUT_OFF.test(m.name));
  return said.find((m) => m.result === "passed") ?? said[0] ?? putOff ?? null;
}

/** The votes cast on the item's motion of that name, where the portal left without a result: "7 to 0". */
export function unmarkedVote(votes, title, action) {
  const parts = oneLine(title).split(MASKS).map(wordsOf).filter((x) => x.length > 3); // prettier-ignore
  const mine = (votes ?? []).filter((v) => parts.length && parts.every((x) => v.name.includes(x)));
  const cast = mine.flatMap((v) => v.motions).filter((m) => !m.result && m.yes + m.no > 0 && wordsOf(m.name) === wordsOf(action ?? "")); // prettier-ignore
  const same = cast.length > 0 && cast.every((m) => m.yes === cast[0].yes && m.no === cast[0].no);
  return same ? `${cast[0].yes} to ${cast[0].no}` : null;
}

/** A motion's name that says only "approve this item": a list, because what else a name can say has no end. */
const PLAIN_APPROVAL =
  /^(?:(?:i )?(?:make a )?(?:motion|move) )?(?:to )?(?:approv(?:e|ed|al)|adopt(?:ed|ion)?)(?: (?:the |this )?(?:agenda )?(?:item|resolution|ordinance))?(?: as (?:presented|written|submitted))?\.?$/i;
/** Titles whose approval turns the matter down or is only a step. */
const NOT_THE_MATTER =
  /\b(?:den(?:y|ying|ial)|disapprov(?:al|ing)|reject\w*|not (?:to )?(?:approv|adopt)\w*|(?:1st|first) reading|introduc\w*|recommending|(?:to|motion) (?:table|postpone|continue|defer)|tabling|postpon(?:ing|ement))\b/i;
const SIDE_BODY = /\b(?:sub-?committee|committee|advisory|p ?(?:&|and) ?z|planning|zoning|task force)\b/i; // prettier-ignore
/**
 * Whether the votes listed for an item settle it where the portal gives no result: a plain motion
 * to approve by the body that decides, three or more in favour, and two thirds of the votes, since
 * some matters need more than a majority. The test is in docs/research/trackers/README.md.
 */
export function carriedByCount(item) {
  const [yes, no] = (/^(\d+) to (\d+)$/.exec(item.tally ?? "") ?? []).slice(1).map(Number);
  return (
    yes >= 3 &&
    yes >= 2 * no &&
    PLAIN_APPROVAL.test(oneLine(item.action)) &&
    !NOT_THE_MATTER.test(oneLine(item[RAW]?.title ?? item.title)) &&
    !SIDE_BODY.test(oneLine(item.meeting?.body))
  );
}
/** What an item's own record says happened to the matter, its votes included. */
const resultOf = (i) => (carriedByCount(i) ? "passed" : matterOutcome(i.outcome, i.action));

/** Legistar's motions on each item of a stored answer: [{name, action, passed, text}]. */
export function motionsOf(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  const items = Array.isArray(j) ? j : (j.items ?? j.eventItems ?? j.EventItems ?? []);
  return (Array.isArray(items) ? items : []).filter((x) => x?.EventItemActionName).map((x) => ({
    name: wordsOf(String(x.EventItemTitle ?? "").replace(/<[^>]+>/g, " ")),
    action: oneLine(x.EventItemActionName),
    passed: x.EventItemPassedFlagName === "Pass",
    failed: x.EventItemPassedFlagName === "Fail",
    text: oneLine(x.EventItemActionText),
  })); // prettier-ignore
}

const TO_STAFF = /\bdirect(s|ing|ed)? (the )?((city|county|town|village|legal) )*(staff|manager|attorney|administrat)|\b(staff|attorney) to (draft|prepare|return|bring)\b/i; // prettier-ignore
const OF_SUBSTANCE =
  /\b(ratif|approv|adopt|authoriz|accept|award|enact|continu|extend|grant|pass)\w*/i;
/**
 * The note for an item listed as "Denied" when the vote on that motion failed. Null for a denial
 * that carried or has no vote, and when the record's text says that a motion to approve failed. A negative action with a failed vote is never a denial by itself.
 */
export function deniedByFailedVote(motions, title, action) {
  if (!TO_TURN_DOWN.test(oneLine(action))) return null;
  const parts = oneLine(title).split(MASKS).map(wordsOf).filter((x) => x.length > 3); // prettier-ignore
  const mine = (motions ?? []).filter((m) => m.failed && TO_TURN_DOWN.test(m.action) && parts.every((x) => m.name.includes(x))); // prettier-ignore
  if (!mine.length) return null;
  const toApprove = /\bbe (approv|adopt)ed\b[^]*\bmotion failed\b/i;
  if (mine.every(({ text }) => toApprove.test(text))) return null;
  return mine.some(({ text }) => /\bbe (denied|rejected)\b/i.test(text))
    ? "; the motion to deny failed"
    : ", but the portal marks that vote as failed";
}

const FILES = /\b(note|receive|accept|order)d? and file\b|\bextend (the|this) meeting\b/i;
const HEARING_MOVED = /\b(set|schedule|call|open|close|conduct|hold)\b.{0,40}\bhearings?\b/i;
/**
 * The note for an item whose every passed motion only tells staff what to do, sets, opens or closes
 * a hearing, files a report or extends the meeting: a step, not a decision. Null when one of them
 * decides. "Approve the plan and direct staff to sign it" is a decision.
 */
export function onlyAStep(motions, title, action) {
  if (!/^(approv|adopt)/i.test(oneLine(action))) return null; // "Passed" is of the matter itself
  const parts = oneLine(title).split(MASKS).map(wordsOf).filter((x) => x.length > 3); // prettier-ignore
  const mine = (motions ?? []).filter((m) => m.passed && parts.every((x) => m.name.includes(x)));
  const kind = ({ text }) => {
    // Of the first step the text names: what stands before it, and for a hearing what comes after.
    const found = [
      ["a direction to staff", TO_STAFF],
      ["a report filed or the meeting extended", FILES],
      ["about a hearing", HEARING_MOVED],
    ]
      .map(([k, re]) => [k, re.exec(text)])
      .filter(([, m]) => m)
      .sort((x, y) => x[1].index - y[1].index)[0];
    if (!found) return null;
    const [k, { index }] = found;
    // "to approve the County Attorney to draft ...": there the approval is the direction.
    const before = text.slice(0, index).replace(/\bapprov\w* (the )?((city|county|town|village) )*$/i, ""); // prettier-ignore
    if (OF_SUBSTANCE.test(before)) return null;
    return k === "about a hearing" && OF_SUBSTANCE.test(text.slice(index)) ? null : k;
  };
  const kinds = [...new Set(mine.map(kind))];
  if (!mine.length || kinds.includes(null)) return null;
  return ` (${kinds.length === 1 ? kinds[0] : "a step, not a decision"})`;
}

const STEP_TITLES = [
  [/^\W*((consider|approv\w+|adopt\w*) (an? )?)?((order|resolution|motion) )?(to )?(set(ting)?|schedul(e|ing)|call(ing)?)\b.{0,30}\bhearings?\b|\band (set|schedule) (a )?public hearings?\b/i, "sets a hearing"],
  [/^\W*(order |motion )?(to )?open(ing)? (the )?(public )?hearing\b/i, "opens a hearing"],
  [/^\W*(order |motion )?(to )?clos(e|ing) (the )?(public )?hearing\b/i, "closes a hearing"],
  [/^\W*(notice of public hearing\b|a public hearing on .* is scheduled\b)/i, "about a hearing"],
  [/\brecommending (the )?(adoption|approval|(city|town|county|village) (council|commission|board))\b|\brecommendation to (the )?(city|town|county|village) (council|commission|board)\b/i, "a recommendation"],
  [/^\W*review and recommend\b/i, "a recommendation"],
  [/^\W*(consideration of )?introduc(e|ing|tion)\b/i, "an introduction"],
  [/^\W*(resolution\W+)?initiating\b/i, "starts the process"],
  [/\bfuture agenda\b/i, "about a future agenda"],
  [/^\W*(informational report|status (update|report)|report regarding the status)\b/i, "a report"],
  [/^\W*(board |council )?(discussion|consideration)\b.{0,20}\bdirection to staff\b/i, "a direction to staff"],
  [/\bdirecting the (city |town |county |village )?\w+ (officer )?to (schedule|file)\b/i, "a direction to staff"],
  [/^\W*(follow[- ]?up )?discussion (regarding|of|on)\b(?!.*\baction\b)/i, "a discussion"],
]; // prettier-ignore
/** Bodies that send a matter on: their approval is not the government's. */
const PLANNING_BODY = /\b(plan(ning)?|zoning)\b.{0,14}\b(commission|board|committee)\b/i;
const COMMITTEE = /\bcommittee\b/i;
/**
 * The note for an approval that is only a step by its own title, by the body that voted or by the
 * agenda's section: a hearing set, a recommendation, a committee's vote, a first reading.
 */
export function stepOfItem({ title, body, section }) {
  const said = oneLine(title);
  const byTitle = STEP_TITLES.find(([re]) => re.test(said));
  if (byTitle) return ` (${byTitle[1]})`;
  if (/^\W*(ordinances?\W+)?(for )?(first reading|introduction)\b(?!.*second)/i.test(oneLine(section))) return " (first reading)"; // prettier-ignore
  if (PLANNING_BODY.test(oneLine(body))) return " (a planning body's vote)";
  return COMMITTEE.test(oneLine(body)) ? " (a committee's vote)" : null;
}

/** The portal's own unfilled field ("approve [AGENDA_ITEM_NAME]") is not part of the result. */
const withoutPlaceholder = (action) =>
  typeof action === "string" ? action.replace(/\s*\[[A-Z]+(?:_[A-Z]+)+\]/g, "") : action;

export const BY_CONSENT = "approved with the consent agenda";
export const ON_CONSENT = "no result recorded for this item; it was on the consent agenda";
/** Words that say an item may have been taken off the consent agenda or put off. */
const TAKEN_OFF =
  /\b(pull(ed|ing)?|remov(ed?|al|ing)|except(ion|ing|ed)?|exclud\w+|minus|balance|remaining|postpon\w+|separate(ly)?|withdr\w+|tabled?|defer\w*|continued? to)\b/i;
const CONSENT_ENDS =
  /\b(end|pulled|removed|continued|non)\b.{0,20}\bconsent\b|\bconsent\b.{0,20}\b(ends?|continued)\b/i;
/** A heading that starts another part of the meeting, not a department inside the consent block. */
const OTHER_PART =
  /\b(public hearings?|regular|(new|old|unfinished|other) business|action (items|agenda)|discussion|adjourn\w*|executive|closed session|presentations?|public comments?|further consideration|scheduled matters|routine agenda|work session|addend(a|ums?))\b/i;
/** A matter that the platform files as a consent item: "Consent Items", "Consent Calendar". */
const TYPED_CONSENT = /^\W*consent\b/i;
/** Or as something that is never one, whatever heading it stands under. */
const TYPED_OTHER =
  /\b(presentation|discuss\w*|work session|administrator|closed session|further consideration)\b/i;
/** A heading's standing text ("items may be removed on request"), not what happened. */
const STANDING_TEXT = /\b(routine|may be|request(s|ed)?|unless|desires?|wish(es)?)\b/i;
const ITEM_NUMBERS = /\b\d+(?:\.{1,2}\d+){1,3}\b/g;
const NUMBER_RANGE = /\d\s*(?:-|–|through|thru|to)\s*\d+\.\d/i;
/** A heading over the items taken off: what stands under the consent agenda is then in doubt. */
const TAKEN_OFF_HEADING = /\b(pulled|removed)\b.{0,30}\bconsent\b/i;
/**
 * Whether a motion on the consent agenda names, by number, the items it leaves out, and not this
 * one: "to approve 7.1.1 through 7.8.1, excluding 7.2.1".
 */
function leftOutOthers(texts, number) {
  const mine = /^\d+(\.\d+)+/.exec(oneLine(number))?.[0];
  if (!mine) return false;
  return texts
    .filter((x) => TAKEN_OFF.test(x))
    .every((x) => {
      // Numbers can stand before the word too ("7.2.1 was removed"); a range of them is not read.
      const at = x.search(TAKEN_OFF);
      const named = x.slice(at).match(ITEM_NUMBERS) ?? [];
      const before = x.slice(0, at).match(ITEM_NUMBERS) ?? [];
      if (NUMBER_RANGE.test(x.slice(at)) && !/\bapprov\w*/i.test(x.slice(at))) return false;
      return named.length + before.length > 0 && ![...named, ...before].includes(mine);
    });
}
/** Whether a motion lists the items it approves ("Items 8-11 and 13-26") and this one is not there. */
function leftOutOfList(texts, number) {
  const mine = /^\W*(\d+)\W*$/.exec(oneLine(number))?.[1];
  if (!mine) return false;
  return texts.some((x) => {
    const list = /\bitems?\s+(\d+(?:\s*(?:-|–|through|thru|to|,\s*and|,|and|&)\s*\d+)+)/i.exec(
      x,
    )?.[1];
    if (!list || !/\b(approv|adopt|pass|accept)/i.test(x)) return false;
    const parts = list
      .split(/\s*(?:,\s*and|,|\band\b|&)\s*/i)
      .map((p) => p.split(/\D+/).map(Number));
    return !parts.some(([low, high = low]) => low <= Number(mine) && Number(mine) <= high);
  });
}
/**
 * The items of a stored answer that stand on a consent agenda and that have no
 * action of their own: [{name, approved}]. `approved` only when the vote passed and no text of the
 * meeting's motions speaks of an item taken off or put off, unless it names others by number.
 */
export function consentItemsOf(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  const plain = (x) => oneLine(String(x ?? "").replace(/<[^>]+>/g, " "));
  const out = [];
  if (Array.isArray(j)) {
    const about = (x) => /\bconsent\b/i.test(`${plain(x?.EventItemTitle)} ${plain(x?.EventItemActionText)}`); // prettier-ignore
    // The vote on the agenda itself: a matter whose title says "consent" (to a lease) is not it.
    const theVote = (x) =>
      /\bconsent (agenda|calendar|items?|docket)\b/i.test(
        `${plain(x?.EventItemTitle)} ${plain(x?.EventItemActionText)}`,
      ) ||
      (!x?.EventItemMatterId && about(x));
    const passed = j.some((x) => theVote(x) && x.EventItemPassedFlagName === "Pass");
    // A standing slot for removals ("REMOVAL OF ITEM(S) FROM CONSENT AGENDA") with nothing noted
    // under it says nothing was removed.
    const emptySlot = (x) =>
      /^\W*removal of items?\W/i.test(plain(x?.EventItemTitle)) &&
      !x.EventItemMatterId &&
      !x.EventItemActionName &&
      !plain(x.EventItemActionText) &&
      !plain(x.EventItemMinutesNote);
    const said = j.filter((x) => !emptySlot(x) && (about(x) || /\bagenda\b/i.test(plain(x?.EventItemTitle)))); // prettier-ignore
    const headings = said
      .map((x) => plain(x.EventItemTitle))
      .filter((x) => x.length < 150 && !STANDING_TEXT.test(x));
    const motions = said.map((x) => `${plain(x.EventItemActionText)} ${plain(x.EventItemMinutesNote)}`); // prettier-ignore
    const texts = [...headings, ...motions];
    const whole = !texts.some((x) => TAKEN_OFF.test(x));
    // The answer lists entries in no fixed order, and a heading in its own order cannot be trusted
    // to close the consent agenda ("Business"). The numbering can: B.2 stands under "B. Consider
    // approval of consent agenda items".
    const parts = j
      .filter(
        (x) =>
          !x?.EventItemMatterId &&
          !emptySlot(x) &&
          !CONSENT_ENDS.test(plain(x?.EventItemTitle)) &&
          /\bconsent (agenda|calendar|docket)\b/i.test(plain(x?.EventItemTitle)),
      ) // prettier-ignore
      .map((x) => /^([A-Z]|\d+)\W*$/i.exec(plain(x.EventItemAgendaNumber))?.[1])
      .filter(Boolean);
    const numbered = (x) => parts.includes(/^([A-Z]|\d+)\.\d+\W*$/i.exec(plain(x?.EventItemAgendaNumber))?.[1]); // prettier-ignore
    let inside = false;
    for (const x of j) {
      const title = plain(x?.EventItemTitle);
      if (!x?.EventItemMatterId && title.length < 90) {
        if (CONSENT_ENDS.test(title)) inside = false;
        else if (/\bconsent\b/i.test(title)) inside = true;
        else if (OTHER_PART.test(title)) inside = false;
        continue;
      }
      if (x.EventItemActionName || x.EventItemPassedFlagName) continue;
      const type = plain(x.EventItemMatterType);
      const typed = TYPED_CONSENT.test(type) || TYPED_CONSENT.test(plain(x.EventItemMatterStatus));
      if (TYPED_OTHER.test(type) || !(inside || typed || numbered(x) || x.EventItemConsent === 1))
        continue;
      const noted = `${plain(x.EventItemActionText)} ${plain(x.EventItemMinutesNote)}`;
      const approved =
        passed &&
        !TAKEN_OFF.test(noted) &&
        !leftOutOfList(motions, x.EventItemAgendaNumber) &&
        (whole || leftOutOthers(texts, x.EventItemAgendaNumber));
      out.push({ name: wordsOf(title), approved });
    }
    return out;
  }
  let pulled = false;
  // `inside`: null outside a consent agenda, else whether its vote passed with nothing taken off.
  const walk = (x, inside) => {
    if (Array.isArray(x)) return x.forEach((y) => walk(y, inside));
    if (!x || typeof x !== "object") return;
    const name = plain(x.agendaObjectItemName);
    const votes = Array.isArray(x.minutesItemVotes) ? x.minutesItemVotes : [];
    if (name.length < 90 && TAKEN_OFF_HEADING.test(name) && !STANDING_TEXT.test(name))
      pulled = true;
    if (inside !== null && name && !votes.length)
      out.push({ name: wordsOf(name), approved: inside });
    const consent = /\bconsent\b/i.test(name) && !CONSENT_ENDS.test(name);
    const here = consent
      ? votes.some((v) => v.passFail === 1) &&
        !votes.some((v) => v.passFail === -1) &&
        !votes.some((v) => TAKEN_OFF.test(oneLine(v.motionName)))
      : /\baddend(a|ums?)\b/i.test(name) && name.length < 40
        ? null
        : inside;
    Object.values(x).forEach((y) => walk(y, here));
  };
  walk(j, null);
  return pulled ? out.map((x) => ({ ...x, approved: false })) : out;
}

/**
 * An item's entry among consentItemsOf's: the public title can mask a name in it or end early, so
 * its parts are looked for, in order. Undefined when two entries fit and only one was approved.
 */
export function consentOf(items, title) {
  const parts = oneLine(title).split(MASKS).map(wordsOf).filter((x) => x.length > 3); // prettier-ignore
  const fits = (items ?? []).filter((x) => {
    let at = 0;
    return parts.length > 0 && parts.every((p) => (at = x.name.indexOf(p, at) + 1) > 0);
  });
  return fits.every((x) => x.approved === fits[0].approved) ? fits[0] : undefined;
}

/** The agenda section each CivicClerk item stands under: [{name, section}]. */
export function sectionsOf(body) {
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  const out = [];
  const walk = (x, section) => {
    if (Array.isArray(x)) return x.forEach((y) => walk(y, section));
    if (!x || typeof x !== "object") return;
    const name = oneLine(String(x.agendaObjectItemName ?? "").replace(/<[^>]+>/g, " "));
    if (name && section) out.push({ name: wordsOf(name), section });
    Object.values(x).forEach((y) => walk(y, name || section));
  };
  walk(j, "");
  return out;
}

const MASK_WORDS = 8;
/**
 * The words each mask stands for, or null when the text does not hold the quote. The parts around
 * the masks must follow each other with 1 to 8 words between. A search by position, not a regular
 * expression: with several masks one took minutes on a long agenda.
 */
export function maskedWords(quoteParts, text, max = MASK_WORDS) {
  // A full stop after a masked name belongs to the name's word in the text ("Voss." is one word).
  const parts = quoteParts.map((p, n) => (n ? p.replace(/^[. ]+/, "") : p));
  const hay = ` ${text} `;
  const isWord = (at, len) => (len === 0 || hay[at - 1] === " ") && hay[at + len] === " ";
  const first = parts.findIndex((p) => p !== "");
  if (first < 0) return null;
  const next = (n, end) => {
    if (n === parts.length) return [];
    const rest = hay.slice(end + 1, end + 1 + 400);
    const words = rest.split(" ").slice(0, max);
    if (parts[n] === "") {
      const more = n === parts.length - 1 ? [] : null; // two masks side by side: unclear
      return more && words[0] ? [words.join(" ").trim(), ...more] : null;
    }
    let at = end + 1;
    for (const w of words) {
      if (!w) return null;
      at += w.length + 1;
      if (hay.startsWith(parts[n], at) && isWord(at, parts[n].length)) {
        const more = next(n + 1, at + parts[n].length);
        if (more) return [hay.slice(end + 1, at - 1), ...more];
      }
    }
    return null;
  };
  if (first > 1) return null;
  for (let at = hay.indexOf(parts[first]); at >= 0; at = hay.indexOf(parts[first], at + 1)) {
    if (!isWord(at, parts[first].length)) continue;
    const before = hay.slice(0, at).trim().split(" ").slice(-max).join(" ");
    if (first === 1 && !before) continue;
    const more = next(first + 1, at + parts[first].length);
    if (more) return first === 1 ? [before, ...more] : more;
  }
  return null;
}

export const CUT = "...";
/**
 * Whether a quote is in an answer's text word for word. "..." marks a cut: each part must be there.
 * A masked name matches 1 to 8 words, one with a masked address or contact beside it up to 16.
 */
export function quoteInText(quote, text) {
  const pieces = String(quote).split(CUT).map((p) => p.trim()).filter(Boolean); // prettier-ignore
  const inText = (piece) => {
    // Two masks with nothing but punctuation between them hide one run of words.
    const all = piece.split(MASKS).map(wordsOf);
    const parts = all.filter((p, n) => p !== "" || n === 0 || n === all.length - 1);
    if (parts.length === 1) return ` ${text} `.includes(parts[0]);
    return (
      parts.every((p) => p === "") ||
      maskedWords(
        parts,
        text,
        piece.replaceAll(NAME_MASK, "").search(MASKS) < 0 ? MASK_WORDS : 2 * MASK_WORDS,
      ) !== null
    );
  };
  const longest = Math.max(0, ...String(quote).split(CUT).join(NAME_MASK).split(MASKS).map((p) => wordsOf(p).length)); // prettier-ignore
  return longest >= 8 && pieces.every(inText);
}

/**
 * Puts back phrases the name screen hid although they are not names. `known` lists phrases a
 * person approved (topics.json "not_names"). One with a mask in it ("Councilmembers [name
 * withheld]") puts back the ordinary word and keeps the name hidden. Returns the text and the
 * phrases still hidden.
 */
export function unmask(text, stored, known) {
  const parts = String(text).split(NAME_MASK);
  if (parts.length === 1) return { text, hidden: [] };
  const found = maskedWords(parts.map(wordsOf), stored);
  const twice = known.find((k) => k.split(NAME_MASK).length > 2);
  if (twice) throw new Error(`not_names: one mask at most in "${twice}"`);
  const around = known.filter((k) => k.includes(NAME_MASK)).map((k) => [k, ...k.split(NAME_MASK).map(wordsOf)]); // prettier-ignore
  const byWords = new Map(
    known.filter((k) => !k.includes(NAME_MASK)).map((k) => [wordsOf(k).replace(/\.$/, ""), k]),
  );
  // At the start or end of a title only one side of the name is known, so the words found there
  // are the 8 next to it: a known phrase must touch the title.
  const phraseAt = (n) => {
    const words = found?.[n]?.replace(/\.$/, "");
    if (words === undefined) return undefined;
    // Only between two known pieces of text are the hidden words exactly these.
    if (wordsOf(parts[n]) !== "" && wordsOf(parts[n + 1]) !== "")
      for (const [k, before, after] of around)
        if (words.length > before.length + after.length + 1 && words.startsWith(before && `${before} `) && words.endsWith(after && ` ${after}`)) return k; // prettier-ignore
    for (const [w, k] of byWords) {
      if (words === w) return k;
      if (n === 0 && wordsOf(parts[0]) === "" && words.endsWith(` ${w}`)) return k;
      if (n === parts.length - 2 && /^\.?$/.test(wordsOf(parts.at(-1))) && /^\.? /.test(words.startsWith(w) ? words.slice(w.length) : "")) return k; // prettier-ignore
    }
    return undefined;
  };
  const hidden = [];
  const out = parts.slice(1).reduce((t, p, n) => {
    const phrase = phraseAt(n);
    if (!phrase) hidden.push(found?.[n] ?? null);
    // The mask leaves the full stop of "Stat." in the text: do not write it twice.
    return (
      t +
      (phrase?.endsWith(".") && p.startsWith(".") ? phrase.slice(0, -1) : (phrase ?? NAME_MASK)) +
      p
    );
  }, parts[0]);
  return { text: out, hidden };
}

/** How topics.json "withheld_names" writes a name: a hash, because the repository is public. */
export const nameHash = (name) => sha(wordsOf(name).replace(/\.$/, "")).slice(0, 16);

/**
 * Masks names the export's name screen missed: private people (applicants, litigants, speakers,
 * a company's representative) a reader found. `hashes` is topics.json "withheld_names".
 */
export function withholdNames(text, hashes) {
  if (!hashes?.length) return text;
  const set = new Set(hashes);
  const words = [...String(text).matchAll(/[\p{L}][\p{L}'’.-]*/gu)];
  let out = "";
  let end = 0;
  for (let i = 0; i < words.length; i++)
    for (let n = Math.min(5, words.length - i); n >= 1; n--) {
      const last = words[i + n - 1];
      const stop = last.index + last[0].replace(/(['’][sS]?)?\.?$/, "").length;
      const run = text.slice(words[i].index, stop);
      if (/[^\p{L}\s'’.-]/u.test(run) || !set.has(nameHash(run))) continue;
      out += text.slice(end, words[i].index) + NAME_MASK;
      end = stop;
      i += n - 1;
      break;
    }
  return out + text.slice(end);
}

const APPROVED =
  /\b(approv\w*|ordered|adopt\w*|pass(ed|age)?|enact\w*|authoriz\w*|carried|accept(ed)?)\b/i;
const TURNED_DOWN = /\b(fail(ed)?|den(y|ied)|reject(ed)?|defeated)\b/i;
/** Actions that settle nothing: put off, sent on, talked about, a first step, or about another item. */
const NOT_SETTLED =
  /\b(tabled?|off table|postpone\w*|defer\w*|withdr\w+|held|hold|continued?|re-?refer\w*|referred|removed?|pulled|discharged|recommend\w*|for filing|do pass|informational|no action|discussed(?! and motion)|first reading|(call|calling|schedule|set|initiate)\b.{0,30}\bpublic hearing|not support|item ["“'])|^(to )?amend\b/i;
/** A motion to turn the matter down: when that motion failed, nothing was turned down. */
const TO_TURN_DOWN = /\b(den(y|ied|ial)|reject(ed)?|disapprov\w*)\b/i;
const FIRST_READING = /\bfirst reading\b/i;
const LATER_READING = /\b(second|third|final) (and final )?reading|adoption\b/i;
const SECOND_READING = /\bsecond reading\b/i;
const LAST_READING = /\b(third|final) reading\b/i;
/**
 * The outcome of the matter, from the record's own action word. The platform's mark is about the
 * motion: "passed" next to "Tabled" settled nothing, and "Denied" next to "passed" was turned
 * down. A mark that the word does not bear out is "other"; the recorded wording is shown with it.
 */
export function matterOutcome(outcome, action) {
  if (!outcome) return null;
  const a = oneLine(action);
  if (NOT_SETTLED.test(a)) return "other";
  const down = TURNED_DOWN.test(a);
  const up = APPROVED.test(a);
  if (down && up) return "other";
  if (outcome === "passed") return down ? "failed" : up ? "passed" : "other";
  // "Approved" is a result; "Approve" is only what was moved.
  const result = /^(approved|adopted|passed)\b/i.test(a);
  if (outcome === "failed") return down || (up && !result) ? "failed" : "other";
  if (down) return "failed";
  if (result) return "passed";
  // The platform lists a vote without its result: a motion's wording says nothing more.
  return up || a === "" ? null : "other";
}

/**
 * How much a recorded action says about the matter: 2 passed or failed, 1 put off or withdrawn (the
 * portal often gives these no mark), 0 a step or nothing ("Taken off table", "Suspend the rules").
 */
export function weightOf(item) {
  // "Denied" marked "Fail" can also be a motion to deny that failed: a later step weighs as much.
  if (item.outcome === "failed" && TURNED_DOWN.test(item.action ?? "")) return 1;
  if (["passed", "failed"].includes(resultOf(item))) return 2;
  const a = item.action ?? "";
  return /\b(tabled?|withdr\w+|defer\w*|postpone\w*|held|hold|continued?|denied|veto\w*|reconsider\w*)\b/i.test(
    a,
  ) && !/off table|recommend|item ["“']/i.test(a)
    ? 1
    : 0;
}

/**
 * Both wordings when one meeting passed one motion on a matter and turned down another: neither
 * "passed" nor "failed" is the whole answer. Null when its motions agree.
 */
const mixedVotes = (m, group) => {
  const result = resultOf;
  const day = group.filter((i) => i.meeting.meeting_date === m.meeting.meeting_date);
  const down = result(m) === "failed" ? m : day.find((i) => /^motion failed$/i.test(oneLine(i.action))); // prettier-ignore
  const up = result(m) === "passed" ? m : day.find((i) => result(i) === "passed");
  return up && down ? `${oneLine(up.action)}; ${oneLine(down.action)}` : null;
};

/** Whether the stored record says in words that the motion marked "Pass" failed. */
const markDisputed = (item, text) => {
  const at = text.indexOf(`pass ${wordsOf(item.title).slice(0, 80)}`);
  return at > 0 && /the motion failed\W*$/.test(text.slice(Math.max(0, at - 30), at));
};

/**
 * The recorded action without the private names a reader found (buildRows masked the others). A
 * stray letter in the motion field ("t") is no wording.
 */
export const cleanAction = (action, withheld) => {
  const a = withholdNames(oneLine(action).replace(/[\u200b-\u200d\ufeff]/g, ""), withheld);
  if (/^none$/i.test(a)) return ""; // a motion the clerk left unnamed
  // A motion about a listed item ("approve item A") does not say which one it means.
  return /\p{L}{2}/u.test(a) && !/\bitems? ["“']/i.test(a) ? a : "";
};

const ORG = /\b(county|city|town|township|village|state|states|district|bank|people|board|commission|council|department|university|hospital|association|authority|tribe|nation|pharma\w*|llc|l\.?p|inc|corp|co|company|companies|trust|fund|re|matter|cvs|walgreens?|walmart|mckesson|janssen|teva|allergan|kroger|albertsons?|flock|axon|attorney|manager|police|chief|director|staff|clerk|treasurer|mayor)\b/i; // prettier-ignore
/**
 * Masks a person who is a party of a lawsuit ("Example v. City of ...") or who presents an item for
 * a firm ("Presented by: ..."), whatever the screen said.
 */
export function maskPeople(text) {
  const person = "[A-Z][\\p{Ll}'’-]+(?: (?:[A-Z]\\.|[A-Z][\\p{Ll}'’-]+)){0,2}";
  const party = new RegExp(
    `(?<=^|[·•;:()\\d–—-]\\s*)(${person})(?=,? et al\\.?,? vs?\\.? |,? vs?\\.? )`,
    "gu",
  );
  const other = new RegExp(`(?<= vs?\\.? )(${person})(?=\\s*(?:[,;(·]|$))`, "gu");
  const mask = (m) => (ORG.test(m) ? m : NAME_MASK);
  const presenter = new RegExp(`(?<=present(?:ed by|er): )(${person})(?=[,;)&]| and | Adoption| First| Second|$)`, "giu"); // prettier-ignore
  return String(text).replace(party, mask).replace(other, mask).replace(presenter, mask);
}

/** A result some portals print as the title's last sentence: "... Section 24.1. Approved." */
const RESULT_IN_TITLE = /[.)]\s+(approved|adopted|denied|tabled|withdrawn|postponed)\.?$/i;

/** Dollar amounts written in a text, in order and without repeats. */
export function dollarAmounts(text) {
  const out = [];
  // "$500,000 K Street" and "$250,000 M-1 zoning" are not thousands and millions.
  const re =
    /\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s*-?\s*(thousand|million|billion)\b|((?:M|B|K)|(?<!,\d{3})\s(?:M|B|K)(?!-\d))\b)?/gi;
  for (const m of String(text ?? "").matchAll(re)) {
    const n = Number(m[1].replace(/,/g, ""));
    const u = (m[2] ?? m[3] ?? "").trim().toLowerCase();
    const x = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, billion: 1e9, b: 1e9 }[u] ?? 1;
    const v = Math.round(n * x * 100) / 100;
    if (v > 0 && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * The text without the amounts it takes from or gives to another named fund ("$2M from the Highway
 * Cash Fund") when `own` names the topic's fund and the text has an amount of that fund.
 */
export function ownFundText(text, own) {
  if (!own) return text;
  const part =
    /\$\s?\d[\d,.]*\d?\s?(?:M|B|K|million|billion)?\s+(?:from|to) (?:the )?[^$;]{0,80}?(?:Fund\b|\(\d{4}\))/g;
  const mine = new RegExp(own, "i");
  const parts = text.match(part) ?? [];
  if (!parts.some((x) => mine.test(x))) return text;
  return text.replace(part, (x) => (mine.test(x) ? x : ""));
}

const YEARS =
  /\b(\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty)\b[^a-z]{0,6}[- ]years?\b/gi;
/** Whether a text names two different terms: then the row gives none, for either would be half true. */
export const manyTerms = (text) =>
  new Set([...text.matchAll(YEARS)].map((m) => m[1].toLowerCase())).size > 1;

/** Facet values (vendor, instrument, ...) whose pattern a text matches. */
export function facetsOf(facets, text) {
  const out = {};
  for (const [name, f] of Object.entries(facets ?? {})) {
    if (f.capture) {
      const m = new RegExp(f.capture, "i").exec(text);
      if (m) out[name] = m[1];
      continue;
    }
    const hits = f.values.filter((v) => new RegExp(v.pattern, v.case ? "" : "i").test(text));
    if (hits.length) out[name] = f.many ? hits.map((v) => v.value).join("; ") : hits[0].value;
  }
  return out;
}

/**
 * What an item's own description names where its row has no value for a facet, or only one the
 * facet lists as `vague`: a list for a person to read, never written into a row. On 2026-12-24 the
 * description alone gave the title's own label for 55 of 65 surveillance rows and 147 of 161 tax
 * rows: it also names the board that meets, asks questions, and tells the history of a plan.
 */
export function namedInDescription(facets, detail, description) {
  if (!description) return [];
  return Object.entries(facets ?? {}).flatMap(([facet, f]) => {
    const vague = f.vague ?? [];
    if (!f.values || (detail[facet] && !vague.includes(detail[facet]))) return [];
    return f.values.flatMap((v) => {
      if (vague.includes(v.value)) return [];
      // The first three places, each once: the first may be only the name of a board.
      const words = [];
      let end = 0;
      for (const m of description.matchAll(new RegExp(v.pattern, v.case ? "g" : "gi"))) {
        if (words.length === 3) break;
        if (m.index < end) continue;
        end = m.index + m[0].length + 150;
        words.push(description.slice(Math.max(0, m.index - 150), end));
      }
      return words.length ? [{ facet, value: v.value, words: words.join(" ... ") }] : [];
    });
  });
}

/** Groups one matter across meetings: a Legistar file number, else the title. */
export function matterKey(item) {
  const file = item.platform === "legistar" ? oneLine(item.matter_file) : "";
  return file
    ? `${item.government_id}:file:${file.toLowerCase()}`
    : `${item.government_id}:title:${createHash("sha256").update(wordsOf(item.title)).digest("hex").slice(0, 16)}`;
}

export function countRows(rows) {
  const shown = rows.filter((r) => r.status === "shown");
  const by = (f) => {
    const c = {};
    for (const r of shown) for (const k of [f(r)].flat()) if (k) c[k] = (c[k] ?? 0) + 1;
    return Object.fromEntries(
      Object.entries(c).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    );
  };
  const people = new Map(shown.map((r) => [r.gov_id, r.population ?? 0]));
  const dates = shown.map((r) => r.date).sort();
  return {
    rows: shown.length,
    matters: new Set(shown.map((r) => r.matter_key)).size,
    governments: people.size,
    states: new Set(shown.map((r) => r.state)).size,
    population: [...people.values()].reduce((a, b) => a + b, 0),
    held_rows: rows.length - shown.length,
    first_date: dates[0] ?? null,
    last_date: dates.at(-1) ?? null,
    by_category: by((r) => r.category),
    by_state: by((r) => r.state),
    by_outcome: by((r) => r.outcome ?? "none_recorded"),
    by_evidence: by((r) => r.evidence),
    with_amount: shown.filter((r) => r.amount_usd !== null).length,
  };
}

const ROW_KEYS = [
  "id", "topic", "gov_id", "government", "state", "population", "date", "body", "platform",
  "category", "title", "detail", "outcome", "outcome_text", "outcome_basis", "amount_usd",
  "amounts", "quote", "record_url", "source_url", "sha256", "stored_copy", "item_ids", "dates",
  "matter_key", "evidence", "status", "hold_reason", "added_on",
]; // prettier-ignore

/** Problems that make a row unfit to write: the format's contract, checked on every build. */
export function rowProblems(row, topic) {
  const p = [];
  const need = (ok, what) => ok || p.push(what);
  for (const k of ROW_KEYS) need(k in row, `no ${k}`);
  for (const k of Object.keys(row))
    need([...ROW_KEYS, "label", "resident_words"].includes(k), `unknown field ${k}`);
  need([undefined, AGENDA_NOT_MATCHED].includes(row.label), `label ${row.label}`);
  need([undefined, true].includes(row.resident_words), "resident_words");
  need(row.topic === topic.id, "topic");
  need(/^\d{4}-\d{2}-\d{2}$/.test(row.date), "date");
  need(row.category in topic.categories, `category ${row.category}`);
  need([null, "passed", "failed", "other"].includes(row.outcome), `outcome ${row.outcome}`);
  need(
    (row.outcome === null) === (row.outcome_basis === null) &&
      [null, "platform", "document"].includes(row.outcome_basis),
    "outcome_basis",
  );
  need(row.evidence in EVIDENCE_LEVELS, `evidence ${row.evidence}`);
  need(["shown", "held"].includes(row.status), `status ${row.status}`);
  need((row.status === "held") === (row.hold_reason !== null), "hold_reason");
  if (row.status === "shown") {
    need(row.evidence !== "partial", "a partial row is shown");
    need(oneLine(row.quote).length >= 8, "quote");
    need(/^https:\/\//.test(row.record_url ?? ""), "record_url");
    need(/^[0-9a-f]{64}$/.test(row.sha256 ?? ""), "sha256");
  } else {
    // A held row is not checked, and the repository is public: it carries no words of the record.
    need(row.quote === null, "a held row has a quote");
    need(Object.keys(row.detail).length === 0, "a held row has details");
  }
  return p;
}

/** A row as it is written when it is held: ids, link and hash, none of the record's words. */
export const holdRow = (row, reason) => ({
  ...row,
  status: "held",
  hold_reason: reason,
  quote: null,
  detail: {},
  amount_usd: null,
  amounts: [],
  outcome_text: null,
});

/** The rows file: one row per line, keys in the documented order. */
export function rowsFile(topic, asOf, rows, lastId) {
  const seen = new Set();
  for (const r of rows) {
    const p = rowProblems(r, topic);
    if (seen.has(r.id)) p.push("repeated id");
    seen.add(r.id);
    if (p.length) throw new Error(`${r.id}: ${p.join(", ")}`);
  }
  const line = (r) => JSON.stringify(Object.fromEntries([...ROW_KEYS, ...["label", "resident_words"].filter((k) => r[k])].map((k) => [k, r[k]]))); // prettier-ignore
  const head = { format: ROWS_FORMAT, topic: topic.id, as_of: asOf, last_id: lastId };
  return `${JSON.stringify(head).slice(0, -1)},"rows":[\n${rows.map(line).join(",\n")}\n]}\n`;
}

/** How many known items the page leaves out, and why; null when it leaves out none. */
export function leftOut(rows) {
  const held = rows.filter((r) => r.status === "held");
  const missing = held.filter((r) => r.hold_reason === "not_in_public_data");
  const unmatched = missing.filter((r) => r.platform === "civicclerk").length;
  const parts = [
    [unmatched, "the meeting's full item list has not been matched to its printed agenda"],
    [missing.length - unmatched, "no longer in our public files"],
    [
      held.length - missing.length,
      "did not hold up against the record, or could not be read clearly",
    ],
  ].filter(([n]) => n > 0);
  return held.length
    ? `Known rows on this topic that are not shown: ${held.length} (${parts.map(([n, why]) => `${n}: ${why}`).join("; ")}).`
    : null;
}

/** The meta file: everything a page says around the rows. `checks` null = not checked yet. */
export function metaFile(
  topic,
  { asOf, rows, rowsText, searched, checks, reviewed = [], minutes },
) {
  const check = checkBlock(checks, rowsText);
  const facets = Object.fromEntries(
    Object.entries(topic.facets ?? {}).map(([k, f]) => [k, f.label]),
  );
  const first = rows.map((r) => r.date).sort()[0] ?? null;
  return `${JSON.stringify(
    {
      format: META_FORMAT,
      topic: topic.id,
      title: topic.title,
      definition: topic.definition,
      as_of: asOf,
      publishable: isPublishable(check),
      searched: { ...searched, platforms: ["Legistar", "CivicClerk", "eScribe"], first_row: first },
      categories: topic.categories,
      detail_labels: {
        recipient: "Recipient",
        term: "Term",
        jobs: "Jobs",
        ...facets,
      },
      evidence_levels: EVIDENCE_LEVELS,
      counts: countRows(rows),
      accuracy: check,
      missed: checks?.missed ?? null,
      limits: [...topic.limits, leftOut(rows), minutes && minutesLimit(minutes), MAY_BE_WRONG].filter(Boolean), // prettier-ignore
      // Of topics.json "not_names", those this topic's shown rows hold.
      reviewed_names: reviewed.filter((w) => rows.some((r) => r.quote?.includes(w))),
    },
    null,
    2,
  )}\n`;
}

const JUDGEMENT_COLUMNS = ["item_id", "title_key", "hash", "decision", "category", "by", "reason"];
const csvCell = (v) =>
  /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);

/** The judgement ledger (ids and decisions, never titles), in item order. */
export function judgementsFile(judgements) {
  const rows = [...judgements.values()].sort((a, b) => a.item_id - b.item_id);
  return [JUDGEMENT_COLUMNS, ...rows.map((j) => JUDGEMENT_COLUMNS.map((c) => j[c] ?? ""))]
    .map((r) => `${r.map(csvCell).join(",")}\n`)
    .join("");
}

export function judgementProblems(j, topic) {
  const p = [];
  if (!DECISIONS.includes(j.decision)) p.push(`decision ${j.decision}`);
  if (j.decision === "keep" && !(j.category in topic.categories)) p.push(`category ${j.category}`);
  if (j.decision !== "keep" && j.category) p.push("a category on a row that is not kept");
  if (!["hand", "rule", "same_title", "pilot"].includes(j.by)) p.push(`by ${j.by}`);
  return p;
}

/**
 * What to do with each candidate item, cheapest first: a judgement made on the same content
 * stands; else a drop rule settles it; else an item with the same title at the same government
 * takes that judgement; else a person reads it. Returns {settled: Map, toRead: groups}.
 */
export function planJudgements(topic, items, judgements) {
  const rules = (topic.drop_rules ?? []).map((r) => ({
    ...r,
    re: new RegExp(r.pattern, r.case ? "" : "i"),
    unless: r.unless ? new RegExp(r.unless, "i") : null,
  }));
  const settled = new Map();
  const byTitle = new Map();
  // Items a re-read replaced are gone from the files; their answers still stand by title.
  for (const j of judgements.values())
    if (j.by !== "rule" && j.title_key && (!byTitle.has(j.title_key) || j.by === "hand")) byTitle.set(j.title_key, j); // prettier-ignore
  const key = titleKey;
  const ruleOf = (i) => rules.find((r) => r.re.test(i.title) && !r.unless?.test(i.title));
  // A rule drops an item, or keeps it as the kind it names.
  const ruled = (r) => (r?.keep ? { decision: "keep", category: r.keep } : { decision: r ? "drop" : null, category: "" }); // prettier-ignore
  const rest = [];
  const counts = { stands: 0, rule: 0, same_title: 0, to_read: 0 };
  for (const i of items) {
    const j = judgements.get(Number(i.item_id));
    // A reader's call beats a rule. Any other call is tried on today's rules again, so a new rule
    // reaches items judged before it, and an item a removed rule had dropped is read.
    const now = ruled(ruleOf(i));
    const sameRule = j?.decision === now.decision && (now.decision !== "keep" || (j.category === now.category && j.reason === ruleOf(i).reason)); // prettier-ignore
    const stands = j && j.hash === contentHash(i) && (j.by === "hand" || (j.by === "rule" ? sameRule : !ruleOf(i))); // prettier-ignore
    if (stands) {
      settled.set(Number(i.item_id), { ...j, title_key: key(i) });
      if (j.by !== "rule" && (!byTitle.has(key(i)) || j.by === "hand")) byTitle.set(key(i), j);
      counts.stands++;
    } else rest.push(i);
  }
  const groups = new Map();
  for (const i of rest) {
    const base = { item_id: Number(i.item_id), title_key: key(i), hash: contentHash(i) };
    const rule = ruleOf(i);
    // A kept item whose action or outcome changed is read again: its kind may have changed.
    const own = judgements.get(base.item_id);
    const changed = own?.decision === "keep" && own.title_key === key(i) && own.hash !== base.hash;
    const same = changed ? null : byTitle.get(key(i));
    if (rule && byTitle.get(key(i))?.by !== "hand") {
      settled.set(base.item_id, { ...base, ...ruled(rule), by: "rule", reason: rule.reason }); // prettier-ignore
      counts.rule++;
    } else if (same) {
      settled.set(base.item_id, { ...same, ...base, by: "same_title" });
      counts.same_title++;
    } else {
      const g = groups.get(key(i)) ?? [];
      g.push(i);
      groups.set(key(i), g);
    }
  }
  counts.to_read = groups.size;
  return { settled, toRead: [...groups.values()], counts };
}

export const PASS_BAR = 95;

/**
 * Verdict lines "<row id> ok" or "<row id> wrong <what is wrong>" against the drawn ids. Every
 * drawn row needs one verdict, so a row that was hard to judge cannot be left out silently.
 */
export function readVerdicts(text, drawn) {
  const out = new Map();
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const [id, verdict, ...why] = line.split(/\s+/);
    if (!drawn.includes(id)) throw new Error(`${id} was not drawn`);
    if (out.has(id)) throw new Error(`${id} is judged twice`);
    if (verdict !== "ok" && (verdict !== "wrong" || !why.length))
      throw new Error(`${id}: write "ok", or "wrong" and what is wrong`);
    if (
      /private|\bnames? (of )?an? |(person|resident|applicant)\S* name/i.test(why.join(" ")) &&
      !/^private_name\b/.test(why[0])
    )
      throw new Error(`${id}: start the reason with private_name if a private person is named`);
    out.set(id, { ok: verdict === "ok", why: why.join(" ") });
  }
  const missing = drawn.filter((id) => !out.has(id));
  if (missing.length) throw new Error(`no verdict for ${missing.join(", ")}`);
  return out;
}

/** The accuracy block of checks.json. The bar is on the point estimate; the interval is shown. */
export function accuracyOf(verdicts, { seed, on, pool, interval }) {
  const n = verdicts.size;
  const right = [...verdicts.values()].filter((v) => v.ok).length;
  const wrong = Object.fromEntries([...verdicts].filter(([, v]) => !v.ok).map(([id, v]) => [id, v.why])); // prettier-ignore
  return {
    checked_at: on,
    seed,
    rows_to_draw_from: pool,
    n,
    right,
    percent: Math.round((1000 * right) / n) / 10,
    ci_low: interval.low,
    ci_high: interval.high,
    bar: PASS_BAR,
    passed: (100 * right) / n >= PASS_BAR && (n >= 60 || n === pool),
    private_names_found: Object.values(wrong).filter((w) => /^private_name\b/.test(w)).length,
    wrong,
  };
}

/** Throws when the check asked for was made before: a second try must not replace the first. */
export function assertNewRound(checks, seed) {
  if (checks.full_read && checks.accuracy) {
    const again = checks.second_check;
    if (!again) throw new Error("a full read gets one check, and it was made");
    if (checks.accuracy.seed === again.seed)
      throw new Error("the second check was made too: only a new full read starts again");
    if (again.seed !== seed) throw new Error(`the second check's seed is fixed: ${again.seed}`);
  }
  const seeds = [checks.accuracy, ...(checks.earlier ?? [])].filter(Boolean).flatMap((a) => [a.seed, ...(a.rounds ?? []).map((r) => r.seed)]); // prettier-ignore
  if (seeds.includes(seed))
    throw new Error(`the check with seed ${seed} was made: take a new seed`);
}

/**
 * Allows a full read's one other check, after the first (or that of the rows added since) failed
 * and its causes were corrected in all rows. The file and the seed are written down before the
 * draw, which leaves out every row a check has seen (`seen`); `why` is told on the page.
 */
export function startSecondCheck(checks, { on, seed, sha, why, seen = [] }) {
  const { full_read: read, accuracy: a, second_check: again } = checks;
  if (!read || !a) throw new Error("only a full read with a check that failed gets a second one");
  if (again) throw new Error("this topic had its second check: only a new full read starts again");
  const added = (checks.additions ?? []).filter((x) => x.accuracy);
  if (a.passed && !added.some((x) => x.fell))
    throw new Error("the check passed: there is nothing to check again");
  if (a.data_sha256 !== sha) throw new Error("record the corrections first (correct --after)");
  if ([a, ...added.map((x) => x.accuracy)].some((x) => x.seed === seed)) throw new Error("take a new seed"); // prettier-ignore
  if (!why) throw new Error("say why there is a second check: the page tells it");
  const first = { seed: a.seed, n: a.n, right: a.right, corrected: checks.corrected_after?.rows ?? [] }; // prettier-ignore
  if (added.length) first.added = added.map(({ accuracy: b }) => ({ seed: b.seed, n: b.n, right: b.right })); // prettier-ignore
  return {
    second_check: { on, seed, rows_sha256: sha, why, first },
    checked_ids: [...new Set([...(checks.checked_ids ?? []), ...seen])].sort(),
  };
}

/**
 * Records a reading of the second check that was made on incomplete packets, before the same rows
 * are read again. Once only; the page tells it, with `why`.
 */
export function incompleteReading(checks, { on, accuracy, why }) {
  const second = checks.second_check;
  if (!second || checks.accuracy.seed === second.seed) throw new Error("no second check is open");
  if (second.first_reading) throw new Error("these rows were read again once: that reading stands");
  if (accuracy.seed !== second.seed) throw new Error("not the second check's seed");
  if (!why) throw new Error("say what the packets lacked: the page tells it");
  const { n, right, wrong } = accuracy;
  return { second_check: { ...second, first_reading: { on, n, right, why, wrong } } };
}

/** A topic that needed more rounds than this passes only with a confirming round on the same rows. */
export const ROUNDS_BEFORE_CONFIRMING = 2;

/**
 * The old and new values for checks.json, which is public. Never a quote, and only the fields' names
 * when a row is held or a name was taken out: the old words are what had to go.
 */
export function changedFields(fields, was, now, why) {
  if (now.status === "held" || /name/i.test(why)) return { fields };
  const pick = (r) => Object.fromEntries(fields.filter((k) => k !== "quote").map((k) => [k, r[k] ?? null])); // prettier-ignore
  return { ...(fields.includes("quote") ? { fields } : {}), was: pick(was), now: pick(now) };
}

/** What changed between two rows files, row by row; `reasons` (id to why) must name exactly those. */
export function correctionsOf(before, after, reasons) {
  const old = new Map(before.map((r) => [r.id, r]));
  const now = new Map(after.map((r) => [r.id, r]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const changed = [...new Set([...old.keys(), ...now.keys()])].filter((id) => !same(old.get(id), now.get(id))); // prettier-ignore
  const odd = [...changed.filter((id) => !reasons.has(id)), ...[...reasons.keys()].filter((id) => !changed.includes(id))]; // prettier-ignore
  if (odd.length) throw new Error(`the changed rows and the reasons differ: ${odd.join(", ")}`);
  return changed.map((id) => {
    const [a, b] = [old.get(id), now.get(id)];
    // A held row that is shown now was never in a check: it is added, whatever its id.
    if (!a || (b?.status === "shown" && a.status === "held")) return { row: id, why: reasons.get(id), change: "added" }; // prettier-ignore
    if (!b) return { row: id, why: reasons.get(id), change: "taken out" };
    // The public files no longer carry it: nothing shows that the row was wrong.
    if (b.status === "held" && b.hold_reason === "not_in_public_data") return { row: id, why: reasons.get(id), change: "withdrawn" }; // prettier-ignore
    const fields = Object.keys({ ...a, ...b }).filter((k) => !same(a[k], b[k]));
    return { row: id, why: reasons.get(id), ...changedFields(fields, a, b, reasons.get(id)) };
  });
}

/** An earlier round counted again: a row corrected since then was wrong, whatever the reader said. */
export function restatedRound(round, ids, corrections) {
  const later = corrections.filter(
    (c) => ids.includes(c.row) && !Object.hasOwn(round.wrong, c.row),
  );
  const wrong = { ...round.wrong, ...Object.fromEntries(later.map((c) => [c.row, `counted wrong later: ${c.why}`])) }; // prettier-ignore
  const names = Object.values(wrong).filter((w) => /^(counted wrong later: )?private_name\b/.test(w)).length; // prettier-ignore
  return {
    ...round,
    right: round.n - Object.keys(wrong).length,
    private_names_found: Math.max(names, round.private_names_found ?? 0),
    wrong,
  };
}

/** Two rounds as one figure, on the bar for the whole; `interval` is of the pooled count. */
export function pooledAccuracy(first, second, wilsonOf) {
  const n = first.n + second.n;
  const right = first.right + second.right;
  const interval = wilsonOf(right, n);
  return {
    ...second,
    n,
    right,
    percent: Math.round((1000 * right) / n) / 10,
    ci_low: interval.low,
    ci_high: interval.high,
    passed: (100 * right) / n >= PASS_BAR && n >= 120,
    private_names_found: first.private_names_found + second.private_names_found,
    wrong: { ...first.wrong, ...second.wrong },
    rounds: [first, second],
  };
}

/** The rounds before this check, since the last refresh that passed. */
const roundsBefore = ({ earlier = [] }) =>
  earlier.slice(earlier.findLastIndex((e) => e.rounds && e.passed) + 1);

const count = (n) => ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"][n] ?? String(n); // prettier-ignore

/**
 * How the page tells a topic whose every row was read (checks.json "full_read"): the reading, the
 * check of the corrected file by others, and every earlier round with its figure.
 */
function methodOfFullRead(checks) {
  const { accuracy: a, full_read: f, corrected_after: after, second_check: again } = checks;
  const second = again && a.seed === again.seed ? again : null;
  const addedThen = (second?.first.added ?? []).map((x) => `${x.right} of ${x.n}`);
  const said = [
    `Every row was read against the meeting record, by AI readers, then ${a.n} were checked again by others, ${a.right} right.`,
    ...(second ? [`That is the second check. The first, counted again after its corrections, gave ${second.first.right} of ${second.first.n} right${addedThen.length ? `, and ${addedThen.join(" and ")} for the rows added after it,` : ""} and did not pass: ${second.why} We corrected this in every row, then other readers checked rows that no earlier check of this file had drawn.`] : []), // prettier-ignore
    ...(second?.first_reading ? [`Those rows were read twice. The first reading found ${second.first_reading.right} of ${second.first_reading.n} right, but ${second.first_reading.why} Two new readers then read the same rows with the full record; where they disagreed and the record did not settle it, the row counts as wrong.`] : []), // prettier-ignore
    `The first reading of ${f.read} rows found ${f.wrong} wrong; each was corrected against the record or left out before the check, which drew its rows at random.`,
    "That record is the meeting system's own; the final minutes can differ.",
  ];
  if (f.again) said.push(`That check replaces an earlier one, because we had changed a rule for every row: ${f.again}`); // prettier-ignore
  if (f.afresh) said.push(`The topic had failed its check, so we read every row again from the start, and this check could draw rows that an earlier one had drawn. ${f.afresh}`); // prettier-ignore
  if (f.afresh && f.earlier.length)
    said.push(`All the checks before this read, none of which counts here: ${f.earlier.map((e) => `${e.right} of ${e.n}`).join(", ")} right.`); // prettier-ignore
  // The figures those checks had at first, before a recount or a second reading of the same rows.
  const old = f.afresh ? checks.before_afresh : null;
  if (old?.first.first_counted)
    said.push(`The check with ${old.first.right} of ${old.first.n} had passed with ${old.first.first_counted} at first; it fell when we counted the rows we corrected later as wrong.`); // prettier-ignore
  if (old?.first_reading)
    said.push(`The last of those checks was read twice: the first reading, on records that were not complete, gave ${old.first_reading.right} of ${old.first_reading.n}.`); // prettier-ignore
  if (!f.afresh && f.earlier.length)
    said.push(`Earlier files of this topic ${f.again ? `were made another way${f.earlier.some((e) => (100 * e.right) / e.n < PASS_BAR) ? `, and some fell short of our bar of ${PASS_BAR}%` : ""}` : "did not hold up"}, so none of these figures count here: ${f.earlier.map((e) => `${e.right} of ${e.n}`).join(", ")} right.`); // prettier-ignore
  // A second check drew from all rows, added ones too.
  const done = second ? [] : (checks.additions ?? []).filter((x) => x.accuracy);
  for (const [n, { accuracy: b, ...x }] of done.entries()) {
    const rows = x.ids.length - (x.joined?.length ?? 0);
    const more = `${rows} rows${x.joined?.length ? `, and ${x.joined.length} already shown that they add to,` : ""}`; // prettier-ignore
    if (b.passed)
      said.push(`${more} were added after that: all ${x.read} candidates were read the same way, ${x.wrong} were wrong and were corrected or left out, and of ${b.n} checked again by others ${b.right} were right.${x.again ? " That was their second check: they failed the first and were all read again." : ""}`); // prettier-ignore
    else
      said.push(`Another ${more} were read and checked the same way: ${b.right} of ${b.n} were right, under our bar of ${PASS_BAR}%${done.slice(n + 1).some((y) => y.again && y.accuracy.passed) ? "." : ", so what they add is not shown."}`); // prettier-ignore
  }
  // A row settled under an earlier check is not one of the second check's.
  const settled = Object.keys(checks.settled ?? {}).filter((id) => !second || id in (checks.accuracy.wrong ?? {})); // prettier-ignore
  if (after)
    said.push(`The rows the check found wrong were then corrected or left out${settled.length ? `, except ${count(settled.length)} that a second look at the record showed to be right` : ""}; they still count as wrong here.`); // prettier-ignore
  return said.join(" ");
}

/**
 * Starts a topic again after every row was read: a new file made a new way. The rounds of the old
 * files become the "earlier" list, and the next sample is drawn from all rows, read before or not.
 */
export function startFullRead(
  checks,
  { on, read, wrong, reread = [], again = null, afresh = null },
) {
  // After a failed second check the whole topic may be read once more, and gets one check: the last.
  const failed = checks.second_check && checks.accuracy?.seed === checks.second_check.seed && !checks.accuracy.passed; // prettier-ignore
  if (afresh && (!failed || checks.full_read.afresh))
    throw new Error("only a topic whose second check failed is read afresh, and once");
  if (!afresh && checks.full_read && (!again || checks.full_read.again))
    throw new Error("this file was already made by a full read: one check only (--again WHY once, when the chief allows a new one after a rule changed the rows)"); // prettier-ignore
  const rounds = [
    ...(checks.earlier ?? []),
    ...(checks.accuracy ? [checks.accuracy] : []),
    // The added rows' checks were of this file too: the new check takes the place of them all.
    ...(checks.additions ?? []).flatMap((x) => (x.accuracy ? [x.accuracy] : [])),
    ...reread,
  ];
  const earlier = rounds.map(({ seed, n, right }) => ({ seed, n, right }));
  return {
    full_read: { on, read, wrong, earlier, ...(again ? { again } : {}), ...(afresh ? { afresh } : {}) }, // prettier-ignore
    second_check: undefined,
    ...(afresh ? { before_afresh: checks.second_check } : {}),
    earlier: rounds,
    additions: undefined,
    settled: undefined,
    accuracy: undefined,
    corrected: undefined,
    corrected_after: undefined,
    confirming_seed: undefined,
    checked_ids: undefined,
  };
}

/** How the page tells what was read, and every round that came before. */
export function methodOf(checks) {
  if (checks.full_read) return methodOfFullRead(checks);
  const { accuracy: a, corrected_after: after } = checks;
  const earlier = roundsBefore(checks);
  const all = !a.rounds && a.n === a.rows_to_draw_from && earlier.length > 0;
  const said = [
    all
      ? `We read all ${a.n} rows that no earlier round had read, each against the official record we stored: this figure is of every one of them, not of a sample.`
      : CHECK_METHOD,
    "That record is the meeting system's own; the final minutes can differ.",
  ];
  if (a.rounds)
    said.push(`The figure joins two rounds of ${a.rounds[0].n} different rows (seeds ${a.rounds.map((r) => r.seed).join(" and ")}).`); // prettier-ignore
  const single = earlier.filter((e) => !e.rounds);
  const failed = single.filter((e) => !e.passed || e.private_names_found > 0).length;
  if (single.length && (a.rounds || earlier.length >= ROUNDS_BEFORE_CONFIRMING))
    said.push(
      `Before ${a.rounds ? "these" : "this"}, we ran ${count(single.length)} other round${single.length === 1 ? "" : "s"} of ${single[0].n}: ${count(failed)} did not pass. We fixed what each one found and started again on new rows, so ${single.length === 1 ? "it is" : "they are"} not in this figure.`,
    );
  for (const e of earlier.filter((x) => x.rounds))
    said.push(`Two rounds after those, counted again under a stricter reading, gave ${e.right} of ${e.n} right and did not pass.`); // prettier-ignore
  if (after)
    said.push(
      `After the check we went through every shown row again, mostly for one cause: a step, such as a hearing set, a first reading or a committee's vote, is not a decision. We corrected ${after.rows.length} rows, and a corrected row that was in the check counts as wrong here, also where the reader had called it right (${after.right_before} right before, ${a.right} now).`,
    );
  return said.join(" ");
}

/** How far the final minutes differed from the portal, as topics.json "minutes_check" counts it. */
export function minutesLimit({ measured: m, not_measured: u }) {
  return (
    `Outcomes are as the meeting system recorded them; the final minutes can differ. On ${m.platform} we compared ${m.compared} items marked as passed, over the four topics, with the published minutes: ${count(m.differed)} differed in what was decided. ` +
    `For governments on ${u.platform} we could not measure this: we could check only ${u.compared} of ${u.drawn} items.`
  );
}
export const MAY_BE_WRONG =
  "About 1 in 20 items may still be wrong in some detail, most often the kind of decision shown. Open the official record before relying on one.";

/**
 * A passed check after later corrections: each corrected row counts as wrong in the round that held
 * it, and so do the rows of `countWrong` (id to why). The check then stands for the corrected file.
 */
export function correctedAfter(
  checks,
  { on, from, to, rows, idsOf, countWrong = new Map() },
  wilsonOf,
) {
  const { accuracy: a, corrected_after: before } = checks;
  if (checks.additions?.some((x) => !x.accuracy))
    throw new Error("an addition is still waiting for its check");
  const added = rows.filter((r) => r.change === "added").map((r) => r.row);
  if (added.length) throw new Error(`rows no check has seen: ${added.join(", ")}`);
  if (!a?.rounds && !checks.full_read)
    throw new Error(
      "only a check of two joined rounds, or of a full read, is corrected afterwards",
    );
  if (from !== a.data_sha256) throw new Error("--before is not the file the check holds for");
  const held = [
    ...rows.filter((r) => r.change !== "withdrawn"),
    ...[...countWrong].map(([row, why]) => ({ row, why })),
  ];
  const counted = (a.rounds ?? [a]).map((r) => restatedRound(r, idsOf(r.seed), held));
  const [first, second] = counted;
  const interval = second ? null : wilsonOf(first.right, first.n);
  const one = second ? null : { ...first, percent: Math.round((1000 * first.right) / first.n) / 10, ci_low: interval.low, ci_high: interval.high, passed: (100 * first.right) / first.n >= PASS_BAR }; // prettier-ignore
  // A row of an addition's own check counts there.
  const additions = (checks.additions ?? []).map((x) => {
    if (!x.accuracy) return x;
    const b = restatedRound(x.accuracy, idsOf(x.accuracy.seed), held);
    const { low, high } = wilsonOf(b.right, b.n);
    const percent = Math.round((1000 * b.right) / b.n) / 10;
    const passed = x.accuracy.passed && percent >= PASS_BAR && b.private_names_found === 0;
    // Its rows still show, so the topic is off until they are taken out or a second check passes.
    const fell = x.fell || (x.accuracy.passed && !passed);
    return {
      ...x,
      ...(fell ? { fell } : {}),
      accuracy: { ...b, percent, ci_low: low, ci_high: high, passed },
    };
  });
  return {
    ...(additions.length ? { additions } : {}),
    accuracy: { ...(one ?? pooledAccuracy(first, second, wilsonOf)), data_sha256: to },
    corrected_after: {
      on,
      from_sha256: before?.from_sha256 ?? from,
      to_sha256: to,
      right_before: before?.right_before ?? a.right,
      rows: [...(before?.rows ?? []), ...rows],
    },
  };
}

/**
 * Rows added to a checked file: each was read against its record, and they get one check of their
 * own; the file's check stands for the rows it was made on. `before` must be the checked file. A
 * shown row that gained an added item, or whose stored record is another one now, is read and
 * checked with them; any other change to a shown row is a correction (`correct --after`). A label
 * that went away (the agenda was matched since) changes nothing a check looked at.
 * Rows that failed a check may be added once more, when the chief allows it (`again` says so) and
 * after every one was read again.
 */
export function startAddition(checks, { on, before, after, from, to, read, wrong, again = null }) {
  if (from !== checks.accuracy?.data_sha256)
    throw new Error("--before is not the file the check holds for");
  const earlier = checks.additions ?? [];
  if (earlier.some((a) => !a.accuracy))
    throw new Error("an addition is still waiting for its check");
  const shown = (rows) => rows.filter((r) => r.status === "shown");
  const old = new Map(shown(before).map((r) => [r.id, r]));
  // The key is our own bookkeeping: it follows a title typed anew, and no check looks at it.
  const bare = (r) => JSON.stringify({ ...r, label: undefined, matter_key: undefined });
  const ids = shown(after).filter((r) => !old.has(r.id) || bare(old.get(r.id)) !== bare(r) || (r.label && !old.get(r.id).label)).map((r) => r.id); // prettier-ignore
  const fresh = (r, was) => r.item_ids.length > was.item_ids.length || r.sha256 !== was.sha256;
  const odd = after.filter((r) => ids.includes(r.id) && old.has(r.id) && !fresh(r, old.get(r.id)));
  if (odd.length) throw new Error(`rows already checked changed: ${odd.map((r) => r.id).join(", ")}`); // prettier-ignore
  // A shown row goes away only by joining another shown one.
  const now = new Set(shown(after).flatMap((r) => r.item_ids));
  const stays = new Set(shown(after).map((r) => r.id));
  const lost = [...old.values()].filter((r) => !stays.has(r.id) && !(r.item_ids.length && r.item_ids.every((i) => now.has(i)))); // prettier-ignore
  if (lost.length) throw new Error(`rows already checked are gone: ${lost.map((r) => r.id).join(", ")}`); // prettier-ignore
  if (!ids.length) {
    if (from === to) throw new Error("no row was added");
    return { accuracy: { ...checks.accuracy, data_sha256: to } }; // labels or held rows only
  }
  if (read < ids.length || wrong > read)
    throw new Error(`${ids.length} rows to add: every one must be read (--read, --wrong)`);
  const failed = earlier.filter((a) => a.accuracy.passed === false && a.ids.some((id) => ids.includes(id))); // prettier-ignore
  if (failed.length > 1 || failed.some((a) => a.again))
    throw new Error("these rows failed their second check: they stay out");
  if (failed.length && !again)
    throw new Error("these rows failed their check; a second one needs the chief: --again WHY");
  const joined = ids.filter((id) => old.has(id));
  return { additions: [...earlier, { on, from_sha256: from, to_sha256: to, read, wrong, ids, ...(joined.length ? { joined } : {}), ...(failed.length ? { again } : {}) }] }; // prettier-ignore
}

/** The addition's one check. When it passes, the file's check stands for the file with its rows. */
export function checkedAddition(checks, accuracy) {
  const open = checks.additions?.at(-1);
  if (!open || open.accuracy) throw new Error("no addition is waiting for its check");
  if (accuracy.data_sha256 !== open.to_sha256)
    throw new Error("rows.json is not the file the addition made");
  const passed = accuracy.passed && enough(accuracy) && accuracy.private_names_found === 0;
  return {
    additions: [...checks.additions.slice(0, -1), { ...open, accuracy: { ...accuracy, passed } }],
    ...(passed ? { accuracy: { ...checks.accuracy, data_sha256: open.to_sha256 } } : {}),
  };
}
/** 120 rows, or every row there was to draw. */
const enough = (a) => a.n >= 120 || a.n === a.rows_to_draw_from;

/**
 * The check as the page reads it (meta.json `accuracy`). It holds for the exact file that was
 * checked: once a row changed, even to correct one the check found wrong, a new check is needed.
 */
export function checkBlock(checks, rowsText) {
  const a = checks?.accuracy;
  if (!a || a.data_sha256 !== sha(rowsText)) return null;
  // Enough on its own: two joined rounds, a round as large as both, or every row not read before.
  const second = checks.second_check?.seed === a.seed;
  const open = second ? [] : (checks.additions ?? []).filter((x) => x.fell).flatMap((x) => x.ids);
  const fell = open.length > 0 && JSON.parse(rowsText).rows.some((x) => x.status === "shown" && open.includes(x.id)); // prettier-ignore
  const whole = Boolean(a.rounds) || a.n >= 120 || a.n === a.rows_to_draw_from;
  // A full read has its one check of 120, and no row found wrong stays as it was without a reason.
  const dealt = [...(checks.corrected_after?.rows ?? []).map((r) => r.row), ...Object.keys(checks.settled ?? {})]; // prettier-ignore
  const confirmed = checks.full_read
    ? whole &&
      [
        a,
        ...(second ? [] : (checks.additions ?? [])).flatMap((x) =>
          x.accuracy?.passed ? [x.accuracy] : [],
        ),
      ]
        .flatMap((x) => Object.keys(x.wrong ?? {}))
        .every((id) => dealt.includes(id))
    : whole || roundsBefore(checks).length < ROUNDS_BEFORE_CONFIRMING;
  const { data_sha256, checked_at, seed, n, right, ci_low, ci_high, private_names_found, passed } = a; // prettier-ignore
  return { data_sha256, checked_at, seed, n, right, ci_low, ci_high, private_names_found, checks: CHECKS, method: methodOf(checks), passed: passed && confirmed && !fell }; // prettier-ignore
}
export const isPublishable = (check) =>
  check !== null && check.passed && check.private_names_found === 0;

export const CHECKS = [
  "the topic and the kind of item",
  "the government",
  "the outcome and the amounts",
  "the quote, word for word",
  "the link to the record",
  "the names of private people, masked in the data file",
];
export const CHECK_METHOD =
  "We drew the rows at random and read each one against the official record we stored.";

/** The missed block: items near the topic that the search did not pick, read from a sample. */
export function missedOf({ seed, on, pool, checked, found, shown, interval }) {
  const low = Math.round((pool * interval.low) / 100);
  const high = Math.round((pool * interval.high) / 100);
  const at = (percent) => Math.round((pool * percent) / 100);
  return {
    note: `We read ${checked} of ${pool.toLocaleString("en-US")} items that use nearby words and that our search did not pick: ${found === 0 ? "none" : found} belonged here. So we may miss up to about ${high.toLocaleString("en-US")} items${low > 0 ? `, and at least ${low}` : ""}.`,
    checked_on: on,
    seed,
    near_items_not_picked: pool,
    checked,
    on_topic: found,
    interval_95: interval,
    estimated_missed_items: at((100 * found) / checked),
    estimated_missed_range: [at(interval.low), at(interval.high)],
    items_shown: shown,
  };
}

/** A judgement's reason for a kept item that only reports what a member of the public said. */
export const RESIDENT_WORDS = "only records public comment";
/** The label of a row from a meeting whose item list was not matched to its printed agenda. */
export const AGENDA_NOT_MATCHED = "agenda_not_matched";
export const QUOTE_MAX = 300;
/**
 * The words that prove the point, at most `max` characters: the text itself, else a window around
 * the first word the search looked for, cut at words and marked "...". When the text names exactly
 * one dollar amount and the window misses it, the amount's words follow as a second part.
 */
export function focusQuote(s, patterns = [], max = QUOTE_MAX) {
  const t = oneLine(s);
  if (t.length <= max) return t;
  const hits = patterns.map((re) => t.search(re)).filter((n) => n >= 0);
  // A closed-session notice proves its point where it names the incentive, after the statute's words.
  const incentive = /551\.087/.test(t) ? t.search(/\boffers? of [^.]{0,40}incentive/i) : -1;
  const hit = incentive >= 0 ? incentive : hits.length ? Math.min(...hits) : 0;
  const cut = (from, to) => {
    // Whole words only, and never through a mask.
    let a = from;
    let b = Math.min(to, t.length);
    if (a > 0) a = t.indexOf(" ", a) + 1;
    if (b < t.length) b = t.lastIndexOf(" ", b);
    for (const m of t.matchAll(new RegExp(MASKS, "g"))) {
      const end = m.index + m[0].length;
      if (m.index < a && a < end) a = end;
      if (m.index < b && b < end) b = m.index;
    }
    return [a, b];
  };
  const window = (size) => {
    if (incentive >= 0) return cut(Math.max(0, Math.min(hit - 1, t.length - size)), Math.max(0, Math.min(hit - 1, t.length - size)) + size); // prettier-ignore
    const from = hit < size * 0.7 ? 0 : Math.min(hit - Math.round(size / 3), t.length - size);
    return cut(from, from + size);
  };
  const amounts = [...t.matchAll(/\$\s?\d[\d,.]*\d/g)];
  let spans = [window(max - 8)];
  if (new Set(amounts.map((m) => m[0])).size === 1) {
    const at = amounts[0].index;
    const [a, b] = spans[0];
    if (at < a || at + amounts[0][0].length > b) {
      const w = window(max - 100);
      const c = cut(Math.max(0, at - 45), at + amounts[0][0].length + 30);
      // Never the amount of another numbered point of the same item.
      const between = c[0] > w[1] ? t.slice(w[1], c[0]) : t.slice(c[1], w[0]);
      if ((c[0] > w[1] || c[1] < w[0]) && !/\s\d{1,2}\. ?[A-Z]/.test(between))
        spans = [w, c].sort((x, y) => x[0] - y[0]);
    }
  }
  const parts = spans.map(([a, b]) => t.slice(a, b).trim());
  return `${spans[0][0] > 0 ? "... " : ""}${parts.join(" ... ")}${spans.at(-1)[1] < t.length ? " ..." : ""}`;
}

/**
 * Finds an earlier row of the same government and meeting day whose quote is nearly all in an
 * item's title: a re-read gives an item a new id, and rows quoted from a PDF never had one.
 */
export function pastRowsByText(previous) {
  const words = (s) => new Set(wordsOf(s).split(" ").filter((w) => w.length > 2)); // prettier-ignore
  const byDay = new Map();
  for (const r of previous) {
    const w = words(r.quote ?? "");
    if (w.size < 4) continue;
    for (const d of r.dates) {
      const k = `${r.gov_id}|${d}`;
      byDay.set(k, [...(byDay.get(k) ?? []), { r, w }]);
    }
  }
  return (i) => {
    const day = byDay.get(`${i.government_id}|${i.meeting.meeting_date}`) ?? [];
    if (!day.length) return [];
    const t = words(i.title);
    const both = (w) => [...w].filter((x) => t.has(x)).length;
    return day.filter(({ w }) => both(w) >= 4 && both(w) / w.size >= 0.95).map(({ r }) => r);
  };
}

/**
 * The kept items of a topic as rows, one per matter and government. `stored(item)` gives the
 * stored answer's {sha256, source_url, text}, or null when it could not be read. `mask` (core's
 * repoText) takes private names out of every text of a row, whatever it came from: the rows go into
 * the public repository, and neither the public files nor the stored answers are masked. Votes and
 * matters are matched on the text as published, or two applicants' appeals would read as one.
 */
export function buildRows(topic, options) {
  for (const k of ["mask", "maskBody"])
    if (typeof options[k] !== "function")
      throw new Error(`buildRows needs \`${k}\` (core's repoText, repoMeetingName)`);
  const {
    kept,
    judgements,
    previous,
    stored,
    asOf,
    mask,
    maskBody,
    lastId = 0,
    notNames = [],
    withheld = [],
    patterns = [],
    names = {},
  } = options;
  const hidden = [];
  const described = [];
  const matters = new Map();
  for (const item of kept) {
    // The stored record's own votes come first: the table keeps one motion per item, not always the
    // one that decided it, and no result for a motion that failed.
    const raw = item[RAW] ?? item;
    const vote = item.platform === "civicclerk" ? decidingVote(stored(item)?.votes, raw.title) : null; // prettier-ignore
    const tally = item.platform === "civicclerk" && !vote ? unmarkedVote(stored(item)?.votes, raw.title, raw.action) : null; // prettier-ignore
    const i = vote ? { ...item, action: vote.name, outcome: vote.result } : { ...item, tally };
    i[RAW] = { title: raw.title, action: vote ? vote.name : (raw.action ?? "") };
    i.title = mask(i.title);
    i.action = mask(i.action ?? "");
    const k = matterKey({ ...i, title: raw.title });
    matters.set(k, [...(matters.get(k) ?? []), i]);
  }
  // One title twice on one agenda (the public hearing, then the vote) is one matter, even under
  // two file numbers.
  const onAgenda = new Map();
  for (const [k, group] of [...matters])
    for (const i of group) {
      const title = i[RAW].title.replace(/\W*\b(first|second|third|final) (and final )?reading\b\W*(\[name withheld\]\W*)?$/i, ""); // prettier-ignore
      const same = `${i.meeting.meeting_date}|${titleKey({ ...i, title })}`;
      const first = onAgenda.get(same) ?? k;
      onAgenda.set(same, first);
      if (first === k || !matters.has(k) || !matters.has(first)) continue;
      matters.set(first, [...matters.get(first), ...group]);
      matters.delete(k);
      for (const [a, b] of onAgenda) if (b === k) onAgenda.set(a, first);
    }
  // By text only where the row's own items are gone: a sibling on the same agenda ("Phase 2",
  // "Phase 3") keeps its id.
  const present = new Set(kept.map((i) => Number(i.item_id)));
  const keys = new Set([...matters.values()].flat().map(matterKey));
  const pastText = pastRowsByText(
    previous.filter((r) => !keys.has(r.matter_key) && !r.item_ids.some((i) => present.has(i))),
  );
  const idOf = new Map(previous.flatMap((r) => r.item_ids.map((i) => [i, r])));
  const written = new Set();
  /** The key a row is stored with: of the masked title, numbered when two matters differ by name. */
  const storedKey = (m) => {
    const key = matterKey(m);
    let k = key;
    for (let n = 2; written.has(k); n++) k = `${key}:${n}`;
    written.add(k);
    return k;
  };
  const byKey = new Map(previous.map((r) => [r.matter_key, r]));
  const used = new Set();
  const number = (id) => Number(id.split("-")[1]);
  let last = Math.max(lastId, 0, ...previous.map((r) => number(r.id)));
  const rows = [];
  const fresh = [];
  for (const group of matters.values()) {
    // The row reports the newest meeting that decided the matter, put it off or reopened it; when
    // none did, the newest with a recorded action. A portal lists an item once per motion, so of
    // one meeting's motions the one that weighs most.
    const decided = group.some((i) => weightOf(i) === 2);
    const says = (i) => Number(decided ? weightOf(i) > 0 : Boolean(i.outcome || i.action));
    group.sort((a, b) => says(a) - says(b) || a.meeting.meeting_date.localeCompare(b.meeting.meeting_date) || weightOf(a) - weightOf(b) || (weightOf(a) === 1 ? 0 : (a.outcome ? 1 : 0) - (b.outcome ? 1 : 0)) || a.item_id - b.item_id); // prettier-ignore
    const m = group.at(-1);
    const k = storedKey(m);
    const olds =
      [...new Set([...group.map((i) => idOf.get(Number(i.item_id))), byKey.get(k), ...group.flatMap(pastText)])] // prettier-ignore
        .filter((r) => r && !used.has(r.id))
        .sort((a, b) => number(a.id) - number(b.id));
    for (const o of olds) used.add(o.id);
    const s = stored(m);
    const raw = m[RAW];
    const shown = unmask(oneLine(m.title), s?.text ?? "", notNames);
    for (const h of shown.hidden) hidden.push({ item_id: Number(m.item_id), hidden: h });
    const said = maskPeople(withholdNames(shown.text, withheld));
    const quote = focusQuote(said, patterns);
    const mixed = mixedVotes(m, group);
    const own =
      cleanAction(withoutPlaceholder(mixed ?? m.action), withheld) ||
      RESULT_IN_TITLE.exec(said)?.[1] ||
      "";
    const consent = !own && !m.outcome ? consentOf(s?.consent, raw.title) : undefined; // prettier-ignore
    const action = consent?.approved ? BY_CONSENT : own;
    // The portal gave no result, but the votes it lists settle it.
    const carried = !mixed && carriedByCount(m);
    const marked =
      consent?.approved || carried
        ? "passed"
        : action || m.outcome !== "other"
          ? matterOutcome(m.outcome || (RESULT_IN_TITLE.test(said) ? "other" : null), action)
          : null;
    // A first reading is a step: the adoption comes at a later one.
    const firstReading =
      marked === "passed" && FIRST_READING.test(said) && !LATER_READING.test(said);
    const under = (s?.sections ?? []).find((x) => x.name === wordsOf(raw.title))?.section;
    const step =
      marked === "passed" && !mixed
        ? (stepOfItem({ title: said, body: m.meeting.body, section: under }) ?? onlyAStep(s?.motions, raw.title, m.action)) // prettier-ignore
        : null;
    const bare = marked === null && /^(approv(e|al)|adopt(ion)?)$/i.test(action);
    // "Denied" with a failed vote: the motion to deny failed, unless the record says that the motion
    // was to approve.
    const denial = mixed ? null : deniedByFailedVote(s?.motions, raw.title, m.action);
    const outcome =
      mixed || denial || firstReading || step || (bare && m.tally) || (marked === "passed" && s && markDisputed(raw, s.text)) // prettier-ignore
        ? "other"
        : marked;
    // The page shows the wording of an open outcome alone: it must not say "tabled" of a vote to
    // table that failed.
    const disputed = marked === "passed" && s !== null && markDisputed(raw, s.text);
    const lost = !mixed && action && ((outcome === "other" && m.outcome === "failed") || disputed);
    // "Adopt" without a result is only what was to be moved: it reads like a decision.
    const unvoted = bare && !m.tally;
    const secondReading = outcome === "passed" && SECOND_READING.test(said) && !LAST_READING.test(said) && !/reading/i.test(quote + action); // prettier-ignore
    const note = denial
      ? denial
      : lost
        ? "; motion failed"
        : mixed
          ? ""
          : firstReading
            ? " (first reading)"
            : step
              ? step
              : secondReading
                ? " (second reading)"
                : "";
    // The portal left the result unset: the count of the vote says what the row cannot.
    const counted = m.tally && !mixed && !denial && !lost ? `; vote ${m.tally}` : "";
    const judged = judgements.get(Number(m.item_id)).category;
    // A kind that says the matter was decided needs a recorded result; else the open kind is shown.
    const category = outcome === "passed" ? judged : (topic.undecided?.[judged] ?? judged);
    const label = topic.categories[category];
    const facts = facetsOf(topic.facets, topic.facets_ignore ? said.replace(new RegExp(topic.facets_ignore, "gi"), " ") : said); // prettier-ignore
    const amounts = dollarAmounts(ownFundText(quote, topic.own_fund));
    // A short title that is mostly masks is matched as published, before the names came out of it.
    const found = s !== null && (quoteInText(quote, s.text) || (quote === said && quoteInText(raw.title, s.text))); // prettier-ignore
    const row = {
      id: olds[0]?.id ?? null,
      topic: topic.id,
      gov_id: m.government_id,
      government: names[m.government_id] ?? m.government.name,
      state: m.government.state,
      population: Number(m.government.population) || null,
      date: m.meeting.meeting_date,
      // The files may lose a meeting's name; the one read before stands for the same meeting.
      body: oneLine(m.meeting.body) || (olds[0]?.date === m.meeting.meeting_date ? olds[0].body : null), // prettier-ignore
      platform: m.platform,
      category,
      title: facts.technology ? `${facts.technology}: ${label.toLowerCase()}` : label,
      detail: { ...Object.fromEntries(Object.entries(olds[0]?.detail ?? {}).filter(([d]) => ["recipient", "settlement_share", "jobs", ...(manyTerms(said) ? [] : ["term"])].includes(d))), ...facts }, // prettier-ignore
      outcome,
      outcome_text: consent && !consent.approved ? ON_CONSENT : focusQuote(unvoted ? "" : action, [], 120) + note + counted || null, // prettier-ignore
      outcome_basis: outcome ? "platform" : null,
      amount_usd: amounts.length ? Math.max(...amounts) : null,
      amounts,
      quote,
      record_url: m.meeting.detail_url || m.meeting.agenda_url || null,
      source_url: s?.source_url ?? null,
      sha256: s?.sha256 ?? null,
      stored_copy: Number(m.snapshot_id),
      item_ids: group.map((i) => Number(i.item_id)).sort((a, b) => a - b),
      dates: [...new Set(group.map((i) => i.meeting.meeting_date))].sort(),
      matter_key: k,
      evidence: found ? "record" : "partial",
      status: found ? "shown" : "held",
      hold_reason: found ? null : s ? "quote_not_in_stored_copy" : "stored_copy_not_read",
      added_on: olds[0]?.added_on ?? asOf,
      // Shown with a note: the page must say that the meeting it reports was not matched.
      ...(m.label ? { label: AGENDA_NOT_MATCHED } : {}),
      ...(judgements.get(Number(m.item_id))?.reason === RESIDENT_WORDS ? { resident_words: true } : {}), // prettier-ignore
    };
    const out = found ? row : holdRow(row, row.hold_reason);
    rows.push(out);
    if (found) described.push({ row: out, text: descriptionOf(s.descriptions, raw.title) });
    if (!out.id) fresh.push(out);
  }
  const order = (a, b) =>
    a.state.localeCompare(b.state) ||
    a.government.localeCompare(b.government) ||
    (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
    (a.matter_key < b.matter_key ? -1 : 1);
  for (const r of fresh.sort(order)) r.id = `${topic.prefix}-${String(++last).padStart(4, "0")}`;
  // A result the record states only in running text, read by hand: {outcome, outcome_text}.
  // It holds for the meeting it was read from (`on`): a later one has a result of its own.
  // Also a detail read wrong (null takes it away), `hold` for a row that may not be shown, and
  // `withhold` for a name to mask in this row only (nameHash): a first name can be a word elsewhere.
  const readByHand = (r) => {
    const { on, detail, hold, quote_read_in, withhold, ...read } =
      topic.read_outcomes?.[r.id] ?? {};
    if (!on && r.item_ids.length) throw new Error(`${r.id}: say "on", the meeting that was read`);
    if (r.status !== "shown") return r;
    // A hold stays until a person lifts it, also when the matter comes back.
    if (hold) return holdRow(r, hold);
    if (on && on !== r.date) return r;
    const out = { ...r, ...read };
    if (detail)
      out.detail = Object.fromEntries(Object.entries({ ...r.detail, ...detail }).filter(([, v]) => v !== null)); // prettier-ignore
    // A quote chosen by hand is cut from the stored record like any other, never retyped.
    if (read.quote) {
      if (read.quote.length > QUOTE_MAX) throw new Error(`${r.id}: the quote read by hand is too long`); // prettier-ignore
      const text = stored({ snapshot_id: r.stored_copy })?.text;
      if (!text && quote_read_in !== "document")
        throw new Error(`${r.id}: no stored copy to verify the quote; say where it was read`);
      if (text && !quoteInText(read.quote, text))
        throw new Error(`${r.id}: the quote read by hand is not in the stored copy`);
    }
    if (withhold) out.quote = withholdNames(out.quote, withhold);
    if (out.resident_words === null) delete out.resident_words;
    if (out.outcome !== "passed" && !read.category) out.category = topic.undecided?.[out.category] ?? out.category; // prettier-ignore
    const [was, now] = [topic.categories[r.category], topic.categories[out.category]];
    // The title says the kind and the technology: it follows when either was mended.
    if ((was !== now || (detail && "technology" in detail)) && out.title === r.title)
      out.title = out.detail.technology ? `${out.detail.technology}: ${now.toLowerCase()}` : now;
    return out;
  };
  for (const [i, r] of rows.entries()) if (topic.read_outcomes?.[r.id]) rows[i] = readByHand(r);
  // The platform's own word for what happened ("withdrawn", "referred") is an open outcome.
  for (const r of rows)
    if (
      r.status === "shown" &&
      r.outcome === null &&
      r.outcome_text &&
      !r.outcome_text.startsWith("no result recorded")
    )
      Object.assign(r, { outcome: "other", outcome_basis: "platform" });
  // "Other" says something happened: with nothing to say of it, no outcome is recorded.
  for (const r of rows)
    if (r.status === "shown" && r.outcome === "other" && !r.outcome_text)
      Object.assign(r, { outcome: null, outcome_basis: null });
  const titled = (r) => ({ ...r, title: topic.categories[r.category] ?? r.title });
  // An earlier row whose items the public data no longer carries is held, never deleted.
  const judged = (r) => r.item_ids.some((i) => judgements.get(i)?.decision === "keep");
  for (const r of previous) {
    if (used.has(r.id)) continue;
    if (r.item_ids.length === 0)
      rows.push(r.status === "held" ? holdRow(r, r.hold_reason) : titled(readByHand(r))); // prettier-ignore
    else if (judged(r)) rows.push(holdRow(r, "not_in_public_data"));
  }
  // Every text of every row, also of rows and details carried over from an earlier file.
  // The mask again: rows read by hand or carried over did not pass it above. Approved phrases stay.
  const clean = (v) => (typeof v === "string" ? withholdNames(unmask(mask(v), wordsOf(v), notNames).text, withheld) : v); // prettier-ignore
  for (const r of rows) {
    for (const k of ["quote", "outcome_text"]) r[k] = clean(r[k]);
    r.body = maskBody(withholdNames(r.body ?? "", withheld)) || r.body;
    r.detail = Object.fromEntries(Object.entries(r.detail).map(([k, v]) => [k, clean(v)]));
  }
  // Rows still without a value, unless a person has read this facet (a detail in read_outcomes).
  const toRead = described.flatMap(({ row, text }) => {
    const r = rows.find((x) => x.id === row.id);
    if (r?.status !== "shown") return [];
    // A reading holds for its own meeting only, as in readByHand.
    const { on, detail } = topic.read_outcomes?.[r.id] ?? {};
    const read = (on === r.date && detail) || {};
    return namedInDescription(topic.facets, r.detail, text).filter((d) => !(d.facet in read)).map((d) => ({ id: r.id, on: r.date, ...d })); // prettier-ignore
  });
  return {
    rows: rows.sort((a, b) => number(a.id) - number(b.id)),
    lastId: last,
    hidden,
    described: toRead,
  };
}
