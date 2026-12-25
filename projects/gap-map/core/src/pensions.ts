/**
 * Local pension funds by government, from three states' own files (docs/research/pensions).
 * A file shipped with the api (`workers/api/src/data/pensions.json`, built by
 * scripts/load-state-files.mjs), so no D1 table. A plan is shown as the state publishes it, whatever
 * its size (principal's ruling, 2026-12-23), with the government's total first. No grade, no ranking.
 * @module
 */
import { placeOf, type StateFileReport } from "./property-tax.js";
import {
  cellNumber,
  cellText,
  joinStateFile,
  partsAddUp,
  stateFilePlaceKey,
  tableAt,
  type SheetValues,
  type SourceTerms,
  type StateFileKind,
  type StateFileMatcher,
  type StateFilePlace,
  type StateFileProvenance,
} from "./state-file-match.js";

export const PENSIONS_SOURCE = "state_pensions";
/** Every row and column of those files, readable (state-file-rows.ts). In R2 only. */
export const PENSIONS_ROWS_SOURCE = "state_pensions_rows";
export const PENSIONS_MAX_BYTES = 50 * 1024 * 1024;

export interface PensionState {
  publisher: string;
  page_url: string;
  /** The page of the file for county governments, where that is another one. */
  county_page_url?: string;
  /** The files the years before `before` come from, where those are other ones. */
  older?: { before: number; page_url: string; county_page_url: string };
  /** What a year of the file is, as the page says it. */
  terms: SourceTerms;
  year: "report_year" | "fiscal_year";
  /** Which plans the figures cover. */
  covers: string;
  notes: readonly string[];
}

const LISTED_PLANS =
  "These are only the plans the state lists for this government. Its workers may also be in a plan the state runs.";
export const PENSION_STATES = {
  PA: {
    publisher: "Pennsylvania Auditor General",
    page_url: "https://www.paauditor.gov/mprp-reports",
    terms: {
      page: "https://www.paauditor.gov/privacy-policy/",
      opened: "2026-12-24",
      says: "Nothing stated on reuse. The site links no terms page, only this privacy policy, and carries a copyright line.",
    },
    year: "report_year",
    covers: LISTED_PLANS,
    notes: ["The state collects these reports every two years."],
  },
  CA: {
    publisher: "California State Controller",
    page_url: "https://bythenumbers.sco.ca.gov/d/83vk-3ee7",
    county_page_url: "https://bythenumbers.sco.ca.gov/d/ry2k-kt2i",
    older: {
      before: 2021,
      page_url: "https://bythenumbers.sco.ca.gov/d/iud7-8e6p",
      county_page_url: "https://bythenumbers.sco.ca.gov/d/eby9-kyf9",
    },
    terms: {
      page: "https://bythenumbers.sco.ca.gov/api/views/83vk-3ee7.json",
      opened: "2026-12-24",
      says: "The dataset's own record says Public Domain. So do those of the other three files.",
    },
    year: "fiscal_year",
    // The files name no plans. A city's part of CalPERS is in its own reported liability (GASB 68).
    covers:
      "This is what the government reported for its pensions. For many that includes their part of a plan the state runs, such as CalPERS.",
    notes: [
      "The state's files give only the difference between what is promised and what is set aside, not both amounts.",
      "It adds up the governmental, utility and internal service funds. Trust and custodial funds are left out.",
      "The difference can change a lot from one year to the next. One reason is what the money earned.",
    ],
  },
  CT: {
    publisher: "Connecticut Office of Policy and Management",
    page_url: "https://data.ct.gov/d/73q3-sgr8",
    terms: {
      page: "https://data.ct.gov/api/views/73q3-sgr8.json",
      opened: "2026-12-24",
      says: "The dataset's own record says Public Domain.",
    },
    year: "fiscal_year",
    covers: LISTED_PLANS,
    notes: ["Teachers are in a state plan that is not counted here."],
  },
} as const satisfies Record<string, PensionState>;
export type PensionStateCode = keyof typeof PENSION_STATES;
export const isPensionState = (s: string): s is PensionStateCode =>
  Object.hasOwn(PENSION_STATES, s);

