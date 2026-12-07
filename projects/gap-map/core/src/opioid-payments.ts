/**
 * Opioid settlement money received by local governments (migration 0031). Each upstream file is
 * stored raw in R2 as one of OPIOID_SOURCES (registered in sources.ts); a script
 * (scripts/load-opioid-payments.mjs --source ...) re-downloads it, checks its sha256 against the
 * snapshot, shapes it with the parsers here and posts the rows to the api, which writes
 * `src_opioid_payments` (one row per recipient, settlement and payment round) or
 * `src_opioid_state_payments` (one row per state and settlement, from the national
 * administrator's dashboards).
 *
 * What the amounts are differs by publisher, so every row says (`amount_kind`):
 * - `paid`: the publisher says the payment was made (NY AG, Distributors year 1).
 * - `computed_from_notice`: the publisher computed it from a payment notice and the recipient's
 *   allocation share: MN AG rounds the AG marks received; the national administrator's Ohio
 *   Distributor payment 1 breakdown, "final for payment" (June 2022).
 * - `projected`: an estimate or a future round, never money received.
 *
 * Joining to `governments` never guesses: a recipient is linked only when its published name,
 * read as a county or a municipality, names exactly one active government of the state
 * (`matchOpioidRecipient`). Everything else is kept with match_status `ambiguous` or `unmatched`.
 *
 * Survey of which states publish per-government payments, and why only these are loaded:
 * docs/research/opioid-settlements-pilot/RECEIVED.md.
 * @module
 */
import { indexGovernmentNames, type GovernmentNameIndex } from "./cisa-dotgov.js";
import { normalizeText } from "./website-assess.js";

/** Settlement ids (the `settlement` column) → the name publishers use. */
export const OPIOID_SETTLEMENTS = {
  distributors: "Distributors (McKesson, Cardinal Health, AmerisourceBergen)",
  janssen: "Janssen (Johnson & Johnson)",
  teva: "Teva",
  allergan: "Allergan",
  walgreens: "Walgreens",
  walmart: "Walmart",
  cvs: "CVS",
  mallinckrodt: "Mallinckrodt",
  endo: "Endo",
} as const;
export type OpioidSettlement = keyof typeof OPIOID_SETTLEMENTS;
export const OPIOID_SETTLEMENT_IDS = Object.keys(OPIOID_SETTLEMENTS) as OpioidSettlement[];

export const OPIOID_AMOUNT_KINDS = ["paid", "computed_from_notice", "projected"] as const;
export type OpioidAmountKind = (typeof OPIOID_AMOUNT_KINDS)[number];

/** What a recipient is, as its published name says; each maps to one `governments.gov_type`. */
export const OPIOID_RECIPIENT_KINDS = ["county", "municipal", "township"] as const;
export type OpioidRecipientKind = (typeof OPIOID_RECIPIENT_KINDS)[number];

export const OPIOID_MATCH_STATUSES = ["matched", "ambiguous", "unmatched"] as const;
export type OpioidMatchStatus = (typeof OPIOID_MATCH_STATUSES)[number];

/**
 * Every opioid source we load: source id (sources.ts SOURCES and `source_snapshots.source`) →
 * what it is and which parser shapes it. `recipients` sources fill src_opioid_payments;
 * `states` sources fill src_opioid_state_payments.
 */
export const OPIOID_SOURCES = {
  opioid_mn_ag_payments: { table: "recipients", state: "MN", format: "xlsx" },
  opioid_ny_ag_initial_payments: { table: "recipients", state: "NY", format: "html" },
  opioid_oh_distributor_payment1: { table: "recipients", state: "OH", format: "pdf" },
  opioid_dashboard_distributor_janssen: { table: "states", state: null, format: "pdf" },
  opioid_dashboard_teva_allergan: { table: "states", state: null, format: "pdf" },
} as const;
export type OpioidSource = keyof typeof OPIOID_SOURCES;
export const OPIOID_SOURCE_IDS = Object.keys(OPIOID_SOURCES) as OpioidSource[];

export function isOpioidSource(value: string): value is OpioidSource {
  return Object.prototype.hasOwnProperty.call(OPIOID_SOURCES, value);
}

export class OpioidInputError extends Error {}

// ---------------------------------------------------------------------------------------------
// Rows

/** One payment to one recipient, as published. */
export interface OpioidPaymentRow {
  /** Position in the file's own order (stable across re-parses of the same file). */
  row_no: number;
  state: string;
  settlement: OpioidSettlement;
  /** The round as the publisher labels it ("Payment 4 (July 2024)", "Year 1 Payments"). */
  round_label: string;
  /** "YYYY-MM" or "YYYY" from the label; null when the label gives no date. */
  round_date: string | null;
  /** The recipient's name as published, read as a county or a municipality. */
  recipient_name: string;
  recipient_kind: OpioidRecipientKind;
  /** The county the publisher lists the recipient in (Ohio "ALLEN COUNTY"); null when not given. */
  recipient_county: string | null;
  amount_cents: number;
  amount_kind: OpioidAmountKind;
  /** The recipient's allocation share (0-1) when the publisher gives it; null otherwise. */
  allocation_share: number | null;
}

/** One state's totals for one settlement, from a national administrator dashboard. */
export interface OpioidStatePaymentRow {
  settlement: OpioidSettlement;
  /** The dashboard's "As of" date, YYYY-MM-DD. */
  as_of: string;
  /** State or territory name as printed ("North Carolina", "Virgin Islands"). */
  state_name: string;
  beneficiaries_eligible: number;
  beneficiaries_paid: number;
  total_allocated_cents: number;
  total_paid_cents: number;
}

export const MAX_OPIOID_UPSERT_ROWS = 500;

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

