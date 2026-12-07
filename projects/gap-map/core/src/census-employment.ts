/**
 * Census of Governments employment and payroll (migration 0029). Each Census employment
 * individual unit file is stored raw in R2 as one of CENSUS_EMPLOYMENT_SOURCES (registered in
 * sources.ts); a script (scripts/load-census-employment.mjs --source ...) unzips it, shapes it
 * with the parsers here and posts the rows to POST /admin/census-employment/upsert, which writes
 * `src_census_employment` keyed on the snapshot. One row per unit and function code: headcount
 * and March payroll, which are aggregates only (the file has no person-level data). Only
 * counties, cities and townships (unit type digit 1-3) are kept.
 *
 * Join: the file's 14-character legacy unit id is the same id as `governments.census_gid`, and
 * its new 6-digit unit id (PID6) is `governments.id`. A row is linked to a government only when
 * both agree (`explainEmploymentJoin` gives the reason for every unit that does not).
 * @module
 */

/**
 * Every Census employment unit file we load: source id (sources.ts SOURCES and
 * `source_snapshots.source`) → survey year and the zip members the loader reads. Record layouts
 * are from "2022 COG-E Individual Unit File Tech Doc.pdf" sections 1.1 and 1.2 (in the zip).
 */
export const CENSUS_EMPLOYMENT_SOURCES = {
  census_employment_2022: {
    year: 2022,
    files: { data: "22empst.txt", ids: "22empid.txt" },
  },
} as const;

export type CensusEmploymentSource = keyof typeof CENSUS_EMPLOYMENT_SOURCES;
export const CENSUS_EMPLOYMENT_SOURCE_IDS = Object.keys(
  CENSUS_EMPLOYMENT_SOURCES,
) as CensusEmploymentSource[];

export function isCensusEmploymentSource(value: string): value is CensusEmploymentSource {
  return Object.prototype.hasOwnProperty.call(CENSUS_EMPLOYMENT_SOURCES, value);
}

/**
 * Census's disclaimer, quoted verbatim from "2022 COG-E Individual Unit File Disclaimer.pdf" in
 * the source zip: the opening statement, the request, then each cautionary statement. Census asks
 * that the statements be included with any release of the unit data; docs/data-card.md quotes
 * them (a test keeps the two identical) and the status route returns them.
 */
export const CENSUS_EMPLOYMENT_DISCLAIMER = [
  "The individual unit data are reviewed and edited by the U.S. Census Bureau solely with the purpose of creating the most accurate estimates at the state and type of government level, and should not be viewed as an accurate time series for any individual unit.",
  "If these data are released to others, you may cite the U.S. Census Bureau as the source of the original data only; however, the following reliability and cautionary statements should be included with the release:",
  "The Census Bureau has not reviewed the individual unit data as separate time series, therefore caution must be exercised in their use and interpretation.",
  "Data users who create their own estimates using data from these individual unit files should cite the U.S. Census Bureau as the source of the original data only. The Census Bureau has not sanctioned, conducted, or reviewed any analysis using these estimates. Conclusions drawn from any analysis of this data are the sole responsibility of the performing party.",
  "Although every effort is made in all phases of collection, processing, and tabulation/estimation to minimize errors, the sample data are subject to non-sampling errors (such as inability to obtain data for every variable from all units in the sample, inaccuracies in classification, response errors, misinterpretation of questions, mistakes in keying and coding, and coverage errors). These same errors may be evident in census collections and may affect the Census of Governments data (years ending in a ‘2’ or ‘7’), which are used to adjust the sample during the estimation phase and used in the imputation process.",
  "A discussion of the methodology and processing used for the Survey of Public Employment & Payroll can be found at: https://www.census.gov/programs-surveys/apes/technical-documentation/methodology.html",
  "Tables explaining the contents of the text-based files and the excel worksheet are contained in the individual unit file technical documentation (2022 COG-E Individual Unit File Tech Doc.pdf).",
  "The Census Bureau recommends that any results based on these data should include cautionary statement concerning the data limitations and the potential influences of sampling and non-sampling errors, as noted above.",
] as const;

/** Unit type digit (third character of the unit id, tech doc 2.2) → `governments.gov_type`. */
export const EMPLOYMENT_UNIT_TYPES = { "1": "county", "2": "municipal", "3": "township" } as const;
export type EmploymentUnitType = (typeof EMPLOYMENT_UNIT_TYPES)[keyof typeof EMPLOYMENT_UNIT_TYPES];

