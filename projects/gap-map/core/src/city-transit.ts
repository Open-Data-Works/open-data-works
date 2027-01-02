/**
 * Public transit that a city, town or county runs: the National Transit Database of the Federal
 * Transit Administration (FTA), report year 2025, with the trips of the three years before.
 *
 * No D1 table: one small row per government, built by `scripts/load-transit.mjs` into
 * `workers/api/src/data/city-transit.json`, which names the two raw files (sha256) it was built from:
 * - "Metrics", one row per agency, year and kind of service: legal entity, kinds of service, marks;
 * - "Time Series 2.2", the agency's own totals.
 * Trips and hours are the same in both. Cost and fares differ for a few agencies, mostly where one
 * agency buys service from another; then the number is left out.
 *
 * Whose agency it is. FTA says which agencies are a city, county or other local government, and gives
 * the name, state and head office city. Authorities, districts and nonprofits are bodies of their own
 * and are left out, also when FTA files them as local government.
 */
import { placeName, plainName } from "./libraries.js";
import { stateName } from "./profile-section.js";

export const TRANSIT_SOURCE = "fta_ntd";
export const TRANSIT_LABEL = "Federal Transit Administration, National Transit Database";
export const TRANSIT_YEAR = 2025;
export const TRANSIT_PAGE_URL = "https://data.transportation.gov/d/ekg5-frzt";
export const TRANSIT_MAX_BYTES = 40 * 1024 * 1024;
const LOCAL = "City, County or Local Government Unit or Department of Transportation";

/** The numbers, in the order they are stored: FTA's column in Metrics and its field in the totals. */
export const TRANSIT_NUMBERS = [
  ["trips", "unlinked_passenger_trips", "Unlinked Passenger Trips"],
  ["cost", "total_operating_expenses", "Operating Expenses"],
  ["fares", "fare_revenues_earned", "Fares"],
  ["hours", "vehicle_revenue_hours", "Vehicle Revenue Hours"],
] as const;
export type TransitNumber = (typeof TRANSIT_NUMBERS)[number][0];
export const TRANSIT_YEARS = [2022, 2023, 2024, 2025] as const;
/** What a mark of FTA is on: a number of the year, or the trips of an earlier year ("trips 2023"). */
export type TransitMark = TransitNumber | `trips ${number}`;

const socrata = (id: string, query: Record<string, string>): string =>
  `https://data.transportation.gov/resource/${id}.csv?${new URLSearchParams(query).toString()}`;
const list = (values: readonly (string | number)[]): string =>
  values.map((v) => `'${v}'`).join(",");
/** The two files, by the name they are kept under. */
export const TRANSIT_FILES = {
  "ntd-metrics-ekg5-frzt.csv": socrata("ekg5-frzt", { $limit: "50000", $order: ":id" }),
  "ntd-agency-totals-ectq-t3k3.csv": socrata("ectq-t3k3", {
    $where: `report_year in(${list(TRANSIT_YEARS)}) and field in(${list(TRANSIT_NUMBERS.map((n) => n[2]))})`,
    $limit: "100000",
    $order: "ntd_id,report_year,field",
  }),
} as const;
export const TRANSIT_COLUMNS = {
  metrics: [
    "agency",
    "city",
    "state",
    "ntd_id",
    "organization_type",
    "report_year",
    "mode_name",
    ...TRANSIT_NUMBERS.flatMap(([, column]) => [column, `${column}_1`]),
  ],
  totals: ["ntd_id", "field", "report_year", "value"],
} as const;

type Row = Readonly<Record<string, string>>;

export interface TransitAgency {
  id: string;
  /** As published: "City of Casper, dba: Casper Area Transit". */
  name: string;
  state: string;
  /** Head office. */
  city: string;
  numbers: Record<TransitNumber, number | null>;
  /** Trips in the three years before; null where it has no report. */
  before: (number | null)[];
  modes: string[];
  /** Numbers FTA marks questionable, and those it waived a requirement for. */
  questionable: TransitMark[];
  waived: TransitMark[];
}

