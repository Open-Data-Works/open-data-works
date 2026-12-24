/**
 * Property tax by government, from each state's own file (docs/research/new-data-by-place). A file
 * shipped with the api (`workers/api/src/data/property-tax.json`, built by
 * scripts/load-state-files.mjs), so no D1 table. Every state measures value its own way: a rate is
 * only ever shown beside the same government's earlier rates, never beside another place's.
 * @module
 */
import {
  cellNumber,
  cellText,
  joinStateFile,
  partsAddUp,
  stateFilePlaceKey,
  tableAt,
  type SheetValues,
  type StateFileKind,
  type StateFileMatcher,
  type StateFilePlace,
  type StateFileProvenance,
  type SourceTerms,
  type StateFileUnmatched,
} from "./state-file-match.js";

export const PROPERTY_TAX_SOURCE = "state_property_tax";
/** Every row and column of those files, readable (state-file-rows.ts). In R2 only. */
export const PROPERTY_TAX_ROWS_SOURCE = "state_property_tax_rows";
export const PROPERTY_TAX_MAX_BYTES = 50 * 1024 * 1024;

export interface TaxState {
  publisher: string;
  /** Where the card links. */
  page_url: string;
  /** Where the publisher asks for links to its home page only: the table by name, and its address as plain text. */
  table?: { name: string; address: string };
  terms: SourceTerms;
  /** Null: the file has dollars and no rate. `decimals`: the most the page shows. */
  rate: { per: number; of: string; decimals: number } | null;
  /** What a year of the file is, as the page says it. */
  year: "tax_year" | "fiscal_year";
  /** What a reader must know about this state's figures. */
  notes: readonly string[];
  /** Said only for a township (a town in New York). */
  town_note?: string;
  /** What else is on a tax bill, where the usual sentence (numbers.ts) is wrong. */
  bill?: string;
  /** The same for one government, by Census id. */
  bills?: Readonly<Record<string, string>>;
}

/**
 * The states we may show. Wisconsin (noncommercial use only) and New Jersey (terms unread) are left
 * out on purpose: chief's ruling, 2026-12-23.
 */
export const TAX_STATES = {
  NY: {
    publisher: "New York State Comptroller",
    page_url: "https://www.osc.ny.gov/",
    table: {
      name: "Real Property Tax Levies, Taxable Full Value and Full Value Tax Rates",
      address:
        "https://www.osc.ny.gov/local-government/data/real-property-tax-levies-taxable-full-value-and-full-value-tax-rates",
    },
    terms: {
      page: "https://www.osc.ny.gov/online-services/privacy-and-links-policy",
      opened: "2026-12-24",
      says: 'No limit on reuse stated. On links: "If another website provides a link from that website to our site, it must link to our home page."',
    },
    rate: { per: 1000, of: "full value", decimals: 2 },
    year: "tax_year",
    notes: [
      "The Comptroller works out the rate from the total tax and the full value of property.",
    ],
    town_note:
      "The total includes the town's fire protection and other town districts, but not separate fire districts. People in a village also pay the village's tax.",
    bills: {
      // New York City. The Comptroller's own note above the city table, every year.
      "194805": "This total includes the tax for the city's schools.",
    },
  },
  TX: {
    publisher: "Texas Comptroller",
    page_url: "https://comptroller.texas.gov/taxes/property-tax/rates/",
    terms: {
      page: "https://comptroller.texas.gov/about/policies/privacy.php",
      opened: "2026-12-24",
      says: '"Information on CPA\'s sites is public domain and may be copied and used as permitted by law, with the exception of pictures, official symbols, and registered service marked names and logos."',
    },
    rate: { per: 100, of: "taxable value", decimals: 4 },
    year: "tax_year",
    notes: [
      "The Comptroller marks these as working figures, so they may still change.",
      "The Comptroller works out the total from the rate and the taxable value.",
      "We leave out a county's year when the file counts one part of its rate twice.",
    ],
  },
  IA: {
    publisher: "Iowa Department of Management",
    page_url: "https://catalog.data.gov/dataset/city-property-tax-levy-rates-by-fiscal-year",
    terms: {
      page: "https://idh-be.iowa.gov/api/v1/datasets/1094",
      opened: "2026-12-24",
      says: "The dataset's own record says CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).",
    },
    rate: { per: 1000, of: "taxable value", decimals: 2 },
    year: "fiscal_year",
    notes: [
      "This is the city's total rate. Farm land in the city pays a separate rate.",
      "Iowa shares this file under the licence CC BY 4.0. We picked out the total rate and show two decimals.",
    ],
  },
  CT: {
    publisher: "Connecticut Office of Policy and Management",
    page_url: "https://data.ct.gov/d/emyx-j53e",
    terms: {
      page: "https://data.ct.gov/api/views/emyx-j53e.json",
      opened: "2026-12-24",
      says: "The dataset's own record says Public Domain.",
    },
    rate: { per: 1000, of: "assessed value", decimals: 3 },
    year: "fiscal_year",
    notes: [
      "This is the rate on land, buildings and business property. Cars can have a different rate.",
    ],
    bill: "In Connecticut a town's tax also pays for its schools, and there is no county tax. Some areas pay a district rate on top.",
  },
  MN: {
    publisher: "Minnesota Department of Revenue",
    page_url: "https://www.revenue.state.mn.us/certified-property-tax-levies",
    terms: {
      page: "https://www.revenue.state.mn.us/use-information",
      opened: "2026-12-24",
      says: "No limit on reuse stated. Property tax data is listed as public.",
    },
    rate: null,
    year: "tax_year",
    notes: [
      "The state's file gives dollars, not a rate.",
      "The newest year is the amount certified to the state. The year before is the final amount.",
    ],
  },
} as const satisfies Record<string, TaxState>;
export type TaxStateCode = keyof typeof TAX_STATES;
export const isTaxState = (s: string): s is TaxStateCode => Object.hasOwn(TAX_STATES, s);

