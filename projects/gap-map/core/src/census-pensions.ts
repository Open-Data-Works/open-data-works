/**
 * How local pension money is invested, from the Census Bureau's Annual Survey of Public Pensions
 * (scripts/load-census-pensions.mjs). One row per plan, year and item, with two flags that say where
 * the value came from.
 *
 * Three rules:
 *   1. Only what the plan reported (or Census read from its own statements) is shown. Census fills
 *      gaps with its own estimates; those are "Not reported" here. A sum counts as reported only
 *      when every part of it is (`reportedValue`).
 *   2. A plan belongs to a government by the id Census gives it in its own lists. Where the plan's name
 *      begins with another government of the state, it is left out (`otherOwner`). Census's lists stop
 *      in 2019: a plan added since goes by its name, when only one government fits (`namedOwner`).
 *   3. A plan of a hospital, utility, school board or the like stands under its own name and is not
 *      part of the government's total (`isOtherBody`); one of several governments together is left out.
 * @module
 */
import { nameTokens, parseGovernmentName } from "./epa-water.js";
import type { SourceTerms, StateFileProvenance } from "./state-file-match.js";

export const CENSUS_PENSIONS_SOURCE = "census_aspp";
/** Every row and column of those files with its government and plan. In R2 only. */
export const CENSUS_PENSIONS_ROWS_SOURCE = "census_aspp_rows";
export const CENSUS_PENSIONS_MAX_BYTES = 60 * 1024 * 1024;
export const CENSUS_PENSIONS_ROWS_BUILD = 1;

export const CENSUS_PENSIONS = {
  publisher: "U.S. Census Bureau, Annual Survey of Public Pensions",
  page_url: "https://www.census.gov/programs-surveys/aspp.html",
  terms: {
    page: "https://www.census.gov/about/policies/citation.html",
    opened: "2026-12-24",
    says: 'No limit on reuse stated. "Data users who create their own estimates using data from disseminated tables and other data should cite the Census Bureau as the source of the original data only."',
  } satisfies SourceTerms,
} as const;

/** Years in which every plan is asked; in the others only a sample. */
export const isFullCount = (year: number): boolean => year % 5 === 2;

// ── Reading the files ─────────────────────────────────────────────────────────────────────────

/** One value of one plan and year. `edit` and `source` are Census's flags; null value: blank. */
export interface PensionItem {
  value: number | null;
  edit: string;
  source: string;
}
export interface SurveyPlan {
  /** Census's 6-digit plan number, the same from 2012 on. */
  plan_id: string;
  year: number;
  name: string;
  /** Postal code. */
  state: string;
  /** 0 state, 1 county, 2 city, 3 town or township, 4 special district, 5 school district. */
  type: string;
  items: Map<string, PensionItem>;
}

const num = (s: string): number | null => (/^-?\d*\.?\d+$/.test(s) ? Number(s) : null);

/** The rows of a 2017+ unit file as text cells: the "|" text file, or the workbook of 2020. */
export function surveyPlans(rows: Iterable<readonly string[]>, year: number): SurveyPlan[] {
  const plans = new Map<string, SurveyPlan>();
  for (const [i, r] of [...rows].entries()) {
    const [
      y,
      name = "",
      id = "",
      state = "",
      type = "",
      item = "",
      value = "",
      edit = "",
      source = "",
    ] = r;
    if (i === 0 && !/^\d+$/.test(y ?? "")) continue; // the header, in the files that have one
    if (Number(y) !== year) throw new Error(`row ${i + 1} is of ${y}, not ${year}`);
    if (!/^\d{1,6}$/.test(id) || !/^R[JPXZ]\d\d$/.test(item))
      throw new Error(`row ${i + 1} has no plan number or item code`);
    const plan_id = id.padStart(6, "0");
    let plan = plans.get(plan_id);
    if (!plan)
      plans.set(
        plan_id,
        (plan = {
          plan_id,
          year,
          name: withoutPerson(name),
          state,
          type,
          items: new Map(),
        }),
      );
    if (plan.items.has(item)) throw new Error(`plan ${plan_id} has ${item} twice in ${year}`);
    plan.items.set(item, { value: num(value.trim()), edit: edit.trim(), source: source.trim() });
  }
  return [...plans.values()];
}

/** Census's own list of plans: plan number, the 14 digits that begin with the government's id, name. */
export function planListRow(
  line: string,
): { plan_id: string; unit_id: string; name: string } | null {
  const m = /^\d{3}(\d{6}) (\d{14}) (.*?)\s*$/.exec(line);
  return m ? { plan_id: m[1]!, unit_id: m[2]!, name: m[3]! } : null;
}

// ── What counts as reported ───────────────────────────────────────────────────────────────────

