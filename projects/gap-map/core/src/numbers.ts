/**
 * "The numbers" on a government's page: one registry entry per dataset (NUMBER_DATASETS). An entry
 * holds everything a dataset needs: the queries it reads, the section it fills in the api and the
 * download, and the card the page shows (one plain sentence with its period, source and basis,
 * then details and cautions). The page draws whatever the registry returns, so a new dataset is a
 * new entry here plus its columns in SECTION_DOCS, never a hand-written section.
 *
 * Every card says when, from where and how sure (`basis`): reported, estimated by Census, an EPA
 * record, or worked out by the publisher. A dataset with nothing to show goes to `missing` with
 * the reason; it is never shown as zero.
 * @module
 */
import {
  CENSUS_EMPLOYMENT_DISCLAIMER,
  CENSUS_EMPLOYMENT_SOURCES,
  employmentFlagKind,
  isCensusEmploymentSource,
  isEmploymentFlag,
} from "./census-employment.js";
import { CENSUS_FINANCE_CAUTION, fiscalYearEnded, listedFinanceDollars } from "./census-finance.js";
import { EPA_WATER_AS_OF, LEAD_ACTION_LEVEL_MG_L, windowStart } from "./epa-water.js";
import {
  WASTEWATER_LABEL,
  type PlantFacts,
  fiscalQuarterEnd,
  wastewaterFacts,
} from "./epa-wastewater.js";
import { displayName } from "./display-name.js";
import {
  TOWN_STATES,
  TURNOUT_CITY_BOARDS,
  TURNOUT_LABEL,
  TURNOUT_PAGE_URL,
  TURNOUT_STATE_NOTES,
  turnoutFacts,
  type Answer,
  type TurnoutBundle,
  type NotGiven,
} from "./voter-turnout.js";
import { GRANTS_LABEL, GRANTS_PAGE_URL, grantFacts } from "./federal-grants.js";
import { HUD_LABEL, HUD_PAGE_URL, hudFacts, type HudFacts } from "./hud-allocations.js";
import {
  ELECTRIC_LABEL,
  ELECTRIC_PAGE_URL,
  ELECTRIC_RELEASED,
  electricFacts,
} from "./city-electric.js";
import { TRANSIT_LABEL, TRANSIT_PAGE_URL, transitFacts, type TransitMark } from "./city-transit.js";
import { LIBRARY_LABEL, LIBRARY_PAGE_URL, libraryFacts, type LibraryAnswer } from "./libraries.js";
import { NBI_LABEL, NBI_PAGE_URL, bridgeFacts, type BridgeFacts } from "./nbi.js";
import {
  CENSUS_PENSIONS,
  investmentFacts,
  type InvestmentTotal,
  type InvestmentYear,
} from "./census-pensions.js";
import {
  CALIFORNIA_ODD_RETURN,
  CALIFORNIA_RETURNS,
  CALIFORNIA_RETURNS_NEWER,
  californiaFacts,
  californiaLead,
  oneYear,
  returnKinds,
  yearRuns,
  type CaliforniaReturnsBundle,
} from "./california-returns.js";
import {
  PENSION_STATES,
  isPensionState,
  pensionFacts,
  type PensionPlan,
  type PensionState,
  type PensionYear,
} from "./pensions.js";
import { TAX_STATES, isTaxState, taxFacts, type TaxPoint, type TaxState } from "./property-tax.js";
import { fetchedDay } from "./state-file-match.js";
import { OPIOID_SETTLEMENTS, OPIOID_SOURCES, isOpioidSource } from "./opioid-payments.js";
import {
  day,
  rowsOf,
  section,
  stateName,
  type BundledFiles,
  type NumberSectionId,
  type Row,
  type Section,
} from "./profile-section.js";

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────

/** How a card's figures came about, and the word its tag shows. */
export const NUMBER_BASIS = {
  reported: "Reported",
  partly_estimated: "Partly estimated",
  estimated: "Estimated",
  census_record: "Census record",
  epa_record: "EPA record",
  federal_record: "Federal record",
  calculated: "Calculated",
} as const;
export type NumberBasis = keyof typeof NUMBER_BASIS;

export interface NumberPlace {
  id: string;
  /** The name as the page shows it. */
  name: string;
  gov_type: string;
  state: string;
}

/** A line under "Show details"; a `heading` line starts a group and has no value. */
export interface NumberDetail {
  label: string;
  value: string | null;
  url?: string;
  heading?: true;
}

export interface NumberCard {
  id: string;
  /** The section (api, download, reports, page anchor) with the same rows. */
  section: NumberSectionId;
  label: string;
  basis: NumberBasis;
  basis_label: string;
  headline: string;
  period: string;
  source: { label: string; url: string };
  /** The sentence and source "Copy with source" copies; the page adds its own address. */
  citation: string;
  details: NumberDetail[];
  cautions: string[];
}

export interface NumbersBlock {
  intro: string;
  cards: NumberCard[];
  missing: { id: string; section: NumberSectionId; label: string; why: string }[];
  /** Statements a publisher asks to travel with its data, word for word, for the cards shown. */
  source_cautions: { source: string; statements: string[] }[];
}

type CardBody = Omit<NumberCard, "id" | "section" | "label" | "basis_label">;
interface Read {
  section: Section;
  /** Null when there is nothing to show; the section's `checked` (or `why`) says so. */
  card: CardBody | null;
  why?: string;
}

export interface NumberDataset {
  id: string;
  section: NumberSectionId;
  label: string;
  /** The queries it needs, run in the profile's one batch; none for a file shipped with the api. */
  statements(db: D1Database, place: NumberPlace): D1PreparedStatement[];
  /** The results of those queries, in the same order. */
  read(results: readonly unknown[], place: NumberPlace, files: BundledFiles): Read;
  source_caution?: { source: string; statements: readonly string[] };
  /** The stored file it reads (stored-files.ts). Without the file it leaves no trace on the page. */
  storedFile?: keyof BundledFiles;
}

// ── Words ─────────────────────────────────────────────────────────────────────────────────────

const count = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${count(n)} ${n === 1 ? one : many}`;
/** Whole dollars: "$1,308,150,000". */
export function usd(n: number): string {
  const r = Math.round(n);
  return `${r < 0 ? "-" : ""}$${count(Math.abs(r))}`;
}
/** Dollars for a headline: "$1.31 billion", "$197 million", "$5.2 million", "$84,000". */
export function shortUsd(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 999_500_000) return `${sign}$${(a / 1e9).toFixed(2)} billion`;
  if (a >= 99_950_000) return `${sign}$${Math.round(a / 1e6)} million`;
  if (a >= 1_000_000) return `${sign}$${(a / 1e6).toFixed(1)} million`;
  return usd(n);
}
const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
/** "2023-12-31" → "Dec 31, 2023"; "2026-03" → "Mar 2026"; "2023" stays. */
export function periodText(d: string): string {
  const [y = "", m, dd] = d.split("-");
  const month = m ? (MONTHS[Number(m) - 1]?.slice(0, 3) ?? "") : "";
  return month ? (dd ? `${month} ${Number(dd)}, ${y}` : `${month} ${y}`) : y;
}
const longMonth = (d: string): string => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What to call the government in a sentence: "the city", "the county", "the town". */
export function placeWord(place: Pick<NumberPlace, "name" | "gov_type">): string {
  const m = /^(city|town|village|borough|township|county|parish)\b(?! and\b)/i.exec(place.name);
  if (m) return `the ${m[1]!.toLowerCase()}`;
  if (place.gov_type === "county") return "the county";
  return place.gov_type === "township" ? "the township" : "the government";
}

const NONE_LISTED = "None listed";
const listed = (n: number | null): string => (n === null ? NONE_LISTED : usd(n));
/** Every query joins source_snapshots as `s` for the file a row came from. */
const FILE = "s.source, s.source_url, s.bytes, s.fetched_at";
interface FileRow {
  source: string;
  source_url: string;
  bytes: number;
  fetched_at: string;
}

// ── Money (Census of Governments and Annual Survey, finances) ─────────────────────────────────

/** Shown when an amount is null: a missing Census line, which the page must not call $0. */
export const FINANCE_NOT_LISTED_NOTE =
  "Not listed: Census's file has no amount for this item. It may be zero, or it may be missing.";

interface FinanceRow extends FileRow {
  data_year: number | null;
  fiscal_year_end: string | null;
  item_count: number;
  imputed_item_count: number;
  reported_item_count: number;
  imputed: number;
  total_revenue: number | null;
  taxes: number | null;
  property_tax: number | null;
  intergovernmental_revenue: number | null;
  total_expenditure: number | null;
  capital_outlay: number | null;
  debt_outstanding: number | null;
}

/** Items flagged I are Census estimates, R reported; A and S are corrections and other sources. */
function financeBasis(f: FinanceRow): NumberBasis {
  if (f.imputed_item_count === f.item_count) return "estimated";
  if (f.imputed_item_count > 0) return "partly_estimated";
  return f.reported_item_count > 0 ? "reported" : "census_record";
}

const money: NumberDataset = {
  id: "money",
  section: "finance",
  label: "Money",
  source_caution: { source: "Census, government finances", statements: CENSUS_FINANCE_CAUTION },
  statements: (db, place) => [
    db
      .prepare(
        `SELECT f.data_year, f.fiscal_year_end, f.item_count, f.imputed_item_count,
                f.reported_item_count, f.imputed, f.total_revenue, f.taxes, f.property_tax,
                f.intergovernmental_revenue, f.total_expenditure, f.capital_outlay,
                f.debt_outstanding, ${FILE}
           FROM src_census_finance f JOIN source_snapshots s ON s.id = f.snapshot_id
           WHERE f.government_id = ?1 ORDER BY f.data_year DESC, f.snapshot_id DESC LIMIT 1`,
      )
      .bind(place.id),
  ],
  read([result], place) {
    const f = rowsOf<FinanceRow>(result)[0];
    // Census stores thousands of dollars.
    const amounts = f && {
      total_revenue_usd: listedFinanceDollars(f.total_revenue),
      total_expenditure_usd: listedFinanceDollars(f.total_expenditure),
      debt_outstanding_usd: listedFinanceDollars(f.debt_outstanding),
    };
    const parts = f && {
      taxes_usd: listedFinanceDollars(f.taxes),
      property_tax_usd: listedFinanceDollars(f.property_tax),
      from_other_governments_usd: listedFinanceDollars(f.intergovernmental_revenue),
      capital_outlay_usd: listedFinanceDollars(f.capital_outlay),
    };
    const ended = f ? fiscalYearEnded(f.data_year, f.fiscal_year_end) : null;
    const sec = section(
      "finance",
      "Finance",
      f
        ? `Census survey of government finances${f.data_year ? `, survey year ${f.data_year}` : ""}`
        : "Census finance files",
      day(f?.fetched_at),
      f
        ? [
            {
              fiscal_year_ended: ended,
              data_year: f.data_year,
              ...amounts,
              imputed_by_census: f.imputed ? "yes" : "no",
              ...parts,
              items: f.item_count,
              items_estimated_by_census: f.imputed_item_count,
            },
          ]
        : [],
      "No row for this government in the Census finance files we loaded.",
    );
    const blank = [...Object.values(amounts ?? {}), ...Object.values(parts ?? {})].includes(null);
    if (blank) sec.note = FINANCE_NOT_LISTED_NOTE;
    if (f?.imputed)
      sec.note = [sec.note, "Census imputed every item in this record."].filter(Boolean).join(" ");
    if (!f || !amounts || !parts) return { section: sec, card: null };
    if (f.item_count === 0)
      return {
        section: sec,
        card: null,
        why: "Census lists this government in its finance file but gives no amounts for it.",
      };

    const rev = amounts.total_revenue_usd;
    const exp = amounts.total_expenditure_usd;
    const basis = financeBasis(f);
    const period = ended ? `Year ended ${periodText(ended)}` : `Census survey year ${f.data_year}`;
    const inYear = ended
      ? `in the year ended ${periodText(ended)}`
      : `(survey year ${f.data_year})`;
    const say = (money: (n: number) => string, none: (what: string) => string): string =>
      [
        rev === null ? none("revenue") : `took in ${money(rev)}`,
        exp === null ? none("spending") : `spent ${money(exp)}`,
      ].join(rev === null || exp === null ? "; " : " and ");
    const headline =
      rev !== null && exp !== null
        ? `Took in ${shortUsd(rev)}, spent ${shortUsd(exp)}`
        : rev === null && exp === null
          ? "No totals listed"
          : capital(say(shortUsd, (what) => `no ${what} listed`));
    const estimate = {
      estimated: " (Census estimate)",
      partly_estimated: " (part estimated by Census)",
    };
    const note = basis === "estimated" || basis === "partly_estimated" ? estimate[basis] : "";
    const all = f.item_count;
    return {
      section: sec,
      card: {
        basis,
        headline,
        period,
        source: { label: `U.S. Census (zip, ${megabytes(f.bytes)})`, url: f.source_url },
        citation: `${place.name}${rev !== null && exp !== null ? "" : ":"} ${say(usd, (what) => `no ${what} listed`)} ${inYear}${note}. Source: U.S. Census Bureau, government finance survey ${f.data_year}, ${f.source_url}`,
        details: [
          { label: "Total revenue", value: listed(rev) },
          { label: "Taxes", value: listed(parts.taxes_usd) },
          { label: "Property tax, part of taxes", value: listed(parts.property_tax_usd) },
          { label: "From other governments", value: listed(parts.from_other_governments_usd) },
          { label: "Total spending", value: listed(exp) },
          {
            label: "Buildings and equipment, part of spending",
            value: listed(parts.capital_outlay_usd),
          },
          { label: "Debt at year end", value: listed(amounts.debt_outstanding_usd) },
        ],
        cautions: [
          basis === "estimated"
            ? `Census estimated ${all === 1 ? "the one figure" : `all ${all} figures`} in this record. ${capital(placeWord(place))} did not report any of them itself.`
            : null,
          basis === "partly_estimated"
            ? `Census estimated ${f.imputed_item_count} of the ${all} figures in this record.`
            : null,
          basis === "census_record"
            ? `Census took these figures from another source or corrected them. ${capital(placeWord(place))} did not report them itself.`
            : null,
          rev !== null && exp !== null && exp > rev
            ? "Spending above revenue is not proof of a deficit. It can be paid from savings or borrowing."
            : null,
          blank
            ? `“${NONE_LISTED}” means the Census file has no amount for it. It may be zero, or it may be missing.`
            : null,
          `From Census survey year ${f.data_year}, not ${placeWord(place)}'s own books. Pension fund money is left out.`,
          "Do not compare it with another year here. Census does not check one place's figures over time.",
        ].filter((x): x is string => x !== null),
      },
    };
  },
};

