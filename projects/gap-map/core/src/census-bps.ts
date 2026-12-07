/**
 * Census Building Permits Survey (BPS, migration 0030): new residential units authorized by
 * building permits, per permit-issuing place and per county. Public domain
 * (census.gov/construction/bps). Each bulk file is downloaded by the api as-is, stored raw in R2
 * and registered in `source_snapshots` (source `census_bps`, one snapshot per file:
 * `storeCensusBpsSnapshot`). A script (scripts/load-census-bps.mjs) downloads the same file,
 * checks its sha256 against the snapshot, parses it with `parseBpsFile` and posts the rows to
 * POST /admin/census-bps/upsert, which writes `src_census_bps` and joins each row to a
 * government on FIPS codes (`bpsJoinKey`).
 *
 * Files we load (`bpsFile` is the only way a file name becomes a URL):
 * - place, annual:  Place/<Region>/{ne,mw,so,we}YYYYa.txt (four regional files per year)
 * - place, monthly: Place/Combined Regions/plYYMMc.txt (the national file Census added on
 *   2026-11-25; from 2027-02-24 it is the only place format, so older regional monthly files are
 *   not loaded)
 * - county, annual and monthly: County/coYYYYa.txt, County/coYYMMc.txt
 * Layouts are checked against the exact header Census publishes; a changed header fails the
 * parse instead of shifting columns.
 * @module
 */
import { storeUrlSnapshot, type StoreSnapshotOptions, type UrlSnapshot } from "./sources.js";

/** `source_snapshots.source` for every BPS file. */
export const CENSUS_BPS_SOURCE = "census_bps";

export const BPS_BASE_URL = "https://www2.census.gov/econ/bps";

export const BPS_GEO_LEVELS = ["place", "county"] as const;
export type BpsGeoLevel = (typeof BPS_GEO_LEVELS)[number];

export const BPS_FREQUENCIES = ["annual", "monthly"] as const;
export type BpsFrequency = (typeof BPS_FREQUENCIES)[number];

/** Place file region prefix → its folder under Place/. */
export const BPS_REGIONS = {
  ne: "Northeast Region",
  mw: "Midwest Region",
  so: "South Region",
  we: "West Region",
} as const;
export type BpsRegion = keyof typeof BPS_REGIONS;

/** Structure-size groups, in file order: 1 unit, 2 units, 3-4 units, 5+ units. */
export const BPS_SIZES = ["1", "2", "3_4", "5p"] as const;
export const BPS_MEASURES = ["bldgs", "units", "value"] as const;
/** The 12 value columns, in file order (bldgs_1, units_1, value_1, bldgs_2, ...). */
export type BpsValueColumn = `${(typeof BPS_MEASURES)[number]}_${(typeof BPS_SIZES)[number]}`;
export type BpsRepColumn = `rep_${BpsValueColumn}`;
export const BPS_VALUE_COLUMNS: readonly BpsValueColumn[] = BPS_SIZES.flatMap((s) =>
  BPS_MEASURES.map((m): BpsValueColumn => `${m}_${s}`),
);
export const BPS_REP_COLUMNS: readonly BpsRepColumn[] = BPS_VALUE_COLUMNS.map(
  (c): BpsRepColumn => `rep_${c}`,
);

export interface BpsFile {
  /** The file name as Census publishes it, e.g. so2025a.txt. */
  filename: string;
  url: string;
  geo_level: BpsGeoLevel;
  frequency: BpsFrequency;
  /** 'YYYY' for an annual file, 'YYYY-MM' for a monthly one. */
  period: string;
  /** Place annual files only. */
  region: BpsRegion | null;
}

export class BpsInputError extends Error {}

const MIN_YEAR = 1990;

function checkYear(year: number, filename: string): void {
  if (year < MIN_YEAR || year > 2099) {
    throw new BpsInputError(`${filename}: year ${year} is outside ${MIN_YEAR}-2099`);
  }
}

function checkMonth(month: number, filename: string): void {
  if (month < 1 || month > 12) throw new BpsInputError(`${filename}: month ${month} is not 1-12`);
}

const folderUrl = (folder: string, filename: string) =>
  `${BPS_BASE_URL}/${folder.split("/").map(encodeURIComponent).join("/")}/${filename}`;