/** Item codes (functional categories), tech doc section 2.3. `000` is the unit total. */
export const EMPLOYMENT_FUNCTIONS = {
  "000": "Total - All Government Employment Functions",
  "023": "Financial Administration",
  "029": "Other Government Administration",
  "025": "Judicial and Legal",
  "062": "Police Protection - Persons with Power of Arrest",
  "162": "Police Protection - Other",
  "024": "Fire Protection - Firefighters",
  "124": "Fire Protection - Other",
  "005": "Corrections",
  "044": "Highways",
  "001": "Air Transportation",
  "087": "Sea and Inland Port Facilities",
  "079": "Public Welfare",
  "032": "Health",
  "040": "Hospitals",
  "022": "Social Insurance Administration",
  "081": "Solid Waste Management",
  "080": "Sewerage",
  "061": "Parks and Recreation",
  "050": "Housing and Community Development",
  "059": "Natural Resources",
  "091": "Water Supply",
  "092": "Electric Power",
  "093": "Gas Supply",
  "094": "Transit",
  "012": "Education - Elementary and Secondary Instructional",
  "112": "Education - Elementary and Secondary Other",
  "018": "Education - Higher Education Instructional",
  "016": "Education - Higher Education Other",
  "021": "Education - Other",
  "052": "Libraries",
  "090": "State liquor stores",
  "089": "All other and unallocable",
} as const;
export type EmploymentFunctionCode = keyof typeof EMPLOYMENT_FUNCTIONS;
export const TOTAL_FUNCTION_CODE = "000";

export function isEmploymentFunction(code: string): code is EmploymentFunctionCode {
  return Object.prototype.hasOwnProperty.call(EMPLOYMENT_FUNCTIONS, code);
}

/**
 * Every data flag in tech doc section 2.4: 2.4.1 lists the reported flags, 2.4.2 the imputed
 * ones. A blank flag is not in the tech doc; the file has blank flags beside real values (whole
 * units with no flags at all), so a blank is stored as NULL and counted as `unflagged`, neither
 * reported nor imputed.
 */
export const EMPLOYMENT_FLAGS = {
  C: {
    kind: "reported",
    label: "Analyst corrected reported data without contacting the respondent",
  },
  K: { kind: "reported", label: "Analyst corrected improperly keyed data from the questionnaire" },
  R: { kind: "reported", label: "Reported by the respondent (or compiled from its own reports)" },
  T: { kind: "reported", label: "Reported totals pro-rated on the prior year distribution" },
  U: { kind: "reported", label: "Analyst obtained correct data from the respondent" },
  V: { kind: "reported", label: "Analyst verified the data with the respondent" },
  Z: { kind: "reported", label: "Sum of state agencies or of function codes" },
  A: { kind: "imputed", label: "Computer-fixed from prior year factors or state averages" },
  B: {
    kind: "imputed",
    label: "From a report or administrative source, without respondent contact",
  },
  D: { kind: "imputed", label: "From a website, without respondent contact" },
  G: { kind: "imputed", label: "Prior year data grown by similar responding units' growth" },
  J: { kind: "imputed", label: "Partially reported; pro-rated from prior year or cell medians" },
  P: { kind: "imputed", label: "From a randomly chosen similar donor, per capita adjusted" },
  Q: { kind: "imputed", label: "Growth rate applied to a prior year flagged P" },
  X: { kind: "imputed", label: "Analyst-created value without contacting the respondent" },
} as const;
export type EmploymentFlag = keyof typeof EMPLOYMENT_FLAGS;
export type EmploymentFlagKind = "reported" | "imputed" | "unflagged";

export function isEmploymentFlag(value: string): value is EmploymentFlag {
  return Object.prototype.hasOwnProperty.call(EMPLOYMENT_FLAGS, value);
}

/** reported / imputed per EMPLOYMENT_FLAGS; null (a blank flag) is `unflagged`. */
export function employmentFlagKind(flag: EmploymentFlag | null): EmploymentFlagKind {
  return flag === null ? "unflagged" : EMPLOYMENT_FLAGS[flag].kind;
}

const flagsOfKind = (kind: EmploymentFlagKind) =>
  (Object.keys(EMPLOYMENT_FLAGS) as EmploymentFlag[]).filter(
    (f) => EMPLOYMENT_FLAGS[f].kind === kind,
  );

