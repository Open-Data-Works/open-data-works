/**
 * Local pension funds by government, from three states' own files (docs/research/new-data-by-place).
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
  stateFilePlaceKey,
  tableAt,
  type SheetValues,
  type StateFileKind,
  type StateFileMatcher,
  type StateFilePlace,
  type StateFileProvenance,
} from "./state-file-match.js";

export const PENSIONS_SOURCE = "state_pensions";
export const PENSIONS_MAX_BYTES = 50 * 1024 * 1024;

export interface PensionState {
  publisher: string;
  page_url: string;
  /** What a year of the file is, as the page says it. */
  year: "report_year" | "fiscal_year";
  notes: readonly string[];
}

export const PENSION_STATES = {
  PA: {
    publisher: "Pennsylvania Auditor General",
    page_url: "https://www.paauditor.gov/mprp-reports",
    year: "report_year",
    notes: ["The state collects these reports every two years."],
  },
  CA: {
    publisher: "California State Controller",
    page_url: "https://bythenumbers.sco.ca.gov/d/83vk-3ee7",
    year: "fiscal_year",
    notes: [
      "The state's file gives only the difference between what is promised and what is set aside, not both amounts.",
      "It adds up the city's general, utility and internal service funds. Trust and custodial funds are left out.",
    ],
  },
  CT: {
    publisher: "Connecticut Office of Policy and Management",
    page_url: "https://data.ct.gov/d/73q3-sgr8",
    year: "fiscal_year",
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

/** Pennsylvania Auditor General, Table 1 of one report year: a row per plan. */
export function parsePaPensions(rows: SheetValues, year: number): PensionRow[] {
  // "Accrued Liabilty" is the file's own spelling; a corrected one would be a changed file.
  const t = tableAt(rows, ["County", "Municipality", "Plan Type", "Accrued Liabilty", "Assets"]);
  // York Township's 2019 row stands twice, the same in every column: one plan, counted once.
  const seen = new Set<string>();
  return t.rows.flatMap((r): PensionRow[] => {
    const row = JSON.stringify(r);
    if (seen.has(row)) return [];
    seen.add(row);
    const code = cellText(r[t.at("County")]).toUpperCase();
    const m = /^(.+) (\w+)$/.exec(cellText(r[t.at("Municipality")]).toUpperCase());
    const kind = m ? PA_KINDS[m[2]!] : undefined;
    // Authorities, regional police and councils are bodies of their own, not a government here.
    if (!code || !m || !kind) return [];
    const county = paCounty(code);
    if (!county) throw new Error(`unknown Pennsylvania county code "${code}"`);
    return [
      {
        state: "PA",
        kind,
        name: m[1]!,
        county,
        year,
        plan: paPlan(cellText(r[t.at("Plan Type")])),
        promised: dollars(r[t.at("Accrued Liabilty")]),
        set_aside: dollars(r[t.at("Assets")]),
        short: null,
      },
    ];
  });
}

/** California State Controller: per city and fiscal year, the net liability and asset by fund. */
const CA_FUNDS: readonly (readonly [plan: string, asset: string, liability: string])[] = [
  ["General funds", "governmental_funds_net_pension", "governmental_funds_net_pension_1"],
  [
    "Utility and other enterprise funds",
    "enterprise_funds_net_pension",
    "enterprise_funds_net_pension_1",
  ],
  ["Internal service funds", "intenal_service_funds_net", "intenal_service_funds_net_1"],
];

export function parseCaPensions(rows: SheetValues): PensionRow[] {
  const t = tableAt(rows, [
    "entity_name",
    "fiscal_year",
    ...CA_FUNDS.flatMap(([, a, l]) => [a, l]),
  ]);
  const read = t.rows.flatMap((r) => {
    const name = cellText(r[t.at("entity_name")]);
    const year = cellNumber(r[t.at("fiscal_year")]);
    if (!name || year === null) return [];
    return CA_FUNDS.map(([plan, asset, liability]) => {
      const [a, l] = [dollars(r[t.at(asset)]), dollars(r[t.at(liability)])];
      return { name, year, plan, short: a === null && l === null ? null : (l ?? 0) - (a ?? 0) };
    });
  });
  /** The fund's last amount before a year; 0 when the file never gave one. */
  const lastBefore = (name: string, plan: string, year: number): number =>
    read
      .filter((x) => x.name === name && x.plan === plan && x.year < year && x.short !== null)
      .sort((x, y) => y.year - x.year)[0]?.short ?? 0;
  return read.flatMap(({ name, year, plan, short: now }): PensionRow[] => {
    // A blank fund is one the city does not have, unless its last amount was not zero: then the
    // amount is missing (Brisbane's general funds since 2022) and the year has no total.
    if (now === null && lastBefore(name, plan, year) === 0) return [];
    const place = { state: "CA", kind: "MUNICIPAL", name, county: null } as const;
    return [{ ...place, year, plan, promised: null, set_aside: null, short: now }];
  });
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
    const word = /^(.*) \((CITY|BOROUGH|TOWN)\)$/i.exec(entity);
    return [
      {
        state: "CT",
        kind: word ? (word[2]!.toUpperCase() as StateFileKind) : "TOWN",
        name: word ? word[1]! : entity,
        county: null,
        year,
        plan: cellText(r[t.at("c_2_plan_name")]) || "Plan",
        promised,
        set_aside: aside,
        short: null,
      },
    ];
  });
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
}

export function pensionFacts(bundle: PensionBundle, id: string): PensionFacts | null {
  const g = bundle.governments[id];
  if (!g) return null;
  const [state, ...years] = g;
  const complete = years.map(pensionYear).filter((y) => y !== null);
  const latest = bundle.latest[state] ?? 0;
  const missing_year = latest > (complete[0]?.year ?? latest) ? latest : null;
  return { state, years: complete, missing_year };
}
