import { isDeferralAction } from "./agenda-items.js";

/**
 * What a stored agenda outcome says about the item, read from the action recorded beside it.
 *
 * `agenda_items.outcome` is the result of the last recorded MOTION, not of the item: a motion to deny
 * that passes is stored as `passed`, and the item was turned down. These are the forms where showing
 * the outcome alone would mislead. No reader may print an outcome without this.
 *
 * Not every stored outcome is the platform's (`outcomeSource`). With no motion result, the loader reads
 * one from the action's own words ("Denied" is stored as `failed`), or takes a CivicClerk motion to
 * approve with more yes than no votes as `passed`, and one with more no than yes votes as `failed`. No reader may call these the platform's result,
 * or read the first kind as a motion's.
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

/** Items marked `passed`, and those whose passed motion did not approve them, by their action. */
export interface PassedCounts {
  passed: number;
  not_approved: number;
}
const NOT_APPROVED: readonly unknown[] = ["against", "put_off", "contradicts"];
/** The counts with these public rows (`outcome`, `outcome_reading`) added. */
export function countPassed(counts: PassedCounts, rows: Record<string, unknown>[]): PassedCounts {
  const passed = rows.filter((r) => r["outcome"] === "passed");
  return {
    passed: counts.passed + passed.length,
    not_approved:
      counts.not_approved +
      passed.filter((r) => NOT_APPROVED.includes(r["outcome_reading"])).length,
  };
}
/** 2,635 of 139,000 on 2026-12-23 (docs/audits/agenda-outcome-2026-12-23). */
const AUDITED_SHARE = 2_635 / 139_000;
/**
 * A line for the daily report when the share of `passed` items their motion did not approve is more
 * than half away from the audited one: the platform's words, a loader or our rule changed. Else null.
 */
export function passedShareNote({ passed, not_approved }: PassedCounts): string | null {
  if (passed === 0) return null;
  const share = not_approved / passed;
  if (Math.abs(share - AUDITED_SHARE) <= AUDITED_SHARE / 2) return null;
  const pct = (n: number) => `${(100 * n).toFixed(1)}%`;
  return (
    `${pct(share)} of the agenda items marked passed were not approved by that motion ` +
    `(${not_approved} of ${passed}; ${pct(AUDITED_SHARE)} in the check of 2026-12-23)`
  );
}

/** Where an outcome comes from: the public `outcome_from` column. */
export const OUTCOME_SOURCES = ["platform", "action", "vote"] as const;
export type OutcomeSource = (typeof OUTCOME_SOURCES)[number];

/** The source, from `outcome_raw` as the loader writes it (agenda-items.ts). */
export function outcomeSource(outcome: string | null, raw: string | null): OutcomeSource {
  if (raw?.startsWith("action:")) return "action";
  // CivicClerk's flag is 1 for a pass; a negative one is unclear, and 0 is also its blank.
  return (outcome === "passed" && raw?.startsWith("passFail=-")) ||
    (outcome === "failed" && raw === "passFail=0")
    ? "vote"
    : "platform";
}
/** The same in SQL, null with no outcome. */
export const outcomeSourceSql = (alias: string): string =>
  `CASE WHEN ${alias}.outcome IS NULL THEN NULL WHEN ${alias}.outcome_raw LIKE 'action:%' THEN 'action'
    WHEN ${alias}.outcome = 'passed' AND ${alias}.outcome_raw LIKE 'passFail=-%' THEN 'vote'
    WHEN ${alias}.outcome = 'failed' AND ${alias}.outcome_raw = 'passFail=0' THEN 'vote'
    ELSE 'platform' END`;

/** Words before the act itself: "Motion to", "Move to", "recommended for", "Committee recommends". */
const LEAD_RE =
  /^(?:(?:a |the )?motion(?: was made)? to |move[ds]? (?:to |for )|to |be |approved? to (?=den|disallow|reject)|(?:the )?(?:committee |staff )?(?:rec\.|recommend(?:ed|s|ation|ing)?)(?: to (?:the )?(?:city |full )?(?:council|board|commission))?(?: (?:to|for|of|that))?(?: be)? )/;

const AGAINST_RE =
  /^(?:den(?:y|ied|ies|ying|ial)|disallow(?:ed|ance)?|disapprov(?:e|ed|al)|reject(?:ed|ion)?|defeated)\b/;
// An action that also decides for the item ("denied in part, granted in part") is not clear, and
// rejecting bids, or an amendment, is not turning the item down.
const NOT_AGAINST_RE =
  /\b(?:approv(?:e|ed|al)|adopt(?:ed)?|grant(?:ed)?|in part|bids?|bidders?|proposals|amendments?)\b/;
