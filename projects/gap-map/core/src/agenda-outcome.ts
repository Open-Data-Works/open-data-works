import { isDeferralAction } from "./agenda-items.js";

/**
 * What a stored agenda outcome says about the item, read from the action recorded beside it.
 *
 * `agenda_items.outcome` is the platform's result of the last recorded MOTION, not of the item: a
 * motion to deny that passes is stored as `passed`, and the item was turned down. These are the
 * forms where showing the outcome alone would mislead. No reader may print an outcome without this.
 *
 * - `against`: the motion was to deny, disallow or reject the item (or to recommend that);
 * - `put_off`: the motion was to refer, table, continue or withdraw it, so nothing was decided;
 * - `subsidiary`: the motion was about an amendment or the procedure, not the item (adjourning
 *   is not here: that motion is its own item);
 * - `contradicts`: the platform says the motion passed and its action says it failed;
 * - `plain`: none of these. The outcome is still the motion's: a committee's vote to recommend or
 *   a first reading can pass without the item being final.
 */
export const OUTCOME_READINGS = [
  "against",
  "put_off",
  "subsidiary",
  "contradicts",
  "plain",
] as const;
export type OutcomeReading = (typeof OUTCOME_READINGS)[number];

/** Words before the act itself: "Motion to", "Move to", "recommended for", "Committee recommends". */
const LEAD_RE =
  /^(?:(?:a |the )?motion(?: was made)? to |move[ds]? (?:to |for )|to |be |approved? to (?=den|disallow|reject)|(?:the )?(?:committee |staff )?(?:rec\.|recommend(?:ed|s|ation|ing)?)(?: to (?:the )?(?:city |full )?(?:council|board|commission))?(?: (?:to|for|of|that))?(?: be)? )/;

const AGAINST_RE =
  /^(?:den(?:y|ied|ies|ying|ial)|disallow(?:ed|ance)?|disapprov(?:e|ed|al)|reject(?:ed|ion)?|not (?:be )?(?:adopt|approv|pass|perfect|grant)\w*|do not (?:adopt|approve|pass|perfect)|adv(?:ance)? and do not pass|defeated)\b/;
// An action that also decides for the item ("denied in part, granted in part") is not clear, and
// rejecting bids, or an offer or amendment, is not turning the item down.
const NOT_AGAINST_RE =
  /\b(?:approv(?:e|ed|al)|adopt(?:ed)?|grant(?:ed)?|in part|bids?|bidders?|proposals|amendments?)\b/;

const PUT_OFF_RE =
  /^(?:re-?refer|refer|table|defer(?:ral)?|continue|continuance|continuation|postpone(?:ment)?|indefinite(?:ly)? postpone(?:d|ment)?|hold|lay over|withdraw(?:al|n)?|withdrew|recommit(?:ted)?|remand(?:ed)?)\b(?! (?:negotiat|discuss|to (?:work|negotiate|monitor)|the (?:contract|agreement|program|lease|service)))/;

const SUBSIDIARY_RE =
  /^(?:amend(?:ed|ment)?|substitut(?:e|ed)|close|closed|reconsider(?:ed)?|suspen(?:d|ded|sion)|call(?:ed)? the question|waive|take from|taken off|discharge|emergency)\b/;

// "Close the public hearing and adopt" also decides the item.
const DECIDES_RE = /\b(?:approv(?:e|ed|al)|adopt(?:ed)?|pass(?:ed)?|grant(?:ed)?|den(?:y|ied))\b/;

const FAILED_RE =
  /^(?:(?:motion|item|resolution|ordinance|order) (?:has )?)?(?:failed|fails|defeated|not (?:adopted|approved|passed))\b|[-–] ?fail(?:ed)?$|\b(?:motion|order|resolution|ordinance) failed\b/;

/** How to read a `passed` or `failed` outcome beside its recorded action. */
export function outcomeReading(outcome: string | null, action: string | null): OutcomeReading {
  if (outcome !== "passed" && outcome !== "failed") return "plain";
  const full = (action ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/^\W+/, "");
  if (!full) return "plain";
  // "Passed" beside "Failed" or "Not adopted": the record disagrees with itself.
  if (FAILED_RE.test(full)) return outcome === "passed" ? "contradicts" : "plain";
  let act = full;
  for (let i = 0; i < 3; i++) act = act.replace(LEAD_RE, "");
  if (AGAINST_RE.test(act) && !NOT_AGAINST_RE.test(act)) return "against";
  if (PUT_OFF_RE.test(act) || isDeferralAction(act)) return "put_off";
  if (SUBSIDIARY_RE.test(act) && !DECIDES_RE.test(act)) return "subsidiary";
  return "plain";
}

/**
 * The outcome in words, always as the motion's result and never as the item's. It does not quote
 * the action, so a page that withholds an item's text can still show it. Null: nothing recorded.
 *
 * `against` names the motion, not the item's fate: some titles ask for the denial themselves
 * ("Disallow notice of claim"). In the 2026-12-23 check 35 of 39 such items were turned down, and
 * 10 of 16 where a "denied" row is marked failed, so that form is unclear.
 */
export function outcomeSentence(outcome: string | null, action: string | null): string | null {
  if (!outcome) return null;
  const did = outcome === "passed" || outcome === "failed" ? outcome : null;
  if (!did) return `Recorded as “${outcome}”`;
  switch (outcomeReading(outcome, action)) {
    case "against":
      return did === "passed"
        ? "The motion passed, and it was a motion to deny or reject"
        : "Unclear: marked failed, and the recorded action is to deny or reject";
    case "put_off":
      return `The motion ${did}, and it was to put the item off, not to decide it`;
    case "subsidiary":
      return `The motion ${did}, and it was about an amendment or procedure, not the item itself`;
    case "contradicts":
      return "Unclear: marked passed, and the recorded action says it failed";
    case "plain":
      return `The motion ${did}`;
  }
}
