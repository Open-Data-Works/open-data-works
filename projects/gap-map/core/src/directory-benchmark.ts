// The website directory's release numbers: coverage over the release export, and the seeded,
// stratified samples a hand check judges (docs/benchmarks/directory-v1-*.md).
//
// Read-only and pure: rows come from GET /admin/export/page (scripts/directory-benchmark.mjs saves
// them); nothing here touches D1, R2 or the network. Definitions match the status report
// (status.ts): the denominator is active governments (dissolved ones leave it, user decision
// 2026-10-12), a missing government_websites row counts as `unresolved`, and resolved =
// RESOLVED_STATUSES (found + confirmed_none). Ops queries 01-03 use the same statuses and bands
// but also count dissolved governments.

import { RESOLVED_STATUSES, WEBSITE_STATUSES } from "./website-absence.js";
import type { WebsiteStatus } from "./website-absence.js";

/** The fields of a release-export row the benchmark reads. */
export interface BenchmarkRow {
  government_id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
  is_active: number;
  website_status: string;
  website_url: string | null;
}

/** Population bands, as in ops query 03-coverage-by-band. Lower bounds, largest first. */
export const POPULATION_BANDS = [
  { band: "1: 100k+", min: 100_000 },
  { band: "2: 25k-100k", min: 25_000 },
  { band: "3: 5k-25k", min: 5_000 },
  { band: "4: 1k-5k", min: 1_000 },
  { band: "5: <1k", min: -Infinity },
] as const;
export type PopulationBand = (typeof POPULATION_BANDS)[number]["band"];

/** The band a population falls in; a missing population counts as 0, as in ops query 03. */
export function populationBand(population: number | null): PopulationBand {
  const p = population ?? 0;
  for (const b of POPULATION_BANDS) if (p >= b.min) return b.band;
  return "5: <1k";
}

const STATUS_SET: ReadonlySet<string> = new Set(WEBSITE_STATUSES);
const RESOLVED_SET: ReadonlySet<string> = new Set(RESOLVED_STATUSES);

export class BenchmarkError extends Error {
  override name = "BenchmarkError";
}

/** Coverage of one group of governments: count and population per status, plus resolved. */
export interface CoverageCell {
  units: number;
  population: number;
  byStatus: Record<WebsiteStatus, { units: number; population: number }>;
  resolved: { units: number; population: number };
  /** Percent of units and of population, one decimal. Null when the group is empty. */
  pct: {
    found: number | null;
    resolved: number | null;
    foundPop: number | null;
    resolvedPop: number | null;
  };
}

export interface DirectoryCoverage {
  /** Rows read, active and inactive. */
  rowsRead: number;
  /** Inactive (dissolved) governments left out of every denominator. */
  inactive: number;
  overall: CoverageCell;
  byType: Record<string, CoverageCell>;
  byState: Record<string, CoverageCell>;
  byBand: Record<string, CoverageCell>;
}

const pct = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((1000 * part) / whole) / 10 : null;

function emptyCell(): CoverageCell {
  const byStatus = Object.fromEntries(
    WEBSITE_STATUSES.map((s) => [s, { units: 0, population: 0 }]),
  ) as CoverageCell["byStatus"];
  return {
    units: 0,
    population: 0,
    byStatus,
    resolved: { units: 0, population: 0 },
    pct: { found: null, resolved: null, foundPop: null, resolvedPop: null },
  };
}

function add(cell: CoverageCell, status: WebsiteStatus, population: number): void {
  cell.units += 1;
  cell.population += population;
  cell.byStatus[status].units += 1;
  cell.byStatus[status].population += population;
  if (RESOLVED_SET.has(status)) {
    cell.resolved.units += 1;
    cell.resolved.population += population;
  }
}

function finish(cell: CoverageCell): CoverageCell {
  cell.pct = {
    found: pct(cell.byStatus.found.units, cell.units),
    resolved: pct(cell.resolved.units, cell.units),
    foundPop: pct(cell.byStatus.found.population, cell.population),
    resolvedPop: pct(cell.resolved.population, cell.population),
  };
  return cell;
}

/** Website status of a row, checked against WEBSITE_STATUSES (a null status is `unresolved`). */
export function rowStatus(row: BenchmarkRow): WebsiteStatus {
  const s = row.website_status ?? "unresolved";
  if (!STATUS_SET.has(s))
    throw new BenchmarkError(`${row.government_id}: unknown website_status ${String(s)}`);
  return s as WebsiteStatus;
}

/**
 * Coverage of the directory over release-export rows: overall and by government type, state and
 * population band, by count and by population. Duplicate government ids are an error.
 */