// ── Reading each file ─────────────────────────────────────────────────────────────────────────

/** One place and year of a file. A null is missing in the file; a 0 is the file's own 0. */
export interface TaxRow extends StateFilePlace {
  year: number;
  /** Whole dollars. */
  levy: number | null;
  rate: number | null;
}

/** Six decimals: the most any file carries on purpose. */
const rateOf = (v: Parameters<typeof cellNumber>[0]): number | null => {
  const n = cellNumber(v);
  return n === null ? null : Number(n.toFixed(6));
};
const dollarsOf = (v: Parameters<typeof cellNumber>[0]): number | null => {
  const n = cellNumber(v);
  return n === null ? null : Math.round(n);
};

const NY_SHEETS: readonly { sheet: string; kind: StateFileKind; levy: string }[] = [
  { sheet: "County", kind: "COUNTY", levy: "Total County Tax Levy" },
  { sheet: "City", kind: "CITY", levy: "City Levy" },
  { sheet: "Town", kind: "TOWN", levy: "Total Tax Levy" },
  { sheet: "Village", kind: "VILLAGE", levy: "Village Levy" },
];
/** "Town of Green" to its kind and name. */
function nyName(text: string): { kind: StateFileKind; name: string } | null {
  const m = /^(county|city|town|village) of (.+)$/i.exec(text);
  if (!m) return null;
  // The file calls it "City of New York City", in a county of that name, as Census does.
  const name = m[2] === "New York City" ? "New York" : m[2]!;
  return { kind: m[1]!.toUpperCase() as StateFileKind, name };
}
const NY_RATE = "Full Value Tax Rate (Levy per $1,000 Full Value)";

/** New York State Comptroller, one workbook per calendar year. A late filer has blanks: left out.
 * A village can have a levy without a rate, when its full value is missing: the levy is kept. */
export function parseNyTax(sheets: ReadonlyMap<string, SheetValues>): TaxRow[] {
  return NY_SHEETS.flatMap(({ sheet, kind, levy }) => {
    const all = sheets.get(sheet);
    if (!all) throw new Error(`no sheet "${sheet}"`);
    const year = Number(
      /\bCY (20\d\d)\b/.exec(all.slice(0, 5).flat().map(cellText).join(" "))?.[1],
    );
    if (!year) throw new Error(`${sheet}: no calendar year above the table`);
    const t = tableAt(all, ["Municipal Code", levy, NY_RATE]);
    return t.rows.flatMap((r): TaxRow[] => {
      if (!/^\d{12}$/.test(cellText(r[t.at("Municipal Code")]))) return [];
      // The name is the column after the code, headed "Company Name" or "Entity Name" by year.
      const m = nyName(cellText(r[t.at("Municipal Code") + 1]));
      const [tax, rate] = [cellNumber(r[t.at(levy)]), rateOf(r[t.at(NY_RATE)])];
      if (!m || (rate === null && !tax)) return [];
      const { name } = m;
      const county = kind === "COUNTY" ? name : cellText(r[t.at("County")]);
      return [{ state: "NY", kind, name, county, year, levy: dollarsOf(tax), rate }];
    });
  });
}