// ── Public jobs (Census of Governments, employment) ───────────────────────────────────────────

/** Whether Census estimated a government's four job figures: yes, some figures, no, or null (not said). */
export function employmentEstimated(flags: readonly (string | null)[]): string | null {
  const kinds = flags.map((f) =>
    f !== null && isEmploymentFlag(f) ? employmentFlagKind(f) : "unflagged",
  );
  if (kinds.every((k) => k === "imputed")) return "yes";
  if (kinds.includes("imputed")) return "some figures";
  return kinds.includes("unflagged") ? null : "no";
}

interface JobsRow extends FileRow {
  ft_employees: number;
  ft_payroll: number;
  pt_employees: number;
  pt_payroll: number;
  ft_employees_flag: string | null;
  ft_payroll_flag: string | null;
  pt_employees_flag: string | null;
  pt_payroll_flag: string | null;
}

const JOBS_BASIS: Readonly<Record<string, NumberBasis>> = {
  yes: "estimated",
  "some figures": "partly_estimated",
  no: "reported",
};

const jobs: NumberDataset = {
  id: "jobs",
  section: "employment",
  label: "Public jobs",
  source_caution: {
    source: "Census, public employment and payroll",
    statements: CENSUS_EMPLOYMENT_DISCLAIMER,
  },
  statements: (db, place) => [
    db
      .prepare(
        `SELECT e.ft_employees, e.ft_payroll, e.pt_employees, e.pt_payroll, e.ft_employees_flag,
             e.ft_payroll_flag, e.pt_employees_flag, e.pt_payroll_flag, ${FILE}
           FROM src_census_employment e JOIN source_snapshots s ON s.id = e.snapshot_id
           WHERE e.government_id = ?1 AND e.function_code = '000'
           ORDER BY e.snapshot_id DESC LIMIT 1`,
      )
      .bind(place.id),
  ],
  read([result], place) {
    const e = rowsOf<JobsRow>(result)[0];
    const year =
      e && isCensusEmploymentSource(e.source) ? CENSUS_EMPLOYMENT_SOURCES[e.source].year : null;
    const estimated = e
      ? employmentEstimated([
          e.ft_employees_flag,
          e.ft_payroll_flag,
          e.pt_employees_flag,
          e.pt_payroll_flag,
        ])
      : null;
    const sec = section(
      "employment",
      "Employment",
      `Census survey of government employment and payroll${year ? `, March ${year}` : ""}`,
      day(e?.fetched_at),
      e
        ? [
            {
              survey_month: year ? `${year}-03` : null,
              full_time_employees: e.ft_employees,
              full_time_march_payroll_usd: e.ft_payroll,
              part_time_employees: e.pt_employees,
              part_time_march_payroll_usd: e.pt_payroll,
              estimated_by_census: estimated,
            },
          ]
        : [],
      "No row for this government in the Census employment files we loaded.",
    );
    if (!e) return { section: sec, card: null };
    const total = e.ft_employees + e.pt_employees;
    const basis = JOBS_BASIS[estimated ?? ""] ?? "census_record";
    const month = year ? `March ${year}` : "March";
    const note =
      basis === "estimated"
        ? " (Census estimate)"
        : basis === "partly_estimated"
          ? " (part estimated by Census)"
          : "";
    return {
      section: sec,
      card: {
        basis,
        headline: total
          ? `${plural(total, "public job")}, ${e.ft_employees ? `${count(e.ft_employees)} full time` : "all part time"}`
          : "No public jobs counted",
        period: month,
        source: { label: `U.S. Census (zip, ${megabytes(e.bytes)})`, url: e.source_url },
        citation: `${place.name} had ${plural(total, "public employee")} in ${month}, ${count(e.ft_employees)} of them full time${note}. Source: U.S. Census Bureau, public employment and payroll${year ? ` ${year}` : ""}, ${e.source_url}`,
        details: [
          { label: "Full time", value: count(e.ft_employees) },
          { label: "Part time", value: count(e.pt_employees) },
          { label: `Payroll for ${month}`, value: usd(e.ft_payroll + e.pt_payroll) },
        ],
        cautions: [
          basis === "estimated"
            ? `Census estimated these figures; they were not reported${year ? ` for ${year}` : ""}.`
            : null,
          basis === "partly_estimated" ? "Census estimated some of these figures." : null,
          basis === "census_record"
            ? "Census does not say whether these figures were reported or estimated."
            : null,
          "Payroll is for one month. It is not a yearly figure.",
          "Counts of jobs only. We never show names or individual pay.",
          "Do not compare it with another year. Census does not check one place's figures over time.",
        ].filter((x): x is string => x !== null),
      },
    };
  },
};

// ── New housing permits (Census Building Permits Survey) ──────────────────────────────────────

/**
 * The newest period of one length (4 = a year, 7 = a month) from one kind of permits file (?2): a
 * county's own row is the county file's, which counts the whole county; its place-file row is the
 * unincorporated area only. Summed, because Census splits some places by county (New York City is
 * five borough rows). `reported` (rep_ columns) and `months` exist in yearly files only.
 */
const permitsPeriodSql = (length: 4 | 7) => `SELECT b.period,
    SUM(b.units_1 + b.units_2 + b.units_3_4 + b.units_5p) units, SUM(b.units_5p) big,
    SUM(b.value_1 + b.value_2 + b.value_3_4 + b.value_5p) value,
    SUM(b.rep_units_1 + b.rep_units_2 + b.rep_units_3_4 + b.rep_units_5p) reported,
    MIN(b.months_reported) months, MAX(b.months_reported) most_months, ${FILE}
  FROM src_census_bps b JOIN source_snapshots s ON s.id = b.snapshot_id
  WHERE b.government_id = ?1 AND b.geo_level = ?2 AND length(b.period) = ${length}
  GROUP BY b.period, b.snapshot_id ORDER BY b.period DESC, b.snapshot_id DESC LIMIT 1`;

interface PermitsRow extends FileRow {
  period: string;
  units: number;
  big: number;
  value: number;
  reported: number | null;
  months: number | null;
  most_months: number | null;
}

/**
 * A place file says how many months the permit office reported, so its 0 homes can be an estimate
 * (1,652 places in the 2025 files reported no month and show 0). A county file does not say.
 */
export function permitsBasis(
  p: Pick<PermitsRow, "units" | "reported" | "months" | "most_months">,
): NumberBasis {
  if (p.reported === null) return "census_record";
  if (p.months === null) {
    if (p.units === 0) return "census_record";
    return p.reported === 0 ? "estimated" : p.reported < p.units ? "partly_estimated" : "reported";
  }
  if (p.most_months === 0 || (p.units > 0 && p.reported === 0)) return "estimated";
  return p.months < 12 || p.reported < p.units ? "partly_estimated" : "reported";
}

/** What Census had to estimate, or null when every month was reported. */
function permitsNote(p: PermitsRow, period: string): string | null {
  const estimated = p.reported === null ? 0 : p.units - p.reported;
  if (p.most_months === 0)
    return `The permit office sent Census no reports for ${period}. Census estimated the year.`;
  if (permitsBasis(p) === "census_record")
    return "This Census file does not say how much of the figure was reported and how much was estimated.";
  if (estimated > 0 && p.reported === 0)
    return `None of these homes were reported to Census. It estimated all ${count(estimated)}.`;
  const short = p.months !== null && p.months < 12;
  if (estimated > 0)
    return `${short ? "Census did not get reports for all 12 months. " : ""}${count(p.reported ?? 0)} of these homes were reported. Census estimated the other ${count(estimated)}.`;
  return short ? "Census did not get reports for all 12 months, so this may be an estimate." : null;
}

const permits: NumberDataset = {
  id: "permits",
  section: "building_permits",
  label: "New housing permits",
  statements: (db, place) => {
    const level = place.gov_type === "county" ? "county" : "place";
    return [
      db.prepare(permitsPeriodSql(4)).bind(place.id, level),
      db.prepare(permitsPeriodSql(7)).bind(place.id, level),
      // A county's row in the place file: the area outside its cities and towns.
      db.prepare(permitsPeriodSql(4)).bind(place.id, level === "county" ? "place" : "none"),
    ];
  },
  read(results, place) {
    const [annual, monthly, outside] = [0, 1, 2].map((i) => rowsOf<PermitsRow>(results[i])[0]);
    const held = [annual, monthly].filter((x): x is PermitsRow => Boolean(x));
    const county = place.gov_type === "county";
    const sec = section(
      "building_permits",
      "Building permits",
      "Census Building Permits Survey",
      day(
        held
          .map((x) => x.fetched_at)
          .sort()
          .at(-1),
      ),
      held.map(
        (x): Row => ({
          period: x.period,
          permitted_units: x.units,
          permit_value_usd: x.value,
          units_in_5_plus: x.big,
          reported_units: x.reported,
        }),
      ),
      "We found no permit office for this government in the Census Building Permits Survey. Another government, such as the county, may issue permits here.",
      held.length && county
        ? {
            note: "Counts permits in every city and town in the county, not only those the county itself issued.",
          }
        : {},
    );
    const p = annual ?? monthly;
    if (!p) return { section: sec, card: null };
    const basis = permitsBasis(p);
    const period = p === annual ? p.period : longMonth(p.period);
    const homes = (n: number): string => plural(n, "new home");
    const newer = annual && monthly && monthly.period > `${annual.period}-12` ? monthly : null;
    return {
      section: sec,
      card: {
        basis,
        headline: `${p.units ? homes(p.units) : "No new homes"} approved${county ? " across the whole county" : ""}`,
        period,
        source: { label: "U.S. Census (text file)", url: p.source_url },
        citation: `Permits were issued for ${p.units ? homes(p.units) : "no new homes"} in ${county ? "all of " : ""}${place.name} in ${period}${basis === "estimated" ? " (Census estimate)" : basis === "partly_estimated" ? " (part estimated by Census)" : ""}. Source: U.S. Census Bureau, Building Permits Survey, ${period}, ${p.source_url}`,
        details: [
          { label: `Homes approved, ${period}`, value: count(p.units) },
          { label: "In buildings with 5 or more homes", value: count(p.big) },
          { label: "Building value on the permits", value: usd(p.value) },
          ...(newer
            ? [
                {
                  label: `Newest month, ${longMonth(newer.period)}`,
                  value: plural(newer.units, "home"),
                },
              ]
            : []),
          ...(outside && p === annual && outside.period === p.period
            ? [
                {
                  label: `Outside its cities and towns, ${outside.period}`,
                  value: count(outside.units),
                  url: outside.source_url,
                },
              ]
            : []),
        ],
        cautions: [
          "A permit is approval to build. Some of these homes may not be built yet, or ever.",
          county
            ? "This counts every city and town in the county, not only permits the county office issued. Do not add it to a city's number."
            : null,
          permitsNote(p, period),
        ].filter((x): x is string => x !== null),
      },
    };
  },
};

// ── Bridges (National Bridge Inventory, a file shipped with the api) ──────────────────────────

/** Why the bridges section has no count. A missing match is never "no bridges". */
export function noBridges(
  status: Exclude<BridgeFacts["status"], "total" | "partial">,
  state: string,
): string {
  if (status === "state_place_codes")
    return `Not matched yet. The federal bridge inventory lists ${stateName(state)}'s town and city bridges under the state's own numbers, which we have not matched to governments. This government may own bridges.`;
  if (status === "held")
    return "Not matched yet. We could not tell which government owns some of the bridges here. This government may own bridges.";
  return "We matched no bridge in the federal inventory to this government. That does not mean it has none: a bridge may be listed under another code. The state, the county or another government may also own the bridges here.";
}

const bridges: NumberDataset = {
  id: "bridges",
  section: "bridges",
  label: "Bridges",
  statements: () => [],
  read(_results, place, files) {
    const file = files.bridges;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("bridges", "Bridges", source, date, [], why),
      card: null,
    });
    if (!file) return empty(NBI_LABEL, null, "We could not read our bridge file.");
    const facts = bridgeFacts(file, place);
    const source = `${NBI_LABEL}, ${file.data_year}`;
    const date = day(file.fetched_at);
    if (!("totals" in facts)) return empty(source, date, noBridges(facts.status, place.state));
    const [total, good, fair, poor, closed, first, last] = facts.totals;
    const partial = facts.status === "partial";
    const owner =
      place.gov_type === "county"
        ? "the county highway agency, which in some states is a separate road board"
        : placeWord(place);
    const what = `Bridges and large culverts on public roads, longer than about 20 feet, listed as owned by ${owner}.${partial ? " A few may belong to a neighboring government." : " A few may be missing, or belong to a neighboring government."}`;
    const partialMeans = partial
      ? "These are only the bridges we could match. We could not tell which government owns some others here, so the real numbers are probably higher."
      : null;
    const poorWords = `${poor ? count(poor) : partial ? "none of those" : "none"} rated poor`;
    const matched = partial ? " matched so far" : "";
    const poorMeans =
      '"Poor" is the federal rating word: at the last inspection a main part of the bridge scored 4 or lower out of 9. It does not by itself mean the bridge is unsafe.';
    const year = (y: number | null): string => (y === null ? NONE_LISTED : String(y));
    return {
      section: section(
        "bridges",
        "Bridges",
        source,
        date,
        [
          {
            bridges: total,
            rated_good: good,
            rated_fair: fair,
            rated_poor: poor,
            closed_to_traffic: closed,
            first_inspection_year: first,
            last_inspection_year: last,
            all_matched: partial ? "no" : "yes",
          },
        ],
        "",
        { note: [partialMeans, what, poorMeans].filter(Boolean).join(" ") },
      ),
      card: {
        basis: "federal_record",
        headline: `${partial ? "" : "Owns "}${plural(total, "bridge")}${matched}, ${poorWords}`,
        period:
          first === null || last === null
            ? `${file.data_year} inventory`
            : `Last inspected ${first === last ? first : `${first} to ${last}`}`,
        source: { label: "Federal Highway Administration (dataset page)", url: NBI_PAGE_URL },
        citation: `The federal bridge inventory of ${file.data_year} lists ${plural(total, "bridge")} owned by ${place.gov_type === "county" ? `the county highway agency of ${place.name}` : place.name}${partial ? " that could be matched so far" : ""}, ${poorWords}. Source: ${NBI_LABEL}, ${file.data_year}, ${NBI_PAGE_URL}`,
        details: [
          { label: "Bridges", value: count(total) },
          { label: "Rated good", value: count(good) },
          { label: "Rated fair", value: count(fair) },
          { label: "Rated poor", value: count(poor) },
          { label: "Closed to traffic", value: count(closed) },
          { label: "Oldest last inspection", value: year(first) },
          { label: "Newest inspection", value: year(last) },
        ],
        cautions: [
          partialMeans,
          poorMeans,
          what,
          "Other bridges here may belong to the state or another local government.",
        ].filter((x): x is string => x !== null),
      },
    };
  },
};

