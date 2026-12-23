// The data-wonder index (task odw-data-wonder-index, principal 2026-12-05: the v2 fact videos
// still read as repeats). A repeatable, model-free measure of how interesting and how diverse the
// facts in our data are, re-measured over time. No LLM judgment anywhere in the score.
//
//   FACT FAMILY  (source table, field, comparison shape). Each per-resident measure is one family
//                whatever the place; every odd agenda item is one family (text_oddity).
//   RARITY       a mechanical probability per fact (WONDER_RULES.rarityMax = 1 in 1,000 qualifies):
//                - outlier / change over time: robust z of ln(value) against peers in the same
//                  state and size band (median and 1.4826 x MAD), read as a two-sided normal tail
//                  (far above and far below both count, so each side gets half of 1 in 1,000);
//                - pair contrast: the most distant pair in a peer group, z_hi - z_lo over N(0, 2),
//                  times the n(n-1)/2 pairs searched (Bonferroni; the normal tail bounded by the
//                  Mills ratio), so a big group does not qualify just by being big;
//                - rank: rank / peers (first of 1,500 = 1/1,500);
//                - unique occurrence: governments with it / governments read;
//                - text oddity: agenda items with the term / items read;
//                - vote split: roll calls with that exact tally / roll calls of the same size.
//   INDEX        exp(Shannon entropy) of family shares among qualifying facts: the effective
//                number of distinct families. Reported with family counts and a second number,
//                qualifying facts per 100k rows of the measured tables.
//
// D1 is reached from an agent session only through a read-only query tool and the measured
// tables hold about 1.7M rows, so each family's statement scores rarity inside D1 and returns one
// small row (facts, rows scored, the most extreme example). The pure reference scorers below are
// the definition; core/src/__tests__/data-wonder.test.ts runs the statements on real SQLite and
// holds them to the reference.
import {
  ODD_AGENDA_TERMS,
  REPORTED_EMPLOYMENT_FLAGS,
  latestSnapshotSql,
  type FactKind,
} from "./fact-finder.js";

export const WONDER_SHAPES = [
  "per_resident_outlier", // one place far from same-size places in its state
  "rank", // first (or near first) among its peers
  "pair_contrast", // this town vs that town of the same size and state
  "unique_occurrence", // only N governments have it
  "text_oddity", // an odd agenda item
  "vote_split", // a roll call with a rare tally
  "change_over_time", // a change between two survey years far from its peers'
] as const;
export type WonderShape = (typeof WONDER_SHAPES)[number];

export const WONDER_RULES = {
  /** A fact qualifies when its rarity is below this: rarer than 1 in 1,000. */
  rarityMax: 0.001,
  /** A peer group (state x size band, or roll calls of one size) needs this many members. */
  minPeers: 20,
  /** Per-resident measures skip places below this (tiny denominators); water: people served. */
  minPopulation: 1_000,
  /** Size bands above minPopulation: [1k, 2.5k), [2.5k, 10k), [10k, 50k), [50k, 250k), 250k+. */
  sizeBandEdges: [2_500, 10_000, 50_000, 250_000],
  /** MAD to standard deviation for a normal distribution. */
  madScale: 1.4826,
  /** EPA lead 90th values above this are unit errors (fact-video hand checks: Dayton 0.47). */
  leadMaxMgL: 0.1,
  /** The water state-share ranking reads states with at least this many systems. */
  waterStateMinSystems: 200,
} as const;

// ---------------------------------------------------------------- statistics (pure)

/** erfc(x), Numerical Recipes' Chebyshev fit: fractional error below 1.2e-7 everywhere. */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/** P(Z > z) for a standard normal Z. */
export function normalTail(z: number): number {
  return 0.5 * erfc(z / Math.SQRT2);
}