const NOT_DONE_RE =
  /^(?:(?:to )?(?:be )?not (?:be )?(?:adopt|approv|pass|perfect|grant)\w*|(?:adv(?:ance)? and )?do not (?:adopt|approve|pass|perfect))\b/;

const PUT_OFF_RE =
  /^(?:re-?refer|refer|table|defer(?:ral)?|full cycle deferral|laid on the table|main motion - table|continue|continuance|continuation|postpone(?:ment)?|indefinite(?:ly)? postpone(?:d|ment)?|hold|lay over|withdraw(?:al|n)?|withdrew|recommit(?:ted)?|remand(?:ed)?|take no action)\b/;
// "Continue" and "hold" can be the item's own act: continue a contract, hold a public hearing.
const OWN_ACT_RE =
  /^(?:continue (?:with|an?|membership|\w+ing|the (?:contract|agreement|program|lease|service))\b|hold an? )/;

// Only the bare act or its object in procedure: "amend the fee schedule" and "waive the bidding
// policy" are what their items ask for.
const SUBSIDIARY_RE =
  /^(?:amend(?:ed|ment)?(?: (?:as|by|on|and laid over|the motion)\b.*)?$|substitut(?:e|ed)\b|closed?(?:$| (?:on )?(?:the )?(?:public )?hearing\b)|reconsider(?:ed)?\b|suspen(?:d|ded|sion)\b|call(?:ed)? the question\b|(?:to )?waive (?:the )?(?:rules?|(?:\w+ )*readings?)\b|take from|taken? off|discharge\b|emergency\b)/;
// "Close the public hearing and adopt" also decides the item.
const DECIDES_RE =
  /\b(?:approv(?:e|ed|al)|adopt(?:ed|ion)?|pass(?:ed|age)?|grant(?:ed)?|accept(?:ed|ance)?|authoriz\w+|den(?:y|ied))\b/;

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
  if (NOT_DONE_RE.test(act) || (AGAINST_RE.test(act) && !NOT_AGAINST_RE.test(act)))
    return "against";
  if ((PUT_OFF_RE.test(act) || isDeferralAction(act)) && !OWN_ACT_RE.test(act)) return "put_off";
  // "Amended and laid over for final adoption" names the later vote, not this one.
  if (SUBSIDIARY_RE.test(act) && !DECIDES_RE.test(act.replace(/\blaid over\b.*/, "")))
    return "subsidiary";
  return "plain";
}

/** The public `outcome_reading` column: empty unless the outcome is `passed` or `failed`. */
export function publicOutcomeReading(
  outcome: string | null,
  action: string | null,
  from: OutcomeSource = "platform",
): OutcomeReading | null {
  if (outcome !== "passed" && outcome !== "failed") return null;
  const reading = outcomeReading(outcome, action);
  // "Denied" with no motion result is `failed` because the item was denied: no motion to deny failed.
  return from === "action" && reading === "against" ? "plain" : reading;
}

/**
 * The outcome in words, always as the motion's result and never as the item's. It does not quote
 * the action, so a page that withholds an item's text can still show it. Null: nothing recorded.
 *
 * `against` names the motion, not the item's fate: some titles ask for the denial themselves
 * ("Disallow notice of claim"). In the 2026-12-23 check 35 of 39 such items were turned down, and
 * 10 of 16 where a "denied" row is marked failed, so that form is unclear.
 */
export function outcomeSentence(
  outcome: string | null,
  action: string | null,
  from: OutcomeSource = "platform",
): string | null {
  if (!outcome) return null;
  const did = outcome === "passed" || outcome === "failed" ? outcome : null;
  if (did && from === "action")
    return `The platform gives no motion result. We read the recorded action as “${did}”`;
  if (did === "failed" && from === "vote")
    return "The platform gives no clear result. We read the motion as failed: more members voted against it than for it";
  if (did && from === "vote")
    return "The platform's own result is unclear. We read the motion as passed: it was to approve, with more yes than no votes";
  // `other` is our word: the platform's flag is neither pass nor fail.
  if (outcome === "other") return "Unclear: the platform marks it as neither passed nor failed";
  if (!did) return `Recorded as “${outcome}”`;
  switch (outcomeReading(outcome, action)) {
    case "against":
      return did === "passed"
        ? "The motion passed, and it was a motion to deny or reject"
        : "Unclear: recorded as failed, and the recorded action is to deny or reject";
    case "put_off":
      return `The motion ${did}, and it was to put the item off, not to decide it`;
    case "subsidiary":
      return `The motion ${did}, and it was about an amendment or procedure, not the item itself`;
    case "contradicts":
      return "Unclear: recorded as passed, and the recorded action says it failed";
    case "plain":
      return `The motion ${did}`;
  }
}