// ── Federal grants (USAspending, a file shipped with the api) ─────────────────────────────────

/** What the grants section says without a match. It never says "no grants". */
export const NO_GRANTS =
  "Not matched. We matched no direct federal grant of the year to this government. That does not mean it has none: a grant may be listed under a department or another name, or may have come through the state.";

/** For a government that is not on HUD's list. The money can still reach it another way. */
export const notOnHudList = (year: number): string =>
  `HUD's list of community grants for fiscal year ${year} does not name this government. Places that are not on it may apply through their state or share their county's money, so this does not mean it gets none.`;

/** HUD's money for the next year, as lines under the card's own numbers. Never added to them. */
function hudLines(
  hud: HudFacts,
  year: number,
  place: NumberPlace,
): { details: NumberCard["details"]; cautions: string[] } {
  const has = (id: string): boolean => hud.programs.some((p) => p.id === id);
  return {
    details: [
      { label: `HUD community grants set aside for fiscal ${year}`, value: usd(hud.total) },
      ...hud.programs.map((p) => ({
        label: `HUD ${year}: ${p.title}${hud.consortium && p.id === "HOME" ? " (for a group it leads)" : ""}`,
        value: usd(p.dollars),
      })),
    ],
    cautions: [
      `The HUD amounts are what HUD set aside by formula for federal fiscal year ${year} (${HUD_PAGE_URL}). They are not payments.`,
      hud.consortium && has("HOME")
        ? "The HOME amount is for a group of governments that share it, not for this one alone."
        : null,
      has("HOPWA")
        ? "The money for housing people with AIDS usually covers the whole metro area."
        : null,
      place.gov_type === "county" && has("CDBG")
        ? "A county's block grant can also cover smaller places that take part with it."
        : null,
    ].filter((x): x is string => x !== null),
  };
}

const grants: NumberDataset = {
  id: "grants",
  section: "federal_grants",
  label: "Federal grants",
  statements: () => [],
  read(_results, place, files) {
    const file = files.grants;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("federal_grants", "Federal grants", source, date, [], why),
      card: null,
    });
    if (!file) return empty(GRANTS_LABEL, null, "We could not read our grants file.");
    const hud = hudFacts(files.hud, place.id);
    const lines = hud && hudLines(hud, files.hud!.fiscal_year, place);
    const hudRow = {
      hud_set_aside_usd: hud?.total ?? null,
      hud_block_grant_usd: hud?.programs.find((p) => p.id === "CDBG")?.dollars ?? null,
      hud_group_home_usd:
        (hud?.consortium && hud.programs.find((p) => p.id === "HOME")?.dollars) || null,
    };
    const unlisted = files.hud && !hud ? notOnHudList(files.hud.fiscal_year) : null;
    const source = files.hud
      ? `${GRANTS_LABEL}, fiscal year ${file.fiscal_year}; HUD formula allocations, fiscal year ${files.hud.fiscal_year}`
      : `${GRANTS_LABEL}, fiscal year ${file.fiscal_year}`;
    const date = day(file.fetched_at);
    const facts = grantFacts(file, place.id);
    if (facts.status !== "total") {
      if (!hud || !lines)
        return empty(source, date, [NO_GRANTS, unlisted].filter(Boolean).join(" "));
      const year = files.hud!.fiscal_year;
      const group = hudRow.hud_group_home_usd;
      const whose =
        group === null
          ? ""
          : group === hud.total
            ? ", for a group of governments it leads"
            : `, ${usd(group)} of it for a group of governments it leads`;
      const cautions = [
        ...lines.cautions,
        `We matched no direct federal grant of fiscal year ${file.fiscal_year} to this government. That does not mean it had none: a grant may be listed under a department or another name.`,
      ];
      return {
        section: section(
          "federal_grants",
          "Federal grants",
          `${HUD_LABEL}, fiscal year ${year}`,
          day(files.hud!.fetched_at),
          [
            {
              awarded_usd: null,
              grants: null,
              largest_program: null,
              largest_program_usd: null,
              ...hudRow,
            },
          ],
          "",
          { note: cautions.join(" ") },
        ),
        card: {
          basis: "federal_record",
          headline: `${shortUsd(hud.total)} set aside by HUD for ${year}${group === hud.total ? ", for a group it leads" : ""}`,
          period: `Oct ${year - 1} to Sep ${year}`,
          source: { label: HUD_LABEL, url: HUD_PAGE_URL },
          citation: `HUD set aside ${usd(hud.total)} in community grants by formula for ${place.name} for federal fiscal year ${year}${whose}. Source: ${HUD_LABEL}, ${HUD_PAGE_URL}`,
          details: lines.details,
          cautions,
        },
      };
    }
    const { dollars, awards, top } = facts;
    const period = `Oct ${file.fiscal_year - 1} to Sep ${file.fiscal_year}`;
    const direct =
      "Direct awards only. Federal money passed through the state is not included, and it can be the larger part.";
    const net =
      "This is money awarded in the year, minus cuts to earlier grants. It is not what was paid out or spent.";
    const headline =
      dollars > 0
        ? `Awarded ${shortUsd(dollars)} in direct federal grants`
        : dollars === 0
          ? "Net $0 in direct federal grants"
          : `${shortUsd(-dollars)} more in direct federal grants was taken back than awarded`;
    const citation =
      dollars > 0
        ? `${place.name} was awarded ${usd(dollars)} in direct federal grants from ${period}, net of cuts`
        : dollars === 0
          ? `${place.name} had a net $0 in direct federal grants from ${period}`
          : `${place.name} had ${usd(-dollars)} more in direct federal grants taken back than awarded from ${period}`;
    // Never one reason alone: some of the largest are an agency pulling back a whole program.
    const why =
      dollars > 0
        ? null
        : `${dollars === 0 ? "A net of $0 can mean older grants only had a date or detail changed, or that cuts matched new awards." : "A total below zero can mean older grants were corrected, closed with money left over, or cut by the federal agency."} This card does not know which. The government may still be spending earlier grants.`;
    const missing =
      "Matched by name. Grants to a department or agency listed under another name may be missing. Housing authorities, school districts, utilities and other separate bodies are not included.";
    const cuts =
      top.length && top.reduce((sum, p) => sum + p.dollars, 0) > dollars
        ? "The largest programs add up to more than the total, because other programs came out below zero."
        : null;
    const asState =
      place.state === "DC"
        ? "The District is also treated as a state, so this includes grants a state would get."
        : null;
    const cautions = [
      why,
      direct,
      net,
      cuts,
      asState,
      missing,
      hud ? "The HUD amounts are for another year and are not part of the total above." : unlisted,
      ...(lines?.cautions ?? []),
    ].filter((x): x is string => x !== null);
    return {
      section: section(
        "federal_grants",
        "Federal grants",
        source,
        date,
        [
          {
            awarded_usd: dollars,
            grants: awards,
            largest_program: top[0]?.title ?? null,
            largest_program_usd: top[0]?.dollars ?? null,
            ...hudRow,
          },
        ],
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "federal_record",
        headline,
        period,
        source: { label: "USAspending.gov", url: GRANTS_PAGE_URL },
        citation: `${citation}, not counting money passed through the state. Source: ${GRANTS_LABEL}, federal fiscal year ${file.fiscal_year}, ${GRANTS_PAGE_URL}`,
        details: [
          { label: "Awarded, net of cuts", value: usd(dollars) },
          { label: "Grants with a change in the year", value: count(awards) },
          ...top.map((p) => ({ label: `Program: ${p.title}`, value: usd(p.dollars) })),
          ...(lines?.details ?? []),
        ],
        cautions,
      },
    };
  },
};

// ── Drinking water (EPA) ──────────────────────────────────────────────────────────────────────

interface WaterRow extends FileRow {
  name: string;
  pwsid: string;
  population_served: number | null;
  violations_5y: number;
  health_violations_5y: number;
  open_health_violations: number;
  lead_90th_mg_l: number | null;
  lead_90th_date: string | null;
  match_method: string | null;
}

/** EPA's public page for one water system. */
export const epaSystemUrl = (pwsid: string): string =>
  `https://echo.epa.gov/detailed-facility-report?fid=${encodeURIComponent(pwsid)}`;

const water: NumberDataset = {
  id: "water",
  section: "drinking_water",
  label: "Drinking water",
  statements: (db, place) => [
    db
      .prepare(
        `SELECT w.name, w.pwsid, w.population_served, w.violations_5y, w.health_violations_5y,
                  w.open_health_violations, w.lead_90th_mg_l, w.lead_90th_date, w.match_method,
                  ${FILE}
           FROM src_epa_water_systems w JOIN source_snapshots s ON s.id = w.snapshot_id
           WHERE w.government_id = ?1
             AND w.snapshot_id = (SELECT MAX(w2.snapshot_id) FROM src_epa_water_systems w2
                                  WHERE w2.government_id = ?1)
           ORDER BY w.population_served DESC, w.pwsid`,
      )
      .bind(place.id),
  ],
  read([result], place) {
    const w = rowsOf<WaterRow>(result);
    const sec = section(
      "drinking_water",
      "Drinking water",
      "EPA Safe Drinking Water Information System",
      day(w[0]?.fetched_at),
      w.map((x) => ({
        system: x.name,
        pwsid: x.pwsid,
        population_served: x.population_served,
        violations_5y: x.violations_5y,
        health_based_violations_5y: x.health_violations_5y,
        open_health_based_violations: x.open_health_violations,
        lead_90th_mg_l: x.lead_90th_mg_l,
        lead_period_end: x.lead_90th_date,
      })),
      "We have not linked an EPA water system to this government. That does not mean it has no water service: a nearby city, a district or a private company may run it, or homes may have wells.",
    );
    if (w.some((x) => x.match_method && x.match_method !== "exact_name"))
      sec.note = "Matched to this government by name; the system may be run by a separate board.";
    const first = w[0];
    if (!first) return { section: sec, card: null };

    const sum = (f: (x: WaterRow) => number): number => w.reduce((n, x) => n + f(x), 0);
    const all = sum((x) => x.violations_5y);
    const health = sum((x) => x.health_violations_5y);
    const open = sum((x) => x.open_health_violations);
    const read = day(first.fetched_at) ?? "";
    const asOf = EPA_WATER_AS_OF[read];
    const since = asOf ? longMonth(windowStart(asOf)) : null;
    const many = w.length > 1;
    const systems = many ? `the ${w.length} water systems` : `the ${first.name} water system`;
    const lead = w.filter((x) => x.lead_90th_mg_l !== null);
    const overLead = lead.filter((x) => (x.lead_90th_mg_l ?? 0) > LEAD_ACTION_LEVEL_MG_L);
    /** The oldest lead period, when it ended before the five years the card covers. */
    const oldLead = asOf
      ? lead
          .map((x) => x.lead_90th_date ?? "")
          .filter((d) => d !== "" && d < windowStart(asOf))
          .sort()[0]
      : undefined;
    const detail = (x: WaterRow): NumberDetail[] => [
      many
        ? { label: `${x.name}, ${x.pwsid}`, value: null, url: epaSystemUrl(x.pwsid), heading: true }
        : { label: "Water system", value: `${x.name}, ${x.pwsid}` },
      {
        label: "People served",
        value: x.population_served === null ? NONE_LISTED : count(x.population_served),
      },
      { label: "Violations, five years", value: count(x.violations_5y) },
      { label: "Health-based, five years", value: count(x.health_violations_5y) },
      { label: "Health-based, any year, still open", value: count(x.open_health_violations) },
      x.lead_90th_mg_l === null || x.lead_90th_date === null
        ? { label: "Lead", value: "No result on file" }
        : {
            label: `Lead, period ending ${periodText(x.lead_90th_date)}`,
            value: `${x.lead_90th_mg_l} mg/L`,
          },
    ];
    return {
      section: sec,
      card: {
        basis: "epa_record",
        headline: all
          ? `${plural(all, "violation")} in five years, ${health ? count(health) : "none"} health-based`
          : open
            ? `No violations in five years, ${open === 1 ? "1 older one" : `${count(open)} older ones`} still open`
            : "No violations on record in five years",
        period:
          asOf && since
            ? `${periodText(windowStart(asOf).slice(0, 7))} to ${periodText(asOf.slice(0, 7))}`
            : `Five years to the EPA file of ${periodText(read)}`,
        source: {
          label: many ? `EPA page for ${first.name}` : "EPA page for this system",
          url: epaSystemUrl(first.pwsid),
        },
        citation: `EPA lists ${all ? plural(all, "drinking water violation") : "no drinking water violations"}${all ? ` (${health ? count(health) : "none"} health-based)` : ""} for ${systems}${many ? ` linked to ${place.name}` : ""} ${asOf && since ? `from ${since} to ${longMonth(asOf)}` : `in the five years to its file of ${periodText(read)}`}. Source: U.S. EPA, Safe Drinking Water Information System, ${w.map((x) => `system ${x.pwsid}`).join(", ")}, ${epaSystemUrl(first.pwsid)}`,
        details: [
          ...w.flatMap(detail),
          ...(lead.length
            ? [
                {
                  label: "Level above which EPA requires action on lead",
                  value: `${LEAD_ACTION_LEVEL_MG_L} mg/L`,
                },
              ]
            : []),
        ],
        cautions: [
          open > 0
            ? `${plural(open, "health-based violation")} ${open === 1 ? "is" : "are"} still open. ${open === 1 ? "It" : "They"} may be older than five years.`
            : null,
          ...overLead.map(
            (x) =>
              `${many ? `${x.name}: the` : "The"} newest lead result on file is above the level where EPA requires action.`,
          ),
          oldLead
            ? `${many ? "One lead result is" : "The lead result is"} old: its period ended ${periodText(oldLead)}, and no newer one is on file.`
            : null,
          lead.length ? "Lead: nine in ten samples were at or below the figure shown." : null,
          all > health
            ? "A violation that is not health-based is usually about testing or reporting."
            : null,
          "This is a compliance record. It does not say whether the water from your tap is safe.",
          many
            ? "We linked these systems by name and place. A separate board may run them."
            : "We linked this system by its name and place. A separate board may run it.",
        ].filter((x): x is string => x !== null),
      },
    };
  },
};

