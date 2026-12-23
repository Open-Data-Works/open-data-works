/**
 * EPA drinking water systems joined to the governments that own or run them (migration 0028,
 * Desk task odw-water-systems-join). EPA ECHO's SDWA bulk download is stored raw in R2 as source
 * `epa_sdwa` through the research archive's multipart upload (research-archive.ts); a script
 * (scripts/load-epa-water.mjs) unzips it, shapes it with the functions here and posts rows to
 * POST /admin/epa-water/upsert, which writes `src_epa_water_systems`.
 *
 * What is kept: one row per active community water system (PWS_ACTIVITY_CODE A, PWS_TYPE_CODE
 * CWS), with per-system aggregates of its violations and 90th-percentile lead results. Contact
 * people (admin names, emails, phone numbers) are never kept.
 *
 * The join never guesses. A system is linked to a government only when (1) EPA says a local
 * government or a public/private partnership owns it, (2) its name names a place and carries no
 * district, authority or company word, (3) exactly one general-purpose government of that name
 * (and of the named type, when the name gives one) sits in the system's state and in a county the
 * system serves, and (4) the population it serves is plausible for that government. Anything else
 * stays unjoined with a reason from WATER_MATCH_REASONS. EPA names no owning body, so a join is
 * strong evidence the government owns or runs the system, not proof of it (owner type M can be a
 * privately run system); docs/research/epa-water/README.md gives the hand check.
 *
 * Counties served are 3-digit codes without a state: EPA leaves STATE_SERVED blank on every
 * county row (2026Q3), so a system's counties are read as in its own state.
 * @module
 */

/** Source id in `source_snapshots.source` (stored through the research archive). */
export const EPA_SDWA_SOURCE = "epa_sdwa";
/** Where EPA publishes the file (refreshed quarterly). */
export const EPA_SDWA_URL = "https://echo.epa.gov/files/echodownloads/SDWA_latest_downloads.zip";
/** Largest file the archive takes for this source (the 2026Q3 zip is 558 MB). */
export const EPA_SDWA_MAX_BYTES = 1024 * 1024 * 1024;

/** Files inside the zip the loader reads. */
export const EPA_SDWA_FILES = {
  systems: "SDWA_PUB_WATER_SYSTEMS.csv",
  areas: "SDWA_GEOGRAPHIC_AREAS.csv",
  violations: "SDWA_VIOLATIONS_ENFORCEMENT.csv",
  lead: "SDWA_LCR_SAMPLES.csv",
} as const;

/** EPA OWNER_TYPE_CODE values that can be a general-purpose government. */
export const GOVERNMENT_OWNER_TYPES = ["L", "M"] as const;

/** Lead action level (mg/L) for the 90th-percentile result, as of this snapshot (LCR). */
export const LEAD_ACTION_LEVEL_MG_L = 0.015;
/** Violation and lead counts look back this many years from the snapshot's quarter end. */
export const LOOKBACK_YEARS = 5;

/** Why a row is or is not joined; the only values `match_reason` takes (completeness-tested). */
export const WATER_MATCH_REASONS = {
  matched: "joined to exactly one government",
  owner_not_local_government: "EPA owner type is private, state, federal or tribal",
  district_or_company_name: "the name names a district, authority, association or company",
  numbered_system: "the name carries a number (a district or one of several systems)",
  no_place_name: "nothing is left of the name once utility words are removed",
  no_government_name_match: "no government of that name and type in the system's state",
  no_county_served: "EPA lists no county the system serves, so the county cannot be checked",
  county_mismatch: "governments of that name exist, but none in a county the system serves",
  ambiguous: "more than one government fits the name, type and county",
  population_implausible: "the population served is implausible for the one government that fits",
  government_not_in_directory: "the government matched is not an active directory government",
} as const;
export type WaterMatchReason = keyof typeof WATER_MATCH_REASONS;
export const WATER_MATCH_REASON_KEYS = Object.keys(WATER_MATCH_REASONS) as WaterMatchReason[];

/** How a joined row was matched (`match_method`). */
export const WATER_MATCH_METHODS = {
  name_type_county_population: "name with a government type word, county served, population",
  name_county_population: "bare place name (no type word), county served, population",
  name_county_population_municipal:
    "bare place name shared by a city/village and a township in the county: the city/village",
} as const;
export type WaterMatchMethod = keyof typeof WATER_MATCH_METHODS;

// ---------------------------------------------------------------------------------------------
// CSV

/**
 * Splits EPA's CSV (comma separated, double-quoted fields, "" for a quote, quoted fields may hold
 * newlines) into records as text arrives in chunks. `push` returns the records completed so far;
 * `end` returns the last one. The 4 GB violations file streams through it, never held whole.
 */
export class CsvRecordReader {
  private field = "";
  private record: string[] = [];
  private quoted = false;
  /** The current field started with a quote (only a leading quote opens a quoted field). */
  private wasQuoted = false;
  /** A quote seen inside a quoted field: either an escaped quote or the field's end. */
  private pendingQuote = false;

  push(text: string): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (ch === '"') {
          this.field += '"';
          continue;
        }
        this.quoted = false;
      }
      if (this.quoted) {
        if (ch === '"') this.pendingQuote = true;
        else this.field += ch;
        continue;
      }
      if (ch === '"' && this.field === "" && !this.wasQuoted) {
        this.quoted = true;
        this.wasQuoted = true;
      } else if (ch === ",") {
        this.record.push(this.field);
        this.field = "";
        this.wasQuoted = false;
      } else if (ch === "\n") {
        this.record.push(this.field.endsWith("\r") ? this.field.slice(0, -1) : this.field);
        this.field = "";
        this.wasQuoted = false;
        out.push(this.record);
        this.record = [];
      } else {
        this.field += ch;
      }
    }
    return out;
  }

  end(): string[][] {
    if (this.pendingQuote) {
      this.pendingQuote = false;
      this.quoted = false;
    }
    if (this.field === "" && this.record.length === 0 && !this.wasQuoted) return [];
    this.record.push(this.field);
    const last = this.record;
    this.field = "";
    this.record = [];
    this.wasQuoted = false;
    return [last];
  }
}