/** Texas numbers its 254 counties in alphabetical order; `counties` is that order. */
function txCounty(unitId: string, counties: ReadonlyMap<number, string>): string | null {
  const m = /^(\d{3})-\d{3}-\d{2}/.exec(unitId);
  return m ? (counties.get(Number(m[1])) ?? null) : null;
}
const txYear = (rows: SheetValues, year: number): void => {
  const stated = /\b(20\d\d)\b/.exec(rows.slice(0, 3).flat().map(cellText).join(" "))?.[1];
  if (stated !== undefined && Number(stated) !== year)
    throw new Error(`the sheet says ${stated}, not ${year}`);
};

/**
 * A starred name with a rate and a levy of nothing: the unit has taxable property and no rate was
 * reported (Culberson County, 2025). Left out, never shown as $0. Older files also star rows with
 * real figures, so the star alone means nothing.
 */
const notReported = (name: string, rate: number, levy: number | null): boolean =>
  name.endsWith("*") && rate === 0 && !levy;

/**
 * Whether a county's row counts one part of its rate twice, so its total is far too high. The parts
 * are the general fund, road and bridge, and FMFC (farm-to-market and flood control). Three slips are
 * in the files: the general fund column holds the whole rate and the other parts are added again (Fort
 * Bend, 2024 and 2025), FMFC repeats the general fund (Van Zandt, 2025), or the general fund's
 * debt part repeats its operations part (Jeff Davis, 2025). Only when the total is also far above
 * the highest rate the county could set without a vote. Left out, never corrected.
 */
function countsTwice(cell: Cell, total: number): boolean {
  const voter = cell("VOTER-APPROVAL RATE", "VOTER-APPROVAL TAX RATE");
  const all = general(cell);
  const roads = cell("R&B TOTAL RATE", "ROAD & BRIDGE FUND TOTAL TAX RATE");
  const fmfc = cell("FMFC TOTAL RATE");
  const operations = cell("GF M&O TAX RATE", "GENERAL FUND M&O TAX RATE");
  const debt = cell("GF I&S TAX RATE", "GENERAL FUND I&S TAX RATE");
  const same = (a: number, b: number) => a > 0 && Math.abs(a - b) < 1e-6;
  return (
    voter > 0 &&
    total > 1.35 * voter &&
    (same(fmfc, all) || (fmfc > 0 && same(fmfc + roads, all)) || same(operations, debt))
  );
}

type Cell = (...names: string[]) => number;
const general = (cell: Cell): number => cell("GF TOTAL RATE", "GENERAL FUND TOTAL RATE");

const txCountyName = (text: string): string => text.replace(/ county$/i, "");
const txCityName = (text: string): string => text.replace(/^(?:city|town|village) of /i, "");

/** Texas Comptroller county workbook of one tax year. */
export function parseTxCountyTax(
  rows: SheetValues,
  year: number,
  /** Told each county left out because its row counts a part twice, for the build to list. */
  leftOut: (county: string) => void = () => undefined,
): TaxRow[] {
  txYear(rows, year);
  const t = tableAt(rows, ["COUNTY NAME", "TAXING UNIT ID", "TOTAL COUNTY TAX RATE"]);
  const levyAt = Math.max(t.at("CALCULATED LEVY"), t.at("LEVY"));
  if (levyAt < 0) throw new Error("no levy column");
  return t.rows.flatMap((r): TaxRow[] => {
    const name = txCountyName(cellText(r[t.at("COUNTY NAME")]));
    const rate = rateOf(r[t.at("TOTAL COUNTY TAX RATE")]);
    const levy = dollarsOf(r[levyAt]);
    // The star can sit in a neighboring column: "Culberson" in one, "Culberson *" in the next.
    const starred = r.map(cellText).find((v) => v.endsWith("*")) ?? name;
    if (!name || rate === null || notReported(starred, rate, levy)) return [];
    const cell = (...names: string[]) =>
      names.map((n) => cellNumber(r[t.at(n)])).find((n) => n !== null) ?? 0;
    if (general(cell) > 0)
      partsAddUp(
        `${name}, ${year}`,
        [
          general(cell),
          cell("R&B TOTAL RATE", "ROAD & BRIDGE FUND TOTAL TAX RATE"),
          cell("FMFC TOTAL RATE"),
        ],
        rate,
        1e-4,
      );
    if (countsTwice(cell, rate)) {
      leftOut(name);
      return [];
    }
    return [{ state: "TX", kind: "COUNTY", name, county: name, year, levy, rate }];
  });
}