/**
 * Turns a BPS file name into where Census publishes it and what it holds. Throws
 * `BpsInputError` for any name outside the files we load, so no caller can make the api fetch an
 * arbitrary URL.
 */
export function bpsFile(filename: string): BpsFile {
  let m = /^(ne|mw|so|we)(\d{4})a\.txt$/.exec(filename);
  if (m) {
    const region = m[1] as BpsRegion;
    const year = Number(m[2]);
    checkYear(year, filename);
    return {
      filename,
      url: folderUrl(`Place/${BPS_REGIONS[region]}`, filename),
      geo_level: "place",
      frequency: "annual",
      period: String(year),
      region,
    };
  }
  m = /^pl(\d{2})(\d{2})c\.txt$/.exec(filename);
  if (m) {
    const year = 2000 + Number(m[1]);
    const month = Number(m[2]);
    checkMonth(month, filename);
    if (year < 2026) {
      throw new BpsInputError(
        `${filename}: the combined place file starts with January 2026 (plYYMMc.txt, YY >= 26)`,
      );
    }
    return {
      filename,
      url: folderUrl("Place/Combined Regions", filename),
      geo_level: "place",
      frequency: "monthly",
      period: `${year}-${m[2]}`,
      region: null,
    };
  }
  m = /^co(\d{4})a\.txt$/.exec(filename);
  if (m) {
    const year = Number(m[1]);
    checkYear(year, filename);
    return {
      filename,
      url: folderUrl("County", filename),
      geo_level: "county",
      frequency: "annual",
      period: String(year),
      region: null,
    };
  }
  m = /^co(\d{2})(\d{2})c\.txt$/.exec(filename);
  if (m) {
    // Two-digit years: 90-99 are the 1990s, everything else 20YY (files start in 1990).
    const yy = Number(m[1]);
    const year = yy >= 90 ? 1900 + yy : 2000 + yy;
    const month = Number(m[2]);
    checkMonth(month, filename);
    return {
      filename,
      url: folderUrl("County", filename),
      geo_level: "county",
      frequency: "monthly",
      period: `${year}-${m[2]}`,
      region: null,
    };
  }
  throw new BpsInputError(
    `unknown BPS file ${JSON.stringify(filename)}; expected {ne,mw,so,we}YYYYa.txt, plYYMMc.txt, ` +
      "coYYYYa.txt or coYYMMc.txt",
  );
}

/** The BPS file a snapshot was downloaded from, read back from its source_url. */
export function bpsFileFromUrl(url: string): BpsFile {
  const name = url.slice(url.lastIndexOf("/") + 1);
  const file = bpsFile(name);
  if (file.url !== url) throw new BpsInputError(`${url} is not where ${name} is published`);
  return file;
}

/** Every file for one year's annual load: the four regional place files and the county file. */
export function bpsAnnualFiles(year: number): BpsFile[] {
  return [
    ...(Object.keys(BPS_REGIONS) as BpsRegion[]).map((r) => bpsFile(`${r}${year}a.txt`)),
    bpsFile(`co${year}a.txt`),
  ];
}

/** Both files for one month ('YYYY-MM'): the combined place file and the county file. */
export function bpsMonthlyFiles(period: string): BpsFile[] {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) throw new BpsInputError(`month must be YYYY-MM: ${JSON.stringify(period)}`);
  const yymm = `${m[1]!.slice(2)}${m[2]}`;
  const files = [bpsFile(`pl${yymm}c.txt`), bpsFile(`co${yymm}c.txt`)];
  // Two-digit years are ambiguous (co9503c is 1995): every file must hold the month asked for.
  for (const f of files) {
    if (f.period !== period) {
      throw new BpsInputError(`${f.filename} holds ${f.period}, not ${period}`);
    }
  }
  return files;
}

/**
 * Downloads one BPS file, stores it raw in R2 under sources/census_bps/<date>/<file> and
 * registers it. A download identical to the newest snapshot of the same URL is not stored again.
 */