/** Header row → column index; throws when a column the loader needs is missing. */
export function columnIndex(header: readonly string[], needed: readonly string[]) {
  const idx: Record<string, number> = {};
  for (const name of needed) {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`column ${name} missing from header`);
    idx[name] = i;
  }
  return (record: readonly string[], name: string): string => (record[idx[name]!] ?? "").trim();
}

/** MM/DD/YYYY → YYYY-MM-DD, or null when blank or malformed. */
export function epaDate(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

/** "2026Q3" → the quarter's last day, "2026-09-30". */
export function quarterEnd(yearQuarter: string): string {
  const m = /^(\d{4})Q([1-4])$/.exec(yearQuarter.trim());
  if (!m) throw new Error(`not a submission quarter: ${yearQuarter}`);
  return `${m[1]}-${["03-31", "06-30", "09-30", "12-31"][Number(m[2]) - 1]}`;
}

/** First day of the lookback window: the day after (asOf minus LOOKBACK_YEARS years). */
export function windowStart(asOf: string): string {
  const d = new Date(`${asOf}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - LOOKBACK_YEARS);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// Systems and areas

export const SYSTEM_COLUMNS = [
  "SUBMISSIONYEARQUARTER",
  "PWSID",
  "PWS_NAME",
  "PRIMACY_AGENCY_CODE",
  "PWS_ACTIVITY_CODE",
  "PWS_TYPE_CODE",
  "OWNER_TYPE_CODE",
  "POPULATION_SERVED_COUNT",
  "SERVICE_CONNECTIONS_COUNT",
  "GW_SW_CODE",
  "IS_WHOLESALER_IND",
  "STATE_CODE",
] as const;

export interface WaterSystemBase {
  pwsid: string;
  name: string;
  state: string;
  owner_type: string;
  population_served: number | null;
  service_connections: number | null;
  source_water: string | null;
  is_wholesaler: boolean;
  /** Submission quarter's end, YYYY-MM-DD: the snapshot's as-of date. */
  as_of: string;
}

const intOrNull = (v: string): number | null => (/^\d+$/.test(v) ? Number(v) : null);

/**
 * The system's state: the PWSID's two-letter prefix (its primacy state) when it is a state code,
 * else the address state. A tribal system with no address state keeps its primacy agency's EPA
 * region number ("06"), so it is stored but matches no government.
 */
export function systemState(pwsid: string, stateCode: string, primacyAgency = ""): string {
  const prefix = pwsid.slice(0, 2).toUpperCase();
  if (/^[A-Z]{2}$/.test(prefix)) return prefix;
  const state = stateCode.toUpperCase();
  return /^[A-Z]{2}$/.test(state) ? state : primacyAgency.toUpperCase();
}

/** A stored state: a USPS code, or an EPA region number for a tribal system with no state. */
export const WATER_STATE_RE = /^([A-Z]{2}|\d{2})$/;

/** One PUB_WATER_SYSTEMS record → a base row, or null unless it is an active community system. */
export function parseSystemRecord(
  get: (r: readonly string[], c: string) => string,
  r: readonly string[],
): WaterSystemBase | null {
  if (get(r, "PWS_ACTIVITY_CODE") !== "A" || get(r, "PWS_TYPE_CODE") !== "CWS") return null;
  const pwsid = get(r, "PWSID");
  const name = get(r, "PWS_NAME");
  if (!pwsid || !name) return null;
  return {
    pwsid,
    name,
    state: systemState(pwsid, get(r, "STATE_CODE"), get(r, "PRIMACY_AGENCY_CODE")),
    owner_type: get(r, "OWNER_TYPE_CODE"),
    population_served: intOrNull(get(r, "POPULATION_SERVED_COUNT")),
    service_connections: intOrNull(get(r, "SERVICE_CONNECTIONS_COUNT")),
    source_water: get(r, "GW_SW_CODE") || null,
    is_wholesaler: get(r, "IS_WHOLESALER_IND") === "Y",
    as_of: quarterEnd(get(r, "SUBMISSIONYEARQUARTER")),
  };
}

export const AREA_COLUMNS = ["PWSID", "AREA_TYPE_CODE", "ANSI_ENTITY_CODE", "CITY_SERVED"] as const;

export interface ServedAreas {
  /** County FIPS (CCC) within the system's state. */
  counties: Set<string>;
  cities: Set<string>;
}

/** Adds one GEOGRAPHIC_AREAS record (county CN or city CT) to the per-system map. */
export function addAreaRecord(
  areas: Map<string, ServedAreas>,
  get: (r: readonly string[], c: string) => string,
  r: readonly string[],
): void {
  const type = get(r, "AREA_TYPE_CODE");
  if (type !== "CN" && type !== "CT") return;
  const pwsid = get(r, "PWSID");
  let a = areas.get(pwsid);
  if (!a) {
    a = { counties: new Set(), cities: new Set() };
    areas.set(pwsid, a);
  }
  if (type === "CN") {
    const code = get(r, "ANSI_ENTITY_CODE");
    if (/^\d{3}$/.test(code)) a.counties.add(code);
  } else {
    const city = get(r, "CITY_SERVED");
    if (city) a.cities.add(city.toUpperCase());
  }
}

// ---------------------------------------------------------------------------------------------
// Violations and lead

export const VIOLATION_COLUMNS = [
  "PWSID",
  "VIOLATION_ID",
  "COMPL_PER_BEGIN_DATE",
  "IS_HEALTH_BASED_IND",
  "VIOLATION_STATUS",
  "RULE_CODE",
] as const;

/** VIOLATION_STATUS values that mean not yet returned to compliance. */
export const OPEN_VIOLATION_STATUSES = ["Unaddressed", "Addressed"] as const;
export const LEAD_COPPER_RULE_CODE = "350";

export interface ViolationTotals {
  violations_5y: number;
  health_violations_5y: number;
  open_health_violations: number;
  lead_copper_violations_5y: number;
  last_health_violation: string | null;
}

/**
 * Per-system violation aggregates. The violations file repeats a violation once per enforcement
 * action, so each violation id is counted once per system.
 */
export class ViolationAggregator {
  private readonly seen = new Map<string, Set<string>>();
  private readonly totals = new Map<string, ViolationTotals>();

  constructor(
    private readonly keep: ReadonlySet<string>,
    private readonly since: string,
  ) {}

  add(get: (r: readonly string[], c: string) => string, r: readonly string[]): void {
    const pwsid = get(r, "PWSID");
    if (!this.keep.has(pwsid)) return;
    const id = get(r, "VIOLATION_ID");
    if (!id) return;
    let ids = this.seen.get(pwsid);
    if (!ids) {
      ids = new Set();
      this.seen.set(pwsid, ids);
    }
    if (ids.has(id)) return;
    ids.add(id);
    const t = this.totals.get(pwsid) ?? emptyViolations();
    this.totals.set(pwsid, t);
    const begin = epaDate(get(r, "COMPL_PER_BEGIN_DATE"));
    const recent = begin !== null && begin >= this.since;
    const health = get(r, "IS_HEALTH_BASED_IND") === "Y";
    if (recent) {
      t.violations_5y++;
      if (health) t.health_violations_5y++;
      if (get(r, "RULE_CODE") === LEAD_COPPER_RULE_CODE) t.lead_copper_violations_5y++;
    }
    if (health) {
      if ((OPEN_VIOLATION_STATUSES as readonly string[]).includes(get(r, "VIOLATION_STATUS"))) {
        t.open_health_violations++;
      }
      if (begin && (t.last_health_violation === null || begin > t.last_health_violation)) {
        t.last_health_violation = begin;
      }
    }
  }

  get(pwsid: string): ViolationTotals {
    return this.totals.get(pwsid) ?? emptyViolations();
  }
}

function emptyViolations(): ViolationTotals {
  return {
    violations_5y: 0,
    health_violations_5y: 0,
    open_health_violations: 0,
    lead_copper_violations_5y: 0,
    last_health_violation: null,
  };
}

export const LEAD_COLUMNS = [
  "PWSID",
  "SAMPLE_ID",
  "SAMPLING_END_DATE",
  "CONTAMINANT_CODE",
  "SAMPLE_MEASURE",
  "UNIT_OF_MEASURE",
] as const;

export interface LeadTotals {
  lead_90th_mg_l: number | null;
  lead_90th_date: string | null;
  lead_exceedances_5y: number;
}

/** Per-system 90th-percentile lead (PB90, mg/L): newest result and recent exceedances. */
export class LeadAggregator {
  private readonly seen = new Map<string, Set<string>>();
  private readonly totals = new Map<string, LeadTotals>();

  constructor(
    private readonly keep: ReadonlySet<string>,
    private readonly since: string,
  ) {}

  add(get: (r: readonly string[], c: string) => string, r: readonly string[]): void {
    const unit = get(r, "UNIT_OF_MEASURE").toLowerCase();
    const scale = unit === "mg/l" ? 1 : unit === "ug/l" ? 0.001 : null;
    if (get(r, "CONTAMINANT_CODE") !== "PB90" || scale === null) return;
    const pwsid = get(r, "PWSID");
    if (!this.keep.has(pwsid)) return;
    const measure = get(r, "SAMPLE_MEASURE");
    const end = epaDate(get(r, "SAMPLING_END_DATE"));
    if (!/^\d*\.?\d+$/.test(measure) || end === null) return;
    const id = get(r, "SAMPLE_ID");
    let ids = this.seen.get(pwsid);
    if (!ids) {
      ids = new Set();
      this.seen.set(pwsid, ids);
    }
    if (id && ids.has(id)) return;
    if (id) ids.add(id);
    // Division, not rounding: 9 / 1000 is exactly 0.009, and a mg/L value is kept as published
    // (rounding could pull 0.0150004 down to the action level).
    const value = scale === 1 ? Number(measure) : Number(measure) / 1000;
    const t = this.totals.get(pwsid) ?? {
      lead_90th_mg_l: null,
      lead_90th_date: null,
      lead_exceedances_5y: 0,
    };
    this.totals.set(pwsid, t);
    // Newest period wins; for two results with the same end date, the higher one (conservative).
    if (
      t.lead_90th_date === null ||
      end > t.lead_90th_date ||
      (end === t.lead_90th_date && value > (t.lead_90th_mg_l ?? -1))
    ) {
      t.lead_90th_date = end;
      t.lead_90th_mg_l = value;
    }
    if (end >= this.since && value > LEAD_ACTION_LEVEL_MG_L) t.lead_exceedances_5y++;
  }

  get(pwsid: string): LeadTotals {
    return (
      this.totals.get(pwsid) ?? {
        lead_90th_mg_l: null,
        lead_90th_date: null,
        lead_exceedances_5y: 0,
      }
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Names and the matcher

/** Normalized words: upper case, '&' → AND, punctuation dropped, common abbreviations spelled. */
export function nameTokens(name: string): string[] {
  const words = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/['’.]/g, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  return words.map((w) => ABBREVIATIONS[w] ?? w);
}

const ABBREVIATIONS: Record<string, string> = {
  ST: "SAINT",
  STE: "SAINTE",
  MT: "MOUNT",
  FT: "FORT",
  PT: "POINT",
  TWP: "TOWNSHIP",
  TWNSHP: "TOWNSHIP",
  BORO: "BOROUGH",
  VLG: "VILLAGE",
  VIL: "VILLAGE",
  CTY: "CITY",
  CNTY: "COUNTY",
};

/**
 * Words that mean the owner is not a city, town or county itself: districts, authorities,
 * associations, companies, subdivisions, regional or rural systems. `CO` is here because EPA uses
 * it for both "company" and "county".
 */
export const NON_GOVERNMENT_WORDS = new Set([
  "DISTRICT",
  "DIST",
  "DISTR",
  "WD",
  "PWD",
  "RWD",
  "PWSD",
  "WSD",
  "CWD",
  "MWD",
  "MUD",
  "PUD",
  "UD",
  "SUD",
  "WSC",
  "FWSD",
  "WCID",
  "GID",
  "ID",
  "AUTHORITY",
  "AUTH",
  "PWA",
  "ASSOCIATION",
  "ASSN",
  "ASSOC",
  "ASSO",
  "CORP",
  "CORPORATION",
  "INC",
  "COOP",
  "COOPERATIVE",
  "COMPANY",
  "CO",
  "LLC",
  "LTD",
  "SUBDIVISION",
  "SUBD",
  "MHP",
  "MOBILE",
  "RV",
  "HOA",
  "MUA",
  "COMMISSION",
  "COMM",
  "CONSORTIUM",
  "TRUST",
  "AGENCY",
  "SANITARY",
  "CONSERVANCY",
  "IMPROVEMENT",
  "REGIONAL",
  "RURAL",
  "JOINT",
  // Public service districts and authorities (WV PSD, VA PSA, W&SA / W&SD, UT WCD, TX CRD ...).
  "PSD",
  "PSWD",
  "PSA",
  "WCD",
  "WID",
  "CRD",
  "CSD",
  "CSA",
  "WSA",
  "SA",
  "SD",
  "WA",
  "SUBDISTRICT",
  "DISTRICTS",
  // Schools are their own governments (colleges too: see nonGovernmentName; COLLEGE and
  // UNIVERSITY alone are not here, for College Station and University Park).
  "SCHOOL",
  "SCHOOLS",
]);

/** Word starts that mark the same, for names EPA truncated ("WATER AUTHORI"). */
const NON_GOVERNMENT_PREFIXES = [
  "DISTRICT",
  "AUTHORI",
  "SUBDIST",
  "ASSOCIAT",
  "CORPORAT",
  "COOPERAT",
];

const nonGovernmentWord = (t: string): boolean =>
  NON_GOVERNMENT_WORDS.has(t) || NON_GOVERNMENT_PREFIXES.some((p) => t.startsWith(p));

/** Words a city's water system adds to the city's name. */
export const UTILITY_WORDS = new Set([
  "WATER",
  "WATERS",
  "WATERWORKS",
  "WATERWORK",
  "WORKS",
  "WWKS",
  "WW",
  "SYSTEM",
  "SYSTEMS",
  "SYS",
  "DEPT",
  "DEPARTMENT",
  "DIV",
  "DIVISION",
  "UTILITY",
  "UTILITIES",
  "UTIL",
  "UTILS",
  "MUNICIPAL",
  "MUNI",
  "PUBLIC",
  "PWS",
  "SUPPLY",
  "PLANT",
  "SERVICE",
  "SERVICES",
  "BOARD",
  "BPW",
  "UB",
  "WELL",
  "WELLS",
  "WELLFIELD",
  "AND",
  "LIGHT",
  "LIGHTS",
  "POWER",
  "GAS",
  "SEWER",
  "ELECTRIC",
  "TREATMENT",
  "DISTRIBUTION",
  "FACILITY",
  "FACILITIES",
  "OF",
  "THE",
]);

/** Government type words a system name can carry → the government kind they name. */
const TYPE_WORDS: Record<string, GovernmentKind> = {
  CITY: "CITY",
  TOWN: "TOWN",
  VILLAGE: "VILLAGE",
  BOROUGH: "BOROUGH",
  TOWNSHIP: "TOWNSHIP",
  COUNTY: "COUNTY",
  PARISH: "PARISH",
};

export type GovernmentKind =
  | "CITY"
  | "TOWN"
  | "VILLAGE"
  | "BOROUGH"
  | "TOWNSHIP"
  | "COUNTY"
  | "PARISH"
  | "PLANTATION"
  | "OTHER";

/** Census UNIT_NAME prefixes, longest first, with the kind each names. */
const CENSUS_PREFIXES: readonly [string, GovernmentKind][] = [
  ["CITY AND COUNTY OF", "COUNTY"],
  ["CITY AND BOROUGH OF", "BOROUGH"],
  ["URBAN COUNTY GOVERNMENT OF", "COUNTY"],
  ["CONSOLIDATED GOVERNMENT OF", "OTHER"],
  ["METROPOLITAN GOVERNMENT OF", "OTHER"],
  ["UNIFIED GOVERNMENT OF", "OTHER"],
  ["METRO GOVERNMENT OF", "OTHER"],
  ["CHARTER TOWNSHIP OF", "TOWNSHIP"],
  ["CIVIL TOWNSHIP OF", "TOWNSHIP"],
  ["METRO TOWNSHIP OF", "TOWNSHIP"],
  ["CITY PARISH OF", "PARISH"],
  ["MUNICIPALITY OF", "OTHER"],
  ["CORPORATION OF", "OTHER"],
  ["PLANTATION OF", "PLANTATION"],
  ["TOWNSHIP OF", "TOWNSHIP"],
  ["VILLAGE OF", "VILLAGE"],
  ["BOROUGH OF", "BOROUGH"],
  ["PARISH OF", "PARISH"],
  ["COUNTY OF", "COUNTY"],
  ["CITY OF", "CITY"],
  ["TOWN OF", "TOWN"],
];

/** A Census UNIT_NAME → its kind and its place name ("CITY OF ST. LOUIS" → CITY, SAINT LOUIS). */
export function parseGovernmentName(unitName: string): { kind: GovernmentKind; base: string } {
  const tokens = nameTokens(unitName).join(" ");
  for (const [prefix, kind] of CENSUS_PREFIXES) {
    const p = nameTokens(prefix).join(" ");
    if (tokens.startsWith(`${p} `)) return { kind, base: tokens.slice(p.length + 1) };
  }
  return { kind: "OTHER", base: tokens };
}

const PWSID_RE = /^[A-Z]{2}\d{7}$/;

/** One way to read a system's name: a place name, and the government type it names, if any. */
export interface NameReading {
  base: string;
  kind: GovernmentKind | null;
}

export type SystemNameParse =
  | { ok: true; readings: NameReading[] }
  | { ok: false; reason: "district_or_company_name" | "numbered_system" | "no_place_name" };

const stripUtility = (tokens: string[]): string[] => {
  let start = 0;
  let end = tokens.length;
  while (start < end && UTILITY_WORDS.has(tokens[start]!)) start++;
  while (end > start && UTILITY_WORDS.has(tokens[end - 1]!)) end--;
  return tokens.slice(start, end);
};

/**
 * Reads a PWS_NAME as a place name plus an optional government type. Several readings can come
 * back ("KANSAS CITY WATER" is the city of Kansas, or the place Kansas City); the matcher takes a
 * government only when all readings together point at exactly one.
 */
export function parseSystemName(pwsName: string): SystemNameParse {
  // Some states append the system's own PWSID ("DARLINGTON CITY OF (SC1610001)").
  const tokens = nameTokens(pwsName).filter((t) => !PWSID_RE.test(t));
  if (
    tokens.some(nonGovernmentWord) ||
    tokens.some((t, i) => t === "COLLEGE" && tokens[i - 1] === "COMMUNITY")
  ) {
    return { ok: false, reason: "district_or_company_name" };
  }
  if (tokens.some((t) => /\d/.test(t))) return { ok: false, reason: "numbered_system" };
  const core = stripUtility(tokens);
  if (core.length === 0) return { ok: false, reason: "no_place_name" };

  const readings: NameReading[] = [];
  const add = (base: string[], kind: GovernmentKind | null) => {
    const b = stripUtility(base).join(" ");
    if (b && !readings.some((r) => r.base === b && r.kind === kind))
      readings.push({ base: b, kind });
  };
  const first = core[0]!;
  const last = core[core.length - 1]!;
  // "CITY OF X", "TOWN OF X ..."
  if (TYPE_WORDS[first] && core[1] === "OF") add(core.slice(2), TYPE_WORDS[first]);
  // "X CITY OF" / "X, CITY OF" (the comma is gone by now): OF was stripped as a utility word, so
  // the type word is the last token.
  if (TYPE_WORDS[last] && core.length > 1) {
    add(core.slice(0, -1), TYPE_WORDS[last]);
    // "KANSAS CITY": the type word may be part of the place's own name.
    add(core, null);
  }
  if (readings.length === 0) {
    // A county's system named for an area or facility ("SEMINOLE COUNTY NORTHWEST", "PIKE
    // COUNTY CORRECTIONAL FACIL"): counties run many. A city/town/village word in the middle is
    // not read this way ("LAKE VILLAGE ESTATES" is a subdivision, not the village of Lake).
    const i = core.findIndex((t) => t === "COUNTY" || t === "PARISH");
    if (i > 0) add(core.slice(0, i), TYPE_WORDS[core[i]!]!);
    add(core, null);
  }
  return readings.length > 0 ? { ok: true, readings } : { ok: false, reason: "no_place_name" };
}

/** A directory government as the matcher needs it. */
export interface MatchGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  fips_county: string | null;
  population: number | null;
}

export interface GovernmentIndex {
  byName: Map<string, { gov: MatchGovernment; kind: GovernmentKind }[]>;
}

const nameKey = (state: string, base: string) => `${state}|${base}`;

export function buildGovernmentIndex(govs: readonly MatchGovernment[]): GovernmentIndex {
  const byName = new Map<string, { gov: MatchGovernment; kind: GovernmentKind }[]>();
  for (const gov of govs) {
    const { kind, base } = parseGovernmentName(gov.name);
    const key = nameKey(gov.state, base);
    const list = byName.get(key) ?? [];
    list.push({ gov, kind });
    byName.set(key, list);
  }
  return { byName };
}

/** Does a government of this Census kind and type fit the type word a system name used? */
function kindFits(
  named: GovernmentKind | null,
  gov: MatchGovernment,
  kind: GovernmentKind,
): boolean {
  if (named === "COUNTY" || named === "PARISH") {
    return gov.gov_type === "county" || kind === "COUNTY" || kind === "PARISH";
  }
  // A township word names a township; a city, village or borough word names a municipality
  // (Census "TOWN OF MERTENS" is a TX city, "CITY OF ESCALANTE" a Utah town: those words mix).
  // TOWN is either: New England, New York and Wisconsin towns are Census townships.
  if (named === "TOWNSHIP") return gov.gov_type === "township";
  if (named === "CITY" || named === "VILLAGE" || named === "BOROUGH") {
    return gov.gov_type === "municipal";
  }
  // No type word, or TOWN: never a county.
  return gov.gov_type === "municipal" || gov.gov_type === "township";
}

/**
 * Is the population served plausible for this government? Too large: a system serving more than
 * ten times the government's people (and 10,000 more) is someone else's. Too small, for a bare
 * name only: under a twentieth of a city's people is more likely a namesake (a subdivision, a
 * park) than the city's own system. A county system may serve a small part of its county.
 */
export function populationPlausible(
  served: number | null,
  gov: MatchGovernment,
  typed: boolean,
): boolean {
  const pop = gov.population;
  if (served === null || pop === null || pop <= 0) return true;
  // A typed name ("CITY OF COCOA") is strong evidence: regional and resort systems can serve many
  // times their own people. A bare name gets a tighter cap.
  if (served > (typed ? Math.max(100 * pop, pop + 10_000) : Math.max(10 * pop, pop + 10_000))) {
    return false;
  }
  if (!typed && gov.gov_type !== "county" && served * 20 < pop) return false;
  return true;
}

export interface MatchResult {
  government_id: string | null;
  match_method: WaterMatchMethod | null;
  match_reason: WaterMatchReason;
}

const unmatched = (reason: WaterMatchReason): MatchResult => ({
  government_id: null,
  match_method: null,
  match_reason: reason,
});

/** Joins one system to at most one government (see the module comment for the rules). */
export function matchWaterSystem(
  sys: Pick<WaterSystemBase, "name" | "state" | "owner_type" | "population_served">,
  countiesServed: ReadonlySet<string>,
  index: GovernmentIndex,
): MatchResult {
  if (!(GOVERNMENT_OWNER_TYPES as readonly string[]).includes(sys.owner_type)) {
    return unmatched("owner_not_local_government");
  }
  const parsed = parseSystemName(sys.name);
  if (!parsed.ok) return unmatched(parsed.reason);

  // Every government any reading names, with the type words (null = none) that named it.
  const named = new Map<
    string,
    { gov: MatchGovernment; kind: GovernmentKind; namedAs: Set<GovernmentKind | null> }
  >();
  for (const reading of parsed.readings) {
    for (const entry of index.byName.get(nameKey(sys.state, reading.base)) ?? []) {
      if (!kindFits(reading.kind, entry.gov, entry.kind)) continue;
      const n = named.get(entry.gov.id) ?? { ...entry, namedAs: new Set() };
      n.namedAs.add(reading.kind);
      named.set(entry.gov.id, n);
    }
  }
  if (named.size === 0) return unmatched("no_government_name_match");
  if (countiesServed.size === 0) return unmatched("no_county_served");
  let fits = [...named.values()].filter(
    (n) => n.gov.fips_county !== null && countiesServed.has(n.gov.fips_county),
  );
  if (fits.length === 0) return unmatched("county_mismatch");
  if (fits.length > 1) {
    // "X VILLAGE" when both the town and the village of X are in the county: the type word the
    // name used decides, when exactly one government's Census kind is that word.
    // Only when every fit came from a typed reading: "UNION CITY" may be the city of Union or a
    // place named Union City, and when both fit, the name does not say which.
    const exact = fits.filter((n) => n.namedAs.has(n.kind));
    const typedOnly = fits.every((n) => [...n.namedAs].some((k) => k !== null));
    if (exact.length === 1 && typedOnly) {
      fits = exact;
    } else {
      // A bare name ("GLADSTONE") shared by one city or village and townships of the same name in
      // the county: the city or village (townships rarely run community water systems; a
      // township's own system says TOWNSHIP or TOWN). Recorded as its own method so it can be
      // audited or excluded.
      const municipal = fits.filter((n) => n.gov.gov_type === "municipal");
      const bare = [...fits.flatMap((n) => [...n.namedAs])].every((k) => k === null);
      if (!bare || municipal.length !== 1 || fits.some((n) => n.gov.gov_type === "county")) {
        return unmatched("ambiguous");
      }
      const only = municipal[0]!;
      if (!populationPlausible(sys.population_served, only.gov, false)) {
        return unmatched("population_implausible");
      }
      return {
        government_id: only.gov.id,
        match_method: "name_county_population_municipal",
        match_reason: "matched",
      };
    }
  }
  const only = fits[0]!;
  const typed = [...only.namedAs].some((k) => k !== null);
  if (!populationPlausible(sys.population_served, only.gov, typed)) {
    return unmatched("population_implausible");
  }
  return {
    government_id: only.gov.id,
    match_method: typed ? "name_type_county_population" : "name_county_population",
    match_reason: "matched",
  };
}

// ---------------------------------------------------------------------------------------------
// Rows, validation, storage

export interface WaterSystemRow extends ViolationTotals, LeadTotals {
  pwsid: string;
  name: string;
  state: string;
  owner_type: string;
  population_served: number | null;
  service_connections: number | null;
  source_water: string | null;
  is_wholesaler: boolean;
  counties_served: string | null;
  cities_served: string | null;
  government_id: string | null;
  match_method: WaterMatchMethod | null;
  match_reason: WaterMatchReason;
}

/** Assembles the stored rows from the parsed pieces and the matcher. */
export function buildWaterRows(
  systems: readonly WaterSystemBase[],
  areas: ReadonlyMap<string, ServedAreas>,
  violations: ViolationAggregator,
  lead: LeadAggregator,
  index: GovernmentIndex,
): WaterSystemRow[] {
  return systems.map((s) => {
    const a = areas.get(s.pwsid);
    const counties = a?.counties ?? new Set<string>();
    return {
      pwsid: s.pwsid,
      name: s.name,
      state: s.state,
      owner_type: s.owner_type,
      population_served: s.population_served,
      service_connections: s.service_connections,
      source_water: s.source_water,
      is_wholesaler: s.is_wholesaler,
      counties_served: counties.size ? [...counties].sort().join(",") : null,
      cities_served: a?.cities.size ? [...a.cities].sort().join(" | ") : null,
      ...violations.get(s.pwsid),
      ...lead.get(s.pwsid),
      ...matchWaterSystem(s, counties, index),
    };
  });
}

export class WaterInputError extends Error {}

/** Rows per upsert request (22 bound parameters each; D1 statements are chunked below that). */
export const MAX_WATER_UPSERT_ROWS = 500;
const D1_MAX_PARAMS = 100;
const WATER_COLUMNS = [
  "pwsid",
  "name",
  "state",
  "owner_type",
  "population_served",
  "service_connections",
  "source_water",
  "is_wholesaler",
  "counties_served",
  "cities_served",
  "violations_5y",
  "health_violations_5y",
  "open_health_violations",
  "lead_copper_violations_5y",
  "last_health_violation",
  "lead_90th_mg_l",
  "lead_90th_date",
  "lead_exceedances_5y",
  "government_id",
  "match_method",
  "match_reason",
] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function field<T>(ok: boolean, value: T, name: string): T {
  if (!ok) throw new WaterInputError(`invalid ${name}`);
  return value;
}

const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isOptCount = (v: unknown): v is number | null => v === null || isCount(v);
const isOptText = (v: unknown): v is string | null =>
  v === null || (typeof v === "string" && v.length > 0 && v.length <= 2000);

/** Checks one posted row's shape and vocabulary; throws WaterInputError naming the bad field. */
export function validateWaterRow(raw: unknown): WaterSystemRow {
  if (typeof raw !== "object" || raw === null) throw new WaterInputError("row must be an object");
  const r = raw as Record<string, unknown>;
  const reason = r["match_reason"];
  const method = r["match_method"];
  const gid = r["government_id"];
  const row: WaterSystemRow = {
    pwsid: field(
      typeof r["pwsid"] === "string" && /^[A-Z0-9]{9}$/.test(r["pwsid"]),
      r["pwsid"] as string,
      "pwsid",
    ),
    name: field(isOptText(r["name"]) && r["name"] !== null, r["name"] as string, "name"),
    state: field(
      typeof r["state"] === "string" && WATER_STATE_RE.test(r["state"]),
      r["state"] as string,
      "state",
    ),
    owner_type: field(
      typeof r["owner_type"] === "string" && /^[A-Z]?$/.test(r["owner_type"]),
      r["owner_type"] as string,
      "owner_type",
    ),
    population_served: field(
      isOptCount(r["population_served"]),
      r["population_served"] as number | null,
      "population_served",
    ),
    service_connections: field(
      isOptCount(r["service_connections"]),
      r["service_connections"] as number | null,
      "service_connections",
    ),
    source_water: field(
      isOptText(r["source_water"]),
      r["source_water"] as string | null,
      "source_water",
    ),
    is_wholesaler: field(
      typeof r["is_wholesaler"] === "boolean",
      r["is_wholesaler"] as boolean,
      "is_wholesaler",
    ),
    counties_served: field(
      r["counties_served"] === null ||
        (typeof r["counties_served"] === "string" && /^\d{3}(,\d{3})*$/.test(r["counties_served"])),
      r["counties_served"] as string | null,
      "counties_served",
    ),
    cities_served: field(
      isOptText(r["cities_served"]),
      r["cities_served"] as string | null,
      "cities_served",
    ),
    violations_5y: field(
      isCount(r["violations_5y"]),
      r["violations_5y"] as number,
      "violations_5y",
    ),
    health_violations_5y: field(
      isCount(r["health_violations_5y"]),
      r["health_violations_5y"] as number,
      "health_violations_5y",
    ),
    open_health_violations: field(
      isCount(r["open_health_violations"]),
      r["open_health_violations"] as number,
      "open_health_violations",
    ),
    lead_copper_violations_5y: field(
      isCount(r["lead_copper_violations_5y"]),
      r["lead_copper_violations_5y"] as number,
      "lead_copper_violations_5y",
    ),
    last_health_violation: field(
      r["last_health_violation"] === null ||
        (typeof r["last_health_violation"] === "string" &&
          DATE_RE.test(r["last_health_violation"])),
      r["last_health_violation"] as string | null,
      "last_health_violation",
    ),
    lead_90th_mg_l: field(
      r["lead_90th_mg_l"] === null ||
        (typeof r["lead_90th_mg_l"] === "number" &&
          Number.isFinite(r["lead_90th_mg_l"]) &&
          r["lead_90th_mg_l"] >= 0),
      r["lead_90th_mg_l"] as number | null,
      "lead_90th_mg_l",
    ),
    lead_90th_date: field(
      r["lead_90th_date"] === null ||
        (typeof r["lead_90th_date"] === "string" && DATE_RE.test(r["lead_90th_date"])),
      r["lead_90th_date"] as string | null,
      "lead_90th_date",
    ),
    lead_exceedances_5y: field(
      isCount(r["lead_exceedances_5y"]),
      r["lead_exceedances_5y"] as number,
      "lead_exceedances_5y",
    ),
    government_id: field(
      gid === null || (typeof gid === "string" && /^\d{6}$/.test(gid)),
      gid as string | null,
      "government_id",
    ),
    match_method: field(
      method === null ||
        (typeof method === "string" &&
          Object.prototype.hasOwnProperty.call(WATER_MATCH_METHODS, method)),
      method as WaterMatchMethod | null,
      "match_method",
    ),
    match_reason: field(
      typeof reason === "string" &&
        Object.prototype.hasOwnProperty.call(WATER_MATCH_REASONS, reason),
      reason as WaterMatchReason,
      "match_reason",
    ),
  };
  // A joined row is exactly: a government, a method, reason matched.
  const joined = row.government_id !== null;
  if (joined !== (row.match_reason === "matched") || joined !== (row.match_method !== null)) {
    throw new WaterInputError("government_id, match_method and match_reason disagree");
  }
  return row;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Writes rows shaped from an epa_sdwa snapshot. A row matched to a government that is not an
 * active directory government is written unjoined with reason government_not_in_directory, so
 * a stored join always points at a live government.
 */
/**
 * The quarter each stored EPA file runs to, by the day we downloaded it. The file says so in every
 * record, but the table keeps only the snapshot, and the page needs it to date its five years.
 * upsertWaterSystems refuses a file with no entry here, so a load cannot go out undated: store the
 * file (the loader does), add the line the refusal prints, deploy, run the loader again.
 */
export const EPA_WATER_AS_OF: Readonly<Record<string, string>> = { "2026-12-03": "2026-09-30" };

/** Why a file downloaded at `fetchedAt` that runs to `asOf` may not be loaded; null when it may. */
export function epaAsOfProblem(
  fetchedAt: string,
  asOf: string,
  known: Readonly<Record<string, string>> = EPA_WATER_AS_OF,
): string | null {
  if (!/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(asOf))
    return `as_of must be the last day of a quarter (YYYY-MM-DD), not "${asOf}"`;
  const day = fetchedAt.slice(0, 10);
  if (known[day] === asOf) return null;
  return known[day] === undefined
    ? `EPA_WATER_AS_OF (core/src/epa-water.ts) has no entry for this file; add "${day}": "${asOf}", deploy, then load again`
    : `EPA_WATER_AS_OF says the file of ${day} runs to ${known[day]}, but this one runs to ${asOf}`;
}

export async function upsertWaterSystems(
  db: D1Database,
  snapshotId: number,
  asOf: string,
  rows: readonly WaterSystemRow[],
): Promise<{ upserted: number; joined: number; not_in_directory: number }> {
  const snap = await db
    .prepare(`SELECT source, fetched_at FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string; fetched_at: string }>();
  if (!snap) throw new WaterInputError(`unknown snapshot ${snapshotId}`);
  if (snap.source !== EPA_SDWA_SOURCE) {
    throw new WaterInputError(`snapshot ${snapshotId} is ${snap.source}, not ${EPA_SDWA_SOURCE}`);
  }
  const undated = epaAsOfProblem(snap.fetched_at, asOf);
  if (undated) throw new WaterInputError(undated);
  if (rows.length === 0) return { upserted: 0, joined: 0, not_in_directory: 0 };
  if (new Set(rows.map((r) => r.pwsid)).size !== rows.length) {
    throw new WaterInputError("duplicate pwsid in one request");
  }
  const wanted = [...new Set(rows.flatMap((r) => (r.government_id ? [r.government_id] : [])))];
  const live = new Set<string>();
  for (const ids of chunk(wanted, D1_MAX_PARAMS)) {
    const { results } = await db
      .prepare(
        `SELECT id FROM governments WHERE is_active = 1 AND id IN (${ids.map(() => "?").join(", ")})`,
      )
      .bind(...ids)
      .all<{ id: string }>();
    for (const r of results) live.add(r.id);
  }
  let notInDirectory = 0;
  const stored = rows.map((r) => {
    if (r.government_id === null || live.has(r.government_id)) return r;
    notInDirectory++;
    return {
      ...r,
      government_id: null,
      match_method: null,
      match_reason: "government_not_in_directory" as const,
    };
  });

  const columns = ["snapshot_id", ...WATER_COLUMNS];
  const perRow = columns.length;
  const updates = WATER_COLUMNS.filter((c) => c !== "pwsid")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const stmts = chunk(stored, Math.floor(D1_MAX_PARAMS / perRow)).map((c) => {
    const binds: (string | number | null)[] = [];
    for (const r of c) {
      binds.push(
        snapshotId,
        ...WATER_COLUMNS.map((k) => {
          const v = r[k];
          return typeof v === "boolean" ? (v ? 1 : 0) : v;
        }),
      );
    }
    return db
      .prepare(
        `INSERT INTO src_epa_water_systems (${columns.join(", ")})
         VALUES ${c.map(() => `(${Array(perRow).fill("?").join(", ")})`).join(", ")}
         ON CONFLICT (snapshot_id, pwsid) DO UPDATE SET ${updates}`,
      )
      .bind(...binds);
  });
  await db.batch(stmts);
  return {
    upserted: stored.length,
    joined: stored.filter((r) => r.government_id !== null).length,
    not_in_directory: notInDirectory,
  };
}

export interface WaterCoverage {
  gov_type: string;
  governments: number;
  with_system: number;
  pct: number;
  population: number;
  pop_with_system: number;
  pop_pct: number;
}

export interface WaterStatus {
  source: typeof EPA_SDWA_SOURCE;
  snapshot: {
    id: number;
    sha256: string;
    fetched_at: string;
    r2_key: string;
    row_count: number | null;
  } | null;
  rows: number;
  joined_rows: number;
  /** Systems a local government or public/private partnership owns (the joinable universe). */
  local_owner_rows: number;
  reasons: { match_reason: string; rows: number; population_served: number }[];
  coverage: WaterCoverage[];
}

const COVERAGE_COLUMNS = `COUNT(*) governments,
  SUM(g.hit) with_system,
  ROUND(100.0 * SUM(g.hit) / MAX(COUNT(*), 1), 1) pct,
  COALESCE(SUM(g.population), 0) population,
  COALESCE(SUM(CASE WHEN g.hit THEN g.population END), 0) pop_with_system,
  ROUND(100.0 * COALESCE(SUM(CASE WHEN g.hit THEN g.population END), 0)
        / MAX(COALESCE(SUM(g.population), 0), 1), 1) pop_pct`;

/**
 * Active governments, each flagged once when it has a joined system in snapshot ?1. An IN list
 * (built once, hashed), not a LEFT JOIN onto a derived table: D1 builds no automatic index for
 * the derived table, so that join scanned every joined system for each of the 38,000
 * governments and timed out in production (2026-12-03), while local SQLite was fast.
 */
export const WATER_COVERAGE_FROM = `FROM (SELECT gov_type, population,
    id IN (SELECT government_id FROM src_epa_water_systems
           WHERE snapshot_id = ?1 AND government_id IS NOT NULL) hit
  FROM governments WHERE is_active = 1) g`;

/** Join rate of the newest loaded snapshot: by reason, and governments covered by count/pop. */
export async function waterStatus(db: D1Database): Promise<WaterStatus> {
  const latest = await db
    .prepare(
      `SELECT s.id, s.sha256, s.fetched_at, s.r2_key, s.row_count FROM source_snapshots s
       WHERE s.id IN (SELECT DISTINCT snapshot_id FROM src_epa_water_systems)
       ORDER BY s.row_count IS NOT NULL DESC, s.id DESC LIMIT 1`,
    )
    .first<NonNullable<WaterStatus["snapshot"]>>();
  if (!latest) {
    return {
      source: EPA_SDWA_SOURCE,
      snapshot: null,
      rows: 0,
      joined_rows: 0,
      local_owner_rows: 0,
      reasons: [],
      coverage: [],
    };
  }
  // One row per government (a city may run several systems), so sums are not inflated.
  const from = WATER_COVERAGE_FROM;
  const [counts, reasons, coverage] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) rows, COUNT(government_id) joined_rows,
                SUM(owner_type IN ('L', 'M')) local_owner_rows
         FROM src_epa_water_systems WHERE snapshot_id = ?1`,
      )
      .bind(latest.id),
    db
      .prepare(
        `SELECT match_reason, COUNT(*) rows, COALESCE(SUM(population_served), 0) population_served
         FROM src_epa_water_systems WHERE snapshot_id = ?1
         GROUP BY match_reason ORDER BY rows DESC`,
      )
      .bind(latest.id),
    db
      .prepare(
        `SELECT 'all' gov_type, ${COVERAGE_COLUMNS} ${from}
         UNION ALL
         SELECT * FROM (SELECT g.gov_type, ${COVERAGE_COLUMNS} ${from} GROUP BY g.gov_type
                        ORDER BY g.gov_type)`,
      )
      .bind(latest.id),
  ]);
  const c = (counts?.results?.[0] ?? {}) as Record<string, number | null>;
  return {
    source: EPA_SDWA_SOURCE,
    snapshot: latest,
    rows: c["rows"] ?? 0,
    joined_rows: c["joined_rows"] ?? 0,
    local_owner_rows: c["local_owner_rows"] ?? 0,
    reasons: (reasons?.results ?? []) as WaterStatus["reasons"],
    coverage: (coverage?.results ?? []) as WaterCoverage[],
  };
}

/** Active directory governments of one state, as the matcher needs them (the loader's input). */
export async function listMatchGovernments(
  db: D1Database,
  state: string,
): Promise<MatchGovernment[]> {
  if (!/^[A-Z]{2}$/.test(state)) throw new WaterInputError("state must be a two-letter USPS code");
  const { results } = await db
    .prepare(
      `SELECT id, name, gov_type, state, fips_county, population FROM governments
       WHERE is_active = 1 AND state = ? ORDER BY id`,
    )
    .bind(state)
    .all<MatchGovernment>();
  return results;
}
