/**
 * The blind accuracy check of "The numbers" (numbers.ts), as functions. Per dataset: which kinds of
 * government to draw, what to ask, and the reader's rules. scripts/numbers-check.mjs runs it:
 *   draw      a seeded sample per kind, and the value our page shows for each question
 *   questions what the reader gets: never a value of ours (questionLeaks checks)
 *   compare   the reader's answers with ours, after every right answer, changed by the smallest
 *             step, has failed (alteredAnswersThatPass); a comparison that cannot fail proves nothing
 * A dataset is public only with a passing record (passingRecord; numbers-check.test.ts).
 * @module
 */
import { isCheckSeed, seedKey, seedKeySql } from "./check-harness.js";
import { NBI_MERGED_GOVERNMENTS } from "./nbi.js";
import { readNumbers, type NumberCard, type NumberDataset, type NumberPlace } from "./numbers.js";
import { pensionFacts } from "./pensions.js";
import { TAX_STATES, taxJumped, type TaxState } from "./property-tax.js";
import type { BundledFiles, Cell, Row } from "./profile-section.js";
import { displayName } from "./public-site.js";

export const NUMBERS_CHECK_BAR = 0.95;
/** A record needs this many judged values in all, and this many for each dataset it covers. */
export const NUMBERS_CHECK_MIN = 60;
export const NUMBERS_CHECK_MIN_PER_DATASET = 12;

/** What one government's page shows for one dataset. */
export interface ShownNumber {
  place: NumberPlace & { county_name: string | null };
  card: NumberCard | null;
  /** The api section's rows, for the facts a question needs (a survey year, a system id). */
  rows: Row[];
}

export type AnswerKind = "number" | "date" | "text" | "i_of_n";

export interface NumberAsk {
  /** The value's name in the committed record. */
  value: string;
  question: string;
  kind: AnswerKind;
  /** The shown text the answer is compared with; undefined when the card does not have it. */
  shown(card: NumberCard): string | undefined;
}

export interface NumberStratum {
  id: string;
  /** SQL over the frame's columns: which governments are of this kind. */
  when: string;
  n: number;
  /** Asked in turn: the first row gets the first ask, and so on. */
  asks: readonly NumberAsk[];
}

export interface NumberCheck {
  /** One row per government, `government_id` plus the columns `when` reads. One table scan. */
  frame: string;
  /** For a file shipped with the api: what `frame` reads as ?1, through json_each. */
  frameInput?(files: BundledFiles): string;
  strata: readonly NumberStratum[];
  /** Facts the reader needs to find the record, by column of the api section. */
  context: readonly string[];
  /** How far a number may be off (a page that rounds to whole dollars: 0.5). */
  tolerance?: number;
  /** What the reader is told: where to look, and the publisher's own definitions. */
  rules: readonly string[];
}

const detail =
  (label: string) =>
  (c: NumberCard): string | undefined =>
    c.details.find((d) => d.label.startsWith(label))?.value ?? undefined;
const num = (label: string, question = label): NumberAsk => ({
  value: label,
  question,
  kind: "number",
  shown: detail(label),
});
const TAG: NumberAsk = {
  value: "Basis tag",
  question: "Is the figure Reported, Partly estimated or Estimated (by Census)?",
  kind: "text",
  shown: (c) => c.basis_label,
};

const MONEY_ASKS = [
  num("Total revenue"),
  num("Total spending"),
  num("Taxes", "All taxes"),
  num("From other governments"),
  num("Property tax, part of taxes", "Property tax"),
  num("Buildings and equipment, part of spending", "Buildings and equipment (capital outlay)"),
];
const CAPITAL = MONEY_ASKS[5]!;

const BRIDGE_ASKS = [
  num("Bridges", "How many bridges this government owns"),
  num("Rated poor"),
  num("Rated good"),
  num("Rated fair"),
  num("Oldest last inspection", "Year of the oldest last inspection among its bridges"),
  num("Newest inspection", "Year of the newest inspection among its bridges"),
];

const GRANT_ASKS = [
  num("Awarded, net of cuts", "Direct federal grants awarded in the year, net of cuts (dollars)"),
  num("Grants with a change in the year", "How many different grants had an action in the year"),
];

/** The value of a year under a heading ("Rate, earlier years"). */
const underHeading =
  (heading: string) =>
  (c: NumberCard): string | undefined => {
    const from = c.details.findIndex((d) => d.heading && d.label === heading);
    return (from < 0 ? undefined : c.details[from + 1]?.value) ?? undefined;
  };
