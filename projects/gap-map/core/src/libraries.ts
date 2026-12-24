/**
 * Public libraries run by a city, town or county: the Public Libraries Survey (PLS) of the Institute
 * of Museum and Library Services, fiscal year 2024. State library agencies collect it.
 *
 * No D1 table: one small row per library, built by `scripts/load-libraries.mjs` into
 * `workers/api/src/data/libraries.json`, which names the raw file (sha256) it was built from.
 *
 * Whose library it is. The file's area code says whom a library SERVES, not who runs it: Ontario's
 * library in California carries Upland's code. So a library is a government's only when three things
 * agree: the legal basis (a municipality's or a county's), the level of government, and the name.
 * Anything unclear is left out and counted. Libraries of a library district, a school district, a
 * nonprofit, a tribe or several governments together are never put under one government.
 *
 * Numbers are shown as reported. The survey fills gaps with its own estimates and flags them; those
 * are not shown. Missing is never a zero.
 */
import { NBI_MERGED_GOVERNMENTS, NBI_TOWN_CODES } from "./nbi.js";

export const LIBRARY_SOURCE = "imls_pls";
export const LIBRARY_LABEL = "Institute of Museum and Library Services, Public Libraries Survey";
export const LIBRARY_PAGE_URL =
  "https://www.imls.gov/research-evaluation/data-collection/public-libraries-survey";
export const LIBRARY_YEAR = "2024";
export const LIBRARY_MAX_BYTES = 60 * 1024 * 1024;
export const LIBRARY_FILE = {
  url: "https://www.imls.gov/sites/default/files/2026-06/pls_fy2024_csv.zip",
  member: "CSV/PLS_FY24_AE_pud24i.csv",
} as const;

/** The numbers we keep, in the order they are stored: the column and its flag. */
export const LIBRARY_NUMBERS = [
  ["visits", "VISITS", "F_VISITS"],
  ["lent", "PHYSCIR", "F_PHYSCR"],
  ["digital", "ELMATCIR", "F_EMTCIR"],
  ["cards", "REGBOR", "F_REGBOR"],
  ["hours", "HRS_OPEN", "F_HRS_OP"],
  ["spent", "TOTOPEXP", "F_TOTOPX"],
  ["local", "LOCGVT", "F_LOCGVT"],
  ["served", "POPU_LSA", "F_POPLSA"],
] as const;
export type LibraryNumber = (typeof LIBRARY_NUMBERS)[number][0];
/** "estimated": the survey filled it in. "closed": the library was closed for the year. */
export type LibraryAnswer = number | "missing" | "estimated" | "closed";

export const LIBRARY_COLUMNS = [
  "STABR",
  "FSCSKEY",
  "LIBNAME",
  "CITY",
  "CNTY",
  "C_LEGBAS",
  "C_FSCS",
  "STARTDAT",
  "ENDDATE",
  "CENTLIB",
  "BRANLIB",
  "BKMOB",
  "VISITRPT",
  "LSAGEOID",
  "LSAGEOTYPE",
  ...LIBRARY_NUMBERS.flatMap(([, column, flag]) => [column, flag] as const),
] as const;

/** Central library, branches and bookmobiles; null when the file does not give them. */
export type Outlets = [central: number, branches: number, bookmobiles: number] | null;

export interface LibraryRow {
  key: string;
  state: string;
  name: string;
  city: string;
  county: string;
  basis: string;
  /** Meets the survey's own definition of a public library. */
  public_library: boolean;
  start: string;
  end: string;
  outlets: Outlets;
  visits_estimated: boolean;
  area_type: string;
  area_code: string;
  numbers: Record<LibraryNumber, LibraryAnswer>;
}

/** R: reported. E: reported and corrected with the library. Any other flag is not a report. */
export function libraryAnswer(value: string, flag: string): LibraryAnswer {
  const n = Number(value.trim());
  if (n === -3) return "closed";
  if (value.trim() === "" || !Number.isFinite(n) || n < 0) return "missing";
  return /^[RE]_/.test(flag.trim()) ? n : "estimated";
}

