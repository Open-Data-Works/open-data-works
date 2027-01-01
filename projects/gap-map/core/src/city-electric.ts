/**
 * Electric utilities that a city, town or county owns: form EIA-861 of the U.S. Energy Information
 * Administration, 2025, with its short form for small utilities.
 *
 * No D1 table: one small row per government, built by `scripts/load-electric.mjs` into
 * `workers/api/src/data/city-electric.json`, which names the raw file (sha256) it was built from.
 *
 * Whose utility it is. The form says "Municipal" and gives the utility's name, state and the counties
 * it serves; it has no field for the government. So a utility is a government's when its name begins with
 * the government's ("Alameda Municipal Power") and it serves the government's county. Power districts,
 * ports, tribes and utilities several governments share are bodies of their own and are left out.
 */
import { placeName, plainName } from "./libraries.js";

export const ELECTRIC_SOURCE = "eia_861";
export const ELECTRIC_LABEL = "U.S. Energy Information Administration, form EIA-861";
export const ELECTRIC_YEAR = 2025;
/** The final file's release: EIA asks for it in an acknowledgment. */
export const ELECTRIC_RELEASED = "October 2026";
export const ELECTRIC_PAGE_URL = "https://www.eia.gov/electricity/data/eia861/";
export const ELECTRIC_FILE_URL = `https://www.eia.gov/electricity/data/eia861/zip/f861${ELECTRIC_YEAR}.zip`;
export const ELECTRIC_MAX_BYTES = 40 * 1024 * 1024;

type Cell = string | number | null;
/** "." is the form's mark for no answer. */
const num = (v: Cell | undefined): number | null => (typeof v === "number" ? v : null);
const whole = (v: Cell | undefined): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
const text = (v: Cell | undefined): string =>
  v === null || v === undefined ? "" : String(v).trim();

export interface ElectricUtility {
  number: string;
  name: string;
  /** Its home state; the numbers add up all states it sells in. */
  state: string;
  counties: string[];
  short_form: boolean;
  /** Some or all customers buy only the power; another company delivers it and bills for that. */
  power_only: boolean;
  customers: number | null;
  mwh: number | null;
  /** Dollars. */
  revenue: number | null;
  homes: number | null;
  home_mwh: number | null;
  home_revenue: number | null;
  /** Minutes the average customer was without power in the year, storms included. */
  minutes_out: number | null;
}

export interface ElectricSheets {
  sales: readonly (readonly Cell[])[];
  short: readonly (readonly Cell[])[];
  counties: readonly (readonly Cell[])[];
  reliability: readonly (readonly Cell[])[];
}

/** The columns we read, by place; a changed heading stops the build. */
export const ELECTRIC_HEADS: Record<keyof ElectricSheets, Record<number, string>> = {
  sales: {
    0: "Data Year",
    1: "Utility Number",
    2: "Utility Name",
    3: "Part",
    6: "State",
    7: "Ownership",
    9: "Thousand Dollars",
    10: "Megawatthours",
    11: "Count",
    21: "Thousand Dollars",
    22: "Megawatthours",
    23: "Count",
  },
  short: {
    0: "Data Year",
    1: "Utility Number",
    2: "Utility Name",
    3: "Ownership",
    4: "State",
    6: "Total Revenue (Thousand Dollars)",
    7: "Total Sales (MWh)",
    8: "Total Customers",
  },
  counties: { 0: "Data Year", 1: "Utility Number", 4: "State", 5: "County" },
  reliability: {
    0: "Data Year",
    1: "Utility Number",
    4: "Ownership",
    5: "SAIDI (minutes per year)",
    8: "SAIDI (minutes per year)",
    17: "SAIDI (minutes per year)",
    20: "SAIDI (minutes per year)",
  },
};

function body(sheet: keyof ElectricSheets, sheets: ElectricSheets): (readonly Cell[])[] {
  const rows = sheets[sheet];
  const at = rows.findIndex((r) => text(r[0]) === "Data Year");
  for (const [i, head] of Object.entries(ELECTRIC_HEADS[sheet]))
    if (text(rows[at]?.[Number(i)]) !== head)
      throw new Error(`EIA-861 ${sheet}: column ${i} is not "${head}"; the columns have changed`);
  const out = rows.slice(at + 1).filter((r) => typeof r[0] === "number");
  if (out.some((r) => r[0] !== ELECTRIC_YEAR)) throw new Error(`EIA-861 ${sheet}: another year`);
  return out;
}