/** The newest year's tax and rate, then the same for the year listed first under "earlier years". */
const taxAsks = (st: TaxState, levy: boolean): readonly NumberAsk[] => {
  const rate = `per $${st.rate?.per} of ${st.rate?.of}, rounded to ${st.rate?.decimals} decimals`;
  const tax = "Total property tax of this government, whole dollars";
  return [
    ...(levy
      ? [
          { ...num("Property tax", `${tax}, newest year`), shown: exactDetail("Property tax") },
          {
            value: "Property tax before",
            question: `${tax}, the newest year before that one`,
            kind: "number" as const,
            shown: underHeading("Property tax, earlier years"),
          },
        ]
      : []),
    ...(st.rate
      ? [
          num("Rate per", `Property tax rate, dollars ${rate}, newest year`),
          {
            value: "Rate before",
            question: `Property tax rate, dollars ${rate}, the newest year before that one`,
            kind: "number" as const,
            shown: underHeading("Rate, earlier years"),
          },
        ]
      : []),
  ];
};
const exactDetail =
  (label: string) =>
  (c: NumberCard): string | undefined =>
    c.details.find((d) => d.label === label)?.value ?? undefined;
const PENSION_ASKS = [
  num("Promised", "Total pension liability over every plan of this government, whole dollars"),
  num("Set aside", "Plan assets over every plan of this government, whole dollars"),
];