// ── Sewage plants (EPA, a file shipped with the api) ─────────────────────────────────────────────

/** What the section says without a match. It never says "no sewage plant". */
export const NO_SEWAGE_PLANTS =
  "Not matched. We found no active sewage plant permit in this government's name. That does not mean it has no sewer service: a district, a private company or a neighboring government may run the plant, or homes may have septic tanks.";

/** How many of the other permits in a county the card names. The section lists them all. */
const OTHERS_SHOWN = 5;

const sewage: NumberDataset = {
  id: "sewage",
  section: "sewage_plants",
  label: "Sewage plants",
  storedFile: "wastewater",
  statements: () => [],
  read(_results, place, files) {
    const file = files.wastewater;
    const empty = (date: string | null, why: string): Read => ({
      section: section("sewage_plants", "Sewage plants", WASTEWATER_LABEL, date, [], why),
      card: null,
    });
    if (!file) return empty(null, "We could not read our sewage plant file.");
    const date = day(file.fetched_at);
    const { plants, others } = wastewaterFacts(file, place.id);
    const n = file.quarters.length;
    // The first quarter's third month, less two: 20241 ends in December 2023 and starts in October.
    const firstEnd = fiscalQuarterEnd(file.quarters[0]!);
    const first = `${firstEnd.slice(0, 5)}${String(Number(firstEnd.slice(5, 7)) - 2).padStart(2, "0")}`;
    const last = fiscalQuarterEnd(file.quarters[n - 1]!).slice(0, 7);
    if (!plants.length && !others.length) return empty(date, NO_SEWAGE_PLANTS);

    const row = (p: PlantFacts) => ({
      plant: p.name,
      permit_id: p.id,
      permit_holder: p.holder,
      relation: p.how ?? "other",
      quarters_over_limit: p.over,
      quarters_late_report: p.late,
      first_month: first,
      last_month: last,
    });
    const mine = plants.length > 0;
    const shown = mine ? plants : others;
    const over = shown.filter((p) => p.over > 0);
    const worst = over[0]?.over ?? 0;
    const late = shown.filter((p) => p.late > 0).length;
    const thing = mine ? "sewage plant" : "sewage permit";
    const outOf = `${worst} of ${n} quarters`;
    const headline = !mine
      ? `${plural(shown.length, "sewage permit")} in the county not matched to a government, ${over.length ? count(over.length) : "none"} over a pollution limit at least once`
      : shown.length === 1
        ? over.length
          ? `Sewage plant over a pollution limit in ${outOf}`
          : "Sewage plant with no result over a pollution limit on record"
        : over.length
          ? `${count(over.length)} of ${plural(shown.length, thing)} over a pollution limit, the worst in ${outOf}`
          : `${plural(shown.length, thing)}, none with a result over a pollution limit on record`;
    const inQuarters = (x: number) => `${x} of ${n}`;
    const detail = (p: PlantFacts): NumberDetail[] => [
      { label: `${p.name}, ${p.id}`, value: null, url: epaSystemUrl(p.id), heading: true },
      { label: "Permit holder", value: p.holder },
      { label: "Quarters over a pollution limit", value: inQuarters(p.over) },
      { label: "Quarters with a late or missing report", value: inQuarters(p.late) },
    ];
    const overOthers = others.filter((p) => p.over > 0).length;
    const isCounty = place.gov_type === "county";
    const cautions = [
      mine
        ? null
        : "We matched none of these permits to the county itself. Districts, companies, homeowners and others hold most of them.",
      '"Over a pollution limit" means at least one test result in that quarter was above what the permit allows. It can be slight or serious. This card does not say which.',
      "The plant's own operator sends EPA these results. No violation on record can mean a clean plant, or a record that never reached EPA.",
      late
        ? "A late or missing report is a paperwork violation. It says nothing about pollution by itself."
        : null,
      plants.some((p) => p.how === "utility")
        ? "A utility, board or authority named for this government holds at least one of these permits. It may be a separate body."
        : null,
      plants.some((p) => p.how === "name")
        ? "For at least one permit, EPA's holder name does not say which government it is. We matched it by the name of the plant or place."
        : null,
      plants.some((p) => p.how === "earlier")
        ? "At least one permit now lists only the plant's name as its holder. We matched it by an earlier permit for the same plant that names this government."
        : null,
      mine && isCounty && others.length
        ? "More sewage permits in the county are not matched to a government. Districts, companies, homeowners and others hold most of them. They are counted at the end of the details."
        : null,
      mine ? "A plant run by a district or company may be missing here." : null,
    ].filter((x): x is string => x !== null);
    const period = `${periodText(first)} to ${periodText(last)}`;
    const lead = shown[0]!;
    return {
      section: section(
        "sewage_plants",
        "Sewage plants",
        WASTEWATER_LABEL,
        date,
        [...plants, ...others].map(row),
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "epa_record",
        headline,
        period,
        source: {
          label: shown.length > 1 ? `EPA page for ${lead.name}` : "EPA page for this plant",
          url: epaSystemUrl(lead.id),
        },
        citation: `EPA records show ${
          over.length
            ? `${shown.length === 1 ? `the sewage plant ${lead.name}` : `${count(over.length)} of ${plural(shown.length, thing)}`} ${mine ? `matched to ${place.name}` : `in ${place.name} not matched to a government`} over a pollution limit in at least one quarter`
            : `no result over a pollution limit at ${shown.length === 1 ? `the sewage plant ${lead.name}` : plural(shown.length, thing)} ${mine ? `matched to ${place.name}` : `in ${place.name} not matched to a government`}`
        }${over.length ? `, the worst in ${outOf}` : ""}, ${longMonth(`${first}-01`)} to ${longMonth(`${last}-01`)}. Source: U.S. EPA, ICIS-NPDES, permit ${lead.id}${shown.length > 1 ? " and others" : ""}, ${epaSystemUrl(lead.id)}`,
        details: [
          ...(mine
            ? [
                { label: "Sewage plants", value: count(plants.length) },
                { label: "Plants over a pollution limit at least once", value: count(over.length) },
              ]
            : []),
          ...plants.flatMap(detail),
          ...(others.length
            ? [
                {
                  label: "Other sewage permits in the county",
                  value: null,
                  heading: true as const,
                },
                { label: "Permits not matched to a government", value: count(others.length) },
                {
                  label: "Of those, over a pollution limit at least once",
                  value: count(overOthers),
                },
                ...(others.length > OTHERS_SHOWN
                  ? [{ label: "Shown here", value: `the ${OTHERS_SHOWN} worst` }]
                  : []),
                ...others.slice(0, OTHERS_SHOWN).flatMap(detail),
              ]
            : []),
        ],
        cautions,
      },
    };
  },
};

// ── Opioid settlement money (state files) ─────────────────────────────────────────────────────

/** Postal codes of the states whose payment files name each government paid. */
export const OPIOID_RECIPIENT_STATES: readonly string[] = Object.values(OPIOID_SOURCES).flatMap(
  (x) => (x.state ? [x.state] : []),
);

/** Why the opioid section is empty: no file for the state, or a file we found no payment in. */
export function noOpioidPayments(state: string): string {
  if (OPIOID_RECIPIENT_STATES.includes(state))
    return `We found no direct payment to this government in the ${stateName(state)} payment file we hold. That file may not cover every payment.`;
  const held = OPIOID_RECIPIENT_STATES.map(stateName).sort();
  return `We hold no payment file for ${stateName(state)}, only for ${held.slice(0, -1).join(", ")} and ${held.at(-1)}. This government may have been paid.`;
}

/** Every file that names each government paid; a new one in OPIOID_SOURCES fails to compile here. */
type RecipientSource = {
  [K in keyof typeof OPIOID_SOURCES]: (typeof OPIOID_SOURCES)[K]["state"] extends string
    ? K
    : never;
}[keyof typeof OPIOID_SOURCES];

/** Who published each payment file, in the page's words, and what its amounts are. */
const OPIOID_FILES: Readonly<
  Record<
    RecipientSource,
    { by: string; label: string; basis: NumberBasis; what: string; soFar: boolean }
  >
> = {
  opioid_mn_ag_payments: {
    by: "Minnesota Attorney General",
    label: "Minnesota Attorney General (Excel)",
    basis: "calculated",
    what: "The Attorney General worked this out from each government's share of each payment. It is not a bank record.",
    soFar: true,
  },
  opioid_ny_ag_initial_payments: {
    by: "New York Attorney General",
    label: "New York Attorney General (web page)",
    basis: "reported",
    what: "This is the first payment only, from the drug distributors. The file does not show later payments.",
    soFar: false,
  },
  opioid_oh_distributor_payment1: {
    by: "National opioid settlement administrator, Ohio payment 1",
    label: "National settlement administrator (PDF)",
    basis: "calculated",
    what: "This is the first payment only, from the drug distributors, as worked out for payment. It is not a bank record, and the file does not show later payments.",
    soFar: false,
  },
};

interface OpioidRow extends FileRow {
  settlement: string;
  round_label: string;
  round_date: string | null;
  amount_kind: string;
  amount_cents: number;
}

