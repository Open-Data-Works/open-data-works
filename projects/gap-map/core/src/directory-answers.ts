/**
 * The directory's status per government and how its percentages are shown (Desk
 * rulings/directory-not-found v2, sections 1, 4 and 6; principal 2026-12-09).
 *
 *   website       an accepted candidate (government_websites.status = 'found')
 *   none          a source says the government has no website (status 'confirmed_none')
 *   not_found     the standard search ran in full and found no official site: a website_research
 *                 flow run with status 'not_found' in the last NOT_FOUND_REPEAT_DAYS, and neither
 *                 of the two above since (a dated finding, searched again after a year)
 *   not_searched  everything else: not yet answered by the standard search (it may have been
 *                 looked at before the standard search existed, or one publisher says none)
 *   dissolved     the government has been dissolved or merged since the Census (is_active = 0);
 *                 this comes first, whatever its website status (chief, 2026-12-09)
 *
 * The first three are *answered*; only `website` is *has a website*. Dissolved governments stay
 * on the base (the Goal 1 denominator) as their own count, neither answered nor open. The headline is always on
 * one base, every government in the table, with counts beside every percentage. Later layers
 * (meetings, budget, ...) are measured against governments with a website, with the
 * all-governments share beside it.
 *
 * The not_found rule is the one PR #403 (standard search) writes and its admin status reads; this
 * module is the single place the public site and the downloads take it from. #403 defines its own
 * NOT_FOUND_REPEAT_DAYS in standard-search.ts (exported from the package, so this one is not): once
 * both are on main, this module should import that one so the two cannot drift.
 * @module
 */
import { WEBSITE_STATUS_SQL } from "./website-absence.js";
import { WEBSITE_RESEARCH_FLOW } from "./website-research.js";

/** The download's status column and the headline's split, in display order. */
export const DIRECTORY_ANSWERS = [
  "website",
  "none",
  "not_found",
  "not_searched",
  "dissolved",
] as const;
export type DirectoryAnswer = (typeof DIRECTORY_ANSWERS)[number];

/** Answers that count as answered (ruling section 1). */
export const ANSWERED: readonly DirectoryAnswer[] = ["website", "none", "not_found"];

/** flow_runs.status of a standard search that found no official site. */
export const NOT_FOUND_STATUS = "not_found";

/** A not found is a dated finding: it counts for this many days, then is searched again. */
export const NOT_FOUND_REPEAT_DAYS = 365;

/** What each answer means, for readmes and the site. */
export const DIRECTORY_ANSWER_MEANINGS: Readonly<Record<DirectoryAnswer, string>> = {
  website: "an official website, accepted after verification",
  none: "a source says the government has no website (for example a state township association)",
  not_found:
    "the standard search ran in full and found no official site; a dated finding, searched again " +
    `${NOT_FOUND_REPEAT_DAYS} days after it was recorded`,
  not_searched: "not yet answered by the standard search",
  dissolved:
    "dissolved or merged into another government since the Census of Governments; kept on the " +
    "base, not answered",
};

/** Short labels for the headline, in DIRECTORY_ANSWERS order. */
export const DIRECTORY_ANSWER_LABELS: Readonly<Record<DirectoryAnswer, string>> = {
  website: "with a website",
  none: "none (source says so)",
  not_found: "not found after a standard search",
  not_searched: "not searched yet",
  dissolved: "dissolved or merged since the Census",
};

