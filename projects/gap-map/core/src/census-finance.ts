/**
 * Census of Governments finances (layer 0 registry depth; migration 0023, Desk ruling
 * odw-agenda-finance-tables-approved). Each State and Local Government Finances individual unit
 * file is stored raw in R2 as one of CENSUS_FINANCE_SOURCES (registered in sources.ts); a script
 * (scripts/load-census-finance.mjs --source ...) unzips it, shapes it with the parsers here and
 * posts the rows to POST /admin/census-finance/upsert, which writes `src_census_finance` keyed on
 * the snapshot. Only counties, cities and townships (finance type digits 1-3) are kept: the
 * directory's general-purpose governments. Several survey years live side by side in the table;
 * readers pick each government's latest data year (censusFinanceStatus).
 *
 * Join: a finance id is `SS T CCC PPPPPP` (FIPS state, type, FIPS county, Census PID6), and our
 * `governments.id` is the PID6. A row is linked to a government only when the PID6, the FIPS
 * state and the government type all agree; the county digits are ignored (GUS uses a different
 * county code). Census's own state codes are not FIPS, so only `fips_state` is compared.
 * @module
 */

/**
 * Every Census finance unit file we load: source id (sources.ts SOURCES and
 * `source_snapshots.source`) → survey year and the zip members the loader reads.
 *
 * Both years share one record layout (checked against the real files, 2026-12-03): PID records
 * are 146 characters and item records 32. The 2024 technical documentation says item records are
 * 33 characters with a 2-character flag in 32-33, but all 511,362 records in the 2024 file are 32
 * characters with a 1-character flag, as in 2022; parseFinanceItems reads only position 32.
 * The 2022 file is a Census of Governments (every unit); 2024 is the Annual Survey sample.
 */
export const CENSUS_FINANCE_SOURCES = {
  census_finance_2022: {
    year: 2022,
    files: {
      items: "2022_Individual_Unit_files/2022FinEstDAT_07152026modp.txt",
      pid: "2022_Individual_Unit_files/Fin_PID_2022.txt",
    },
  },
  census_finance_2024: {
    year: 2024,
    files: {
      items: "2024_Individual_Unit_Files/2024FinEstDAT_07152026modp.txt",
      pid: "2024_Individual_Unit_Files/Fin_PID_2024.txt",
    },
  },
} as const;

export type CensusFinanceSource = keyof typeof CENSUS_FINANCE_SOURCES;
export const CENSUS_FINANCE_SOURCE_IDS = Object.keys(
  CENSUS_FINANCE_SOURCES,
) as CensusFinanceSource[];

/**
 * The date a unit's fiscal year ended (YYYY-MM-DD), from Census's survey year and the MMDD in the
 * PID file. "A survey year includes each individual government's fiscal year that ended between
 * July 1 of the previous year and June 30 of the survey year" (Census methodology,
 * tables/2022/2022_methodology.pdf; the survey FAQ says the same for later years). So a December
 * year in survey year 2024 ended in 2023: never print the survey year as the fiscal year.
 */
