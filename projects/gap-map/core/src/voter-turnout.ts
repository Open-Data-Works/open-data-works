/**
 * Voter registration and turnout per government: the Election Administration and Voting Survey
 * (EAVS) of the U.S. Election Assistance Commission, November 5, 2024. State and local election
 * offices fill it in: most states by county, seven by city and town.
 *
 * No D1 table: one small row per government, built by `scripts/load-turnout.mjs` into
 * `workers/api/src/data/voter-turnout.json`, which names the raw files (sha256) it was built from.
 *
 * Counts are shown as reported. Two things stop one from being shown:
 *   - the file has no number: -88 "does not apply", -99 "not available", or blank. Never a zero.
 *   - the number does not fit the place (`misfit`, `MISPLACED_ROWS`): some states' rows are out of
 *     line, so a town carries another town's figures. Then the page says so. We never move a number
 *     to the row we think it belongs to.
 */
import { NBI_MERGED_GOVERNMENTS, NBI_TOWN_CODES } from "./nbi.js";

export const TURNOUT_SOURCE = "eac_eavs";
export const TURNOUT_LABEL =
  "U.S. Election Assistance Commission, Election Administration and Voting Survey";
export const TURNOUT_PAGE_URL =
  "https://www.eac.gov/research-and-data/datasets-codebooks-and-surveys";
export const TURNOUT_ELECTION = "2024-11-05";
export const TURNOUT_MAX_BYTES = 50 * 1024 * 1024;
/** The survey we show, and the two before it that `misfit` compares it with. */
export const TURNOUT_FILES = {
  "2024": {
    url: "https://www.eac.gov/sites/default/files/2026-02/2024_EAVS_for_Public_Release_nolabel_V2_csv.zip",
    member: "2024_EAVS_for_Public_Release_nolabel_V2.csv",
  },
  "2022": {
    url: "https://www.eac.gov/sites/default/files/2023-06/2022_EAVS_for_Public_Release_nolabel_V1_CSV.zip",
    member: "2022_EAVS_for_Public_Release_nolabel_V1.csv",
  },
  "2020": {
    url: "https://www.eac.gov/sites/default/files/2023-12/2020_EAVS_for_Public_Release_nolabel_V1.2_CSV.zip",
    member: "2020_EAVS_for_Public_Release_nolabel_V1.2_CSV.csv",
  },
} as const;
export type TurnoutYear = keyof typeof TURNOUT_FILES;

export const TURNOUT_COLUMNS = [
  "FIPSCode",
  "Jurisdiction_Name",
  "State_Abbr",
  "A1a",
  "A1b",
  "A1c",
  "A1d",
  "A1Comments",
  "F1a",
  "F1Comments",
] as const;

/** What we read of the earlier surveys, whose other columns differ. */
export const TURNOUT_EARLIER_COLUMNS = [
  "FIPSCode",
  "Jurisdiction_Name",
  "State_Abbr",
  "A1a",
  "F1a",
] as const;

/** States that answer the survey by city and town; every other one answers by county. */
export const TOWN_STATES: ReadonlySet<string> = new Set(["CT", "MA", "ME", "NH", "RI", "VT", "WI"]);

interface CityBoard {
  city: string;
  city_id: string;
  county: string;
  county_id: string;
  /** Part of the city lies in other counties, whose own rows count the voters there. */
  partly?: true;
}
/**
 * Cities with their own election board: the county's row leaves that city's voters out. State +
 * place code in the file → the two governments (Census ids).
 */