const isoDay = (us: string): string => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us.trim());
  return m ? `${m[3]}-${m[1]}-${m[2]}` : "";
};

export function parseLibraryRow(
  get: (column: (typeof LIBRARY_COLUMNS)[number]) => string,
): LibraryRow {
  const outlets = (["CENTLIB", "BRANLIB", "BKMOB"] as const).map((c) =>
    get(c).trim() === "" ? NaN : Number(get(c)),
  );
  return {
    key: get("FSCSKEY").trim(),
    state: get("STABR").trim(),
    name: get("LIBNAME").trim(),
    city: get("CITY").trim(),
    county: get("CNTY").trim(),
    basis: get("C_LEGBAS").trim(),
    public_library: get("C_FSCS").trim() === "Y",
    start: isoDay(get("STARTDAT")),
    end: isoDay(get("ENDDATE")),
    outlets: outlets.some((n) => !(n >= 0)) ? null : (outlets as [number, number, number]),
    visits_estimated: get("VISITRPT").trim() === "ES",
    area_type: get("LSAGEOTYPE").trim(),
    area_code: get("LSAGEOID").trim(),
    numbers: Object.fromEntries(
      LIBRARY_NUMBERS.map(([id, column, flag]) => [id, libraryAnswer(get(column), get(flag))]),
    ) as Record<LibraryNumber, LibraryAnswer>,
  };
}

export interface LibraryGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  fips_state: string;
  fips_county: string;
  fips_place: string;
  population: number | null;
  /** The county the Census list puts it in, by name. */
  county: string;
}

const SHORT: Record<string, string> = { SAINT: "ST", MOUNT: "MT", FORT: "FT" };
/** A name as both files can write it: capitals, no punctuation, "ST" for "SAINT". */
export const plainName = (name: string): string =>
  name
    .toUpperCase()
    .replaceAll("&", " AND ")
    .replace(/[-/.+]/g, " ")
    .replace(/[^A-Z0-9 ]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => SHORT[w] ?? w)
    .join(" ");
const KIND =
  /^(?:CITY AND COUNTY|CHARTER TOWNSHIP|CITY|TOWN|VILLAGE|BOROUGH|COUNTY|TOWNSHIP|PARISH|MUNICIPALITY|PLANTATION) OF (?:THE )?/;
/** "CITY OF ST. PAUL" → "ST PAUL". */
export const placeName = (unitName: string): string => plainName(unitName).replace(KIND, "");
const holds = (text: string, name: string): boolean =>
  name !== "" && ` ${text} `.includes(` ${name} `);
const squash = (name: string): string => name.replaceAll(" ", "");
/** "REDWOOD CITY" → "REDWOOD": Census lists "CITY OF REDWOOD", but "CITY OF AXTELL CITY". */
const coreName = (name: string): string =>
  name.replace(/^THE /, "").replace(/ (?:CITY|TOWN|TOWNSHIP)$/, "");
/** The same place name in the two files, with or without "City", "Township" or a space. */
const sameCity = (a: string, b: string): boolean => squash(coreName(a)) === squash(coreName(b));

/** The library carries the government's name: "Spanish Fork Public Library". */
const namedFor = (library: string, g: LibraryGovernment): boolean =>
  holds(library, placeName(g.name)) || holds(library, coreName(placeName(g.name)));

export type LibraryMiss =
  | "basis" // a district, school, nonprofit, tribe, several governments, or other
  | "definition" // the state says it does not meet the survey's definition
  | "private name" // "Inc." or "Association" in its own name
  | "other level" // its name says county, township or district and its legal basis another
  | "named for another" // named for a village, or for a city inside the county
  | "several" // its name joins two governments, or a government and a neighbor
  | "other area" // the people it serves are far from the government's own, and nothing else decides
  | "namesake" // a city and a township there share the name
  | "no agreement"; // no government whose level and name both fit