function amount(value: string | undefined, what: string): number | null {
  if (value === undefined || value === "") return null;
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error(`transit: ${what} is "${value}"`);
  return Number(value);
}

/** Every agency that FTA files as a local government with service in TRANSIT_YEAR. */
export function parseTransit(metrics: readonly Row[], totals: readonly Row[]): TransitAgency[] {
  const total = new Map<string, number | null>();
  const twice = new Set<string>(); // none is a local government's today
  for (const r of totals) {
    const key = `${r["ntd_id"]}|${r["report_year"]}|${r["field"]}`;
    if (total.has(key)) twice.add(key);
    total.set(key, amount(r["value"], key));
  }
  const years = new Map<string, Row[]>();
  for (const r of metrics) {
    const key = `${r["ntd_id"]}|${r["report_year"]}`;
    years.set(key, [...(years.get(key) ?? []), r]);
  }
  const sum = (rows: readonly Row[], column: string): number =>
    rows.reduce((n, r) => n + (amount(r[column], `${r["agency"]} ${column}`) ?? 0), 0);
  const out: TransitAgency[] = [];
  for (const [key, rows] of years) {
    const first = rows[0]!;
    if (first["report_year"] !== String(TRANSIT_YEAR) || first["organization_type"] !== LOCAL)
      continue;
    const id = first["ntd_id"]!;
    const numbers = Object.fromEntries(
      TRANSIT_NUMBERS.map(([name, column, field]) => {
        const said = total.get(`${key}|${field}`);
        if (twice.has(`${key}|${field}`)) throw new Error(`transit: ${field} of ${key} twice`);
        if (said === undefined) throw new Error(`transit: no ${field} for ${key}`);
        const same = said !== null && Math.abs(said - sum(rows, column)) <= 1;
        if (!same && said !== null && (name === "trips" || name === "hours"))
          throw new Error(`transit: ${field} of ${key} differs between the files`);
        return [name, same ? said : null];
      }),
    ) as TransitAgency["numbers"];
    const earlier = TRANSIT_YEARS.slice(0, -1).map((y) => [y, years.get(`${id}|${y}`)] as const);
    const has = (list: readonly Row[] | undefined, column: string, mark: string): boolean =>
      list?.some((r) => r[`${column}_1`] === mark) ?? false;
    const marked = (mark: string): TransitMark[] => [
      ...TRANSIT_NUMBERS.filter(([, column]) => has(rows, column, mark)).map(([name]) => name),
      ...earlier
        .filter(([, list]) => has(list, TRANSIT_NUMBERS[0][1], mark))
        .map(([y]) => `trips ${y}` as const),
    ];
    for (const r of [...rows, ...earlier.flatMap(([, list]) => list ?? [])])
      for (const [, column] of TRANSIT_NUMBERS)
        if (!["", "Q", "W"].includes(r[`${column}_1`] ?? ""))
          throw new Error(`transit: unknown mark ${r[`${column}_1`]} for ${key}`);
    out.push({
      id,
      // A web address or an account number typed as the trade name is left out.
      name: first["agency"]!.replace(/, dba: (?:https?:\S+|(?=\S*\d)[A-Z0-9]{12})$/, "")
        .replace(/\s+/g, " ")
        .trim(),
      state: first["state"]!,
      city: first["city"]!,
      numbers,
      before: earlier.map(([y, list]) => {
        const trips = `${id}|${y}|Unlinked Passenger Trips`;
        if (twice.has(trips)) throw new Error(`transit: ${trips} twice`);
        return list ? (total.get(trips) ?? null) : null;
      }),
      modes: [...new Set(rows.map((r) => r["mode_name"]!))].sort(),
      questionable: marked("Q"),
      waived: marked("W"),
    });
  }
  return out;
}

export interface TransitGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  /** Every county it reaches into, by name. */
  counties: readonly string[];
}
export type TransitMiss =
  | "own body" // an authority, district, nonprofit, or unclear: read one by one
  | "namesake" // more than one government fits
  | "no government";
