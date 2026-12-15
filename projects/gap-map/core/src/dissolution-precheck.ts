/**
 * Dissolution pre-check: find governments that no longer exist BEFORE agents spend searches on
 * their websites. The source is the Census Bureau's Boundary and Annexation Survey (BAS)
 * boundary-change files (www2.census.gov/geo/pvs/bas/annexation/national/US_bas<year>.*): one
 * row per change that governments, certified by their state, reported for the year. Action `X`
 * is "old entity deleted (disincorporation, disorganization, dissolution, deletion)". No state
 * publishes a uniform fetchable list of its own; this is the one current, nationwide, public
 * file, and robots.txt on www2.census.gov allows it (checked 2026-12-15).
 *
 * Each BAS file is stored raw in R2 and registered in `source_snapshots` (source
 * `bas_boundary_changes`, one snapshot per year: `storeBasSnapshot`). The pre-check itself
 * RECORDS NOTHING: it reads the file, matches `X` rows to active governments on FIPS codes and
 * name, and builds a list in the shape `scripts/dissolve.mjs` takes. Recording stays a separate,
 * deliberate step (ruling odw-record-dissolutions-2026-12-14: only with an official source).
 *
 * An action X is a CANDIDATE, not a fact: of the five X rows in the 2023-2025 files, Essex Junction,
 * VT (the village became the city we list) and Duncan, AZ (dated 2001, still a town) are wrong
 * for our purposes. Every item needs a confirming official record before it is recorded.
 *
 * What the file does not say, and the list therefore never claims: the successor (a merger is a
 * separate `M` row on the survivor, not linked to the deleted entity) — items carry
 * `BAS_NO_SUCCESSOR` until a person fills it in.
 * @module
 */
import { storeUrlSnapshot, type StoreSnapshotOptions, type UrlSnapshot } from "./sources.js";

/** `source_snapshots.source` for every BAS boundary-change file. */
export const BAS_SOURCE = "bas_boundary_changes";
export const BAS_BASE_URL = "https://www2.census.gov/geo/pvs/bas/annexation/national";

/** BAS years we read; Census publishes the txt up to 2024 and only the xlsx for 2025. */
export const BAS_YEARS = [2023, 2024, 2025] as const;
export type BasYear = (typeof BAS_YEARS)[number];

export interface BasFile {
  year: BasYear;
  url: string;
  filename: string;
  format: "txt" | "xlsx";
}

/** The only way a year becomes a URL (never built from request input). */
export function basFile(year: number): BasFile {
  if (!(BAS_YEARS as readonly number[]).includes(year)) {
    throw new BasInputError(`unknown BAS year ${year}; known: ${BAS_YEARS.join(", ")}`);
  }
  const format = year >= 2025 ? "xlsx" : "txt";
  const filename = `US_bas${year}.${format}`;
  return { year: year as BasYear, url: `${BAS_BASE_URL}/${filename}`, filename, format };
}

export class BasInputError extends Error {}

/** Stored in `successor_name` when the source names no successor (dissolve.mjs requires one). */
export const BAS_NO_SUCCESSOR = "(not named in the Census BAS record)";

/** Downloads one BAS file as-is, stores it raw in R2 and registers it. */
export function storeBasSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  year: number,
  opts: StoreSnapshotOptions = {},
): Promise<UrlSnapshot & { file: BasFile }> {
  const file = basFile(year);
  return storeUrlSnapshot(
    db,
    bucket,
    { source: BAS_SOURCE, url: file.url, filename: file.filename },
    opts,
  ).then((snap) => ({ ...snap, file }));
}

/** The header Census publishes (2023-2025); a changed header fails the parse. */
export const BAS_HEADER = [
  "BAS ID",
  "GEOID",
  "GCATOID",
  "Entity Name and LSAD",
  "Entity FIPS Code",
  "County FIPS Code",
  "County Name",
  "Action",
  "Authorization Type",
  "Local Effective Number",
  "Secondary Effective Number",
  "Local Effective Date",
  "Secondary Effective Date",
  "Acreage",
  "Keying Date",
  "State USPS",
  "State FIPS",
  "State Name",
  "State Cert Flag",
] as const;

/** The BAS action codes that matter here (full list: the bas<yy>_readme.txt next to the files). */
export const BAS_ACTION_DELETED = "X";
export const BAS_ACTION_NEW_ENTITY = "E";

export interface BasChange {
  basId: string;
  name: string;
  fipsCode: string;
  countyFips: string;
  countyName: string;
  action: string;
  authorizationType: string;
  effectiveNumber: string;
  /** YYYY-MM-DD from the primary (else secondary) effective date; null when neither parses. */
  effectiveDate: string | null;
  keyingYear: number | null;
  stateUsps: string;
  stateFips: string;
  /** State Certifying Official flag: D = flagged invalid, blank = no action. */
  certFlag: string;
}

