// What a matter's recorded motions say about it. "Passed" only when the governing body took a
// final vote; every other recorded action is a step and says so (Desk ruling on the first four
// trackers: hearings, first readings, introductions, referrals and committee votes decide nothing).
import { oneLine } from "./text.mjs";

const DENY =
  /\b(den(y|ied|ial)|reject(ed|ion)?|disapprov\w+|disallow\w*|not (approved|adopted|passed)|defeated|fail(ed|s)?)\b/i;
const APPROVE =
  /\b(approv(e|ed|al|es|ing)|adopt(ed|ion|s)?|pass(ed|age|es)?|enact(ed|ment)?|ordained|carried|so moved|authoriz(e|ed|ation)|accept(ed)?|award(ed)?|ratif(y|ied)|grant(ed)?|consent (agenda|calendar)|so declared|ordered)\b/i;
const PUT_OFF =
  /\b(tabl(e|ed|ing)|postpon\w+|defer\w*|continu(e|ed|ance)(?! negotiat)|held|hold|lay|laid over|laid on|withdr\w+|recommit\w*|kept in committee|sent back|remand\w*|no action|pulled|removed?)\b/i;
/** Actions on the way to a decision, or about something other than the decision. */
const STEP =
  /\b(refer(red|ral)?|re-?refer\w*|recommend\w*|rec\.|forward(ed)?|assign(ed)?|introduc\w*|first read(ing|er)?|1st read\w*|for second reading|to second reading|read for the first|suspen\w+|emergency clause|waive\w* .{0,30}(reading|rule)|discharge\w*|set (for|a|the)\b|schedul\w+|publish\w*|public hearing|(close|open|hold)\w* (the |a )?(public )?hearing|hearing (be )?(closed|opened)|declare the|received?|filed|filing|placed on file|presented|discuss\w*|informational|information only|accepted to the|return to lead|do pass|at committee|in committee|sent to|staff|perfect\w*|advanc\w+|taken off|reconsider\w*|consider(ed)?|read)\b/i;