export function directoryCoverage(rows: readonly BenchmarkRow[]): DirectoryCoverage {
  const seen = new Set<string>();
  const overall = emptyCell();
  const byType: Record<string, CoverageCell> = {};
  const byState: Record<string, CoverageCell> = {};
  const byBand: Record<string, CoverageCell> = {};
  let inactive = 0;
  for (const row of rows) {
    if (seen.has(row.government_id))
      throw new BenchmarkError(`duplicate government ${row.government_id}`);
    seen.add(row.government_id);
    const status = rowStatus(row);
    if (row.is_active !== 1) {
      inactive += 1;
      continue;
    }
    const pop = row.population ?? 0;
    add(overall, status, pop);
    add((byType[row.gov_type] ??= emptyCell()), status, pop);
    add((byState[row.state] ??= emptyCell()), status, pop);
    add((byBand[populationBand(row.population)] ??= emptyCell()), status, pop);
  }
  const done = (m: Record<string, CoverageCell>) =>
    Object.fromEntries(
      Object.keys(m)
        .sort()
        .map((k) => [k, finish(m[k] as CoverageCell)]),
    );
  return {
    rowsRead: rows.length,
    inactive,
    overall: finish(overall),
    byType: done(byType),
    byState: done(byState),
    byBand: done(byBand),
  };
}

/** mulberry32: a small seeded PRNG, the same one the 2026-12-01 accuracy audit used. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seeded Fisher-Yates shuffle of a copy of items. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const out = items.slice();
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** The stratum of a row in the accuracy sample: government type x population band. */
export const stratumOf = (row: BenchmarkRow): string =>
  `${row.gov_type} | ${populationBand(row.population)}`;

/**
 * Proportional allocation of n draws over strata sizes, largest remainder, at least `floor` per
 * non-empty stratum (never more than its size). Sums to n when n ≤ the total size.
 */