export const ELECTION_CITIES: Readonly<Record<string, CityBoard>> = {
  "1706613": {
    city: "Bloomington",
    city_id: "124994",
    county: "McLean County",
    county_id: "189911",
  },
  "1714000": { city: "Chicago", city_id: "162236", county: "Cook County", county_id: "102545" },
  "1718563": {
    city: "Danville",
    city_id: "102859",
    county: "Vermilion County",
    county_id: "102555",
  },
  "1722255": {
    city: "East St. Louis",
    city_id: "162604",
    county: "St. Clair County",
    county_id: "162161",
  },
  "1728326": { city: "Galesburg", city_id: "162420", county: "Knox County", county_id: "124845" },
  "1765000": {
    city: "Rockford",
    city_id: "102882",
    county: "Winnebago County",
    county_id: "162169",
  },
  "2938000": {
    city: "Kansas City",
    city_id: "186236",
    county: "Jackson County",
    county_id: "168741",
    partly: true,
  },
};
type BoardRole = CityBoard & { role: "city" | "county" };
/** The same by either government's id. */
export const TURNOUT_CITY_BOARDS: Readonly<Record<string, BoardRole>> = Object.fromEntries(
  Object.values(ELECTION_CITIES).flatMap((b): [string, BoardRole][] => [
    [b.city_id, { ...b, role: "city" }],
    [b.county_id, { ...b, role: "county" }],
  ]),
);

/**
 * Rows whose own election office wrote something about the two totals we show: another count, a part
 * left out, records that do not match. Picked by reading every note one office or a few wrote
 * (2024 file); the text comes from the file, word for word. Notes on other questions are left out.
 */
export const OFFICE_NOTES: Readonly<Record<string, "registered" | "voted">> = {
  "1207300000": "registered",
  "1209500000": "registered",
  "1200100000": "registered",
  "1709900000": "registered",
  "3913700000": "registered",
  "0401500000": "voted",
  "0507500000": "voted",
  "0512700000": "voted",
  "0605300000": "voted",
  "0608500000": "voted",
  "0611100000": "voted",
  "1211100000": "voted",
  "1703700000": "voted",
  "1706900000": "voted",
  "1708300000": "voted",
  "1708900000": "voted",
  "1710700000": "voted",
  "1716500000": "voted",
  "1718563000": "voted",
  "3911300000": "voted",
  "4803100000": "voted",
  "4812100000": "voted",
  "4824300000": "voted",
  "4824500000": "voted",
  "4828300000": "voted",
  "4829700000": "voted",
  "4834500000": "voted",
  "4838500000": "voted",
  "4841700000": "voted",
};

/** A merged city and county the bridge list does not need: Jacksonville and Duval County, Florida. */
const MERGED_COUNTIES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(NBI_MERGED_GOVERNMENTS).map(([id, m]) => [m.county, id])),
  "12031": "101942",
};
/** Rows under a code that is not the place's. In Maine two carry each other's, one a made-up one. */
const WRONG_CODES: Readonly<Record<string, string>> = {
  "2355085": "2355225", // Old Town
  "2355225": "2355085", // Old Orchard Beach
  "5589550": "5589575", // Village of Yorkville, Wisconsin
  "2399902": "2312300", // Chebeague Island
};
/** New York City's boroughs: five rows, one government. */
const NYC_COUNTIES = new Set(["36005", "36047", "36061", "36081", "36085"]);
const NYC_PLACE = "3651000";

/**
 * Vermont towns whose 2024 rows carry another town's numbers. In the state's own list "St. Albans"
 * to "St. Johnsbury" come before "Salisbury"; in the file they come after "Springfield". So the
 * 17 rows from Salisbury to St. Johnsbury are each a few places off: Shelburne (7,803 people) has 93
 * registered voters, and 6,912 in the 2022 survey. South Hero's numbers only look right by chance.
 */
export const MISPLACED_ROWS: ReadonlySet<string> = new Set([
  "5000162575", // Salisbury
  "5000362875", // Sandgate
  "5000363175", // Searsburg
  "5000363550", // Shaftsbury
  "5002763775", // Sharon
  "5000564075", // Sheffield
  "5000764300", // Shelburne
  "5001164600", // Sheldon
  "5000165050", // Shoreham
  "5002165275", // Shrewsbury
  "5000766175", // South Burlington
  "5001367000", // South Hero
  "5002769550", // Springfield
  "5001161675", // St. Albans City
  "5001161750", // St. Albans Town
  "5000762050", // St. George
  "5000562200", // St. Johnsbury
]);