/** "(April 2022)" or "(Jan. 2024)" or "(2023)" inside a round label → "2022-04" / "2024-01" / "2023". */
export function roundDate(label: string): string | null {
  const m = /\(([A-Za-z]+)\.?\s+(\d{4})\)|\((\d{4})\)/.exec(label);
  if (!m) return null;
  if (m[3]) return m[3];
  const word = m[1]!.toLowerCase();
  const month = Object.entries(MONTHS).find(([name]) => name.startsWith(word))?.[1];
  return month ? `${m[2]}-${month}` : m[2]!;
}

/** Dollars (a number, or text like "$ 1,234.56") → whole cents. */
export function toCents(value: number | string): number {
  const n = typeof value === "number" ? value : Number(value.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) throw new OpioidInputError(`not an amount: ${String(value)}`);
  return Math.round(n * 100);
}

/**
 * A published recipient name → its kind (MN "AITKIN COUNTY", "Andover city"; OH "Shawnee
 * Township", "Geneva-On-The-Lake Village"). Anything not named a county or a township is a
 * municipality (city, village, town).
 */
export function recipientKind(name: string): OpioidRecipientKind {
  const n = name.trim();
  if (/\b(county|parish)$/i.test(n) || /^county of\b/i.test(n)) return "county";
  if (/\btownship$/i.test(n) || /^township of\b/i.test(n)) return "township";
  return "municipal";
}

// ---------------------------------------------------------------------------------------------
// A minimal XLSX reader (the script unzips the members; this reads their XML)

export interface XlsxCell {
  value: string | number | null;
  /**
   * The cell's solid fill colour, "theme:<n>" or "rgb:<ARGB>"; null when it has none. The MN AG
   * marks received rounds with blue (see MN_RECEIVED_FILLS).
   */
  fill: string | null;
}
export interface XlsxSheet {
  name: string;
  /** rows[r][c], 0-based; missing cells are absent. */
  rows: XlsxCell[][];
}

/** The zip members an XLSX workbook needs; the script reads them with `unzip -p`. */
export const XLSX_MEMBERS = {
  workbook: "xl/workbook.xml",
  rels: "xl/_rels/workbook.xml.rels",
  sharedStrings: "xl/sharedStrings.xml",
  styles: "xl/styles.xml",
} as const;

const xmlText = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, "&");

const attr = (tag: string, name: string): string | null =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** Sheet names in workbook order with the zip member each lives in. */
export function xlsxSheetMembers(
  workbookXml: string,
  relsXml: string,
): { name: string; member: string }[] {
  const targets = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) targets.set(id, target.replace(/^\/?(xl\/)?/, "xl/"));
  }
  const out: { name: string; member: string }[] = [];
  for (const m of workbookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name");
    const rid = attr(m[0], "r:id");
    const member = rid ? targets.get(rid) : undefined;
    if (name && member) out.push({ name: xmlText(name), member });
  }
  return out;
}

/** Cell style index (cellXfs) → its solid fill colour, for styles that have one. */
function styleFills(stylesXml: string): Map<number, string> {
  const fills = /<fills\b[^>]*>([\s\S]*?)<\/fills>/.exec(stylesXml)?.[1] ?? "";
  const colours = [...fills.matchAll(/<fill>([\s\S]*?)<\/fill>|<fill\/>/g)].map((m) => {
    const inner = m[1] ?? "";
    if (!/patternType="solid"/.test(inner)) return null;
    const fg = /<fgColor\b[^>]*>/.exec(inner)?.[0] ?? "";
    const theme = attr(fg, "theme");
    const rgb = attr(fg, "rgb");
    return theme !== null ? `theme:${theme}` : rgb !== null ? `rgb:${rgb.toUpperCase()}` : "other";
  });
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  const out = new Map<number, string>();
  [...xfs.matchAll(/<xf\b[^>]*>/g)].forEach((m, i) => {
    const colour = colours[Number(attr(m[0], "fillId") ?? "0")];
    if (colour) out.set(i, colour);
  });
  return out;
}