export function allocate(
  sizes: Readonly<Record<string, number>>,
  n: number,
  floor = 1,
): Record<string, number> {
  const keys = Object.keys(sizes)
    .filter((k) => (sizes[k] ?? 0) > 0)
    .sort();
  const total = keys.reduce((s, k) => s + (sizes[k] ?? 0), 0);
  if (!Number.isInteger(n) || n < 0) throw new BenchmarkError(`sample size must be ≥ 0: ${n}`);
  if (n > total) throw new BenchmarkError(`sample of ${n} from ${total} rows`);
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = Math.min(floor, sizes[k] ?? 0);
  let left = n - keys.reduce((s, k) => s + (out[k] ?? 0), 0);
  if (left < 0)
    throw new BenchmarkError(`sample of ${n} is below the floor of ${floor} per stratum`);
  const rest = total - keys.reduce((s, k) => s + (out[k] ?? 0), 0);
  const quota = keys.map((k) => {
    const room = (sizes[k] ?? 0) - (out[k] ?? 0);
    const exact = rest > 0 ? (left * room) / rest : 0;
    return { k, room, whole: Math.min(room, Math.floor(exact)), frac: exact - Math.floor(exact) };
  });
  for (const q of quota) {
    out[q.k] = (out[q.k] ?? 0) + q.whole;
    left -= q.whole;
  }
  // Largest remainder first; ties by key so the result never depends on input order.
  quota.sort((a, b) => b.frac - a.frac || (a.k < b.k ? -1 : 1));
  while (left > 0) {
    let moved = false;
    for (const q of quota) {
      if (left === 0) break;
      if ((out[q.k] ?? 0) < (sizes[q.k] ?? 0)) {
        out[q.k] = (out[q.k] ?? 0) + 1;
        left -= 1;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}

export interface StratifiedSample {
  seed: number;
  n: number;
  /** Rows eligible (active, status found), by stratum. */
  strata: Record<string, { size: number; population: number; drawn: number }>;
  rows: BenchmarkRow[];
}

/**
 * A seeded sample of n active governments with a found website, stratified by government type x
 * population band with proportional allocation (floor 1 per stratum). Rows are sorted by id, then
 * shuffled with the seed; each stratum takes its first `drawn` rows in shuffled order. The same
 * rows and seed always give the same sample. `exclude` drops government ids first (for example a
 * found website whose candidate is not accepted).
 */
export function stratifiedSample(
  rows: readonly BenchmarkRow[],
  n: number,
  seed: number,
  exclude: ReadonlySet<string> = new Set(),
): StratifiedSample {
  const eligible = rows
    .filter(
      (r) =>
        r.is_active === 1 &&
        rowStatus(r) === "found" &&
        r.website_url &&
        !exclude.has(r.government_id),
    )
    .sort((a, b) => (a.government_id < b.government_id ? -1 : 1));
  const sizes: Record<string, number> = {};
  const pops: Record<string, number> = {};
  for (const r of eligible) {
    const s = stratumOf(r);
    sizes[s] = (sizes[s] ?? 0) + 1;
    pops[s] = (pops[s] ?? 0) + (r.population ?? 0);
  }
  const quota = allocate(sizes, n);
  const taken: Record<string, number> = {};
  const picked: BenchmarkRow[] = [];
  for (const r of seededShuffle(eligible, seed)) {
    const s = stratumOf(r);
    if ((taken[s] ?? 0) < (quota[s] ?? 0)) {
      taken[s] = (taken[s] ?? 0) + 1;
      picked.push(r);
    }
  }
  const strata: StratifiedSample["strata"] = {};
  for (const s of Object.keys(sizes).sort())
    strata[s] = { size: sizes[s] ?? 0, population: pops[s] ?? 0, drawn: taken[s] ?? 0 };
  return { seed, n, strata, rows: picked };
}

/** A seeded simple random sample of n active governments with the given status, sorted by id first. */
export function statusSample(
  rows: readonly BenchmarkRow[],
  status: WebsiteStatus,
  n: number,
  seed: number,
): BenchmarkRow[] {
  const eligible = rows
    .filter((r) => r.is_active === 1 && rowStatus(r) === status)
    .sort((a, b) => (a.government_id < b.government_id ? -1 : 1));
  if (n > eligible.length) throw new BenchmarkError(`sample of ${n} from ${eligible.length} rows`);
  return seededShuffle(eligible, seed).slice(0, n);
}

/**
 * Stratum-weighted accuracy: each stratum's pass rate weighted by its share of the eligible
 * governments (by count) or of their population. Strata with no judged rows are left out and
 * the remaining weights renormalised. Percent, one decimal; null when nothing was judged.
 */
export function weightedRate(
  strata: Readonly<Record<string, { size: number; population: number }>>,
  judged: Readonly<Record<string, { pass: number; n: number }>>,
  by: "count" | "population",
): number | null {
  let num = 0;
  let den = 0;
  for (const [s, info] of Object.entries(strata)) {
    const j = judged[s];
    if (!j || j.n === 0) continue;
    const w = by === "count" ? info.size : info.population;
    num += (w * j.pass) / j.n;
    den += w;
  }
  return den > 0 ? Math.round((1000 * num) / den) / 10 : null;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const fmtPct = (p: number | null) => (p === null ? "–" : `${p.toFixed(1)}%`);

function cellLine(label: string, c: CoverageCell): string {
  const s = c.byStatus;
  return `| ${label} | ${fmt(c.units)} | ${fmt(s.found.units)} | ${fmt(s.confirmed_none.units)} | ${fmt(
    s.none_found.units + s.unresolved.units,
  )} | ${fmt(c.resolved.units)} | ${fmtPct(c.pct.found)} | ${fmtPct(c.pct.resolved)} | ${fmtPct(
    c.pct.foundPop,
  )} | ${fmtPct(c.pct.resolvedPop)} |`;
}

const HEADER = [
  "| Group | Governments | Found | Confirmed none | Open | Resolved | Found % | Resolved % | Found % pop | Resolved % pop |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
];

/**
 * Coverage as Markdown tables: overall (with each status), by type, by population band and by
 * state (weakest resolved-by-population first). "Open" = none_found + unresolved.
 */
export function coverageMarkdown(c: DirectoryCoverage): string {
  const o = c.overall;
  const statusLines = WEBSITE_STATUSES.map(
    (s) =>
      `| ${s} | ${fmt(o.byStatus[s].units)} | ${fmtPct(pct(o.byStatus[s].units, o.units))} | ${fmt(
        o.byStatus[s].population,
      )} | ${fmtPct(pct(o.byStatus[s].population, o.population))} |`,
  );
  const states = Object.entries(c.byState).sort(
    ([a, x], [b, y]) => (x.pct.resolvedPop ?? -1) - (y.pct.resolvedPop ?? -1) || (a < b ? -1 : 1),
  );
  return [
    `Active governments: ${fmt(o.units)} (population ${fmt(o.population)}); ${fmt(
      c.inactive,
    )} dissolved governments left out of every denominator.`,
    "",
    "| Status | Governments | % | Population | % pop |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...statusLines,
    "",
    "### By government type",
    "",
    ...HEADER,
    ...Object.entries(c.byType).map(([k, v]) => cellLine(k, v)),
    cellLine("**all**", o),
    "",
    "### By population band",
    "",
    ...HEADER,
    ...Object.entries(c.byBand).map(([k, v]) => cellLine(k, v)),
    "",
    "### By state (weakest resolved share of population first)",
    "",
    ...HEADER,
    ...states.map(([k, v]) => cellLine(k, v)),
    "",
  ].join("\n");
}