export function fiscalYearEnded(surveyYear: number | null, mmdd: string | null): string | null {
  if (surveyYear === null || mmdd === null || !/^\d{4}$/.test(mmdd)) return null;
  const month = Number(mmdd.slice(0, 2));
  const year = mmdd > "0630" ? surveyYear - 1 : surveyYear;
  // The file says 0228 for a year that ends with February; in a leap year that is the 29th.
  const day = mmdd === "0228" ? new Date(Date.UTC(year, 2, 0)).getUTCDate() : Number(mmdd.slice(2));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * A stored finance total in dollars, or null when it is 0. Census leaves out an item it has no
 * amount for (235 of 1.15 million item lines in the 2022 and 2024 files are an explicit 0), and
 * the loader sums the lines there are, so a stored 0 cannot tell "zero" from "missing": Columbus
 * OH has $165 million of interest and no debt line in 2024. Never print it as $0.
 */
export function listedFinanceDollars(thousands: number | null): number | null {
  return thousands === null || thousands === 0 ? null : thousands * 1000;
}

export function isCensusFinanceSource(value: string): value is CensusFinanceSource {
  return Object.prototype.hasOwnProperty.call(CENSUS_FINANCE_SOURCES, value);
}

/**
 * Census's cautionary statements, quoted verbatim from "2022 SandL Public Use Files
 * Disclaimer.pdf" in the source zip ("2024 SandL Public Use Files Disclaimer.pdf" carries the
 * same four statements word for word). Census asks that they travel with any release of the unit
 * data; docs/data-card.md quotes them (a test keeps the two identical) and the status route
 * returns them.
 */
export const CENSUS_FINANCE_CAUTION = [
  "The individual unit data are edited by analysts solely with the purpose of creating the most accurate estimate at the state and type of government level, and should not be viewed as an accurate time series for any individual unit. The units in the attached file should be viewed only as inputs that were used to create the estimates.",
  "Because the Census Bureau has not reviewed the individual unit data as separate time series, caution must be exercised in their use and interpretation.",
  "Data users who create their own estimates using data from these files should cite the Census Bureau as the source of the original data only. The Census Bureau has not sanctioned, conducted, or reviewed any analysis using these estimates. Conclusions drawn from any analysis of this data are the sole responsibility of the performing party.",
  "These data may contain high levels of non-sampling error. Non-sampling error can be attributed to many sources: errors in coverage of the universe of governments, nonresponse, differences in the interpretation of questions, mistakes in the recording and coding of data, and other errors in collection, processing, and tabulation of the data. Although no direct measures of non-sampling error are available, steps have been taken in all survey processes to minimize their influence.",
] as const;

/** Finance id type digit (third character) → `governments.gov_type`. */
export const FINANCE_UNIT_TYPES = { "1": "county", "2": "municipal", "3": "township" } as const;
export type FinanceUnitType = (typeof FINANCE_UNIT_TYPES)[keyof typeof FINANCE_UNIT_TYPES];

const isAny =
  (...letters: string[]) =>
  (code: string): boolean =>
    letters.includes(code[0] ?? "");
const isOneOf =
  (...codes: string[]) =>
  (code: string): boolean =>
    codes.includes(code);
const either =
  (...tests: ((code: string) => boolean)[]) =>
  (code: string): boolean =>
    tests.some((t) => t(code));

/** A91-A94 (water, electric, gas, transit utilities). */
const UTILITY_REVENUE = isOneOf("A91", "A92", "A93", "A94");
/** General charges: every A code except liquor stores (A90) and utilities (A91-A94). */
const CHARGES = (code: string): boolean =>
  code[0] === "A" && !isOneOf("A90")(code) && !UTILITY_REVENUE(code);
const GENERAL_REVENUE = either(isAny("T", "B", "C", "D", "U"), CHARGES);
const INTERGOVERNMENTAL_EXPENDITURE = isAny("L", "M", "N", "Q", "S");

/**
 * Each stored total: the Census item codes it sums (Census classification manual, 2006; item
 * list in the 2022 technical documentation). Keys are `src_census_finance` columns. Item codes
 * not in any group (beginning-of-year debt 19U/61V, cash and trust balances Y07/Y08/Y21/Y61)
 * count toward `item_count` only.
 */
export const FINANCE_MEASURES = {
  total_revenue: {
    // Census's 2022 "Revenue" (Table 1): general + utility + liquor store. Insurance trust
    // revenue (Y codes) is left out, as Census leaves it out.
    label:
      "Total revenue: general + utility + liquor store (insurance trust excluded, as in Census Table 1)",
    test: either(GENERAL_REVENUE, isAny("A")),
  },
  general_revenue: {
    label: "General revenue: taxes, intergovernmental, charges, miscellaneous (T, B-D, A, U)",
    test: GENERAL_REVENUE,
  },
  taxes: { label: "All taxes (T codes)", test: isAny("T") },
  property_tax: { label: "Property tax (T01)", test: isOneOf("T01") },
  general_sales_tax: { label: "General sales taxes (T09)", test: isOneOf("T09") },
  charges: { label: "Current charges (A codes except A90-A94)", test: CHARGES },
  intergovernmental_revenue: {
    label: "Intergovernmental revenue: federal (B), state (C), local (D)",
    test: isAny("B", "C", "D"),
  },
  utility_revenue: { label: "Utility revenue (A91-A94)", test: UTILITY_REVENUE },
  total_expenditure: {
    // Census's 2022 "Expenditure": direct + intergovernmental, without insurance trust benefits
    // (Y codes) or pension X codes.
    label:
      "Total expenditure: current operations, capital outlay, interest, assistance, intergovernmental (insurance trust excluded)",
    test: either(isAny("E", "F", "G", "I", "J"), INTERGOVERNMENTAL_EXPENDITURE),
  },
  current_operations: { label: "Current operations (E codes)", test: isAny("E") },
  capital_outlay: {
    label: "Capital outlay: construction (F) and other (G)",
    test: isAny("F", "G"),
  },
  interest_on_debt: { label: "Interest on debt (I codes)", test: isAny("I") },
  intergovernmental_expenditure: {
    label: "Intergovernmental expenditure (L, M, N, Q, S codes)",
    test: INTERGOVERNMENTAL_EXPENDITURE,
  },
  debt_outstanding: {
    label: "Debt outstanding at fiscal year end: long-term (4x codes) + short-term (64V)",
    test: (code: string) => code[0] === "4" || code === "64V",
  },
  long_term_debt_outstanding: {
    label: "Long-term debt outstanding (4x codes)",
    test: (code: string) => code[0] === "4",
  },
  long_term_debt_issued: {
    label: "Long-term debt issued (2x codes)",
    test: (code: string) => code[0] === "2",
  },
  long_term_debt_retired: {
    label: "Long-term debt retired (3x codes)",
    test: (code: string) => code[0] === "3",
  },
} as const;

export type FinanceMeasure = keyof typeof FINANCE_MEASURES;
/**
 * The first build date on which the public finance file leaves unlisted amounts empty instead of
 * 0. The nightly change check reads it, so a change of the rule rebuilds the file though no stored
 * row changed.
 */
export const FINANCE_BLANK_VERSION = "2026-12-24";
export const FINANCE_MEASURE_KEYS = Object.keys(FINANCE_MEASURES) as FinanceMeasure[];

/** One shaped finance unit, as the loader posts it (amounts in thousands of dollars). */
export type FinanceUnitRow = {
  finance_id: string;
  fips_state: string;
  unit_type: FinanceUnitType;
  pid6: string;
  name: string;
  fiscal_year_end: string | null;
  data_year: number | null;
  item_count: number;
  imputed_item_count: number;
  reported_item_count: number;
  imputed: boolean;
} & Record<FinanceMeasure, number | null>;

export interface FinancePidEntry {
  financeId: string;
  name: string;
  fiscalYearEnd: string | null;
}

const FINANCE_ID = /^\d{2}[123]\d{9}$/;

/**
 * Fin_PID_2022.txt (146-character fixed width, CRLF): id 1-12, name 13-76, fiscal year ending
 * 141-144 (MMDD). Only counties, cities and townships are returned.
 */
export function parseFinancePid(text: string): Map<string, FinancePidEntry> {
  const out = new Map<string, FinancePidEntry>();
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const financeId = line.slice(0, 12);
    if (!FINANCE_ID.test(financeId)) continue;
    const fy = line.slice(140, 144).trim();
    out.set(financeId, {
      financeId,
      name: line.slice(12, 76).trim(),
      fiscalYearEnd: /^\d{4}$/.test(fy) ? fy : null,
    });
  }
  return out;
}