/** Census's flags for a value it worked out itself (growth rate, median, formula). */
const IMPUTED = new Set(["A", "C", "G", "M", "W"]);
const PARTS = ["RZ10", "RZ90"] as const;

/**
 * A value the plan reported or that Census read in its statements; null when it is Census's
 * estimate, blank, or carries no flag (a "0" without flags is an unanswered line: no file has any
 * other amount without them). The flag "summation" hides estimates: in 2020, 20 of 163 local totals
 * marked so had an estimated part. So a sum counts only when the two others of total, cash and
 * long-term are reported themselves and make it up. (In 2017 and 2018 it is the long-term line that
 * is worked out, from a reported total and cash.)
 */
export function reportedValue(
  items: ReadonlyMap<string, PensionItem>,
  code: string,
): number | null {
  const given = (c: string): PensionItem | null => {
    const it = items.get(c);
    if (!it || it.value === null || !it.edit || !it.source) return null;
    return it.source === "I" || IMPUTED.has(it.edit) ? null : it;
  };
  const it = given(code);
  if (!it || it.source !== "A") return it?.value ?? null;
  const itself = (c: string): number | null => {
    const v = given(c);
    return v && v.source !== "A" ? v.value : null;
  };
  const [cash, long] = PARTS.map((c) => (c === code ? it.value : itself(c)));
  const total = code === "RZ01" ? it.value : itself("RZ01");
  if (cash == null || long == null || total === null) return null;
  return Math.abs(cash + long - total) <= 2 ? it.value : null;
}

// ── Whose plan it is ──────────────────────────────────────────────────────────────────────────

const squash = (s: string): string => nameTokens(s).join(" ");

const KIND_FIRST = /^(the )?(city|town|township|borough|village|county) of /i;

/** Words of a plan that belongs to a body of its own, not to the government's general workers. */
const OTHER_BODY =
  /\b(HOSP(ITAL)?S?|HEALTH(CARE)?|MEDICAL|NURSING|MANOR|(WASTE)?WATER(WORKS)?|SEW(ER|ERAGE|AGE)?|SANITARY|UTILIT(Y|IES)|ELEC(TRIC|TRICTY|TRICITY)?|LIGHT|GAS|POWER|TRANSIT|TRANS|TRANSPORTATION|TRAN|TRAM|CARTA|AIRPORT|PORT|WHARVES|PARKING|PARKS?|LIBRARY|HOUSING|REDEVELOPMENT|AUTH(ORITY)?|DISTRICT|DIST|CORP(ORATION)?|SCHOOLS?|SCH|EDUCATION|ED|TEACHERS|COLLEGE|UNIVERSITY|MUSEUM|ROAD COMMISSION)\b/;
/** A plan of several governments together (a police commission is one), filed by Census under one of them. */
const JOINT = /\b(JOINT|JT|COG|POLICE COMM)\b|\b(REG(IONAL)?|AREA|VALLEY|UNITED)\b/;
const SURELY_JOINT = /\b(JOINT|JT|COG|POLICE COMM)\b/;

/** The town's own name must not decide ("La Grange Park"), so it is cut off first. */
const ownWords = (plan: string, government: string): string =>
  (
    afterOwnName(plan, government) ??
    squash(plan.replace(KIND_FIRST, "")).replace(governmentWords(government), "")
  ).replace(/\bNOT TEACHERS\b/, "");
/** What follows the government's own name in the plan's, spaces aside ("DEKALB", "DE KALB"); null: not there. */
function afterOwnName(plan: string, government: string): string | null {
  const words = squash(plan.replace(KIND_FIRST, "")).split(" ");
  const base = governmentWords(government).replaceAll(" ", "");
  for (let n = 1; n <= words.length; n++)
    if (words.slice(0, n).join("") === base) return words.slice(n).join(" ");
  return null;
}
export const isOtherBody = (plan: string, government: string): boolean =>
  OTHER_BODY.test(ownWords(plan, government));
export const isJointPlan = (plan: string, government: string): boolean => {
  const words = ownWords(plan, government);
  return SURELY_JOINT.test(words) || (JOINT.test(words) && !OTHER_BODY.test(words));
};

export const governmentWords = (name: string): string => parseGovernmentName(name).base;

/** The longest start of a plan's name that is a government of the list, and what it says. */
function longestName(plan: string, list: ReadonlyMap<string, string>): string | null {
  const words = squash(plan.replace(KIND_FIRST, "")).split(" ");
  for (let n = Math.min(words.length, 5); n > 0; n--) {
    const found = list.get(words.slice(0, n).join(" "));
    if (found !== undefined) return found;
  }
  return null;
}