/** SQL classifying a flag column, generated from EMPLOYMENT_FLAGS (letters are A-Z only). */
export function employmentFlagKindSql(column: string): string {
  const list = (kind: EmploymentFlagKind) =>
    flagsOfKind(kind)
      .map((f) => `'${f}'`)
      .join(", ");
  return `CASE WHEN ${column} IS NULL THEN 'unflagged' WHEN ${column} IN (${list("reported")}) THEN 'reported' WHEN ${column} IN (${list("imputed")}) THEN 'imputed' END`;
}

/** The four value columns, each with its flag column `<name>_flag`. */
export const EMPLOYMENT_VALUES = [
  "ft_employees",
  "ft_payroll",
  "pt_employees",
  "pt_payroll",
] as const;
export type EmploymentValue = (typeof EMPLOYMENT_VALUES)[number];

/** One shaped row, as the loader posts it. Payroll is whole dollars for March (31-day month). */
export type EmploymentRow = {
  unit_id: string;
  pid6: string;
  unit_type: EmploymentUnitType;
  name: string;
  function_code: EmploymentFunctionCode;
} & Record<EmploymentValue, number> &
  Record<`${EmploymentValue}_flag`, EmploymentFlag | null>;

/** Legacy 14-character unit id of a kept type: state, type 1-3, county, unit, supplement, sub. */
const UNIT_ID = /^\d{2}[123]\d{11}$/;
const PID6 = /^\d{6}$/;

export interface EmploymentIdEntry {
  unitId: string;
  pid6: string;
  name: string;
}

/**
 * 22empid.txt (213 characters, tech doc 1.2): unit id 1-14, name of government 15-78, new
 * individual unit id 208-213. Only counties, cities and townships are returned. Throws on a kept
 * unit with a malformed PID6 or listed twice.
 */
export function parseEmploymentIds(text: string): Map<string, EmploymentIdEntry> {
  const out = new Map<string, EmploymentIdEntry>();
  let lineNo = 0;
  for (const raw of text.split("\n")) {
    lineNo++;
    const line = raw.replace(/\r$/, "");
    const unitId = line.slice(0, 14);
    if (!UNIT_ID.test(unitId)) continue;
    const pid6 = line.slice(207, 213);
    const name = line.slice(14, 78).trim();
    if (!PID6.test(pid6) || name === "") {
      throw new Error(`malformed unit id record at line ${lineNo}: ${JSON.stringify(line)}`);
    }
    if (out.has(unitId)) throw new Error(`unit ${unitId} listed twice at line ${lineNo}`);
    out.set(unitId, { unitId, pid6, name });
  }
  return out;
}

export interface EmploymentDataRecord {
  unitId: string;
  pid6: string;
  functionCode: EmploymentFunctionCode;
  values: Record<EmploymentValue, number>;
  flags: Record<EmploymentValue, EmploymentFlag | null>;
}

/** 1-based positions from tech doc 1.1: [value start, value end, flag position]. */
const VALUE_FIELDS: Record<EmploymentValue, [number, number, number]> = {
  ft_employees: [21, 30, 32],
  ft_payroll: [33, 44, 46],
  pt_employees: [47, 56, 58],
  pt_payroll: [59, 70, 72],
};

/**
 * 22empst.txt (80 characters, tech doc 1.1): unit id 1-14, item code 18-20, then each value and
 * its flag (VALUE_FIELDS), new unit id 75-80. Only types 1-3 are kept. Throws on a malformed
 * record of a kept unit, an unknown function code or flag, or a duplicate (unit, function), rather
 * than loading a wrong number.
 */
