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
import type { BundledFiles, Cell, Row } from "./profile-section.js";
import { displayName } from "./public-site.js";
import { ELECTRIC_KEYS, electricFacts } from "./city-electric.js";
import { TRANSIT_KEYS, transitFacts } from "./city-transit.js";
import { californiaFacts, californiaLead } from "./california-returns.js";
import { INVESTMENT_ITEMS, NET_POSITION, investmentFacts } from "./census-pensions.js";
import { pensionFacts } from "./pensions.js";
import { TAX_STATES, taxJumped, type TaxState } from "./property-tax.js";
import { hudFacts } from "./hud-allocations.js";
import { libraryFacts, plainName } from "./libraries.js";
import { TURNOUT_CITY_BOARDS } from "./voter-turnout.js";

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
/** The state's own figures on the card of a Californian plan: a rate, or an amount, under its heading. */
const stateFigure = (label: string, question: string, kind = ""): NumberAsk => ({
  value: `State: ${label}${kind && `, ${kind}`}`,
  question: `${question}, or "not reported"`,
  kind: "number",
  shown: (c) => {
    const from = c.details.findIndex((d) => d.heading && d.label.includes("(State Controller"));
    const text = c.details.slice(from + 1).find((d) => d.label === label)?.value ?? undefined;
    if (!kind || text === undefined) return text;
    const part = text.split(", ").find((t) => t.endsWith(kind));
    return part ? part.replace(`% ${kind}`, "") : "Not reported";
  },
});
const STATE_ASKS = (["time", "dollar"] as const)
  .flatMap((kind) =>
    [1, 3, 5].map((n) =>
      stateFigure(
        n === 1 ? "Return over 1 year" : `Return over ${n} years, a year`,
        `California file: ${n}-year ${kind}-weighted rate of return of its plan, percent`,
        `${kind}-weighted`,
      ),
    ),
  )
  .concat(
    stateFigure(
      "Return over 1 year",
      "California file: annual money-weighted rate of return net of investment expense, percent",
      "money-weighted after investment costs",
    ),
    stateFigure("Investment costs", "California file: investment expense of its plan, dollars"),
    stateFigure(
      "Administration costs",
      "California file: administrative expenses of its plan, dollars",
    ),
  );
/** Its return in an older year, from the state's file for 2003 to 2016. */
const STATE_OLD_ASKS = (["time-weighted", "dollar-weighted"] as const).map(
  (kind): NumberAsk => ({
    value: `State: 2012, ${kind}`,
    question: `California file: 1-year ${kind} rate of return of its plan for the budget year ending in 2012, percent (in the older file a 0 is a blank), or "not reported"`,
    kind: "number",
    shown: (c) => {
      const from = c.details.findIndex((d) =>
        d.label.endsWith("return over 1 year, earlier years"),
      );
      const text = c.details.slice(from + 1).find((d) => d.label === "2012")?.value;
      const part = text?.split(", ").find((t) => t.endsWith(kind));
      return text == null ? undefined : part ? part.replace(`% ${kind}`, "") : "Not reported";
    },
  }),
);
/** California gives only the difference. The page says which way round in words, the reader with a sign. */
const caDifference = (label: string, when: string): NumberAsk => ({
  value: label,
  question: `Net pension liability minus net pension asset over the governmental, enterprise and internal service funds${when}, whole dollars; negative when the assets are larger`,
  kind: "number",
  shown: (c) => {
    const m = /^(\$[\d,]+)(?: more (promised|set aside))?$/.exec(exactDetail(label)(c) ?? "");
    return m ? `${m[2] === "set aside" ? "-" : ""}${m[1]}` : undefined;
  },
});
const CA_NOW = [caDifference("Difference", "")];
/** A year of the state's older file, on the card under "Earlier years". */
const CA_OLD = [caDifference("2018", ", for the budget year ending in 2018")];
/** A plan's line without its share of the total or its percent sign. */
const invested = (label: string, question: string): NumberAsk => ({
  value: label,
  question: `${question}, or "not reported"`,
  kind: "number",
  shown: (c) => exactDetail(label)(c)?.replace(/ \(.*\)$|%$/, ""),
});
const PLAN_ASKS = [
  invested("Total investments", "Total cash and investments of its own pension plan, dollars"),
  invested("Cash and short-term", "Cash and short-term investments of its plan, dollars"),
  invested("Long-term investments", "Long-term investments of its plan, dollars"),
  invested("Return for the year", "Money-weighted rate of return of its plan, percent"),
  invested("Investment costs", "Investment costs of its plan, dollars"),
  invested("Return the plan counts on", "Discount rate of its plan, percent"),
];
/** From the codes the card reads, so the reader is never sent to another line. */
const PLAN_CODES = [
  "total cash and investments",
  "cash and short-term",
  "long-term",
  "money-weighted rate of return",
  "investment costs",
  "discount rate",
]
  .map((name, i) => `${INVESTMENT_ITEMS[i]} ${name}`)
  .join(", ");