export const NUMBER_CHECKS: Readonly<Record<string, NumberCheck>> = {
  money: {
    frame: `SELECT government_id, fiscal_year_end, debt_outstanding, capital_outlay, imputed_item_count, item_count
      FROM (SELECT government_id, fiscal_year_end, debt_outstanding, capital_outlay,
              imputed_item_count, item_count, ROW_NUMBER() OVER (
                PARTITION BY government_id ORDER BY data_year DESC, snapshot_id DESC) newest
            FROM src_census_finance WHERE government_id IS NOT NULL)
      WHERE newest = 1 AND item_count > 0`,
    context: ["data_year"],
    strata: [
      { id: "any", when: "1", n: 6, asks: MONEY_ASKS },
      {
        id: "zero or missing debt",
        when: "debt_outstanding = 0",
        n: 4,
        asks: [num("Debt at year end")],
      },
      { id: "zero or missing capital", when: "capital_outlay = 0", n: 3, asks: [CAPITAL] },
      {
        id: "fiscal year end",
        when: "fiscal_year_end <> '0630'",
        n: 8,
        asks: [
          {
            value: "Fiscal year end",
            question: "Date the fiscal year ended",
            kind: "date",
            shown: (c) => c.period.replace(/^Year ended /, ""),
          },
        ],
      },
      {
        id: "estimated items",
        when: "imputed_item_count > 0 AND item_count > 1",
        n: 4,
        asks: [
          {
            value: "Estimated items",
            question: "Item lines flagged imputed, and item lines in all (as 'I of N')",
            kind: "i_of_n",
            shown: (c) => {
              const line = c.cautions.find((x) => /^Census estimated .* figures/.test(x)) ?? "";
              const [a, b] = (line.match(/[\d,]+/g) ?? []).map((x) => x.replace(/,/g, ""));
              return a ? `${a} of ${b ?? a}` : undefined;
            },
          },
        ],
      },
    ],
    rules: [
      "Census individual unit file of the survey year: item data file, unit (PID) file, technical documentation. Amounts are in thousands; answer in dollars. The government id is the last 6 characters of the unit id.",
      "Totals leave out insurance trust (pension, unemployment) flows. Group item codes as Census's 2006 Classification Manual does.",
      "Debt is short-term plus long-term debt outstanding at the END of the year.",
      "Answer missing when the record has no line with an amount for the question.",
      "A survey year covers fiscal years ended from July 1 of the year before to June 30 of the survey year; the unit file gives month and day (February ends on its last day).",
    ],
  },
  jobs: {
    frame: `SELECT government_id, ft_employees_flag f1, ft_payroll_flag f2, pt_employees_flag f3, pt_payroll_flag f4
      FROM src_census_employment
      WHERE government_id IS NOT NULL AND function_code = '000'
        AND snapshot_id = (SELECT MAX(snapshot_id) FROM src_census_employment)`,
    context: ["survey_month"],
    strata: [
      {
        id: "any",
        when: "1",
        n: 9,
        asks: [
          num("Full time", "Full-time employees"),
          num("Payroll for", "Payroll of the survey month, full plus part time, in dollars"),
          num("Part time", "Part-time employees"),
        ],
      },
      { id: "all reported", when: "f1 || f2 || f3 || f4 = 'RRRR'", n: 2, asks: [TAG] },
      { id: "not all reported", when: "f1 || f2 || f3 || f4 <> 'RRRR'", n: 4, asks: [TAG] },
    ],
    rules: [
      "Census employment individual unit file, function code 000 (total).",
      "Reported when all four of full-time employees, full-time payroll, part-time employees and part-time payroll carry the reported flag; Estimated when all four are imputed; Partly estimated when mixed. The technical documentation explains the flags.",
    ],
  },
  permits: {
    frame: `SELECT government_id, SUM(geo_level = 'county') county_rows, SUM(geo_level = 'place') place_rows,
        MIN(CASE WHEN geo_level = 'place' THEN months_reported END) months
      FROM src_census_bps
      WHERE government_id IS NOT NULL AND period = (
        SELECT MAX(period) FROM src_census_bps WHERE length(period) = 4)
      GROUP BY government_id`,
    context: ["period"],
    strata: [
      { id: "county", when: "county_rows > 0", n: 6, asks: [num("Homes approved")] },
      {
        id: "outside its cities",
        when: "county_rows > 0 AND place_rows > 0",
        n: 3,
        asks: [
          num("Outside its cities", "Homes approved in the county outside its cities and towns"),
        ],
      },
      {
        id: "split place",
        when: "county_rows = 0 AND place_rows > 1",
        n: 3,
        asks: [num("Homes approved"), num("Building value on the permits")],
      },
      {
        id: "place",
        when: "county_rows = 0 AND place_rows = 1",
        n: 4,
        asks: [
          num("Homes approved"),
          num("In buildings with 5 or more homes"),
          num("Building value on the permits"),
        ],
      },
      { id: "unreported months", when: "county_rows = 0 AND months < 12", n: 4, asks: [TAG] },
    ],
    rules: [
      "Census Building Permits Survey annual files. The county file counts the whole county; its unincorporated area is a row of the place file. Add up the rows of a place Census splits by county or borough.",
      "The first four size columns include Census estimates; the rep columns are reported only.",
      "Reported when 12 months were reported and every home was; Estimated when no month was reported; otherwise Partly estimated.",
    ],
  },
  bridges: {
    // The bundle itself, not a table: government id -> [bridges, good, fair, poor, closed, ..., 1 if a minimum].
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') bridges,
        json_extract(j.value, '$[3]') poor, json_extract(j.value, '$[4]') closed,
        json_extract(j.value, '$[7]') partial
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ bridges }) => {
      const held = new Set(bridges?.held);
      const rows = Object.entries(bridges?.governments ?? {});
      return JSON.stringify(
        Object.fromEntries(rows.map(([id, t]) => [id, [...t, held.has(id) ? 1 : 0]])),
      );
    },
    context: [],
    strata: [
      { id: "county", when: "gov_type = 'county'", n: 14, asks: BRIDGE_ASKS },
      { id: "city", when: "gov_type = 'municipal'", n: 16, asks: BRIDGE_ASKS },
      { id: "township", when: "gov_type = 'township'", n: 14, asks: BRIDGE_ASKS },
      {
        id: "many bridges",
        when: "bridges >= 100 AND gov_type <> 'county'",
        n: 6,
        asks: [BRIDGE_ASKS[0]!],
      },
      { id: "poor", when: "poor > 0", n: 8, asks: [num("Rated poor")] },
      { id: "closed", when: "closed > 0", n: 8, asks: [num("Closed to traffic")] },
      { id: "at least", when: "partial = 1", n: 10, asks: BRIDGE_ASKS },
      {
        id: "merged city and county",
        when: `government_id IN (${Object.keys(NBI_MERGED_GOVERNMENTS)
          .map((x) => `'${x}'`)
          .join(", ")})`,
        n: 6,
        asks: [BRIDGE_ASKS[0]!],
      },
    ],
    rules: [
      "Use the National Bridge Inventory file for bridges and Census's 2020 place, county subdivision and place-by-county code lists to find each government's codes.",
      "A government's bridges are the rows where owner_022 is its kind and the location codes are its own. owner_022: 2 is a county highway agency, 3 a town or township highway agency, 4 a city or municipal highway agency.",
      "County: owner 2 with its state and county code. Town, township, city, village or borough: owner 3 or 4 with its state and its 5-digit Census code in the place code field, in a county it reaches into. An independent city also counts as its own county.",
      "A city merged with its county counts the county's owner 2 rows, and the owner 3 and 4 rows under the merged city's code and its older city-only code. Cities and towns inside that county that kept their own government are not part of it.",
      "Some New England cities and towns have two Census codes, one as a place and one as a county subdivision. Count the rows under either.",
      "Leave a bridge out when its owner type and code disagree and the owner is not certain: owner 3 (town) under the code of a city or village, or owner 4 (city) under the code of a town or township. It still counts in Connecticut, Massachusetts, Rhode Island, New Hampshire and Maine, in a state with no township governments, and for owner 3 under a Pennsylvania borough's or city's code. Leave it out too when a town and a city or village in one county have the same name and the owner type does not fit the code.",
      "Condition: G good, F fair, P poor. Closed to traffic: open_closed_posted_041 is K. The inspection date is month and year (0624 is June 2024); answer with the year. Ignore dates that cannot be right.",
      "Every row is one bridge, also when a structure number repeats.",
    ],
  },
  grants: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') dollars,
        json_extract(j.value, '$[1]') awards, json_extract(j.value, '$[2]') departments
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ grants }) => {
      const parts = new Set(grants?.in_parts);
      const rows = Object.entries(grants?.governments ?? {});
      return JSON.stringify(
        Object.fromEntries(rows.map(([id, t]) => [id, [t[0], t[1], parts.has(id) ? 1 : 0]])),
      );
    },
    context: [],
    strata: [
      { id: "county", when: "gov_type = 'county' AND dollars > 0", n: 14, asks: GRANT_ASKS },
      { id: "city", when: "gov_type = 'municipal' AND dollars > 0", n: 18, asks: GRANT_ASKS },
      { id: "township", when: "gov_type = 'township' AND dollars > 0", n: 12, asks: GRANT_ASKS },
      { id: "large", when: "dollars >= 20000000", n: 10, asks: [GRANT_ASKS[0]!] },
      { id: "with departments", when: "departments = 1", n: 10, asks: GRANT_ASKS },
      { id: "below zero", when: "dollars < 0", n: 12, asks: [GRANT_ASKS[0]!] },
      { id: "net zero", when: "dollars = 0", n: 6, asks: GRANT_ASKS },
    ],
    // The page shows whole dollars; the files hold cents.
    tolerance: 0.5,
    rules: [
      "Use the USAspending file of the year's grant actions (award types 02 to 05). Add up federal_action_obligation over the rows whose recipient is this government or a department of it; count different assistance_award_unique_key values. The sum can be zero or negative: write it with its minus sign.",
      "Names are free text: CITY OF X, X CITY OF, X, CITY OF and X COUNTY BOARD OF COMMISSIONERS are the government itself. All rows of one recipient_uei are one recipient.",
      "Leave out separate bodies, even when their recorded parent is this government: housing authorities and commissions, other authorities, districts, schools, colleges, hospitals, libraries, companies, charities, water and other utility boards, airport boards, planning commissions, volunteer fire companies, joint city-county bodies, Louisiana sheriffs, tribes and regional councils.",
      "A department counts when its name holds this government's name, or when its recorded parent is this government: police, aviation, transit, health, a county attorney, a county human services or health care agency.",
      "A town and a village or city can share a name in one county. Use the kind of government the name states.",
    ],
  },
  water: {
    // One system per government: a question names one system.
    frame: `SELECT government_id, MAX(violations_5y) v, MAX(health_violations_5y) h,
        MAX(open_health_violations) o, MAX(lead_90th_mg_l) lead
      FROM src_epa_water_systems
      WHERE government_id IS NOT NULL
        AND snapshot_id = (SELECT MAX(snapshot_id) FROM src_epa_water_systems)
      GROUP BY government_id HAVING COUNT(*) = 1`,
    context: ["pwsid"],
    strata: [
      { id: "violations", when: "v > 0", n: 3, asks: [num("Violations, five years")] },
      { id: "no violations", when: "v = 0", n: 3, asks: [num("Violations, five years")] },
      { id: "health-based", when: "h > 0", n: 3, asks: [num("Health-based, five years")] },
      { id: "open", when: "o > 0", n: 3, asks: [num("Health-based, any year, still open")] },
      { id: "lead", when: "lead IS NOT NULL", n: 4, asks: [num("Lead", "Lead")] },
      { id: "high lead", when: "lead > 0.015", n: 3, asks: [num("Lead", "Lead")] },
    ],
    rules: [
      "EPA's SDWA download (SDWIS). The violations file repeats a violation once per enforcement action: count distinct violation ids.",
      "Five years: the compliance period began in the five years that end with the file's quarter (SUBMISSIONYEARQUARTER). Health-based: IS_HEALTH_BASED_IND is Y. Still open: status Unaddressed or Addressed.",
      "Lead: the newest 90th percentile result (PB90) by sampling end date, in mg/L.",
    ],
  },
  opioid: {
    frame: `SELECT government_id, MAX(state) state FROM src_opioid_payments
      WHERE government_id IS NOT NULL AND match_status = 'matched' AND amount_kind <> 'projected'
      GROUP BY government_id`,
    context: [],
    tolerance: 0.5,
    strata: ["MN", "NY", "OH"].map((s) => ({
      id: s,
      when: `state = '${s}'`,
      n: 4,
      asks: [num("Total", "Total paid to this government so far, in dollars")],
    })),
    rules: [
      "Minnesota: the Attorney General's workbook, all settlement sheets, only rounds marked as received (blue headers), never projected ones.",
      "New York: the Attorney General's initial payments page, the first payment. Ohio: the distributor payment 1 list.",
    ],
  },
  property_tax: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') state,
        json_extract(j.value, '$[1]') tax, json_extract(j.value, '$[2]') jump,
        json_extract(j.value, '$[3]') earlier
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ property_tax }) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(property_tax?.governments ?? {}).map(([id, [state, now, before]]) => [
            id,
            [
              state,
              now?.[1] ?? now?.[2] ?? null,
              now && taxJumped(now, before) ? 1 : 0,
              before ? 1 : 0,
            ],
          ]),
        ),
      ),
    context: ["year"],
    strata: [
      ...Object.entries(TAX_STATES).map(([code, st]) => ({
        id: code,
        when: `state = '${code}' AND earlier = 1`,
        n: 12,
        asks: taxAsks(st, code !== "IA" && code !== "CT"),
      })),
      {
        id: "New York town",
        when: "state = 'NY' AND gov_type = 'township' AND earlier = 1",
        n: 6,
        asks: taxAsks(TAX_STATES.NY, true),
      },
      {
        id: "very different from the year before",
        when: "jump = 1 AND state IN ('NY', 'TX')",
        n: 8,
        asks: taxAsks(TAX_STATES.TX, true).slice(0, 2),
      },
      {
        id: "zero",
        when: "tax = 0 AND state IN ('NY', 'TX', 'MN')",
        n: 4,
        asks: taxAsks(TAX_STATES.MN, true).slice(0, 1),
      },
    ],
    rules: [
      "Use the state's own file: the New York Comptroller's workbook of the year, the Texas Comptroller's city or county workbook, Iowa's city levy rates, Connecticut's mill rates, Minnesota's certified levies.",
      "New York: the total levy column of the government's own sheet, and the full value tax rate. A town's total holds its fire protection and dependent districts, not separate fire districts.",
      "Texas: a city in several counties has one row for each in DETAIL; its total is its row in SUMMARY. Iowa: the Total City Levy line, not the farm land one. Connecticut: the town's own row, real and personal property, not a district's row.",
      "Two places can share a name in one state. Use the kind and the county the question gives; the file's county can be another one that a city reaches into.",
    ],
  },
  pensions: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') state,
        json_extract(j.value, '$[1]') plans
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ pensions }) =>
      JSON.stringify(
        Object.fromEntries(
          // Only a year with every amount is on the card.
          Object.keys(pensions?.governments ?? {}).flatMap((id) => {
            const facts = pensions && pensionFacts(pensions, id);
            const now = facts?.years[0];
            return facts && now ? [[id, [facts.state, now.plans.length]]] : [];
          }),
        ),
      ),
    context: ["year"],
    strata: [
      { id: "PA, one plan", when: "state = 'PA' AND plans = 1", n: 12, asks: PENSION_ASKS },
      { id: "PA, several plans", when: "state = 'PA' AND plans > 1", n: 16, asks: PENSION_ASKS },
      { id: "CT", when: "state = 'CT'", n: 16, asks: PENSION_ASKS },
      {
        id: "CA",
        when: "state = 'CA'",
        n: 16,
        asks: [
          {
            value: "Difference",
            question:
              "Net pension liability minus net pension asset over the governmental, enterprise and internal service funds, whole dollars; negative when the assets are larger",
            kind: "number",
            // The page says which way round in words; the reader answers with a sign.
            shown: (c) => {
              const m = /^(\$[\d,]+)(?: more (promised|set aside))?$/.exec(
                exactDetail("Difference")(c) ?? "",
              );
              return m ? `${m[2] === "set aside" ? "-" : ""}${m[1]}` : undefined;
            },
          },
        ],
      },
    ],
    rules: [
      "Use the state's own file: Pennsylvania Auditor General Table 1 of the report year, California's Net Pension Liability by city, Connecticut's municipal pension plans. Add up every plan of this government in that year, whatever its size.",
      "Leave out separate bodies such as authorities, regional police and councils of governments, even when they carry the government's name.",
      "Two places can share a name in one state. Use the kind and the county the question gives.",
    ],
  },
};