export function parseEmploymentData(text: string): EmploymentDataRecord[] {
  const out: EmploymentDataRecord[] = [];
  const seen = new Set<string>();
  let lineNo = 0;
  for (const raw of text.split("\n")) {
    lineNo++;
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") continue;
    const unitId = line.slice(0, 14);
    if (!UNIT_ID.test(unitId)) continue;
    const bad = (why: string) => new Error(`${why} at line ${lineNo}: ${JSON.stringify(line)}`);
    if (line.length !== 80) throw bad("record is not 80 characters");
    const functionCode = line.slice(17, 20);
    if (!isEmploymentFunction(functionCode)) throw bad(`unknown function code ${functionCode}`);
    const pid6 = line.slice(74, 80);
    if (!PID6.test(pid6)) throw bad("malformed new unit id");
    const values = {} as Record<EmploymentValue, number>;
    const flags = {} as Record<EmploymentValue, EmploymentFlag | null>;
    for (const key of EMPLOYMENT_VALUES) {
      const [start, end, flagAt] = VALUE_FIELDS[key];
      const text = line.slice(start - 1, end).trim();
      if (!/^\d+$/.test(text)) throw bad(`${key} is not a whole number`);
      const value = Number(text);
      if (!Number.isSafeInteger(value)) throw bad(`${key} is too large`);
      const flag = line[flagAt - 1] ?? " ";
      if (flag !== " " && !isEmploymentFlag(flag)) throw bad(`unknown ${key} flag ${flag}`);
      values[key] = value;
      flags[key] = flag === " " ? null : flag;
    }
    const key = `${unitId}:${functionCode}`;
    if (seen.has(key)) throw bad(`duplicate function ${functionCode} for ${unitId}`);
    seen.add(key);
    out.push({ unitId, pid6, functionCode, values, flags });
  }
  return out;
}

/**
 * One row per (unit, function) of a county, city or township, named from the id file, ordered by
 * unit id and function code. A data record whose unit is missing from the id file, or whose new
 * unit id differs from the id file's, is an error (the file pair is inconsistent).
 */
export function buildEmploymentRows(
  ids: ReadonlyMap<string, EmploymentIdEntry>,
  records: readonly EmploymentDataRecord[],
): EmploymentRow[] {
  const rows: EmploymentRow[] = records.map((r) => {
    const id = ids.get(r.unitId);
    if (!id) throw new Error(`employment data for ${r.unitId} has no id record`);
    if (id.pid6 !== r.pid6) {
      throw new Error(`${r.unitId}: new unit id ${r.pid6} in the data, ${id.pid6} in the id file`);
    }
    return {
      unit_id: r.unitId,
      pid6: r.pid6,
      unit_type: EMPLOYMENT_UNIT_TYPES[r.unitId[2] as keyof typeof EMPLOYMENT_UNIT_TYPES],
      name: id.name,
      function_code: r.functionCode,
      ft_employees: r.values.ft_employees,
      ft_employees_flag: r.flags.ft_employees,
      ft_payroll: r.values.ft_payroll,
      ft_payroll_flag: r.flags.ft_payroll,
      pt_employees: r.values.pt_employees,
      pt_employees_flag: r.flags.pt_employees,
      pt_payroll: r.values.pt_payroll,
      pt_payroll_flag: r.flags.pt_payroll,
    };
  });
  return rows.sort((a, b) =>
    a.unit_id === b.unit_id
      ? a.function_code.localeCompare(b.function_code)
      : a.unit_id.localeCompare(b.unit_id),
  );
}

export type EmploymentUnjoinedReason =
  /** No government has this PID6 as its id, and none has this unit id as its census_gid. */
  | "not_in_directory"
  /** A government has this PID6 as its id but a different census_gid. */
  | "pid6_has_other_census_gid"
  /** A government has this unit id as its census_gid but a different id. */
  | "census_gid_on_other_government";

export interface EmploymentJoinReport {
  units: number;
  joined: number;
  unjoined: {
    unit_id: string;
    pid6: string;
    reason: EmploymentUnjoinedReason;
    /** The other government's census_gid or id, for the two mismatch reasons. */
    detail: string | null;
  }[];
}

/**
 * The join upsertCensusEmployment makes (government id = PID6 AND census_gid = unit id), done
 * offline against a list of governments, with a reason for every unit that does not join. For
 * the dry run; the live join is made in SQL.
 */