/** A count, or null with the file's own reason. */
export const NOT_GIVEN = { "-88": "na", "-99": "unavailable", "": "blank" } as const;
export type NotGiven = (typeof NOT_GIVEN)[keyof typeof NOT_GIVEN];
export type Answer = number | NotGiven;

export class TurnoutInputError extends Error {}

export function parseAnswer(raw: string): Answer {
  const v = raw.trim();
  if (Object.prototype.hasOwnProperty.call(NOT_GIVEN, v))
    return NOT_GIVEN[v as keyof typeof NOT_GIVEN];
  if (!/^\d{1,9}$/.test(v)) throw new TurnoutInputError(`not a count: "${v}"`);
  return Number(v);
}

export interface TurnoutRow {
  /** Ten digits: state, county and county subdivision; the county is 000 in Wisconsin. */
  code: string;
  name: string;
  state: string;
  registered: Answer;
  active: Answer;
  inactive: Answer;
  other: Answer;
  voted: Answer;
  /** The file's own words when a Maine town is counted with a neighbor: "NUMBERS INCLUDE ...". */
  combined: string | null;
  /** The election office's own words about these totals (OFFICE_NOTES). */
  note: string | null;
}

/** One row of an earlier survey: only the two counts a new one is compared with. */
export type EarlierRow = Pick<TurnoutRow, "code" | "name" | "state" | "registered" | "voted">;

export function parseEarlierRow(get: (column: string) => string): EarlierRow {
  const code = get("FIPSCode").trim().padStart(10, "0");
  const state = get("State_Abbr").trim();
  if (!/^\d{10}$/.test(code) || !/^[A-Z]{2}$/.test(state))
    throw new TurnoutInputError(`bad row: ${code} ${state}`);
  return {
    code,
    state,
    name: get("Jurisdiction_Name").trim().replace(/\s+/g, " "),
    registered: parseAnswer(get("A1a")),
    voted: parseAnswer(get("F1a")),
  };
}

export function parseTurnoutRow(get: (column: string) => string): TurnoutRow {
  const row = parseEarlierRow(get);
  const about = OFFICE_NOTES[row.code];
  const said = about && get(about === "registered" ? "A1Comments" : "F1Comments");
  return {
    ...row,
    active: parseAnswer(get("A1b")),
    inactive: parseAnswer(get("A1c")),
    other: parseAnswer(get("A1d")),
    combined: /^NUMBERS INCLUDED? .+/.exec(get("A1Comments").trim())?.[0] ?? null,
    note: said?.replace(/\s+/g, " ").trim() || null,
  };
}

// ── Which government a row belongs to ─────────────────────────────────────────────────────────

export interface TurnoutGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  fips_state: string;
  fips_county: string;
  fips_place: string;
  population: number | null;
}

const KIND =
  /\b(CITY AND COUNTY|CITY|TOWN|VILLAGE|BOROUGH|TOWNSHIP|TWP|PLANTATION|PLT|COUNTY|PARISH|OF)\b/g;