/** The z with normalTail(z) = p, for 0 < p < 0.5 (bisection; 1e-10 is far below any use here). */
export function normalQuantileUpper(p: number): number {
  if (!(p > 0 && p < 0.5)) throw new RangeError(`p must be in (0, 0.5), got ${p}`);
  let lo = 0;
  let hi = 40;
  while (hi - lo > 1e-10) {
    const mid = (lo + hi) / 2;
    if (normalTail(mid) > p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * |z| above this qualifies an outlier: two-sided, 2 x normalTail(Z_QUALIFY) = rarityMax (3.2905
 * for 1 in 1,000).
 */
export const Z_QUALIFY = normalQuantileUpper(WONDER_RULES.rarityMax / 2);

/** ln of sqrt(2 pi). */
const LN_SQRT_2PI = 0.5 * Math.log(2 * Math.PI);

/**
 * ln P(Z > x) bounded above by the Mills ratio, phi(x) / x (x > 0): within 10% of the exact tail
 * for x >= 3, and never below it, so a fact it qualifies is at least that rare. One formula the
 * statements can compute with ln() alone.
 */
export function logTailBound(x: number): number {
  return -(x * x) / 2 - Math.log(x) - LN_SQRT_2PI;
}

/**
 * ln of a pair contrast's rarity: the tail of z_hi - z_lo over N(0, 2), times the n(n-1)/2 pairs
 * of the group it was the most distant of. Infinity when the pair does not differ.
 */
export function contrastLogRarity(spread: number, peers: number): number {
  if (!(spread > 0) || peers < 2) return Infinity;
  return logTailBound(spread / Math.SQRT2) + Math.log((peers * (peers - 1)) / 2);
}

/** Median as the statements compute it: the mean of the middle two when the count is even. */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError("median of nothing");
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return (s[Math.floor((n + 1) / 2) - 1]! + s[Math.floor((n + 2) / 2) - 1]!) / 2;
}

/** Size band index of a population (null below minPopulation). */
export function sizeBand(population: number): number | null {
  if (!(population >= WONDER_RULES.minPopulation)) return null;
  const i = WONDER_RULES.sizeBandEdges.findIndex((edge) => population < edge);
  return i === -1 ? WONDER_RULES.sizeBandEdges.length : i;
}

/** One measured value of one place: its peer group is (state, sizeBand(size)). */
export interface WonderObservation {
  id: string;
  state: string;
  size: number;
  value: number;
}
export interface ScoredObservation extends WonderObservation {
  band: number;
  z: number;
  rarity: number;
}

/**
 * Robust z of ln(value) within each peer group (state x size band). Skips values <= 0 (no log;
 * a zero is not an outlier on a ratio scale), places below minPopulation, groups with fewer than
 * minPeers members and groups whose MAD is 0.
 */
export function scoreOutliers(obs: readonly WonderObservation[]): ScoredObservation[] {
  const groups = new Map<string, { o: WonderObservation; band: number; l: number }[]>();
  for (const o of obs) {
    const band = sizeBand(o.size);
    if (band === null || !(o.value > 0)) continue;
    const key = `${o.state}|${band}`;
    const g = groups.get(key) ?? [];
    g.push({ o, band, l: Math.log(o.value) });
    groups.set(key, g);
  }
  const out: ScoredObservation[] = [];
  for (const g of groups.values()) {
    if (g.length < WONDER_RULES.minPeers) continue;
    const m = median(g.map((x) => x.l));
    const mad = median(g.map((x) => Math.abs(x.l - m)));
    if (!(mad > 0)) continue;
    for (const x of g) {
      const z = (x.l - m) / (WONDER_RULES.madScale * mad);
      out.push({ ...x.o, band: x.band, z, rarity: 2 * normalTail(Math.abs(z)) });
    }
  }
  return out;
}

/** Outlier (and change-over-time) facts: one per observation rarer than rarityMax. */
export function outlierFacts(obs: readonly WonderObservation[]): ScoredObservation[] {
  return scoreOutliers(obs).filter((s) => Math.abs(s.z) > Z_QUALIFY);
}

/**
 * Pair-contrast facts: per peer group, its most distant pair (highest z vs lowest z); rarity is
 * exp(contrastLogRarity(spread, peers)). One per group.
 */
export function contrastFacts(
  obs: readonly WonderObservation[],
): { state: string; band: number; hi: string; lo: string; spread: number; rarity: number }[] {
  const byGroup = new Map<string, ScoredObservation[]>();
  for (const s of scoreOutliers(obs)) {
    const key = `${s.state}|${s.band}`;
    byGroup.set(key, [...(byGroup.get(key) ?? []), s]);
  }
  const out = [];
  for (const g of byGroup.values()) {
    const hi = g.reduce((a, b) => (b.z > a.z ? b : a));
    const lo = g.reduce((a, b) => (b.z < a.z ? b : a));
    const spread = hi.z - lo.z;
    const logRarity = contrastLogRarity(spread, g.length);
    if (logRarity < Math.log(WONDER_RULES.rarityMax)) {
      out.push({
        state: hi.state,
        band: hi.band,
        hi: hi.id,
        lo: lo.id,
        spread,
        rarity: Math.min(1, Math.exp(logRarity)),
      });
    }
  }
  return out;
}

/** Rank facts: rank / peers within the group (highest value first) below rarityMax. */
export function rankFacts(
  obs: readonly { id: string; group: string; value: number }[],
): { id: string; group: string; rank: number; peers: number; rarity: number }[] {
  const byGroup = new Map<string, { id: string; value: number }[]>();
  for (const o of obs) byGroup.set(o.group, [...(byGroup.get(o.group) ?? []), o]);
  const out = [];
  for (const [group, g] of byGroup) {
    const sorted = [...g].sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1));
    for (let i = 0; i < sorted.length; i++) {
      const rarity = (i + 1) / sorted.length;
      if (rarity < WONDER_RULES.rarityMax) {
        out.push({ id: sorted[i]!.id, group, rank: i + 1, peers: sorted.length, rarity });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- families

export interface WonderFamily {
  id: string;
  table: string;
  field: string;
  shape: WonderShape;
  /** What a fact of this family says, in words. */
  label: string;
}

/** Keeps each id's literal type, so FACT_KIND_FAMILY and WONDER_QUERIES are checked by tsc. */
const family = <T extends string, F extends string, S extends WonderShape>(
  table: T,
  field: F,
  shape: S,
  label: string,
) => ({
  id: `${table}:${field}:${shape}` as const,
  table,
  field,
  shape,
  label,
});

/**
 * The families our data supports today. Adding one is a data change, so the index moves only when
 * the data does: add a family here only with a new table or a new field a fact could state.
 */
export const WONDER_FAMILIES = [
  family(
    "src_census_finance",
    "long_term_debt_outstanding",
    "per_resident_outlier",
    "Debt per resident far from same-size places in the state",
  ),
  family(
    "src_census_finance",
    "property_tax",
    "per_resident_outlier",
    "Property tax per resident far from same-size places in the state",
  ),
  family(
    "src_census_finance",
    "total_expenditure",
    "per_resident_outlier",
    "Spending per resident far from same-size places in the state",
  ),
  family(
    "src_census_finance",
    "long_term_debt_outstanding",
    "rank",
    "Most debt per resident in the state",
  ),
  family(
    "src_census_finance",
    "long_term_debt_outstanding",
    "pair_contrast",
    "Two same-size towns, far apart on debt per resident",
  ),
  family(
    "src_census_finance",
    "long_term_debt_outstanding",
    "change_over_time",
    "Debt change between survey years, far from peers",
  ),
  family(
    "src_census_finance",
    "property_tax",
    "change_over_time",
    "Property tax change between survey years, far from peers",
  ),
  family(
    "src_census_employment",
    "ft_employees",
    "per_resident_outlier",
    "Full-time staff per resident far from same-size places",
  ),
  family(
    "src_census_employment",
    "ft_payroll",
    "per_resident_outlier",
    "Payroll per resident far from same-size places",
  ),
  family("src_census_employment", "ft_employees", "rank", "Most staff per resident in the state"),
  family(
    "src_census_employment",
    "ft_employees",
    "pair_contrast",
    "Two same-size towns, far apart on staff per resident",
  ),
  family(
    "src_census_bps",
    "units",
    "per_resident_outlier",
    "Homes permitted per resident far from same-size places",
  ),
  family("src_census_bps", "units", "rank", "Most homes permitted in the state"),
  family(
    "src_epa_water_systems",
    "health_violations_5y",
    "per_resident_outlier",
    "Water health violations far from same-size systems (systems with any)",
  ),
  family(
    "src_epa_water_systems",
    "health_violations_5y",
    "rank",
    "State share of systems with a health violation",
  ),
  family(
    "src_epa_water_systems",
    "lead_90th_mg_l",
    "per_resident_outlier",
    "Lead level far from same-size systems",
  ),
  family("src_epa_water_systems", "lead_90th_mg_l", "rank", "Highest lead level in the state"),
  family(
    "src_opioid_state_payments",
    "total_paid_cents",
    "rank",
    "Opioid settlement money paid, by state",
  ),
  family("agenda_items", "title", "text_oddity", "An odd agenda item"),
  family("agenda_items", "title", "unique_occurrence", "Only N governments put it on an agenda"),
  family("agenda_item_votes", "vote", "vote_split", "A roll call with a rare tally"),
] as const satisfies readonly WonderFamily[];
export type WonderFamilyId = (typeof WONDER_FAMILIES)[number]["id"];

export function wonderFamily(id: string): WonderFamily | undefined {
  return WONDER_FAMILIES.find((f) => f.id === id);
}

/**
 * The family of each fact kind, for the fact-video novelty rule ("never the same family twice in
 * 7 days"). The three odd-agenda kinds are one family, as the two roll-call kinds and the two
 * opioid kinds are.
 */
export const FACT_KIND_FAMILY: Record<FactKind, WonderFamilyId> = {
  finance_debt_per_resident: "src_census_finance:long_term_debt_outstanding:rank",
  employment_per_resident: "src_census_employment:ft_employees:rank",
  permits_most_homes: "src_census_bps:units:rank",
  water_health_violation_share: "src_epa_water_systems:health_violations_5y:rank",
  // The highest lead levels nationally: a ranking of lead_90th_mg_l (judgment call; the kind
  // lists systems above the action level, highest first).
  water_lead_above_action_level: "src_epa_water_systems:lead_90th_mg_l:rank",
  // The national total and the state ranking state one measure; one family so they never run
  // in the same week (judgment call: the total has no comparison shape of its own).
  opioid_paid_national: "src_opioid_state_payments:total_paid_cents:rank",
  opioid_paid_state: "src_opioid_state_payments:total_paid_cents:rank",
  // "N governments put pickleball on an agenda": a count of governments with a term, the
  // unique-occurrence comparison, not an odd item (its terms are AGENDA_KEYWORDS, not odd ones).
  agenda_keyword: "agenda_items:title:unique_occurrence",
  agenda_odd_item: "agenda_items:title:text_oddity",
  agenda_recurring_item: "agenda_items:title:text_oddity",
  agenda_only_one: "agenda_items:title:unique_occurrence",
  agenda_close_vote: "agenda_item_votes:vote:vote_split",
  agenda_unanimous_vote: "agenda_item_votes:vote:vote_split",
  small_town_debt_per_resident:
    "src_census_finance:long_term_debt_outstanding:per_resident_outlier",
  small_town_employees_per_resident: "src_census_employment:ft_employees:per_resident_outlier",
  town_vs_town_debt: "src_census_finance:long_term_debt_outstanding:pair_contrast",
  town_vs_town_employees: "src_census_employment:ft_employees:pair_contrast",
  water_small_town_violations: "src_epa_water_systems:health_violations_5y:per_resident_outlier",
};

// ---------------------------------------------------------------- statements (read-only)

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toPrecision(17));

const bandSql = (col: string) =>
  `CASE ${WONDER_RULES.sizeBandEdges.map((edge, i) => `WHEN ${col} < ${edge} THEN ${i}`).join(" ")} ELSE ${WONDER_RULES.sizeBandEdges.length} END`;

/**
 * Robust z per peer group, as scoreOutliers. `obs` yields id, name, state, size, v. Defines the
 * CTEs obs and z (id, name, state, band, z).
 */
function zCtes(obs: string): string {
  const mid = "rn IN ((n + 1) / 2, (n + 2) / 2)";
  return `obs AS (${obs}),
x AS (SELECT id, name, state, ${bandSql("size")} AS band, ln(v) AS l FROM obs
      WHERE v > 0 AND size >= ${WONDER_RULES.minPopulation}),
r AS (SELECT x.*, ROW_NUMBER() OVER (PARTITION BY state, band ORDER BY l) AS rn,
        COUNT(*) OVER (PARTITION BY state, band) AS n FROM x),
med AS (SELECT state, band, n, AVG(l) AS m FROM r WHERE ${mid} GROUP BY state, band, n),
dev AS (SELECT r.id, r.name, r.state, r.band, med.n, r.l - med.m AS s, abs(r.l - med.m) AS d
        FROM r JOIN med ON med.state = r.state AND med.band = r.band
        WHERE med.n >= ${WONDER_RULES.minPeers}),
dr AS (SELECT state, band, n, d, ROW_NUMBER() OVER (PARTITION BY state, band ORDER BY d) AS rn
       FROM dev),
mad AS (SELECT state, band, AVG(d) AS mad FROM dr WHERE ${mid} GROUP BY state, band),
z AS (SELECT dev.id, dev.name, dev.state, dev.band, dev.s / (${WONDER_RULES.madScale} * mad.mad) AS z
      FROM dev JOIN mad ON mad.state = dev.state AND mad.band = dev.band WHERE mad.mad > 0)`;
}

/** The columns every WONDER_QUERIES statement returns (one row): WonderResult. */
export const WONDER_RESULT_COLUMNS = [
  "family",
  "rows",
  "peer_groups",
  "facts",
  "ex_name",
  "ex_state",
  "ex_z",
  "ex_share",
] as const;

function outlierSql(id: WonderFamilyId, obs: string): string {
  return `WITH ${zCtes(obs)}
SELECT ${sqlString(id)} AS family, (SELECT COUNT(*) FROM obs) AS rows,
  (SELECT COUNT(DISTINCT state || '|' || band) FROM z) AS peer_groups,
  (SELECT COUNT(*) FROM z WHERE abs(z) > ${num(Z_QUALIFY)}) AS facts,
  e.name AS ex_name, e.state AS ex_state, e.z AS ex_z, NULL AS ex_share
FROM (SELECT 1) AS one LEFT JOIN (SELECT * FROM z ORDER BY abs(z) DESC, id LIMIT 1) AS e ON 1`;
}

function contrastSql(id: WonderFamilyId, obs: string): string {
  return `WITH ${zCtes(obs)},
t AS (SELECT state, band, COUNT(*) AS n, (MAX(z) - MIN(z)) / sqrt(2) AS t FROM z
      GROUP BY state, band),
g AS (SELECT state, band, CASE WHEN t > 0 THEN
        -(t * t) / 2 - ln(t) - ${num(LN_SQRT_2PI)} + ln(n * (n - 1) / 2.0) END AS lr FROM t),
best AS (SELECT * FROM g WHERE lr IS NOT NULL ORDER BY lr, state, band LIMIT 1)
SELECT ${sqlString(id)} AS family, (SELECT COUNT(*) FROM obs) AS rows,
  (SELECT COUNT(*) FROM g) AS peer_groups,
  (SELECT COUNT(*) FROM g WHERE lr < ${num(Math.log(WONDER_RULES.rarityMax))}) AS facts,
  (SELECT name FROM z WHERE z.state = best.state AND z.band = best.band ORDER BY z DESC, id LIMIT 1)
    || ' vs ' ||
  (SELECT name FROM z WHERE z.state = best.state AND z.band = best.band ORDER BY z ASC, id LIMIT 1)
    AS ex_name, best.state AS ex_state, NULL AS ex_z, min(1.0, exp(best.lr)) AS ex_share
FROM (SELECT 1) AS one LEFT JOIN best ON 1`;
}

/** `obs` yields id, name, grp (the peer group: a state, or 'US' for a national ranking), v. */
function rankSql(id: WonderFamilyId, obs: string): string {
  return `WITH obs AS (${obs}),
r AS (SELECT obs.*, ROW_NUMBER() OVER (PARTITION BY grp ORDER BY v DESC, id) * 1.0
        / COUNT(*) OVER (PARTITION BY grp) AS p FROM obs WHERE v IS NOT NULL)
SELECT ${sqlString(id)} AS family, (SELECT COUNT(*) FROM obs) AS rows,
  (SELECT COUNT(DISTINCT grp) FROM r) AS peer_groups,
  (SELECT COUNT(*) FROM r WHERE p < ${num(WONDER_RULES.rarityMax)}) AS facts,
  e.name AS ex_name, e.grp AS ex_state, NULL AS ex_z, e.p AS ex_share
FROM (SELECT 1) AS one LEFT JOIN (SELECT * FROM r ORDER BY p, id LIMIT 1) AS e ON 1`;
}

const REPORTED_FINANCE = "f.imputed = 0 AND f.reported_item_count > 0";
/** Finished loads only (row_count is set when a resumable load completes), as latestSnapshotSql. */
const FINISHED = "(SELECT id FROM source_snapshots WHERE row_count IS NOT NULL)";

/** Each government's newest reported finance row (the 2024 sample where it has one, else 2022). */
const financeObs = (field: string) => `SELECT id, name, state, size, v FROM (
  SELECT g.id, g.name, g.state, g.population AS size, f.${field} * 1.0 / g.population AS v,
    ROW_NUMBER() OVER (PARTITION BY f.government_id
                       ORDER BY f.data_year DESC, f.snapshot_id DESC) AS k
  FROM src_census_finance f JOIN governments g ON g.id = f.government_id
  WHERE ${REPORTED_FINANCE} AND f.${field} IS NOT NULL AND g.population > 0
    AND f.snapshot_id IN ${FINISHED})
WHERE k = 1`;

/**
 * The newest survey year over the one before it, both reported, for each government: one row per
 * government and year (the newest snapshot holding it), so a re-load never doubles a pair.
 */
const financeChangeObs = (field: string) => {
  const years = `SELECT DISTINCT data_year FROM src_census_finance WHERE snapshot_id IN ${FINISHED}`;
  const yearRow = (year: string) => `(SELECT f.government_id, f.${field} AS v,
      ROW_NUMBER() OVER (PARTITION BY f.government_id ORDER BY f.snapshot_id DESC) AS k
    FROM src_census_finance f
    WHERE f.data_year = ${year} AND ${REPORTED_FINANCE} AND f.snapshot_id IN ${FINISHED})`;
  return `SELECT g.id, g.name, g.state, g.population AS size, n.v * 1.0 / o.v AS v
FROM ${yearRow(`(SELECT MAX(data_year) FROM (${years}))`)} AS n
  JOIN ${yearRow(`(SELECT MAX(data_year) FROM (${years}) WHERE data_year < (SELECT MAX(data_year) FROM (${years})))`)} AS o
    ON o.government_id = n.government_id AND o.k = 1
  JOIN governments g ON g.id = n.government_id
WHERE n.k = 1 AND n.v > 0 AND o.v > 0`;
};

/** Reported (not imputed) values only, by the field's own flag (ft_payroll has ft_payroll_flag). */
const employmentObs = (
  field: "ft_employees" | "ft_payroll",
) => `SELECT g.id, g.name, g.state, g.population AS size,
  SUM(e.${field}) * 1.0 / g.population AS v
FROM src_census_employment e JOIN governments g ON g.id = e.government_id
WHERE e.snapshot_id = ${latestSnapshotSql("src_census_employment")} AND e.function_code = '000'
  AND e.${field}_flag IN (${REPORTED_EMPLOYMENT_FLAGS}) AND g.population > 0
GROUP BY g.id`;

/** One copy of each permits file: the newest finished snapshot per source URL. */
const PERMITS_SNAPSHOTS = `(SELECT MAX(id) FROM source_snapshots
  WHERE source = 'census_bps' AND row_count IS NOT NULL GROUP BY source_url)`;
/** Homes permitted in the newest full year, as the permits fact kind reads them. */
const permitsObs = `SELECT g.id, g.name, g.state, g.population AS size,
  SUM(b.units_1 + b.units_2 + b.units_3_4 + b.units_5p) AS units
FROM src_census_bps b JOIN governments g ON g.id = b.government_id
WHERE b.snapshot_id IN ${PERMITS_SNAPSHOTS}
  AND b.period = (SELECT MAX(period) FROM src_census_bps WHERE length(period) = 4)
  AND b.geo_level = 'place' AND b.join_on IN ('place', 'mcd')
GROUP BY g.id HAVING MIN(b.months_reported) = 12`;

const WATER_LATEST = latestSnapshotSql("src_epa_water_systems");
/** Systems a government owns or is matched to; peers by people served. */
const waterObs = (valueSql: string, where = "1") => `SELECT w.pwsid AS id, w.name, w.state,
  w.population_served AS size, ${valueSql} AS v
FROM src_epa_water_systems w
WHERE w.snapshot_id = ${WATER_LATEST} AND w.government_id IS NOT NULL AND ${where}`;
const LEAD_VALID = `w.lead_90th_mg_l > 0 AND w.lead_90th_mg_l <= ${WONDER_RULES.leadMaxMgL}`;

/** Odd agenda terms as (key, LIKE pattern) rows: the fact finder's list, one shared LIKE pass. */
const ODD_TERM_PATTERNS = ODD_AGENDA_TERMS.flatMap((t) =>
  t.needles.map((n) => ({ key: t.key, pattern: `%${n.replace(/[\\%_]/g, (c) => `\\${c}`)}%` })),
);
const agendaTermCtes = `live AS (SELECT a.id, a.government_id, a.title FROM agenda_items a
  JOIN meetings m ON m.id = a.meeting_id WHERE a.superseded_at IS NULL AND a.platform <> 'agendacenter'
    AND m.cancelled = 0),
tot AS (SELECT COUNT(*) AS items, COUNT(DISTINCT government_id) AS govs FROM live),
hits AS MATERIALIZED (SELECT id, government_id, title FROM live
  WHERE ${[...new Set(ODD_TERM_PATTERNS.map((p) => p.pattern))].map((p) => `title LIKE ${sqlString(p)} ESCAPE '\\'`).join("\n    OR ")}),
terms(key, pattern) AS (VALUES ${ODD_TERM_PATTERNS.map((p) => `(${sqlString(p.key)}, ${sqlString(p.pattern)})`).join(", ")}),
th AS (SELECT DISTINCT terms.key, hits.id, hits.government_id FROM hits
  JOIN terms ON hits.title LIKE terms.pattern ESCAPE '\\'),
tk AS (SELECT key, COUNT(*) AS items, COUNT(DISTINCT government_id) AS govs FROM th GROUP BY key)`;

const TEXT_ODDITY_SQL = `WITH ${agendaTermCtes}
SELECT 'agenda_items:title:text_oddity' AS family, tot.items AS rows,
  (SELECT COUNT(*) FROM tk) AS peer_groups,
  (SELECT COUNT(DISTINCT th.key || '|' || th.government_id) FROM th JOIN tk ON tk.key = th.key
   WHERE tk.items * 1.0 / tot.items < ${num(WONDER_RULES.rarityMax)}) AS facts,
  e.key AS ex_name, NULL AS ex_state, NULL AS ex_z, e.items * 1.0 / tot.items AS ex_share
FROM tot LEFT JOIN (SELECT * FROM tk ORDER BY items, key LIMIT 1) AS e ON 1`;

const UNIQUE_OCCURRENCE_SQL = `WITH ${agendaTermCtes}
SELECT 'agenda_items:title:unique_occurrence' AS family, tot.items AS rows,
  (SELECT COUNT(*) FROM tk) AS peer_groups,
  (SELECT COUNT(*) FROM tk WHERE tk.govs * 1.0 / tot.govs < ${num(WONDER_RULES.rarityMax)}) AS facts,
  e.key AS ex_name, NULL AS ex_state, NULL AS ex_z, e.govs * 1.0 / tot.govs AS ex_share
FROM tot LEFT JOIN (SELECT * FROM tk ORDER BY govs, key LIMIT 1) AS e ON 1`;

/**
 * Each item's first roll call (motion 0), misattributed Legistar votes skipped. On CivicClerk that
 * can be a vote on an amendment: this counts how unusual splits are and never tells one as the vote
 * on an item, which is the fact finder's work (ownVoteSql).
 */
const VOTE_SPLIT_SQL = `WITH rc AS (SELECT v.agenda_item_id AS id, a.government_id,
    SUM(v.vote = 'yes') AS yes, SUM(v.vote = 'no') AS no
  FROM agenda_item_votes v JOIN agenda_items a ON a.id = v.agenda_item_id
  WHERE v.motion_seq = 0 AND (v.attribution IS NULL OR v.attribution = 'direct')
    AND a.superseded_at IS NULL
  GROUP BY v.agenda_item_id HAVING SUM(v.vote IN ('yes', 'no')) > 0),
sz AS (SELECT yes + no AS voters, COUNT(*) AS n FROM rc GROUP BY yes + no),
pat AS (SELECT yes, no, COUNT(*) AS k FROM rc GROUP BY yes, no),
sp AS (SELECT pat.yes, pat.no, pat.k * 1.0 / sz.n AS share FROM pat
  JOIN sz ON sz.voters = pat.yes + pat.no WHERE sz.n >= ${WONDER_RULES.minPeers})
SELECT 'agenda_item_votes:vote:vote_split' AS family, (SELECT COUNT(*) FROM rc) AS rows,
  (SELECT COUNT(*) FROM sz WHERE n >= ${WONDER_RULES.minPeers}) AS peer_groups,
  (SELECT COUNT(DISTINCT rc.government_id || '|' || rc.yes || '|' || rc.no)
   FROM rc JOIN sp ON sp.yes = rc.yes AND sp.no = rc.no
   WHERE sp.share < ${num(WONDER_RULES.rarityMax)}) AS facts,
  e.yes || ' to ' || e.no AS ex_name, NULL AS ex_state, NULL AS ex_z, e.share AS ex_share
FROM (SELECT 1) AS one LEFT JOIN (SELECT * FROM sp ORDER BY share, yes DESC LIMIT 1) AS e ON 1`;

/** One read-only statement per family; each returns one row of RESULT_COLUMNS. */
export const WONDER_QUERIES: Record<WonderFamilyId, string> = {
  "src_census_finance:long_term_debt_outstanding:per_resident_outlier": outlierSql(
    "src_census_finance:long_term_debt_outstanding:per_resident_outlier",
    financeObs("long_term_debt_outstanding"),
  ),
  "src_census_finance:property_tax:per_resident_outlier": outlierSql(
    "src_census_finance:property_tax:per_resident_outlier",
    financeObs("property_tax"),
  ),
  "src_census_finance:total_expenditure:per_resident_outlier": outlierSql(
    "src_census_finance:total_expenditure:per_resident_outlier",
    financeObs("total_expenditure"),
  ),
  "src_census_finance:long_term_debt_outstanding:rank": rankSql(
    "src_census_finance:long_term_debt_outstanding:rank",
    `SELECT id, name, state AS grp, v FROM (${financeObs("long_term_debt_outstanding")})
     WHERE size >= ${WONDER_RULES.minPopulation}`,
  ),
  "src_census_finance:long_term_debt_outstanding:pair_contrast": contrastSql(
    "src_census_finance:long_term_debt_outstanding:pair_contrast",
    financeObs("long_term_debt_outstanding"),
  ),
  "src_census_finance:long_term_debt_outstanding:change_over_time": outlierSql(
    "src_census_finance:long_term_debt_outstanding:change_over_time",
    financeChangeObs("long_term_debt_outstanding"),
  ),
  "src_census_finance:property_tax:change_over_time": outlierSql(
    "src_census_finance:property_tax:change_over_time",
    financeChangeObs("property_tax"),
  ),
  "src_census_employment:ft_employees:per_resident_outlier": outlierSql(
    "src_census_employment:ft_employees:per_resident_outlier",
    employmentObs("ft_employees"),
  ),
  "src_census_employment:ft_payroll:per_resident_outlier": outlierSql(
    "src_census_employment:ft_payroll:per_resident_outlier",
    employmentObs("ft_payroll"),
  ),
  "src_census_employment:ft_employees:rank": rankSql(
    "src_census_employment:ft_employees:rank",
    `SELECT id, name, state AS grp, v FROM (${employmentObs("ft_employees")})
     WHERE size >= ${WONDER_RULES.minPopulation}`,
  ),
  "src_census_employment:ft_employees:pair_contrast": contrastSql(
    "src_census_employment:ft_employees:pair_contrast",
    employmentObs("ft_employees"),
  ),
  "src_census_bps:units:per_resident_outlier": outlierSql(
    "src_census_bps:units:per_resident_outlier",
    `SELECT id, name, state, size, units * 1.0 / size AS v FROM (${permitsObs}) WHERE size > 0`,
  ),
  "src_census_bps:units:rank": rankSql(
    "src_census_bps:units:rank",
    `SELECT id, name, state AS grp, units AS v FROM (${permitsObs})`,
  ),
  "src_epa_water_systems:health_violations_5y:per_resident_outlier": outlierSql(
    "src_epa_water_systems:health_violations_5y:per_resident_outlier",
    waterObs("w.health_violations_5y"),
  ),
  "src_epa_water_systems:health_violations_5y:rank": rankSql(
    "src_epa_water_systems:health_violations_5y:rank",
    `SELECT state AS id, state AS name, 'US' AS grp,
       SUM(health_violations_5y > 0) * 1.0 / COUNT(*) AS v
     FROM src_epa_water_systems WHERE snapshot_id = ${WATER_LATEST}
     GROUP BY state HAVING COUNT(*) >= ${WONDER_RULES.waterStateMinSystems}`,
  ),
  "src_epa_water_systems:lead_90th_mg_l:per_resident_outlier": outlierSql(
    "src_epa_water_systems:lead_90th_mg_l:per_resident_outlier",
    waterObs("w.lead_90th_mg_l", LEAD_VALID),
  ),
  "src_epa_water_systems:lead_90th_mg_l:rank": rankSql(
    "src_epa_water_systems:lead_90th_mg_l:rank",
    `SELECT id, name, state AS grp, v FROM (${waterObs("w.lead_90th_mg_l", LEAD_VALID)})`,
  ),
  "src_opioid_state_payments:total_paid_cents:rank": rankSql(
    "src_opioid_state_payments:total_paid_cents:rank",
    `SELECT state_name AS id, state_name AS name, 'US' AS grp, SUM(total_paid_cents) AS v
     FROM src_opioid_state_payments
     WHERE snapshot_id = ${latestSnapshotSql("src_opioid_state_payments")}
     GROUP BY state_name`,
  ),
  "agenda_items:title:text_oddity": TEXT_ODDITY_SQL,
  "agenda_items:title:unique_occurrence": UNIQUE_OCCURRENCE_SQL,
  "agenda_item_votes:vote:vote_split": VOTE_SPLIT_SQL,
};

/** The tables the families read: the denominator of facts per 100k rows. */
export const MEASURED_TABLES = [
  "src_census_finance",
  "src_census_employment",
  "src_census_bps",
  "src_epa_water_systems",
  "src_opioid_state_payments",
  "agenda_items",
  "agenda_item_votes",
] as const satisfies readonly (typeof WONDER_FAMILIES)[number]["table"][];
/**
 * The rows the statements can read, per measured table: finished finance loads, the newest
 * employment, water and opioid snapshots, the newest permits file per URL, live agenda items and
 * the votes on them. Old snapshots are left out, so refreshing a table does not move the
 * denominator of facts per 100k rows.
 */
const CURRENT_ROWS: Record<(typeof MEASURED_TABLES)[number], string> = {
  // One row per government and survey year: a re-loaded year does not count twice.
  src_census_finance: `(SELECT COUNT(DISTINCT government_id || '|' || data_year) FROM src_census_finance
    WHERE snapshot_id IN ${FINISHED})`,
  // Every family reads the all-functions total (function_code '000').
  src_census_employment: `(SELECT COUNT(*) FROM src_census_employment
    WHERE snapshot_id = ${latestSnapshotSql("src_census_employment")} AND function_code = '000')`,
  src_census_bps: `(SELECT COUNT(*) FROM src_census_bps WHERE snapshot_id IN ${PERMITS_SNAPSHOTS})`,
  src_epa_water_systems: `(SELECT COUNT(*) FROM src_epa_water_systems WHERE snapshot_id = ${WATER_LATEST})`,
  src_opioid_state_payments: `(SELECT COUNT(*) FROM src_opioid_state_payments
    WHERE snapshot_id = ${latestSnapshotSql("src_opioid_state_payments")})`,
  agenda_items: `(SELECT COUNT(*) FROM agenda_items a JOIN meetings m ON m.id = a.meeting_id
    WHERE a.superseded_at IS NULL AND a.platform <> 'agendacenter' AND m.cancelled = 0)`,
  // Each item's first roll call, as the vote-split statement reads it.
  agenda_item_votes: `(SELECT COUNT(*) FROM agenda_item_votes v JOIN agenda_items a ON a.id = v.agenda_item_id
    WHERE v.motion_seq = 0 AND (v.attribution IS NULL OR v.attribution = 'direct')
      AND a.superseded_at IS NULL)`,
};
export const WONDER_TABLE_ROWS_SQL = `SELECT ${MEASURED_TABLES.map((t) => `${CURRENT_ROWS[t]} AS ${t}`).join(",\n  ")}`;

// ---------------------------------------------------------------- the index (pure)

/** One family's row as its statement returns it. */
export interface WonderResult {
  family: string;
  rows: number;
  peer_groups: number;
  facts: number;
  ex_name: string | null;
  ex_state: string | null;
  ex_z: number | null;
  ex_share: number | null;
}

/** The example's rarity: the two-sided normal tail of its z, or its share. */
export function exampleRarity(r: Pick<WonderResult, "ex_z" | "ex_share">): number | null {
  if (r.ex_z !== null && r.ex_z !== undefined) return 2 * normalTail(Math.abs(r.ex_z));
  return r.ex_share ?? null;
}

export interface WonderIndex {
  /** exp(Shannon entropy) of family shares: the effective number of distinct families. */
  index: number;
  entropy: number;
  facts: number;
  /** Families with at least one qualifying fact. */
  families: number;
  shares: { family: string; facts: number; share: number }[];
}

export function wonderIndex(counts: readonly { family: string; facts: number }[]): WonderIndex {
  const live = counts.filter((c) => c.facts > 0);
  const facts = live.reduce((s, c) => s + c.facts, 0);
  const shares = live
    .map((c) => ({ family: c.family, facts: c.facts, share: c.facts / facts }))
    .sort((a, b) => b.facts - a.facts || a.family.localeCompare(b.family));
  const entropy = -shares.reduce((s, x) => s + x.share * Math.log(x.share), 0);
  return {
    index: facts === 0 ? 0 : Math.exp(entropy),
    entropy,
    facts,
    families: live.length,
    shares,
  };
}

export function factsPer100kRows(facts: number, rows: number): number {
  return rows > 0 ? (facts / rows) * 100_000 : 0;
}

/** A family we do not have the data for, with the rows its public source would bring. */
export interface MissingFamily {
  id: string;
  shape: WonderShape;
  label: string;
  source: string;
  /** Rows (places, agencies, systems) the source covers, from its own documentation. */
  rows: number;
}

/**
 * Data we do not have, each a family no current table can produce. Row counts are the sources'
 * published unit counts, rounded. Which sources are listed is a human choice; the ranking of
 * them (missingFamilyGains) is mechanical.
 */
export const MISSING_FAMILIES: readonly MissingFamily[] = [
  {
    id: "fbi_crime:offenses:per_resident_outlier",
    shape: "per_resident_outlier",
    label: "Reported crimes per resident far from same-size places",
    source: "FBI Crime Data Explorer (NIBRS/UCR), by agency",
    rows: 18_000,
  },
  {
    id: "census_pensions:unfunded_liability:per_resident_outlier",
    shape: "per_resident_outlier",
    label: "Unfunded pension liability per resident",
    source: "Census Annual Survey of Public Pensions, local plans",
    rows: 5_000,
  },
  {
    id: "acs_place:median_rent:change_over_time",
    shape: "change_over_time",
    label: "Rent change over five years, far from same-size places",
    source: "Census ACS 5-year estimates, places and county subdivisions",
    rows: 29_000,
  },
  {
    id: "county_elections:turnout:change_over_time",
    shape: "change_over_time",
    label: "Turnout change between elections, far from peers",
    source: "MIT Election Data + Science Lab, county returns",
    rows: 3_100,
  },
  {
    id: "fema_declarations:incident_type:unique_occurrence",
    shape: "unique_occurrence",
    label: "Only N counties declared this kind of disaster",
    source: "OpenFEMA disaster declarations, by county",
    rows: 3_200,
  },
  {
    id: "meeting_minutes:text:text_oddity",
    shape: "text_oddity",
    label: "An odd moment in meeting minutes (not just agenda titles)",
    source: "Minutes documents already linked from our meetings rows",
    rows: 200_000,
  },
  {
    id: "school_districts:spending_per_pupil:pair_contrast",
    shape: "pair_contrast",
    label: "Two same-size school districts, far apart on spending per pupil",
    source: "NCES School District Finance Survey (F-33)",
    rows: 13_000,
  },
];

export interface MissingFamilyGain extends MissingFamily {
  /** Expected qualifying facts: rows x the qualifying rate of measured families of its shape. */
  expectedFacts: number;
  rate: number;
  indexWith: number;
  gain: number;
}

/**
 * How much each missing family would raise the index. Its expected qualifying facts come from the
 * qualifying rate (facts / rows scored) of the measured families with the same shape, else of all
 * measured families; the gain is the index with that family added, minus the index now.
 */
export function missingFamilyGains(
  results: readonly Pick<WonderResult, "family" | "facts" | "rows">[],
  missing: readonly MissingFamily[] = MISSING_FAMILIES,
): MissingFamilyGain[] {
  const base = wonderIndex(results).index;
  const rateOf = (rows: readonly Pick<WonderResult, "facts" | "rows">[]) => {
    const r = rows.reduce((s, x) => s + x.rows, 0);
    return r > 0 ? rows.reduce((s, x) => s + x.facts, 0) / r : 0;
  };
  const overall = rateOf(results);
  return missing
    .map((m) => {
      const same = results.filter((r) => wonderFamily(r.family)?.shape === m.shape);
      const rate = same.length > 0 && rateOf(same) > 0 ? rateOf(same) : overall;
      const expectedFacts = Math.round(m.rows * rate);
      const indexWith = wonderIndex([...results, { family: m.id, facts: expectedFacts }]).index;
      return { ...m, expectedFacts, rate, indexWith, gain: indexWith - base };
    })
    .sort((a, b) => b.gain - a.gain || a.id.localeCompare(b.id));
}

const fmt = (n: number, digits = 2) =>
  n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fmtRarity = (p: number | null) => {
  if (p === null) return "";
  if (p < 1e-9) return "< 1 in 1 billion";
  if (p >= 1) return "not rare";
  return `1 in ${Math.round(1 / p).toLocaleString("en-US")}`;
};
const fmtSigned = (n: number) => `${n >= 0 ? "+" : "−"}${fmt(Math.abs(n))}`;

/**
 * The baseline document. `date` is the day the statements ran (YYYY-MM-DD); `tableRows` maps each
 * measured table to its row count (WONDER_TABLE_ROWS_SQL).
 */
export function wonderReportMarkdown(input: {
  date: string;
  results: readonly WonderResult[];
  tableRows: Record<string, number>;
}): string {
  const missingFamilies = WONDER_FAMILIES.filter(
    (f) => !input.results.some((r) => r.family === f.id),
  );
  if (missingFamilies.length > 0) {
    throw new Error(`no result for ${missingFamilies.map((f) => f.id).join(", ")}`);
  }
  const count = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;
  const seen = new Set<string>();
  for (const r of input.results) {
    if (seen.has(r.family)) throw new Error(`duplicate result for ${r.family}`);
    seen.add(r.family);
    for (const k of ["rows", "peer_groups", "facts"] as const) {
      if (!count(r[k]))
        throw new Error(`${r.family}: ${k} must be a whole number, got ${String(r[k])}`);
    }
    for (const k of ["ex_z", "ex_share"] as const) {
      const v = r[k];
      if (v !== null && v !== undefined && !(typeof v === "number" && Number.isFinite(v))) {
        throw new Error(`${r.family}: ${k} must be a number or null, got ${String(v)}`);
      }
    }
  }
  const unknown = input.results.filter((r) => !wonderFamily(r.family));
  if (unknown.length > 0)
    throw new Error(`unknown family ${unknown.map((r) => r.family).join(", ")}`);
  const missingTables = MEASURED_TABLES.filter((t) => !count(input.tableRows[t]));
  if (missingTables.length > 0) {
    throw new Error(`no row count (a whole number) for ${missingTables.join(", ")}`);
  }

  const idx = wonderIndex(input.results);
  const rows = MEASURED_TABLES.reduce((s, t) => s + input.tableRows[t]!, 0);
  const per100k = factsPer100kRows(idx.facts, rows);
  const gains = missingFamilyGains(input.results);
  const lines = [
    `# Data-wonder index — ${input.date}`,
    "",
    "How many distinct kinds of rare fact our data holds (task odw-data-wonder-index). Computed by",
    "`projects/gap-map/scripts/data-wonder.mjs` from core's `WONDER_QUERIES` (read-only, on the",
    "live `civic-directory` D1); definitions in `projects/gap-map/core/src/data-wonder.ts`. No LLM",
    "judgment anywhere in the score.",
    "",
    "| Number | Value |",
    "| --- | --- |",
    `| **Index** (effective number of distinct families, exp of Shannon entropy) | **${fmt(idx.index)}** |`,
    `| Families with a qualifying fact | ${idx.families} of ${WONDER_FAMILIES.length} |`,
    `| Qualifying facts (rarer than 1 in ${Math.round(1 / WONDER_RULES.rarityMax).toLocaleString("en-US")}) | ${idx.facts.toLocaleString("en-US")} |`,
    `| Rows the statements can read (current snapshots, live agenda items) | ${rows.toLocaleString("en-US")} |`,
    `| **Qualifying facts per 100k rows** | **${fmt(per100k)}** |`,
    "",
    "## Families",
    "",
    "| Family | Shape | Facts | Share | Rows scored | Peer groups | Most extreme example | Its rarity |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];
  const byFacts = [...input.results].sort(
    (a, b) => b.facts - a.facts || a.family.localeCompare(b.family),
  );
  for (const r of byFacts) {
    const f = wonderFamily(r.family)!;
    const share = idx.facts > 0 ? `${fmt((r.facts / idx.facts) * 100, 1)}%` : "";
    const example = r.ex_name ? `${r.ex_name}${r.ex_state ? ` (${r.ex_state})` : ""}` : "";
    lines.push(
      `| ${f.label} <br>\`${f.table}.${f.field}\` | ${f.shape} | ${r.facts.toLocaleString("en-US")} | ${share} | ${r.rows.toLocaleString("en-US")} | ${r.peer_groups.toLocaleString("en-US")} | ${example} | ${fmtRarity(exampleRarity(r))} |`,
    );
  }
  lines.push(
    "",
    "## What would raise the index most (data we do not have)",
    "",
    "Each candidate's expected qualifying facts = its source's rows x the qualifying rate of our",
    "measured families of the same shape (of all families when no family of that shape qualifies",
    `today). A family that would take a dominant share lowers the index. Index now ${fmt(idx.index)}.`,
    "",
    "| # | Family | Source | Rows | Expected facts | Index with it | Gain |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: |",
  );
  gains.forEach((g, i) => {
    lines.push(
      `| ${i + 1} | ${g.label} (${g.shape}) | ${g.source} | ${g.rows.toLocaleString("en-US")} | ${g.expectedFacts.toLocaleString("en-US")} | ${fmt(g.indexWith)} | ${fmtSigned(g.gain)} |`,
    );
  });
  lines.push(
    "",
    "## Definitions",
    "",
    "- **Family** = (table, field, comparison shape). Each per-resident measure is one family",
    "  whatever the place; every odd agenda item is one family.",
    `- **Peers** = same state and size band (${WONDER_RULES.minPopulation.toLocaleString("en-US")}+ residents, bands at ${WONDER_RULES.sizeBandEdges.map((e) => e.toLocaleString("en-US")).join(", ")}; water systems by people served), at least ${WONDER_RULES.minPeers} of them.`,
    `- **Outlier / change over time**: robust z of ln(value) (median, ${WONDER_RULES.madScale} x MAD), two-sided normal tail (far above and far below both count); qualifies above |z| = ${fmt(Z_QUALIFY, 4)}. Zeros are skipped (no log). Why a normal tail and not the raw percentile: a peer group of 20 to 1,000 cannot show a 1-in-1,000 percentile, so the tail extrapolates it.`,
    "- **Pair contrast**: the most distant pair in each peer group: tail of z_hi - z_lo over N(0, 2) (bounded by the Mills ratio) times the n(n-1)/2 pairs searched; one per group.",
    "- **Rank**: rank / peers in the state, not the size band (a band never has the 1,000 peers a 1-in-1,000 rank needs); national for state-level tables. Ties break by id.",
    "- **Unique occurrence**: governments with the agenda term / governments whose agendas we read (the brief's 1/count read as a share, so it qualifies only once more than 1,000 governments' agendas are read).",
    "- **Text oddity**: items with the term / agenda items read; one fact per (term, government).",
    "- **Vote split**: roll calls with that exact tally / roll calls with as many voters; one fact per (government, tally).",
    "- **Facts per 100k rows**: qualifying facts / rows the statements can read x 100,000 (old snapshots and superseded agenda items left out, so a refresh alone does not move it).",
    "",
    "## Caveats",
    "",
    "- Rarity is mechanical: it does not check that a figure is right. A reporting gap is rare too",
    "  (the most extreme examples above are worth a hand check before anyone repeats them).",
    "- Real local-government data has heavier tails than a normal curve, and a MAD from 20 to 50",
    "  peers is noisy, so outlier families qualify more facts than 1 in 1,000 of their rows. On",
    "  clean simulated peers, outliers qualify about 0.8% at 20 peers and 0.1% at 400; pair",
    "  contrasts about 4% of groups at 20 peers and 0.5% at 400 (the range uses both noisy ends).",
    "- The candidate list (what would raise the index) is a human choice; its expected facts multiply each",
    "  source's unit count by a rate measured per government, so treat the ranking as rough.",
    "",
  );
  return lines.join("\n");
}