export function explainEmploymentJoin(
  units: readonly { unit_id: string; pid6: string }[],
  governments: readonly { id: string; census_gid: string | null }[],
): EmploymentJoinReport {
  const byId = new Map(governments.map((g) => [g.id, g]));
  const byGid = new Map(
    governments.filter((g) => g.census_gid).map((g) => [g.census_gid as string, g]),
  );
  const distinct = new Map(units.map((u) => [u.unit_id, u.pid6]));
  const report: EmploymentJoinReport = { units: distinct.size, joined: 0, unjoined: [] };
  for (const [unit_id, pid6] of [...distinct].sort(([a], [b]) => a.localeCompare(b))) {
    const gov = byId.get(pid6);
    if (gov && gov.census_gid === unit_id) {
      report.joined++;
      continue;
    }
    const other = byGid.get(unit_id);
    if (gov) {
      report.unjoined.push({
        unit_id,
        pid6,
        reason: "pid6_has_other_census_gid",
        detail: gov.census_gid,
      });
    } else if (other) {
      report.unjoined.push({
        unit_id,
        pid6,
        reason: "census_gid_on_other_government",
        detail: other.id,
      });
    } else {
      report.unjoined.push({ unit_id, pid6, reason: "not_in_directory", detail: null });
    }
  }
  return report;
}

export class EmploymentInputError extends Error {}

/** Rows per POST /admin/census-employment/upsert. */
export const MAX_EMPLOYMENT_UPSERT_ROWS = 1000;

/** Validates one posted row; everything a caller sends is checked before anything is written. */
export function validateEmploymentRow(raw: unknown): EmploymentRow {
  if (typeof raw !== "object" || raw === null) {
    throw new EmploymentInputError("row must be an object");
  }
  const r = raw as Record<string, unknown>;
  const id = r["unit_id"];
  if (typeof id !== "string" || !UNIT_ID.test(id)) {
    throw new EmploymentInputError(
      `unit_id must be 14 digits with type 1-3: ${JSON.stringify(id)}`,
    );
  }
  const type = EMPLOYMENT_UNIT_TYPES[id[2] as keyof typeof EMPLOYMENT_UNIT_TYPES];
  if (r["unit_type"] !== type) {
    throw new EmploymentInputError(`${id}: unit_type must be ${type}`);
  }
  const pid6 = r["pid6"];
  if (typeof pid6 !== "string" || !PID6.test(pid6)) {
    throw new EmploymentInputError(`${id}: pid6 must be 6 digits`);
  }
  const name = r["name"];
  if (typeof name !== "string" || name.trim() === "" || name.length > 200) {
    throw new EmploymentInputError(`${id}: name must be a non-empty string`);
  }
  const fn = r["function_code"];
  if (typeof fn !== "string" || !isEmploymentFunction(fn)) {
    throw new EmploymentInputError(`${id}: unknown function_code ${JSON.stringify(fn)}`);
  }
  const row = {
    unit_id: id,
    pid6,
    unit_type: type,
    name: name.trim(),
    function_code: fn,
  } as EmploymentRow;
  for (const key of EMPLOYMENT_VALUES) {
    const v = r[key];
    if (!Number.isSafeInteger(v) || (v as number) < 0) {
      throw new EmploymentInputError(`${id} ${fn}: ${key} must be a whole number`);
    }
    const flag = r[`${key}_flag`];
    if (flag !== null && (typeof flag !== "string" || !isEmploymentFlag(flag))) {
      throw new EmploymentInputError(
        `${id} ${fn}: ${key}_flag must be null or one of ${Object.keys(EMPLOYMENT_FLAGS).join(" ")}`,
      );
    }
    row[key] = v as number;
    row[`${key}_flag`] = flag;
  }
  return row;
}

const D1_MAX_PARAMS = 100;
// snapshot_id, unit_id, the 2 join keys, pid6, unit_type, name, function_code, 4 values + 4 flags.
const EMPLOYMENT_PARAMS = 16;

function* chunk<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/**
 * Writes rows shaped from a snapshot of one of CENSUS_EMPLOYMENT_SOURCES. Re-posting a row
 * replaces it (same snapshot, unit and function). Returns how many rows were written and how
 * many joined a government.
 */