/** What kind of government a plan's name says right after the place: "WILLIAMSON COUNTY ...". */
const KIND_AFTER: Readonly<Record<string, string>> = {
  COUNTY: "county",
  CO: "county",
  TWP: "township",
  TOWNSHIP: "township",
  BOR: "municipal",
  BORO: "municipal",
  BOROUGH: "municipal",
  VILLAGE: "municipal",
};
export interface PlanOwner {
  name: string;
  gov_type: string;
}
/**
 * What in a plan's name disagrees with the government Census's id gives, null when nothing does. Its
 * lists hold a few such rows ("Pharr Firemens Relief" under the City of Alamo), and then neither is
 * taken. `same`: the governments of its state and type, `near`: those of other types in its county, a
 * county as "BEXAR COUNTY" or "BEXAR CO"; both by `governmentWords`.
 */
export function otherOwner(
  plan: string,
  own: PlanOwner,
  same: ReadonlyMap<string, string>,
  near: ReadonlyMap<string, string> = new Map(),
): string | null {
  const after = afterOwnName(plan, own.name);
  if (after !== null) {
    const next = after.split(" ")[0] ?? "";
    const kind = KIND_AFTER[next];
    // A merged city and county ("COUNTY OF MACON-BIBB") may go by either word.
    const either = kind === "county" && /^COUNTY OF /i.test(own.name);
    return kind && kind !== own.gov_type && !either ? `${governmentWords(own.name)} ${next}` : null;
  }
  return longestName(plan, same) ?? longestName(plan, near);
}

/** Read by hand, because no word of the name says it: Census's plan number, and what it is. */
const READ_BY_HAND: Readonly<Record<string, "joint" | "own">> = {
  "223041": "joint", // Upper Perk Police Department, Pennsylvania: one force of several boroughs
  "241563": "own", // Newtown, Connecticut, "Selectmen & Board of Ed": the town's workers and the schools'
};
export type PlanKind = "own" | "body" | "joint";
export function planKind(plan_id: string, plan: string, government: string): PlanKind {
  const read = READ_BY_HAND[plan_id];
  if (read) return read;
  return isJointPlan(plan, government) ? "joint" : isOtherBody(plan, government) ? "body" : "own";
}

/** For a plan in none of Census's lists: the one government its name begins with ("" when several do). */
export const namedOwner = (plan: string, list: ReadonlyMap<string, string>): string | null =>
  longestName(plan, list) || null;

// ── The file the page reads ───────────────────────────────────────────────────────────────────

/** Year; then total, cash and short-term, long-term, year's return %, investment costs, assumed return %. */
export type InvestmentYear = [
  year: number,
  total: number | null,
  cash: number | null,
  long_term: number | null,
  return_pct: number | null,
  costs: number | null,
  assumed_pct: number | null,
  /** 1: the survey has a total, and we leave it and its parts out (`doubtful`). */
  left_out?: 1,
];
export interface InvestmentPlan {
  name: string;
  /** 1: a hospital, utility, school board... kept apart from the government's total. */
  other: 0 | 1;
  years: InvestmentYear[];
}
export interface CensusPensionBundle {
  source: string;
  files: StateFileProvenance[];
  latest: number;
  governments: Record<string, { plans: InvestmentPlan[] }>;
}

/** Total, cash, long-term, year's return, investment costs, assumed return: codes from 2017 on. */
export const INVESTMENT_ITEMS = ["RZ01", "RZ10", "RZ90", "RP08", "RX91", "RP05"] as const;
export function investmentYear(p: SurveyPlan): InvestmentYear {
  const v = INVESTMENT_ITEMS.map((c) => reportedValue(p.items, c));
  // Whole dollars: a few 2023 amounts carry the crumbs of a calculation ("5058498.9999").
  const usd = (n: number | null | undefined) => (n == null ? null : Math.round(n));
  const rest = [v[3] ?? null, usd(v[4]), v[5] || null] as const; // nobody counts on a return of 0
  return doubtful(v[0] ?? null, reportedValue(p.items, NET_POSITION))
    ? [p.year, null, null, null, ...rest, 1]
    : [p.year, usd(v[0]), usd(v[1]), usd(v[2]), ...rest];
}
/** The plan's fiduciary net position: what it holds less what it owes, close to its investments. */
export const NET_POSITION = "RP01";

/**
 * A total that the same row of the survey contradicts: $0, or under half or over twice of the net
 * position. In about 3 of 100 plan years one of the two has a slip (Easton, Pennsylvania 2025: $0
 * against $39,173,845), and nothing says which. A net position in thousands is not a contradiction.
 */
export function doubtful(total: number | null, net: number | null): boolean {
  if (total === null || net === null || net <= 0) return false;
  const near = (x: number) => total >= x / 2 && total <= x * 2;
  return !near(net) && !near(net * 1000);
}

