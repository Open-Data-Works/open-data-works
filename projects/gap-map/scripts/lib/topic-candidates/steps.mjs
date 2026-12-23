// Votes marked "passed" that did not decide the matter, beyond those lib/trackers.mjs knows. Only
// topics with a rules module use this: each case was found by reading their rows.
/** Limits that hold for every topic with a rules module. */
export const COMMON_LIMITS = [
  "Only governments whose meetings are on Legistar, CivicClerk or eScribe are searched, which leans to larger places. Counts are not rates, and places cannot be compared.",
  "Only the title of each agenda item is searched, not the documents behind it.",
  "An outcome is what the meeting system recorded that day. The final minutes can differ, and none recorded does not mean that nothing was decided.",
];

const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

const WORK_SESSION = /\bwork ?(session|shop)|\bstudy session|\bspecial work\b/i;
/** Bodies that advise, or settle nothing until the governing body votes. */
const ADVISORY =
  /\badvis(ory|ors?)\b|\bregulations? commission\b|\blegal affairs\b|\btask force\b|\b(information )?technology board\b/i;

const LATER_READING =
  /\b(second|2nd|third|3rd|final) (and final )?read(ing|er)\b|\bfinal (adoption|passage|consideration)\b/i;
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

/** The vote sends the item to its next reading, takes it off consent, or only amends the motion. */
const TO_NEXT_READING =
  /\b(for|to|on to|set) (a |an |the |its )?(second|2nd|third|3rd|final) read|\b(first|1st) (and|&) (second|2nd) read/i;
const OFF_CONSENT =
  /^(to |motion to )?(be )?(remov|pull|withdr|continu|tak|mov)\w*\b.{0,30}\b(from|off) (of )?(the )?consent\b/i;
const AMENDS_ONLY = /^(to |motion to )?(approve|adopt|accept)\w* (the |an? )?amendments?\b/i;

const INTRODUCES =
  /\b(introduc(e|tion|ing)\b[^.;]{0,60}\b(ordinance|local law)|introduc(e|tion) by title|(bill|ordinance)\b.{0,30}\bfor introduction)\b/i;
const STARTS =
  /\bcolleagues['’]? memo\w*|\bauthoriz\w+ (the )?(advertis|publi)\w+|\badvertise for\b|\btransmit(tal|ting|s)?\b/i;
/** "Accept the Sheriff's report": what passed is that the body heard it. */
const REPORT =
  /\b(annual |progress |status )?reports?\W*$|\b(annual|progress)( \w+){0,2} reports?\b|^\W*([a-z0-9]\. ?)?(accept|receive|approve|consider accepting)\b.{0,80}\breports?\b/i;
const TALK =
  /^\W*([\w.]+\W+){0,3}?(discuss\w*|presentation|update|review|workshop|study session|(public )?hearing|provide direction)\b/i;
const ACTS =
  /\b(approv\w+|adopt\w*|authoriz\w+|award\w*|ratif\w+|enact\w*|accept\w*|execut\w+|waiv\w+|purchase|settle\w*)\b|\b(action on|possible action)\b|\b(ordinance|resolution) no\b|^\W*(resolution|ordinance)\b/i;
const ADOPTS_A_TEXT =
  /\badopt\w* (of )?(an? |the )?(resolution|ordinance|policy)\b|\b(resolution|ordinance(?! code))\b/i;

/** Titles of laws; a change to a code is one, also when the word ordinance is missing. */
const ORDINANCE =
  /\b(ordinance|local law|council bill|bylaw|by-law)\b|\b(code|text) (text )?amendments?\b|\bamend\w*\b[^.;]{0,60}\bcode\b/i;
const BY_RESOLUTION = /^\W*((adopt|approve|an?) ){0,2}resolution\b/i;
/** Laws passed in one vote: a New York local law after its hearing, and emergency ordinances. */
const oneVote = (title, g) => (g?.state === "NY" && /\blocal law\b/i.test(title)) || /\bemergency\b/i.test(title); // prettier-ignore
const DONE = /^(passed|adopted|approved|enacted|enactment|finaled|final|completed?|signed)\b/i;

/** The note for a "passed" vote that is a step, or null. */
export function stepBeyond({ title, body, action, status, government }) {
  const t = oneLine(title).replace(/\bwaive (the )?(first|1st) reading\b/gi, "");
  const a = oneLine(action);
  if (WORK_SESSION.test(oneLine(body))) return " (at a work session)";
  if (ADVISORY.test(oneLine(body))) return " (a vote of a body that advises)";
  if (OFF_CONSENT.test(a)) return " (taken off the consent agenda)";
  if (TO_NEXT_READING.test(a)) return " (sent to its next reading)";
  if (AMENDS_ONLY.test(a) && !/\bamend/i.test(t)) return " (a vote on an amendment)";
  const last = lastReading(t, government) || lastReading(a, government);
  if (INTRODUCES.test(t) && !last) return " (an introduction)";
  if (STARTS.test(t) && !last && !/\badopt\w* (an? |the )?(resolution|ordinance)\b/i.test(t))
    return " (a step, not a decision)";
  if (REPORT.test(t) && !ADOPTS_A_TEXT.test(t)) return " (a report was received)";
  if (TALK.test(t) && !ACTS.test(t)) return " (a discussion)";
  if (
    ORDINANCE.test(t) &&
    !BY_RESOLUTION.test(t) &&
    !last &&
    !oneVote(t, government) &&
    t === oneLine(title) &&
    !DONE.test(oneLine(status)) &&
    !/\b(waive|waiving|exempt)\w*\b/i.test(t)
  )
    return " (the record does not say if this was the final reading)";
  return null;
}