export async function upsertCensusEmployment(
  db: D1Database,
  snapshotId: number,
  rows: readonly EmploymentRow[],
): Promise<{ upserted: number; joined: number }> {
  const snap = await db
    .prepare(`SELECT source FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string }>();
  if (!snap) throw new EmploymentInputError(`unknown snapshot ${snapshotId}`);
  if (!isCensusEmploymentSource(snap.source)) {
    throw new EmploymentInputError(
      `snapshot ${snapshotId} is ${snap.source}, not one of ${CENSUS_EMPLOYMENT_SOURCE_IDS.join(", ")}`,
    );
  }
  if (rows.length === 0) return { upserted: 0, joined: 0 };
  const keys = new Set(rows.map((r) => `${r.unit_id}:${r.function_code}`));
  if (keys.size !== rows.length) {
    throw new EmploymentInputError("duplicate (unit_id, function_code) in one request");
  }
  const pids = new Map<string, string>();
  for (const r of rows) {
    const seen = pids.get(r.unit_id);
    if (seen !== undefined && seen !== r.pid6) {
      throw new EmploymentInputError(`${r.unit_id}: rows disagree on pid6`);
    }
    pids.set(r.unit_id, r.pid6);
  }

  const columns = [
    "snapshot_id",
    "unit_id",
    "government_id",
    "pid6",
    "unit_type",
    "name",
    "function_code",
    ...EMPLOYMENT_VALUES.flatMap((k) => [k, `${k}_flag`]),
  ];
  const placeholder = `(?, ?, (SELECT g.id FROM governments g WHERE g.id = ? AND g.census_gid = ?), ${Array(
    columns.length - 3,
  )
    .fill("?")
    .join(", ")})`;
  const updates = columns
    .filter((c) => c !== "snapshot_id" && c !== "unit_id" && c !== "function_code")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const stmts: D1PreparedStatement[] = [];
  for (const c of chunk(rows, Math.floor(D1_MAX_PARAMS / EMPLOYMENT_PARAMS))) {
    const binds: (string | number | null)[] = [];
    for (const r of c) {
      binds.push(
        snapshotId,
        r.unit_id,
        r.pid6,
        r.unit_id,
        r.pid6,
        r.unit_type,
        r.name,
        r.function_code,
        ...EMPLOYMENT_VALUES.flatMap((k) => [r[k], r[`${k}_flag`]]),
      );
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO src_census_employment (${columns.join(", ")})
           VALUES ${c.map(() => placeholder).join(", ")}
           ON CONFLICT (snapshot_id, unit_id, function_code) DO UPDATE SET ${updates}
           RETURNING government_id`,
        )
        .bind(...binds),
    );
  }
  const results = await db.batch<{ government_id: string | null }>(stmts);
  const joined = results.reduce(
    (n, r) => n + (r.results ?? []).filter((x) => x.government_id !== null).length,
    0,
  );
  return { upserted: rows.length, joined };
}

export interface CensusEmploymentCoverage {
  gov_type: string;
  governments: number;
  /** Active governments joined to a unit total (function 000) row: the join rate. */
  with_employment: number;
  pct: number | null;
  pop_pct: number | null;
}

/** How the unit total (000) rows' values are flagged, per value column. */
export interface CensusEmploymentFlagShare {
  value: EmploymentValue;
  rows: number;
  reported: number;
  imputed: number;
  unflagged: number;
  reported_pct: number | null;
  imputed_pct: number | null;
}

export interface CensusEmploymentSnapshotStatus {
  source: CensusEmploymentSource;
  year: number;
  id: number;
  sha256: string;
  fetched_at: string;
  r2_key: string;
  /** Null while a load is running or stopped partway. */
  row_count: number | null;
  rows: number;
  /** Units (distinct unit ids) and how many of them joined a government. */
  units: number;
  joined_units: number;
  unjoined_units: number;
  function_codes: number;
  /** Over the unit total (000) rows of this snapshot. */
  total_row_flags: CensusEmploymentFlagShare[];
}

export interface CensusEmploymentStatus {
  /** One per source with rows: the newest finished load, else the newest with any rows. */
  snapshots: CensusEmploymentSnapshotStatus[];
  /** Over active governments, for the newest survey year in `snapshots`; `all` first. */
  coverage: CensusEmploymentCoverage[];
  payroll_in: "whole dollars, March (31-day month)";
  disclaimer: readonly string[];
}

/**
 * Read-only: per-snapshot row, unit and join counts, how the unit totals are flagged (reported,
 * imputed, unflagged), and coverage of active governments by count and population.
 */