/**
 * Minutes for all events; null when the row gives more without its big storms than with them, which
 * cannot be (Nashville 2025: 0 with, 83 without), or when the cell holds the utility's own number
 * (Milan, Tennessee 2025).
 */
const allEvents = (r: readonly Cell[], at: 5 | 17): number | null => {
  const all = num(r[at]);
  return all !== null && (all < (num(r[at + 3]) ?? 0) || all === r[1]) ? null : all;
};

/** Null only when no part has a number. */
const add = (a: number | null, b: number | null): number | null =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/** Every municipal utility once, its states added up. */
export function parseElectric(sheets: ElectricSheets): ElectricUtility[] {
  const counties = new Map<string, Set<string>>();
  for (const r of body("counties", sheets)) {
    const key = `${text(r[1])}|${text(r[4])}`;
    counties.set(key, (counties.get(key) ?? new Set()).add(text(r[5])));
  }
  const minutes = new Map<string, number | null>();
  for (const r of body("reliability", sheets))
    if (text(r[4]) === "Municipal") {
      // Two states with their own minutes cannot be added up.
      const id = text(r[1]);
      minutes.set(id, minutes.has(id) ? null : (allEvents(r, 5) ?? allEvents(r, 17)));
    }
  const parts: (ElectricUtility & { part: string })[] = [
    // A: power and delivery. B: power only. Delivery alone (C) sells no power and is left out.
    ...body("sales", sheets)
      .filter((r) => text(r[7]) === "Municipal" && ["A", "B"].includes(text(r[3])))
      .map((r) => ({ r, state: text(r[6]), short: false, all: 21, homes: 9 })),
    ...body("short", sheets)
      .filter((r) => text(r[3]) === "Municipal")
      .map((r) => ({ r, state: text(r[4]), short: true, all: 6, homes: null })),
  ].map(({ r, state, short, all, homes }) => {
    const usd = (i: number): number | null => {
      const n = num(r[i]);
      return n === null ? null : Math.round(n * 1000);
    };
    const number = text(r[1]);
    return {
      number,
      name: text(r[2]).replace(/\s+/g, " "),
      state,
      counties: [...(counties.get(`${number}|${state}`) ?? [])],
      short_form: short,
      power_only: !short && text(r[3]) === "B",
      revenue: usd(all),
      mwh: whole(r[all + 1]),
      customers: num(r[all + 2]),
      home_revenue: homes === null ? null : usd(homes),
      home_mwh: homes === null ? null : whole(r[homes + 1]),
      homes: homes === null ? null : num(r[homes + 2]),
      minutes_out: minutes.get(number) ?? null,
      part: `${state}|${short ? "short" : text(r[3])}`,
    };
  });
  const byNumber = new Map<string, typeof parts>();
  for (const p of parts) byNumber.set(p.number, [...(byNumber.get(p.number) ?? []), p]);
  return Array.from(byNumber.values(), (list) => {
    if (
      new Set(list.map((p) => p.part)).size !== list.length ||
      new Set(list.map((p) => p.short_form)).size > 1
    )
      throw new Error(`EIA-861: ${list[0]!.name} is listed twice`);
    const named = /\((\w\w)\)\s*$/.exec(list[0]!.name)?.[1];
    const home =
      list.find((p) => p.state === named) ??
      [...list].sort((a, b) => (b.customers ?? 0) - (a.customers ?? 0))[0]!;
    const sum = (f: "customers" | "mwh" | "revenue" | "homes" | "home_mwh" | "home_revenue") =>
      list.reduce<number | null>((n, p) => add(n, p[f]), null);
    return {
      number: home.number,
      name: home.name,
      state: home.state,
      counties: home.counties,
      short_form: home.short_form,
      power_only: list.some((p) => p.power_only),
      minutes_out: home.minutes_out,
      customers: sum("customers"),
      mwh: sum("mwh"),
      revenue: sum("revenue"),
      homes: sum("homes"),
      home_mwh: sum("home_mwh"),
      home_revenue: sum("home_revenue"),
    };
  });
}

export interface ElectricGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  /** Every county it reaches into, by name. */
  counties: readonly string[];
}

export type ElectricMiss =
  | "own body" // a district, port, tribe, or a utility several governments share
  | "namesake" // more than one government fits
  | "several utilities" // one government, two utilities: whose is whose cannot be told
  | "no government";
export type ElectricMatch =
  | { government_id: string }
  | { government_id: null; reason: ElectricMiss };