/** Excel serial day number → YYYY-MM-DD (1900 date system). */
function serialToIso(n: number): string | null {
  if (!Number.isFinite(n) || n < 1 || n > 80_000) return null;
  return new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86_400_000).toISOString().slice(0, 10);
}

/** `mm-dd-yyyy` (or an Excel serial, or yyyy-mm-dd) → `YYYY-MM-DD`; null if it is not a date. */
export function basDate(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return serialToIso(raw);
  const s = raw.trim();
  const us = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (us) return `${us[3]}-${us[1]!.padStart(2, "0")}-${us[2]!.padStart(2, "0")}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return /^\d+(\.\d+)?$/.test(s) ? serialToIso(Number(s)) : null;
}

const cell = (v: string | number | null | undefined): string =>
  v === null || v === undefined ? "" : String(v).trim();

/** A code column read from a numeric xlsx cell has lost its leading zeros: restore them. */
const code = (v: string | number | null | undefined, digits: number): string => {
  const s = cell(v);
  return /^\d+$/.test(s) ? s.padStart(digits, "0") : s;
};

/** Tab-delimited text → rows of cells (no quoting in BAS files). */
export function splitBasText(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((l) => l.split("\t"));
}

/**
 * Rows of cells (the first is the header) → changes. Throws when the header is not the one
 * Census publishes, so a changed layout never shifts columns silently.
 */
export function parseBasRows(rows: readonly (readonly (string | number | null)[])[]): BasChange[] {
  const header = (rows[0] ?? []).map(cell);
  const same =
    header.length >= BAS_HEADER.length && BAS_HEADER.every((h, i) => header[i]?.trim() === h);
  if (!same) throw new BasInputError(`unexpected BAS header: ${header.join(" | ")}`);
  const out: BasChange[] = [];
  for (const r of rows.slice(1)) {
    if (r.every((c) => cell(c) === "")) continue;
    const c = (i: number) => cell(r[i]);
    const keying = basDate(r[14]);
    out.push({
      basId: code(r[0], 11),
      name: c(3),
      fipsCode: code(r[4], 5),
      countyFips: code(r[5], 3),
      countyName: c(6),
      action: c(7),
      authorizationType: c(8),
      effectiveNumber: c(9) || c(10),
      effectiveDate: basDate(r[11]) ?? basDate(r[12]),
      keyingYear: keying ? Number(keying.slice(0, 4)) : null,
      stateUsps: c(15),
      stateFips: code(r[16], 2),
      certFlag: c(18),
    });
  }
  return out;
}

/** The BAS ID's first digit: 1 incorporated place, 2 county, 3 county subdivision. */
export function basEntityKind(basId: string): "place" | "county" | "subdivision" | null {
  return basId[0] === "1"
    ? "place"
    : basId[0] === "2"
      ? "county"
      : basId[0] === "3"
        ? "subdivision"
        : null;
}

/** Entities deleted (disincorporated, dissolved, ...): action X on a place or subdivision. */
export function deletedEntities(changes: readonly BasChange[]): BasChange[] {
  return changes.filter(
    (c) =>
      c.action === BAS_ACTION_DELETED &&
      (basEntityKind(c.basId) === "place" || basEntityKind(c.basId) === "subdivision"),
  );
}

const LSAD_WORDS = new Set([
  "city",
  "town",
  "village",
  "borough",
  "township",
  "twp",
  "plantation",
  "municipality",
  "of",
  "the",
  "charter",
  "ut",
  "unorganized",
  "territory",
  "cdp",
  "gore",
  "grant",
  "purchase",
  "location",
  "county",
]);

/** The distinctive part of a name: "TOWNSHIP OF BALDWIN" and "Baldwin township" → "baldwin". */
export function nameStem(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !LSAD_WORDS.has(w))
    .join(" ");
}

const TYPE_WORDS = new Set(["city", "town", "village", "borough", "township", "twp", "of", "the"]);

/** Same distinctive name; a name made only of such words ("Grant city") keeps them but the type. */
export function namesMatch(a: string, b: string): boolean {
  const [x, y] = [nameStem(a), nameStem(b)];
  if (x !== "" && y !== "") return x === y;
  const plain = (n: string) =>
    n
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w && !TYPE_WORDS.has(w))
      .join(" ");
  return plain(a) === plain(b);
}

export interface PrecheckGovernment {
  id: string;
  name: string;
  govType: string;
  state: string;
  countyName: string | null;
  population: number | null;
}

export interface PrecheckHit {
  change: BasChange;
  government: PrecheckGovernment;
  nameMatches: boolean;
}

/**
 * Matches deleted entities to ACTIVE governments on FIPS: a place by (state, place code), a
 * county subdivision by (state, county, subdivision code). Only governments still active are
 * returned, so an already recorded dissolution is never listed again. Read-only.
 */
export async function matchDeletedEntities(
  db: D1Database,
  changes: readonly BasChange[],
): Promise<{ hits: PrecheckHit[]; unmatched: BasChange[] }> {
  const hits: PrecheckHit[] = [];
  const unmatched: BasChange[] = [];
  for (const change of changes) {
    const kind = basEntityKind(change.basId);
    const sql =
      kind === "place"
        ? `SELECT id, name, gov_type, state, county_name, population FROM governments
           WHERE is_active = 1 AND fips_state = ?1 AND fips_place = ?2 AND gov_type = 'municipal'`
        : `SELECT id, name, gov_type, state, county_name, population FROM governments
           WHERE is_active = 1 AND fips_state = ?1 AND fips_place = ?2 AND fips_county = ?3
             AND gov_type = 'township'`;
    const binds =
      kind === "place"
        ? [change.stateFips, change.fipsCode]
        : [change.stateFips, change.fipsCode, change.countyFips];
    const { results } = await db
      .prepare(sql)
      .bind(...binds)
      .all<{
        id: string;
        name: string;
        gov_type: string;
        state: string;
        county_name: string | null;
        population: number | null;
      }>();
    if (results.length === 0) {
      unmatched.push(change);
      continue;
    }
    for (const g of results) {
      hits.push({
        change,
        government: {
          id: g.id,
          name: g.name,
          govType: g.gov_type,
          state: g.state,
          countyName: g.county_name,
          population: g.population,
        },
        nameMatches: namesMatch(g.name, change.name),
      });
    }
  }
  return { hits, unmatched };
}

/** Why a hit is on the review list instead of the dissolve list. */
export const REVIEW_REASONS = [
  "name_differs",
  "state_flagged_invalid",
  "no_effective_date",
  "reincorporated_same_code",
  "effective_before_2020",
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

/**
 * A candidate in dissolve.mjs shape. `successor_name` and `source_url` are EMPTY on purpose:
 * dissolve.mjs and parseDissolutions refuse an item until a person fills in the successor and
 * the official record (state or county record, official notice) that confirms it. The BAS file
 * is only where the candidate came from (`bas_file_url`).
 */
export interface DissolveItem {
  government_id: string;
  successor_name: string;
  effective_date: string;
  source_url: string;
  bas_file_url: string;
  note: string;
}

export interface PrecheckEntry {
  government_id: string;
  name: string;
  state: string;
  county_name: string | null;
  population: number | null;
  bas_name: string;
  bas_year: number | null;
  effective_date: string | null;
  authorization_type: string;
  local_effective_number: string;
  review: ReviewReason[];
}

export interface PrecheckList {
  /** Ready for scripts/dissolve.mjs once a person names the successors and approves them. */
  items: DissolveItem[];
  /** Everything else, with why; never recorded without a person looking. */
  review: PrecheckEntry[];
  entries: PrecheckEntry[];
}

/**
 * The dry-run list. `all` is every change read (not only deleted entities): an entity that was
 * deleted and re-created under the same code in the same file set (a village becoming a city)
 * is on the review list, not the dissolve list.
 */
export function buildPrecheckList(
  hits: readonly PrecheckHit[],
  all: readonly BasChange[],
  sourceUrl: (change: BasChange) => string,
): PrecheckList {
  const created = new Set(
    all
      .filter((c) => c.action === BAS_ACTION_NEW_ENTITY)
      .map((c) => `${c.stateFips}:${c.fipsCode}`),
  );
  const entries: PrecheckEntry[] = [];
  const items: DissolveItem[] = [];
  const review: PrecheckEntry[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    if (seen.has(h.government.id)) continue;
    seen.add(h.government.id);
    const reasons: ReviewReason[] = [];
    if (!h.nameMatches) reasons.push("name_differs");
    if (h.change.certFlag === "D") reasons.push("state_flagged_invalid");
    if (!h.change.effectiveDate) reasons.push("no_effective_date");
    if (h.change.effectiveDate && h.change.effectiveDate < "2020-01-01") {
      reasons.push("effective_before_2020");
    }
    if (created.has(`${h.change.stateFips}:${h.change.fipsCode}`)) {
      reasons.push("reincorporated_same_code");
    }
    const entry: PrecheckEntry = {
      government_id: h.government.id,
      name: h.government.name,
      state: h.government.state,
      county_name: h.government.countyName,
      population: h.government.population,
      bas_name: h.change.name,
      bas_year: h.change.keyingYear,
      effective_date: h.change.effectiveDate,
      authorization_type: h.change.authorizationType,
      local_effective_number: h.change.effectiveNumber,
      review: reasons,
    };
    entries.push(entry);
    if (reasons.length > 0) {
      review.push(entry);
      continue;
    }
    items.push({
      government_id: h.government.id,
      successor_name: "",
      effective_date: h.change.effectiveDate!,
      source_url: "",
      bas_file_url: sourceUrl(h.change),
      note: `Census BAS ${h.change.keyingYear ?? ""} boundary-change file: ${h.change.name} deleted (action X${
        h.change.effectiveNumber ? `, document ${h.change.effectiveNumber}` : ""
      }); candidate only: confirm with an official record before recording`.replace("  ", " "),
    });
  }
  return { items, review, entries };
}