export type TransitMatch = { government_id: string } | { government_id: null; reason: TransitMiss };
const miss = (reason: TransitMiss): TransitMatch => ({ government_id: null, reason });

/**
 * Agencies whose name misleads or names no kind of government: read one by one, with the web address
 * FTA lists for each (jm7a-9hsy, 2025). Null: not one government's, or unclear.
 */
export const TRANSIT_KEYS: Readonly<Record<string, string | null>> = {
  "00045": "100208", // Fairbanks North Star Borough
  "00358": "160740", // Ketchikan Gateway Borough
  "00391": "160762", // Juneau
  "00299": "194180", // Klickitat County Senior Services
  "00336": "136097", // Skamania County Senior Services
  "30130": "166363", // Baltimore County Department of Public Works
  "30155": "208256", // Mayor and City Council, Ocean City, Maryland
  "40023": "194679", // Augusta-Richmond County
  "40024": "161944", // Columbus, Georgia
  "40047": "161834", // Athens-Clarke County
  "41123": "100012", // Lawrence County, Alabama
  "41129": "100096", // Pike Area Transit System: the city of Troy, Alabama
  "44980": "211986", // Hendry County, Florida
  "50103": "126202", // North Township, Lake County, Indiana
  "50171": "177141", // Fond du Lac, Wisconsin: the city
  "50275": "172260", // Knox Area Transit: Knox County, Ohio
  "50284": "192191", // Champaign Transit System: Champaign County, Ohio
  "50292": "191188", // Bowling Green, Ohio
  "50316": "202327", // Wilmington, Ohio
  "50363": "110688", // Access Scioto County, Ohio
  "50382": "132388", // Ashland, Ohio: the city
  "50388": "172523", // Marion, Ohio: the city
  "50406": "132431", // Lancaster, Ohio
  "50415": "110728", // Greenville, Ohio
  "50429": "172600", // Chillicothe, Ohio
  "50487": "194775", // Sault Ste. Marie, Michigan
  "50497": "172615", // Shelby Public Transit: the city of Sidney, Ohio
  "50531": "125232", // Grant Township, Lake County, Illinois
  "55469": "191152", // Coshocton County, Ohio
  "55480": "172256", // Henry County, Ohio
  "55491": "172267", // Morrow County, Ohio
  "55682": "172251", // Gallia County, Ohio
  "60038": "166076", // Lafayette, Louisiana
  "60080": "127857", // Terrebonne Parish
  "60215": "170369", // Los Alamos County
  "66337": "127800", // West Feliciana Parish
  "70047": "164911", // Kansas City, Kansas
  "70069": "130212", // Schuyler, Nebraska
  "70121": "169486", // Butler County, Nebraska
  "70127": "190800", // Ogallala, Nebraska
  "70143": "130179", // Hooker County, Nebraska
  "70164": "169505", // Lancaster County, Nebraska
  "70183": "184118", // Scotts Bluff County, Nebraska
  "70271": "186236", // Kansas City, Missouri
  "70193": "169674", // Plainview, Nebraska
  "70203": "169508", // Morrill County, Nebraska
  "70223": "190788", // York County, Nebraska
  "70233": "169729", // Wayne, Nebraska: the city
  "80174": "108124", // Butte-Silver Bow
  "80284": "135839", // Park City, Utah
  "80290": "209018", // Hazen, North Dakota
  "90216": "161109", // Sacramento County
  "00282": null, // Garfield County Transportation Authority, Washington: a body of its own
  "44977": "131684", // McDowell Transit: McDowell County, North Carolina
  "50165": null, // Greene County Transit Board, Ohio: a body of its own
  "50298": null, // Ottawa County Transit Board, Ohio: a body of its own
  "60134": null, // The Woodlands Township, Texas: a special district
  "60164": null, // Beauregard Parish and the city of DeRidder together
  "60199": null, // "City of Franklin St. Mary Parish": names two governments, and a nonprofit runs it
  "60231": null, // "St. Landry Government": a community action agency runs it
  "70041": "164569", // CyRide: an agency of the city of Ames, Iowa, by city ordinance
  "70148": null, // Saline County Area Transit, Nebraska: unclear
  "70182": null, // Phelps County Senior Citizen, Nebraska: unclear
  "70250": null, // Clay County Task Force, Kansas: a nonprofit
};

