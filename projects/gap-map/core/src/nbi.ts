/**
 * National Bridge Inventory (NBI): the federal list of every bridge and large culvert on a public
 * road, with who owns it and its condition at the last inspection. We hold the bridges a county, a
 * town or township, or a city owns, and count them per government.
 *
 * No D1 table: about 11,000 small rows, rebuilt whole once a year by `scripts/load-nbi.mjs` into
 * `workers/api/src/data/bridges.json`, which names the raw file (sha256) it was built from.
 *
 * A total is shown only when we are fairly sure it is whole. A bridge that cannot be matched to a
 * government counts against the governments that might own it (`NBI_MAX_UNMATCHED_SHARE`), and those
 * missing too many are held: the page says "matched so far", or "not matched yet", never a total.
 */
import { buildSameNameIndex, sameNameOtherType, type GuardGovernment } from "./same-name-guard.js";

export const NBI_SOURCE = "fhwa_nbi";
export const NBI_LABEL = "Federal Highway Administration, National Bridge Inventory";
export const NBI_DATASET_URL = "https://data.transportation.gov/resource/pced-83j4.csv";
/** The dataset's page for people; the file we read is one 186 MB download. */
export const NBI_PAGE_URL = "https://data.transportation.gov/d/pced-83j4";
/** The whole local-owner file is ~190 MB; growth must be looked at, not absorbed. */
export const NBI_MAX_BYTES = 600 * 1024 * 1024;

/** NBI item 22 (owner) codes we load, and the type of government each one names. */
export const NBI_OWNERS = { "2": "county", "3": "township", "4": "municipal" } as const;
export type NbiOwner = keyof typeof NBI_OWNERS;
export const isNbiOwner = (v: string): v is NbiOwner =>
  Object.prototype.hasOwnProperty.call(NBI_OWNERS, v);

export const NBI_COLUMNS = [
  "year",
  "state_code_001",
  "county_code_003",
  "place_code_004",
  "structure_number_008",
  "owner_022",
  "open_closed_posted_041",
  "date_of_inspect_090",
  "bridge_condition",
] as const;

/**
 * Bridges in these states carry the state's own town and city numbers, not federal place codes. A
 * number can still look like a place code: Virginia's 01000 is a town near Blacksburg, and also the
 * federal code of Alexandria. Virginia's independent cities are matched by their county code.
 */
export const NBI_STATE_CODE_STATES: Readonly<Record<string, string>> = {
  "17": "IL",
  "19": "IA",
  "40": "OK",
  "51": "VA",
};

/**
 * A government is held when more than this share of its bridges is probably missing. Bridges no
 * government could be matched to are shared out among the governments of the same county and owner
 * class, in proportion to the bridges each one has there.
 */
export const NBI_MAX_UNMATCHED_SHARE = 0.1;

/**
 * Merged city-county governments in counties that also hold smaller governments, or whose bridges
 * still carry the place code of the city before it merged. Every county-owned bridge of the county
 * is theirs, and so are city-owned bridges under `places`. A county with a single general
 * government and no county government (San Francisco, St. Louis, Virginia's cities) needs no entry.
 * Census government id → state + county FIPS, and the older place codes.
 */
export const NBI_MERGED_GOVERNMENTS: Readonly<
  Record<string, { county: string; places: readonly string[] }>
> = {
  "207957": { county: "18097", places: ["36000"] }, // Indianapolis
  "175728": { county: "47037", places: ["52006"] }, // Nashville-Davidson
  "175834": { county: "47169", places: ["32720"] }, // Hartsville-Trousdale
  "175805": { county: "47127", places: ["44380"] }, // Lynchburg-Moore
  "165866": { county: "21111", places: [] }, // Louisville-Jefferson
  "166054": { county: "22033", places: [] }, // Baton Rouge-East Baton Rouge
  "166076": { county: "22055", places: [] }, // Lafayette
  "164911": { county: "20209", places: [] }, // Wyandotte County-Kansas City
  "164742": { county: "20071", places: [] }, // Greeley County
  "194679": { county: "13245", places: ["04196"] }, // Augusta-Richmond
  "161834": { county: "13059", places: ["03432"] }, // Athens-Clarke
  "102163": { county: "13021", places: ["49000"] }, // Macon-Bibb
  "108124": { county: "30093", places: [] }, // Butte-Silver Bow
};