/** "Distributors (McKesson, ...)" → "Distributors". */
const settlementName = (id: string): string =>
  ((OPIOID_SETTLEMENTS as Readonly<Record<string, string>>)[id] ?? id).replace(/ \(.*$/, "");

const opioid: NumberDataset = {
  id: "opioid",
  section: "opioid_payments",
  label: "Opioid settlement money",
  statements: (db, place) => [
    db
      .prepare(
        `SELECT o.settlement, o.round_label, o.round_date, o.amount_kind, o.amount_cents, ${FILE}
           FROM src_opioid_payments o JOIN source_snapshots s ON s.id = o.snapshot_id
           WHERE o.government_id = ?1 AND o.match_status = 'matched' AND o.amount_kind <> 'projected'
             AND o.snapshot_id = (SELECT MAX(o2.snapshot_id) FROM src_opioid_payments o2
                                  WHERE o2.government_id = ?1)
           ORDER BY o.round_date DESC, o.row_no LIMIT 200`,
      )
      .bind(place.id),
  ],
  read([result], place) {
    const o = rowsOf<OpioidRow>(result);
    const sec = section(
      "opioid_payments",
      "Opioid settlement payments",
      "Opioid settlement payment tables",
      day(o[0]?.fetched_at),
      o.map((x) => ({
        settlement: x.settlement,
        round: x.round_label,
        date: x.round_date,
        kind: x.amount_kind,
        amount_usd: x.amount_cents / 100,
      })),
      noOpioidPayments(place.state),
    );
    const first = o[0];
    if (!first || !isOpioidSource(first.source) || !(first.source in OPIOID_FILES))
      return { section: sec, card: null };
    const file = OPIOID_FILES[first.source as RecipientSource];
    const by = new Map<string, number>();
    for (const x of o) by.set(x.settlement, (by.get(x.settlement) ?? 0) + x.amount_cents);
    const total = o.reduce((n, x) => n + x.amount_cents, 0) / 100;
    const dates = o
      .map((x) => x.round_date)
      .filter((d): d is string => d !== null)
      .sort();
    const [from = "", to = ""] = [dates[0], dates.at(-1)];
    const period = from === to ? periodText(from) : `${periodText(from)} to ${periodText(to)}`;
    return {
      section: sec,
      card: {
        basis: file.basis,
        headline: `${shortUsd(total)} in ${file.soFar ? "payments so far" : "the first payment"}`,
        period,
        source: { label: file.label, url: first.source_url },
        citation: `${place.name}'s share of ${file.soFar ? "opioid settlement payments" : "the first opioid settlement payment"} was ${usd(total)}${period ? `, ${period}` : ""}${file.basis === "calculated" ? ", as calculated by the publisher" : ""}. Source: ${file.by}, ${first.source_url}`,
        details: [
          { label: "Total", value: usd(total) },
          ...[...by]
            .sort((a, b) => b[1] - a[1])
            .map(([id, cents]) => ({ label: settlementName(id), value: usd(cents / 100) })),
        ],
        cautions: [
          file.what,
          "It does not show how the money was spent.",
          "Do not compare it with another state. Each state's file covers different payments.",
        ],
      },
    };
  },
};

// ── Public libraries (IMLS survey, a file shipped with the api) ───────────────────────────────

const NO_LIBRARY =
  "Not matched. We found no library in the federal library survey that this government clearly runs. Many public libraries belong to a library district, a county, a school district or a nonprofit, so there may still be one here.";
const LIBRARY_WORDS: Readonly<Record<Exclude<LibraryAnswer, number>, string>> = {
  missing: "Not reported",
  estimated: "Not reported",
  closed: "Not reported",
};

const libraries: NumberDataset = {
  id: "libraries",
  section: "public_libraries",
  label: "Public libraries",
  statements: () => [],
  read(_results, place, files) {
    const file = files.libraries;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("public_libraries", "Public libraries", source, date, [], why),
      card: null,
    });
    if (!file) return empty(LIBRARY_LABEL, null, "We could not read our library survey file.");
    const source = `${LIBRARY_LABEL}, fiscal year ${file.year}`;
    const date = day(file.fetched_at);
    const facts = libraryFacts(file, place.id);
    if (!facts) return empty(source, date, NO_LIBRARY);

    const { numbers: n, names } = facts;
    const number = (a: LibraryAnswer): number | null => (typeof a === "number" ? a : null);
    const shown = (a: LibraryAnswer, say: (n: number) => string = count): string =>
      typeof a === "number" ? say(a) : LIBRARY_WORDS[a];
    const many = names.length > 1;
    const it = many ? "the libraries" : "the library";
    const visits = number(n.visits);
    const lent = number(n.lent);
    const spent = number(n.spent);
    // Two libraries can serve the same people (Hanover, New Hampshire), so this is never added up.
    const served = many ? null : number(n.served);
    const about = facts.visitsEstimated ? "About " : "";
    const headline = visits
      ? `${about}${plural(visits, "library visit")}`
      : lent
        ? `${plural(lent, "item")} lent`
        : spent
          ? `${shortUsd(spent)} to run ${it}`
          : visits === 0
            ? "0 library visits in the file"
            : "No numbers reported";
    const period =
      facts.start && facts.end ? `${periodText(facts.start)} to ${periodText(facts.end)}` : "";
    const [central, branches, bookmobiles] = facts.outlets ?? [null, null, null];
    // A 0 is reported data by the survey's guide, but some libraries with thousands of books report 0 lent.
    const zero = [
      visits,
      lent,
      number(n.digital),
      number(n.cards),
      number(n.hours),
      spent,
    ].includes(0);
    const outlets = [
      central ? plural(central, "main library", "main libraries") : null,
      branches ? plural(branches, "branch", "branches") : null,
      bookmobiles ? plural(bookmobiles, "bookmobile") : null,
    ].filter((x) => x !== null);
    // A zero is quoted only when there is nothing else to quote.
    const quote = (n: number | null, words: (n: number) => string): string | null =>
      n === null || (n === 0 && (visits || lent || spent)) ? null : words(n);
    const said = [
      quote(visits, (v) => `${about.toLowerCase()}${plural(v, "visit")}`),
      quote(lent, (v) => `${plural(v, "physical item")} lent`),
      quote(spent, (v) => `${usd(v)} to run ${it}`),
    ].filter((x) => x !== null);
    const cautions = [
      many
        ? `These are ${names.length} libraries added up. The survey lists each on its own. Someone with a card at more than one is counted more than once.`
        : null,
      `The survey lists ${many ? "them as city, town or county libraries. A board of their" : "it as a city, town or county library. A board of its"} own may run ${many ? "them" : "it"}.`,
      Object.values(n).includes("closed")
        ? 'The survey marks this library "temporarily closed" and gives no numbers for it. We have not checked whether it was.'
        : null,
      facts.visitsEstimated && visits !== null
        ? "The visits are the library's own estimate from one or more typical weeks, not a full count."
        : null,
      served !== null
        ? `Its service area holds ${plural(served, "person", "people")}, by the survey. That can differ from who lives in ${placeWord(place)}, so do not divide these numbers by its population.`
        : `${many ? "Their service areas" : "Its service area"} can differ from this place, so do not divide these numbers by its population.`,
      zero
        ? "A 0 is what the file says. The survey counts it as an answer, not as a blank. We have not checked it."
        : null,
      Object.values(n).some((a) => a === "missing" || a === "estimated")
        ? "Where the library gave no number, the survey's authors may fill in their own estimate. We do not show those."
        : null,
      "The library's own books and annual report can differ. Libraries count in different ways, so this is not a ranking.",
    ].filter((x) => x !== null);
    return {
      section: section(
        "public_libraries",
        "Public libraries",
        source,
        date,
        [
          {
            library: names.join("; "),
            period_start: facts.start || null,
            period_end: facts.end || null,
            main_libraries: central,
            branches,
            bookmobiles,
            visits,
            visits_estimated: visits === null ? null : facts.visitsEstimated ? "yes" : "no",
            physical_items_lent: lent,
            digital_items_lent: number(n.digital),
            card_holders: number(n.cards),
            hours_open: number(n.hours),
            operating_spending_usd: spent,
            local_government_revenue_usd: number(n.local),
            service_area_population: served,
          },
        ],
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline,
        period,
        source: { label: "Institute of Museum and Library Services", url: LIBRARY_PAGE_URL },
        citation: `${names.join(" and ")} (${place.name}, ${stateName(place.state)}) ${said.length ? `reported ${said.join(", ")}` : "gave no numbers for visits, lending or spending"}${period ? `, ${period}` : ""}. Source: ${LIBRARY_LABEL}, fiscal year ${file.year}, ${LIBRARY_PAGE_URL}`,
        details: [
          { label: many ? "Libraries" : "Library", value: names.join("; ") },
          { label: "Buildings and bookmobiles", value: outlets.join(", ") || "Not reported" },
          { label: "Visits", value: shown(n.visits) },
          { label: "Books and other physical items lent", value: shown(n.lent) },
          { label: "E-books and other digital items lent", value: shown(n.digital) },
          { label: "People with a library card", value: shown(n.cards) },
          { label: "Hours open, all buildings added up", value: shown(n.hours) },
          { label: "Spent to run it", value: shown(n.spent, usd) },
          { label: "Income from local government", value: shown(n.local, usd) },
        ],
        cautions,
      },
    };
  },
};

// ── Electric utility (form EIA-861, a file shipped with the api) ──────────────────────────────

const NO_ELECTRIC =
  "Not matched. We did not match a municipal electric utility in the federal survey to this government. Many places get their power from a private company, a cooperative or a power district.";
/** An average over fewer homes says little about a bill. */
const ELECTRIC_MIN_HOMES = 100;

const electric: NumberDataset = {
  id: "electric",
  section: "electric_utility",
  label: "Electric utility",
  statements: () => [],
  read(_results, place, files) {
    const file = files.electric;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("electric_utility", "Electric utility", source, date, [], why),
      card: null,
    });
    if (!file) return empty(ELECTRIC_LABEL, null, "We could not read our electric utility file.");
    const source = `${ELECTRIC_LABEL}, ${file.year}`;
    const date = day(file.fetched_at);
    const f = electricFacts(file, place.id);
    if (!f) return empty(source, date, NO_ELECTRIC);

    const cents = (usdSum: number | null, mwh: number | null): number | null =>
      usdSum && mwh ? Math.round((usdSum / mwh) * 10) / 100 : null;
    const enough = f.homes !== null && f.homes >= ELECTRIC_MIN_HOMES;
    const bill =
      enough && f.home_revenue ? Math.round((f.home_revenue / f.homes! / 12) * 100) / 100 : null;
    const homePrice = enough ? cents(f.home_revenue, f.home_mwh) : null;
    const allPrice = f.power_only ? null : cents(f.revenue, f.mwh);
    const shown = (n: number | null, say: (n: number) => string = count): string =>
      n === null ? "Not reported" : say(n);
    const price = (n: number): string => n.toFixed(2);
    const money = (n: number): string => `$${n.toFixed(2)}`;
    const headline =
      f.customers === null
        ? `No numbers reported for ${file.year}`
        : f.customers === 0
          ? "0 electricity customers in the file"
          : `${plural(f.customers, "electricity customer")} in ${file.year}`;
    const said = [
      f.customers === null ? null : `had ${plural(f.customers, "customer")}`,
      bill === null ? null : `an average home bill of ${money(bill)} a month`,
    ].filter((x) => x !== null);
    const cautions = [
      "The survey lists it as a municipal utility, but has no field for the government behind it. We matched the two by name and by the counties served, and a few by hand. A board of its own may run it.",
      "It can serve people outside this place, and other companies can serve people inside it. Do not divide these numbers by the population.",
      f.power_only
        ? "Some or all of its customers buy only the power here. Another company delivers it and bills for that, so what they paid here is not their whole bill, and we give no average price for all customers."
        : null,
      allPrice !== null && allPrice < 3
        ? "The average price is unusually low. One large customer may buy most of the power, or the file may have a mistake."
        : null,
      f.customers === 0
        ? "Some cities own the power lines while other companies sell the power. Then the city's utility has no power customers."
        : null,
      bill === null
        ? null
        : "The average bill is worked out from the utility's yearly totals: what homes paid, divided by the number of homes and by 12. Bills depend on how much power homes use, so a higher bill does not mean a higher price.",
      f.customers === null
        ? "The utility is in the survey but gave no numbers for the year. Missing is not zero."
        : null,
      f.short_form
        ? "It filed the short form for small utilities, which does not ask about home bills or power cuts."
        : null,
      f.minutes_out === null
        ? null
        : "The time without power is the utility's own report. It counts major storms and other days with very large outages. Utilities count it in different ways, so this is not a ranking.",
    ].filter((x) => x !== null);
    return {
      section: section(
        "electric_utility",
        "Electric utility",
        source,
        date,
        [
          {
            utility: f.name,
            year: file.year,
            customers: f.customers,
            home_customers: f.homes,
            home_bill_usd_month: bill,
            home_cents_per_kwh: homePrice,
            all_cents_per_kwh: allPrice,
            power_sold_mwh: f.mwh,
            power_sales_usd: f.revenue,
            minutes_without_power: f.minutes_out,
            short_form: f.short_form ? "yes" : "no",
          },
        ],
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline,
        period: String(file.year),
        source: { label: "U.S. Energy Information Administration", url: ELECTRIC_PAGE_URL },
        citation: `${f.name} (${place.name}, ${stateName(place.state)}) ${said.length ? `${said.join(" and ")} in ${file.year}` : `gave no numbers for ${file.year}`}. Source: ${ELECTRIC_LABEL}, ${file.year} (${ELECTRIC_RELEASED}), ${ELECTRIC_PAGE_URL}`,
        details: [
          { label: "Utility", value: f.name },
          { label: "Customers", value: shown(f.customers) },
          ...(f.short_form
            ? []
            : [
                { label: "Homes among them", value: shown(f.homes) },
                ...(bill === null
                  ? []
                  : [{ label: "Average home bill, per month", value: money(bill) }]),
                ...(homePrice === null
                  ? []
                  : [
                      {
                        label: "Average price for homes, cents per kilowatt-hour",
                        value: price(homePrice),
                      },
                    ]),
              ]),
          ...(allPrice === null
            ? []
            : [
                {
                  label: "Average price for all customers, cents per kilowatt-hour",
                  value: price(allPrice),
                },
              ]),
          { label: "Power sold, megawatt-hours", value: shown(f.mwh) },
          { label: "Paid for power by all customers", value: shown(f.revenue, usd) },
          ...(f.minutes_out === null
            ? []
            : [
                {
                  label: "Minutes without power, average customer, major storms counted",
                  value:
                    f.minutes_out > 0 && f.minutes_out < 0.5
                      ? "Less than 1"
                      : count(Math.round(f.minutes_out)),
                },
              ]),
        ],
        cautions,
      },
    };
  },
};

// ── Public transit (National Transit Database, a file shipped with the api) ───────────────────

const NO_TRANSIT =
  "Not matched. We did not match a city or county transit agency in the federal data to this government. A regional authority, a neighboring government or a nonprofit may run transit here.";
const TRANSIT_WORDS: Partial<Record<TransitMark, string>> = {
  trips: "trips",
  cost: "cost",
  fares: "fares",
  hours: "hours of service",
};
/** Trips this many times higher or lower than the year before are pointed out. */
const TRANSIT_JUMP = 3;

const transit: NumberDataset = {
  id: "transit",
  section: "public_transit",
  label: "Public transit",
  statements: () => [],
  read(_results, place, files) {
    const file = files.transit;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("public_transit", "Public transit", source, date, [], why),
      card: null,
    });
    if (!file) return empty(TRANSIT_LABEL, null, "We could not read our public transit file.");
    const source = `${TRANSIT_LABEL}, ${file.year}`;
    const date = day(file.fetched_at);
    const f = transitFacts(file, place.id);
    if (!f) return empty(source, date, NO_TRANSIT);

    const perTrip = f.trips && f.cost ? Math.round((f.cost / f.trips) * 100) / 100 : null;
    const shown = (n: number | null, say: (n: number) => string = count): string =>
      n === null ? "No clear number" : say(n);
    const names = f.names.join("; ");
    const words = (list: readonly TransitMark[]): string =>
      list.map((n) => TRANSIT_WORDS[n] ?? n.replace(" ", " in ")).join(", ");
    const last = f.before.at(-1);
    const jump =
      f.trips !== null &&
      !!last?.trips &&
      (f.trips >= last.trips * TRANSIT_JUMP || f.trips * TRANSIT_JUMP <= last.trips);
    const headline =
      f.trips === null
        ? `No trips reported for ${file.year}`
        : `${plural(f.trips, "transit trip")} in ${file.year}`;
    const cautions = [
      "A trip is one boarding, so a ride with one change counts as two.",
      "This is what the agency reported to the federal government. It can carry people outside this place, so do not divide these numbers by the population.",
      "Only this government's own agency is counted. Others, such as a regional authority, may run transit here too.",
      `The year is the fiscal year used in the report, which ended in ${file.year}.`,
      "Cost is the cost of running the service, without buying vehicles or building.",
      f.reports > 1
        ? `This government is in the federal database ${f.reports} times. We added the reports up.`
        : null,
      f.trips === 0 ? "The 0 is what the file says." : null,
      jump
        ? `Trips changed a lot from ${last.year}. The service may have changed, or how it is counted and reported.`
        : null,
      f.questionable.length > 0
        ? `The Federal Transit Administration marks these numbers, or a part of them, as questionable: ${words(f.questionable)}.`
        : null,
      f.waived.length > 0
        ? `The Federal Transit Administration marks these numbers, or a part of them, as waived: ${words(f.waived)}. Its file does not say what was waived.`
        : null,
      [f.trips, f.cost, f.fares, f.hours, ...f.before.map((y) => y.trips)].includes(null)
        ? "No clear number means that the agency reported none, or that the federal agency's two files do not agree. Do not read it as zero."
        : null,
    ].filter((x) => x !== null);
    return {
      section: section(
        "public_transit",
        "Public transit",
        source,
        date,
        [
          {
            agency: names,
            year: file.year,
            trips: f.trips,
            operating_cost_usd: f.cost,
            fares_usd: f.fares,
            cost_per_trip_usd: perTrip,
            service_hours: f.hours,
            kinds_of_service: f.modes.join(", "),
            ...Object.fromEntries(f.before.map((y) => [`trips_${y.year}`, y.trips])),
            questionable: words(f.questionable) || null,
            waived: words(f.waived) || null,
            reports_added_up: f.reports,
          },
        ],
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline,
        period: String(file.year),
        source: { label: "Federal Transit Administration", url: TRANSIT_PAGE_URL },
        citation: `${names} (${place.name}, ${stateName(place.state)}) reported ${f.trips === null ? "no trips" : plural(f.trips, "transit trip")} for ${file.year}. Source: ${TRANSIT_LABEL}, report year ${file.year}, ${TRANSIT_PAGE_URL}`,
        details: [
          { label: f.names.length > 1 ? "Agencies" : "Agency", value: names },
          { label: "Trips", value: shown(f.trips) },
          { label: "Cost to run it", value: shown(f.cost, usd) },
          { label: "Fares collected", value: shown(f.fares, usd) },
          ...(perTrip === null
            ? []
            : [{ label: "Cost per trip", value: `$${perTrip.toFixed(2)}` }]),
          { label: "Hours of service, all vehicles added up", value: shown(f.hours) },
          { label: "Kinds of service", value: f.modes.join(", ") },
          ...f.before.map((y) => ({ label: `Trips in ${y.year}`, value: shown(y.trips) })),
        ],
        cautions,
      },
    };
  },
};