export async function storeCensusBpsSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  filename: string,
  opts: StoreSnapshotOptions = {},
): Promise<UrlSnapshot & { file: BpsFile; rowCount: number | null }> {
  const file = bpsFile(filename);
  const snap = await storeUrlSnapshot(
    db,
    bucket,
    { source: CENSUS_BPS_SOURCE, url: file.url, filename: file.filename },
    opts,
  );
  // Set once a load finished (POST /admin/sources/snapshots/:id/loaded); lets the loader skip a
  // file that is unchanged and already loaded.
  const loaded = await db
    .prepare(`SELECT row_count FROM source_snapshots WHERE id = ?`)
    .bind(snap.snapshotId)
    .first<{ row_count: number | null }>();
  return { ...snap, file, rowCount: loaded?.row_count ?? null };
}

/** One shaped row: everything but the snapshot-level fields (period, geo_level). */
export interface BpsRow {
  fips_state: string;
  /** Place files: the 6-digit BPS id. County files: the county FIPS code. */
  bps_id: string;
  fips_county: string;
  fips_place: string | null;
  fips_mcd: string | null;
  name: string;
  population: number | null;
  months_reported: number | null;
  source_code: string | null;
  footnote_code: string | null;
  footnote: string | null;
  bldgs_1: number;
  units_1: number;
  value_1: number;
  bldgs_2: number;
  units_2: number;
  value_2: number;
  bldgs_3_4: number;
  units_3_4: number;
  value_3_4: number;
  bldgs_5p: number;
  units_5p: number;
  value_5p: number;
  rep_bldgs_1: number | null;
  rep_units_1: number | null;
  rep_value_1: number | null;
  rep_bldgs_2: number | null;
  rep_units_2: number | null;
  rep_value_2: number | null;
  rep_bldgs_3_4: number | null;
  rep_units_3_4: number | null;
  rep_value_3_4: number | null;
  rep_bldgs_5p: number | null;
  rep_units_5p: number | null;
  rep_value_5p: number | null;
}

/** Splits one CSV line; double-quoted fields may hold commas and "" for a quote. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  if (quoted) throw new BpsInputError("unterminated quoted field");
  out.push(field);
  return out;
}

const VALUES_LINE2 = ["Bldgs", "Units", "Value"];
const repeat = <T>(xs: readonly T[], n: number): T[] => Array.from({ length: n }, () => xs).flat();
const PLACE_LINE2_PREFIX = [
  "Date",
  "Code",
  "ID",
  "Code",
  "Code",
  "Code",
  "Code",
  "",
  "Code",
  "Code",
  "Code",
  "City",
  "Code",
  "Code",
  "Code",
];

/** The exact header (two lines, fields trimmed) of each layout we parse. */
const LAYOUTS = {
  place_annual: {
    line1At15: "Number of",
    line2: [...PLACE_LINE2_PREFIX, "Months Rep", "Name", ...repeat(VALUES_LINE2, 8)],
  },
  place_monthly: {
    line1At15: "Source",
    line2: [...PLACE_LINE2_PREFIX, "Code", "Name", ...repeat(VALUES_LINE2, 4)],
  },
  county: {
    line1At15: null,
    line2: ["Date", "State", "County", "Code", "Code", "Name", ...repeat(VALUES_LINE2, 8)],
  },
} as const;

function checkHeader(file: BpsFile, line1: string, line2: string): keyof typeof LAYOUTS {
  const layout: keyof typeof LAYOUTS =
    file.geo_level === "county"
      ? "county"
      : file.frequency === "annual"
        ? "place_annual"
        : "place_monthly";
  const want = LAYOUTS[layout];
  const got2 = splitCsvLine(line2).map((s) => s.trim());
  const got1 = splitCsvLine(line1).map((s) => s.trim());
  const ok =
    got2.length === want.line2.length &&
    got2.every((v, i) => v === want.line2[i]) &&
    (want.line1At15 === null || got1[15] === want.line1At15) &&
    got1[0] === "Survey" &&
    (layout !== "place_monthly" || got1[got1.length - 1] === "Footnotes");
  if (!ok) {
    throw new BpsInputError(
      `${file.filename}: header is not the ${layout} layout this parser knows; Census may have ` +
        `changed the format. Got: ${line1} / ${line2}`,
    );
  }
  return layout;
}

const blankToNull = (s: string): string | null => {
  const t = s.trim();
  return t === "" ? null : t;
};

/** A 5-digit FIPS place/MCD code; NULL for 00000 or blank (e.g. Maine Unorganized Territory). */
const fipsOrNull = (s: string, what: string, at: string): string | null => {
  const t = s.trim();
  if (t === "" || t === "00000") return null;
  if (!/^\d{5}$/.test(t)) throw new BpsInputError(`${at}: ${what} must be 5 digits, got "${t}"`);
  return t;
};