// ── Draw ──────────────────────────────────────────────────────────────────────────────────────

export interface NumbersDrawRow {
  stratum: string;
  government_id: string;
  k: number;
}

/** The seeded order: harness key lcg2 on the government's numeric id. */
const KEY = "lcg2" as const;

/** One statement, one scan: each kind of government ranked in the seeded order, its first n rows. */
export function numbersDrawSql(check: NumberCheck, seed: number): string {
  if (!isCheckSeed(seed)) throw new Error(`seed must be a positive integer: ${String(seed)}`);
  const s = check.strata;
  return `WITH f AS MATERIALIZED (${check.frame}),
    g AS (SELECT f.*, CAST(government_id AS INTEGER) gid FROM f),
    k AS (SELECT government_id, ${seedKeySql(KEY, "gid", seed)} k,
      ${s.map((x, i) => `COALESCE((${x.when}), 0) <> 0 w${i}`).join(", ")} FROM g),
    r AS (SELECT government_id, k,
      ${s.map((_, i) => `CASE WHEN w${i} THEN ROW_NUMBER() OVER (PARTITION BY w${i} ORDER BY k, government_id) END r${i}`).join(", ")} FROM k)
    SELECT government_id, k, ${s.map((_, i) => `r${i}`).join(", ")} FROM r
    WHERE ${s.map((x, i) => `r${i} <= ${x.n}`).join(" OR ")}`;
}

