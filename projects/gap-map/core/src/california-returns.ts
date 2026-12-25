/**
 * What California's city and county pension plans earned and what running them cost, from the State
 * Controller's files (scripts/load-california-returns.mjs, docs/research/california-pension-returns).
 * On the "Pension investments" card, under its own headings: the Census survey's figures for the same
 * plans stay beside it, and nothing is merged.
 *
 * Rules: a figure is shown as filed, with the kind of return the plan gave; a blank is "Not reported",
 * never 0; whose a plan is, is read from the list below and never guessed from its name.
 * @module
 */
import {
  cellNumber,
  cellText,
  tableAt,
  type SheetValues,
  type SourceTerms,
  type StateFileProvenance,
} from "./state-file-match.js";

const PAGE = "https://bythenumbers.sco.ca.gov/d";
export const CALIFORNIA_RETURNS = {
  publisher: "California State Controller",
  /** Returns from 2017 on, and before. */
  page_url: `${PAGE}/kkkd-2prb`,
  older_page_url: `${PAGE}/22d8-yd9n`,
  investment_costs_url: `${PAGE}/w4mn-kbdb`,
  administration_url: `${PAGE}/tghp-v9pz`,
  terms: {
    page: "https://bythenumbers.sco.ca.gov/api/views/kkkd-2prb.json",
    opened: "2026-12-25",
    says: "The dataset's own record says Public Domain.",
  } satisfies SourceTerms,
} as const;
/** The first year of the newer returns file. */
export const CALIFORNIA_RETURNS_NEWER = 2017;