export type LibraryMatch = { government_id: string } | { government_id: null; reason: LibraryMiss };

const miss = (reason: LibraryMiss): LibraryMatch => ({ government_id: null, reason });
const PRIVATE_NAME = /\b(?:INC|INCORPORATED|ASSOC|ASSN|ASSOCIATION)\b/;
const NOT_A_CITYS = /\b(?:COUNTY|CO|CNTY|PARISH|DISTRICT|REGIONAL|DIST|CSD)\b/;
/** A county library district is a government of its own (Ohio, Arizona). */
const NOT_A_COUNTYS = /\b(?:DISTRICT|DIST|CSD)\b/;

const servesFew = (row: LibraryRow, g: LibraryGovernment): boolean =>
  typeof row.numbers.served === "number" && row.numbers.served * 4 < (g.population ?? 0);
/** Whether the people it serves are within `times` of the government's own, either way. */
const fits = (row: LibraryRow, g: LibraryGovernment, times: number): boolean => {
  const { served } = row.numbers;
  if (typeof served !== "number" || !g.population) return true;
  return served <= g.population * times && served * times >= g.population;
};

export function libraryMatcher(
  governments: readonly LibraryGovernment[],
): (row: LibraryRow) => LibraryMatch {
  const group = (
    key: (g: LibraryGovernment) => string | null,
  ): Map<string, LibraryGovernment[]> => {
    const map = new Map<string, LibraryGovernment[]>();
    for (const g of governments) {
      const k = key(g);
      if (k !== null) map.set(k, [...(map.get(k) ?? []), g]);
    }
    return map;
  };
  const isCounty = (g: LibraryGovernment): boolean => g.gov_type === "county";
  const countyCode = (g: LibraryGovernment): string => g.fips_state + g.fips_county;
  const counties = group((g) => (isCounty(g) ? countyCode(g) : null));
  const countyNames = group((g) =>
    isCounty(g) ? `${g.state}|${squash(placeName(g.name))}` : null,
  );
  // Connecticut: the survey uses the old counties and Census the planning regions, so its towns are
  // told apart by the state and their code or name alone; no two there share either.
  const area = (state: string, county: string): string =>
    state === "CT" ? state : `${state}|${squash(plainName(county))}`;
  const inState = group((g) => (isCounty(g) ? g.state : null));
  const cityNames = group((g) =>
    g.gov_type === "municipal" ? `${g.state}|${squash(coreName(placeName(g.name)))}` : null,
  );
  const smaller = group((g) => (isCounty(g) ? null : area(g.state, g.county)));
  const inCounty = group((g) => (isCounty(g) ? null : countyCode(g)));
  const cities = group((g) => (g.gov_type === "municipal" ? g.fips_state + g.fips_place : null));
  /** State + county + town → state + place, as Census lists the place. */
  const placeCode = (code: string): string => {
    const place = code.slice(0, 2) + code.slice(5);
    return NBI_TOWN_CODES[place] ?? place;
  };
  const townKey = (code: string): string => (code.startsWith("09") ? placeCode(code) : code);
  const towns = group((g) =>
    g.gov_type === "township" ? townKey(countyCode(g) + g.fips_place) : null,
  );
  const merged = new Map(Object.entries(NBI_MERGED_GOVERNMENTS).map(([id, m]) => [m.county, id]));

  const countyLibrary = (row: LibraryRow, name: string): LibraryMatch => {
    if (NOT_A_COUNTYS.test(name)) return miss("other level");
    const city = plainName(row.city);
    const byCode = row.area_type === "COUNTY" ? row.area_code : null;
    const named = countyNames.get(`${row.state}|${squash(plainName(row.county))}`) ?? [];
    // A county with no government of its own: the merged one, or the only one there is.
    if (byCode !== null && !counties.has(byCode)) {
      const only = inCounty.get(byCode) ?? [];
      const id = merged.get(byCode) ?? (only.length === 1 ? only[0]!.id : null);
      return id ? { government_id: id } : miss("no agreement");
    }
    if (named.length !== 1) return miss("no agreement");
    const county = named[0]!;
    // "Palmer Public Library" in Palmer: the city may run it, whatever the legal basis says.
    if (!holds(name, placeName(county.name)) && holds(name, city)) return miss("named for another");
    const own = placeName(county.name);
    // "Dallam-Hartley County": two counties. "Jackson-Madison County" in the city of Jackson: one.
    const joined = (inState.get(county.state) ?? []).some((g) => {
      const other = placeName(g.name);
      return g !== county && other !== city && !holds(own, other) && holds(name, other);
    });
    if (joined && holds(name, own)) return miss("several");
    // Named for a person: then the people it serves must be about the county's.
    if (!holds(name, own) && !/\b(?:COUNTY|PARISH)\b/.test(name) && !fits(row, county, 2))
      return miss("other area");
    if (byCode === countyCode(county)) return { government_id: county.id };
    // It serves something else than the county: then its own name must say whose it is.
    return holds(name, placeName(county.name)) && /\b(?:COUNTY|PARISH)\b/.test(name)
      ? { government_id: county.id }
      : miss("no agreement");
  };

  const cityLibrary = (row: LibraryRow, name: string): LibraryMatch => {
    if (NOT_A_CITYS.test(name)) return miss("other level");
    const city = plainName(row.city);
    const near = smaller.get(area(row.state, row.county)) ?? [];
    const township = /\b(?:TOWNSHIP|TWP|TOWN OF)\b/.test(name);
    const [code, type] = [row.area_code, row.area_type];
    const coded = (
      type === "PLACE"
        ? cities.get(code)
        : type === "COUNTY SUBDIVISION"
          ? (towns.get(townKey(code)) ?? cities.get(placeCode(code)))
          : undefined
    )?.find((g) => namedFor(name, g) || sameCity(city, placeName(g.name)));
    // Without a code that fits, the library's name and its city must both be the government's.
    const byName = near.filter((g) => sameCity(city, placeName(g.name)) && namedFor(name, g));
    const found = coded
      ? [coded]
      : township
        ? byName.filter((g) => g.gov_type === "township")
        : byName;
    if (found.length > 1) return miss("namesake");
    const gov = found[0];
    if (!gov) return miss("no agreement");
    const own = placeName(gov.name);
    if (township && gov.gov_type !== "township" && !holds(own, "TOWNSHIP"))
      return miss("other level");
    // Named for another government of the county, alone ("Rochester Hills" is not Rochester) or
    // beside this one ("Bryan+College Station"), or for a village ("South Dennis" in Dennis).
    const others = near
      .map((g) => placeName(g.name))
      .filter((other) => !sameCity(other, own) && !holds(own, other) && holds(name, other));
    if (others.length > 0)
      return miss(
        namedFor(name, gov) && !others.some((o) => holds(o, own)) ? "several" : "named for another",
      );
    if (!sameCity(city, own) && holds(city, own) && holds(name, city))
      return miss("named for another");
    // Found by name, while the area code is another town's: the people must be about its own.
    const elsewhereCode = !coded && (type === "PLACE" || type === "COUNTY SUBDIVISION");
    if (elsewhereCode && !fits(row, gov, 3)) return miss("other area");
    // One village's library cannot stand for a town several times its size (Barnstable).
    if (servesFew(row, gov)) return miss("other area");
    // A township, and a city of the same name in another county (Milan, Michigan).
    const elsewhere = cityNames.has(`${gov.state}|${squash(coreName(own))}`);
    if (gov.gov_type === "township" && !township && elsewhere && !fits(row, gov, 2))
      return miss("namesake");
    // A place code tells a city from the township of its name. Any other code does not.
    const twin = near.some((g) => g !== gov && sameCity(placeName(g.name), own));
    if (twin && !township && !(coded && type === "PLACE")) return miss("namesake");
    return { government_id: gov.id };
  };

  return (row) => {
    if (row.basis !== "CI" && row.basis !== "CO") return miss("basis");
    if (!row.public_library) return miss("definition");
    const name = plainName(row.name);
    if (PRIVATE_NAME.test(name)) return miss("private name");
    return row.basis === "CO" ? countyLibrary(row, name) : cityLibrary(row, name);
  };
}