/** The statement's rows as one list per kind, checked against the seed. */
export function numbersDrawRows(
  check: NumberCheck,
  seed: number,
  rows: readonly Record<string, unknown>[],
): NumbersDrawRow[] {
  return check.strata.flatMap((s, i) => {
    const rank = (r: Record<string, unknown>) => r[`r${i}`] as number | null;
    const mine = rows
      .filter((r) => rank(r) !== null && rank(r)! <= s.n)
      .sort((a, b) => rank(a)! - rank(b)!);
    return mine.map((r, at) => {
      const id = String(r["government_id"]);
      const k = Number(r["k"]);
      if (rank(r) !== at + 1 || BigInt(k) !== seedKey(KEY, Number(id), seed))
        throw new Error(`${s.id}: row ${at + 1} (${id}) is not the seed's`);
      return { stratum: s.id, government_id: id, k };
    });
  });
}

// ── Sample and questions ──────────────────────────────────────────────────────────────────────

export interface NumbersSampleRow {
  n: number;
  dataset: string;
  stratum: string;
  government_id: string;
  value: string;
  kind: AnswerKind;
  tolerance: number;
  shown: string;
  question: NumbersQuestion;
}

/** What the reader sees. Built field by field, never from the card. */
export interface NumbersQuestion {
  n: number;
  dataset: string;
  government_id: string;
  government: string;
  type: string;
  state: string;
  county: string | null;
  ask: string;
  context: Record<string, Cell>;
}