function wholeNumber(s: string, what: string, at: string): number {
  const t = s.trim();
  if (!/^\d+$/.test(t))
    throw new BpsInputError(`${at}: ${what} must be a whole number, got "${t}"`);
  const n = Number(t);
  if (!Number.isSafeInteger(n)) throw new BpsInputError(`${at}: ${what} is too large`);
  return n;
}

function surveyDate(file: BpsFile): string {
  return file.frequency === "annual" ? file.period : file.period.replace("-", "");
}

/**
 * Parses one BPS file (its text as downloaded) into rows. Checks the header, that every row is
 * for the file's period, every code's shape, and that no (state, id) repeats.
 */
export function parseBpsFile(text: string, file: BpsFile): BpsRow[] {
  const lines = text.split(/\r?\n/);
  if (lines.length < 3) throw new BpsInputError(`${file.filename}: too short to be a BPS file`);
  const layout = checkHeader(file, lines[0]!, lines[1]!);
  const want = LAYOUTS[layout].line2.length;
  const date = surveyDate(file);
  const rows: BpsRow[] = [];
  const seen = new Set<string>();
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    const at = `${file.filename} line ${i + 1}`;
    const f = splitCsvLine(line);
    // Monthly place rows end with a quoted footnote after the 29 header-named columns.
    const width = layout === "place_monthly" ? want + 1 : want;
    if (f.length !== width) {
      throw new BpsInputError(`${at}: ${f.length} fields, expected ${width}`);
    }
    if (f[0]!.trim() !== date) {
      throw new BpsInputError(`${at}: survey date ${f[0]!.trim()} is not ${date}`);
    }
    const state = f[1]!.trim();
    if (!/^\d{2}$/.test(state)) throw new BpsInputError(`${at}: state code "${state}"`);
    let row: BpsRow;
    let valuesAt: number;
    if (layout === "county") {
      const county = f[2]!.trim();
      if (!/^\d{3}$/.test(county)) throw new BpsInputError(`${at}: county code "${county}"`);
      valuesAt = 6;
      row = {
        fips_state: state,
        bps_id: county,
        fips_county: county,
        fips_place: null,
        fips_mcd: null,
        name: f[5]!.trim(),
        population: null,
        months_reported: null,
        source_code: null,
        footnote_code: null,
        footnote: null,
      } as BpsRow;
    } else {
      const id = f[2]!.trim();
      const county = f[3]!.trim();
      if (!/^\d{6}$/.test(id)) throw new BpsInputError(`${at}: 6-digit id "${id}"`);
      if (!/^\d{3}$/.test(county)) throw new BpsInputError(`${at}: county code "${county}"`);
      valuesAt = 17;
      const pop = f[7]!.trim();
      row = {
        fips_state: state,
        bps_id: id,
        fips_county: county,
        fips_place: fipsOrNull(f[5]!, "FIPS place", at),
        fips_mcd: fipsOrNull(f[6]!, "FIPS MCD", at),
        name: f[16]!.trim(),
        population: pop === "" ? null : wholeNumber(pop, "population", at),
        months_reported: null,
        source_code: null,
        footnote_code: blankToNull(f[10]!),
        footnote: layout === "place_monthly" ? blankToNull(f[want]!) : null,
      } as BpsRow;
      if (layout === "place_annual") {
        const months = wholeNumber(f[15]!, "months reported", at);
        if (months > 12) throw new BpsInputError(`${at}: months reported ${months} > 12`);
        row.months_reported = months;
      } else {
        row.source_code = blankToNull(f[15]!);
      }
    }
    if (row.name === "") throw new BpsInputError(`${at}: empty name`);
    BPS_VALUE_COLUMNS.forEach((c, k) => {
      row[c] = wholeNumber(f[valuesAt + k]!, c, at);
    });
    const hasRep = layout !== "place_monthly";
    BPS_REP_COLUMNS.forEach((c, k) => {
      row[c] = hasRep ? wholeNumber(f[valuesAt + 12 + k]!, c, at) : null;
    });
    const key = `${row.fips_state}:${row.bps_id}`;
    if (seen.has(key)) throw new BpsInputError(`${at}: duplicate state ${state} id ${row.bps_id}`);
    seen.add(key);
    rows.push(row);
  }
  return rows;
}