const miss = (reason: ElectricMiss): ElectricMatch => ({ government_id: null, reason });
const OWN_BODY =
  /\b(?:DIST|DISTRICT|PUD|PORT OF|PRECINCT|TRIBAL|NATIVE|VILLAGE COUNCIL|INDUSTRIAL DEVELOPMENT)\b/;
/**
 * Tennessee: utilities that left their city or town for an authority of their own, by the State
 * Comptroller's list of utility authorities (comptroller.tn.gov, annual budget certificates,
 * read 2026-12-24). EIA still files most of them under the city's name.
 */
const TENNESSEE_AUTHORITIES = {
  "1936": null, // Bolivar
  "2411": null, // Brownsville
  "3758": null, // Cleveland
  "5961": null, // Erwin
  "7625": null, // Greeneville
  "9023": null, // Humboldt
  "9612": null, // Jackson
  "9697": null, // Jellico
  "9777": null, // Johnson City (BrightRidge)
  "12532": null, // Milan
  "14455": null, // Paris
  "19266": null, // Tullahoma
  "19430": null, // Union City
} as const;
/** Utilities whose name misleads: read one by one. Null: not one government's, or unclear. */
export const ELECTRIC_KEYS: Readonly<Record<string, string | null>> = {
  ...TENNESSEE_AUTHORITIES,
  "2089": null, // Bozrah Light & Power: Groton's utility owns it
  "2248": null, // Bristol Virginia Utilities: an authority of its own
  "2776": null, // Cairo Public Utility Company, Illinois: it may be a company of its own
  "8366": null, // Heber Light & Power: three cities
  "16949": null, // Sevier County Electric System: the city of Sevierville has a power board
  "20228": null, // Weakley County Municipal Electric System: several governments
  "9616": "194773", // Beaches Energy Services: Jacksonville Beach, Florida
  "9617": "101942", // JEA: Jacksonville, Florida
  "9879": "122861", // City Water and Light: Jonesboro, Arkansas
  "13143": "164514", // Muscatine Power and Water, Iowa
  "15462": "133009", // Pryor: Pryor Creek, Oklahoma
  "58126": "123098", // Pittsburg Power Company: Pittsburg, California, on an island of Vallejo
  "11844": "166242", // Matinicus Isle, Maine
  "9996": "164911", // Kansas City, Kansas
  "8884": "127857", // Houma-Terrebonne
  "9096": "166076", // Lafayette, Louisiana
  "13216": "175728", // Nashville-Davidson
  "17271": "160787", // Sitka
  "21015": "239781", // Wrangell
  "14856": "198494", // Petersburg Borough, Alaska
  "26616": "211265", // North Slope Borough
};

const LEAD =
  /^(?:THE |CITY UTILITIES OF |UTILITY BOARD OF THE |PUBLIC SERV COMM OF )*(?:(CITY AND COUNTY|CITY AND BOROUGH|CITY|TOWN|VILLAGE|BOROUGH|COUNTY) OF )?/;
const squash = (s: string): string => s.replaceAll(" ", "");
const core = (s: string): string => s.replace(/ (?:CITY|TOWN|VILLAGE|BOROUGH)$/, "");
/** Here a town is what elsewhere is a city. */
const TOWN_STATES = new Set(["CT", "MA", "ME", "NH", "RI", "VT"]);