// ── Reading each file ─────────────────────────────────────────────────────────────────────────

/** One plan and year of a file, whole dollars. */
export interface PensionRow extends StateFilePlace {
  year: number;
  plan: string;
  promised: number | null;
  set_aside: number | null;
  /** Promised minus set aside, for a file that gives only that. */
  short: number | null;
}

const PA_COUNTIES: Readonly<Record<string, string>> = Object.fromEntries(
  `ADA Adams,ALL Allegheny,ARM Armstrong,BEA Beaver,BED Bedford,BER Berks,BLA Blair,BRA Bradford,
BUC Bucks,BUT Butler,CAM Cameron,CAR Carbon,CEN Centre,CHE Chester,CLA Clarion,CLE Clearfield,
CLI Clinton,CMB Cambria,CMN Cameron,COL Columbia,CRA Crawford,CUM Cumberland,DAU Dauphin,DEL Delaware,
ELK Elk,ERI Erie,FAY Fayette,FOR Forest,FRA Franklin,FUL Fulton,GRE Greene,HUN Huntingdon,IND Indiana,
JEF Jefferson,JUN Juniata,LAC Lackawanna,LAN Lancaster,LAW Lawrence,LEB Lebanon,LEH Lehigh,LUZ Luzerne,
LYC Lycoming,MCK McKean,MER Mercer,MIF Mifflin,MNR Monroe,MTG Montgomery,MTR Montour,NHP Northampton,
NMB Northumberland,PER Perry,PHI Philadelphia,PIK Pike,POT Potter,SCH Schuylkill,SNY Snyder,SOM Somerset,
SUL Sullivan,SUS Susquehanna,TIO Tioga,UNI Union,VEN Venango,WAR Warren,WAS Washington,WAY Wayne,
WES Westmoreland,WYO Wyoming,YOR York`
    .split(",")
    .map((x) => x.trim().split(" ") as [string, string]),
);
/** Philadelphia is a city and county in one; Census names its county area so. */
const paCounty = (code: string): string | undefined =>
  code === "PHI" ? "Philadelphia City" : PA_COUNTIES[code];
const PA_KINDS: Readonly<Record<string, StateFileKind>> = {
  BORO: "BOROUGH",
  BOROUGH: "BOROUGH",
  TWP: "TOWNSHIP",
  TOWNSHIP: "TOWNSHIP",
  CITY: "CITY",
  COUNTY: "COUNTY",
  TOWN: "TOWN",
};
const PA_PLANS: Readonly<Record<string, string>> = {
  P: "Police",
  F: "Firefighters",
  N: "Other employees",
};
const paPlan = (code: string): string => {
  const m = /^([PFN])(\d*)$/.exec(code);
  return m ? `${PA_PLANS[m[1]!]}${m[2] ? `, plan ${m[2]}` : ""}` : `Plan ${code}`;
};
const dollars = (v: Parameters<typeof cellNumber>[0]): number | null => {
  const n = cellNumber(v);
  return n === null ? null : Math.round(n);
};

/** A government written so in some report years; left alone, those years would be missing. */
const PA_NAMES: Readonly<Record<string, string>> = {
  "WES LATROBE": "CITY OF LATROBE BOROUGH", // its name in the Census list
  "WES LATROBE CITY": "CITY OF LATROBE BOROUGH",
  "COL BLOOMSBURG TOWN BOROUGH": "BLOOMSBURG TOWN",
  "CEN HARRIS TOWNSHIP TOWNSHIP": "HARRIS TOWNSHIP",
  "LEH LOWER MACUNGIE": "LOWER MACUNGIE TOWNSHIP",
};
/** Null for an authority, regional police or a council: a body of its own, not a government here. */
function paPlace(countyCode: string, municipality: string): StateFilePlace | null {
  const code = countyCode.toUpperCase();
  const name = municipality.toUpperCase();
  const m = /^(.+) (\w+)$/.exec(PA_NAMES[`${code} ${name}`] ?? name);
  const kind = m ? PA_KINDS[m[2]!] : undefined;
  if (!code || !m || !kind) return null;
  const county = paCounty(code);
  if (!county) throw new Error(`unknown Pennsylvania county code "${code}"`);
  return { state: "PA", kind, name: m[1]!, county };
}