const KINDS =
  "CITY AND COUNTY|CITY AND BOROUGH|CITY|TOWN|VILLAGE|BOROUGH|COUNTY|TOWNSHIP|PARISH|MUNICIPALITY";
const OWN_BODY =
  /\b(?:AUTHORITY|DISTRICT|DIST|INC|INCORPORATED|CORPORATION|COUNCIL|COMMITTEE|SHERIFFS)\b/;
/** Words that may follow the government's name without changing whose agency it is. */
const TAIL =
  /^(?:(?:PUBLIC|TRANSIT|TRANSPORTATION|TRANSPORT|SYSTEM|SERVICES?|DEPARTMENT|DEPT|BOARD|OF|COUNTY|COMMISSION|COMMISSIONERS|SUPERVISORS|COURT|FISCAL|GOVERNMENT|POLICE|JURY|RURAL|AND|THE) ?)*$/;
const COUNTY_LEVEL = new Set(["COUNTY", "PARISH"]);
const squash = (s: string): string => s.replaceAll(" ", "");
const bare = (s: string): string => s.replace(/ (?:CITY|TOWN|TOWNSHIP|VILLAGE|BOROUGH)$/, "");

export function transitMatcher(
  governments: readonly TransitGovernment[],
): (a: Pick<TransitAgency, "id" | "name" | "state" | "city">) => TransitMatch {
  const known = new Set(governments.map((g) => g.id));
  const byState = new Map<string, TransitGovernment[]>();
  for (const g of governments) byState.set(g.state, [...(byState.get(g.state) ?? []), g]);
  return (a) => {
    if (a.id in TRANSIT_KEYS) {
      const id = TRANSIT_KEYS[a.id]!;
      if (id === null) return miss("own body");
      if (!known.has(id)) throw new Error(`TRANSIT_KEYS ${a.id}: no government ${id}`);
      return { government_id: id };
    }
    const here = byState.get(a.state) ?? [];
    let name = plainName(a.name.replace(/, dba:.*$/i, ""));
    if (OWN_BODY.test(name)) return miss("own body");
    for (const state of [plainName(stateName(a.state)), a.state])
      if (name.endsWith(` ${state}`) && !name.endsWith(` OF ${state}`))
        name = name.slice(0, -state.length - 1);
    name = name
      .replace(/^THE /, "")
      .replace(/^(?:BOARD OF )?(?:COUNTY )?(?:COMMISSIONERS|SUPERVISORS) (?:OF )?/, "")
      .replace(/^(.+) BOARD OF COUNTY COMMISSIONERS$/, "$1 COUNTY")
      .replace(new RegExp(`^(.+) (${KINDS}) OF$`), "$2 OF $1");
    const lead = new RegExp(`^(${KINDS}) OF (.+)$`).exec(name);
    const after = new RegExp(`^(.+?) (${KINDS})\\b ?(.*)$`).exec(name);
    const kind = lead?.[1] ?? after?.[2];
    if (kind === undefined) return miss("no government");
    const called = lead ? lead[2]! : after![1]!;
    if (!lead && !TAIL.test(after![3]!)) return miss("no government");
    const level = here.filter((g) =>
      COUNTY_LEVEL.has(kind)
        ? g.gov_type === "county"
        : // "City of Michigan" is Michigan City, never Michigan Township.
          g.gov_type === "municipal" || (g.gov_type === "township" && /^TOWN/.test(kind)),
    );
    const near = new Set(
      here
        .filter((g) => g.gov_type === "municipal" && placeName(g.name) === plainName(a.city))
        .flatMap((g) => g.counties),
    );
    const words = called.split(" ");
    for (let n = words.length; n > 0; n--) {
      if (n < words.length && !TAIL.test(words.slice(n).join(" "))) continue;
      const said = words.slice(0, n).join(" ");
      let found = level.filter((g) => squash(placeName(g.name)) === squash(said));
      if (found.length === 0)
        found = level.filter((g) => squash(bare(placeName(g.name))) === squash(bare(said)));
      const same = found.filter((g) => g.name.startsWith(`${kind} OF `));
      const cities = found.filter((g) => g.gov_type === "municipal");
      if (kind === "TOWNSHIP") found = same;
      else if (same.length > 0) found = same;
      else if (cities.length > 0) found = cities;
      if (found.length > 1) found = found.filter((g) => g.counties.some((c) => near.has(c)));
      if (found.length === 1) return { government_id: found[0]!.id };
      if (level.some((g) => squash(placeName(g.name)) === squash(said))) return miss("namesake");
    }
    return miss("no government");
  };
}