/** County number to name, from the county workbook: the number starts every taxing unit id. */
export function txCountyNumbers(rows: SheetValues): Map<number, string> {
  const t = tableAt(rows, ["COUNTY NAME", "TAXING UNIT ID"]);
  const out = new Map<number, string>();
  for (const r of t.rows) {
    const n = /^(\d{3})-/.exec(cellText(r[t.at("TAXING UNIT ID")]))?.[1];
    const name = txCountyName(cellText(r[t.at("COUNTY NAME")]));
    if (n && name) out.set(Number(n), name);
  }
  return out;
}

/**
 * Texas Comptroller city workbook of one tax year, its SUMMARY sheet: one row per city with its
 * parts in every county added up. The id starts with the number of the city's home county.
 */
export function parseTxCityTax(
  rows: SheetValues,
  year: number,
  counties: ReadonlyMap<number, string>,
): TaxRow[] {
  txYear(rows, year);
  const t = tableAt(rows, [
    "TAXING UNIT ID",
    "TAXING UNIT NAME",
    "TOTAL TAX RATE",
    "CALCULATED LEVY",
  ]);
  return t.rows.flatMap((r): TaxRow[] => {
    const name = txCityName(cellText(r[t.at("TAXING UNIT NAME")]));
    const county = txCounty(cellText(r[t.at("TAXING UNIT ID")]), counties);
    const rate = rateOf(r[t.at("TOTAL TAX RATE")]);
    const levy = dollarsOf(r[t.at("CALCULATED LEVY")]);
    if (!name || county === null || rate === null || notReported(name, rate, levy)) return [];
    const part = (...names: string[]) =>
      names.map((n) => cellNumber(r[t.at(n)])).find((n) => n !== null) ?? null;
    const [operations, debt] = [
      part("M & O RATE", "M&O RATE", "M&O TAX RATE"),
      part("I & S RATE", "I&S RATE", "I&S TAX RATE"),
    ];
    partsAddUp(`${name}, ${year}`, [operations, debt], rate, 1e-4);
    return [{ state: "TX", kind: "MUNICIPAL", name, county, year, levy, rate }];
  });
}

/** Iowa city levy rates, every fiscal year in one CSV: the "Total City Levy" line. */
export function parseIaTax(rows: SheetValues): TaxRow[] {
  const t = tableAt(rows, ["fiscal_year", "city_name", "levy_category", "levy_rate"]);
  return t.rows.flatMap((r): TaxRow[] => {
    if (cellText(r[t.at("levy_category")]) !== "Total City Levy") return [];
    const [year, rate] = [cellNumber(r[t.at("fiscal_year")]), rateOf(r[t.at("levy_rate")])];
    if (year === null || rate === null) return [];
    const name = cellText(r[t.at("city_name")]);
    return [{ state: "IA", kind: "MUNICIPAL", name, county: null, year, levy: null, rate }];
  });
}

/** The town of a row; empty for a district, which carries its town's name before a dash. */
const ctName = (text: string): string => (/ - /.test(text) ? "" : text.replace(/, town of$/i, ""));

/**
 * Connecticut mill rates, every fiscal year in one CSV. Districts sit beside the towns under names
 * such as "Greenwich - Belle Haven Tax District" or "Enfield Fire District #1". A row is the town's
 * only when its name is exactly a town's, which the matcher decides, or "Groton, Town of" (2016 to
 * 2020). Early years give one rate for all property.
 */
export function parseCtTax(rows: SheetValues): TaxRow[] {
  const t = tableAt(rows, ["fiscal_year", "municipality", "mill_rate", "mill_rate_real_personal"]);
  return t.rows.flatMap((r): TaxRow[] => {
    const name = ctName(cellText(r[t.at("municipality")]));
    const year = cellNumber(r[t.at("fiscal_year")]);
    const rate = rateOf(r[t.at("mill_rate_real_personal")]) ?? rateOf(r[t.at("mill_rate")]);
    // Below 1 a rate was written as a share: Stamford's 0.026 of 2021, between years of 26.
    if (!name || year === null || rate === null || rate < 1) return [];
    return [{ state: "CT", kind: "TOWN", name, county: null, year, levy: null, rate }];
  });
}