/** ISO time NOT_FOUND_REPEAT_DAYS before `now`: not_found runs after it still count. */
export function notFoundSince(now: Date): string {
  return new Date(now.getTime() - NOT_FOUND_REPEAT_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Joins `nf` to each government `g` with a counting not_found run (nf.subject_id set), the latest
 * one's flow run id (nf.run_id) and when it ran (nf.ran_at). Binds `?<param>` to notFoundSince.
 * Reads website_research runs only, through idx_flow_runs_subject's flow prefix.
 */
export function notFoundJoin(param: number): string {
  return `LEFT JOIN (SELECT subject_id, MAX(id) run_id, MAX(ran_at) ran_at FROM flow_runs
      WHERE flow = '${WEBSITE_RESEARCH_FLOW}' AND status = '${NOT_FOUND_STATUS}' AND ran_at > ?${param}
      GROUP BY subject_id) nf ON nf.subject_id = g.id`;
}

/**
 * The website statuses that answer on their own; the rest fall to not_found / not_searched. The
 * test checks this equals RESOLVED_STATUSES, so a new resolved status needs an answer here.
 */
export const ANSWERING_WEBSITE_STATUSES: Readonly<Record<string, DirectoryAnswer>> = {
  found: "website",
  confirmed_none: "none",
};

/** The answer as SQL, for rows of `governments g` + WEBSITE_JOIN (w) + notFoundJoin (nf). */
export const DIRECTORY_ANSWER_SQL = `CASE WHEN g.is_active = 0 THEN 'dissolved'
    ELSE CASE ${WEBSITE_STATUS_SQL}
    WHEN 'found' THEN 'website' WHEN 'confirmed_none' THEN 'none'
    ELSE CASE WHEN nf.subject_id IS NOT NULL THEN 'not_found' ELSE 'not_searched' END END END`;

/**
 * The same rule in code: whether the government is active (governments.is_active = 1), its
 * website status as stored, and whether a counting not_found run exists.
 */
export function directoryAnswer(
  active: boolean,
  websiteStatus: string,
  hasNotFound: boolean,
): DirectoryAnswer {
  if (!active) return "dissolved";
  return ANSWERING_WEBSITE_STATUSES[websiteStatus] ?? (hasNotFound ? "not_found" : "not_searched");
}

/** Governments (and their summed population) per answer, on one base. */
export interface AnswerCounts {
  governments: Record<DirectoryAnswer, number>;
  population: Record<DirectoryAnswer, number>;
}

const zeroes = () =>
  Object.fromEntries(DIRECTORY_ANSWERS.map((a) => [a, 0])) as Record<DirectoryAnswer, number>;

export const emptyAnswerCounts = (): AnswerCounts => ({
  governments: zeroes(),
  population: zeroes(),
});

/** SELECT columns counting each answer over g/w/nf rows: gov_<answer> and pop_<answer>. */
export const ANSWER_COUNT_COLUMNS = DIRECTORY_ANSWERS.map(
  (a) => `SUM(${DIRECTORY_ANSWER_SQL} = '${a}') gov_${a},
    COALESCE(SUM(CASE WHEN ${DIRECTORY_ANSWER_SQL} = '${a}' THEN g.population END), 0) pop_${a}`,
).join(",\n  ");

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0) || 0);

/** AnswerCounts from a row of ANSWER_COUNT_COLUMNS (missing columns read as 0). */
export function answerCountsOf(row: Record<string, unknown> | null | undefined): AnswerCounts {
  const out = emptyAnswerCounts();
  for (const a of DIRECTORY_ANSWERS) {
    out.governments[a] = num(row?.[`gov_${a}`]);
    out.population[a] = num(row?.[`pop_${a}`]);
  }
  return out;
}

export interface AnswerSplit {
  /** The base: every government counted. */
  base: number;
  answered: number;
  counts: Record<DirectoryAnswer, number>;
  /** Percent of the base, one decimal; null when the base is 0. */
  pct: Record<DirectoryAnswer | "answered", number | null>;
}

const pct1 = (k: number, n: number): number | null =>
  n > 0 ? Math.round((1000 * k) / n) / 10 : null;

/** The split of one measure (governments or population) over its base. */
export function answerSplit(counts: Record<DirectoryAnswer, number>): AnswerSplit {
  const base = DIRECTORY_ANSWERS.reduce((s, a) => s + counts[a], 0);
  const answered = ANSWERED.reduce((s, a) => s + counts[a], 0);
  return {
    base,
    answered,
    counts: { ...counts },
    pct: {
      answered: pct1(answered, base),
      ...(Object.fromEntries(DIRECTORY_ANSWERS.map((a) => [a, pct1(counts[a], base)])) as Record<
        DirectoryAnswer,
        number | null
      >),
    },
  };
}

const fmt = (n: number) => n.toLocaleString("en-US");
const showPct = (p: number | null) => (p === null ? "n/a" : `${p.toFixed(1)}%`);

/**
 * The ruling's headline, counts beside every percentage: "Answered 76.2% (29,415 of 38,736): with
 * a website 65.3% (25,279), none (source says so) 10.7% (4,136), not found after a standard
 * search 0.2% (60)." `unit` names what is counted ("governments", or "people" for population).
 */
export function headlineText(split: AnswerSplit, unit = "governments"): string {
  const part = (a: DirectoryAnswer) =>
    `${DIRECTORY_ANSWER_LABELS[a]} ${showPct(split.pct[a])} (${fmt(split.counts[a])})`;
  return (
    `Answered ${showPct(split.pct.answered)} (${fmt(split.answered)} of ${fmt(split.base)} ${unit}): ` +
    `${part("website")}, ${part("none")}, ${part("not_found")}. ` +
    `${DIRECTORY_ANSWER_LABELS.dissolved[0]!.toUpperCase()}${DIRECTORY_ANSWER_LABELS.dissolved.slice(1)}: ` +
    `${showPct(split.pct.dissolved)} (${fmt(split.counts.dissolved)}).`
  );
}

/**
 * A later layer against its own base, with the all-governments share beside it: "Meetings found
 * for 18,000 of the 30,000 governments with a website (60.0%); 46.5% of all 38,736 governments."
 * `found` must count only governments with a website.
 */
export function laterLayerText(
  layer: string,
  found: number,
  withWebsite: number,
  allGovernments: number,
): string {
  return (
    `${layer} for ${fmt(found)} of the ${fmt(withWebsite)} governments with a website ` +
    `(${showPct(pct1(found, withWebsite))}); ${showPct(pct1(found, allGovernments))} of all ` +
    `${fmt(allGovernments)} governments.`
  );
}