/** A name without its kind, spaces and marks: "MT. STERLING" and "VILLAGE OF MOUNT STERLING". */
export function bareName(name: string): string {
  return name
    .toUpperCase()
    .replace(/ - .*$/, "")
    .replace(/[.']/g, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\bMT\b/g, "MOUNT")
    .replace(/\bST\b/g, "SAINT")
    .replace(KIND, " ")
    .replace(/ /g, "")
    .replace(/BURGH$/, "BURG");
}
/** `cut`: the code agrees too, so a name the file cut short or wrote longer is still the same. */
function sameName(row: string, government: string, cut = false): boolean {
  const [a, b] = [bareName(row), bareName(government)];
  if (a === b) return true;
  return cut && Math.min(a.length, b.length) >= 8 && (a.startsWith(b) || b.startsWith(a));
}

export type TurnoutMiss = "not_a_government" | "name_differs" | "no_government";
export type TurnoutMatch =
  | { government_id: string; reason?: undefined }
  | { government_id: null; reason: TurnoutMiss };

/** New Hampshire's city wards: "LACONIA 01", coded as the city's code plus the ward. */
const ward = (r: TurnoutRow): number =>
  r.state === "NH" ? Number(/ (\d\d)$/.exec(r.name)?.[1] ?? 0) : 0;

export function turnoutMatcher(
  governments: readonly TurnoutGovernment[],
): (row: TurnoutRow) => TurnoutMatch {
  const counties = new Map<string, TurnoutGovernment>();
  const byCounty = new Map<string, TurnoutGovernment[]>();
  const byPlace = new Map<string, TurnoutGovernment[]>();
  const push = (m: Map<string, TurnoutGovernment[]>, k: string, g: TurnoutGovernment): void => {
    m.set(k, [...(m.get(k) ?? []), g]);
  };
  for (const g of governments) {
    const county = g.fips_state + g.fips_county;
    if (g.gov_type === "county") counties.set(county, g);
    else {
      push(byCounty, county, g);
      push(byPlace, g.fips_state + g.fips_place, g);
    }
  }
  const yes = (g: TurnoutGovernment | undefined): TurnoutMatch =>
    g ? { government_id: g.id } : { government_id: null, reason: "no_government" };

  return (r) => {
    const county = r.code.slice(0, 5);
    if (!TOWN_STATES.has(r.state)) {
      const cityCode = r.code.slice(0, 7);
      if (cityCode in ELECTION_CITIES)
        return yes(governments.find((x) => x.id === ELECTION_CITIES[cityCode]!.city_id));
      if (!r.code.endsWith("00000")) return { government_id: null, reason: "not_a_government" };
      if (NYC_COUNTIES.has(county)) return yes(byPlace.get(NYC_PLACE)?.[0]);
      const g = counties.get(county);
      if (g)
        return sameName(r.name, g.name, true)
          ? yes(g)
          : { government_id: null, reason: "name_differs" };
      const id = MERGED_COUNTIES[county];
      if (id) return yes(governments.find((x) => x.id === id));
      // Where one city is the whole county and there is no county government.
      const others = byCounty.get(county) ?? [];
      return yes(others.length === 1 ? others[0] : undefined);
    }
    const w = ward(r);
    const place = String(Number(r.code.slice(5)) - w).padStart(5, "0");
    const state = r.code.slice(0, 2) === "00" ? "55" : r.code.slice(0, 2);
    const name = r.state === "NH" ? r.name.replace(/ \d\d$/, "") : r.name;
    const code = state + place;
    const at = byPlace.get(code) ?? byPlace.get(NBI_TOWN_CODES[code] ?? "") ?? [];
    const fits = at.filter((g) => sameName(name, g.name, true));
    if (fits.length === 1) return yes(fits[0]);
    const crossed = byPlace.get(WRONG_CODES[code] ?? "") ?? [];
    if (crossed.length === 1 && sameName(name, crossed[0]!.name)) return yes(crossed[0]);
    // Another code for the same place: only a government of that name in the same county.
    // New England's villages hold no federal elections, and can share the town's name.
    const near = (byCounty.get(county) ?? []).filter(
      (g) => sameName(name, g.name) && !g.name.startsWith("VILLAGE "),
    );
    if (near.length === 1) return yes(near[0]);
    return { government_id: null, reason: at.length ? "name_differs" : "no_government" };
  };
}

// ── Numbers that do not fit the place ─────────────────────────────────────────────────────────

/** A count this many times larger or smaller than another does not agree with it. */
export const MISFIT_TIMES = 1.5;
/** How far a count per person may be from its state's middle value before it looks wrong. */
export const MISFIT_FROM_STATE = 1.3;
/** Below this, a few voters are a large share: only a count of zero is looked at. */
const MISFIT_MIN = 50;
/** Nearly all registered voters voting: this far above the state's share, and a count this changed. */
export const CROWDED_SHARE = 0.15;
export const CROWDED_TIMES = 1.25;
/** In a tiny place a few people make such a share. */
const CROWDED_MIN = 300;

const times = (a: number, b: number): number =>
  a === b ? 1 : Math.min(a, b) <= 0 ? Infinity : Math.max(a, b) / Math.min(a, b);
const num = (a: Answer | undefined): number | null => (typeof a === "number" ? a : null);

export interface TurnoutWitness {
  population: number | null;
  /** Registered voters in the surveys before, and voters in the last presidential one. */
  registered_before: readonly (number | null)[];
  voted_before: number | null;
  /** The state's middle value: registered per person, and voted per registered. */
  state_registered: number;
  state_voted: number;
}

/**
 * Which of a row's two counts do not fit. A count is held back only when two things that do not
 * depend on each other speak against it: the place's own earlier surveys, and its size.
 */
export function misfit(
  row: Pick<TurnoutRow, "registered" | "voted">,
  w: TurnoutWitness,
): { registered: boolean; voted: boolean } {
  const registered = num(row.registered);
  const voted = num(row.voted);
  const before = w.registered_before.filter((x): x is number => x !== null && x > 0);
  const big = (...xs: number[]): boolean => Math.max(...xs) >= MISFIT_MIN;
  const badRegistered =
    registered !== null &&
    before.length > 0 &&
    big(registered, ...before) &&
    before.every((b) => times(registered, b) > MISFIT_TIMES) &&
    (w.population === null ||
      w.population <= 0 ||
      times(registered / w.population, w.state_registered) > MISFIT_FROM_STATE ||
      registered / w.population > 0.9);
  // Voters are judged against a registered count that holds: the newest earlier one if this one fails.
  const base = badRegistered || !registered ? (before[0] ?? null) : registered;
  const badVoted =
    voted !== null &&
    base !== null &&
    big(voted, base) &&
    ((voted === 0 && base > 0) ||
      (w.voted_before !== null &&
        w.voted_before > 0 &&
        times(voted, w.voted_before) > MISFIT_TIMES &&
        (voted > base || times(voted / base, w.state_voted) > MISFIT_TIMES)) ||
      // The registered count repeated, or nearly: it says nothing about who voted.
      (badRegistered && registered !== null && voted <= registered && voted >= 0.95 * registered));
  // Almost everyone on the list voted, far from what is usual in the state: then a count that moved
  // by a quarter is the one held back.
  const crowded =
    !badRegistered &&
    !badVoted &&
    registered !== null &&
    voted !== null &&
    registered >= CROWDED_MIN &&
    voted <= registered &&
    voted / registered > w.state_voted + CROWDED_SHARE;
  const moved = (now: number, then: readonly number[]): boolean =>
    then.length > 0 && then.every((b) => times(now, b) > CROWDED_TIMES);
  return {
    registered: badRegistered || (crowded && moved(registered, before)),
    voted: badVoted || (crowded && !!w.voted_before && moved(voted, [w.voted_before])),
  };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

// ── The bundle ────────────────────────────────────────────────────────────────────────────────

/** [voted, registered, active, inactive, other, the file's names for the rows added up] */
export type TurnoutTuple = [Answer, Answer, Answer, Answer, Answer, string[]];
export type TurnoutHeld = "voted" | "registered" | "row";

export interface TurnoutBundle {
  source: string;
  source_url: string;
  election: string;
  fetched_at: string;
  files: { filename: string; sha256: string }[];
  governments: Record<string, TurnoutTuple>;
  /** Counts that cover a neighbor too, or that a neighbor covers, in the file's words. */
  combined: Record<string, string>;
  /** What the election office wrote about its totals. */
  notes: Record<string, string>;
  /** Cities and towns inside a merged city and county, whose row counts their voters → its id. */
  inside: Record<string, string>;
  /** Those merged governments: name, and how many are inside. */
  merged: Record<string, [name: string, inside: number]>;
  /** Voters in the 2020 file, where the shown 2024 count differs by a quarter or more. */
  voted_2020: Record<string, number>;
  /** Counts that do not fit the place; `row` when the whole row carries another place's. */
  held: Record<string, TurnoutHeld[]>;
}

export interface TurnoutJoin {
  code: string;
  name: string;
  state: string;
  match: TurnoutMatch;
  held: TurnoutHeld[];
  registered: Answer;
  voted: Answer;
}

/** Wards or boroughs added up; one missing part makes the total missing. */
const addUp = (xs: readonly Answer[]): Answer =>
  xs.find((x) => typeof x !== "number") ?? xs.reduce<number>((n, x) => n + (x as number), 0);

export function buildTurnout(
  rows: readonly TurnoutRow[],
  earlier: { "2022": readonly EarlierRow[]; "2020": readonly EarlierRow[] },
  governments: readonly TurnoutGovernment[],
): {
  governments: Record<string, TurnoutTuple>;
  held: TurnoutBundle["held"];
  combined: TurnoutBundle["combined"];
  notes: TurnoutBundle["notes"];
  inside: TurnoutBundle["inside"];
  merged: TurnoutBundle["merged"];
  voted_2020: TurnoutBundle["voted_2020"];
  joins: TurnoutJoin[];
} {
  const match = turnoutMatcher(governments);
  const byId = new Map(governments.map((g) => [g.id, g]));
  // By state and name: Maine's file gave two towns each other's code.
  const key = (r: EarlierRow): string => `${r.state}|${r.name}|${r.code.slice(0, 5)}`;
  const past = (list: readonly EarlierRow[]) => new Map(list.map((r) => [key(r), r]));
  const [y22, y20] = [past(earlier["2022"]), past(earlier["2020"])];

  const groups = new Map<string, TurnoutRow[]>();
  const matches = rows.map((r) => {
    const m = match(r);
    if (m.government_id) groups.set(m.government_id, [...(groups.get(m.government_id) ?? []), r]);
    return m;
  });
  for (const [id, list] of groups)
    if (list.length > 1 && !list.every((r) => ward(r) > 0 || NYC_COUNTIES.has(r.code.slice(0, 5))))
      throw new TurnoutInputError(`${list.map((r) => r.name).join(", ")} all match ${id}`);

  const total = (list: readonly EarlierRow[], k: "registered" | "voted"): number | null =>
    num(addUp(list.map((r) => r[k])));
  const shares = new Map<string, { registered: number[]; voted: number[] }>();
  for (const [id, list] of groups) {
    const g = byId.get(id)!;
    const [reg, voted] = [total(list, "registered"), total(list, "voted")];
    const s = shares.get(g.state) ?? { registered: [], voted: [] };
    shares.set(g.state, s);
    if (reg && g.population) s.registered.push(reg / g.population);
    if (reg && voted) s.voted.push(voted / reg);
  }

  const out: Record<string, TurnoutTuple> = {};
  const held: TurnoutBundle["held"] = {};
  const combined: TurnoutBundle["combined"] = {};
  const notes: TurnoutBundle["notes"] = {};
  const voted_2020: TurnoutBundle["voted_2020"] = {};
  for (const [id, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const g = byId.get(id)!;
    const s = shares.get(g.state)!;
    const before = (y: Map<string, EarlierRow>, k: "registered" | "voted"): number | null => {
      const old = list.map((r) => y.get(key(r)));
      const found = old.filter((r) => r !== undefined);
      return found.length === old.length ? total(found, k) : null;
    };
    const sum = (k: "registered" | "active" | "inactive" | "other" | "voted"): Answer =>
      addUp(list.map((r) => r[k]));
    const row = { registered: sum("registered"), voted: sum("voted") };
    const joint = list.find((r) => r.combined)?.combined;
    if (joint) combined[id] = joint;
    const note = list.find((r) => r.note)?.note;
    if (note) notes[id] = note;
    const bad = misfit(row, {
      // Here the row covers less than the whole place, so its size says nothing.
      population: id in TURNOUT_CITY_BOARDS ? null : g.population,
      registered_before: [before(y22, "registered"), before(y20, "registered")],
      voted_before: before(y20, "voted"),
      state_registered: s.registered.length ? median(s.registered) : 1,
      state_voted: s.voted.length ? median(s.voted) : 1,
    });
    const why: TurnoutHeld[] = list.some((r) => MISPLACED_ROWS.has(r.code))
      ? ["row"]
      : joint
        ? []
        : [
            ...(bad.voted ? ["voted" as const] : []),
            ...(bad.registered ? ["registered" as const] : []),
          ];
    if (why.length) held[id] = why;
    const [now, then] = [num(row.voted), before(y20, "voted")];
    const hidden = why.includes("row") || why.includes("voted");
    if (!hidden && now && then && times(now, then) > CROWDED_TIMES) voted_2020[id] = then;
    out[id] = [
      row.voted,
      row.registered,
      sum("active"),
      sum("inactive"),
      sum("other"),
      list.map((r) => r.name),
    ];
  }
  const joins = rows.map((r, i) => ({
    code: r.code,
    name: r.name,
    state: r.state,
    match: matches[i]!,
    held: held[matches[i]!.government_id ?? ""] ?? [],
    registered: r.registered,
    voted: r.voted,
  }));
  const inside: TurnoutBundle["inside"] = {};
  const merged: TurnoutBundle["merged"] = {};
  for (const [county, id] of Object.entries(MERGED_COUNTIES)) {
    const whole = governments.find((g) => g.id === id);
    const others = governments.filter(
      (g) => g.fips_state + g.fips_county === county && g.id !== id && !(g.id in out),
    );
    if (!whole || !(id in out) || others.length === 0) continue;
    merged[id] = [whole.name, others.length];
    for (const g of others) inside[g.id] = id;
  }
  return { governments: out, held, combined, notes, inside, merged, voted_2020, joins };
}

/** What a state's own notes to the survey say about these counts (the report's Table 1 notes). */
export const TURNOUT_STATE_NOTES: Readonly<Record<string, string>> = {
  CT: "Connecticut says its registered counts leave out people who registered on Election Day, so in some towns more people voted than were registered.",
  ID: "Idaho says it has no inactive voters.",
  IL: "Illinois says its counts come from 108 election offices with different records, so they may not give a completely accurate picture.",
  LA: "Louisiana says its count of voters includes people who were credited with voting but whose ballot may have been blank or invalid.",
  MI: "Michigan says its inactive voters can vote, and only need to confirm their address before they get a ballot.",
  ME: "Maine reports military and overseas voters for the whole state, so they are not in this count.",
  MT: 'Montana counts voters whose registration is provisional or pending as registered. They are shown as "other" where there are any.',
  NE: "Nebraska says it has no inactive voters. The inactive count is people who were sent an address notice and have not answered.",
  NH: "New Hampshire says these are the entries local officials had made by March 27, 2025, and that they may still change.",
  OR: "Oregon says it does not track the number of inactive voters.",
  VT: "Vermont says some towns may have entered incorrect or incomplete data.",
  WI: "Wisconsin says it has no inactive voters, and that its registered counts include military voters, who do not have to register.",
  WY: "Wyoming says it does not count inactive voters as registered.",
};

// ── What the page reads ───────────────────────────────────────────────────────────────────────

export interface TurnoutFacts {
  voted: Answer;
  registered: Answer;
  active: Answer;
  inactive: Answer;
  other: Answer;
  /** The names of the file's rows that make up the counts. */
  rows: string[];
  held: TurnoutHeld[];
  combined: string | null;
  note: string | null;
  voted2020: number | null;
}

export function turnoutFacts(file: TurnoutBundle, governmentId: string): TurnoutFacts | null {
  const t = Object.prototype.hasOwnProperty.call(file.governments, governmentId)
    ? file.governments[governmentId]
    : undefined;
  if (!t) return null;
  const [voted, registered, active, inactive, other, rows] = t;
  return {
    voted,
    registered,
    active,
    inactive,
    other,
    rows,
    held: file.held[governmentId] ?? [],
    combined: file.combined[governmentId] ?? null,
    note: file.notes[governmentId] ?? null,
    voted2020: file.voted_2020[governmentId] ?? null,
  };
}