const MN_SHEETS: readonly { sheet: string; kind: StateFileKind; name: string }[] = [
  { sheet: "CountySum", kind: "COUNTY", name: "COUNTY NAME" },
  { sheet: "CitySum", kind: "CITY", name: "CITY NAME" },
  { sheet: "TownSum", kind: "TOWNSHIP", name: "TOWNSHIP NAME" },
];

/** The place of a row; null for a total or an area with no government. */
const mnName = (kind: StateFileKind, raw: string): string | null =>
  !raw || /^unorg|\(unorg\)|^totals?$/i.test(raw)
    ? null
    : kind === "TOWNSHIP"
      ? raw.replace(/[ ,]+(?:town(?:ship)?|twn)(?: of)?$/i, "")
      : raw;

/** Minnesota certified levies: this payable year and the one before, in one workbook. */
export function parseMnTax(sheets: ReadonlyMap<string, SheetValues>): TaxRow[] {
  return MN_SHEETS.flatMap(({ sheet, kind, name: nameColumn }) => {
    const all = sheets.get(sheet);
    if (!all) throw new Error(`no sheet "${sheet}"`);
    const t = tableAt(all, [nameColumn]);
    // "Pay 2025" and "Pay 2026" stand two rows above "Levy", in the levy's own column.
    const years = all
      .slice(0, 12)
      .flatMap((r) =>
        Array.from(r ?? [], (v, at) => ({
          at,
          year: Number(/^Pay (20\d\d)$/.exec(cellText(v))?.[1]),
        })),
      )
      .filter((x) => x.year);
    if (years.length !== 2) throw new Error(`${sheet}: ${years.length} payable years, not 2`);
    return t.rows.flatMap((r): TaxRow[] => {
      const raw = cellText(r[t.at(nameColumn)]);
      const name = mnName(kind, raw);
      if (name === null) return [];
      const county = kind === "COUNTY" ? name : cellText(r[t.at("COUNTY")]);
      return years.flatMap(({ at, year }): TaxRow[] => {
        const levy = dollarsOf(r[at]);
        return levy === null ? [] : [{ state: "MN", kind, name, county, year, levy, rate: null }];
      });
    });
  });
}

// ── Every row, for the file that keeps every column (state-file-rows.ts) ───────────────────────

/** The header row of each table in these files, by a column only it has. */
const TAX_HEADERS: ReadonlySet<string> = new Set([
  "municipal code",
  "muni code",
  "taxing unit id",
  "fiscal_year",
  "county name",
  "city name",
  "township name",
  "school district name",
  "special taxing district name",
]);
export const isTaxHeader = (names: readonly string[]): boolean =>
  names.some((n) => TAX_HEADERS.has(n.toLowerCase()));
/** Minnesota writes a levy's year and kind in the two rows above its header. */
export const taxHeaderStack = (state: TaxStateCode): number => (state === "MN" ? 2 : 0);

/**
 * The government a row is about, in any table of the file: also Iowa's farm land lines and Texas's
 * parts of a city. Null for a total, a school or a special district. `counties` is Texas's numbering.
 */
export function taxRowPlace(
  state: TaxStateCode,
  sheet: string,
  get: (column: string) => string,
  counties: ReadonlyMap<number, string>,
): StateFilePlace | null {
  if (state === "NY") {
    const m = nyName(get("Company Name") || get("Entity Name"));
    return (
      m && {
        state,
        ...m,
        county: m.kind === "COUNTY" ? m.name : get("County") || get("County Desc"),
      }
    );
  }
  if (state === "TX") {
    const city = txCityName(get("TAXING UNIT NAME"));
    const county = city
      ? txCounty(get("TAXING UNIT ID"), counties)
      : txCountyName(get("COUNTY NAME"));
    if (!county) return null;
    return city
      ? { state, kind: "MUNICIPAL", name: city, county }
      : { state, kind: "COUNTY", name: county, county };
  }
  if (state === "MN") {
    const s = MN_SHEETS.find((x) => x.sheet === sheet);
    const name = s ? mnName(s.kind, get(s.name)) : null;
    if (!s || name === null) return null;
    return { state, kind: s.kind, name, county: s.kind === "COUNTY" ? name : get("COUNTY") };
  }
  const name = state === "IA" ? get("city_name") : ctName(get("municipality"));
  return name ? { state, kind: state === "IA" ? "MUNICIPAL" : "TOWN", name, county: null } : null;
}

