/**
 * Which government a state's own finance file means (property-tax.ts, pensions.ts). These files name
 * places in their own words, sometimes with a county.
 *
 * Two rules, both learned from wrong joins (docs/research/new-data-by-place, "Traps found"):
 *   1. When the file gives a county, the government must be in it. A name that is the only one of
 *      its kind in our list can still be another place: "Clarksville" in Gregg County, Texas, is
 *      Clarksville City, not Clarksville. A city may reach into several counties; Census's
 *      place-by-county list says which. A township never does.
 *   2. Two places of one year that land on the same government are both refused (`joinStateFile`).
 * The answer is one government or a reason, never a best guess. This is same-name-guard.ts's rule
 * (the same word first, then the one that fits) for files whose county is missing or another one a
 * city reaches into, which that guard cannot look up.
 * @module
 */
import { nameTokens, parseGovernmentName, type GovernmentKind } from "./epa-water.js";

export interface StateFileGovernment {
  id: string;
  /** Census unit name, such as TOWN OF SOUTHAMPTON. */
  name: string;
  gov_type: string;
  fips_state: string;
  fips_county: string;
  fips_place: string;
  /** Census's county area name, without "County". */
  county_name: string;
}

/** What the file says a place is. MUNICIPAL: a city, town, village or borough, not said which. */
export type StateFileKind =
  | "COUNTY"
  | "CITY"
  | "TOWN"
  | "TOWNSHIP"
  | "VILLAGE"
  | "BOROUGH"
  | "MUNICIPAL";

export interface StateFilePlace {
  state: string;
  kind: StateFileKind;
  name: string;
  /** Null when the file gives none. */
  county: string | null;
}

export const STATE_FILE_UNMATCHED = {
  none: "no government of that name and kind in the state",
  other_county: "the only one of that name is not in the file's county",
  unclear: "more than one government fits",
  two_places: "two places of the file fit the same government",
} as const;
export type StateFileUnmatched = keyof typeof STATE_FILE_UNMATCHED;
export type StateFileMatch = { id: string } | { reason: StateFileUnmatched };

/** The states whose files we read. Census's list is keyed by FIPS: its postal column has a wrong row. */
export const STATE_FILE_FIPS: Readonly<Record<string, string>> = {
  CA: "06",
  CT: "09",
  IA: "19",
  MN: "27",
  NY: "36",
  PA: "42",
  TX: "48",
};

/** "Mc Gregor", "MCGREGOR" and "St. Clair", "SAINT CLAIR" read the same. */
const squash = (s: string): string => nameTokens(s).join("");
const countyKey = (s: string): string => squash(s.replace(/\s+(county|parish)\s*$/i, ""));

const TYPES: Readonly<Record<StateFileKind, readonly string[]>> = {
  COUNTY: ["county"],
  CITY: ["municipal"],
  VILLAGE: ["municipal"],
  BOROUGH: ["municipal"],
  MUNICIPAL: ["municipal"],
  TOWNSHIP: ["township"],
  // A town is a township to Census in New York and New England and a municipality elsewhere.
  TOWN: ["municipal", "township"],
};

/**
 * Whether Census's word for a government can be the file's word for the same one. Connecticut's file
 * calls every town a town, also the ones that became a city or a borough. Anywhere else another word
 * is another government, or one that changed: the file's Town of Tuxedo is not Census's Village.
 */
function wordFits(place: StateFilePlace, census: GovernmentKind): boolean {
  if (place.kind === "MUNICIPAL" || place.kind === "COUNTY" || place.kind === census) return true;
  if (place.kind === "TOWN") return census === "TOWNSHIP" || place.state === "CT";
  if (place.kind === "TOWNSHIP") return census === "TOWN";
  return census === "OTHER"; // "Municipality of": three places Pennsylvania's file calls boroughs
}

/**
 * Stops a build when a row's parts do not add up to the total the state gives beside them: the
 * columns moved, or the row is wrong. Nothing is checked when a part or the total is missing.
 */
export function partsAddUp(
  row: string,
  parts: readonly (number | null)[],
  total: number | null,
  tolerance: number,
): void {
  if (total === null || parts.includes(null)) return;
  const sum = parts.reduce<number>((n, p) => n + (p ?? 0), 0);
  if (Math.abs(sum - total) > tolerance)
    throw new Error(`${row}: the parts add up to ${sum}, the file says ${total}`);
}

export class StateFileMatcher {
  private readonly byName = new Map<string, { gov: StateFileGovernment; kind: GovernmentKind }[]>();

  /** `placeCounties`: state + county + place FIPS of each city in each county it reaches into. */
  constructor(
    govs: readonly StateFileGovernment[],
    private readonly placeCounties: ReadonlySet<string>,
  ) {
    const countyFips = new Map<string, string>();
    for (const g of govs)
      if (g.gov_type === "county")
        countyFips.set(`${g.fips_state}|${countyKey(g.county_name)}`, g.fips_county);
    this.countyFips = countyFips;
    for (const gov of govs) {
      const { kind, base } = parseGovernmentName(gov.name);
      const key = `${gov.fips_state}|${base.replaceAll(" ", "")}`;
      const list = this.byName.get(key);
      if (list) list.push({ gov, kind });
      else this.byName.set(key, [{ gov, kind }]);
    }
  }
  private readonly countyFips: ReadonlyMap<string, string>;