/** Every system the state marks "City" or "County", as each file spells it: the government it belongs to, and a body's plan. */
const SYSTEMS: Readonly<Record<string, readonly [government: string, body?: "body"]>> = {
  "Alameda County Employees' Retirement Association": ["COUNTY OF ALAMEDA"],
  "City of Adelanto Employee Retirement Plan (terminated 2003)": ["CITY OF ADELANTO"],
  "City of Adelanto Employee Retirement Plan": ["CITY OF ADELANTO"],
  "City of Alameda Police and Fire Pension 1079 and 1082": ["CITY OF ALAMEDA"],
  "City of Albany Police and Fire Relief Pension Fund": ["CITY OF ALBANY"],
  "City of Bakersfield Firemen's Disability and Retirement System": ["CITY OF BAKERSFIELD"],
  "City of Berkeley Safety Members' Pension Fund": ["CITY OF BERKELEY"],
  "City of Citrus Heights 401(a) Money Purchase Plan": ["CITY OF CITRUS HEIGHTS"],
  "City of Concord Retirement System": ["CITY OF CONCORD"],
  "City of Delano Employee Pension Plan": ["CITY OF DELANO"],
  "City of East Palo Alto Retirement Plan (terminated 2011)": ["CITY OF EAST PALO ALTO"],
  "City of East Palo Alto Retirement Plan": ["CITY OF EAST PALO ALTO"],
  "City of El Cerrito Employees' Pension Trust Fund": ["CITY OF EL CERRITO"],
  "City of Emeryville Pension Plan": ["CITY OF EMERYVILLE"],
  "City of Eureka Fire and Police Retirement System": ["CITY OF EUREKA"],
  "City of Fresno Employees' Retirement System": ["CITY OF FRESNO"],
  "City of Fresno Fire and Police Retirement System": ["CITY OF FRESNO"],
  "City of Irvine Defined Contribution Pension Plan": ["CITY OF IRVINE"],
  "City of Irvine Safety Defined Benefit Pension Plan": ["CITY OF IRVINE"],
  "City of Kerman Employees' Retirement Trust (terminated 2006)": ["CITY OF KERMAN"],
  "City of Kerman Employees' Retirement Trust": ["CITY OF KERMAN"],
  "City of Los Angeles Fire and Police Pension System": ["CITY OF LOS ANGELES"],
  "City of Los Angeles Water and Power Employees' Retirement Plan": ["CITY OF LOS ANGELES", "body"],
  "City of Manhattan Beach Single Highest Year Retirement Plan": ["CITY OF MANHATTAN BEACH"],
  "City of Manhattan Beach Supplemental Retirement Plan": ["CITY OF MANHATTAN BEACH"],
  "City of Mill Valley Retirement System": ["CITY OF MILL VALLEY"],
  "City of Oakland Fire and Police Retirement System": ["CITY OF OAKLAND"],
  "City of Oakland Municipal Employees' Retirement System": ["CITY OF OAKLAND"],
  "City of Pasadena Fire and Police Retirement System": ["CITY OF PASADENA"],
  "City of Piedmont Police and Fire Pension Plan": ["CITY OF PIEDMONT"],
  "City of Pittsburg Miscellaneous Employees' Retirement System 1962": ["CITY OF PITTSBURG"],
  "City of Richmond Garfield Pension Plan": ["CITY OF RICHMOND"],
  "City of Richmond General Pension Plan": ["CITY OF RICHMOND"],
  "City of Richmond Police and Firemen's Pension Plan": ["CITY OF RICHMOND"],
  "City of Ripon Money Purchase Thrift Pension Plan": ["CITY OF RIPON"],
  "City of Sacramento City Employees' Retirement System": ["CITY OF SACRAMENTO"],
  "City of San Clemente Restated Employees' Retirement Plan": ["CITY OF SAN CLEMENTE"],
  "City of San Jose Federated City Employees' Retirement System": ["CITY OF SAN JOSE"],
  "City of San Jose Police and Fire Retirement Plan": ["CITY OF SAN JOSE"],
  "City of Santa Barbara Police and Fire Pension Fund": ["CITY OF SANTA BARBARA"],
  "Contra Costa County Employees' Retirement Association": ["COUNTY OF CONTRA COSTA"],
  "County of Riverside 401(a) Retirement Plan for Part - Time and Temporary Help Employees": [
    "COUNTY OF RIVERSIDE",
  ],
  "Fresno County Employees' Retirement Association": ["COUNTY OF FRESNO"],
  "Imperial County Employees' Retirement System": ["COUNTY OF IMPERIAL"],
  "Kern County Employees' Retirement Association": ["COUNTY OF KERN"],
  "Los Angeles City Employees' Retirement System": ["CITY OF LOS ANGELES"],
  "Los Angeles County Employees' Retirement Association": ["COUNTY OF LOS ANGELES"],
  "Marin County Employees' Retirement Association": ["COUNTY OF MARIN"],
  "Mendocino County Employees' Retirement Association": ["COUNTY OF MENDOCINO"],
  "Merced County Employees' Retirement Association": ["COUNTY OF MERCED"],
  "Orange County Employees' Retirement System": ["COUNTY OF ORANGE"],
  "Sacramento County Employees' Retirement System": ["COUNTY OF SACRAMENTO"],
  "San Bernardino County Employees' Retirement Association": ["COUNTY OF SAN BERNARDINO"],
  "San Diego City Employees' Retirement System": ["CITY OF SAN DIEGO"],
  "San Diego County Employees' Retirement Association": ["COUNTY OF SAN DIEGO"],
  "San Diego Supplemental Pension Savings Plan": ["CITY OF SAN DIEGO"],
  "San Francisco City and County Employees' Retirement System": [
    "CITY AND COUNTY OF SAN FRANCISCO",
  ],
  "San Joaquin County Employees' Retirement Association": ["COUNTY OF SAN JOAQUIN"],
  "San Luis Obispo County Pension Trust": ["COUNTY OF SAN LUIS OBISPO"],
  "San Mateo County Employees' Retirement Association": ["COUNTY OF SAN MATEO"],
  "Santa Barbara County Employees' Retirement System": ["COUNTY OF SANTA BARBARA"],
  "Sonoma County Employees' Retirement Association": ["COUNTY OF SONOMA"],
  "Stanislaus County Employees' Retirement Association": ["COUNTY OF STANISLAUS"],
  "Tulare County Employees' Retirement Association": ["COUNTY OF TULARE"],
  "Ventura County Employees' Retirement Association": ["COUNTY OF VENTURA"],
};
/** The government a system belongs to, by its name in our list; null for a district's or the state's. */
export const californiaOwner = (system: string): { name: string; body: boolean } | null => {
  const s = Object.hasOwn(SYSTEMS, system) ? SYSTEMS[system]! : null;
  return s && { name: s[0], body: s[1] === "body" };
};