/**
 * Town codes of New England cities that the inventory still uses: the second code Census gives the
 * town a Connecticut city covers exactly, and the code a Massachusetts city had before Census
 * listed it as a city. Each was checked against the Census lists of county subdivisions or the
 * bridges' own coordinates. State + code in the file → state + code of the government.
 */
export const NBI_TOWN_CODES: Readonly<Record<string, string>> = {
  "0901220": "0901150", // Ansonia
  "0908070": "0908000", // Bridgeport
  "0908490": "0908420", // Bristol
  "0918500": "0918430", // Danbury
  "0919550": "0919480", // Derby
  "0937070": "0937000", // Hartford
  "0946520": "0946450", // Meriden
  "0947360": "0947290", // Middletown
  "0947535": "0947515", // Milford
  "0949950": "0949880", // Naugatuck
  "0950440": "0950370", // New Britain
  "0952070": "0952000", // New Haven
  "0952350": "0952280", // New London
  "0956060": "0955990", // Norwalk
  "0956270": "0956200", // Norwich
  "0968170": "0968100", // Shelton
  "0973070": "0973000", // Stamford
  "0976570": "0976500", // Torrington
  "0980070": "0980000", // Waterbury
  "0982870": "0982800", // West Haven
  "2500800": "2500840", // Agawam
  "2501185": "2501260", // Amesbury
  "2501325": "2501370", // Amherst
  "2503635": "2503690", // Barnstable
  "2507665": "2507740", // Braintree
  "2519330": "2519370", // Easthampton
  "2524925": "2524960", // Framingham
  "2527025": "2527100", // Greenfield
  "2540675": "2540710", // Methuen
  "2546575": "2546598", // North Attleborough
  "2552105": "2552144", // Palmer
  "2563270": "2563345", // Southbridge
  "2578865": "2578972", // Weymouth
};

/** Cities and towns never lie inside one another in these states, so owner 3 or 4 says the same. */
const NO_NESTED_TOWNS = new Set(["09", "23", "25", "33", "44"]);

export class NbiInputError extends Error {}

export interface NbiGovernment extends GuardGovernment {
  /** Census place code; a township carries its county subdivision code here. */
  fips_place: string;
}

export interface NbiBridge {
  state: string;
  county: string;
  place: string;
  structure: string;
  owner: NbiOwner;
  closed: boolean;
  condition: "G" | "F" | "P";
  /** Year of the last inspection, or null when the file's date is unreadable. */
  inspected: number | null;
}

/** Bridge inspections were first required in 1971; an older year is a typing error. */
const FIRST_INSPECTION_YEAR = 1971;

/**
 * MMYY with a missing leading zero ("624" is June 2024) → the four-digit year. Null when it is not
 * a date, is later than the inventory itself, or is too old to be real.
 */
export function nbiInspectionYear(value: string, dataYear: number): number | null {
  if (!/^\d{3,4}$/.test(value)) return null;
  const v = value.padStart(4, "0");
  const month = Number(v.slice(0, 2));
  if (month < 1 || month > 12) return null;
  const recent = 2000 + Number(v.slice(2));
  const year = recent > dataYear ? recent - 100 : recent;
  return year < FIRST_INSPECTION_YEAR ? null : year;
}