export interface FinanceItems {
  /** Item code → amount in thousands of dollars. */
  amounts: Map<string, number>;
  imputed: number;
  /** Items flagged R: reported by the government itself. */
  reported: number;
  years: Set<number>;
}

/**
 * The individual unit item file (32-character fixed width): id 1-12, item code 13-15, amount
 * 16-27 (thousands), year 28-31, imputation flag 32 (I = imputed). Only types 1-3 are kept.
 * Throws on a malformed record of a kept unit rather than loading a wrong total.
 */
export function parseFinanceItems(text: string): Map<string, FinanceItems> {
  const out = new Map<string, FinanceItems>();
  let lineNo = 0;
  for (const raw of text.split("\n")) {
    lineNo++;
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") continue;
    const financeId = line.slice(0, 12);
    if (!FINANCE_ID.test(financeId)) continue;
    const code = line.slice(12, 15);
    const amountText = line.slice(15, 27).trim();
    const year = Number(line.slice(27, 31));
    if (!/^[0-9A-Z]{3}$/.test(code) || !/^-?\d+$/.test(amountText) || !Number.isInteger(year)) {
      throw new Error(`malformed finance item at line ${lineNo}: ${JSON.stringify(line)}`);
    }
    let unit = out.get(financeId);
    if (!unit) {
      unit = { amounts: new Map(), imputed: 0, reported: 0, years: new Set() };
      out.set(financeId, unit);
    }
    if (unit.amounts.has(code)) {
      throw new Error(`duplicate item ${code} for ${financeId} at line ${lineNo}`);
    }
    unit.amounts.set(code, Number(amountText));
    unit.years.add(year);
    if (line[31] === "I") unit.imputed++;
    if (line[31] === "R") unit.reported++;
  }
  return out;
}