export function numbersSample(
  dataset: string,
  drawn: readonly NumbersDrawRow[],
  shown: Readonly<Record<string, ShownNumber>>,
  startAt = 1,
): NumbersSampleRow[] {
  const check = checkOf(dataset);
  const turn = new Map<string, number>();
  const seen = new Set<string>();
  const out: NumbersSampleRow[] = [];
  for (const d of drawn) {
    const stratum = check.strata.find((s) => s.id === d.stratum)!;
    const i = turn.get(d.stratum) ?? 0;
    turn.set(d.stratum, i + 1);
    const ask = stratum.asks[i % stratum.asks.length]!;
    const s = shown[d.government_id];
    // Drawn from the tables, so the page must show it: a missing card is a finding, not a skip.
    if (!s?.card) throw new Error(`${dataset} ${d.government_id}: drawn, but the page has no card`);
    const text = ask.shown(s.card);
    if (text === undefined)
      throw new Error(`${dataset} ${d.government_id}: the card has no "${ask.value}"`);
    const key = `${d.government_id} ${ask.value}`;
    if (seen.has(key)) continue; // the same value drawn under two kinds counts once
    seen.add(key);
    const n = startAt + out.length;
    const row = s.rows[0] ?? {};
    out.push({
      n,
      dataset,
      stratum: d.stratum,
      government_id: d.government_id,
      value: ask.value,
      kind: ask.kind,
      tolerance: check.tolerance ?? 0,
      shown: text,
      question: {
        n,
        dataset,
        government_id: d.government_id,
        government: s.place.name,
        type: s.place.gov_type,
        state: s.place.state,
        county: s.place.county_name,
        ask: ask.question,
        context: Object.fromEntries(check.context.map((c) => [c, row[c] ?? null])),
      },
    });
  }
  return out;
}