// ── Reading the files ─────────────────────────────────────────────────────────────────────────

/**
 * Budget year by the year it ends in; returns in percent, over 1, 3 and 5 years: first the
 * time-weighted ones, then the dollar-weighted; the year's return after investment costs
 * (money-weighted); then dollars: investment costs, administration costs.
 */
export type CaliforniaYear = [
  year: number,
  time_1: number | null,
  time_3: number | null,
  time_5: number | null,
  dollar_1: number | null,
  dollar_3: number | null,
  dollar_5: number | null,
  net_1: number | null,
  investment_costs: number | null,
  administration: number | null,
];
export interface CaliforniaPlan {
  name: string;
  /** 1: the plan of a body such as a utility, not of the government's general workers. */
  other: 0 | 1;
  /** Newest first. */
  years: CaliforniaYear[];
  /** The years with a return for which the state's files list no investment income: the return may be a filler. */
  no_income?: number[];
}
export interface CaliforniaReturnsBundle {
  source: string;
  files: StateFileProvenance[];
  latest: number;
  governments: Record<string, { plans: CaliforniaPlan[] }>;
}

const RATES = ["time_1", "time_3", "time_5", "dollar_1", "dollar_3", "dollar_5"] as const;
const PERIOD: Readonly<Record<string, string>> = { 1: "_1_year", 3: "_3_year", 5: "_5_year" };
const NET = "annual_money_weight_rate_of_return_net_of_investment_expense_";
type Figures = Map<string, Map<number, CaliforniaYear>>;

const yearOf = (figures: Figures, system: string, year: number): CaliforniaYear => {
  if (!figures.has(system)) figures.set(system, new Map());
  const years = figures.get(system)!;
  if (!years.has(year))
    years.set(year, [year, null, null, null, null, null, null, null, null, null]);
  return years.get(year)!;
};

/** Both returns files. The older one writes the year as 20152016, "NULL" for a blank and, beside real values, 0. */
function readReturns(figures: Figures, rows: SheetValues, older: boolean): void {
  const end = older ? "_rate_of_return" : "_rate";
  const names = RATES.map((r) => {
    const [kind, n] = r.split("_") as [string, string];
    return `${PERIOD[n]}_${kind}_weighted${end}`;
  });
  if (!older) names.push(NET);
  const t = tableAt(rows, ["entity_name", "fiscal_year", ...names]);
  const seen = new Set<string>();
  for (const r of t.rows) {
    const system = cellText(r[t.at("entity_name")]);
    const written = cellText(r[t.at("fiscal_year")]);
    if (!system) continue;
    const year = Number(written.slice(-4));
    const span = older ? `${year - 1}${year}` : String(year);
    if (written !== span) throw new Error(`${system}: ${written} is not a budget year`);
    if (seen.has(`${system}|${year}`)) throw new Error(`${system} is twice in ${year}`);
    seen.add(`${system}|${year}`);
    const line = yearOf(figures, system, year);
    names.forEach((n, i) => {
      const v = cellNumber(r[t.at(n)]);
      line[i + 1] = older && v === 0 ? null : v;
    });
  }
}

/** Costs: a row per system, year and line. 0 is a line left empty (715 of 2,858 administration lines). */
function readCosts(
  figures: Figures,
  rows: SheetValues,
  isCost: (line: string) => boolean,
  at: 8 | 9,
): void {
  const t = tableAt(rows, ["entity_name", "fiscal_year", "line_description", "value"]);
  // Money spent is negative under additions and positive under deductions.
  const sign = at === 8 ? -1 : 1;
  for (const r of t.rows) {
    if (!isCost(cellText(r[t.at("line_description")]))) continue;
    const value = cellNumber(r[t.at("value")]);
    const system = cellText(r[t.at("entity_name")]);
    const year = cellNumber(r[t.at("fiscal_year")]);
    if (!value || year === null) continue;
    const line = yearOf(figures, system, year);
    if (line[at] !== null) throw new Error(`${system} has this cost twice in ${year}`);
    // An amount with the other sign is not a cost (one: San Diego's savings plan, 2017).
    if (value * sign > 0) line[at] = Math.abs(value);
  }
}