/**
 * [names, trips cost fares hours, trips of the three years before, kinds of service, questionable,
 * waived, reports added up]
 */
export type StoredTransit = [
  names: string[],
  numbers: (number | null)[],
  before: (number | null)[],
  modes: string[],
  questionable: TransitMark[],
  waived: TransitMark[],
  reports: number,
];
export interface TransitBundle {
  source: string;
  year: number;
  fetched_at: string;
  files: { filename: string; source_url: string; sha256: string }[];
  governments: Record<string, StoredTransit>;
}
export interface TransitJoin {
  id: string;
  name: string;
  state: string;
  city: string;
  match: TransitMatch;
}

export function buildTransit(
  agencies: readonly TransitAgency[],
  governments: readonly TransitGovernment[],
): { governments: TransitBundle["governments"]; joins: TransitJoin[] } {
  const match = transitMatcher(governments);
  const of = new Map<string, TransitAgency[]>();
  const joins = agencies.map((a): TransitJoin => {
    const m = match(a);
    if (m.government_id) of.set(m.government_id, [...(of.get(m.government_id) ?? []), a]);
    return { id: a.id, name: a.name, state: a.state, city: a.city, match: m };
  });
  // Los Angeles County files eleven reports. A sum is given only when every report has the number.
  const add = (values: (number | null)[]): number | null =>
    values.reduce<number | null>((n, v) => (n === null || v === null ? null : n + v), 0);
  const unite = <T>(lists: T[][]): T[] => [...new Set(lists.flat())];
  const out = Array.from(of, ([id, all]): [string, StoredTransit] => [
    id,
    [
      unite(all.map((a) => [a.name])),
      TRANSIT_NUMBERS.map(([n]) => add(all.map((a) => a.numbers[n]))),
      all[0]!.before.map((_, i) => add(all.map((a) => a.before[i]!))),
      unite(all.map((a) => a.modes)).sort(),
      unite(all.map((a) => a.questionable)),
      unite(all.map((a) => a.waived)),
      all.length,
    ],
  ]);
  return { governments: Object.fromEntries(out.sort(([a], [b]) => (a < b ? -1 : 1))), joins };
}

export type TransitFacts = Record<TransitNumber, number | null> & {
  names: string[];
  before: { year: number; trips: number | null }[];
  modes: string[];
  questionable: TransitMark[];
  waived: TransitMark[];
  reports: number;
};
export function transitFacts(file: TransitBundle | undefined, id: string): TransitFacts | null {
  if (!file || !Object.hasOwn(file.governments, id)) return null;
  const [names, numbers, before, modes, questionable, waived, reports] = file.governments[id]!;
  return {
    names,
    ...(Object.fromEntries(TRANSIT_NUMBERS.map(([n], i) => [n, numbers[i] ?? null])) as Record<
      TransitNumber,
      number | null
    >),
    before: before.map((trips, i) => ({ year: file.year - before.length + i, trips })),
    modes,
    questionable,
    waived,
    reports,
  };
}