/** Words of bodies that are not a government here. */
const PA_BODIES =
  /AUTH|POLICE|\bPOL\b|DEPARTMENT|DEPT|DISTRICT|COMM|LIBRARY|\bREG|COUNCIL|ASSOC|FIRE|SYSTEM|AGENCY|WATER|SEW|\bCOG\b|\bEMS\b|AMBUL|HOUSING|TRANSIT|TRANSPORT|CONSERV|RECREATION|AIRPORT|HOSPITAL|CONTROL|WASTE|BUILDING CODE|SERVICES|JOINT|SANITAR/;
/**
 * The governments a name left out by `pensionRowPlace` could be: a new spelling ("PLUM BOR") loses a
 * plan without a trace, so a build stops when one of these is in our list. Empty for a known body.
 */
export function pensionNearMisses(
  state: PensionStateCode,
  get: (column: string) => string,
): StateFilePlace[] {
  if (state !== "PA") return [];
  const name = get("Municipality").toUpperCase().replaceAll(".", "").trim();
  const county = paCounty(get("County").toUpperCase());
  if (!name || !county || PA_BODIES.test(name)) return [];
  return [...new Set([name, name.replace(/ \S+$/, "")])].flatMap((n) =>
    (["BOROUGH", "TOWNSHIP", "CITY", "TOWN"] as const).map((kind) => ({
      state,
      kind,
      name: n,
      county,
    })),
  );
}

/** Pennsylvania Auditor General, Table 1 of one report year: a row per plan. */
export function parsePaPensions(rows: SheetValues, year: number): PensionRow[] {
  // "Accrued Liabilty" is the file's own spelling; a corrected one would be a changed file.
  const t = tableAt(rows, ["County", "Municipality", "Plan Type", "Accrued Liabilty", "Assets"]);
  // York Township's 2019 row stands twice, the same in every column: one plan, counted once.
  const seen = new Set<string>();
  const rowsOut = t.rows.flatMap((r): PensionRow[] => {
    const row = JSON.stringify(r);
    if (seen.has(row)) return [];
    seen.add(row);
    const place = paPlace(cellText(r[t.at("County")]), cellText(r[t.at("Municipality")]));
    if (!place) return [];
    const [promised, aside] = [dollars(r[t.at("Accrued Liabilty")]), dollars(r[t.at("Assets")])];
    const gap = dollars(r[t.at("UAL $")]);
    if (promised !== null && aside !== null)
      partsAddUp(`${place.name}, ${place.county}, ${year}`, [promised, -aside], gap, 1);
    return [
      {
        ...place,
        year,
        plan: paPlan(cellText(r[t.at("Plan Type")]).toUpperCase()),
        promised,
        set_aside: aside,
        short: null,
      },
    ];
  });
  // The 2023 report writes several plans of a place with one letter: numbered, so they can be told apart.
  const key = (r: PensionRow): string => `${stateFilePlaceKey(r)}|${r.plan}`;
  const all = new Map<string, PensionRow[]>();
  for (const r of rowsOut) all.set(key(r), [...(all.get(key(r)) ?? []), r]);
  return rowsOut.map((r) => {
    const twins = all.get(key(r))!;
    return twins.length > 1 ? { ...r, plan: `${r.plan}, plan ${twins.indexOf(r) + 1}` } : r;
  });
}