/** Unincorporated county area in a place file: its permits belong to the county. */
export const BPS_UNINCORPORATED_PLACE = "99990";

export const BPS_JOIN_ON = ["place", "mcd", "county"] as const;
export type BpsJoinOn = (typeof BPS_JOIN_ON)[number];

/**
 * The `governments.fips_place` value a row joins on, and what it is. In the directory a
 * township's MCD code and a county's '99' + county code sit in `fips_place`, and (fips_state,
 * fips_place) is unique, so one lookup decides the join. A row with a place code joins only that
 * place: falling back to its MCD would credit a village's permits to the town around it (seen in
 * the 2025 files: Gulf Port village, IL, and Indianapolis would have joined townships).
 */
export function bpsJoinKey(
  geo: BpsGeoLevel,
  row: Pick<BpsRow, "fips_county" | "fips_place" | "fips_mcd">,
): { key: string; on: BpsJoinOn } {
  if (geo === "place" && row.fips_place !== null && row.fips_place !== BPS_UNINCORPORATED_PLACE) {
    return { key: row.fips_place, on: "place" };
  }
  if (geo === "place" && row.fips_place === null && row.fips_mcd !== null) {
    return { key: row.fips_mcd, on: "mcd" };
  }
  return { key: `99${row.fips_county}`, on: "county" };
}

/** Rows per POST /admin/census-bps/upsert. */
export const MAX_BPS_UPSERT_ROWS = 500;

const isCode = (v: unknown, digits: number): v is string =>
  typeof v === "string" && new RegExp(`^\\d{${digits}}$`).test(v);

function optionalText(r: Record<string, unknown>, key: string, max: number, at: string) {
  const v = r[key];
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || v.trim() === "" || v.length > max) {
    throw new BpsInputError(`${at}: ${key} must be null or a string of at most ${max} characters`);
  }
  return v;
}

function count(r: Record<string, unknown>, key: string, at: string, nullable: boolean) {
  const v = r[key];
  if (nullable && v === null) return null;
  if (!Number.isSafeInteger(v) || (v as number) < 0) {
    throw new BpsInputError(`${at}: ${key} must be a whole number${nullable ? " or null" : ""}`);
  }
  return v as number;
}

/**
 * Validates one posted row against the file its snapshot came from (place or county, annual or
 * monthly); everything a caller sends is checked before anything is written.
 */
export function validateBpsRow(raw: unknown, file: BpsFile): BpsRow {
  if (typeof raw !== "object" || raw === null) throw new BpsInputError("row must be an object");
  const r = raw as Record<string, unknown>;
  const state = r["fips_state"];
  const id = r["bps_id"];
  const at = `${file.filename} ${JSON.stringify(state)}/${JSON.stringify(id)}`;
  if (!isCode(state, 2)) throw new BpsInputError(`${at}: fips_state must be 2 digits`);
  if (!isCode(r["fips_county"], 3)) throw new BpsInputError(`${at}: fips_county must be 3 digits`);
  const name = r["name"];
  if (typeof name !== "string" || name.trim() === "" || name.length > 200) {
    throw new BpsInputError(`${at}: name must be a non-empty string`);
  }
  const place = file.geo_level === "place";
  if (place ? !isCode(id, 6) : id !== r["fips_county"]) {
    throw new BpsInputError(
      `${at}: bps_id must be ${place ? "the 6-digit BPS id" : "the county FIPS code"}`,
    );
  }
  for (const k of ["fips_place", "fips_mcd"]) {
    const v = r[k];
    if (place ? v !== null && !isCode(v, 5) : v !== null) {
      throw new BpsInputError(`${at}: ${k} must be ${place ? "null or 5 digits" : "null"}`);
    }
  }
  const annualPlace = place && file.frequency === "annual";
  const monthlyPlace = place && file.frequency === "monthly";
  const row = {
    fips_state: state,
    bps_id: id as string,
    fips_county: r["fips_county"],
    fips_place: r["fips_place"] as string | null,
    fips_mcd: r["fips_mcd"] as string | null,
    name: name.trim(),
    population: place ? count(r, "population", at, true) : null,
    months_reported: annualPlace ? count(r, "months_reported", at, false) : null,
    source_code: monthlyPlace ? optionalText(r, "source_code", 10, at) : null,
    footnote_code: place ? optionalText(r, "footnote_code", 10, at) : null,
    footnote: monthlyPlace ? optionalText(r, "footnote", 1000, at) : null,
  } as BpsRow;
  if (!place) {
    for (const k of ["population", "months_reported", "source_code", "footnote_code", "footnote"]) {
      if (r[k] !== null && r[k] !== undefined) throw new BpsInputError(`${at}: ${k} must be null`);
    }
  }
  if (!annualPlace && r["months_reported"] !== null && r["months_reported"] !== undefined) {
    throw new BpsInputError(`${at}: months_reported is only for annual place files`);
  }
  if (row.months_reported !== null && row.months_reported > 12) {
    throw new BpsInputError(`${at}: months_reported must be 0-12`);
  }
  for (const c of BPS_VALUE_COLUMNS) row[c] = count(r, c, at, false) as number;
  for (const c of BPS_REP_COLUMNS) {
    row[c] = monthlyPlace
      ? (() => {
          if (r[c] !== null && r[c] !== undefined) {
            throw new BpsInputError(`${at}: ${c} must be null in a monthly place file`);
          }
          return null;
        })()
      : count(r, c, at, false);
  }
  return row;
}