const colIndex = (ref: string): number => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** Reads one worksheet's cells (values and solid fill colours). */
export function readXlsxSheet(
  name: string,
  sheetXml: string,
  sharedStringsXml: string,
  stylesXml: string,
): XlsxSheet {
  const shared = [...sharedStringsXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    // Rich text runs: keep the text of every <t>, drop phonetic runs.
    xmlText((m[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")),
  );
  const fills = styleFills(stylesXml);
  const rows: XlsxCell[][] = [];
  for (const rm of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const r = Number(attr(rm[0], "r")) - 1;
    const row: XlsxCell[] = [];
    for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = `<c${cm[1] ?? ""}>`;
      const ref = attr(tag, "r") ?? "A1";
      const type = attr(tag, "t");
      const style = Number(attr(tag, "s") ?? "0");
      const inner = cm[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value: string | number | null = null;
      if (type === "s" && v !== undefined) value = shared[Number(v)] ?? null;
      else if (type === "inlineStr") value = xmlText(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "");
      else if (type === "str" || type === "e") value = v === undefined ? null : xmlText(v);
      else if (type === "b") value = v ?? null;
      else if (v !== undefined) value = Number(v);
      row[colIndex(ref)] = { value, fill: fills.get(style) ?? null };
    }
    rows[r] = row;
  }
  return { name, rows };
}

// ---------------------------------------------------------------------------------------------
// Minnesota Attorney General: Opioids_Payments_<YYYYMM>.XLSX

/** MN AG sheet name → settlement. Sheets not listed here hold no per-subdivision table. */
export const MN_SHEETS: Record<string, OpioidSettlement> = {
  Distributors: "distributors",
  "J&J": "janssen",
  Teva: "teva",
  Allergan: "allergan",
  Walgreens: "walgreens",
  Walmart: "walmart",
  CVS: "cvs",
  Mallinckrodt: "mallinckrodt",
  Endo: "endo",
};
/** Sheets known to hold no per-subdivision table; any other unknown sheet stops the parse. */
export const MN_OTHER_SHEETS = ["Payments Distributed", "TOTALS"] as const;

const ROUND_HEADER = /^(payment \d+|\d{4} prepay)\b/i;

/**
 * The blues the MN AG uses for received rounds ("Blue highlighting in the individual settlement
 * tabs denotes received payments"): Office theme colour 8 (accent 5) and #BDD7EE. The workbook
 * uses other fills for other notes (green: accelerated payments; orange: an earlier payment
 * cycle), which must never read as received.
 */
export const MN_RECEIVED_FILLS: readonly string[] = ["theme:8", "rgb:FFBDD7EE"];

const roundKey = (label: string) => ROUND_HEADER.exec(label)?.[1]?.toLowerCase() ?? null;

/**
 * Shapes the MN AG workbook. Each settlement sheet has a summary table whose header row names the
 * payment rounds, and below it the per-subdivision table: "Subdivision", "Allocation %", then the
 * same rounds in the same columns. A round is received when its summary header cell is blue
 * (MN_RECEIVED_FILLS); the subdivision header's own fill is not used (J&J's is green, meaning
 * "accelerated"). A received round's amounts are the AG's allocation share times the payment
 * notice (`computed_from_notice`); other rounds are `projected`. Cells that are not numbers (an
 * accelerated round's "N/A") give no row.
 */
export function parseMnPayments(sheets: readonly XlsxSheet[]): OpioidPaymentRow[] {
  const out: OpioidPaymentRow[] = [];
  for (const sheet of sheets) {
    const settlement = MN_SHEETS[sheet.name];
    if (!settlement) {
      if ((MN_OTHER_SHEETS as readonly string[]).includes(sheet.name)) continue;
      throw new OpioidInputError(`MN workbook: unknown sheet "${sheet.name}"`);
    }
    const headerAt = sheet.rows.findIndex((r) => r?.[0]?.value === "Subdivision");
    if (headerAt < 0) throw new OpioidInputError(`MN ${sheet.name}: no "Subdivision" header row`);
    const header = sheet.rows[headerAt]!;
    if (header[1]?.value !== "Allocation %") {
      throw new OpioidInputError(`MN ${sheet.name}: second column is not "Allocation %"`);
    }
    const summary = sheet.rows
      .slice(0, headerAt)
      .find((r) =>
        r?.some((c, col) => col >= 2 && typeof c?.value === "string" && ROUND_HEADER.test(c.value)),
      );
    if (!summary) throw new OpioidInputError(`MN ${sheet.name}: no summary header above the table`);
    const rounds: { col: number; label: string; received: boolean }[] = [];
    header.forEach((cell, col) => {
      if (col < 2 || typeof cell?.value !== "string") return;
      const label = cell.value.replace(/\s+/g, " ").trim();
      if (!ROUND_HEADER.test(label)) return;
      const top = summary[col];
      if (typeof top?.value !== "string" || roundKey(top.value) !== roundKey(label)) {
        throw new OpioidInputError(`MN ${sheet.name}: "${label}" has no matching summary column`);
      }
      rounds.push({ col, label, received: MN_RECEIVED_FILLS.includes(top.fill ?? "") });
    });
    if (rounds.length === 0) throw new OpioidInputError(`MN ${sheet.name}: no payment columns`);
    for (let r = headerAt + 1; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      const name = row?.[0]?.value;
      const share = row?.[1]?.value;
      if (typeof name !== "string" || name.trim() === "" || typeof share !== "number") continue;
      for (const round of rounds) {
        const amount = row?.[round.col]?.value;
        if (typeof amount !== "number") continue;
        out.push({
          row_no: out.length,
          state: "MN",
          settlement,
          round_label: round.label,
          round_date: roundDate(round.label),
          recipient_name: name.trim(),
          recipient_kind: recipientKind(name),
          recipient_county: null,
          amount_cents: toCents(amount),
          amount_kind: round.received ? "computed_from_notice" : "projected",
          allocation_share: share,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// New York Attorney General: https://ag.ny.gov/initial-payments

/**
 * The page's five tables, in page order, and what each one is. The page says the Distributors
 * year 1 payments "were made in April 2022"; every other table is an estimate or an expected
 * payment ("These are estimated payments", "anticipated", "expected"). The parser checks each
 * table's heading so a changed page fails instead of mislabelling money.
 */
export const NY_TABLES: readonly {
  heading: RegExp;
  /** Text the page prints after the table, when it states what the amounts are. */
  after?: RegExp;
  settlement: OpioidSettlement;
  round_label: string;
  round_date: string;
  amount_kind: OpioidAmountKind;
}[] = [
  {
    heading: /Distributors Settlement[\s\S]*Year 1 Payments\s*$/,
    after: /^Counties will also be eligible[^.]*\. These payment(?:s)? were made in April 2022\./,
    settlement: "distributors",
    round_label: "Year 1 Payments (made April 2022)",
    round_date: "2022-04",
    amount_kind: "paid",
  },
  {
    heading: /Year 2 Payments\s*$/,
    settlement: "distributors",
    round_label: "Year 2 Payments (estimated, August-September 2022)",
    round_date: "2022-08",
    amount_kind: "projected",
  },
  {
    heading: /Janssen Settlement[\s\S]*settlement with Janssen\s*$/,
    settlement: "janssen",
    round_label: "Initial payment (anticipated May 2022)",
    round_date: "2022-05",
    amount_kind: "projected",
  },
  {
    heading: /Endo Health Settlement[\s\S]*settlement with Endo Health\s*$/,
    settlement: "endo",
    round_label: "One-time payment (expected June 2022)",
    round_date: "2022-06",
    amount_kind: "projected",
  },
  {
    heading: /Allergan Settlement[\s\S]*settlement with Allergan\s*$/,
    settlement: "allergan",
    round_label: "One-time payment (anticipated July 2022)",
    round_date: "2022-07",
    amount_kind: "projected",
  },
];

const htmlText = (s: string) =>
  normalizeSpace(
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&#0*39;|&rsquo;/g, "'")
      .replace(/&ldquo;|&rdquo;|&quot;/g, '"'),
  );
const normalizeSpace = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * NY lists counties by bare name ("Albany") and cities as "City of X" or "New York City"; a bare
 * name is read as the county.
 */
export function nyRecipientName(published: string): string {
  const name = normalizeSpace(published);
  if (/^city of /i.test(name) || /^new york city$/i.test(name)) return name;
  return `${name} County`;
}

export function parseNyInitialPayments(html: string): OpioidPaymentRow[] {
  const main = html.slice(Math.max(0, html.indexOf("<main")));
  const parts = main.split(/<table\b/);
  const tables = parts.slice(1).map((p) => p.slice(0, p.indexOf("</table>")));
  if (tables.length !== NY_TABLES.length) {
    throw new OpioidInputError(`NY page: ${tables.length} tables, expected ${NY_TABLES.length}`);
  }
  const out: OpioidPaymentRow[] = [];
  tables.forEach((table, i) => {
    const spec = NY_TABLES[i]!;
    // The text between the previous table and this one names it.
    const before = htmlText(parts[i]!.slice(i === 0 ? 0 : parts[i]!.indexOf("</table>") + 8));
    if (!spec.heading.test(before)) {
      throw new OpioidInputError(
        `NY table ${i + 1}: heading does not match (${before.slice(-120)})`,
      );
    }
    if (spec.after) {
      const next = parts[i + 1]!;
      const after = htmlText(next.slice(next.indexOf("</table>") + 8));
      if (!spec.after.test(after)) {
        throw new OpioidInputError(
          `NY table ${i + 1}: the note after it changed (${after.slice(0, 120)})`,
        );
      }
    }
    for (const tr of table.matchAll(/<tr\b[\s\S]*?<\/tr>/g)) {
      const cells = [...tr[0].matchAll(/<t[hd]\b[\s\S]*?<\/t[hd]>/g)].map((c) => htmlText(c[0]));
      if (cells.length !== 2 || cells[0] === "County/City") continue;
      const [name, amount] = cells as [string, string];
      if (!/^\$\s*[\d,]+(?:\.\d\d)?$/.test(amount)) {
        throw new OpioidInputError(`NY table ${i + 1}: "${name}" has no amount (${amount})`);
      }
      const recipient = nyRecipientName(name);
      out.push({
        row_no: out.length,
        state: "NY",
        settlement: spec.settlement,
        round_label: spec.round_label,
        round_date: spec.round_date,
        recipient_name: recipient,
        recipient_kind: recipientKind(recipient),
        recipient_county: null,
        amount_cents: toCents(amount),
        amount_kind: spec.amount_kind,
        allocation_share: null,
      });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Ohio: the national administrator's Distributor payment 1 breakdown (`pdftotext -layout` text)

/**
 * The local share of Ohio's Distributor payment year 1 the breakdown's header states
 * ($8,642,447.54); each row's payment is its allocation share of it.
 */
export const OH_PAYMENT1_TOTAL_CENTS = 864244754;

const OH_ROW =
  /^(\S.*?)\s{2,}([A-Z][A-Z .'-]*? COUNTY|MULTIPLE COUNTIES)\s+(Y|N|NA)\s+(Y|N)\s+([\d.]+(?:E-?\d+)?)\s+\$([\d,]+\.\d\d)\s*$/;
/** Rows with no allocation of their own ("Cuyahoga County ... NA AGGREGATED SHARE ONLY $758.05"). */
const OH_AGGREGATE_ROW = /\bAGGREGATE(?:D SHARE)? ONLY\b/;

/**
 * Shapes "Payment 1 Breakdown for Distributor Agreement ... FINAL FOR PAYMENT" (2022-06-23): one
 * row per participating subdivision with its county, its OneOhio allocation and its net year 1
 * direct payment. The three rows the file marks "aggregate(d share) only" carry no allocation of
 * their own and are left out (`skipped`). Checksum per row: a city's, village's or township's
 * payment is its share of OH_PAYMENT1_TOTAL_CENTS to the cent; a county's is at least that (the
 * file redirects shares too small to pay, and non-participants' shares, to the county).
 */
export function parseOhioPayment1(text: string): { rows: OpioidPaymentRow[]; skipped: string[] } {
  if (!/Net Yr\. 1 Direct/.test(text) || !/\$8,642,447\.54/.test(text)) {
    throw new OpioidInputError("OH breakdown: header or stated total not found");
  }
  const rows: OpioidPaymentRow[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (OH_AGGREGATE_ROW.test(line)) {
      skipped.push(normalizeSpace(line));
      continue;
    }
    const m = OH_ROW.exec(line);
    if (!m) continue;
    const name = normalizeSpace(m[1]!);
    const share = Number(m[5]);
    if (!(share > 0 && share < 1))
      throw new OpioidInputError(`OH breakdown: bad allocation for ${name}`);
    const cents = toCents(m[6]!);
    const due = share * OH_PAYMENT1_TOTAL_CENTS;
    const kind = recipientKind(name);
    if (kind === "county" ? cents < due - 1 : Math.abs(cents - due) > 1) {
      throw new OpioidInputError(
        `OH breakdown: ${name} is paid ${cents} cents, its share is ${due.toFixed(2)}`,
      );
    }
    rows.push({
      row_no: rows.length,
      state: "OH",
      settlement: "distributors",
      round_label: "Payment 1 (final for payment, June 2022)",
      round_date: "2022-06",
      recipient_name: name,
      recipient_kind: kind,
      recipient_county: m[2] === "MULTIPLE COUNTIES" ? null : normalizeSpace(m[2]!),
      amount_cents: cents,
      amount_kind: "computed_from_notice",
      allocation_share: share,
    });
  }
  if (rows.length === 0) throw new OpioidInputError("OH breakdown: no rows");
  return { rows, skipped };
}

// ---------------------------------------------------------------------------------------------
// National administrator (BrownGreer) dashboards: `pdftotext -layout` text

/** "<X> Settlement Dashboard" page headers → settlement. */
const DASHBOARD_SETTLEMENTS: Record<string, OpioidSettlement> = {
  distributor: "distributors",
  janssen: "janssen",
  allergan: "allergan",
  teva: "teva",
};

const STATE_ROW =
  /^\s*\d+\.\s+(.+?)\s{2,}([\d,]+)\s+([\d,]+)\s+\$([\d,]+(?:\.\d+)?)\s+\$([\d,]+(?:\.\d+)?)\s+[\d.]+%/;

/** Footnote marks the dashboards print after a state's name ("New York¹", "Ohio²"). */
const FOOTNOTE_MARKS = /[¹²³⁰-⁹]+$/;

/**
 * Reads every "Payment Table by State" section of a dashboard: per state and settlement, how
 * many beneficiaries are eligible and paid, the total allocated (or due) and the total paid.
 * The "As of" date comes from the page headers and must be one date for the whole file. Each
 * table's own "Totals" row is a checksum: the state rows must add up to it (counts exactly,
 * dollars within the table's whole-dollar rounding), or the parse fails.
 */
export function parseDashboardStateTables(text: string): OpioidStatePaymentRow[] {
  const dates = new Set(
    [...text.matchAll(/\(As of (\d{1,2})\/(\d{1,2})\/(\d{2})\)/g)].map(
      (m) => `20${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`,
    ),
  );
  if (dates.size !== 1) {
    throw new OpioidInputError(
      `dashboard: expected one "As of" date, found ${[...dates].join(", ") || "none"}`,
    );
  }
  const asOf = [...dates][0]!;
  const out: OpioidStatePaymentRow[] = [];
  const totals = new Map<
    OpioidSettlement,
    Omit<OpioidStatePaymentRow, "settlement" | "as_of" | "state_name">
  >();
  const seen = new Set<string>();
  let settlement: OpioidSettlement | null = null;
  let inTable = false;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*(\w+) Settlement Dashboard\s*$/.exec(line);
    if (header) {
      settlement = DASHBOARD_SETTLEMENTS[header[1]!.toLowerCase()] ?? null;
      continue;
    }
    const section = /Section \d+:\s*(.+?)\s*$/.exec(line);
    if (section) {
      inTable = /^Payment Table by State/.test(section[1]!);
      continue;
    }
    if (!inTable) continue;
    const m = STATE_ROW.exec(line);
    if (!m) continue;
    if (!settlement)
      throw new OpioidInputError(`dashboard: state row before any settlement header`);
    const state_name = normalizeSpace(m[1]!).replace(FOOTNOTE_MARKS, "");
    const values = {
      beneficiaries_eligible: Number(m[2]!.replace(/,/g, "")),
      beneficiaries_paid: Number(m[3]!.replace(/,/g, "")),
      total_allocated_cents: toCents(m[4]!),
      total_paid_cents: toCents(m[5]!),
    };
    if (state_name === "Totals") {
      if (totals.has(settlement))
        throw new OpioidInputError(`dashboard: two ${settlement} Totals rows`);
      totals.set(settlement, values);
      continue;
    }
    const key = `${settlement}|${state_name}`;
    if (seen.has(key)) throw new OpioidInputError(`dashboard: ${key} appears twice`);
    seen.add(key);
    out.push({ settlement, as_of: asOf, state_name, ...values });
  }
  for (const s of new Set(out.map((r) => r.settlement))) {
    const t = totals.get(s);
    if (!t) throw new OpioidInputError(`dashboard: no Totals row for ${s}`);
    const rows = out.filter((r) => r.settlement === s);
    const sum = (k: keyof typeof t) => rows.reduce((n, r) => n + r[k], 0);
    // The table prints whole dollars (allocated may carry cents), so each row can be up to 50
    // cents off; the Totals row is rounded once.
    const slack = 50 * (rows.length + 1);
    if (
      sum("beneficiaries_eligible") !== t.beneficiaries_eligible ||
      sum("beneficiaries_paid") !== t.beneficiaries_paid ||
      Math.abs(sum("total_allocated_cents") - t.total_allocated_cents) > slack ||
      Math.abs(sum("total_paid_cents") - t.total_paid_cents) > slack
    ) {
      throw new OpioidInputError(`dashboard: ${s} state rows do not add up to its Totals row`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Matching a recipient to a government

export interface OpioidGovernment {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name?: string | null;
}

export type OpioidMatch =
  | { status: "matched"; governmentId: string }
  | { status: "ambiguous"; governmentIds: string[] }
  | { status: "unmatched" };

/** Indexes one state's active governments for `matchOpioidRecipient`. */
export function indexOpioidGovernments(govs: readonly OpioidGovernment[]): GovernmentNameIndex {
  return indexGovernmentNames(govs);
}

/**
 * The single government a published recipient name names, read as the kind it says it is.
 * Only full type-qualified names are tried ("aitkin county", "andover city", "city of albany"),
 * as written and with spaces removed; a bare place name is never matched, so "Albany" can not
 * become the city when the county was meant. A name that fits more than one government is
 * `ambiguous` and is not linked.
 */
export function matchOpioidRecipient(
  recipient: Pick<OpioidPaymentRow, "recipient_name" | "recipient_kind" | "state"> & {
    recipient_county?: string | null;
  },
  index: GovernmentNameIndex,
  govTypes: ReadonlyMap<string, string>,
): OpioidMatch {
  const byName = index.get(recipient.state);
  if (!byName) return { status: "unmatched" };
  const key = normalizeText(recipient.recipient_name).trim();
  // "ALLEN COUNTY" → the index's county form ("allen"); "MULTIPLE COUNTIES" names none.
  const listed = recipient.recipient_county ? normalizeText(recipient.recipient_county).trim() : "";
  const county = listed.endsWith(" county") ? listed.slice(0, -" county".length) : "";
  // The county tells apart a state's many Liberty Townships. When the publisher gives one for a
  // city, village or township, only the name within that county is tried (a same-named place in
  // another county is never taken); a county, or a place listed in several counties, is matched
  // by its name in the state.
  const tries =
    county && recipient.recipient_kind !== "county"
      ? [`county:${county}|${key}`, `c:county:${county}|${key}`.replace(/ /g, "")]
      : [key, `c:${key.replace(/ /g, "")}`];
  let ambiguous: string[] | null = null;
  for (const k of tries) {
    const ids = (byName.get(k) ?? []).filter((id) => govTypes.get(id) === recipient.recipient_kind);
    if (ids.length === 1) return { status: "matched", governmentId: ids[0]! };
    if (ids.length > 1 && !ambiguous) ambiguous = ids;
  }
  return ambiguous ? { status: "ambiguous", governmentIds: ambiguous } : { status: "unmatched" };
}

/** Matches every distinct recipient once; the report the loader prints. */
export function explainOpioidMatches(
  rows: readonly (Pick<OpioidPaymentRow, "recipient_name" | "recipient_kind" | "state"> & {
    recipient_county?: string | null;
  })[],
  govs: readonly OpioidGovernment[],
): { recipient: string; county: string | null; state: string; match: OpioidMatch }[] {
  const index = indexOpioidGovernments(govs);
  const types = new Map(govs.map((g) => [g.id, g.gov_type]));
  const seen = new Map<
    string,
    { recipient: string; county: string | null; state: string; match: OpioidMatch }
  >();
  for (const r of rows) {
    const k = `${r.state}|${r.recipient_county ?? ""}|${r.recipient_name}`;
    if (!seen.has(k)) {
      seen.set(k, {
        recipient: r.recipient_name,
        county: r.recipient_county ?? null,
        state: r.state,
        match: matchOpioidRecipient(r, index, types),
      });
    }
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------------------------
// Validation and writes

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export function validateOpioidPaymentRow(v: unknown): OpioidPaymentRow {
  if (!isObj(v)) throw new OpioidInputError("row must be an object");
  const str = (k: string, max = 200): string => {
    const x = v[k];
    if (typeof x !== "string" || x.trim() === "" || x.length > max) {
      throw new OpioidInputError(`${k} must be a non-empty string of at most ${max} characters`);
    }
    return x;
  };
  const int = (k: string, min: number): number => {
    const x = v[k];
    if (!Number.isSafeInteger(x) || (x as number) < min) {
      throw new OpioidInputError(`${k} must be an integer >= ${min}`);
    }
    return x as number;
  };
  const settlement = str("settlement");
  if (!(OPIOID_SETTLEMENT_IDS as string[]).includes(settlement)) {
    throw new OpioidInputError(`settlement must be one of ${OPIOID_SETTLEMENT_IDS.join(", ")}`);
  }
  const kind = str("amount_kind");
  if (!(OPIOID_AMOUNT_KINDS as readonly string[]).includes(kind)) {
    throw new OpioidInputError(`amount_kind must be one of ${OPIOID_AMOUNT_KINDS.join(", ")}`);
  }
  const recipientKindValue = str("recipient_kind");
  if (!(OPIOID_RECIPIENT_KINDS as readonly string[]).includes(recipientKindValue)) {
    throw new OpioidInputError(
      `recipient_kind must be one of ${OPIOID_RECIPIENT_KINDS.join(", ")}`,
    );
  }
  const countyValue = v["recipient_county"];
  if (
    countyValue !== null &&
    (typeof countyValue !== "string" || countyValue.trim() === "" || countyValue.length > 100)
  ) {
    throw new OpioidInputError("recipient_county must be a non-empty string or null");
  }
  const state = str("state", 2);
  if (!/^[A-Z]{2}$/.test(state)) throw new OpioidInputError("state must be a USPS code");
  const roundDateValue = v["round_date"];
  if (
    roundDateValue !== null &&
    (typeof roundDateValue !== "string" || !/^\d{4}(-\d{2})?$/.test(roundDateValue))
  ) {
    throw new OpioidInputError("round_date must be YYYY, YYYY-MM or null");
  }
  const share = v["allocation_share"];
  if (share !== null && (typeof share !== "number" || !(share >= 0 && share <= 1))) {
    throw new OpioidInputError("allocation_share must be a number from 0 to 1, or null");
  }
  return {
    row_no: int("row_no", 0),
    state,
    settlement: settlement as OpioidSettlement,
    round_label: str("round_label"),
    round_date: roundDateValue,
    recipient_name: str("recipient_name"),
    recipient_kind: recipientKindValue as OpioidRecipientKind,
    recipient_county: countyValue,
    amount_cents: int("amount_cents", 0),
    amount_kind: kind as OpioidAmountKind,
    allocation_share: share,
  };
}

export function validateOpioidStatePaymentRow(v: unknown): OpioidStatePaymentRow {
  if (!isObj(v)) throw new OpioidInputError("row must be an object");
  const settlement = v["settlement"];
  if (typeof settlement !== "string" || !(OPIOID_SETTLEMENT_IDS as string[]).includes(settlement)) {
    throw new OpioidInputError(`settlement must be one of ${OPIOID_SETTLEMENT_IDS.join(", ")}`);
  }
  const asOf = v["as_of"];
  if (typeof asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new OpioidInputError("as_of must be YYYY-MM-DD");
  }
  const name = v["state_name"];
  if (typeof name !== "string" || name.trim() === "" || name.length > 60) {
    throw new OpioidInputError("state_name must be a non-empty string");
  }
  const ints = [
    "beneficiaries_eligible",
    "beneficiaries_paid",
    "total_allocated_cents",
    "total_paid_cents",
  ] as const;
  for (const k of ints) {
    if (!Number.isSafeInteger(v[k]) || (v[k] as number) < 0) {
      throw new OpioidInputError(`${k} must be a non-negative integer`);
    }
  }
  return {
    settlement: settlement as OpioidSettlement,
    as_of: asOf,
    state_name: name,
    beneficiaries_eligible: v["beneficiaries_eligible"] as number,
    beneficiaries_paid: v["beneficiaries_paid"] as number,
    total_allocated_cents: v["total_allocated_cents"] as number,
    total_paid_cents: v["total_paid_cents"] as number,
  };
}

async function snapshotSource(
  db: D1Database,
  snapshotId: number,
  table: "recipients" | "states",
): Promise<OpioidSource> {
  const snap = await db
    .prepare(`SELECT source FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string }>();
  if (!snap) throw new OpioidInputError(`unknown snapshot ${snapshotId}`);
  if (!isOpioidSource(snap.source) || OPIOID_SOURCES[snap.source].table !== table) {
    const allowed = OPIOID_SOURCE_IDS.filter((s) => OPIOID_SOURCES[s].table === table);
    throw new OpioidInputError(
      `snapshot ${snapshotId} is ${snap.source}, not one of ${allowed.join(", ")}`,
    );
  }
  return snap.source;
}

const D1_MAX_PARAMS = 100;
const chunk = <T>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

const PAYMENT_COLUMNS = [
  "snapshot_id",
  "row_no",
  "state",
  "settlement",
  "round_label",
  "round_date",
  "recipient_name",
  "recipient_kind",
  "recipient_county",
  "government_id",
  "match_status",
  "amount_cents",
  "amount_kind",
  "allocation_share",
] as const;

/**
 * Writes rows shaped from one snapshot of a recipients source, matching each recipient to a
 * government of the snapshot's state. Every row must be of that state. Re-posting the same rows
 * overwrites them (keyed on snapshot_id, row_no).
 */
export async function upsertOpioidPayments(
  db: D1Database,
  snapshotId: number,
  rows: readonly OpioidPaymentRow[],
): Promise<{ upserted: number; matched: number; ambiguous: number; unmatched: number }> {
  const source = await snapshotSource(db, snapshotId, "recipients");
  const state = OPIOID_SOURCES[source].state;
  const counts = { upserted: 0, matched: 0, ambiguous: 0, unmatched: 0 };
  if (rows.length === 0) return counts;
  if (rows.some((r) => r.state !== state)) {
    throw new OpioidInputError(`every row of ${source} must be in ${state}`);
  }
  if (new Set(rows.map((r) => r.row_no)).size !== rows.length) {
    throw new OpioidInputError("duplicate row_no in one request");
  }
  const { results: govs } = await db
    .prepare(
      `SELECT id, name, gov_type, state, county_name FROM governments
       WHERE state = ? AND is_active = 1`,
    )
    .bind(state)
    .all<OpioidGovernment>();
  const index = indexOpioidGovernments(govs);
  const types = new Map(govs.map((g) => [g.id, g.gov_type]));

  const placeholder = `(${PAYMENT_COLUMNS.map(() => "?").join(", ")})`;
  const updates = PAYMENT_COLUMNS.filter((c) => c !== "snapshot_id" && c !== "row_no")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const stmts: D1PreparedStatement[] = [];
  for (const c of chunk(rows, Math.floor(D1_MAX_PARAMS / PAYMENT_COLUMNS.length))) {
    const binds: (string | number | null)[] = [];
    for (const r of c) {
      const match = matchOpioidRecipient(r, index, types);
      counts[match.status]++;
      binds.push(
        snapshotId,
        r.row_no,
        r.state,
        r.settlement,
        r.round_label,
        r.round_date,
        r.recipient_name,
        r.recipient_kind,
        r.recipient_county,
        match.status === "matched" ? match.governmentId : null,
        match.status,
        r.amount_cents,
        r.amount_kind,
        r.allocation_share,
      );
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO src_opioid_payments (${PAYMENT_COLUMNS.join(", ")})
           VALUES ${c.map(() => placeholder).join(", ")}
           ON CONFLICT (snapshot_id, row_no) DO UPDATE SET ${updates}`,
        )
        .bind(...binds),
    );
  }
  await db.batch(stmts);
  counts.upserted = rows.length;
  return counts;
}

const STATE_COLUMNS = [
  "snapshot_id",
  "settlement",
  "state_name",
  "as_of",
  "beneficiaries_eligible",
  "beneficiaries_paid",
  "total_allocated_cents",
  "total_paid_cents",
] as const;

export async function upsertOpioidStatePayments(
  db: D1Database,
  snapshotId: number,
  rows: readonly OpioidStatePaymentRow[],
): Promise<{ upserted: number }> {
  await snapshotSource(db, snapshotId, "states");
  if (rows.length === 0) return { upserted: 0 };
  if (new Set(rows.map((r) => `${r.settlement}|${r.state_name}`)).size !== rows.length) {
    throw new OpioidInputError("duplicate (settlement, state_name) in one request");
  }
  const placeholder = `(${STATE_COLUMNS.map(() => "?").join(", ")})`;
  const updates = STATE_COLUMNS.filter(
    (c) => c !== "snapshot_id" && c !== "settlement" && c !== "state_name",
  )
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const stmts = chunk(rows, Math.floor(D1_MAX_PARAMS / STATE_COLUMNS.length)).map((c) =>
    db
      .prepare(
        `INSERT INTO src_opioid_state_payments (${STATE_COLUMNS.join(", ")})
         VALUES ${c.map(() => placeholder).join(", ")}
         ON CONFLICT (snapshot_id, settlement, state_name) DO UPDATE SET ${updates}`,
      )
      .bind(
        ...c.flatMap((r) => [
          snapshotId,
          r.settlement,
          r.state_name,
          r.as_of,
          r.beneficiaries_eligible,
          r.beneficiaries_paid,
          r.total_allocated_cents,
          r.total_paid_cents,
        ]),
      ),
  );
  await db.batch(stmts);
  return { upserted: rows.length };
}

export interface OpioidPaymentsStatus {
  amount_kinds: readonly string[];
  snapshots: {
    snapshot_id: number;
    source: string;
    fetched_at: string;
    rows: number;
    /** The row count the loader recorded on the snapshot; null until a load finished. */
    row_count: number | null;
    /** True when the load finished and exactly row_count rows are stored. */
    complete: boolean;
    recipients: number;
    matched_recipients: number;
    ambiguous_recipients: number;
    unmatched_recipients: number;
    cents_by_kind: Record<string, number>;
  }[];
  state_snapshots: { snapshot_id: number; source: string; as_of: string | null; rows: number }[];
  /** Recipients of the newest complete snapshot of each source that are not linked. */
  not_linked: {
    source: string;
    state: string;
    recipient_name: string;
    recipient_county: string | null;
    match_status: string;
  }[];
}

/** A recipient is its name within its listed county (Ohio has many Liberty Townships). */
const RECIPIENT = "(p.recipient_name || '|' || COALESCE(p.recipient_county, ''))";

/** Read-only: per snapshot, rows, recipients and match counts, and money by amount kind. */
export async function opioidPaymentsStatus(db: D1Database): Promise<OpioidPaymentsStatus> {
  const { results: snaps } = await db
    .prepare(
      `SELECT p.snapshot_id, s.source, s.fetched_at, s.row_count, COUNT(*) AS rows,
              COUNT(DISTINCT ${RECIPIENT}) AS recipients,
              COUNT(DISTINCT CASE WHEN p.match_status = 'matched' THEN ${RECIPIENT} END) AS matched_recipients,
              COUNT(DISTINCT CASE WHEN p.match_status = 'ambiguous' THEN ${RECIPIENT} END) AS ambiguous_recipients,
              COUNT(DISTINCT CASE WHEN p.match_status = 'unmatched' THEN ${RECIPIENT} END) AS unmatched_recipients
       FROM src_opioid_payments p JOIN source_snapshots s ON s.id = p.snapshot_id
       GROUP BY p.snapshot_id ORDER BY p.snapshot_id`,
    )
    .all<Omit<OpioidPaymentsStatus["snapshots"][number], "cents_by_kind" | "complete">>();
  const { results: kinds } = await db
    .prepare(
      `SELECT snapshot_id, amount_kind, SUM(amount_cents) AS cents
       FROM src_opioid_payments GROUP BY snapshot_id, amount_kind`,
    )
    .all<{ snapshot_id: number; amount_kind: string; cents: number }>();
  const { results: stateSnaps } = await db
    .prepare(
      `SELECT p.snapshot_id, s.source, MAX(p.as_of) AS as_of, COUNT(*) AS rows
       FROM src_opioid_state_payments p JOIN source_snapshots s ON s.id = p.snapshot_id
       GROUP BY p.snapshot_id ORDER BY p.snapshot_id`,
    )
    .all<OpioidPaymentsStatus["state_snapshots"][number]>();
  const { results: notLinked } = await db
    .prepare(
      `SELECT DISTINCT s.source, p.state, p.recipient_name, p.recipient_county, p.match_status
       FROM src_opioid_payments p JOIN source_snapshots s ON s.id = p.snapshot_id
       WHERE p.match_status <> 'matched'
         AND p.snapshot_id = (SELECT MAX(s2.id) FROM source_snapshots s2
                              WHERE s2.source = s.source
                                AND s2.row_count = (SELECT COUNT(*) FROM src_opioid_payments p2
                                                    WHERE p2.snapshot_id = s2.id))
       ORDER BY s.source, p.recipient_name LIMIT 500`,
    )
    .all<OpioidPaymentsStatus["not_linked"][number]>();
  return {
    amount_kinds: OPIOID_AMOUNT_KINDS,
    snapshots: snaps.map((s) => ({
      ...s,
      complete: s.row_count === s.rows,
      cents_by_kind: Object.fromEntries(
        kinds.filter((k) => k.snapshot_id === s.snapshot_id).map((k) => [k.amount_kind, k.cents]),
      ),
    })),
    state_snapshots: stateSnaps,
    not_linked: notLinked,
  };
}