function checkOf(dataset: string): NumberCheck {
  const c = NUMBER_CHECKS[dataset];
  if (!c)
    throw new Error(`no check for "${dataset}"; known: ${Object.keys(NUMBER_CHECKS).join(", ")}`);
  return c;
}

/** Questions that carry the value we show, by number: must be empty before a reader sees them. */
export function questionLeaks(rows: readonly NumbersSampleRow[]): number[] {
  return rows
    .filter((r) => {
      if (r.kind === "text") return false; // the question lists every possible tag
      const { ask, context, government } = r.question;
      const text = JSON.stringify([ask, context, government]);
      const plain = r.shown.replace(/[$,]/g, "");
      return (
        "shown" in r.question ||
        (plain.length > 2 && [r.shown, plain].some((x) => text.includes(x)))
      );
    })
    .map((r) => r.n);
}

// ── Compare ───────────────────────────────────────────────────────────────────────────────────

/** An answer the reader gives when the file has no line for the question. */
export const MISSING_ANSWER = "missing";
/** An answer the reader gives when the source cannot be read: not judged, listed. */
export const UNREADABLE_ANSWER = "unreadable";
const SHOWN_MISSING = /^(none listed|no result on file)$/i;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Both sides in one form: a number, an ISO date, folded text, or "missing". Null: not readable. */
export function canonicalAnswer(kind: AnswerKind, v: unknown): string | number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (s === "") return null;
  if (s.toLowerCase() === MISSING_ANSWER || SHOWN_MISSING.test(s)) return MISSING_ANSWER;
  if (kind === "text") return s.toLowerCase();
  if (kind === "i_of_n") {
    const m = /^([\d,]+) of ([\d,]+)$/.exec(s);
    return m ? `${Number(m[1]!.replace(/,/g, ""))} of ${Number(m[2]!.replace(/,/g, ""))}` : null;
  }
  if (kind === "date") {
    const words = /^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})$/.exec(s);
    const month = words ? MONTHS.indexOf(words[1]!.toLowerCase()) + 1 : 0;
    const iso = words
      ? `${words[3]}-${String(month).padStart(2, "0")}-${words[2]!.padStart(2, "0")}`
      : s;
    return /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(iso) ? iso : null;
  }
  const m = /^(-?)\$?(\d[\d,]*(?:\.\d+)?)(?: (?:mg\/L|homes?))?$/.exec(s);
  return m ? Number(`${m[1]}${m[2]!.replace(/,/g, "")}`) : null;
}

type Compared = Pick<NumbersSampleRow, "kind" | "shown" | "tolerance">;

export function answerMatches(row: Compared, answer: unknown): boolean {
  const [a, b] = [canonicalAnswer(row.kind, row.shown), canonicalAnswer(row.kind, answer)];
  if (a === null) throw new Error(`cannot compare the shown value "${row.shown}" (${row.kind})`);
  if (typeof a === "number" && typeof b === "number")
    return Math.abs(a - b) <= row.tolerance + 1e-9;
  return a === b;
}