/** Sums the unit's items into each FINANCE_MEASURES total; all NULL when it has no items. */
export function financeTotals(
  amounts: ReadonlyMap<string, number>,
): Record<FinanceMeasure, number | null> {
  const totals = {} as Record<FinanceMeasure, number | null>;
  for (const key of FINANCE_MEASURE_KEYS) {
    if (amounts.size === 0) {
      totals[key] = null;
      continue;
    }
    let sum = 0;
    for (const [code, amount] of amounts) if (FINANCE_MEASURES[key].test(code)) sum += amount;
    totals[key] = sum;
  }
  return totals;
}

/**
 * One row per county, city or township in the PID file, with its items summed. A unit with
 * items but no PID entry is an error (the file pair is inconsistent).
 */
export function buildFinanceRows(
  pid: ReadonlyMap<string, FinancePidEntry>,
  items: ReadonlyMap<string, FinanceItems>,
): FinanceUnitRow[] {
  for (const id of items.keys()) {
    if (!pid.has(id)) throw new Error(`finance items for ${id} have no PID entry`);
  }
  const rows: FinanceUnitRow[] = [];
  for (const entry of [...pid.values()].sort((a, b) => a.financeId.localeCompare(b.financeId))) {
    const unit = items.get(entry.financeId);
    const amounts = unit?.amounts ?? new Map<string, number>();
    const itemCount = amounts.size;
    const imputedCount = unit?.imputed ?? 0;
    const years = [...(unit?.years ?? [])];
    rows.push({
      finance_id: entry.financeId,
      fips_state: entry.financeId.slice(0, 2),
      unit_type: FINANCE_UNIT_TYPES[entry.financeId[2] as keyof typeof FINANCE_UNIT_TYPES],
      pid6: entry.financeId.slice(6),
      name: entry.name,
      fiscal_year_end: entry.fiscalYearEnd,
      data_year: years.length === 1 ? years[0]! : years.length ? Math.max(...years) : null,
      item_count: itemCount,
      imputed_item_count: imputedCount,
      reported_item_count: unit?.reported ?? 0,
      imputed: itemCount > 0 && imputedCount === itemCount,
      ...financeTotals(amounts),
    });
  }
  return rows;
}

