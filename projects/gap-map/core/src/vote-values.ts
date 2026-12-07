// The vote-value registry: every platform vote value we have seen, mapped to our class
// (AGENDA_VOTE_VALUES). agenda_item_votes keeps the platform's own value in vote_raw, so a fix
// here re-normalizes stored rows from vote_raw with voteRenormalizeSql (no refetch).
// tasks/odw-vote-normalizer, 2026-12-03: "Voting Aye", "Yay", "Yeah", "Voting Nay", "AWAY",
// "Out" and "Temp Absent" were landing in "other". tasks/odw-rollcalls-audit, 2026-12-06: "Voting
// Yes" (175 rows) and "NAYES" (4) were too; six non-vote values are now listed so they stop
// reading as unknown. "Abstain, COI" (4) maps to abstain (chief's call).
//
// Keys are matched exactly after voteRawKey: ASCII letters lowercased, leading and trailing
// spaces dropped. The same rule is written in SQL (LOWER(TRIM(vote_raw, ' '))), and SQLite's
// LOWER only folds ASCII, which is why the JS side does the same and every key is ASCII (a test
// checks it). A value not in the registry still normalizes to "other" but reads as unknown, so
// the completeness check (ops query vote-raw-values, fixtures/vote-raw-values.json) reports it.
import type { AgendaVoteValue } from "./agenda-items.js";

/** CivicClerk minutes vote lists → our values; vote_raw holds the list name. */
export const CIVICCLERK_VOTE_LISTS: readonly (readonly [string, AgendaVoteValue])[] = [
  ["yesVotes", "yes"],
  ["noVotes", "no"],
  ["abstainVotes", "abstain"],
  ["absentVotes", "absent"],
  ["recusedVotes", "recused"],
];

/** Free-text vote values (Legistar VoteValueName and the like), by class. Lowercase ASCII. */
const VOTE_FORMS: Record<AgendaVoteValue, readonly string[]> = {
  yes: [
    "aye",
    "ayes",
    "yes",
    "yea",
    "yeas",
    "yay",
    "yeah",
    "for",
    "approve",
    "in favor",
    "voting aye",
    "voting yes",
  ],
  no: ["nay", "nays", "no", "noes", "against", "oppose", "opposed", "voting nay", "nayes"],
  // "Abstain, COI" (4 rows, 2026-12-06): an abstention for a conflict of interest; the chief
  // ruled it abstain (tasks/odw-rollcalls-audit).
  abstain: ["abstain", "abstained", "abstention", "abstaining", "abstain, coi"],
  absent: [
    "absent",
    "excused",
    "not present",
    "absent excused",
    "excused absence",
    "unexcused",
    "away",
    "out",
    "temp absent",
  ],
  recused: ["recuse", "recused", "recusal", "conflict"],
  // Known values that are not a yes/no/abstain/absent/recused vote: a member present who did
  // not vote ("No Vote", "Non Voting"), a chair marked by role, or how they attended. "Late"
  // says nothing about whether they voted on this item, so it is not read as absent.
  other: [
    "no vote",
    "non voting",
    "non-voting",
    "nonvoting",
    "present",
    "chair",
    "late",
    "remote",
    "by phone",
    // tasks/odw-rollcalls-audit, 2026-12-06: seen on the 2026 Legistar roll calls, none of them a
    // cast vote. "None" is a member listed with a blank-looking value.
    "none",
    "nonvoter",
    "not voting",
    "presided",
    "voteviaphone",
    "out of room",
  ],
};

/** The match key for a raw vote value; the SQL twin is LOWER(TRIM(vote_raw, ' ')). */
export function voteRawKey(raw: string): string {
  return raw.replace(/^ +| +$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Every known raw key → its class. CivicClerk list names are folded the same way. */
export const VOTE_RAW_CLASSES: ReadonlyMap<string, AgendaVoteValue> = (() => {
  const m = new Map<string, AgendaVoteValue>();
  const add = (key: string, vote: AgendaVoteValue) => {
    const prior = m.get(key);
    if (prior && prior !== vote) throw new Error(`vote value "${key}" is in two classes`);
    m.set(key, vote);
  };
  for (const [list, vote] of CIVICCLERK_VOTE_LISTS) add(voteRawKey(list), vote);
  for (const [vote, forms] of Object.entries(VOTE_FORMS) as [AgendaVoteValue, string[]][]) {
    for (const f of forms) add(voteRawKey(f), vote);
  }
  return m;
})();

/** A raw value's class, and whether the registry knows it (unknown values read as "other"). */
export function classifyVoteRaw(raw: string | null): { vote: AgendaVoteValue; known: boolean } {
  const vote = raw === null ? undefined : VOTE_RAW_CLASSES.get(voteRawKey(raw));
  return vote ? { vote, known: true } : { vote: "other", known: false };
}

/** A platform's vote value to ours. */
export function normalizeVote(raw: string | null): AgendaVoteValue {
  return classifyVoteRaw(raw).vote;
}

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** SQL expression: the registry's class for agenda_item_votes.vote_raw, NULL when unknown. */
export function voteClassSqlExpr(column = "vote_raw"): string {
  const whens = [...VOTE_RAW_CLASSES]
    .map(([key, vote]) => `WHEN ${sqlString(key)} THEN ${sqlString(vote)}`)
    .join(" ");
  return `(CASE LOWER(TRIM(${column}, ' ')) ${whens} END)`;
}

/**
 * The re-normalize, as SQL generated from the registry (run with the D1 tool; see
 * scripts/agenda-votes-renormalize.mjs):
 * - dryRun: rows grouped by current class → registry class, with counts (unknown = NULL).
 * - apply: one UPDATE that sets vote only where the registry knows vote_raw and the class
 *   differs. Rows with a NULL or unknown vote_raw are left as they are. Idempotent: a second run
 *   changes nothing, so it is safe to re-run after concurrent writers (the roll-call pass).
 * - unknown: distinct vote_raw values the registry does not know, with counts.
 */
export function voteRenormalizeSql(): { dryRun: string; apply: string; unknown: string } {
  const cls = voteClassSqlExpr("vote_raw");
  return {
    dryRun:
      `SELECT vote AS vote_before, ${cls} AS vote_after, COUNT(*) AS n ` +
      `FROM agenda_item_votes WHERE vote_raw IS NOT NULL ` +
      `GROUP BY vote_before, vote_after ORDER BY vote_before, vote_after`,
    apply:
      `UPDATE agenda_item_votes SET vote = ${cls} ` +
      `WHERE vote_raw IS NOT NULL AND ${cls} IS NOT NULL AND vote <> ${cls}`,
    unknown:
      `SELECT vote_raw, vote, COUNT(*) AS n FROM agenda_item_votes ` +
      `WHERE vote_raw IS NOT NULL AND ${cls} IS NULL GROUP BY vote_raw, vote ORDER BY n DESC`,
  };
}