/** A $0 of a plan that gives an amount in another year is a line left empty, not an empty fund. */
export const withoutEmptyLines = (years: readonly InvestmentYear[]): InvestmentYear[] =>
  years.map((y) =>
    y[1] === 0 && years.some((x) => (x[1] ?? 0) > 0)
      ? [y[0], null, null, null, y[4], y[5], y[6], 1]
      : y,
  );

/**
 * One plan that the survey has under two numbers: a new number after a change (Cartersville, Georgia),
 * or the same years with the same totals twice (La Grange Park, Illinois). Null when they differ.
 */
export function mergedYears(
  a: readonly InvestmentYear[],
  b: readonly InvestmentYear[],
): InvestmentYear[] | null {
  const by = new Map(a.map((y) => [y[0], y]));
  for (const y of b) {
    const had = by.get(y[0]);
    if (had && had[1] !== null && y[1] !== null && Math.abs(had[1] - y[1]) > 2) return null;
    if (!had || had[1] === null) by.set(y[0], y);
  }
  return [...by.values()];
}
/** A plan's name without the person to write to ("... PENSION FUND C/O ..."): a private name is never shown. */
export const withoutPerson = (name: string): string =>
  name
    .replace(/\s+/g, " ")
    .replace(/[\s,(]*\b(?:C\/O|CARE OF|ATTN)\b.*$/i, "")
    .trim();
export const planWords = (name: string): string => squash(name.replace(/\([^)]*\)/g, " "));

// ── What the card says ────────────────────────────────────────────────────────────────────────

export interface InvestmentTotal {
  /** Plans whose total equals another's to the dollar; counted once. */
  same: number;
  year: number;
  total: number;
  /** Own plans that reported a total, of those Census knows of. */
  counted: number;
  known: number;
}
export interface InvestmentFacts {
  now: InvestmentTotal | null;
  /** Other years with a reported total, newest first. */
  others: InvestmentTotal[];
  /** The government's own plans known in `now.year`, then plans of other bodies, each with that year or null. */
  own: { name: string; year: InvestmentYear | null }[];
  bodies: { name: string; year: InvestmentYear }[];
  /** Own plans that are in the survey only after `now.year`. */
  later: number;
}

const at = (p: InvestmentPlan, year: number) => p.years.find((y) => y[0] === year) ?? null;

/**
 * The year on the card is the newest since the last full count in which every known plan reported its
 * total, or else the one with the largest share of them. A sample can hold one small plan of a
 * government with four, and would shrink its pension money to a fraction.
 */
export function investmentFacts(file: CensusPensionBundle, id: string): InvestmentFacts | null {
  const g = file.governments[id];
  if (!g) return null;
  const own = g.plans.filter((p) => !p.other);
  const others = g.plans.filter((p) => p.other);
  const years = [...new Set(g.plans.flatMap((p) => p.years.map((y) => y[0])))].sort(
    (a, b) => b - a,
  );
  const lastFull = (year: number) => years.find((y) => y <= year && isFullCount(y));
  const knownIn = (year: number) => {
    const full = lastFull(year);
    return own.filter((p) => at(p, year) ?? (full === undefined ? null : at(p, full)));
  };
  const totals = years.flatMap((year): InvestmentTotal[] => {
    const known = knownIn(year);
    const given = known.flatMap((p) => at(p, year)?.[1] ?? []);
    const once = given.filter(
      (x, i) => x <= 0 || given.findIndex((z) => Math.abs(z - x) <= 2) === i,
    );
    return given.length
      ? [
          {
            year,
            same: given.length - once.length,
            total: once.reduce((n, x) => n + x, 0),
            counted: given.length,
            known: known.length,
          },
        ]
      : [];
  });
  const full = lastFull(file.latest) ?? 0;
  const recent = totals.filter((t) => t.year >= full);
  const best = (recent.length ? recent : totals).reduce<InvestmentTotal | null>(
    (a, t) => (a === null || t.counted / t.known > a.counted / a.known ? t : a),
    null,
  );
  // A government with nothing but a hospital's plan still has that plan to show.
  const bodyYear =
    best?.year ?? years.find((y) => others.some((p) => (at(p, y)?.[1] ?? null) !== null));
  if (bodyYear === undefined) return { now: null, others: [], own: [], bodies: [], later: 0 };
  const newestReported = (p: InvestmentPlan) => p.years.find((y) => y[1] !== null);
  return {
    now: best,
    others: totals.filter((t) => t !== best),
    own: best ? knownIn(best.year).map((p) => ({ name: p.name, year: at(p, best.year) })) : [],
    bodies: others.flatMap((p) => {
      const y = at(p, bodyYear)?.[1] == null ? newestReported(p) : at(p, bodyYear);
      return y ? [{ name: p.name, year: y }] : [];
    }),
    later: best
      ? own.filter((p) => !knownIn(best.year).includes(p) && p.years.some((y) => y[0] > best.year))
          .length
      : 0,
  };
}