export class FinanceInputError extends Error {}

/** Rows per POST /admin/census-finance/upsert. */
export const MAX_FINANCE_UPSERT_ROWS = 500;

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isAmount = (v: unknown): v is number | null => v === null || Number.isSafeInteger(v);

/** Validates one posted row; everything a caller sends is checked before anything is written. */
export function validateFinanceRow(raw: unknown): FinanceUnitRow {
  if (typeof raw !== "object" || raw === null) throw new FinanceInputError("row must be an object");
  const r = raw as Record<string, unknown>;
  const id = r["finance_id"];
  if (typeof id !== "string" || !FINANCE_ID.test(id)) {
    throw new FinanceInputError(
      `finance_id must be 12 digits with type 1-3: ${JSON.stringify(id)}`,
    );
  }
  const type = FINANCE_UNIT_TYPES[id[2] as keyof typeof FINANCE_UNIT_TYPES];
  if (r["fips_state"] !== id.slice(0, 2) || r["unit_type"] !== type || r["pid6"] !== id.slice(6)) {
    throw new FinanceInputError(`${id}: fips_state, unit_type and pid6 must match the finance id`);
  }
  const name = r["name"];
  if (typeof name !== "string" || name.trim() === "" || name.length > 200) {
    throw new FinanceInputError(`${id}: name must be a non-empty string`);
  }
  const fy = r["fiscal_year_end"];
  if (fy !== null && (typeof fy !== "string" || !/^\d{4}$/.test(fy))) {
    throw new FinanceInputError(`${id}: fiscal_year_end must be MMDD or null`);
  }
  const year = r["data_year"];
  if (
    year !== null &&
    (!Number.isInteger(year) || (year as number) < 1900 || (year as number) > 2100)
  ) {
    throw new FinanceInputError(`${id}: data_year must be a year or null`);
  }
  const items = r["item_count"];
  const imputedItems = r["imputed_item_count"];
  const reportedItems = r["reported_item_count"];
  if (
    !isCount(items) ||
    !isCount(imputedItems) ||
    !isCount(reportedItems) ||
    imputedItems + reportedItems > items
  ) {
    throw new FinanceInputError(
      `${id}: item_count, imputed_item_count and reported_item_count must be counts that fit`,
    );
  }
  if (r["imputed"] !== (items > 0 && imputedItems === items)) {
    throw new FinanceInputError(`${id}: imputed must be true exactly when every item is imputed`);
  }
  const totals = {} as Record<FinanceMeasure, number | null>;
  for (const key of FINANCE_MEASURE_KEYS) {
    const v = r[key];
    if (!isAmount(v) || (v === null) !== (items === 0)) {
      throw new FinanceInputError(
        `${id}: ${key} must be an integer (null only when item_count is 0)`,
      );
    }
    totals[key] = v;
  }
  return {
    finance_id: id,
    fips_state: id.slice(0, 2),
    unit_type: type,
    pid6: id.slice(6),
    name: name.trim(),
    fiscal_year_end: fy,
    data_year: year as number | null,
    item_count: items,
    imputed_item_count: imputedItems,
    reported_item_count: reportedItems,
    imputed: r["imputed"],
    ...totals,
  };
}

const D1_MAX_PARAMS = 100;
// snapshot_id, finance_id, 3 join keys, fips_state, unit_type, name, fiscal_year_end, data_year,
// item_count, imputed_item_count, reported_item_count, imputed, then the measures.
const FINANCE_PARAMS = 14 + FINANCE_MEASURE_KEYS.length;

function* chunk<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/**
 * Writes rows shaped from a snapshot of one of CENSUS_FINANCE_SOURCES. Every row with figures
 * must carry that source's survey year, so a file can't be loaded under the wrong year's
 * snapshot. Re-posting a row replaces it (same snapshot and finance id). Returns how many rows
 * were written and how many joined a government.
 */