export interface CaliforniaFiles {
  returns: SheetValues;
  older_returns: SheetValues;
  additions: SheetValues;
  deductions: SheetValues;
}
/**
 * Stops at a city's or county's plan that is not in the list: marked so by the state, or, in a file
 * without that mark, by its name when the files that have the mark do not know it.
 */
export function checkCaliforniaNames(tables: readonly SheetValues[]): void {
  const marked = new Set<string>();
  const unmarked = new Set<string>();
  for (const rows of tables) {
    const t = tableAt(rows, ["entity_name"]);
    const type = (rows[0] ?? []).map(cellText).indexOf("entity_type");
    for (const r of t.rows) {
      const system = cellText(r[t.at("entity_name")]);
      const mark = type >= 0 ? cellText(r[type]) : null;
      (mark === null ? unmarked : marked).add(system);
      if (mark !== null && /^(City|County)$/.test(mark) && !californiaOwner(system))
        throw new Error(`"${system}" is new: add it to SYSTEMS with the government it belongs to`);
    }
  }
  for (const system of unmarked)
    if (!marked.has(system) && /\b(City|County)\b/i.test(system) && !californiaOwner(system))
      throw new Error(`"${system}" is new: add it to SYSTEMS with the government it belongs to`);
}

/** The investment lines that are income, not cost: "Interest" since 2017, "Interest_Investments" before. */
const INCOME =
  /^(Interest|Dividends|Net Appreciation \(Depreciation\) in Fair Value of Investments|Other Investment (Income|Revenue)|Securities Lending Income)(_Investments)?$/;
/** Per system, the years with lines for investment income that are all 0 or blank. */
function yearsWithoutIncome(additions: SheetValues): Map<string, Set<number>> {
  const t = tableAt(additions, ["entity_name", "fiscal_year", "line_description", "value"]);
  const all = new Map<string, Map<number, boolean>>();
  for (const r of t.rows) {
    if (!INCOME.test(cellText(r[t.at("line_description")]))) continue;
    const system = cellText(r[t.at("entity_name")]);
    const year = cellNumber(r[t.at("fiscal_year")]);
    if (year === null) continue;
    const years = all.get(system) ?? new Map<number, boolean>();
    years.set(year, (years.get(year) ?? false) || Boolean(cellNumber(r[t.at("value")])));
    all.set(system, years);
  }
  return new Map(
    [...all].map(([s, years]) => [
      s,
      new Set([...years].filter(([, any]) => !any).map(([y]) => y)),
    ]),
  );
}

export interface CaliforniaSystem {
  years: CaliforniaYear[];
  no_income: number[];
}
/** Every system of a city or county with its years, newest first. Fails on one that is not in the list. */
export function parseCaliforniaReturns(files: CaliforniaFiles): Map<string, CaliforniaSystem> {
  checkCaliforniaNames([files.returns, files.older_returns, files.additions, files.deductions]);
  const figures: Figures = new Map();
  readReturns(figures, files.returns, false);
  readReturns(figures, files.older_returns, true);
  // "Investment Expense_Investments" until 2016, "Investment Expense" from 2017 on.
  readCosts(figures, files.additions, (l) => /^Investment Expense(_Investments)?$/.test(l), 8);
  readCosts(figures, files.deductions, (l) => l === "Administrative Expenses", 9);
  const without = yearsWithoutIncome(files.additions);
  return new Map(
    [...figures]
      .filter(([system]) => californiaOwner(system))
      .map(([system, byYear]) => {
        const years = [...byYear.values()]
          .filter((y) => y.slice(1).some((v) => v !== null))
          .sort((a, b) => b[0] - a[0]);
        const no_income = years
          .filter((y) => y.slice(1, 8).some(Boolean) && without.get(system)?.has(y[0]))
          .map((y) => y[0]);
        return [system, { years, no_income }];
      }),
  );
}