// ── Voters and turnout (EAC survey, a file shipped with the api) ──────────────────────────────

/** Why there is no card. A missing row is never "nobody voted". */
export function noTurnout(
  place: Pick<NumberPlace, "id" | "gov_type" | "state">,
  file: Pick<TurnoutBundle, "inside" | "merged">,
): string {
  const state = stateName(place.state);
  const whole = file.merged[file.inside[place.id] ?? ""];
  if (whole)
    return `Not reported here. This place lies inside a merged city and county, and its voters are counted with it. The numbers are on the page of ${displayName(whole[0])}.`;
  if (place.state === "AK")
    return "Not reported here. Alaska answers the federal election survey for the whole state, not by borough or city.";
  if (TOWN_STATES.has(place.state))
    return place.gov_type === "county"
      ? `Not reported here. ${state} answers the federal election survey by city and town, so the numbers are on their pages.`
      : "Not matched. We found no row for this government in the federal election survey. Its voters may be counted with the town around it or a neighbor.";
  return place.gov_type === "county"
    ? "Not matched. We found no row for this government in the federal election survey."
    : `Not reported here. ${state} answers the federal election survey by county, so the numbers are on the county's page.`;
}

/** What stands in place of a count the file does not give. */
const ANSWER_WORDS: Readonly<Record<NotGiven, string>> = {
  na: 'Not reported ("does not apply")',
  unavailable: 'Not reported ("data not available")',
  blank: "Not reported",
};
const SURVEY_LINK = {
  label: "Election Assistance Commission (survey files)",
  url: TURNOUT_PAGE_URL,
};
const HELD_BACK = "Not shown, it does not fit this place";

const turnout: NumberDataset = {
  id: "turnout",
  section: "voter_turnout",
  label: "Voters and turnout",
  statements: () => [],
  read(_results, place, files) {
    const file = files.turnout;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("voter_turnout", "Voters and turnout", source, date, [], why),
      card: null,
    });
    if (!file) return empty(TURNOUT_LABEL, null, "We could not read our election survey file.");
    const year = file.election.slice(0, 4);
    const source = `${TURNOUT_LABEL}, ${year}`;
    const date = day(file.fetched_at);
    const facts = turnoutFacts(file, place.id);
    if (!facts) return empty(source, date, noTurnout(place, file));

    const row = facts.held.includes("row");
    const heldVoted = row || facts.held.includes("voted");
    const heldRegistered = row || facts.held.includes("registered");
    const number = (a: Answer, held: boolean): number | null =>
      !held && typeof a === "number" ? a : null;
    const voted = number(facts.voted, heldVoted);
    const registered = number(facts.registered, heldRegistered);
    const parts = [facts.active, facts.inactive, facts.other].filter((x) => typeof x === "number");
    const total = facts.registered;
    // The file's parts can add up to more than its total: then none of them is shown.
    const badParts = typeof total === "number" && parts.reduce((a, b) => a + b, 0) > total;
    const heldParts = heldRegistered || badParts;
    const active = number(facts.active, heldParts);
    const inactive = number(facts.inactive, heldParts);
    const other = number(facts.other, heldParts);
    const counted = facts.combined;
    if (voted === null && registered === null) {
      if (!heldVoted && !heldRegistered)
        return empty(
          source,
          date,
          counted
            ? `No numbers of its own. The federal file says: "${counted}".`
            : "The federal file has a row for this place but no numbers in it.",
        );
      const why = row
        ? `The federal file's rows for 17 ${stateName(place.state)} towns, from Salisbury to St. Johnsbury, do not fit those towns' sizes or earlier surveys, so we do not show them.`
        : "The file's counts do not fit this place's size or earlier surveys, so we do not show them.";
      const none = empty(source, date, `Not shown. ${why}`);
      return {
        ...none,
        card: {
          basis: "reported",
          headline: "Not shown",
          period: `General election of ${periodText(file.election)}`,
          source: SURVEY_LINK,
          citation: `The federal election survey's counts for ${place.name} in ${year} do not fit its size or earlier surveys, so Open Data Works does not show them. Source: ${TURNOUT_LABEL}, ${year}, ${TURNOUT_PAGE_URL}`,
          details: [{ label: "Row in the file", value: facts.rows.join("; ") }],
          cautions: [why, "The survey's own files are at the link."],
        },
      };
    }

    const share = (of: number | null): string | null =>
      voted !== null && of !== null && of > 0 && voted <= of
        ? `${((100 * voted) / of).toFixed(1)}%`
        : null;
    const ofRegistered = share(registered);
    const ofActive = active === registered ? null : share(active);
    const people = (n: number, verb: string): string =>
      `${n === 1 ? "1 person" : `${count(n)} people`} ${verb}`;
    const headline =
      voted === null
        ? plural(registered!, "registered voter")
        : registered === null
          ? people(voted, "voted")
          : `${people(voted, "voted")}, ${count(registered)} registered`;
    const election = periodText(file.election);
    const units = facts.rows;
    const area =
      units.length === 1
        ? units[0]!
        : `${units.length} rows added up: ${units[0]} to ${units.at(-1)}`;
    const shown = (a: Answer, held: boolean): string =>
      held ? HELD_BACK : typeof a === "number" ? count(a) : ANSWER_WORDS[a];
    const shownPart = (a: Answer): string =>
      badParts && !heldRegistered ? "Not shown, the parts do not add up" : shown(a, heldRegistered);

    const why =
      heldVoted || heldRegistered
        ? `The file's count of ${heldVoted ? "people who voted" : "registered voters"} does not fit this place's ${heldVoted ? "registered voters or earlier surveys" : "size or earlier surveys"}, so we do not show it. The survey's own files are at the link.`
        : null;
    const more =
      voted !== null && registered !== null && voted > registered
        ? "More people voted than the file lists as registered, so we show no share. This can happen when people who signed up on Election Day are left out of the registered count."
        : "The survey asks for everyone who signed up in time to vote, including on Election Day where that is allowed. Some offices leave those people out of the registered count.";
    const lists =
      ofRegistered || ofActive
        ? "Voter lists can hold people who have moved or died. The survey's authors warn that this makes a share of registered voters less reliable. It is not the share of all citizens who voted."
        : null;
    const scope = turnoutScope(place, units.length, file);
    const compare = "States keep voter lists differently. Do not compare this with another state.";
    const cautions = [
      why,
      // Only carried when one count is more than CROWDED_TIMES the other (buildTurnout), so say why.
      facts.voted2020 !== null
        ? "The surveys of 2020 and 2024 give quite different counts of voters here, so both are shown. The change may be real, the counts may cover different places, or one may not be right."
        : null,
      counted ? `The file says: "${counted}".` : null,
      facts.note ? `The election office wrote in the file: "${facts.note}"` : null,
      scope,
      registered !== null && voted !== null ? more : null,
      badParts && !heldRegistered
        ? "The file's active, inactive and other voters add up to more than its total, so we do not show them."
        : null,
      voted !== null && active !== null && voted > active && ofRegistered
        ? "More people voted than were on the active list, so we show no share of active voters."
        : null,
      lists,
      place.state === "ND" ? "North Dakota does not register voters." : null,
      TURNOUT_STATE_NOTES[place.state] ?? null,
      compare,
      "Election offices fill in the survey. It can differ from the official results.",
    ].filter((x): x is string => x !== null);
    return {
      section: section(
        "voter_turnout",
        "Voters and turnout",
        source,
        date,
        [
          {
            election_date: file.election,
            reported_for: units.join("; "),
            voted,
            registered,
            registered_active: active,
            registered_inactive: inactive,
            registered_other: other,
          },
        ],
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline,
        period: `General election of ${election}`,
        source: SURVEY_LINK,
        citation: `In the general election of ${election}, ${[
          voted === null ? null : people(voted, "voted"),
          registered === null
            ? null
            : `${count(registered)}${voted === null ? " people" : ""} were registered to vote`,
        ]
          .filter(Boolean)
          .join(
            " and ",
          )} in ${place.name}, as reported by election offices for ${area}. Source: ${TURNOUT_LABEL}, ${year}, ${TURNOUT_PAGE_URL}`,
        details: [
          { label: "People who voted", value: shown(facts.voted, heldVoted) },
          ...(facts.voted2020 !== null
            ? [{ label: "People who voted on Nov 3, 2020", value: count(facts.voted2020) }]
            : []),
          { label: "Registered voters", value: shown(facts.registered, heldRegistered) },
          { label: "Of those, active", value: shownPart(facts.active) },
          { label: "Of those, inactive", value: shownPart(facts.inactive) },
          ...(other ? [{ label: "Of those, other", value: count(other) }] : []),
          ...(ofRegistered
            ? [{ label: "Voted, as a share of all registered", value: ofRegistered }]
            : []),
          ...(ofActive
            ? [{ label: "Voted, as a share of active registered", value: ofActive }]
            : []),
          { label: "Reported for", value: area },
        ],
        cautions,
      },
    };
  },
};

const MAUI_COUNTY = "189877";
/** Whose voters the row covers, when that is not simply this government's. */
function turnoutScope(
  place: NumberPlace,
  rows: number,
  file: Pick<TurnoutBundle, "merged">,
): string | null {
  const whole = file.merged[place.id];
  if (whole)
    return `This government is merged with its ${place.state === "LA" ? "parish" : "county"}. The counts cover all of it, including the voters of ${plural(whole[1], "other city or town", "other cities and towns")} inside it.`;
  const city = TURNOUT_CITY_BOARDS[place.id];
  if (city)
    return city.role === "city"
      ? `This city has its own election board, and the counts are that board's.${city.partly ? ` Voters in the parts of the city outside ${city.county} are counted with their own counties.` : ""}`
      : `The county's row leaves out ${city.city}, which has its own election board.`;
  if (rows > 1 && place.state === "NY") return "The counts are the five boroughs' rows added up.";
  if (rows > 1) return "The counts are the city's wards added up.";
  if (TOWN_STATES.has(place.state)) return null;
  if (place.gov_type !== "county") return null;
  if (place.state === "VA")
    return "The counts cover the whole county and its towns. Cities in Virginia are not part of a county and are counted on their own.";
  if (place.id === MAUI_COUNTY)
    return "The counts cover the whole county, and Kalawao County, whose elections it runs.";
  return "The counts cover the whole county, including its cities and towns.";
}

// ── Property tax (states' own files, shipped with the api) ────────────────────────────────────

/** What the section says when a state's file has no line for a government. Never "no tax". */
export const NO_TAX_LINE =
  "Not matched. We found no figure for this government in the state's file. That does not mean it has no property tax.";

/**
 * toFixed alone turns 0.77745 into 0.7774: the binary number is a hair under its decimal. The nudge is
 * far smaller than any digit the states give (at most six decimals).
 */
const roundHalfUp = (n: number, decimals: number): number =>
  Math.round(n * 10 ** decimals + 1e-7) / 10 ** decimals;

/** "$17.84", "$10.125": two decimals, more when the figure has them, up to the state's own most. */
function rateText(rate: number, decimals: number): string {
  const least = 10 ** -decimals;
  if (rate > 0 && rate < least / 2) return `under $${least.toFixed(decimals)}`;
  const s = roundHalfUp(rate, decimals).toFixed(decimals);
  return `$${s.slice(0, s.indexOf(".") + 3)}${s.slice(s.indexOf(".") + 3).replace(/0+$/, "")}`;
}
/**
 * "$5,000 more (4.3%)" against the year before. Worked out from the two figures as the card shows
 * them (`decimals` places), so a reader who subtracts them gets the same answer.
 */
function changeText(
  now: number,
  before: number,
  decimals: number,
  money: (n: number) => string,
): string {
  const [a, b] = [roundHalfUp(now, decimals), roundHalfUp(before, decimals)];
  if (a === b) return "No change";
  const share = (100 * Math.abs(a - b)) / b;
  const percent = share < 0.05 ? "under 0.1%" : `${share.toFixed(1)}%`;
  return `${money(Math.abs(a - b))} ${a > b ? "more" : "less"}${b > 0 ? ` (${percent})` : ""}`;
}

