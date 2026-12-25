// Votes marked "passed" that did not decide the matter, beyond those lib/trackers.mjs knows. Only
// topics with a rules module use this: each case was found by reading their rows.
/** Limits that hold for every topic with a rules module. */
export const COMMON_LIMITS = [
  "Only governments whose meetings are on Legistar, CivicClerk or eScribe are searched, which leans to larger places. Counts are not rates, and places cannot be compared.",
  "Only the title of each agenda item is searched, not the documents behind it.",
  "An outcome is what the meeting system recorded that day. The final minutes can differ, and none recorded does not mean that nothing was decided.",
  "We have not searched for items this list missed, so we do not know how many there are.",
];

/** What a cell says when the record does not name the kind of item: a label is never a guess. */
export const NOT_NAMED = "Kind of item not named in the record";
/** A heading that says what is done with the items under it. "Reports of committees" does not. */
const TALK_HEADING =
  /^\W*(\w{1,3}[.)] *)?((general|[\w&'’ ]{0,40}) ?discussion( items?)?|presentations?( and reports?)?|reports?( received)?|[\w'’ ]{2,30} reports?|information(al)? items?|updates?)\W*$/i;
const RESOLUTION_HEADING = /^\W*((new|old|unfinished) business\W+)?resolutions?\W*$/i;
const RESOLUTION_MOTION = /\b(adopt|approve|pass)\w* (the )?resolution\b/i;
const TALK_MOTION =
  /\b(receiv|accept)\w*( and fil\w+)? (the |an? )?(\w+ ){0,2}(report|presentation|update)\b/i;
/**
 * The kind of an item whose title names none, from the heading it stands under or the recorded
 * motion: both are in the record. Never from another item. `rules` is a topic's `record_kinds`:
 * the kind each of these words names there. Returns {kind, from, words} or null.
 */
export function kindFromRecord(rules, { heading, motion, passed }) {
  if (!rules) return null;
  const [h, m] = [oneLine(heading), oneLine(motion)];
  const hit = (kind, from, words) => (kind ? { kind, from, words } : null);
  if (RESOLUTION_MOTION.test(m) && rules.resolution) return hit(rules.resolution, "motion", m);
  for (const [re, kind] of rules.motion ?? []) if (re.test(m)) return hit(kind, "motion", m);
  if (RESOLUTION_HEADING.test(h) && rules.resolution) return hit(rules.resolution, "heading", h);
  // An item that was voted on under "Discussion" was more than a talk.
  if (passed) return null;
  if (TALK_MOTION.test(m)) return hit(rules.talk, "motion", m);
  return TALK_HEADING.test(h) && !/committee/i.test(h) ? hit(rules.talk, "heading", h) : null;
}

/** Named only as a topic for a later meeting. */
export const LATER_MEETING =
  "no result recorded for this item; it was listed as a topic for a later meeting";
export const isForLater = (heading) =>
  /^\W*(\w{1,3}[.)] *)?(items? for )?future (council |board |commission )?(agendas?|meetings?|agenda items?|meeting (items?|topics?)|items|topics|business)\b/i.test(oneLine(heading)); // prettier-ignore