/** One file record → a bridge. Throws on anything the counts could not state truthfully. */
export function parseNbiRecord(get: (column: string) => string, dataYear: number): NbiBridge {
  const structure = get("structure_number_008");
  const bad = (what: string): never => {
    throw new NbiInputError(`bridge ${get("state_code_001")}/${structure}: ${what}`);
  };
  const code = (column: string, width: number): string => {
    const v = get(column);
    // Blank place codes exist; a blank or odd state or county is unusable.
    if (!/^\d*$/.test(v) || v.length > width || (v === "" && column !== "place_code_004"))
      bad(`${column} is "${v}"`);
    return v.padStart(width, "0");
  };
  if (get("year") !== String(dataYear)) bad(`year is "${get("year")}", not ${dataYear}`);
  const owner = get("owner_022");
  if (!isNbiOwner(owner)) return bad(`owner is "${owner}"`);
  const condition = get("bridge_condition");
  if (condition !== "G" && condition !== "F" && condition !== "P")
    return bad(`condition is "${condition}"`);
  return {
    state: code("state_code_001", 2),
    county: code("county_code_003", 3),
    place: code("place_code_004", 5),
    structure,
    owner,
    closed: get("open_closed_posted_041").toUpperCase() === "K",
    condition,
    inspected: nbiInspectionYear(get("date_of_inspect_090"), dataYear),
  };
}

export const NBI_UNMATCHED_REASONS = {
  not_in_directory: "The bridge is in a territory the directory does not cover.",
  no_county_government: "County-owned, in a county with no county government we can name.",
  state_place_codes: "The state uses its own town and city numbers.",
  no_place_code: "No town or city code on the bridge.",
  unknown_place_code: "The code is not a town or city government's.",
  county_differs: "The code is a town's or city's that does not reach into the bridge's county.",
  owner_type_unclear:
    "The owner is a town and the code a city's or village's, or the reverse, where one can lie inside the other.",
  same_name_unclear:
    "A town and a city or village share the name and county, and the owner type does not fit the code.",
} as const;
export type NbiUnmatchedReason = keyof typeof NBI_UNMATCHED_REASONS;

export type NbiMatch =
  | { government_id: string }
  /** `suspects`: the governments one of which owns the bridge, when we can name them. */
  | { government_id: null; reason: NbiUnmatchedReason; suspects: readonly string[] };

const TERRITORIES = new Set(["60", "66", "69", "72", "78"]);

/**
 * `placeCounties`: state + county + place FIPS of every county each city reaches into (Census's
 * place-by-county list). Without it, a city's number can match a bridge across the state.
 */