const propertyTax: NumberDataset = {
  id: "property_tax",
  section: "property_tax",
  label: "Property tax",
  statements: () => [],
  read(_results, place, files) {
    const title = "Property tax";
    const file = files.property_tax;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("property_tax", title, source, date, [], why),
      card: null,
    });
    const code = place.state;
    if (!file) return empty("State tax files", null, "We could not read our property tax file.");
    const held = isTaxState(code) ? file.files[code] : undefined;
    if (!isTaxState(code) || !held)
      return empty("State tax files", null, `We hold no property tax file for ${stateName(code)}.`);
    const st: TaxState = TAX_STATES[code];
    const date = fetchedDay(held);
    const facts = taxFacts(file, place.id);
    if (!facts) return empty(st.publisher, date, NO_TAX_LINE);
    const { newest, before, earlier, missing_year, jumps } = facts;
    const [year, levy, rate] = newest;
    const per = st.rate && `$${count(st.rate.per)} of ${st.rate.of}`;
    const decimals = st.rate?.decimals ?? 2;
    const money = (r: number): string => rateText(r, decimals);
    const yearText = (y: number): string =>
      st.year === "fiscal_year" ? `Budget year ending in ${y}` : `Tax year ${y}`;
    const period = yearText(year);
    const what =
      levy !== null
        ? `${shortUsd(levy)} in property tax`
        : `Property tax rate of ${money(rate ?? 0)} per ${per}`;
    const line = (label: string, i: 1 | 2, text: (n: number) => string): NumberDetail[] => {
      const past = earlier.filter((p) => p[i] !== null);
      return past.length
        ? [
            { label: `${label}, earlier years`, value: null, heading: true },
            ...past.map((p: TaxPoint) => ({ label: String(p[0]), value: text(p[i]!) })),
          ]
        : [];
    };
    const cautions = [
      missing_year !== null
        ? `The state's file has no ${missing_year} figure we can use for this place. This is the newest one we have.`
        : null,
      jumps.length
        ? `${jumps.length === 1 ? `The figure for ${jumps[0]} is` : `The figures for ${jumps.join(", ")} are`} very different from the year before. We show each as the state's file gives it. The government can say what changed.`
        : null,
      st.bills?.[place.id] ??
        st.bill ??
        "This is only this government's part. A property tax bill can also include schools, the county, a city or town, and special districts.",
      st.rate
        ? "A lower rate does not by itself mean a lower tax, because property values change too. Each state counts value its own way, so do not compare this rate with one in another state."
        : null,
      ...st.notes,
      st.table ? `The table's own page is ${st.table.address}` : null,
      place.gov_type === "township" ? (st.town_note ?? null) : null,
    ].filter((x): x is string => x !== null);
    const cite = [
      levy === null ? null : `${usd(levy)} in property tax`,
      rate === null ? null : `a rate of ${money(rate)} per ${per}`,
    ].filter(Boolean);
    return {
      section: section(
        "property_tax",
        title,
        st.publisher,
        date,
        [newest, ...earlier].map(([y, l, r]) => ({
          year: y,
          levy_usd: l,
          rate_usd: r,
          rate_per: st.rate && `${st.rate.per} of ${st.rate.of}`,
        })),
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline: what,
        period,
        source: {
          label: st.table ? `${st.publisher}, "${st.table.name}", ${year}` : st.publisher,
          url: st.page_url,
        },
        citation: `${place.name}: ${cite.join(", ")} (${period.toLowerCase()}). Source: ${st.publisher}, ${st.table ? `"${st.table.name}", ` : ""}${st.table?.address ?? st.page_url}`,
        details: [
          ...(levy === null ? [] : [{ label: "Property tax", value: usd(levy) }]),
          ...(rate === null ? [] : [{ label: `Rate per ${per}`, value: money(rate) }]),
          ...(before && levy !== null && before[1] !== null
            ? [
                {
                  label: `Tax compared with ${before[0]}`,
                  value: changeText(levy, before[1], 0, usd),
                },
              ]
            : []),
          ...(before && rate !== null && before[2] !== null
            ? [
                {
                  label: `Rate compared with ${before[0]}`,
                  value: changeText(rate, before[2], decimals, money),
                },
              ]
            : []),
          ...line("Property tax", 1, usd),
          ...line("Rate", 2, money),
        ],
        cautions,
      },
    };
  },
};

// ── Local pension funds (states' own files, shipped with the api) ─────────────────────────────

/** What the section says when a state's file has no line for a government. Never "no pension". */
export const NO_PENSION_LINE =
  "Not matched. We found no local pension figures for this government in the state's file. Its workers may still have a pension, for example in a plan the state runs.";

/** California has files for counties; Pennsylvania's and Connecticut's have cities and towns only. */
export const COUNTY_PENSION_LINE =
  "The state file we use does not cover counties. This county may have a pension plan of its own.";

/** "57.3%", never "100.0%" for a plan with a little less than all of it. */
const shareText = (share: number): string =>
  share < 100 && share >= 99.95 ? "just under 100%" : `${roundHalfUp(share, 1).toFixed(1)}%`;
/** Where only the difference is known. */
const gapText = (short: number): string =>
  short === 0 ? "$0" : `${usd(Math.abs(short))} ${short > 0 ? "more promised" : "more set aside"}`;
function pensionText(
  y: Pick<PensionYear, "promised" | "set_aside" | "share"> & { short: number | null },
): string {
  if (y.promised === 0 && y.set_aside === 0) return "$0 in the state's file";
  if (y.promised !== null && y.set_aside !== null)
    return `${usd(y.set_aside)} of ${usd(y.promised)}${y.share === null ? "" : ` (${shareText(y.share)})`}`;
  return y.short === null ? NONE_LISTED : gapText(y.short);
}
const planText = ([, promised, set_aside, short]: PensionPlan): string =>
  pensionText({
    promised,
    set_aside,
    short,
    share: promised && set_aside !== null ? (100 * set_aside) / promised : null,
  });

const pensions: NumberDataset = {
  id: "pensions",
  section: "pensions",
  label: "Local pensions",
  statements: () => [],
  read(_results, place, files) {
    const title = "Local pensions";
    const file = files.pensions;
    const empty = (source: string, date: string | null, why: string): Read => ({
      section: section("pensions", title, source, date, [], why),
      card: null,
    });
    const code = place.state;
    if (!file) return empty("State pension files", null, "We could not read our pension file.");
    const held = isPensionState(code) ? file.files[code] : undefined;
    if (!isPensionState(code) || !held)
      return empty("State pension files", null, `We hold no pension file for ${stateName(code)}.`);
    const st: PensionState = PENSION_STATES[code];
    const page_url = (place.gov_type === "county" && st.county_page_url) || st.page_url;
    const date = fetchedDay(held);
    const facts = pensionFacts(file, place.id);
    if (!facts)
      return empty(
        st.publisher,
        date,
        place.gov_type === "county" && !st.county_page_url ? COUNTY_PENSION_LINE : NO_PENSION_LINE,
      );
    const [newest, ...earlier] = facts.years;
    if (!newest)
      return empty(
        st.publisher,
        date,
        "The state's file lists a pension plan here, but not every amount.",
      );
    const { promised, set_aside, short, share, plans } = newest;
    const both = promised !== null && set_aside !== null;
    const period = `${st.year === "fiscal_year" ? "Budget year ending in" : "State report of"} ${newest.year}`;
    const sentence = (money: (n: number) => string): string =>
      both
        ? `${money(set_aside)} set aside for ${money(promised)} in promised pensions`
        : short === 0
          ? "$0 difference between pensions promised and money set aside"
          : short > 0
            ? `${money(short)} more in pensions promised than set aside`
            : `${money(-short)} more set aside than promised in pensions`;
    const cautions = [
      facts.missing_year !== null
        ? `The state's file has no complete ${facts.missing_year} figures for this place.`
        : null,
      facts.gaps.length
        ? `Some years have no complete figures in the state's file, so they are not listed: ${facts.gaps.join(", ")}.`
        : null,
      short === 0 && !promised
        ? "The state's file lists $0 here. That can also mean no amount was reported."
        : null,
      facts.jumps.length
        ? `The amounts for ${facts.jumps.join(", ")} are very different from the year listed before. We show them as the state's file gives them. The government can say what changed.`
        : null,
      facts.repeats.length
        ? `The file gives the same amounts for ${facts.repeats.map(([a, b]) => `${b} and ${a}`).join(", and for ")}. They may not have been updated.`
        : null,
      facts.changed === "count"
        ? `The number of plans in the state's file is not the same every year (${facts.years.map((y) => `${y.year}: ${y.plans.length}`).join(", ")}). The years may not cover the same plans.`
        : null,
      facts.changed === "kinds"
        ? "The state's file does not list the same kinds of plan every year. The years may not cover the same plans."
        : null,
      facts.changed === "funds"
        ? "The state's file does not give every type of fund in every year. The years may not cover the same funds."
        : null,
      (promised ?? 0) > 0 && plans.some(([, p, a]) => p === 0 && a === 0)
        ? "The state's file lists $0 for one or more plans here. That can also mean no amount was reported, so the total may leave something out."
        : null,
      plans.some(([, p, a]) => p === 0 && (a ?? 0) > 0)
        ? "The state's file lists $0 promised for a plan that has money set aside. The plan may have no members now, or no amount was reported."
        : null,
      plans.some(([, p, a]) => p !== null && p > 0 && p === a)
        ? "A plan can have the two amounts equal because each worker has an account of their own. Then the plan promises only what is in the account."
        : null,
      short > 0
        ? "A gap does not by itself mean pensions will go unpaid. Governments pay into a plan over many years."
        : null,
      "The amount promised is an estimate. It depends on how long people live, future pay and what the money earns.",
      st.covers,
      ...st.notes,
      st.older && facts.years.some((y) => y.year < st.older!.before)
        ? `The years before ${st.older.before} are from an older file of the state: ${place.gov_type === "county" ? st.older.county_page_url : st.older.page_url}`
        : null,
    ].filter((x): x is string => x !== null);
    return {
      section: section(
        "pensions",
        title,
        st.publisher,
        date,
        facts.years.flatMap((y) =>
          y.plans.map(([plan, p, a, s]) => ({
            year: y.year,
            plan,
            promised_usd: p,
            set_aside_usd: a,
            promised_minus_set_aside_usd: p !== null && a !== null ? p - a : s,
          })),
        ),
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline: sentence(shortUsd),
        period,
        source: { label: st.publisher, url: page_url },
        citation: `${place.name}: ${sentence(usd)} (${period.charAt(0).toLowerCase()}${period.slice(1)}). Source: ${st.publisher}, ${page_url}`,
        details: [
          ...(both
            ? [
                { label: "Promised", value: usd(promised) },
                { label: "Set aside", value: usd(set_aside) },
              ]
            : []),
          ...(share === null ? [] : [{ label: "Share set aside", value: shareText(share) }]),
          { label: "Difference", value: gapText(short) },
          {
            label: both ? "Each plan, as the state lists it" : "By type of fund",
            value: null,
            heading: true,
          },
          ...plans.map((p) => ({ label: p[0], value: planText(p) })),
          ...(earlier.length
            ? [
                { label: "Earlier years", value: null, heading: true as const },
                ...earlier.map((y) => ({ label: String(y.year), value: pensionText(y) })),
              ]
            : []),
        ],
        cautions,
      },
    };
  },
};

// ── How pension money is invested (Census survey, shipped with the api) ───────────────────────

const pctText = (n: number): string => `${Number(n.toFixed(2))}%`;
const LEFT_OUT = 7;
const INVESTMENT_LINES: readonly {
  label: string;
  at: 1 | 2 | 3 | 4 | 5 | 6;
  text: (value: number, year: InvestmentYear) => string;
}[] = [
  { label: "Total investments", at: 1, text: usd },
  { label: "Cash and short-term", at: 2, text: (n, y) => usd(n) + ofTotal(n, y) },
  { label: "Long-term investments", at: 3, text: (n, y) => usd(n) + ofTotal(n, y) },
  { label: "Return for the year", at: 4, text: pctText },
  { label: "Investment costs", at: 5, text: usd },
  { label: "Return the plan counts on", at: 6, text: pctText },
];
/** " (3.2%)", only where the two parts make up the total. */
function ofTotal(part: number, [, total, cash, long]: InvestmentYear): string {
  if (!total || total < 0 || part < 0 || Math.abs((cash ?? 0) + (long ?? 0) - total) > 2) return "";
  return ` (${shareText((100 * part) / total)})`;
}

// California's own files on the same card: other figures for the same plans, under their own headings.

const BOTH_SOURCES =
  "The Census survey and the California State Controller can have different figures for the same plan and year. We show both and say which is which.";
const NO_STATE_FIGURES = {
  time_weighted_1y_pct: null,
  time_weighted_3y_pct: null,
  time_weighted_5y_pct: null,
  dollar_weighted_1y_pct: null,
  dollar_weighted_3y_pct: null,
  dollar_weighted_5y_pct: null,
  net_return_1y_pct: null,
  administration_costs_usd: null,
} as Record<string, number | null>;