const COMPANY =
  /((([A-Z0-9][\w&.'’/-]*|of|and|the) ){0,7}[A-Z][\w&.'’-]+,? (\d+, )?)(LLC|L\.L\.C\b\.?|Inc\b\.?|LP\b|L\.P\.|Corp\b\.?|Company\b|Ltd\b)/g;
/** The title without company names: "Sample Solar, LLC" does not say that a project is solar. */
export const withoutCompanies = (title) => title.replace(COMPANY, " # ");

const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

const WORK_SESSION = /\bwork ?(session|shop)|\bstudy session|\bspecial work\b/i;
/** Bodies that advise, or settle nothing until the governing body votes. */
const ADVISORY =
  /\badvis(ory|ors?)\b|\bregulations? commission\b|\blegal affairs\b|\btask force\b|\b(information )?technology board\b/i;

const LATER_READING =
  /\b(second|2nd|third|3rd|final) (and final )?read(ing|er)\b|\b(do pass|final (adoption|passage|consideration|action))\b/i;
/**
 * Whether these words mean the last reading. A first reading never is, unless it is also the final
 * one; and South Carolina counties and Ohio cities read an ordinance three times.
 */
function lastReading(words, government) {
  if (!LATER_READING.test(words)) return false;
  if (/\bfinal\b|\b(third|3rd)\b/i.test(words)) return true;
  if (/\b(first|1st) read/i.test(words)) return false;
  return !(government?.state === "OH" || (government?.state === "SC" && /^county/i.test(government.name))); // prettier-ignore
}

/** Bodies whose name says a department's committee or commission, seldom the last word. */
const NOT_GOVERNING = /^(human services|public works|transportation|finance|public works commission|[\w ]*\bwater commission)$/i; // prettier-ignore
const PLANNING = /\b(plan(ning)?|zoning)\b.{0,30}\b(commission|board|committee)\b/i;
const bodyNote = (body) =>
  WORK_SESSION.test(body)
    ? " (at a work session)"
    : ADVISORY.test(body)
      ? " (a vote of a body that advises)"
      : NOT_GOVERNING.test(body)
        ? " (not a vote of the governing body)"
        : null;
/** The note for a matter turned down by a body that does not have the last word, or null. */
export const advises = (body) => {
  const b = oneLine(body);
  return bodyNote(b) ?? (PLANNING.test(b) ? " (a planning body's vote)" : /\b(sub)?committee\b/i.test(b) ? " (a committee's vote)" : null); // prettier-ignore
};

/** The vote sends the item to its next reading, takes it off consent, or only amends the motion. */
const TO_NEXT_READING =
  /\b(for|to|on to|set) (a |an |the |its )?(second|2nd|third|3rd|final) read|\b(first|1st) (and|&) (second|2nd) read/i;
const FIRST_TWO = /\b(first|1st) (and|&) (second|2nd) reading/i;
const SETS_SECOND = /\bwaiving the first reading\b.{0,300}\bsetting a second reading\b/i;
const OFF_CONSENT =
  /^(to |motion to )?(be )?(remov|pull|withdr|continu|tak|mov)\w*\b.{0,30}\b(from|off) (of )?(the )?consent\b/i;
/** "Approve readings": the ordinance is adopted by a vote of its own. */
const READS_IT =
  /^(to |motion to )?(approve|perform|hold)\w* (the )?((first|1st|second|2nd|both|and|&) )*readings?$/i;
const APPEAL = /^\W*(\w+ ){0,3}?appeal of\b/i;
const AMENDS_ONLY = /^(to |motion to )?(approve|adopt|accept)\w* (the |an? )?amendments?\b/i;

const INTRODUCES =
  /\b(introduc(e|tion|ing)\b[^.;]{0,60}\b(ordinance|local law)|introduc(e|tion) by title|(bill|ordinance)\b.{0,30}\bfor introduction)\b/i;
const STARTS =
  /\bcolleagues['’]? memo\w*|\bauthoriz\w+ (the )?(advertis|publish|publicat)\w+|\badvertise for\b|\btransmit(tal|ting|s)?\b/i;
/** "Accept the Sheriff's report": what passed is that the body heard it. */
const REPORT =
  /\b(annual |progress |status )?reports?\W*$|\b(annual|progress)( \w+){0,2} reports?\b|^\W*([a-z0-9]\. ?)?(accept|receive|approve|consider accepting)\b.{0,80}\breports?\b/i;
const REPORT_FIRST = /^\W*report\b/i;
const TALK =
  /^\W*([\w.]+\W+){0,3}?(discuss\w*|presentation|update|review|workshop|study session|(public )?hearing|provide direction|joint meeting)\b/i;
const ACTS =
  /\b(approv\w+|adopt\w*|vote on|authoriz\w+|award\w*|ratif\w+|enact\w*|accept\w*|execut\w+|waiv\w+|purchase|settle\w*)\b|\b(action on|(possible|and) actions?)\b|\bconsider (an? |the )?(ordinance|resolution)\b|\b(ordinance|resolution) no\b|^\W*(resolution|ordinance)\b/i;
const ADOPTS_A_TEXT =
  /\badopt\w* (of )?(an? |the )?(resolution|ordinance|policy)\b|\b(resolution|ordinance(?! code))\b/i;

/** "Adopted", or an approval that says what of: more than a talk was voted on. */
const DECIDES =
  /^(to |motion to )?(adopt|enact|approve (?!(the )?(item|agenda|consent|as)\b)\w+ \w+)/i;
/** Words that mean the last vote on an ordinance, without naming a reading. */
const ADOPTION =
  /\bordained\b|\b(to|vote on) (adopt )?(an )?ordinance (no\b|\d)|\badopted and numbered\b|\badoption hearing\b|\bconsider adoption\W+ord(inance)?\b|\bto adopt ordinance no\b|\badoption of an? (interim |urgency )?ordinance\b|\bordinances?(\(s\))? for adoption\b/i;

/** Titles of laws; a change to a code is one, also when the word ordinance is missing. */
const ORDINANCE =
  /\b(ordinance|local law|council bill|bylaw|by-law)\b|\b(code|text) (text )?amendments?\b|\bamend\w*\b[^.;]{0,60}\bcode\b/i;
const BY_RESOLUTION = /^\W*((adopt|approve|an?) ){0,2}resolution\b/i;
/** Laws passed in one vote: a New York local law after its hearing, and emergency ordinances. */
const oneVote = (title, g) => (g?.state === "NY" && /\blocal law\b/i.test(title)) || /\bemergency (ordinance|measure|enactment|clause|passage)\b|\b(declar\w+|as) an emergency\b/i.test(title); // prettier-ignore
/** The vote only asks staff to do something: nothing is in force yet. */
const TO_STAFF =
  /\b(we move|motion) that the (administration|(city|county|town) (manager|attorney|administrator))\b|^\W*(\w+\W+){0,7}?(direct(ing)?|request(ing)? that) the (city|county|town|mayor|administration|solicitor)\b[^.;]{0,90}?\b(develop|prepare|report|return|draft|investigate|study|explore|look into)\b|\bdirect solicitor to draft\b/i;
const SETS_A_DATE =
  /^\W*(\w+\W+){0,2}?(approval|request|authorization) (to|of) (call|set|schedul)\w* (a |the )?(public )?hearing|^\W*(\w+\W+){0,4}?(sett?(ing)?|schedul(e|ing)|call(ing)? for|approve) (a |the )?(date\b.{0,30}\b(hearing|reading)|(public )?hearing)/i;
const UPDATE = /^\W*update (to|on|from|regarding)\b/i;
const DONE = /^(passed|adopted|approved|enacted|enactment|finaled|final|completed?|signed)\b/i;

/** The note for a "passed" vote that is a step, or null. */
export function stepBeyond({ title, body, action, status, section, government }) {
  const t = oneLine(title).replace(/\bwaive (the )?(first|1st) reading\b/gi, "");
  const a = oneLine(action);
  const byBody = bodyNote(oneLine(body));
  if (byBody) return byBody;
  const sendsOn = advises(body);
  if (sendsOn) return sendsOn;
  if (READS_IT.test(a)) return " (a reading, not the adoption)";
  if (APPEAL.test(t) && /^(to |motion to )?(approved?|adopt(ed)?)$/i.test(a))
    return " (the record does not say how the appeal ended)";
  if (FIRST_TWO.test(t) && !/\badopt/i.test(t)) return " (a reading, not the adoption)";
  if (SETS_SECOND.test(t)) return " (first reading)";
  if (/^correspondence to note$/i.test(oneLine(section))) return " (a report was noted)";
  if (/^informational items$/i.test(oneLine(section))) return " (a report was received)";
  if (
    /^(common council \()?city\)? resolutions$/i.test(oneLine(section)) &&
    /\bboard of health\b/i.test(oneLine(body))
  )
    return " (a recommendation to the city)";
  if (OFF_CONSENT.test(a)) return " (taken off the consent agenda)";
  if (TO_NEXT_READING.test(a)) return " (sent to its next reading)";
  if (AMENDS_ONLY.test(a) && !/\bamend/i.test(t)) return " (a vote on an amendment)";
  const heading = oneLine(section);
  const last =
    lastReading(t, government) ||
    lastReading(a, government) ||
    (heading.length <= 120 && lastReading(heading, government));
  if (TO_STAFF.test(t)) return " (a direction to staff)";
  if (SETS_A_DATE.test(t)) return " (sets a date)";
  if (UPDATE.test(t)) return " (a report was received)";
  if (INTRODUCES.test(t) && !last) return " (an introduction)";
  if (STARTS.test(t) && !last && !/\badopt\w* (an? |the )?(resolution|ordinance)\b/i.test(t))
    return " (a step, not a decision)";
  if (REPORT.test(t) && !ADOPTS_A_TEXT.test(REPORT_FIRST.test(t) ? "" : t))
    return " (a report was received)";
  if (TALK.test(t) && !last && !ACTS.test(t) && !DECIDES.test(a)) return " (a discussion)";
  if (
    ORDINANCE.test(t) &&
    !BY_RESOLUTION.test(t) &&
    !ADOPTION.test(`${a} ${t} ${oneLine(section)}`) &&
    !last &&
    !oneVote(t, government) &&
    t === oneLine(title) &&
    !DONE.test(oneLine(status)) &&
    !(/\b(waiv(e|ing|er)|exempt)/i.test(t) && /\b(bid|compet|procure|purchas)/i.test(t))
  )
    return " (the record does not say if this was the final reading)";
  return null;
}

const APPEAL_WORD =
  /\b(grant|uphold|sustain|den|reject)(?:s|ing|y|ying|ied|ed)? (?:the |this )?appeal\b/gi;
const APPEAL_END = {
  gran: "granted",
  upho: "upheld",
  sust: "upheld",
  den: "denied",
  reje: "denied",
};
/** Words of a portal's action list that end before they say what was moved. */
const FRAGMENT =
  /^(made|(action|move|motion|authority) to|directed staff to|acted on as follows:?)$/i;
const AS_FOLLOWS = /\bacted on as follows:\s*(.+?)\.?\s*(The motion|Yes:|$)/i;
/** A portal's own sentence for an approval, where it leaves the result unset. */
const SAYS_APPROVED = /^(this [\w -]{3,40} was )?approved?\.?$/i;
const OTHER_MOTION =
  /^approve (of )?(an? |the )?(postpone|continu|defer|table|tabling|withdraw|refer|amend|substitut|den(y|ial)|reconsider|motion)/i;
/** A motion's own sentence, where the portal names neither the action nor the result. */
const CARRIED = /\bbe (Approved|Adopted|Enacted)( and so declared)?\. The motion carried\b/;
const APPROVES = /^(approved?|approval|adopt(ed)?|adoption|pass(ed|age)?)$/i;
/**
 * The action and result of a motion from its running text, where the portal's own action name says
 * less ("acted on as follows:") or something else ("Approved" of a motion to withdraw). Null when
 * the name tells it well.
 */
export function readMotion({ title, action, outcome, tally, motions, notes, body }) {
  const a = oneLine(action);
  if (!a && !outcome) {
    const text = notes.map((n) => n.text).join(" ");
    if (/\bcontinued (this|the) item to\b/i.test(text)) return { action: "continued to a later meeting", outcome: "other" }; // prettier-ignore
    if (SAYS_APPROVED.test(oneLine(text))) return { action: "approved", decided: "passed" };
    const carried = CARRIED.exec(oneLine(text))?.[1];
    if (carried) return { action: carried, decided: "passed" };
    if (/\b(lack|want) of (a )?(motion|second)\b/i.test(text)) return { action: "died for lack of a motion", outcome: "other" }; // prettier-ignore
    if (/^\W*(actions?:\W*)?(the committee )?received\b/i.test(text)) return { action: "received", outcome: "other" }; // prettier-ignore
    return null;
  }
  // One vote of one member is a slip of the portal, not a result.
  if (tally && tally.split(" to ").reduce((x, y) => x + Number(y), 0) < 2) return { tally: null };
  const texts = [...new Set(motions.filter((m) => oneLine(m.action) === a).map((m) => oneLine(m.text)).filter(Boolean))]; // prettier-ignore
  const text = texts.length === 1 ? texts[0] : "";
  if (/^acted on as follows/i.test(a)) {
    const did = AS_FOLLOWS.exec(text)?.[1];
    const words = did?.replace(/;$/, "");
    if (words && !/^the motion\b/i.test(words) && outcome === "passed")
      return /^\W*(a\) ?)?received\b/i.test(words) ? { action: words, decided: "other" } : { action: words }; // prettier-ignore
  }
  if (!outcome && /^approve$/i.test(a) && /^this [\w -]{3,40} was approved?\.?$/i.test(text))
    return { action: "approved", decided: "passed" };
  // The portal's name of the motion is the title itself, or refers to staff's recommendation.
  const t = oneLine(title);
  if (outcome === "passed" && /^(motion|move) to (approve|waive|award|adopt|authorize)\b/i.test(a) && [a, a.replace(/^(motion|move) to /i, "")].some((x) => t.toLowerCase().startsWith(x.toLowerCase()))) return { action: "motion passed", decided: "passed" }; // prettier-ignore
  if (outcome === "passed" && /^(approved as recommended|ordinance ordained|placed upon final consideration and do pass)$/i.test(a)) return { decided: "passed" }; // prettier-ignore
  // A failed motion to put the matter off, change it or deny it does not turn the matter down.
  if (
    outcome === "failed" &&
    (APPROVES.test(a) || (/^approve \w/i.test(a) && !OTHER_MOTION.test(a)))
  )
    return advises(body)
      ? { action: `motion to approve failed${advises(body)}`, decided: "other" }
      : { action: "motion to approve failed", decided: "failed" };
  if (outcome === "passed" && (APPROVES.test(a) || text.search(APPEAL_WORD) >= 0)) {
    const appeal = new Set([...text.matchAll(APPEAL_WORD)].map((m) => m[1].toLowerCase()));
    if (appeal.size === 1) return { action: `appeal ${APPEAL_END[[...appeal][0].slice(0, 4)]}`, outcome: "other" }; // prettier-ignore
    if (/\baction to withdraw|\bto withdraw (the|this) (item|resolution|ordinance|matter)\b/i.test(text)) return { action: "withdrawn" }; // prettier-ignore
    if (/, to (receive|accept) (and file )?the (staff )?(report|presentation|update)\b/i.test(text)) return { action: "received the report" }; // prettier-ignore
  }
  if (FRAGMENT.test(a))
    return outcome === "passed" ? { action: "a motion passed; the record does not give its words", outcome: "other" } : { action: "", outcome: null }; // prettier-ignore
  return null;
}