export function electricMatcher(
  governments: readonly ElectricGovernment[],
): (u: ElectricUtility) => ElectricMatch {
  const known = new Set(governments.map((g) => g.id));
  const byState = new Map<string, ElectricGovernment[]>();
  for (const g of governments) byState.set(g.state, [...(byState.get(g.state) ?? []), g]);
  return (u) => {
    if (u.number in ELECTRIC_KEYS) {
      const id = ELECTRIC_KEYS[u.number]!;
      if (id === null) return miss("own body");
      if (!known.has(id)) throw new Error(`ELECTRIC_KEYS ${u.number}: no government ${id}`);
      return { government_id: id };
    }
    const full = plainName(u.name.replace(/\(.*$/, "").replace(/ -\s*[A-Z]{2}$/, ""));
    if (OWN_BODY.test(plainName(u.name))) return miss("own body");
    const lead = LEAD.exec(full)!;
    const kind = lead[1];
    const rest = full.slice(lead[0].length);
    const served = new Set(u.counties.map((c) => squash(plainName(c).replace(/ CITY$/, ""))));
    // Connecticut and Alaska: the two files name different county areas.
    const near = (g: ElectricGovernment): boolean =>
      ["CT", "AK"].includes(g.state) || g.counties.some((c) => served.has(squash(plainName(c))));
    const county = kind === "COUNTY" || /^\w+(?: \w+)? COUNTY\b/.test(rest);
    const all = (byState.get(u.state) ?? []).filter((g) =>
      county ? g.gov_type === "county" : g.gov_type !== "county",
    );
    const words = rest.split(" ");
    for (let n = words.length; n > 0; n--) {
      const name = squash(words.slice(0, n).join(" "));
      const bare = squash(core(words.slice(0, n).join(" ")));
      const whole = kind !== undefined && n === words.length;
      const called = (same: (g: ElectricGovernment) => boolean): ElectricGovernment[] => {
        const found = all.filter(same);
        const close = found.filter(near);
        // "City of X" with one X in the state needs no county.
        return close.length > 0 || !whole ? close : found.length === 1 ? found : [];
      };
      let found = called((g) => squash(placeName(g.name)) === name);
      if (!found.some((g) => g.gov_type === "municipal")) {
        const loose = called((g) => squash(core(placeName(g.name))) === bare);
        if (found.length === 0 || loose.some((g) => g.gov_type === "municipal")) found = loose;
      }
      // "Town of Massena" is the town, though the village of Massena is a city's equal elsewhere.
      const said = kind ? found.filter((g) => g.name.startsWith(`${kind} OF `)) : [];
      const cities = found.filter((g) => g.gov_type !== "township");
      const townOk = TOWN_STATES.has(u.state) || (kind === undefined && u.state === "WI");
      const pick = said.length > 0 ? said : cities.length > 0 ? cities : townOk ? found : [];
      if (pick.length === 1) return { government_id: pick[0]!.id };
      if (pick.length > 1) return miss("namesake");
    }
    return miss("no government");
  };
}

/** 0: the main form. 1: the short form. 2: the main form, with customers who buy only the power. */
type StoredForm = 0 | 1 | 2;
/** Name, form, then the numbers in ELECTRIC_NUMBERS' order. */
export type StoredElectric = [name: string, form: StoredForm, numbers: (number | null)[]];
export const ELECTRIC_NUMBERS = [
  "customers",
  "mwh",
  "revenue",
  "homes",
  "home_mwh",
  "home_revenue",
  "minutes_out",
] as const;

export interface ElectricBundle {
  source: string;
  source_url: string;
  year: number;
  fetched_at: string;
  sha256: string;
  governments: Record<string, StoredElectric>;
}
export interface ElectricJoin {
  number: string;
  name: string;
  state: string;
  counties: string[];
  match: ElectricMatch;
}

export function buildElectric(
  utilities: readonly ElectricUtility[],
  governments: readonly ElectricGovernment[],
): { governments: ElectricBundle["governments"]; joins: ElectricJoin[] } {
  const match = electricMatcher(governments);
  const joins = utilities.map(
    (u): ElectricJoin => ({
      number: u.number,
      name: u.name,
      state: u.state,
      counties: u.counties,
      match: match(u),
    }),
  );
  const uses = new Map<string, ElectricJoin[]>();
  for (const j of joins)
    if (j.match.government_id)
      uses.set(j.match.government_id, [...(uses.get(j.match.government_id) ?? []), j]);
  for (const list of uses.values())
    if (list.length > 1) for (const j of list) j.match = miss("several utilities");
  const out: ElectricBundle["governments"] = {};
  utilities.forEach((u, i) => {
    const id = joins[i]!.match.government_id;
    if (id)
      out[id] = [
        u.name,
        u.short_form ? 1 : u.power_only ? 2 : 0,
        ELECTRIC_NUMBERS.map((k) => u[k]),
      ];
  });
  return {
    governments: Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1))),
    joins,
  };
}

export type ElectricFacts = Record<(typeof ELECTRIC_NUMBERS)[number], number | null> & {
  name: string;
  short_form: boolean;
  power_only: boolean;
};
export function electricFacts(file: ElectricBundle | undefined, id: string): ElectricFacts | null {
  if (!file || !Object.hasOwn(file.governments, id)) return null;
  const [name, form, numbers] = file.governments[id]!;
  return {
    name,
    short_form: form === 1,
    power_only: form === 2,
    ...(Object.fromEntries(ELECTRIC_NUMBERS.map((k, i) => [k, numbers[i] ?? null])) as Record<
      (typeof ELECTRIC_NUMBERS)[number],
      number | null
    >),
  };
}