/** California State Controller: per city or county and fiscal year, the net liability and asset by fund. */
const CA_MAIN_FUNDS = "Governmental funds (most tax-paid services)";
const CA_FUNDS: readonly (readonly [plan: string, asset: string, liability: string])[] = [
  [CA_MAIN_FUNDS, "governmental_funds_net_pension", "governmental_funds_net_pension_1"],
  [
    "Utility and other enterprise funds",
    "enterprise_funds_net_pension",
    "enterprise_funds_net_pension_1",
  ],
  ["Internal service funds", "intenal_service_funds_net", "intenal_service_funds_net_1"],
];

/** The files of cities and of counties name a place in the same words: "Alameda" is in both. */
export type CaPensionFile = "MUNICIPAL" | "COUNTY";
const caPlace = (kind: CaPensionFile, name: string): StateFilePlace => ({
  state: "CA",
  kind,
  name,
  county: null,
});

/**
 * All files together, so an amount in one can tell that a blank in the other is a missing one. A blank
 * is otherwise a fund the place does not have. It is missing, and the year has no total, when it is:
 *   - the governmental funds, which every city and county has, with an amount in any year;
 *   - a fund whose last amount before it in the same file was not zero (Brisbane since 2022);
 *   - a fund with an amount both before and after it, in any file (Kings County, 2021 to 2023).
 * An amount only in the older file does not count: the form changed in 2021, and a place may have
 * closed the fund. Counting it would hide such a place's newest years for good.
 */
export function parseCaPensions(
  files: readonly { kind: CaPensionFile; rows: SheetValues }[],
): PensionRow[] {
  const read = files.flatMap(({ kind, rows }, file) => {
    const t = tableAt(rows, [
      "entity_name",
      "fiscal_year",
      ...CA_FUNDS.flatMap(([, a, l]) => [a, l]),
    ]);
    const found = t.rows.flatMap((r) => {
      const name = cellText(r[t.at("entity_name")]);
      const year = cellNumber(r[t.at("fiscal_year")]);
      if (!name || year === null) return [];
      return CA_FUNDS.map(([plan, asset, liability]) => {
        const [a, l] = [dollars(r[t.at(asset)]), dollars(r[t.at(liability)])];
        const short = a === null && l === null ? null : (l ?? 0) - (a ?? 0);
        return { file, kind, name, year, plan, short };
      });
    });
    if (!found.length) throw new Error(`California file ${file + 1} (${kind}) has no rows`);
    return found;
  });
  const keyOf = (x: { kind: string; name: string; plan: string }) =>
    `${x.kind}|${x.name}|${x.plan}`;
  const amounts = new Map<string, { file: number; year: number; short: number }[]>();
  for (const x of [...read].sort((a, b) => a.year - b.year))
    if (x.short !== null)
      amounts.set(keyOf(x), [...(amounts.get(keyOf(x)) ?? []), { ...x, short: x.short }]);
  return read.flatMap((x): PensionRow[] => {
    const { file, kind, name, year, plan, short } = x;
    const all = amounts.get(keyOf(x)) ?? [];
    const before = all.filter((y) => y.year < year);
    const missing =
      plan === CA_MAIN_FUNDS
        ? all.some((y) => y.short !== 0)
        : !!before.filter((y) => y.file === file).at(-1)?.short ||
          (!!before.at(-1)?.short && !!all.find((y) => y.year > year)?.short);
    if (short === null && !missing) return [];
    return [{ ...caPlace(kind, name), year, plan, promised: null, set_aside: null, short }];
  });
}

/** "GROTON (CITY)" is the city; a name without a word is the town. */
function ctPlace(entity: string): StateFilePlace {
  const word = /^(.*) \((CITY|BOROUGH|TOWN)\)$/i.exec(entity);
  const kind = word ? (word[2]!.toUpperCase() as StateFileKind) : "TOWN";
  return { state: "CT", kind, name: word ? word[1]! : entity, county: null };
}