// ── What the card says ────────────────────────────────────────────────────────────────────────

/** Returns above or below this are noted: only one in 22 years is (San Clemente, 43% in 2021). */
export const CALIFORNIA_ODD_RETURN = 40;
/** A plan is on the card with figures this many years old at most. */
const RECENT_YEARS = 5;
/** Returns over one year that a plan gives for the same year and that differ by more are noted. */
const FAR_APART = 5;

export interface CaliforniaFacts {
  /** Each plan's newest year with a figure, then its earlier years with a return. */
  plans: {
    name: string;
    other: boolean;
    now: CaliforniaYear;
    earlier: CaliforniaYear[];
    /** Years on the card with a return but no investment income in the state's files, newest first. */
    no_income: number[];
    /** Years on the card whose 1-year returns are far apart, newest first. */
    far_apart: number[];
  }[];
}
const farApart = (y: CaliforniaYear): boolean => {
  const given = [y[1], y[4], y[7]].filter((v): v is number => v !== null);
  return given.length > 1 && Math.max(...given) - Math.min(...given) > FAR_APART;
};
export const hasReturn = (y: CaliforniaYear): boolean => y.slice(1, 8).some((v) => v !== null);
/** Null when no plan of this government has a recent figure. */
export function californiaFacts(
  bundle: CaliforniaReturnsBundle,
  id: string,
): CaliforniaFacts | null {
  const plans = (bundle.governments[id]?.plans ?? []).flatMap((p) => {
    const [now, ...rest] = p.years;
    if (!now || now[0] <= bundle.latest - RECENT_YEARS) return [];
    // The year on the card is the newest with a return; a plan that gives none shows its costs.
    const at = p.years.find((y) => hasReturn(y) && y[0] > bundle.latest - RECENT_YEARS) ?? now;
    const earlier = [now, ...rest].filter((y) => y[0] < at[0] && oneYear(y).length > 0);
    const shown = [at, ...earlier];
    return [
      {
        name: p.name,
        other: p.other === 1,
        now: at,
        earlier,
        no_income: shown.map((y) => y[0]).filter((y) => p.no_income?.includes(y)),
        far_apart: shown.filter(farApart).map((y) => y[0]),
      },
    ];
  });
  return plans.length ? { plans } : null;
}

const pct = (n: number): string => `${Number(n.toFixed(2))}%`;
/** "12.7% time-weighted, 12.3% dollar-weighted": every kind the plan gave, never one for another. */
export function returnKinds(y: CaliforniaYear, years: 1 | 3 | 5): string[] {
  const i = (years + 1) / 2;
  const [time, dollar] = [y[i] as number | null, y[i + 3] as number | null];
  return [
    ...(time === null ? [] : [`${pct(time)} time-weighted`]),
    ...(dollar === null ? [] : [`${pct(dollar)} dollar-weighted`]),
  ];
}
export const oneYear = (y: CaliforniaYear): string[] => [
  ...returnKinds(y, 1),
  ...(y[7] === null ? [] : [`${pct(y[7])} money-weighted after investment costs`]),
];
/**
 * The plan whose return heads the card where the Census survey has nothing. Never a 0%. One with
 * investment income comes first; without one the return is shown as filed, and the card says so (El
 * Cerrito files 1% every year for a plan with no investment income).
 */
export const californiaLead = (facts: CaliforniaFacts): CaliforniaFacts["plans"][number] | null => {
  const able = facts.plans.filter(
    (p) => !p.other && oneYear(p.now).length > 0 && p.now.slice(1, 8).some(Boolean),
  );
  return able.find((p) => !p.no_income.includes(p.now[0])) ?? able[0] ?? null;
};

/** "2024, 2018 to 2022" from years, newest first. */
export function yearRuns(years: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const y of years) {
    const last = runs.at(-1);
    if (last && last[1] === y + 1) last[1] = y;
    else runs.push([y, y]);
  }
  return runs
    .map(([a, b]) => (a === b ? `${a}` : a === b + 1 ? `${a}, ${b}` : `${b} to ${a}`))
    .join(", ");
}