// ── The bundle ────────────────────────────────────────────────────────────────────────────────

/** [year, total tax in whole dollars, rate]; newest first. */
export type TaxPoint = [year: number, levy: number | null, rate: number | null];

export interface PropertyTaxBundle {
  source: typeof PROPERTY_TAX_SOURCE;
  /** The files behind each state we hold. */
  files: Partial<Record<TaxStateCode, StateFileProvenance[]>>;
  /** The newest year each state's files hold for anyone. */
  latest: Partial<Record<TaxStateCode, number>>;
  /** Government id to its state and years. */
  governments: Record<string, [state: TaxStateCode, ...points: TaxPoint[]]>;
}

export interface StateFileReport {
  places: number;
  matched: number;
  unmatched: Partial<Record<StateFileUnmatched, StateFilePlace[]>>;
}

/** One state's rows to the bundle's entries. A year stated twice with different figures is an error. */
export function taxEntries(
  state: TaxStateCode,
  rows: readonly TaxRow[],
  matcher: StateFileMatcher,
): { governments: PropertyTaxBundle["governments"]; report: StateFileReport } {
  const joins = joinStateFile(matcher, rows);
  const points = new Map<string, Map<number, TaxPoint>>();
  const report: StateFileReport = { places: joins.size, matched: 0, unmatched: {} };
  const told = new Set<string>();
  for (const r of rows) {
    const key = stateFilePlaceKey(r);
    const m = joins.get(key)!;
    if ("reason" in m) {
      if (!told.has(key)) (report.unmatched[m.reason] ??= []).push(placeOf(r));
      told.add(key);
      continue;
    }
    const mine = points.get(m.id) ?? new Map<number, TaxPoint>();
    points.set(m.id, mine);
    const [had, now]: [TaxPoint | undefined, TaxPoint] = [
      mine.get(r.year),
      [r.year, r.levy, r.rate],
    ];
    if (had && had.join() !== now.join())
      throw new Error(`${state} ${r.name} ${r.year}: two different rows`);
    mine.set(r.year, now);
  }
  report.matched = points.size;
  const governments: PropertyTaxBundle["governments"] = {};
  for (const [id, mine] of [...points].sort(([a], [b]) => a.localeCompare(b)))
    governments[id] = [state, ...[...mine.values()].sort((a, b) => b[0] - a[0])];
  return { governments, report };
}

export const placeOf = ({ state, kind, name, county }: StateFilePlace): StateFilePlace => ({
  state,
  kind,
  name,
  county,
});

/** How many times the year before is "very different": dollars grow with property values, rates less. */
const JUMP = { 1: 2, 2: 1.4 } as const;
/**
 * Whether a year is very different from the year before (more than twice the dollars or 1.4 times
 * the rate, or as much less), or goes to or from zero: a real change or a slip in the file. Nothing here can tell which, so the card says so and shows
 * both.
 */
export function taxJumped(now: TaxPoint, before: TaxPoint | null | undefined): boolean {
  if (before?.[0] !== now[0] - 1) return false;
  return ([1, 2] as const).some((i) => {
    const [a, b] = [now[i], before[i]];
    return a !== null && b !== null && a !== b && (a > JUMP[i] * b || a < b / JUMP[i]);
  });
}

export interface TaxFacts {
  state: TaxStateCode;
  newest: TaxPoint;
  /** The year just before the newest, only when the file has it. */
  before: TaxPoint | null;
  /** Every earlier year, newest first. */
  earlier: TaxPoint[];
  /** The newest year the state's files hold for anyone, when this place has none for it. */
  missing_year: number | null;
  /** Years very different from the one before (`taxJumped`), newest first. */
  jumps: number[];
}

export function taxFacts(bundle: PropertyTaxBundle, id: string): TaxFacts | null {
  const g = bundle.governments[id];
  if (!g) return null;
  const [state, newest, ...earlier] = g;
  if (!newest) return null;
  const before = earlier[0]?.[0] === newest[0] - 1 ? earlier[0] : null;
  const latest = bundle.latest[state] ?? newest[0];
  const missing_year = latest > newest[0] ? latest : null;
  const all = [newest, ...earlier];
  const jumps = all.filter((p, i) => taxJumped(p, all[i + 1])).map((p) => p[0]);
  return { state, newest, before, earlier, missing_year, jumps };
}
