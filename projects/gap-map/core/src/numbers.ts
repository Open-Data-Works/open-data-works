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
import { GRANTS_LABEL, GRANTS_PAGE_URL, grantFacts } from "./federal-grants.js";
import { NBI_LABEL, NBI_PAGE_URL, bridgeFacts, type BridgeFacts } from "./nbi.js";
import { OPIOID_SETTLEMENTS, OPIOID_SOURCES, isOpioidSource } from "./opioid-payments.js";
import {
  PENSION_STATES,
  isPensionState,
  pensionFacts,
  type PensionPlan,
  type PensionYear,
} from "./pensions.js";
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
import { TAX_STATES, isTaxState, taxFacts, type TaxPoint, type TaxState } from "./property-tax.js";
import { fetchedDay } from "./state-file-match.js";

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
    const source = `${GRANTS_LABEL}, fiscal year ${file.fiscal_year}`;
    const date = day(file.fetched_at);
    const facts = grantFacts(file, place.id);
    if (facts.status !== "total") return empty(source, date, NO_GRANTS);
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
        ? "The largest programs add up to more than the total, because grants in other programs were cut."
        : null;
    const asState =
      place.state === "DC"
        ? "The District is also treated as a state, so this includes grants a state would get."
        : null;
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
          },
        ],
        "",
        { note: [why, direct, net, cuts, asState, missing].filter(Boolean).join(" ") },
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
        ],
        cautions: [why, direct, net, cuts, asState, missing].filter((x): x is string => x !== null),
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

// ── Property tax (states' own files, shipped with the api) ────────────────────────────────────

/** What the section says when a state's file has no line for a government. Never "no tax". */
export const NO_TAX_LINE =
  "Not matched. We found no figure for this government in the state's file. That does not mean it has no property tax.";

/** "$17.84", "$10.125": two decimals, more when the figure has them, up to the state's own most. */
function rateText(rate: number, decimals: number): string {
  const least = 10 ** -decimals;
  if (rate > 0 && rate < least / 2) return `under $${least.toFixed(decimals)}`;
  const s = rate.toFixed(decimals);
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
  const [a, b] = [Number(now.toFixed(decimals)), Number(before.toFixed(decimals))];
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
      missing_year !== null ? `The state's file has no ${missing_year} line for this place.` : null,
      jumps.length
        ? `${jumps.length === 1 ? `The figure for ${jumps[0]} is` : `The figures for ${jumps.join(", ")} are`} very different from the year before. We show each as the state's file gives it. The government can say what changed.`
        : null,
      "This is only this government's part. A property tax bill can also include schools, the county, a city or town, and special districts.",
      st.rate
        ? "A lower rate does not by itself mean a lower tax, because property values change too. Each state counts value its own way, so do not compare this rate with one in another state."
        : null,
      ...st.notes,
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
        source: { label: st.publisher, url: st.page_url },
        citation: `${place.name}: ${cite.join(", ")} (${period.toLowerCase()}). Source: ${st.publisher}, ${st.page_url}`,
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
  "Not matched. We found no local pension plan for this government in the state's file. Its workers may still have a pension, for example in a plan the state runs.";

/** "57.3%", never "100.0%" for a plan with a little less than all of it. */
const shareText = (share: number): string =>
  share < 100 && share >= 99.95 ? "just under 100%" : `${share.toFixed(1)}%`;
/** Where only the difference is known. */
const gapText = (short: number): string =>
  short === 0 ? "$0" : `${usd(Math.abs(short))} ${short > 0 ? "more promised" : "more set aside"}`;
function pensionText(
  y: Pick<PensionYear, "promised" | "set_aside" | "share"> & { short: number | null },
): string {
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
  label: "Local pension plans",
  statements: () => [],
  read(_results, place, files) {
    const title = "Local pension plans";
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
    const st = PENSION_STATES[code];
    const date = fetchedDay(held);
    const facts = pensionFacts(file, place.id);
    if (!facts) return empty(st.publisher, date, NO_PENSION_LINE);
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
      short === 0 && !promised
        ? "The state's file lists $0 here. That can also mean no amount was reported."
        : null,
      short > 0
        ? "A gap does not by itself mean pensions will go unpaid. Governments pay into a plan over many years."
        : null,
      "The amount promised is an estimate. It depends on how long people live, future pay and what the money earns.",
      "These are only the plans the state lists for this government. Its workers may also be in a plan the state runs.",
      ...st.notes,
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
        source: { label: st.publisher, url: st.page_url },
        citation: `${place.name}: ${sentence(usd)} (${period.charAt(0).toLowerCase()}${period.slice(1)}). Source: ${st.publisher}, ${st.page_url}`,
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

// ── The registry ──────────────────────────────────────────────────────────────────────────────

/** Every dataset of the numbers block, in page order. Add a dataset by adding an entry. */
export const NUMBER_DATASETS: readonly NumberDataset[] = [
  money,
  jobs,
  permits,
  bridges,
  grants,
  water,
  opioid,
];

/**
 * Datasets with a finished card that is not public yet: only GET /admin/numbers-check reads them.
 * Moved to NUMBER_DATASETS once their blind check is committed (numbers-check.test.ts holds the
 * gate); the section id moves from DRAFT_SECTION_IDS to SECTION_IDS with it.
 */
export const NUMBER_DRAFTS: readonly NumberDataset[] = [propertyTax, pensions];

/** Every dataset's queries, for the profile's batch; readNumbers takes the results in this order. */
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