export async function censusEmploymentStatus(db: D1Database): Promise<CensusEmploymentStatus> {
  const base: Pick<CensusEmploymentStatus, "payroll_in" | "disclaimer"> = {
    payroll_in: "whole dollars, March (31-day month)",
    disclaimer: CENSUS_EMPLOYMENT_DISCLAIMER,
  };
  const candidates = await db
    .prepare(
      `SELECT s.source, s.id, s.sha256, s.fetched_at, s.r2_key, s.row_count FROM source_snapshots s
       WHERE s.source IN (${CENSUS_EMPLOYMENT_SOURCE_IDS.map((id) => `'${id}'`).join(", ")})
         AND EXISTS (SELECT 1 FROM src_census_employment e WHERE e.snapshot_id = s.id)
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
  type Snap = NonNullable<typeof candidates.results>[number];
  const chosen = new Map<CensusEmploymentSource, Snap>();
  for (const s of candidates.results ?? []) {
    if (isCensusEmploymentSource(s.source) && !chosen.has(s.source)) chosen.set(s.source, s);
  }
  if (chosen.size === 0) return { ...base, snapshots: [], coverage: [] };
  const picked = [...chosen.entries()].sort(
    ([a], [b]) => CENSUS_EMPLOYMENT_SOURCES[a].year - CENSUS_EMPLOYMENT_SOURCES[b].year,
  );

  const totalFlagColumns = EMPLOYMENT_VALUES.map((k) => {
    const kind = `(${employmentFlagKindSql(`${k}_flag`)})`;
    const of = (want: EmploymentFlagKind) =>
      `SUM(CASE WHEN function_code = '${TOTAL_FUNCTION_CODE}' THEN ${kind} = '${want}' END) ${k}_${want}`;
    return [of("reported"), of("imputed"), of("unflagged")].join(", ");
  }).join(",\n           ");
  const perSnapshot = picked.map(([, s]) =>
    db
      .prepare(
        `SELECT COUNT(*) rows, COUNT(DISTINCT unit_id) units,
           COUNT(DISTINCT CASE WHEN government_id IS NOT NULL THEN unit_id END) joined_units,
           COUNT(DISTINCT function_code) function_codes,
           SUM(function_code = '${TOTAL_FUNCTION_CODE}') total_rows,
           ${totalFlagColumns}
         FROM src_census_employment WHERE snapshot_id = ?`,
      )
      .bind(s.id),
  );
  const newest = picked[picked.length - 1]![1].id;
  const coverageColumns = `COUNT(*) governments, COUNT(e.government_id) with_employment,
    ROUND(100.0 * COUNT(e.government_id) / COUNT(*), 1) pct,
    ROUND(100.0 * SUM(CASE WHEN e.government_id IS NOT NULL THEN g.population ELSE 0 END)
          / NULLIF(SUM(g.population), 0), 1) pop_pct`;
  const from = `FROM governments g LEFT JOIN src_census_employment e
    ON e.government_id = g.id AND e.snapshot_id = ?1 AND e.function_code = '${TOTAL_FUNCTION_CODE}'
    WHERE g.is_active = 1`;
  const coverage = db
    .prepare(
      `SELECT 'all' gov_type, ${coverageColumns} ${from}
       UNION ALL
       SELECT * FROM (SELECT g.gov_type, ${coverageColumns} ${from} GROUP BY g.gov_type
                      ORDER BY g.gov_type)`,
    )
    .bind(newest);
  const results = await db.batch([...perSnapshot, coverage]);
  const pct = (n: number, d: number) => (d > 0 ? Math.round((1000 * n) / d) / 10 : null);
  return {
    ...base,
    snapshots: picked.map(([source, s], i) => {
      const c = (results[i]?.results?.[0] ?? {}) as Record<string, number | null>;
      const num = (k: string) => Number(c[k] ?? 0);
      const units = num("units");
      const joinedUnits = num("joined_units");
      const totalRows = num("total_rows");
      return {
        source,
        year: CENSUS_EMPLOYMENT_SOURCES[source].year,
        id: s.id,
        sha256: s.sha256,
        fetched_at: s.fetched_at,
        r2_key: s.r2_key,
        row_count: s.row_count,
        rows: num("rows"),
        units,
        joined_units: joinedUnits,
        unjoined_units: units - joinedUnits,
        function_codes: num("function_codes"),
        total_row_flags: EMPLOYMENT_VALUES.map((value) => ({
          value,
          rows: totalRows,
          reported: num(`${value}_reported`),
          imputed: num(`${value}_imputed`),
          unflagged: num(`${value}_unflagged`),
          reported_pct: pct(num(`${value}_reported`), totalRows),
          imputed_pct: pct(num(`${value}_imputed`), totalRows),
        })),
      };
    }),
    coverage: (results[picked.length]?.results ?? []) as CensusEmploymentCoverage[],
  };
}