/** One library: name, first and last day, outlets, visits estimated, then LIBRARY_NUMBERS. */
export type StoredLibrary = [
  name: string,
  start: string,
  end: string,
  outlets: Outlets,
  visitsEstimated: 0 | 1,
  numbers: LibraryAnswer[],
];
export interface LibraryBundle {
  source: string;
  source_url: string;
  year: string;
  fetched_at: string;
  files: { filename: string; sha256: string }[];
  /** Government id → its libraries. */
  governments: Record<string, StoredLibrary[]>;
}

export interface LibraryJoin {
  key: string;
  name: string;
  city: string;
  state: string;
  match: LibraryMatch;
}

export function buildLibraries(
  rows: readonly LibraryRow[],
  governments: readonly LibraryGovernment[],
): { governments: LibraryBundle["governments"]; joins: LibraryJoin[] } {
  const match = libraryMatcher(governments);
  const joins: LibraryJoin[] = rows.map((r) => ({
    key: r.key,
    name: r.name,
    city: r.city,
    state: r.state,
    match: match(r),
  }));
  // Two or more libraries under a county, one of them not in its name: which are the county's own,
  // and whether the list is whole, cannot be told. None is shown.
  const counties = new Map(
    governments.filter((g) => g.gov_type === "county").map((g) => [g.id, placeName(g.name)]),
  );
  const uses = new Map<string, LibraryJoin[]>();
  for (const j of joins) {
    const id = j.match.government_id;
    if (id && counties.has(id)) uses.set(id, [...(uses.get(id) ?? []), j]);
  }
  for (const [id, list] of uses)
    if (list.length > 1 && !list.every((j) => holds(plainName(j.name), counties.get(id)!)))
      for (const j of list) j.match = miss("named for another");
  const out: LibraryBundle["governments"] = {};
  rows.forEach((r, i) => {
    const id = joins[i]!.match.government_id;
    if (!id) return;
    (out[id] ??= []).push([
      r.name,
      r.start,
      r.end,
      r.outlets,
      r.visits_estimated ? 1 : 0,
      LIBRARY_NUMBERS.map(([n]) => r.numbers[n]),
    ]);
  });
  return {
    governments: Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1))),
    joins,
  };
}