  private inCounty(gov: StateFileGovernment, county: string): boolean {
    if (countyKey(gov.county_name) === countyKey(county)) return true;
    if (gov.gov_type !== "municipal") return false;
    const fips = this.countyFips.get(`${gov.fips_state}|${countyKey(county)}`);
    return (
      fips !== undefined && this.placeCounties.has(`${gov.fips_state}${fips}${gov.fips_place}`)
    );
  }

  private named(place: StateFilePlace, name: string) {
    const key = `${STATE_FILE_FIPS[place.state] ?? ""}|${name}`;
    return (this.byName.get(key) ?? []).filter(
      (e) => TYPES[place.kind].includes(e.gov.gov_type) && wordFits(place, e.kind),
    );
  }

  match(place: StateFilePlace): StateFileMatch {
    const name = squash(place.name);
    let all = this.named(place, name);
    // "City" can be part of a name or the kind of place, and the two lists disagree: the file's
    // Redwood City is Census's CITY OF REDWOOD, and the file's "OIL CITY" is CITY OF OIL CITY. Only
    // tried when the name as written is nobody's, and only for the very same word.
    // Texas and Iowa name no kind, and their "Colorado" is Census's CITY OF COLORADO CITY.
    if (!all.length)
      all = this.named(place, name + (place.kind === "MUNICIPAL" ? "CITY" : place.kind));
    if (!all.length) {
      const m = /^(.+)(CITY|VILLAGE)$/.exec(name);
      if (m) all = this.named(place, m[1]!).filter((e) => e.kind === m[2]);
    }
    if (!all.length) return { reason: "none" };
    const { county } = place;
    const here = county === null ? all : all.filter((e) => this.inCounty(e.gov, county));
    if (!here.length) return { reason: "other_county" };
    // The very same word first: "Town of Groton" is the town, not the City of Groton inside it.
    const same = here.filter((e) => e.kind === place.kind);
    const found = same.length ? same : here;
    return found.length === 1 ? { id: found[0]!.gov.id } : { reason: "unclear" };
  }
}

/**
 * Matches a state's places and refuses every place that shares its government with another in the
 * same year. One government under two spellings in different years is one government.
 */
export function joinStateFile(
  matcher: StateFileMatcher,
  rows: readonly (StateFilePlace & { year: number })[],
): Map<string, StateFileMatch> {
  const out = new Map<string, StateFileMatch>();
  const holders = new Map<string, Set<string>>();
  for (const r of rows) {
    const key = stateFilePlaceKey(r);
    const m = out.get(key) ?? matcher.match(r);
    out.set(key, m);
    if (!("id" in m)) continue;
    const slot = `${m.id}|${r.year}`;
    holders.set(slot, (holders.get(slot) ?? new Set()).add(key));
  }
  for (const keys of holders.values())
    if (keys.size > 1) for (const k of keys) out.set(k, { reason: "two_places" });
  return out;
}

/** One place of a file, however it is written from year to year ("Boro", "Borough"). */
export const stateFilePlaceKey = (p: StateFilePlace): string =>
  [p.state, p.kind, squash(p.name), p.county === null ? "" : countyKey(p.county)].join("|");

/**
 * What a publisher says about reuse. Required for every state, and read before its first download, so
 * "nothing stated" always means that somebody looked (Indiana's terms were first reported unread).
 */
export interface SourceTerms {
  /** The page that was opened. */
  page: string;
  /** The day it was opened, YYYY-MM-DD. */
  opened: string;
  /** Its words on reuse, or that it states none. */
  says: string;
}

/** One downloaded file a bundle was built from. */
export interface StateFileProvenance {
  filename: string;
  source_url: string;
  fetched_at: string;
  sha256: string;
}

/** The day the newest of a state's files was downloaded. */
export const fetchedDay = (files: readonly StateFileProvenance[]): string | null =>
  files
    .map((f) => f.fetched_at.slice(0, 10))
    .sort()
    .at(-1) ?? null;

/** Whether a download is the kind of file its name says, not a web page sent in its place. */
export function looksLikeStateFile(filename: string, body: Uint8Array): boolean {
  const start = new TextDecoder().decode(body.subarray(0, 200)).trimStart();
  return /\.(xlsx|zip)$/.test(filename)
    ? start.startsWith("PK")
    : start !== "" && !/^([<{]|PK)/.test(start);
}

/** Cells of one worksheet as plain values, and a finder for the header row. */
export type SheetValues = (string | number | null)[][];
export const cellText = (v: string | number | null | undefined): string =>
  v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim();
export function cellNumber(v: string | number | null | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = cellText(v).replace(/[$,]/g, "");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

/**
 * The columns of a table by name. Throws when the header row or one of the columns is not there, so
 * a changed file stops the build instead of filling a page with the wrong column.
 */
export function tableAt(
  rows: SheetValues,
  columns: readonly string[],
): { rows: SheetValues; at: (name: string) => number } {
  const fold = (v: string | number | null | undefined) => cellText(v).toLowerCase();
  const head = rows.findIndex((r) =>
    columns.every((c) => (r ?? []).some((v) => fold(v) === c.toLowerCase())),
  );
  if (head < 0) throw new Error(`no header row with the columns ${columns.join(", ")}`);
  const names = Array.from(rows[head]!, fold);
  return {
    rows: rows.slice(head + 1).filter((r) => r !== undefined),
    at: (name) => names.indexOf(name.toLowerCase()),
  };
}