const LATER_READING = /\b(second|2nd|third|3rd|final) (and final )?read(ing|er)\b|\bfinal (adoption|passage)\b|^passage$|final consideration and do pass/i; // prettier-ignore
/** Titles whose own words say that this listing is not the decision. */
const STEP_TITLE =
  /\b(first read(ing|er)|1st read(ing|er)|introduc(e|tion|ing)\b[^.;]{0,60}\b(ordinance|local law)|introduc(e|tion) by title|(bill|ordinance)\b.{0,30}\bfor introduction|colleagues'? memo\w*|(set|setting|schedul\w+|call(ing)?( for)?|notice of|request(ing)?( for)?)\b.{0,25}\bpublic hearing|authoriz\w+ (the )?(advertis|publi)\w+|advertise for\b|initiat(e|ing|ion))\b/i;
/** Both readings in one listing: the vote on adoption comes after them. */
const TWO_READINGS = /\bfirst (&|and) second read/i;
/** Actions worth showing beside an unclear result; "Motion 4" or a speaker's name is not. */
const TELLS = /^(acted on|amend(ed)?\b|substitut|approv|adopt|pass|receiv)/i;
/** An action that says what the record means by itself; other text ("Motion 4") says nothing. */
const SAYS = /\b(acted on|substitut\w*)\b/i;

/**
 * Whether these words mean the last reading. A first reading never is, unless it is also the final
 * one; and South Carolina counties and Ohio cities read an ordinance three times.
 */
function lastReading(words, government) {
  if (!LATER_READING.test(words)) return false;
  if (/\bfinal\b|\bpassage\b|\b(third|3rd)\b/i.test(words)) return true;
  if (/\b(first|1st) read/i.test(words)) return false;
  const three = government?.state === "OH" || (government?.state === "SC" && /^county/i.test(government.name)); // prettier-ignore
  return !three;
}

/** Titles that only talk about the matter: "approved" then says nothing about what was approved. */
const TALK_TITLE =
  /^\W*([\w.]+\W+){0,3}?(discuss\w*|presentation|report|receive|update|review|workshop|study session|public hearing|hearing|communication|consider\w* (direction|providing)|provide direction)\b/i;
const ACT_WORD =
  /\b(approv\w+|adopt\w*|authoriz\w+|award\w*|ratif\w+|enact\w*|accept\w*|execut\w+|ordinance no|resolution no|waiv\w+|purchase|action on (an? |the )?(resolution|ordinance)|an? (ordinance|resolution) (amend|adopt|establish|clarif|regulat)\w*)\b|^\W*(resolution|ordinance)\b/i;
/** "Accept the Sheriff's report": what passed is that the body heard it. */
const ACCEPTS =
  /^\W*([a-z0-9]\. ?)?(accept|receive|approve|consider accepting)\b.{0,80}\breports?\b/i;
/** ... unless a resolution or an ordinance is adopted with it. */
const ADOPTS = /\badopt\w* (of )?(an? |the )?(resolution|ordinance)\b/i;
/** One listing that introduces an ordinance and adopts a resolution. */
const TWO_ACTS =
  /\bintroduc\w+\b.*(\band (a )?resolution adopting\b|\bordinance\b.*\bby resolution\b)/i;
/** Laws passed in one vote: a New York local law after its hearing, and emergency ordinances. */
const ONE_VOTE = (title, g) => (g?.state === "NY" && /\blocal law\b/i.test(title)) || /\bemergency ordinance\b/i.test(title); // prettier-ignore
const FILE_DONE = /^(passed|adopted|approved|enacted)$/i;
const FINAL_STATUS = /^(passed|adopted|approved|enacted|enactment|finaled|final|complete[d]?|signed|agenda ready - passed)\b/i; // prettier-ignore
/** Titles of laws; a change to a code or a plan is one, also when the word ordinance is missing. */
const ORDINANCE =
  /\b(ordinance|local law|council bill|bylaw|by-law)\b|\b(code|text|plan) (text )?amendments?\b|\bamend\w*\b[^.;]{0,60}\b(code|comprehensive plan)\b/i;
/** The vote only sends the item on to its next reading, whatever else the words say. */
const TO_NEXT_READING =
  /\b(for|to|on to|set) (a |an |the |its )?(second|2nd|third|3rd|final) read|\b(first|1st) (and|&) (second|2nd) read/i;
/** Taking an item off the consent agenda decides nothing about it. */
const OFF_CONSENT =
  /^(to |motion to )?(be )?(remov|pull|withdr|continu|tak|mov)\w*\b.{0,30}\b(from|off) (of )?(the )?consent\b/i;
/** A vote on an amendment to the motion, not on the matter. */
const AMENDS_ONLY = /^(to |motion to )?(approve|adopt|accept)\w* (the |an? )?amendments?\b/i;
const REPORT_TITLE = /\bprogress reports?\b|\breports?\W*$/i;

export const NOTES = {
  step: "a step, not a final vote",
  board: "not a final vote of the governing body",
  work: "recorded at a work session",
  put_off: "not decided",
  talk: "the item is listed as a discussion, hearing or report",
  reading: "the record does not say if this was the final reading",
  on_consent: "it was on the consent agenda; no result is recorded for this item",
  back: "the item came back on a later agenda",
  consent: "a vote on many items at once",
  failed: "the motion failed",
  acted: "the record gives no more here",
  motion: "a motion; the record gives no result",
  file: "the record gives no vote here",
  two_acts: "the item both introduces an ordinance and adopts a resolution",
  mixed: "its motions that day had different results",
};

/**
 * One listing as {rank, outcome, text}: rank 3 decided, 2 put off, 1 any other recorded action,
 * 0 nothing recorded. `governing` says whether the body is the government's own governing body.
 */
export function readListing(item, governing) {
  const listed = !item.action && !item.outcome && /\bconsent\b/i.test(item.section ?? "");
  // Nothing recorded beside an item on the consent agenda: the vote on that agenda, if we hold it.
  if (listed && item.consent !== "passed")
    return FILE_DONE.test(oneLine(item.matter_status)) && governing
      ? { rank: 1, outcome: "other", text: `the file's status is ${oneLine(item.matter_status)} (${NOTES.file})` } // prettier-ignore
      : { rank: 1, outcome: "other", text: NOTES.on_consent };
  if (listed) item = { ...item, action: "approved with the consent agenda", outcome: "passed" };
  const action = oneLine(item.action);
  // "Approved as recommended" and "as presented" are votes, not a recommendation or a talk.
  const act = action
    .replace(/,? as (recommended|presented|submitted|read|filed|introduced)\b/gi, "")
    // Adopted with a rule set aside is adopted.
    .replace(/^(adopt(ed)? (unanimously )?)under suspension of .+$/i, "$1")
    // The vote to do what staff recommended is a vote too.
    .replace(/^(to |motion to )?(approved?|adopt(ed)?) (the )?staff('?s)? recommendations?$/i, "$2")
    // "Close the hearing and adopt" is the vote to adopt.
    .replace(
      /^(to |motion to )?(close|waive)\b.{0,60}?\b(and|;) (?=(to )?(adopt|approve|pass))/i,
      "",
    );
  // Waiving the first reading makes the vote the only one, not a first reading.
  const title = oneLine(item.title).replace(/\bwaive (the )?(first|1st) reading\b/gi, "");
  const mark = item.outcome || null;
  const other = (rank, note, words = action) => ({
    rank,
    outcome: "other",
    text: `${words} (${note})`,
  });
  const deny = DENY.test(act);
  const approve = APPROVE.test(act);
  const putOff = PUT_OFF.test(act);
  const marked = () => ({ rank: 1, outcome: "other", text: `${TELLS.test(action) ? `${action.replace(/:$/, "")}; ` : ""}the vote is marked ${mark} (${NOTES.acted})` }); // prettier-ignore
  if (!deny && !approve && !putOff && !STEP.test(act) && !SAYS.test(act)) {
    // "Motion to provide the comments to counsel": says itself what was decided, and not the matter.
    if (mark === "passed" && /^motion to provide\b/i.test(action)) return other(1, NOTES.step);
    if (mark === "passed" || mark === "failed") return marked();
    const status = oneLine(item.matter_status);
    return governing && !action && FILE_DONE.test(status)
      ? other(1, NOTES.file, `the file's status is ${status}`)
      : { rank: 0, outcome: null, text: null };
  }
  if (mark === "failed") {
    if (/\bconsent\b/i.test(act)) return other(1, NOTES.consent);
    // A denial or a tabling that failed is not a denial.
    if (deny || putOff || STEP.test(act) || !approve || !governing) return other(1, NOTES.failed);
    return { rank: 3, outcome: "failed", text: `${action} (${NOTES.failed})` };
  }
  if (OFF_CONSENT.test(act) || TO_NEXT_READING.test(act)) return other(1, NOTES.step);
  if (AMENDS_ONLY.test(act) && !/\bamend/i.test(title)) return other(1, NOTES.step);
  if (putOff && !/\bconsent\b/i.test(action)) return other(2, NOTES.put_off);
  const later = lastReading(act, item.government);
  const laterTitle = lastReading(title, item.government);
  // "Received", marked passed, on an item that asks for a decision: the record does not say which.
  if (mark === "passed" && /^received?$/i.test(action) && ACT_WORD.test(title) && !TALK_TITLE.test(title)) return marked(); // prettier-ignore
  if (STEP.test(act) && !later) return other(1, NOTES.step);
  // "Approve", with no result beside it, is only what was moved.
  const status = oneLine(item.matter_status);
  if (
    !mark &&
    governing &&
    /^(approve|adopt)$/i.test(action) &&
    /^(passed|adopted|approved)$/i.test(status)
  )
    return other(1, NOTES.file, `${action}; the file's status is ${status}`);
  if (mark !== "passed")
    return approve && !/^(approved|adopted|passed)\b/i.test(action)
      ? other(1, NOTES.motion)
      : other(1, NOTES.acted);
  if ((!approve && !deny) || /\bsubstitut/i.test(act)) return marked();
  const council = /council|commission|supervisors/i;
  const body = item.meeting?.body ?? "";
  if (!governing)
    return other(1, /work ?session/i.test(body) && council.test(body) ? NOTES.work : NOTES.board);
  if (TWO_READINGS.test(title) && !/\bfinal\b/i.test(title)) return other(1, NOTES.step);
  if (/\bsecond read/i.test(title) && !laterTitle && !later) return other(1, NOTES.step);
  if (deny && approve) return other(1, NOTES.acted);
  if (deny) return { rank: 3, outcome: "failed", text: action };
  if (STEP_TITLE.test(title) && !later && !laterTitle)
    return other(1, TWO_ACTS.test(title) ? NOTES.two_acts : NOTES.step);
  if (/\btransmit(tal)?\b/i.test(title) && !ADOPTS.test(title)) return other(1, NOTES.step);
  if (
    (TALK_TITLE.test(title) && !ACT_WORD.test(title)) ||
    (/\bpresentations?\b/i.test(`${item.section ?? ""} ${item.matter_type ?? ""}`) &&
      !ACT_WORD.test(title)) ||
    (REPORT_TITLE.test(title) && !ADOPTS.test(title) && !/\bresolution\b/i.test(title)) ||
    (ACCEPTS.test(title) && !ADOPTS.test(title))
  )
    return other(1, NOTES.talk);
  if (
    ORDINANCE.test(`${title} ${item.matter_type ?? ""}`) &&
    // "A resolution amending the ordinance's manual" takes one vote.
    !(
      /^\W*((adopt|approve|an?) ){0,2}resolution\b/i.test(title) &&
      !/ordinance no|adopt\w* (an? |the )?ordinance/i.test(title)
    ) &&
    !later &&
    !laterTitle &&
    !ONE_VOTE(title, item.government) &&
    !/\bwaive (the )?(first|1st) reading\b/i.test(item.title) &&
    !FINAL_STATUS.test(oneLine(item.matter_status))
  )
    return other(1, NOTES.reading);
  return { rank: 3, outcome: "passed", text: action };
}

const day = (i) => i.meeting.meeting_date;

/**
 * The listing a matter's row reports, with its reading. The newest meeting that decided the matter,
 * or put it off with nothing recorded later; else the newest with a recorded action; else the newest. A final vote after which
 * the matter came back on the governing body's agenda was not the last word.
 */
export function readMatter(listings, isGoverning) {
  const read = listings
    .map((item) => ({ item, ...readListing(item, isGoverning(item.meeting.body)) }))
    .sort(
      (a, b) =>
        day(a.item).localeCompare(day(b.item)) ||
        a.rank - b.rank ||
        Number(a.item.item_id) - Number(b.item.item_id),
    );
  const newest = (min) => read.findLast((r) => r.rank >= min);
  let best = newest(2) ?? newest(1) ?? read.at(-1);
  // Put off, then taken up again at a later meeting: the later action is where it stands.
  if (best.rank === 2 && day(newest(1).item) > day(best.item)) best = newest(1);
  // A substitute approved, then the original withdrawn: two results on one day.
  const alsoApproved = (r) => day(r.item) === day(best.item) && r.rank === 1 && r.item.outcome === "passed" && /\bapproved?\b/i.test(r.item.action); // prettier-ignore
  if (best.rank === 2 && read.some(alsoApproved))
    return { ...best, text: `${oneLine(best.item.action)} (${NOTES.mixed})` };
  if (best.rank !== 3) return best;
  const sameDay = read.filter((r) => day(r.item) === day(best.item) && r.rank === 3);
  if (new Set(sameDay.map((r) => r.outcome)).size > 1)
    return { ...best, outcome: "other", text: `${oneLine(best.item.action)} (${NOTES.mixed})` };
  const back = read.some(
    (r) => day(r.item) > day(best.item) && r.rank < 3 && isGoverning(r.item.meeting.body),
  );
  return back && best.outcome === "passed"
    ? { ...best, outcome: "other", text: `${oneLine(best.item.action)} (${NOTES.back})` }
    : best;
}