const GRANT_ASKS = [
  num("Awarded, net of cuts", "Direct federal grants awarded in the year, net of cuts (dollars)"),
  num("Grants with a change in the year", "How many different grants had an action in the year"),
];

/** HUD's own file, not USAspending's: drawn apart with `--only HUD` (scripts/numbers-check.mjs). */
const HUD_TOTAL = num(
  "HUD community grants set aside",
  "HUD's community grants set aside for this government, all programs added up (dollars)",
);
const HUD_WHOSE: NumberAsk = {
  value: "HUD HOME money is",
  question:
    "Is HUD's HOME amount for this government alone, or for a group of governments (a consortium) that it leads? Answer: own, or group",
  kind: "text",
  shown: (c) =>
    c.cautions.some((x) => x.includes("for a group of governments")) ? "group" : "own",
};
const hudProgram = (column: string, label: string): NumberAsk => ({
  value: `HUD ${column}`,
  question: `HUD's ${column} amount for this government (dollars)`,
  kind: "number",
  shown: (c) =>
    c.details.find((d) => d.label.startsWith("HUD ") && d.label.includes(`: ${label}`))?.value ??
    undefined,
});

const firstPlant = (label: string, question: string): NumberAsk => ({
  value: label,
  question,
  kind: "i_of_n",
  shown: detail(label),
});
const TURNOUT_ASKS = [
  num("People who voted", "How many people cast a ballot that was counted, November 5, 2024"),
  num("Registered voters", "How many people were registered and eligible to vote, in total"),
];
const LIBRARY_ASKS: NumberAsk[] = [
  {
    value: "Library",
    question:
      "The library this government runs: its name exactly as in the file. Answer missing if the file has none that is clearly its own",
    kind: "text",
    shown: detail("Library"),
  },
  num("Visits", "Library visits in the year"),
];
const ELECTRIC_ASKS: NumberAsk[] = [
  {
    value: "Utility",
    question:
      "The electric utility this government owns: its name exactly as in the file. Answer missing if the file has none that is clearly its own",
    kind: "text",
    shown: detail("Utility"),
  },
  num("Customers", "All customers who buy power from it (all states and parts A and B added up)"),
];
const TRANSIT_ASKS: NumberAsk[] = [
  {
    value: "Agency",
    question:
      "The transit agency that this government itself runs: its name exactly as in the file, the part after 'dba' included. Answer missing if the file has none that is clearly its own",
    kind: "text",
    shown: detail("Agenc"),
  },
  num("Trips", "Unlinked passenger trips in report year 2025, all kinds of service added up"),
];
const SEWAGE_ASKS = [
  num("Sewage plants", "How many active sewage plant permits this government holds"),
  num(
    "Plants over a pollution limit at least once",
    "How many of its sewage plants had an effluent (E90) violation in at least one of the 12 quarters",
  ),
];
const PLANT_ASKS = [
  firstPlant(
    "Quarters over a pollution limit",
    "At its plant with the most such quarters: how many of the 12 quarters had an effluent (E90) violation? Answer as X of 12, with your count for X",
  ),
  firstPlant(
    "Quarters with a late or missing report",
    "At its one plant: how many of the 12 quarters had a late or missing report (D80/D90)? Answer as X of 12, with your count for X",
  ),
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
        json_extract(j.value, '$[1]') awards, json_extract(j.value, '$[2]') departments,
        json_extract(j.value, '$[3]') hud
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ grants, hud }) => {
      const parts = new Set(grants?.in_parts);
      const rows = Object.entries(grants?.governments ?? {});
      /** Its programs, "alone" without a grants total, "group" for shared HOME money. */
      const listed = (id: string): string => {
        const h = hudFacts(hud, id);
        return h
          ? ` ${h.programs.map((p) => p.id).join(" ")} ${h.consortium ? "group " : ""}${grants?.governments[id] ? "" : "alone "}`
          : "";
      };
      return JSON.stringify(
        Object.fromEntries([
          ...Object.keys(hud?.governments ?? {}).map((id) => [id, [null, null, 0, listed(id)]]),
          ...rows.map(([id, t]) => [id, [t[0], t[1], parts.has(id) ? 1 : 0, listed(id)]]),
        ]),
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
      { id: "HUD county", when: "hud <> '' AND gov_type = 'county'", n: 14, asks: [HUD_TOTAL] },
      { id: "HUD city", when: "hud <> '' AND gov_type = 'municipal'", n: 18, asks: [HUD_TOTAL] },
      { id: "HUD town", when: "hud <> '' AND gov_type = 'township'", n: 16, asks: [HUD_TOTAL] },
      { id: "HUD and no total", when: "hud LIKE '% alone %'", n: 8, asks: [HUD_TOTAL] },
      {
        id: "HUD block grant",
        when: "hud LIKE '% CDBG %'",
        n: 8,
        asks: [hudProgram("CDBG", "Community Development Block Grant")],
      },
      {
        id: "HUD housing",
        when: "hud LIKE '% HOME %'",
        n: 8,
        asks: [hudProgram("HOME", "HOME, for affordable housing")],
      },
      { id: "HUD group", when: "hud LIKE '% group %'", n: 14, asks: [HUD_WHOSE] },
      {
        id: "HUD no group",
        when: "hud LIKE '% HOME %' AND hud NOT LIKE '% group %'",
        n: 10,
        asks: [HUD_WHOSE],
      },
      {
        id: "HUD homelessness and AIDS",
        when: "hud LIKE '% ESG %' AND hud LIKE '% HOPWA %'",
        n: 8,
        asks: [
          hudProgram("ESG", "Emergency Solutions Grants"),
          hudProgram("HOPWA", "Housing for people with AIDS"),
        ],
      },
    ],
    // The page shows whole dollars; the files hold cents.
    tolerance: 0.5,
    rules: [
      "Use the USAspending file of the year's grant actions (award types 02 to 05). Add up federal_action_obligation over the rows whose recipient is this government or a department of it; count different assistance_award_unique_key values. The sum can be zero or negative: write it with its minus sign.",
      "Names are free text: CITY OF X, X CITY OF, X, CITY OF and X COUNTY BOARD OF COMMISSIONERS are the government itself. All rows of one recipient_uei are one recipient.",
      "Leave out separate bodies, even when their recorded parent is this government: housing authorities and commissions, other authorities, districts, schools, colleges, hospitals, libraries, companies, charities, water and other utility boards, airport boards, planning commissions, volunteer fire companies, joint city-county bodies, Louisiana sheriffs, tribes and regional councils.",
      "A department counts when its name holds this government's name, or when its recorded parent is this government: police, aviation, transit, health, a county attorney, a county human services or health care agency.",
      "A town and a village or city can share a name in one county. Use the kind of government the name states.",
      "HUD questions: use HUD's list of formula allocations (one row per grantee; CDBG, RHP, HOME, ESG, HOPWA and HTF are the programs). In New York and Michigan it writes Town or Twp for a town or township; a bare name is the city or village, unless only a town or township has that name. A merged city and county has one government. A city's own row and the row of a group it leads both count as its own. CNSRT is filled when the HOME amount is for a consortium the grantee leads. Answer missing when the list does not name this government.",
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
  turnout: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') area,
        json_extract(j.value, '$[1]') inactive
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    // Only counts the card shows: a held or missing one has nothing to compare.
    frameInput: ({ turnout }) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(turnout?.governments ?? {})
            .filter(
              ([id, t]) =>
                !turnout?.held[id] && typeof t[0] === "number" && typeof t[1] === "number",
            )
            .map(([id, t]) => [
              id,
              [
                id in TURNOUT_CITY_BOARDS ? "board" : t[5].length > 1 ? "parts" : "one",
                typeof t[3] === "number" ? 1 : 0,
              ],
            ]),
        ),
      ),
    context: [],
    strata: [
      { id: "county", when: "gov_type = 'county' AND area = 'one'", n: 20, asks: TURNOUT_ASKS },
      { id: "city", when: "gov_type = 'municipal' AND area = 'one'", n: 24, asks: TURNOUT_ASKS },
      { id: "town", when: "gov_type = 'township' AND area = 'one'", n: 30, asks: TURNOUT_ASKS },
      {
        id: "inactive",
        when: "inactive = 1 AND area = 'one'",
        n: 14,
        asks: [num("Of those, inactive", "How many registered voters were inactive")],
      },
      { id: "own election board", when: "area = 'board'", n: 8, asks: TURNOUT_ASKS },
      { id: "rows added up", when: "area = 'parts'", n: 8, asks: TURNOUT_ASKS },
      {
        id: "merged city and county",
        when: `government_id IN (${Object.keys(NBI_MERGED_GOVERNMENTS)
          .map((x) => `'${x}'`)
          .join(", ")})`,
        n: 6,
        asks: TURNOUT_ASKS,
      },
    ],
    rules: [
      "Use the EAC's 2024 Election Administration and Voting Survey file: one row per election jurisdiction. A1a is all registered and eligible voters, A1b active, A1c inactive, F1a all voters whose ballot was counted. The codebook names every column.",
      "Find the government's own row by its name, state and county. FIPSCode is ten digits when padded with zeros on the left: state, county, then town. It can be wrong, so the name decides.",
      "Most states report by county. Connecticut, Maine, Massachusetts, New Hampshire, Rhode Island, Vermont and Wisconsin report by city and town. Wisconsin names each row with its kind and county: the Town of X is not the Village of X.",
      "A city merged with its county takes the county's row. Some cities have a row of their own beside their county's (Chicago, Rockford): use the city's row for the city and the county's row for the county, and add nothing.",
      "A city split into wards has one row per ward: add them up. New York City is the sum of its five counties.",
      "Copy the counts as they are, also when they look odd.",
    ],
  },
  libraries: {
    frame: `SELECT j.key government_id, g.gov_type, g.name, json_extract(j.value, '$[0]') own_name,
        json_extract(j.value, '$[1]') lent, json_extract(j.value, '$[2]') spent, json_extract(j.value, '$[3]') local,
        json_extract(j.value, '$[4]') libraries
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    // Only libraries that reported their visits: a missing number has nothing to compare.
    frameInput: ({ libraries }) =>
      JSON.stringify(
        Object.fromEntries(
          Object.keys(libraries?.governments ?? {}).flatMap((id) => {
            const f = libraryFacts(libraries!, id)!;
            const has = (n: "lent" | "spent" | "local"): 0 | 1 =>
              typeof f.numbers[n] === "number" ? 1 : 0;
            return typeof f.numbers.visits === "number"
              ? [
                  [
                    id,
                    [
                      plainName(f.names[0]!),
                      has("lent"),
                      has("spent"),
                      has("local"),
                      f.names.length,
                    ],
                  ],
                ]
              : [];
          }),
        ),
      ),
    context: [],
    strata: [
      { id: "county", when: "gov_type = 'county' AND libraries = 1", n: 14, asks: LIBRARY_ASKS },
      { id: "city", when: "gov_type = 'municipal' AND libraries = 1", n: 16, asks: LIBRARY_ASKS },
      { id: "town", when: "gov_type = 'township' AND libraries = 1", n: 16, asks: LIBRARY_ASKS },
      {
        id: "not named for its place",
        when: "libraries = 1 AND instr(own_name, upper(substr(name, instr(name, ' OF ') + 4))) = 0",
        n: 14,
        asks: LIBRARY_ASKS,
      },
      {
        id: "lent",
        when: "lent = 1 AND libraries = 1",
        n: 10,
        asks: [
          num("Books and other physical items lent", "Physical items lent in the year (PHYSCIR)"),
        ],
      },
      {
        id: "spent",
        when: "spent = 1 AND libraries = 1",
        n: 10,
        asks: [num("Spent to run it", "Total operating spending, in dollars (TOTOPEXP)")],
      },
      {
        id: "local money",
        when: "local = 1 AND libraries = 1",
        n: 10,
        asks: [
          num(
            "Income from local government",
            "Operating revenue from local government, in dollars (LOCGVT)",
          ),
        ],
      },
      {
        id: "several added up",
        when: "libraries > 1",
        n: 4,
        asks: [
          num("Visits", "Visits in the year to all the libraries this government runs, added up"),
        ],
      },
    ],
    rules: [
      "Use the FY 2024 Public Libraries Survey, the file of library systems (PLS_FY24_AE_pud24i.csv): one row per library system. The guide names every column.",
      "Find the library that this government itself runs. C_LEGBAS is the legal basis: CI is a city, town or township, CO a county. Any other basis (a district, a school district, a nonprofit, several governments) is not this government's own.",
      "LSAGEOID says whom a library serves, not who runs it, and can be another town's code. Look at the library's name, its city (CITY), its county (CNTY) and the legal basis together.",
      "A township and a city can share a name in one county. Say missing when you cannot tell whose library it is.",
      "A flag column (F_...) that starts with R or E means the library reported the number. Any other flag means the survey's authors filled it in: then answer missing.",
      "Copy the numbers as they are, also when they look odd.",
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
      "Texas counties: skip a year whose total counts one part of the rate twice, and use the year before it. The signs: the total is over 1.35 times the voter-approval rate, and the FMFC rate (alone, or with road and bridge) equals the general fund rate, or the general fund's M&O and I&S rates are equal.",
      "Two places can share a name in one state. Use the kind and the county the question gives; the file's county can be another one that a city reaches into.",
    ],
  },
  pensions: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') state,
        json_extract(j.value, '$[1]') plans, json_extract(j.value, '$[2]') has_2018
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ pensions }) =>
      JSON.stringify(
        Object.fromEntries(
          // Only a year with every amount is on the card.
          Object.keys(pensions?.governments ?? {}).flatMap((id) => {
            const facts = pensions && pensionFacts(pensions, id);
            const now = facts?.years[0];
            const old = facts?.years.slice(1).some((y) => y.year === 2018) ? 1 : 0;
            return facts && now ? [[id, [facts.state, now.plans.length, old]]] : [];
          }),
        ),
      ),
    context: ["year"],
    strata: [
      { id: "PA, one plan", when: "state = 'PA' AND plans = 1", n: 16, asks: PENSION_ASKS },
      { id: "PA, several plans", when: "state = 'PA' AND plans > 1", n: 22, asks: PENSION_ASKS },
      { id: "CT", when: "state = 'CT'", n: 20, asks: PENSION_ASKS },
      {
        id: "CA, city",
        when: "state = 'CA' AND gov_type <> 'county'",
        n: 20,
        asks: CA_NOW,
      },
      {
        id: "CA, county",
        when: "state = 'CA' AND gov_type = 'county'",
        n: 20,
        asks: CA_NOW,
      },
      {
        id: "CA, city, 2018",
        when: "state = 'CA' AND gov_type <> 'county' AND has_2018 = 1",
        n: 20,
        asks: CA_OLD,
      },
      {
        id: "CA, county, 2018",
        when: "state = 'CA' AND gov_type = 'county' AND has_2018 = 1",
        n: 20,
        asks: CA_OLD,
      },
    ],
    rules: [
      "Use the state's own file: Pennsylvania Auditor General Table 1 of the report year, California's Net Pension Asset and Liability of cities or of counties for those years, Connecticut's municipal pension plans. Add up every plan of this government in that year, whatever its size.",
      "Leave out separate bodies such as authorities, regional police and councils of governments, even when they carry the government's name.",
      "Two places can share a name in one state. Use the kind and the county the question gives.",
    ],
  },
  pension_investments: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') plans,
        json_extract(j.value, '$[1]') missing, json_extract(j.value, '$[2]') bodies,
        json_extract(j.value, '$[3]') state_plans, json_extract(j.value, '$[4]') has_2012
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ census_pensions: file, california_returns }) => {
      const state = Object.keys(california_returns?.governments ?? {});
      const ids = new Set([...Object.keys(file?.governments ?? {}), ...state]);
      return JSON.stringify(
        Object.fromEntries(
          [...ids].flatMap((id) => {
            const f = file ? investmentFacts(file, id) : null;
            const ca = california_returns ? californiaFacts(california_returns, id) : null;
            const alone = ca && californiaLead(ca);
            if (!f && !alone) return [];
            const missing = f?.own.some((p) => !p.year || p.year.includes(null)) ? 1 : 0;
            const old = ca?.plans[0]?.earlier.some((y) => y[0] <= 2012) ? 1 : 0;
            return [
              [
                id,
                [
                  f?.now ? f.own.length : 0,
                  missing,
                  f?.bodies.length ?? 0,
                  ca?.plans.length ?? 0,
                  old,
                ],
              ],
            ];
          }),
        ),
      );
    },
    context: [],
    strata: [
      { id: "one plan, all given", when: "plans = 1 AND missing = 0", n: 24, asks: PLAN_ASKS },
      { id: "one plan, some missing", when: "plans = 1 AND missing = 1", n: 30, asks: PLAN_ASKS },
      {
        id: "several plans",
        when: "plans > 1",
        n: 18,
        asks: [
          num("Total of the plans", "Reported total cash and investments over its plans, dollars"),
          {
            value: "Plans with a reported total",
            question:
              "Its own plans with a reported total, and its own plans in all (as 'I of N'). In all: the plans in that year's survey, and any in the last full count (2017 or 2022) before it",
            kind: "i_of_n",
            shown: exactDetail("Plans with a reported total"),
          },
        ],
      },
      {
        id: "only a separate body's plan",
        when: "plans = 0 AND bodies = 1",
        n: 8,
        asks: [
          {
            ...PLAN_ASKS[0]!,
            question:
              "Total cash and investments of the hospital, utility, school or similar plan under this government, dollars",
          },
        ],
      },
      { id: "California, state's files", when: "state_plans = 1", n: 36, asks: STATE_ASKS },
      {
        id: "California, 2012",
        when: "state_plans = 1 AND has_2012 = 1",
        n: 30,
        asks: STATE_OLD_ASKS,
      },
    ],
    rules: [
      "A question that begins with 'California file' is about the State Controller's files only (ca-returns*.csv, ca-additions.csv, ca-deductions.csv), all others about the Census files only. Take the plan that this city or county runs. For these questions only: the year, unless the question gives one, is the newest with any return for that plan; a blank, NULL or a cost of 0 is not reported.",
      "Use the Census Bureau's unit files of the Annual Survey of Public Pensions, one row for each plan and item: Year|Name|Plan id|State|Type|Item|Value|Edit flag|Source flag|Weight. Type 1 is a county, 2 a city or village, 3 a town or township. For 2020 use the workbook, because the text file repeats 2019.",
      "Whose a plan is: the plan lists give its number (first column, last six digits are the plan id) and the government's id: state 2 digits, type 1, county 3, government 3, then the plan's own digits.",
      `Items: ${PLAN_CODES}. Check each code and flag in the layout document.`,
      "A value counts as reported only without an imputation flag. Not reported: source flag I, or edit flag A, C, G, M or W, or no value, or no flags at all (a 0 without flags is an unanswered line). Where one of total, cash and long-term is a sum (source flag A), it is reported only when the other two are reported themselves and make it up. A discount rate of 0 is not reported.",
      `A total that the same plan and year contradicts is left out, with its cash and long-term parts: answer "missing". That is a total of $0, or under half or over twice of the plan's net position (${NET_POSITION}, when reported and above 0); a net position that is 1,000 times smaller is only in thousands and contradicts nothing. A $0 total is also left out when the plan reports an amount above 0 in another year from 2017 on.`,
      "Two plans with the same total to the dollar in one year may be one fund: count the amount once, and both plans as reported. One plan can stand under two numbers with the same name (a note in brackets aside): then it is one plan.",
      "The year: the newest survey, from the last full count (2022) on, in which the largest share of the government's own plans has a reported total that is not left out. If no year from 2022 on has one, the same among the years 2017 to 2021. Write the year you used in your note.",
      "Own plans leave out those of a hospital, utility, transit, library, school board or similar body, and those of several governments together (a regional or area police force, a police commission).",
    ],
  },
  electric: {
    frame: `SELECT j.key government_id, g.gov_type, g.name, json_extract(j.value, '$[0]') own_name,
        json_extract(j.value, '$[1]') short, json_extract(j.value, '$[2]') homes,
        json_extract(j.value, '$[3]') minutes, json_extract(j.value, '$[4]') listed
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    // Only utilities that gave their customers: a missing number has nothing to compare.
    frameInput: ({ electric }) => {
      const listed = new Set(Object.values(ELECTRIC_KEYS));
      return JSON.stringify(
        Object.fromEntries(
          Object.keys(electric?.governments ?? {}).flatMap((id) => {
            const f = electricFacts(electric, id)!;
            return f.customers === null
              ? []
              : [
                  [
                    id,
                    [
                      plainName(f.name),
                      f.short_form ? 1 : 0,
                      f.homes,
                      f.minutes_out,
                      listed.has(id) ? 1 : 0,
                    ],
                  ],
                ];
          }),
        ),
      );
    },
    context: [],
    strata: [
      { id: "city", when: "gov_type = 'municipal' AND short = 0", n: 14, asks: ELECTRIC_ASKS },
      {
        id: "small city",
        when: "gov_type = 'municipal' AND short = 1",
        n: 18,
        asks: ELECTRIC_ASKS,
      },
      { id: "county or town", when: "gov_type <> 'municipal'", n: 16, asks: ELECTRIC_ASKS },
      {
        id: "another name",
        when: "instr(own_name, ' OF ') = 0 AND listed = 0",
        n: 18,
        asks: ELECTRIC_ASKS,
      },
      { id: "read one by one", when: "listed = 1", n: 6, asks: ELECTRIC_ASKS },
      {
        id: "homes",
        when: "homes >= 100",
        n: 12,
        asks: [
          num(
            "Average home bill, per month",
            "Average bill of a residential customer per month: residential revenue / residential customers / 12, in dollars and cents",
          ),
          num("Homes among them", "Residential customers"),
        ],
      },
      {
        id: "price",
        when: "1",
        n: 8,
        asks: [
          num(
            "Average price for all customers, cents per kilowatt-hour",
            "Total revenue / total sales, in cents per kilowatt-hour, two decimals",
          ),
          num(
            "Paid for power by all customers",
            "Total revenue, in dollars (the file gives thousands)",
          ),
        ],
      },
      {
        id: "time without power",
        when: "minutes IS NOT NULL",
        n: 8,
        asks: [
          num(
            "Minutes without power, average customer",
            "SAIDI for all events, major event days included, rounded to a whole minute (IEEE standard, else the other standard)",
          ),
        ],
      },
    ],
    rules: [
      "Use form EIA-861 for 2025. Sales_Ult_Cust_2025.xlsx has the larger utilities (count Parts A and B, not C or D, and add up a utility's states), Short_Form_2025.xlsx the small ones, Reliability_2025.xlsx the time without power, Service_Territory_2025.xlsx the counties each utility serves.",
      "Find the utility that this government itself owns. Its Ownership is Municipal, and its name begins with the government's name or is well known to be its own. Check the state and the counties served against the government's county.",
      "Power districts, ports, tribes, cooperatives, companies and utilities that several governments share are not this government's own.",
      "A town and a village or city can share a name in one county. The form often writes City for a town or village: use the government that fits the name best, and say missing when you cannot tell.",
      "A dot means the utility gave no answer.",
    ],
  },
  transit: {
    frame: `SELECT j.key government_id, g.gov_type, g.name, json_extract(j.value, '$[0]') cost,
        json_extract(j.value, '$[1]') fares, json_extract(j.value, '$[2]') before,
        json_extract(j.value, '$[3]') trips, json_extract(j.value, '$[4]') listed
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    // Only agencies that gave their trips: a missing number has nothing to compare.
    frameInput: ({ transit }) => {
      const listed = new Set(Object.values(TRANSIT_KEYS));
      return JSON.stringify(
        Object.fromEntries(
          Object.keys(transit?.governments ?? {}).flatMap((id) => {
            const f = transitFacts(transit, id)!;
            const before = f.before.some((y) => y.trips !== null);
            return f.trips === null || f.reports > 1
              ? []
              : [[id, [f.cost, f.fares, before ? 1 : 0, f.trips, listed.has(id) ? 1 : 0]]];
          }),
        ),
      );
    },
    context: [],
    strata: [
      { id: "city", when: "gov_type = 'municipal' AND trips >= 50000", n: 18, asks: TRANSIT_ASKS },
      {
        id: "small city service",
        when: "gov_type = 'municipal' AND trips < 50000",
        n: 18,
        asks: TRANSIT_ASKS,
      },
      { id: "county", when: "gov_type = 'county'", n: 20, asks: TRANSIT_ASKS },
      { id: "town or township", when: "gov_type = 'township'", n: 10, asks: TRANSIT_ASKS },
      { id: "read one by one", when: "listed = 1", n: 10, asks: TRANSIT_ASKS },
      {
        id: "money",
        when: "cost IS NOT NULL AND fares IS NOT NULL",
        n: 10,
        asks: [
          num("Cost to run it", "Total operating expenses in report year 2025, dollars"),
          num("Fares collected", "Fare revenues earned in report year 2025, dollars"),
          num("Hours of service", "Vehicle revenue hours in report year 2025"),
        ],
      },
      {
        id: "years before",
        when: "before = 1",
        n: 8,
        asks: [2022, 2024].map((year) =>
          num(`Trips in ${year}`, `Unlinked passenger trips in report year ${year}`),
        ),
      },
    ],
    rules: [
      "Use the two files of the National Transit Database. ntd-metrics-ekg5-frzt.csv has one row per agency, year and kind of service (organization_type, unlinked_passenger_trips, total_operating_expenses, fare_revenues_earned, vehicle_revenue_hours): add up the kinds of service. ntd-agency-totals-ectq-t3k3.csv has each agency's own totals, one row per field and year, by ntd_id.",
      "Find the agency that this government itself runs. Its organization_type is 'City, County or Local Government Unit or Department of Transportation'. Check the state and the agency's city against the government's county.",
      "Authorities, transit districts, councils on aging, nonprofits and agencies that several governments share are not this government's own.",
      "A city, a town, a township and a county can share a name: use the government that fits the name best, and say missing when you cannot tell.",
      "If the two files give different numbers for a year, or the total is empty, answer missing. A 0 is a number.",
    ],
  },
  sewage: {
    frame: `SELECT j.key government_id, g.gov_type, json_extract(j.value, '$[0]') plants,
        json_extract(j.value, '$[1]') over, json_extract(j.value, '$[2]') late,
        json_extract(j.value, '$[3]') utility
      FROM json_each(?1) j JOIN governments g ON g.id = j.key AND g.is_active = 1`,
    frameInput: ({ wastewater }) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(wastewater?.governments ?? {}).map(([id, plants]) => [
            id,
            [
              plants.length,
              plants[0]?.[3] ?? 0,
              plants[0]?.[4] ?? 0,
              plants.some((p) => p[5] === 2) ? 1 : 0,
            ],
          ]),
        ),
      ),
    context: ["first_month", "last_month"],
    strata: [
      { id: "city", when: "gov_type = 'municipal' AND utility = 0", n: 38, asks: SEWAGE_ASKS },
      { id: "county", when: "gov_type = 'county' AND utility = 0", n: 18, asks: SEWAGE_ASKS },
      { id: "township", when: "gov_type = 'township' AND utility = 0", n: 14, asks: SEWAGE_ASKS },
      { id: "utility", when: "utility = 1", n: 14, asks: SEWAGE_ASKS },
      { id: "several", when: "plants > 2 AND utility = 0", n: 14, asks: SEWAGE_ASKS },
      { id: "over", when: "over > 0", n: 16, asks: [PLANT_ASKS[0]!] },
      { id: "late", when: "plants = 1 AND late > 0", n: 11, asks: [PLANT_ASKS[1]!] },
    ],
    rules: [
      "Use EPA's ICIS-NPDES files. Count permits in ICIS_PERMITS.csv with PERMIT_TYPE_CODE NPD, PERMIT_STATUS_CODE EFF, ADC or EXP, an id of two letters and seven digits, and FACILITY_TYPE_INDICATOR POTW, or NON-POTW with primary SIC 4952. Read only rows with VERSION_NMBR 0: that is the current version, and higher numbers are past terms.",
      "PERMIT_NAME is the permit holder. ICIS_FACILITIES.csv gives the plant's name, county, city, ZIP and owner type. The county is sometimes wrong: when the ZIP and city point to another county with a government of that name, use that one. Names are free text: X, CITY OF; X (V) is the village of X in New York; X BORO; X CO BRD COMM is the county. A city's Census name can differ a little: Lincoln, Kansas is LINCOLN CENTER.",
      "The holder may be only a plant's name (GRAYSON STP). Then look at the permit's past versions, newest first: the first PERMIT_NAME that is not just a plant's name is the holder. If there is none, the plant belongs to the city or town of that name in the plant's county, unless the name says it is a district, a school, a company or another body.",
      "Count a utility, water board or authority that carries only this government's own name (X Utilities Board, X BORO MUNI AUTH). Leave out regional, joint and area bodies, numbered or named districts, sheriffs, schools and companies. One exception: in Ohio, X County Sewer District (X CO SD) is the county's own, run by its commissioners (Ohio Revised Code 6117.01), unless the holder's name says regional, water and sewer, or a number.",
      "Leave out storm water (MS4) and sewer pipe or overflow permits with no plant, and drinking water plants, landfills and pools (primary SIC 4941, 4953, 7999). EPA also codes a few of these, and other sites such as a zoo, a power station or a vehicle yard, as sewage: leave them out by name. WTP alone is not enough, since New Jersey, New York and Pennsylvania use it for sewage plants.",
      "NPDES_QNCR_HISTORY.csv has one row per permit and quarter. YEARQTR is a federal fiscal quarter: 20241 is October to December 2023. Count the 12 quarters 20241 to 20264. NUME90Q above 0: over a limit. NUMD8090Q above 0: a late or missing report. No row means none.",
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
const SHOWN_MISSING = /^(none listed|no result on file|not reported|left out, see the notes)$/i;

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