export function createNbiMatcher(
  govs: readonly NbiGovernment[],
  placeCounties: ReadonlySet<string>,
): (b: NbiBridge) => NbiMatch {
  const byPlace = new Map<string, NbiGovernment>();
  const counties = new Map<string, NbiGovernment>();
  const others = new Map<string, NbiGovernment[]>();
  for (const g of govs) {
    const county = g.fips_state + g.fips_county;
    if (g.gov_type === "county") {
      counties.set(county, g);
      continue;
    }
    byPlace.set(g.fips_state + g.fips_place, g);
    const list = others.get(county);
    if (list) list.push(g);
    else others.set(county, [g]);
  }
  const names = buildSameNameIndex(govs);
  const townshipStates = new Set(
    govs.filter((g) => g.gov_type === "township").map((g) => g.fips_state),
  );
  /**
   * May owner 3 with a city's code, or 4 with a town's, be read as that government? Only where a
   * town cannot surround a city, or none exists. New York's own list shows why: of 226 bridges
   * filed as town-owned under a village's code, about 90 are the surrounding town's.
   * Pennsylvania's list confirms owner 3 for its boroughs, but not owner 4 for its townships.
   */
  const mixedTypeFits = (b: NbiBridge): boolean =>
    !townshipStates.has(b.state) ||
    NO_NESTED_TOWNS.has(b.state) ||
    (b.state === "42" && b.owner === "3");
  const ids = new Set(govs.map((g) => g.id));
  const mergedByCounty = new Map<string, string>();
  const mergedByPlace = new Map<string, string>();
  for (const [id, m] of Object.entries(NBI_MERGED_GOVERNMENTS)) {
    if (!ids.has(id)) continue;
    mergedByCounty.set(m.county, id);
    for (const p of m.places) mergedByPlace.set(`${m.county}|${p}`, id);
  }
  const no = (reason: NbiUnmatchedReason, suspects: readonly string[] = []): NbiMatch => ({
    government_id: null,
    reason,
    suspects,
  });
  /** The government that acts as the county where there is no county government. */
  const soleGovernment = (county: string): string | null => {
    if (counties.has(county)) return null;
    const list = others.get(county) ?? [];
    return list.length === 1 ? list[0]!.id : null;
  };

  return (b) => {
    if (TERRITORIES.has(b.state)) return no("not_in_directory");
    const county = b.state + b.county;
    if (b.owner === "2") {
      const id = counties.get(county)?.id ?? mergedByCounty.get(county) ?? soleGovernment(county);
      return id ? { government_id: id } : no("no_county_government");
    }
    if (b.state in NBI_STATE_CODE_STATES) {
      const sole = soleGovernment(county);
      return sole ? { government_id: sole } : no("state_place_codes");
    }
    const merged = mergedByPlace.get(`${county}|${b.place}`);
    if (merged) return { government_id: merged };
    const code = b.state + b.place;
    const g = byPlace.get(NBI_TOWN_CODES[code] ?? code);
    if (!g) {
      const sole = soleGovernment(county);
      if (sole) return { government_id: sole };
      return no(b.place === "00000" ? "no_place_code" : "unknown_place_code");
    }
    // Connecticut's county codes changed to planning regions, so a place there may carry either.
    if (
      b.state !== "09" &&
      g.fips_county !== b.county &&
      !(g.gov_type === "municipal" && placeCounties.has(county + g.fips_place))
    )
      return no("county_differs");
    if (g.gov_type !== NBI_OWNERS[b.owner]) {
      const twins = sameNameOtherType(names, g);
      if (twins.length) return no("same_name_unclear", [g.id, ...twins.map((t) => t.id)]);
      if (!mixedTypeFits(b)) return no("owner_type_unclear", [g.id]);
    }
    return { government_id: g.id };
  };
}

/** One government's totals: bridges, good, fair, poor, closed, first and last inspection year. */
export type BridgeTotals = readonly [
  bridges: number,
  good: number,
  fair: number,
  poor: number,
  closed: number,
  firstInspected: number | null,
  lastInspected: number | null,
];

export interface BridgeBundle {
  source: typeof NBI_SOURCE;
  source_url: string;
  data_year: number;
  fetched_at: string;
  sha256: string;
  bridges: number;
  matched: number;
  /** Government id → what was matched: a total, or only a part when the id is also in `held`. */
  governments: Readonly<Record<string, BridgeTotals>>;
  /** Governments whose bridges we could not fully match: their numbers are only a part. */
  held: readonly string[];
}

export interface NbiReport {
  bridges: number;
  matched: number;
  unmatched: Record<NbiUnmatchedReason, number>;
}

/** Connecticut is one area: the inventory and Census use different county codes there. */
const areaKey = (owner: string, state: string, county: string): string =>
  `${owner}|${state}${state === "09" ? "" : county}`;

/** Counts bridges per government and decides which totals are whole enough to show. */
export class BridgeAggregator {
  private readonly totals = new Map<
    string,
    { n: number; G: number; F: number; P: number; closed: number; first: number; last: number }
  >();
  /** Owner class + county → bridges matched and not, and how many each government has of them. */
  private readonly areas = new Map<string, { yes: number; no: number; by: Map<string, number> }>();
  private readonly unclear = new Set<string>();
  private readonly reasons = new Map<NbiUnmatchedReason, number>();
  private readonly match: (b: NbiBridge) => NbiMatch;
  private count = 0;
  private matched = 0;

  constructor(
    private readonly govs: readonly NbiGovernment[],
    placeCounties: ReadonlySet<string>,
  ) {
    this.match = createNbiMatcher(govs, placeCounties);
  }