/** Connecticut municipal pension plans, every year in one CSV: a row per plan. */
export function parseCtPensions(rows: SheetValues): PensionRow[] {
  const t = tableAt(rows, [
    "year",
    "entity_name",
    "c_2_plan_name",
    "j_6_total_pension_liability",
    "j_8_plan_fiduciary_net",
    "j_10_net_pension_liability",
  ]);
  return t.rows.flatMap((r): PensionRow[] => {
    const entity = cellText(r[t.at("entity_name")]);
    const year = cellNumber(r[t.at("year")]);
    if (!entity || year === null) return [];
    const promised = dollars(r[t.at("j_6_total_pension_liability")]);
    const net = dollars(r[t.at("j_10_net_pension_liability")]);
    // Blank on a plan paid as it goes, where the state's own net equals the whole promise.
    const aside =
      dollars(r[t.at("j_8_plan_fiduciary_net")]) ??
      (promised !== null && net !== null ? promised - net : null);
    if (promised !== null && aside !== null)
      partsAddUp(`${entity}, ${year}`, [promised, -aside], net, 1);
    return [
      {
        ...ctPlace(entity),
        year,
        plan: cellText(r[t.at("c_2_plan_name")]) || "Plan",
        promised,
        set_aside: aside,
        short: null,
      },
    ];
  });
}

// ── Every row, for the every-column files (state-file-rows.ts) ────────────────────────────────

const PENSION_HEADERS = new Set(["municipality", "entity_name"]);
export const isPensionHeader = (names: readonly string[]): boolean =>
  names.some((n) => PENSION_HEADERS.has(n.toLowerCase()));

/** The government a row is about; null for a body of its own or a row without a name. */
export function pensionRowPlace(
  state: PensionStateCode,
  get: (column: string) => string,
  caFile: CaPensionFile = "MUNICIPAL",
): StateFilePlace | null {
  if (state === "PA") return paPlace(get("County"), get("Municipality"));
  const name = get("entity_name");
  if (!name) return null;
  return state === "CA" ? caPlace(caFile, name) : ctPlace(name);
}

// ── The bundle ────────────────────────────────────────────────────────────────────────────────

/** [plan, promised, set aside, promised minus set aside (only where the file gives just that)]. */
export type PensionPlan = [
  plan: string,
  promised: number | null,
  set_aside: number | null,
  short: number | null,
];

export interface PensionBundle {
  source: typeof PENSIONS_SOURCE;
  files: Partial<Record<PensionStateCode, StateFileProvenance[]>>;
  /** The newest year each state's files hold for anyone. */
  latest: Partial<Record<PensionStateCode, number>>;
  /** Government id to its state and years, newest first, each with its plans. */
  governments: Record<string, [state: PensionStateCode, ...years: [number, PensionPlan[]][]]>;
}

export function pensionEntries(
  state: PensionStateCode,
  rows: readonly PensionRow[],
  matcher: StateFileMatcher,
): { governments: PensionBundle["governments"]; report: StateFileReport } {
  const joins = joinStateFile(matcher, rows);
  const years = new Map<string, Map<number, PensionPlan[]>>();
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
    const mine = years.get(m.id) ?? new Map<number, PensionPlan[]>();
    years.set(m.id, mine);
    mine.set(r.year, [...(mine.get(r.year) ?? []), [r.plan, r.promised, r.set_aside, r.short]]);
  }
  report.matched = years.size;
  const governments: PensionBundle["governments"] = {};
  for (const [id, mine] of [...years].sort(([a], [b]) => a.localeCompare(b)))
    governments[id] = [state, ...[...mine].sort((a, b) => b[0] - a[0])];
  return { governments, report };
}

export interface PensionYear {
  year: number;
  plans: PensionPlan[];
  /** Totals over every plan. Null for a file that gives only the difference. */
  promised: number | null;
  set_aside: number | null;
  short: number;
  /** Set aside as a share of promised, in percent; null when nothing is promised. */
  share: number | null;
}