function californiaPart(
  place: NumberPlace,
  file: CaliforniaReturnsBundle | undefined,
): { alone: Read | null; details: NumberDetail[]; cautions: string[]; rows: Row[] } | null {
  const facts = file && californiaFacts(file, place.id);
  if (!facts) return null;
  const src = CALIFORNIA_RETURNS;
  const given = (texts: string[]): string => texts.join(", ") || "Not reported";
  const cost = (n: number | null): string => (n === null ? "Not reported" : usd(n));
  const details = facts.plans.flatMap(({ name, other, now, earlier }): NumberDetail[] => [
    {
      label: `${name}${other ? ", a separate body" : ""} (State Controller, budget year ending in ${now[0]})`,
      value: null,
      heading: true,
    },
    { label: "Return over 1 year", value: given(oneYear(now)) },
    { label: "Return over 3 years, a year", value: given(returnKinds(now, 3)) },
    { label: "Return over 5 years, a year", value: given(returnKinds(now, 5)) },
    { label: "Investment costs", value: cost(now[8]) },
    { label: "Administration costs", value: cost(now[9]) },
    ...(earlier.length
      ? [
          {
            label: `${name}: return over 1 year, earlier years`,
            value: null,
            heading: true as const,
          },
          // A year in between that the plan gave no return for is said, not skipped.
          ...Array.from({ length: now[0] - earlier.at(-1)![0] }, (_, i) => {
            const year = now[0] - 1 - i;
            const y = earlier.find((e) => e[0] === year);
            return { label: String(year), value: given(y ? oneYear(y) : []) };
          }),
        ]
      : []),
  ]);
  const years = facts.plans.flatMap((p) => [p.now, ...p.earlier]);
  const rates = years.flatMap((y) => y.slice(1, 8));
  const cautions = [
    rates.some((r) => r !== null && Math.abs(r) > CALIFORNIA_ODD_RETURN)
      ? "One of the returns in the state's files looks unusual. We show it as the plan reported it. The plan can say what it covers."
      : null,
    ...facts.plans.flatMap((p) => [
      p.no_income.length
        ? `${p.name}: the ${place.gov_type === "county" ? "county" : "city"} reported this return for a plan with no investment income in the state's files (${yearRuns(p.no_income)}).`
        : null,
      p.far_apart.length
        ? `${p.name}: the 1-year returns for ${yearRuns(p.far_apart)} are more than 5 points apart. The way of counting can explain that, or a figure filed under another year. We show them as the plan reported them.`
        : null,
    ]),
    rates.some((r) => r === 0)
      ? "A return of 0% in the state's files can mean that none was reported."
      : null,
    "A return over 3 or 5 years is meant to be the average for one year.",
    "A time-weighted return leaves out the effect of money paid in or taken out. A dollar-weighted return, also called money-weighted, includes it. The two can differ a lot, so compare a return only with one of the same kind.",
    "The state's files cover plans that a city, a county or another local body runs itself. Many cities in California use a plan the state runs.",
    "Administration costs are the costs of running the plan, apart from investment costs.",
    "By type of investment, such as stocks or bonds: not in the files we could read.",
    `The state's figures are from ${src.page_url}; investment costs from ${src.investment_costs_url}; administration costs from ${src.administration_url}.${
      years.some((y) => y[0] < CALIFORNIA_RETURNS_NEWER)
        ? ` Returns before ${CALIFORNIA_RETURNS_NEWER} are from an older file, ${src.older_page_url}.`
        : ""
    }`,
  ].filter((x): x is string => x !== null);
  const rows = (file.governments[place.id]?.plans ?? []).flatMap((p) =>
    p.years.map(
      ([y, t1, t3, t5, d1, d3, d5, net, investing, administration]): Row => ({
        source: src.publisher,
        year: y,
        plan: p.name,
        part_of_total: "no",
        investments_usd: null,
        cash_usd: null,
        long_term_usd: null,
        return_pct: null,
        investment_costs_usd: investing,
        assumed_return_pct: null,
        left_out: null,
        time_weighted_1y_pct: t1,
        time_weighted_3y_pct: t3,
        time_weighted_5y_pct: t5,
        dollar_weighted_1y_pct: d1,
        dollar_weighted_3y_pct: d3,
        dollar_weighted_5y_pct: d5,
        net_return_1y_pct: net,
        administration_costs_usd: administration,
      }),
    ),
  );
  const lead = californiaLead(facts);
  const sentence =
    lead &&
    `${oneYear(lead.now)[0]} return ${lead.no_income.includes(lead.now[0]) ? "reported for a pension plan with no investment income" : "on pension investments"}`;
  const period = lead && `Budget year ending in ${lead.now[0]}`;
  const alone: Read | null =
    !sentence || !period
      ? null
      : {
          section: section(
            "pension_investments",
            "Pension investments",
            src.publisher,
            fetchedDay(file.files),
            rows,
            "",
            { note: cautions.join(" ") },
          ),
          card: {
            basis: "reported",
            headline: sentence,
            period,
            source: { label: src.publisher, url: src.page_url },
            citation: `${place.name}: ${sentence} (${period}). Source: ${src.publisher}, ${src.page_url}`,
            details,
            cautions: [
              "The Census survey of pension plans has no reported total that we can tie to this government, so we do not show how much is invested.",
              ...cautions,
            ],
          },
        };
  return { alone, details, cautions, rows };
}

const pensionInvestments: NumberDataset = {
  id: "pension_investments",
  section: "pension_investments",
  label: "Pension investments",
  statements: () => [],
  read(_results, place, files) {
    const title = "Pension investments";
    const src = CENSUS_PENSIONS;
    const file = files.census_pensions;
    const state = californiaPart(place, files.california_returns);
    const date = file ? fetchedDay(file.files) : null;
    const empty = (why: string): Read => ({
      section: section("pension_investments", title, src.publisher, date, [], why),
      card: null,
    });
    if (!file) return empty("We could not read our file of this survey.");
    const facts = investmentFacts(file, place.id);
    const lead = facts?.bodies.find((b) => b.year[1] !== null);
    if (!facts || (!facts.now && !lead))
      return (
        state?.alone ??
        empty(
          "Not matched. The survey has no reported total that we can tie to this government. Its workers may still have a pension, for example in a plan the state runs.",
        )
      );
    const { now, own, bodies, others, later } = facts;
    const year = now?.year ?? lead!.year[0];
    const total = now?.total ?? lead!.year[1]!;
    const sentence = (money: (n: number) => string): string =>
      !now
        ? `${money(total)} in the pension plan of a separate body`
        : now.counted === now.known
          ? `${money(total)} in pension investments`
          : `${money(total)} in ${now.counted} of ${now.known} pension plans`;
    const period = `Census survey of ${year}`;
    const given = own.flatMap((p) => (p.year ? [p.year] : []));
    const shown = [...given, ...bodies.map((b) => b.year)];
    const left = shown.filter((y) => y[LEFT_OUT]).length;
    // A total we leave out takes its two parts with it; those three are not "not reported".
    const missing = given.reduce(
      (n, y) => n + INVESTMENT_LINES.filter((l) => y[l.at] === null).length - (y[LEFT_OUT] ? 3 : 0),
      0,
    );
    const unasked = own.filter((p) => !p.year).length;
    const silent = given.filter((y) => y[1] === null && !y[LEFT_OUT]).length;
    const plansText = (n: number): string => (n === 1 ? "1 plan" : `${n} plans`);
    const jump = [now, ...others]
      .filter((t): t is InvestmentTotal => t !== null && t.total > 0 && t.counted === t.known)
      .sort((a, b) => b.year - a.year)
      .find((t, i, all) => {
        const before = all[i + 1];
        return before && (t.total > before.total * 3 || t.total * 3 < before.total);
      });
    const cautions = [
      silent
        ? `${plansText(silent)} here gave no total for ${year}, so the total leaves ${silent === 1 ? "it" : "them"} out.`
        : null,
      unasked
        ? `${plansText(unasked)} here ${unasked === 1 ? "was" : "were"} not asked in ${year}, so the total leaves ${unasked === 1 ? "it" : "them"} out.`
        : null,
      year < file.latest
        ? `The newest survey is of ${file.latest}. We show ${year} because more of these plans have a total that year.`
        : null,
      missing
        ? `Of the ${given.length * INVESTMENT_LINES.length} figures for this government's plans, ${missing} ${missing === 1 ? "is" : "are"} not reported. The Census Bureau fills some gaps with its own estimates. We leave those out.`
        : null,
      total === 0 || shown.some((y) => y[1] === 0)
        ? "A total of $0 can mean that pensions are paid from the yearly budget, or that no amount was reported."
        : null,
      now?.same
        ? "Two plans here give the same total. It may be one fund, so we count it once."
        : null,
      left
        ? `We left out ${left === 1 ? "one total" : `${left} totals`} in the survey, because other figures for the same plan do not fit: it is $0 beside an amount elsewhere, or far from what the plan says it holds.`
        : null,
      later
        ? `${plansText(later)} here ${later === 1 ? "is" : "are"} in the survey only after ${year}, so the total leaves ${later === 1 ? "it" : "them"} out.`
        : null,
      shown.some((y) => y[1] !== null && y[1] > 0 && y[1] < 5000)
        ? "A total this small may have been given in thousands of dollars. We show it as the survey gives it."
        : null,
      jump
        ? `The total for ${jump.year} is very different from the one before it. We show both as the survey gives them. The government can say what changed.`
        : null,
      shown.some((y) => odd(y[4], 60) || odd(y[6], 12))
        ? "One of the percentages here looks unusual. We show it as the survey gives it."
        : null,
      bodies.length
        ? "Plans of bodies such as a hospital, a utility or a school board are listed apart and are not in the government's total."
        : null,
      `The survey of ${year} covers budget years that ended between July ${year - 1} and June ${year}.`,
      "The Census Bureau asks every plan only in years that end in 2 or 7. In other years it asks some of them.",
      "One year's return says little by itself, because markets rise and fall. The return a plan counts on is for many years.",
      shown.some((y) => y[0] >= 2022 && y[4] !== null)
        ? "The survey rounds returns to whole percents since 2022."
        : null,
      "Investment costs may leave out fees that are taken inside a fund.",
      "Many local workers are in a plan the state runs. Such plans are not counted here.",
      ...(state ? [BOTH_SOURCES, ...state.cautions] : []),
    ].filter((x): x is string => x !== null);
    const planLines = (name: string, y: InvestmentYear | null): NumberDetail[] => [
      { label: name, value: null, heading: true as const },
      ...(y
        ? INVESTMENT_LINES.map((l) => ({
            label: l.label,
            value:
              y[l.at] !== null
                ? l.text(y[l.at]!, y)
                : y[LEFT_OUT] && l.at <= 3
                  ? "Left out, see the notes"
                  : "Not reported",
          }))
        : [{ label: "Total investments", value: `Not asked in ${year}` }]),
    ];
    return {
      section: section(
        "pension_investments",
        title,
        src.publisher,
        date,
        (file.governments[place.id]?.plans ?? [])
          .flatMap((p) =>
            p.years.map(
              ([y, investments_usd, cash, long, ret, costs, assumed, left_out]): Row => ({
                source: "Census survey",
                year: y,
                plan: p.name,
                part_of_total: p.other ? "no" : "yes",
                investments_usd,
                cash_usd: cash,
                long_term_usd: long,
                return_pct: ret,
                investment_costs_usd: costs,
                assumed_return_pct: assumed,
                left_out: left_out ? "yes" : null,
                ...NO_STATE_FIGURES,
              }),
            ),
          )
          .concat(state?.rows ?? []),
        "",
        { note: cautions.join(" ") },
      ),
      card: {
        basis: "reported",
        headline: sentence(shortUsd),
        period,
        source: { label: src.publisher, url: src.page_url },
        citation: `${place.name}: ${sentence(usd)} (${period}). Source: ${src.publisher}, ${src.page_url}`,
        details: [
          ...(now && now.known > 1
            ? [
                { label: "Total of the plans below", value: usd(now.total) },
                { label: "Plans with a reported total", value: `${now.counted} of ${now.known}` },
              ]
            : []),
          ...own.flatMap((p) => planLines(p.name, p.year)),
          ...bodies.flatMap((b) =>
            planLines(
              `Not in the total: ${b.name}${b.year[0] === year ? "" : ` (${b.year[0]})`}`,
              b.year,
            ),
          ),
          ...(others.length
            ? [
                { label: "Total in other years", value: null, heading: true as const },
                ...others.map((t) => ({
                  label: String(t.year),
                  value: `${usd(t.total)}${t.known > 1 ? ` (${t.counted} of ${t.known} plans)` : ""}`,
                })),
              ]
            : []),
          ...(state?.details ?? []),
        ],
        cautions,
      },
    };
  },
};
/** Outside what such a rate can well be: 0.07 for 7%, or 675 for 6.75%. */
const odd = (rate: number | null, top: number): boolean =>
  rate !== null && rate !== 0 && (Math.abs(rate) < 0.2 || Math.abs(rate) > top);

// ── The registry ──────────────────────────────────────────────────────────────────────────────

/** Every dataset of the numbers block, in page order. Add a dataset by adding an entry. */
export const NUMBER_DATASETS: readonly NumberDataset[] = [
  money,
  jobs,
  permits,
  bridges,
  grants,
  water,
  sewage,
  opioid,
  turnout,
  libraries,
  electric,
  transit,
  propertyTax,
  pensions,
  pensionInvestments,
];

/**
 * Datasets with a finished card that is not public yet: only GET /admin/numbers-check reads them.
 * Moved to NUMBER_DATASETS once their blind check is committed (numbers-check.test.ts holds the
 * gate); the section id moves from DRAFT_SECTION_IDS to SECTION_IDS with it.
 */
export const NUMBER_DRAFTS: readonly NumberDataset[] = [];

/** Every dataset's queries, for the profile's batch (none for a stored file); readNumbers takes the results in this order. */
export function numberStatements(
  db: D1Database,
  place: NumberPlace,
  datasets: readonly NumberDataset[] = NUMBER_DATASETS,
): D1PreparedStatement[] {
  return datasets.flatMap((d) => d.statements(db, place));
}

/** Each dataset's section, and the block the page draws. */
export function readNumbers(
  db: D1Database,
  place: NumberPlace,
  results: readonly unknown[],
  files: BundledFiles = {},
  datasets: readonly NumberDataset[] = NUMBER_DATASETS,
): { sections: Section[]; numbers: NumbersBlock } {
  const sections: Section[] = [];
  const numbers: NumbersBlock = {
    intro: `From national and state files, not ${placeWord(place)}'s own books. Each number has its own year.`,
    cards: [],
    missing: [],
    source_cautions: [],
  };
  let at = 0;
  for (const d of datasets) {
    if (d.storedFile && !files[d.storedFile]) continue;
    const n = d.statements(db, place).length;
    const { section: sec, card, why } = d.read(results.slice(at, at + n), place, files);
    at += n;
    sections.push(sec);
    const { id, section: sectionId, label } = d;
    if (!card) {
      numbers.missing.push({ id, section: sectionId, label, why: why ?? sec.checked ?? "" });
      continue;
    }
    numbers.cards.push({
      id,
      section: sectionId,
      label,
      ...card,
      basis_label: NUMBER_BASIS[card.basis],
    });
    if (d.source_caution)
      numbers.source_cautions.push({
        source: d.source_caution.source,
        statements: [...d.source_caution.statements],
      });
  }
  return { sections, numbers };
}