const D1_MAX_PARAMS = 100;
/** Row columns bound per row (the snapshot id, period and geo level are bound once). */
const ROW_COLUMNS = [
  "fips_state",
  "bps_id",
  "fips_county",
  "fips_place",
  "fips_mcd",
  "name",
  "population",
  "months_reported",
  "source_code",
  "footnote_code",
  "footnote",
  ...BPS_VALUE_COLUMNS,
  ...BPS_REP_COLUMNS,
] as const;
/** Each row also binds its join key. */
const PARAMS_PER_ROW = ROW_COLUMNS.length + 1;
const SHARED_PARAMS = 3;
/** Rows per INSERT so that one statement binds at most D1_MAX_PARAMS values. */
export const BPS_ROWS_PER_STATEMENT = Math.floor((D1_MAX_PARAMS - SHARED_PARAMS) / PARAMS_PER_ROW);

function* chunk<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/** The snapshot's BPS file, or BpsInputError when the snapshot is not a BPS file. */
export async function censusBpsSnapshotFile(db: D1Database, snapshotId: number): Promise<BpsFile> {
  const snap = await db
    .prepare(`SELECT source, source_url FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string; source_url: string }>();
  if (!snap) throw new BpsInputError(`unknown snapshot ${snapshotId}`);
  if (snap.source !== CENSUS_BPS_SOURCE) {
    throw new BpsInputError(`snapshot ${snapshotId} is ${snap.source}, not ${CENSUS_BPS_SOURCE}`);
  }
  return bpsFileFromUrl(snap.source_url);
}

/**
 * Writes rows shaped from one BPS snapshot; the period and geo level come from the snapshot's
 * file, not from the caller. Re-posting a row replaces it, so a stopped load can simply be run
 * again. Each row is joined to a government in the same statement (`bpsJoinKey`).
 */
export async function upsertCensusBps(
  db: D1Database,
  snapshotId: number,
  file: BpsFile,
  rows: readonly BpsRow[],
): Promise<{ upserted: number; joined: number }> {
  if (rows.length === 0) return { upserted: 0, joined: 0 };
  if (rows.length > MAX_BPS_UPSERT_ROWS) {
    throw new BpsInputError(`at most ${MAX_BPS_UPSERT_ROWS} rows per request`);
  }
  const keys = new Set(rows.map((r) => `${r.fips_state}:${r.bps_id}`));
  if (keys.size !== rows.length) throw new BpsInputError("duplicate (fips_state, bps_id)");

  const columns = [
    "snapshot_id",
    "period",
    "geo_level",
    ...ROW_COLUMNS,
    "government_id",
    "join_on",
  ];
  const updates = columns
    .filter((c) => !["snapshot_id", "fips_state", "bps_id"].includes(c))
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const stmts: D1PreparedStatement[] = [];
  for (const part of chunk(rows, BPS_ROWS_PER_STATEMENT)) {
    const binds: (string | number | null)[] = [snapshotId, file.period, file.geo_level];
    const tuples = part.map((r) => {
      const base = binds.length + 1;
      for (const c of ROW_COLUMNS) binds.push(r[c]);
      const join = bpsJoinKey(file.geo_level, r);
      binds.push(join.key);
      const find = `(SELECT g.id FROM governments g
        WHERE g.fips_state = ?${base} AND g.fips_place = ?${base + ROW_COLUMNS.length})`;
      // The join label comes from bpsJoinKey's fixed vocabulary, never from the caller.
      const on = `CASE WHEN ${find} IS NOT NULL THEN '${join.on}' END`;
      const cols = ROW_COLUMNS.map((_, k) => `?${base + k}`).join(", ");
      return `(?1, ?2, ?3, ${cols}, ${find}, ${on})`;
    });
    stmts.push(
      db
        .prepare(
          `INSERT INTO src_census_bps (${columns.join(", ")})
           VALUES ${tuples.join(",\n")}
           ON CONFLICT (snapshot_id, fips_state, bps_id) DO UPDATE SET ${updates}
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

/** D1 is overloaded or rate limiting (error 7429): worth a retry after a pause. */
export function isD1Overloaded(err: unknown): boolean {
  const m = String((err as { message?: unknown })?.message ?? err);
  return /\b7429\b|overloaded|too many requests/i.test(m);
}

export interface BpsSnapshotStatus {
  id: number;
  filename: string;
  period: string;
  geo_level: BpsGeoLevel;
  frequency: BpsFrequency;
  fetched_at: string;
  r2_key: string;
  /** Null while a load is running or stopped partway. */
  row_count: number | null;
  rows: number;
  joined: number;
  joined_by: Record<BpsJoinOn, number>;
  units_total: number;
}

export interface BpsCoverage {
  gov_type: string;
  governments: number;
  /** Active governments with at least one joined row in the period's place files. */
  with_permits: number;
  pct: number | null;
  pop_pct: number | null;
}

export interface BpsUnmatched {
  snapshot_id: number;
  fips_state: string;
  bps_id: string;
  fips_county: string;
  fips_place: string | null;
  fips_mcd: string | null;
  name: string;
  population: number | null;
  units_total: number;
}

export interface CensusBpsStatus {
  /** Per file the newest finished load (else the newest with rows), newest period first. */
  snapshots: BpsSnapshotStatus[];
  /** Place-file coverage of active governments for `coverage_period` ('all' first). */
  coverage_period: string | null;
  coverage: BpsCoverage[];
  /** Place rows of `coverage_period` that joined no government, most units first. */
  unmatched: BpsUnmatched[];
  unmatched_rows: number;
}

const UNITS_TOTAL = "(units_1 + units_2 + units_3_4 + units_5p)";

/**
 * Read-only: per-file rows and join counts, coverage of active governments by count and
 * population for the newest annual place period (else the newest monthly one), and the
 * unmatched place rows with the most units. Only the newest snapshot of each file counts.
 */
export async function censusBpsStatus(
  db: D1Database,
  opts: { period?: string; unmatchedLimit?: number } = {},
): Promise<CensusBpsStatus> {
  // Per file: the newest finished load (row_count set), else the newest with any rows, so a
  // stopped re-load of a revised file does not replace a complete one in coverage.
  const { results: candidates = [] } = await db
    .prepare(
      `SELECT s.id, s.source_url, s.fetched_at, s.r2_key, s.row_count FROM source_snapshots s
       WHERE s.source = ? AND EXISTS (SELECT 1 FROM src_census_bps b WHERE b.snapshot_id = s.id)
       ORDER BY s.row_count IS NOT NULL DESC, s.id DESC`,
    )
    .bind(CENSUS_BPS_SOURCE)
    .all<{
      id: number;
      source_url: string;
      fetched_at: string;
      r2_key: string;
      row_count: number | null;
    }>();
  const picked = new Map<string, (typeof candidates)[number]>();
  for (const c of candidates) if (!picked.has(c.source_url)) picked.set(c.source_url, c);
  const snaps = [...picked.values()].sort((a, b) => a.id - b.id);
  const files = snaps.flatMap((s) => {
    try {
      return [{ s, file: bpsFileFromUrl(s.source_url) }];
    } catch {
      return [];
    }
  });
  if (files.length === 0) {
    return { snapshots: [], coverage_period: null, coverage: [], unmatched: [], unmatched_rows: 0 };
  }
  const perSnapshot = files.map(({ s }) =>
    db
      .prepare(
        `SELECT COUNT(*) rows, COUNT(government_id) joined,
           SUM(join_on = 'place') by_place, SUM(join_on = 'mcd') by_mcd,
           SUM(join_on = 'county') by_county, SUM(${UNITS_TOTAL}) units_total
         FROM src_census_bps WHERE snapshot_id = ?`,
      )
      .bind(s.id),
  );
  const placeFiles = files.filter((f) => f.file.geo_level === "place");
  const periods = [...new Set(placeFiles.map((f) => f.file.period))];
  const annual = periods.filter((p) => p.length === 4).sort();
  const monthly = periods.filter((p) => p.length === 7).sort();
  const period = opts.period ?? annual[annual.length - 1] ?? monthly[monthly.length - 1] ?? null;
  const ids = placeFiles.filter((f) => f.file.period === period).map((f) => f.s.id);
  const idList = ids.length > 0 ? ids.join(", ") : "NULL"; // integers from our own query
  // One indexed EXISTS per government (idx_src_census_bps_government). A LEFT JOIN onto a
  // DISTINCT subquery ran in milliseconds locally, where SQLite builds an automatic index, but
  // timed out in D1 (30 s+, 2026-12-04), which scanned the subquery once per government.
  const coverageColumns = `COUNT(*) governments, SUM(hit) with_permits,
    ROUND(100.0 * SUM(hit) / COUNT(*), 1) pct,
    ROUND(100.0 * SUM(CASE WHEN hit THEN population ELSE 0 END)
          / NULLIF(SUM(population), 0), 1) pop_pct`;
  const coverage = db.prepare(
    `WITH c AS (
       SELECT g.gov_type, g.population,
         EXISTS (SELECT 1 FROM src_census_bps b
                 WHERE b.government_id = g.id AND b.snapshot_id IN (${idList})) hit
       FROM governments g WHERE g.is_active = 1)
     SELECT 'all' gov_type, ${coverageColumns} FROM c
     UNION ALL
     SELECT * FROM (SELECT gov_type, ${coverageColumns} FROM c GROUP BY gov_type
                    ORDER BY gov_type)`,
  );
  const limit = Math.min(Math.max(opts.unmatchedLimit ?? 25, 0), 200);
  const unmatched = db
    .prepare(
      `SELECT snapshot_id, fips_state, bps_id, fips_county, fips_place, fips_mcd, name, population,
         ${UNITS_TOTAL} units_total
       FROM src_census_bps WHERE snapshot_id IN (${idList}) AND government_id IS NULL
       ORDER BY units_total DESC, population DESC, fips_state, bps_id LIMIT ?`,
    )
    .bind(limit);
  const unmatchedCount = db.prepare(
    `SELECT COUNT(*) n FROM src_census_bps
     WHERE snapshot_id IN (${idList}) AND government_id IS NULL`,
  );
  const results = await db.batch([...perSnapshot, coverage, unmatched, unmatchedCount]);
  const n = files.length;
  return {
    snapshots: files
      .map(({ s, file }, i) => {
        const c = (results[i]?.results?.[0] ?? {}) as Record<string, number | null>;
        const num = (k: string) => Number(c[k] ?? 0);
        return {
          id: s.id,
          filename: file.filename,
          period: file.period,
          geo_level: file.geo_level,
          frequency: file.frequency,
          fetched_at: s.fetched_at,
          r2_key: s.r2_key,
          row_count: s.row_count,
          rows: num("rows"),
          joined: num("joined"),
          joined_by: {
            place: num("by_place"),
            mcd: num("by_mcd"),
            county: num("by_county"),
          },
          units_total: num("units_total"),
        };
      })
      .sort((a, b) => b.period.localeCompare(a.period) || a.filename.localeCompare(b.filename)),
    coverage_period: period,
    coverage: (results[n]?.results ?? []) as unknown as BpsCoverage[],
    unmatched: (results[n + 1]?.results ?? []) as unknown as BpsUnmatched[],
    unmatched_rows: Number(
      ((results[n + 2]?.results?.[0] ?? {}) as Record<string, number | null>)["n"] ?? 0,
    ),
  };
}