  add(b: NbiBridge): NbiMatch {
    const m = this.match(b);
    this.count++;
    const key = areaKey(b.owner, b.state, b.county);
    let area = this.areas.get(key);
    if (!area) this.areas.set(key, (area = { yes: 0, no: 0, by: new Map() }));
    if (m.government_id === null) {
      area.no++;
      this.reasons.set(m.reason, (this.reasons.get(m.reason) ?? 0) + 1);
      for (const id of m.suspects) this.unclear.add(id);
      return m;
    }
    area.yes++;
    area.by.set(m.government_id, (area.by.get(m.government_id) ?? 0) + 1);
    this.matched++;
    let t = this.totals.get(m.government_id);
    if (!t) {
      t = { n: 0, G: 0, F: 0, P: 0, closed: 0, first: Infinity, last: -Infinity };
      this.totals.set(m.government_id, t);
    }
    t.n++;
    t[b.condition]++;
    if (b.closed) t.closed++;
    if (b.inspected !== null) {
      t.first = Math.min(t.first, b.inspected);
      t.last = Math.max(t.last, b.inspected);
    }
    return m;
  }

  /**
   * Governments whose total may be missing bridges, sorted: those a same-name pair leaves unclear,
   * those whose likely missing share is too large, and those with no bridge at all in an area that
   * is itself too incomplete to say so. States with their own codes are left to `bridgeFacts`.
   */
  held(): string[] {
    const held = new Set(this.unclear);
    const missing = new Map<string, number>();
    for (const a of this.areas.values()) {
      for (const [id, n] of a.by) missing.set(id, (missing.get(id) ?? 0) + (a.no * n) / a.yes);
    }
    for (const [id, t] of this.totals) {
      const m = missing.get(id) ?? 0;
      if (m > NBI_MAX_UNMATCHED_SHARE * (t.n + m)) held.add(id);
    }
    for (const g of this.govs) {
      if (g.gov_type === "county" || g.fips_state in NBI_STATE_CODE_STATES) continue;
      if (this.totals.has(g.id)) continue;
      for (const owner of ["3", "4"]) {
        const a = this.areas.get(areaKey(owner, g.fips_state, g.fips_county));
        if (a && a.no > NBI_MAX_UNMATCHED_SHARE * (a.yes + a.no)) held.add(g.id);
      }
    }
    return [...held].sort((x, y) => Number(x) - Number(y));
  }

  /** What was matched, by government id; for a held one it is only a part. */
  governments(): Record<string, BridgeTotals> {
    const out: Record<string, BridgeTotals> = {};
    for (const [id, t] of [...this.totals].sort((x, y) => Number(x[0]) - Number(y[0]))) {
      const dated = Number.isFinite(t.first);
      out[id] = [t.n, t.G, t.F, t.P, t.closed, dated ? t.first : null, dated ? t.last : null];
    }
    return out;
  }

  report(): NbiReport {
    const unmatched = Object.fromEntries(
      (Object.keys(NBI_UNMATCHED_REASONS) as NbiUnmatchedReason[]).map((r) => [
        r,
        this.reasons.get(r) ?? 0,
      ]),
    ) as Record<NbiUnmatchedReason, number>;
    return { bridges: this.count, matched: this.matched, unmatched };
  }
}

export type BridgeFacts =
  | { status: "total" | "partial"; totals: BridgeTotals }
  | { status: "state_place_codes" | "held" | "none" };

/** What we can say about one government's bridges. */
export function bridgeFacts(
  bundle: BridgeBundle,
  gov: { id: string; state: string; gov_type: string },
): BridgeFacts {
  const totals = Object.prototype.hasOwnProperty.call(bundle.governments, gov.id)
    ? bundle.governments[gov.id]
    : undefined;
  const held = bundle.held.includes(gov.id);
  if (totals) return { status: held ? "partial" : "total", totals };
  if (gov.gov_type !== "county" && Object.values(NBI_STATE_CODE_STATES).includes(gov.state))
    return { status: "state_place_codes" };
  return { status: held ? "held" : "none" };
}