export async function upsertCensusFinance(
  db: D1Database,
  snapshotId: number,
  rows: readonly FinanceUnitRow[],
): Promise<{ upserted: number; joined: number }> {
  const snap = await db
    .prepare(`SELECT source FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string }>();
  if (!snap) throw new FinanceInputError(`unknown snapshot ${snapshotId}`);
  if (!isCensusFinanceSource(snap.source)) {
    throw new FinanceInputError(
      `snapshot ${snapshotId} is ${snap.source}, not one of ${CENSUS_FINANCE_SOURCE_IDS.join(", ")}`,
    );
  }
  const year = CENSUS_FINANCE_SOURCES[snap.source].year;
  const wrongYear = rows.find((r) => r.data_year !== null && r.data_year !== year);
  if (wrongYear) {
    throw new FinanceInputError(
      `${wrongYear.finance_id}: data_year ${wrongYear.data_year} does not match ${snap.source} (${year})`,
    );
  }
  if (rows.length === 0) return { upserted: 0, joined: 0 };
  const ids = new Set(rows.map((r) => r.finance_id));
  if (ids.size !== rows.length) throw new FinanceInputError("duplicate finance_id in one request");

  const columns = [
    "snapshot_id",
    "finance_id",
    "government_id",
    "fips_state",
    "unit_type",
    "name",
    "fiscal_year_end",
    "data_year",
    "item_count",
    "imputed_item_count",
    "reported_item_count",
    "imputed",
    ...FINANCE_MEASURE_KEYS,
  ];
  const placeholder = `(?, ?, (SELECT g.id FROM governments g WHERE g.id = ? AND g.fips_state = ? AND g.gov_type = ?), ${Array(
    columns.length - 3,
  )
    .fill("?")
    .join(", ")})`;
  const updates = columns
    .filter((c) => c !== "snapshot_id" && c !== "finance_id")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const stmts: D1PreparedStatement[] = [];
  for (const c of chunk(rows, Math.floor(D1_MAX_PARAMS / FINANCE_PARAMS))) {
    const binds: (string | number | null)[] = [];
    for (const r of c) {
      binds.push(
        snapshotId,
        r.finance_id,
        r.pid6,
        r.fips_state,
        r.unit_type,
        r.fips_state,
        r.unit_type,
        r.name,
        r.fiscal_year_end,
        r.data_year,
        r.item_count,
        r.imputed_item_count,
        r.reported_item_count,
        r.imputed ? 1 : 0,
        ...FINANCE_MEASURE_KEYS.map((k) => r[k]),
      );
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO src_census_finance (${columns.join(", ")})
           VALUES ${c.map(() => placeholder).join(", ")}
           ON CONFLICT (snapshot_id, finance_id) DO UPDATE SET ${updates}
           RETURNING government_id`,
        )
        .bind(...binds),
    );
  }
  // RETURNING gives each written row's join, so the count needs no second (param-limited) read.
  const results = await db.batch<{ government_id: string | null }>(stmts);
  const joined = results.reduce(
    (n, r) => n + (r.results ?? []).filter((x) => x.government_id !== null).length,
    0,
  );
  return { upserted: rows.length, joined };
}

export interface CensusFinanceCoverage {
  gov_type: string;
  governments: number;
  /** Joined to a finance unit (the join rate). */
  with_finance: number;
  pct: number | null;
  pop_pct: number | null;
  /** Joined and the unit has figures (some PID units carry no item records). */
  with_figures: number;
  figures_pct: number | null;
  figures_pop_pct: number | null;
  with_revenue: number;
  with_expenditure: number;
  with_debt: number;
  imputed: number;
  imputed_pop_pct: number | null;
}