const sum = (xs: readonly (number | null)[]): number | null =>
  xs.length && xs.every((x) => x !== null) ? xs.reduce((n: number, x) => n + (x ?? 0), 0) : null;

/** A year's totals; null when a plan's amount is missing, so a part is never shown as the whole. */
export function pensionYear([year, plans]: [number, PensionPlan[]]): PensionYear | null {
  const promised = sum(plans.map((p) => p[1]));
  const set_aside = sum(plans.map((p) => p[2]));
  const both = promised !== null && set_aside !== null;
  const short = both ? promised - set_aside : sum(plans.map((p) => p[3]));
  if (short === null) return null;
  return {
    year,
    plans,
    promised,
    set_aside,
    short,
    share: both && promised > 0 ? (100 * set_aside) / promised : null,
  };
}

export interface PensionFacts {
  state: PensionStateCode;
  /** The complete years, newest first; none when an amount is missing in every year. */
  years: PensionYear[];
  /** The newest year the state's files hold for anyone, when this place has none complete for it. */
  missing_year: number | null;
  /** Years between the ones shown that have no total, newest first. */
  gaps: readonly number[];
  /** How the plans or funds differ between the years; null when they do not. */
  changed: "count" | "kinds" | "funds" | null;
  /** Years with over twice, or under half, the amount promised or set aside of the year before. */
  jumps: number[];
  /** Years next to each other with the same amount for every plan or fund, newest first. */
  repeats: [year: number, before: number][];
}

const planKind = (plan: string): string => plan.replace(/, plan \d+$/, "");
function plansChanged(
  state: PensionStateCode,
  years: readonly PensionYear[],
): PensionFacts["changed"] {
  if (state === "CA") {
    const used = new Set(years.flatMap((y) => y.plans.filter((p) => p[3]).map((p) => p[0])));
    return years.some((y) => [...used].some((f) => !y.plans.some((p) => p[0] === f)))
      ? "funds"
      : null;
  }
  if (new Set(years.map((y) => y.plans.length)).size > 1) return "count";
  // Connecticut's plan names are free text, so only their number can be compared.
  const kinds = (y: PensionYear) => [...new Set(y.plans.map((p) => planKind(p[0])))].sort().join();
  return state === "PA" && new Set(years.map(kinds)).size > 1 ? "kinds" : null;
}
const farApart = (a: number | null, b: number | null): boolean =>
  !!a && !!b && (a > 2 * b || b > 2 * a);
const amounts = (y: PensionYear): string =>
  y.plans
    .map((p) => p.slice(1).join())
    .sort()
    .join("|");

export function pensionFacts(bundle: PensionBundle, id: string): PensionFacts | null {
  const g = bundle.governments[id];
  if (!g) return null;
  const [state, ...years] = g;
  const complete = years.map(pensionYear).filter((y) => y !== null);
  const latest = bundle.latest[state] ?? 0;
  const missing_year = latest > (complete[0]?.year ?? latest) ? latest : null;
  const shown = complete.map((y) => y.year);
  const gaps = years
    .map(([year]) => year)
    .filter((y) => !shown.includes(y) && y < shown[0]! && y > shown.at(-1)!);
  const pairs = complete.slice(1).map((before, i) => [complete[i]!, before] as const);
  return {
    state,
    years: complete,
    missing_year,
    gaps,
    changed: plansChanged(state, complete),
    jumps: pairs
      .filter(([a, b]) => farApart(a.promised, b.promised) || farApart(a.set_aside, b.set_aside))
      .map(([a]) => a.year),
    repeats: pairs
      .filter(([a, b]) => amounts(a) === amounts(b) && a.plans.some((p) => p[1] || p[3]))
      .map(([a, b]) => [a.year, b.year]),
  };
}