export interface LibraryFacts {
  names: string[];
  start: string;
  end: string;
  outlets: Outlets;
  visitsEstimated: boolean;
  numbers: Record<LibraryNumber, LibraryAnswer>;
}

/** A government's libraries added up. One missing part makes the total missing. */
export function libraryFacts(file: LibraryBundle, governmentId: string): LibraryFacts | null {
  const list = file.governments[governmentId];
  if (!list?.length) return null;
  const total = (at: number): LibraryAnswer => {
    const parts = list.map((l) => l[5][at]!);
    return (
      parts.find((p) => typeof p !== "number") ?? (parts as number[]).reduce((a, b) => a + b, 0)
    );
  };
  const outlets = (at: 0 | 1 | 2): number => list.reduce((n, l) => n + (l[3]?.[at] ?? 0), 0);
  const days = (at: 1 | 2): string[] =>
    list
      .map((l) => l[at])
      .filter(Boolean)
      .sort();
  return {
    names: list.map((l) => l[0]),
    start: days(1)[0] ?? "",
    end: days(2).at(-1) ?? "",
    outlets: list.every((l) => l[3]) ? [outlets(0), outlets(1), outlets(2)] : null,
    visitsEstimated: list.some((l) => l[4] === 1),
    numbers: Object.fromEntries(
      LIBRARY_NUMBERS.map(([id], i) => [id, total(i)]),
    ) as LibraryFacts["numbers"],
  };
}