/** One loaded snapshot of a Census finance source, with its own join counts. */
export interface CensusFinanceSnapshotStatus {
  source: CensusFinanceSource;
  /** The survey year (CENSUS_FINANCE_SOURCES). */
  year: number;
  id: number;
  sha256: string;
  fetched_at: string;
  r2_key: string;
  /** Null while a load is running or stopped partway. */
  row_count: number | null;
  rows: number;
  joined_rows: number;
  /** Finance units of types 1-3 that matched no government (diagnostic). */
  unjoined_rows: number;
  /** Active governments joined to a row of this snapshot, by count and population. */
  governments: number;
  pct: number | null;
  pop_pct: number | null;
}

export interface CensusFinanceStatus {
  /**
   * One per source with rows, oldest survey year first: the newest snapshot whose load finished
   * (row_count set), else the newest with any rows.
   */
  snapshots: CensusFinanceSnapshotStatus[];
  /**
   * Over active governments, each counted once with its latest data year across `snapshots`
   * (a row without figures counts only when the government has no row with figures); `all`
   * first, then one row per type.
   */
  coverage: CensusFinanceCoverage[];
  /** Active governments by the data year their latest figures come from. */
  latest_year: { data_year: number | null; governments: number; pop_pct: number | null }[];
  amounts_in: "thousands of dollars";
  caution: readonly string[];
}

const COVERAGE_COLUMNS = `COUNT(*) governments, COUNT(f.government_id) with_finance,
  ROUND(100.0 * COUNT(f.government_id) / COUNT(*), 1) pct,
  COALESCE(SUM(f.item_count > 0), 0) with_figures,
  ROUND(100.0 * SUM(f.item_count > 0) / COUNT(*), 1) figures_pct,
  ROUND(100.0 * SUM(CASE WHEN f.item_count > 0 THEN g.population ELSE 0 END)
        / NULLIF(SUM(g.population), 0), 1) figures_pop_pct,
  ROUND(100.0 * SUM(CASE WHEN f.government_id IS NOT NULL THEN g.population ELSE 0 END)
        / NULLIF(SUM(g.population), 0), 1) pop_pct,
  COALESCE(SUM(f.total_revenue > 0), 0) with_revenue,
  COALESCE(SUM(f.total_expenditure > 0), 0) with_expenditure,
  COALESCE(SUM(f.debt_outstanding > 0), 0) with_debt,
  COALESCE(SUM(f.imputed = 1), 0) imputed,
  ROUND(100.0 * SUM(CASE WHEN f.imputed = 1 THEN g.population ELSE 0 END)
        / NULLIF(SUM(g.population), 0), 1) imputed_pop_pct`;

/**
 * Read-only: per-snapshot join counts, and coverage by count and population (active
 * governments) with revenue, spending and debt counts and the imputed share, taking each
 * government's latest data year. Several finance units of one snapshot never point at one
 * government (government_id comes from the unique PID6), so each snapshot's join is one-to-one.
 */