/** A right answer changed by the smallest step the page shows, whatever the tolerance allows. */
export function alteredAnswer(row: Compared): string | number {
  const a = canonicalAnswer(row.kind, row.shown);
  if (a === MISSING_ANSWER) return row.kind === "number" ? 0 : "1 of 1";
  if (typeof a === "number") {
    const decimals = /\.(\d+)/.exec(row.shown)?.[1]?.length ?? 0;
    return Number((a + 10 ** -decimals).toFixed(decimals));
  }
  if (row.kind === "date") {
    const d = new Date(`${a}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  if (row.kind === "i_of_n") return String(a).replace(/^\d+/, (x) => String(Number(x) + 1));
  return a === "reported" ? "partly estimated" : "reported";
}

/** The built-in test: rows whose altered answer still passes. Anything here voids the check. */
export const alteredAnswersThatPass = (rows: readonly (Compared & { n: number })[]): number[] =>
  rows.filter((r) => answerMatches(r, alteredAnswer(r))).map((r) => r.n);

export interface NumbersRecordRow {
  n: number;
  dataset: string;
  stratum: string;
  government_id: string;
  value: string;
  shown: string;
  read: string;
  verdict: "correct" | "wrong" | "unreadable";
}

export function compareNumbers(
  rows: readonly NumbersSampleRow[],
  answers: readonly { n: number; answer: unknown }[],
): NumbersRecordRow[] {
  const passing = alteredAnswersThatPass(rows);
  if (passing.length)
    throw new Error(
      `the comparison cannot fail for ${passing.join(", ")}: an altered answer passed`,
    );
  const by = new Map<number, unknown>();
  for (const a of answers) {
    if (by.has(a.n)) throw new Error(`question ${a.n} is answered twice`);
    by.set(a.n, a.answer);
  }
  const open = rows.filter((r) => canonicalText(by.get(r.n)) === "").map((r) => r.n);
  if (open.length) throw new Error(`no answer for ${open.join(", ")}`);
  return rows.map((r) => {
    const read = canonicalText(by.get(r.n));
    const { n, dataset, stratum, government_id, value, shown } = r;
    const verdict =
      read.toLowerCase() === UNREADABLE_ANSWER
        ? "unreadable"
        : answerMatches(r, by.get(n))
          ? "correct"
          : "wrong";
    return { n, dataset, stratum, government_id, value, shown, read, verdict };
  });
}
const canonicalText = (v: unknown): string =>
  typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";

export function tallyNumbers(rows: readonly NumbersRecordRow[]) {
  const of = (rs: readonly NumbersRecordRow[]) => ({
    judged: rs.filter((r) => r.verdict !== "unreadable").length,
    correct: rs.filter((r) => r.verdict === "correct").length,
  });
  const ids = [...new Set(rows.map((r) => r.dataset))];
  return {
    ...of(rows),
    datasets: Object.fromEntries(ids.map((d) => [d, of(rows.filter((r) => r.dataset === d))])),
  };
}

/** Whether a committed record clears `dataset` for the public page. */
export function passingRecord(rows: readonly NumbersRecordRow[], dataset: string): boolean {
  const t = tallyNumbers(rows);
  const d = t.datasets[dataset];
  const ok = (x: { judged: number; correct: number }, min: number) =>
    x.judged >= min && x.correct / x.judged >= NUMBERS_CHECK_BAR;
  return d !== undefined && ok(t, NUMBERS_CHECK_MIN) && ok(d, NUMBERS_CHECK_MIN_PER_DATASET);
}

/** What one government's page shows for one dataset, from that dataset's own queries. */
export async function shownNumber(
  db: D1Database,
  dataset: NumberDataset,
  place: ShownNumber["place"],
  files: BundledFiles = {},
): Promise<ShownNumber> {
  const statements = dataset.statements(db, place);
  const results = statements.length ? await db.batch(statements) : [];
  const { sections, numbers } = readNumbers(db, place, results, files, [dataset]);
  return { place, card: numbers.cards[0] ?? null, rows: sections[0]?.rows ?? [] };
}

/** The same for several governments, by id; a government not in the directory is left out. */
export async function shownNumbers(
  db: D1Database,
  dataset: NumberDataset,
  ids: readonly string[],
  files: BundledFiles = {},
): Promise<Record<string, ShownNumber>> {
  const { results } = await db
    .prepare(
      `SELECT id, name, gov_type, state, county_name FROM governments
       WHERE is_active = 1 AND id IN (${ids.map(() => "?").join(", ")})`,
    )
    .bind(...ids)
    .all<ShownNumber["place"]>();
  const out: Record<string, ShownNumber> = {};
  for (const g of results)
    out[g.id] = await shownNumber(db, dataset, { ...g, name: displayName(g.name) }, files);
  return out;
}