export async function censusFinanceStatus(db: D1Database): Promise<CensusFinanceStatus> {
  const base: Pick<CensusFinanceStatus, "amounts_in" | "caution"> = {
    amounts_in: "thousands of dollars",
    caution: CENSUS_FINANCE_CAUTION,
  };
  const candidates = await db
    .prepare(
      `SELECT s.source, s.id, s.sha256, s.fetched_at, s.r2_key, s.row_count FROM source_snapshots s
       WHERE s.id IN (SELECT DISTINCT snapshot_id FROM src_census_finance)
       ORDER BY s.row_count IS NOT NULL DESC, s.id DESC`,
    )
    .all<{
      source: string;
      id: number;
      sha256: string;
      fetched_at: string;
      r2_key: string;
      row_count: number | null;
    }>();
  const chosen = new Map<CensusFinanceSource, NonNullable<typeof candidates.results>[number]>();
  for (const s of candidates.results ?? []) {
    if (isCensusFinanceSource(s.source) && !chosen.has(s.source)) chosen.set(s.source, s);
  }
  if (chosen.size === 0) return { ...base, snapshots: [], coverage: [], latest_year: [] };
  const picked = [...chosen.entries()].sort(
    ([a], [b]) => CENSUS_FINANCE_SOURCES[a].year - CENSUS_FINANCE_SOURCES[b].year,
  );
  const ids = picked.map(([, s]) => s.id);
  const inIds = ids.map((_, i) => `?${i + 1}`).join(", ");
  // Each government's latest data year; a row without figures (data_year NULL) sorts last.
  const latest = `WITH latest AS (
      SELECT * FROM (
        SELECT f.*, ROW_NUMBER() OVER (PARTITION BY f.government_id
          ORDER BY f.data_year IS NULL, f.data_year DESC, f.snapshot_id DESC) rn
        FROM src_census_finance f
        WHERE f.government_id IS NOT NULL AND f.snapshot_id IN (${inIds})
      ) WHERE rn = 1)`;
  const from = `FROM governments g LEFT JOIN latest f ON f.government_id = g.id WHERE g.is_active = 1`;
  const [perSnapshot, coverage, byYear] = await db.batch([
    db
      .prepare(
        `SELECT f.snapshot_id, COUNT(*) rows, COUNT(f.government_id) joined_rows,
           COUNT(g.id) governments,
           ROUND(100.0 * COUNT(g.id) / (SELECT COUNT(*) FROM governments WHERE is_active = 1), 1) pct,
           ROUND(100.0 * COALESCE(SUM(g.population), 0)
                 / NULLIF((SELECT SUM(population) FROM governments WHERE is_active = 1), 0), 1) pop_pct
         FROM src_census_finance f
         LEFT JOIN governments g ON g.id = f.government_id AND g.is_active = 1
         WHERE f.snapshot_id IN (${inIds}) GROUP BY f.snapshot_id`,
      )
      .bind(...ids),
    db
      .prepare(
        `${latest}
         SELECT 'all' gov_type, ${COVERAGE_COLUMNS} ${from}
         UNION ALL
         SELECT * FROM (SELECT g.gov_type, ${COVERAGE_COLUMNS} ${from} GROUP BY g.gov_type
                        ORDER BY g.gov_type)`,
      )
      .bind(...ids),
    db
      .prepare(
        `${latest}
         SELECT f.data_year, COUNT(*) governments,
           ROUND(100.0 * SUM(g.population)
                 / NULLIF((SELECT SUM(population) FROM governments WHERE is_active = 1), 0), 1) pop_pct
         FROM governments g JOIN latest f ON f.government_id = g.id WHERE g.is_active = 1
         GROUP BY f.data_year ORDER BY f.data_year IS NULL, f.data_year`,
      )
      .bind(...ids),
  ]);
  type Counts = Pick<
    CensusFinanceSnapshotStatus,
    "rows" | "joined_rows" | "governments" | "pct" | "pop_pct"
  > & { snapshot_id: number };
  const counts = new Map(((perSnapshot?.results ?? []) as Counts[]).map((r) => [r.snapshot_id, r]));
  return {
    ...base,
    snapshots: picked.map(([source, s]) => {
      const c = counts.get(s.id);
      const rows = c?.rows ?? 0;
      const joined = c?.joined_rows ?? 0;
      return {
        source,
        year: CENSUS_FINANCE_SOURCES[source].year,
        id: s.id,
        sha256: s.sha256,
        fetched_at: s.fetched_at,
        r2_key: s.r2_key,
        row_count: s.row_count,
        rows,
        joined_rows: joined,
        unjoined_rows: rows - joined,
        governments: c?.governments ?? 0,
        pct: c?.pct ?? null,
        pop_pct: c?.pop_pct ?? null,
      };
    }),
    coverage: (coverage?.results ?? []) as CensusFinanceCoverage[],
    latest_year: (byYear?.results ?? []) as CensusFinanceStatus["latest_year"],
  };
}
