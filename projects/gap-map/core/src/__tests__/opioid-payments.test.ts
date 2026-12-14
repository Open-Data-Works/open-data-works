import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MN_OTHER_SHEETS,
  MN_RECEIVED_FILLS,
  MN_SHEETS,
  OPIOID_AMOUNT_KINDS,
  OPIOID_MATCH_STATUSES,
  OPIOID_RECIPIENT_KINDS,
  OH_PAYMENT1_TOTAL_CENTS,
  OPIOID_SETTLEMENT_IDS,
  OPIOID_SOURCES,
  OPIOID_SOURCE_IDS,
  OpioidInputError,
  explainOpioidMatches,
  matchOpioidRecipient,
  indexOpioidGovernments,
  nyRecipientName,
  opioidPaymentsStatus,
  parseDashboardStateTables,
  parseMnPayments,
  parseNyInitialPayments,
  parseOhioPayment1,
  readXlsxSheet,
  recipientKind,
  roundDate,
  toCents,
  upsertOpioidPayments,
  upsertOpioidStatePayments,
  validateOpioidPaymentRow,
  validateOpioidStatePaymentRow,
  xlsxSheetMembers,
  type OpioidGovernment,
  type OpioidPaymentRow,
} from "../opioid-payments.js";
import { SOURCES } from "../sources.js";
import { migratedD1 } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const fixture = (name: string) => readText(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

// ---------------------------------------------------------------------------------------------
// Registries

describe("opioid registries", () => {
  it("every OPIOID_SOURCES entry is a snapshot source with a URL", () => {
    for (const s of OPIOID_SOURCE_IDS) {
      expect(Object.keys(SOURCES)).toContain(s);
      expect(SOURCES[s].url).toMatch(/^https:\/\//);
    }
  });

  it("every MN sheet maps to a known settlement", () => {
    for (const settlement of Object.values(MN_SHEETS)) {
      expect(OPIOID_SETTLEMENT_IDS).toContain(settlement);
    }
  });

  it("the migration's CHECK lists exactly the amount kinds and match statuses the code writes", () => {
    const sql = readText(
      new URL("../../../migrations/0031_opioid_payments.sql", import.meta.url),
      "utf8",
    );
    const kinds = /amount_kind\s+TEXT NOT NULL CHECK \(amount_kind IN \(([^)]*)\)\)/.exec(sql)?.[1];
    expect(kinds?.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual([
      ...OPIOID_AMOUNT_KINDS,
    ]);
    const statuses = /match_status\s+TEXT NOT NULL CHECK \(match_status IN \(([^)]*)\)\)/.exec(
      sql,
    )?.[1];
    expect(statuses?.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual([
      ...OPIOID_MATCH_STATUSES,
    ]);
    const recipientKinds =
      /recipient_kind\s+TEXT NOT NULL CHECK \(recipient_kind IN \(([^)]*)\)\)/.exec(sql)?.[1];
    expect(recipientKinds?.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual([
      ...OPIOID_RECIPIENT_KINDS,
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Small helpers

describe("roundDate, toCents, recipientKind", () => {
  it("reads the date in a round label", () => {
    expect(roundDate("Payment 1 (April 2022)")).toBe("2022-04");
    expect(roundDate("2024 Prepay (Jan. 2024)")).toBe("2024-01");
    expect(roundDate("Payment 1 (2023)")).toBe("2023");
    expect(roundDate("Payment 15 (December 2036)")).toBe("2036-12");
    expect(roundDate("Payment 1 - Bonus A earned")).toBeNull();
  });

  it("rounds dollars to whole cents", () => {
    expect(toCents(41314.10749699602)).toBe(4131411);
    expect(toCents("$ 1,234.56")).toBe(123456);
    expect(toCents("$ 342,602")).toBe(34260200);
    expect(() => toCents("n/a")).toThrow(OpioidInputError);
  });

  it("reads a county or a municipality from the published name", () => {
    expect(recipientKind("AITKIN COUNTY")).toBe("county");
    expect(recipientKind("Albany County")).toBe("county");
    expect(recipientKind("Andover city")).toBe("municipal");
    expect(recipientKind("City of Albany")).toBe("municipal");
    expect(recipientKind("New York City")).toBe("municipal");
    expect(recipientKind("Shawnee Township")).toBe("township");
    expect(recipientKind("Geneva-On-The-Lake Village")).toBe("municipal");
  });
});

// ---------------------------------------------------------------------------------------------
// XLSX reader + MN AG workbook

// Styles: 0 none, 1 blue #BDD7EE, 2 gray125 (not solid), 3 green (theme 9), 4 blue (theme 8).
const STYLES = `<styleSheet><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="ffbdd7ee"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="9" tint="0.39"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="8" tint="0.59"/></patternFill></fill></fills>
<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="1" borderId="0"/><xf numFmtId="0" fontId="0" fillId="3" borderId="0"/><xf numFmtId="0" fontId="0" fillId="4" borderId="0"/></cellXfs></styleSheet>`;
const SHARED = `<sst><si><t>Subdivision</t></si><si><t>Allocation %</t></si><si><t>Payment 1 (April 2022)</t></si><si><t xml:space="preserve">Payment 2 (July 2026)
REDUCED</t></si><si><t>AITKIN COUNTY</t></si><si><t>Andover city</t></si><si><t>N/A</t></si><si><r><t>Restitution</t></r><r><t> (all)</t></r></si><si><t>Totals</t></si></sst>`;
// Row 1 is the summary header (C blue = received; D green, which the AG uses for "accelerated",
// so not received); row 2 a summary value; row 4 the subdivision header, whose own fills (green
// C, gray D) are not used; then two subdivisions, one with an "N/A" cell.
const SHEET = `<worksheet><sheetData>
<row r="1"><c r="C1" s="4" t="s"><v>2</v></c><c r="D1" s="3" t="s"><v>3</v></c></row>
<row r="2"><c r="A2" t="s"><v>7</v></c><c r="C2"><v>792612857.89</v></c></row>
<row r="4"><c r="A4" t="s"><v>0</v></c><c r="B4" t="s"><v>1</v></c><c r="C4" s="3" t="s"><v>2</v></c><c r="D4" s="2" t="s"><v>3</v></c><c r="E4" t="s"><v>8</v></c><c r="F4" s="1"/></row>
<row r="5"><c r="A5" t="s"><v>4</v></c><c r="B5"><v>5.7605785060199999E-3</v></c><c r="C5"><f>$C$4*B5</f><v>41314.107496996017</v></c><c r="D5"><v>54345.170374339713</v></c><c r="E5"><v>95659.27</v></c></row>
<row r="6"><c r="A6" t="s"><v>5</v></c><c r="B6"><v>1.364919450741E-3</v></c><c r="C6"><v>9789.0218584339272</v></c><c r="D6" t="s"><v>6</v></c></row>
</sheetData></worksheet>`;
const WORKBOOK = `<workbook><sheets><sheet name="Payments Distributed" sheetId="1" r:id="rId1"/><sheet name="Distributors" sheetId="2" r:id="rId2"/></sheets></workbook>`;
const RELS = `<Relationships><Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Type="worksheet" Target="/xl/worksheets/sheet1.xml"/></Relationships>`;

describe("XLSX reader", () => {
  it("lists sheets in workbook order with their members", () => {
    expect(xlsxSheetMembers(WORKBOOK, RELS)).toEqual([
      { name: "Payments Distributed", member: "xl/worksheets/sheet1.xml" },
      { name: "Distributors", member: "xl/worksheets/sheet2.xml" },
    ]);
  });

  it("reads shared strings, rich text, numbers and solid fill colours", () => {
    const sheet = readXlsxSheet("Distributors", SHEET, SHARED, STYLES);
    expect(sheet.rows[1]?.[0]?.value).toBe("Restitution (all)");
    expect(sheet.rows[0]?.[2]).toEqual({ value: "Payment 1 (April 2022)", fill: "theme:8" });
    expect(sheet.rows[3]?.[2]).toEqual({ value: "Payment 1 (April 2022)", fill: "theme:9" });
    expect(sheet.rows[3]?.[3]).toEqual({ value: "Payment 2 (July 2026)\nREDUCED", fill: null });
    expect(sheet.rows[3]?.[5]).toEqual({ value: null, fill: "rgb:FFBDD7EE" });
    expect(sheet.rows[4]?.[1]?.value).toBeCloseTo(0.00576057850602, 15);
  });
});

describe("parseMnPayments", () => {
  const sheet = readXlsxSheet("Distributors", SHEET, SHARED, STYLES);
  const other = { name: "Payments Distributed", rows: [] };

  it("gives one row per subdivision and round; rounds blue in the summary are received", () => {
    const rows = parseMnPayments([other, sheet]);
    expect(rows).toEqual([
      {
        row_no: 0,
        state: "MN",
        settlement: "distributors",
        round_label: "Payment 1 (April 2022)",
        round_date: "2022-04",
        recipient_name: "AITKIN COUNTY",
        recipient_kind: "county",
        recipient_county: null,
        amount_cents: 4131411,
        amount_kind: "computed_from_notice",
        allocation_share: 0.00576057850602,
      },
      expect.objectContaining({
        row_no: 1,
        round_label: "Payment 2 (July 2026) REDUCED",
        round_date: "2026-07",
        amount_cents: 5434517,
        amount_kind: "projected",
      }),
      expect.objectContaining({
        row_no: 2,
        recipient_name: "Andover city",
        recipient_kind: "municipal",
        amount_cents: 978902,
      }),
    ]);
    // The "Totals" column is not a round, and Andover's "N/A" gives no row.
    expect(rows).toHaveLength(3);
  });

  it("only blue means received: a green or orange summary fill stays projected", () => {
    const green = readXlsxSheet(
      "Distributors",
      SHEET.replace('<c r="C1" s="4"', '<c r="C1" s="3"'),
      SHARED,
      STYLES,
    );
    expect(parseMnPayments([green]).every((r) => r.amount_kind === "projected")).toBe(true);
    const rgbBlue = readXlsxSheet(
      "Distributors",
      SHEET.replace('<c r="D1" s="3"', '<c r="D1" s="1"'),
      SHARED,
      STYLES,
    );
    expect(parseMnPayments([rgbBlue]).map((r) => r.amount_kind)).toEqual([
      "computed_from_notice",
      "computed_from_notice",
      "computed_from_notice",
    ]);
    expect(MN_RECEIVED_FILLS).toEqual(["theme:8", "rgb:FFBDD7EE"]);
  });

  it("stops on an unknown sheet or a changed header", () => {
    expect(() => parseMnPayments([{ ...sheet, name: "Purdue" }])).toThrow(/unknown sheet "Purdue"/);
    const noShare = readXlsxSheet(
      "Distributors",
      SHEET.replace('<v>1</v></c><c r="C4"', '<v>8</v></c><c r="C4"'),
      SHARED,
      STYLES,
    );
    expect(() => parseMnPayments([noShare])).toThrow(/Allocation %/);
    const noSummary = readXlsxSheet(
      "Distributors",
      SHEET.replace(/<row r="1">.*<\/row>\n/, ""),
      SHARED,
      STYLES,
    );
    expect(() => parseMnPayments([noSummary])).toThrow(/no summary header/);
    expect(MN_OTHER_SHEETS).toContain("Payments Distributed");
  });
});

// ---------------------------------------------------------------------------------------------
// NY AG page

describe("parseNyInitialPayments", () => {
  const html = fixture("ny-initial-payments.html");

  it("reads the five tables; only Distributors year 1 is paid", () => {
    const rows = parseNyInitialPayments(html);
    const kinds = new Map(rows.map((r) => [`${r.settlement}|${r.round_label}`, r.amount_kind]));
    expect([...kinds]).toEqual([
      ["distributors|Year 1 Payments (made April 2022)", "paid"],
      ["distributors|Year 2 Payments (estimated, August-September 2022)", "projected"],
      ["janssen|Initial payment (anticipated May 2022)", "projected"],
      ["endo|One-time payment (expected June 2022)", "projected"],
      ["allergan|One-time payment (anticipated July 2022)", "projected"],
    ]);
    const first = rows.filter((r) => r.round_label.startsWith("Year 1"));
    expect(first.map((r) => [r.recipient_name, r.recipient_kind, r.amount_cents])).toContainEqual([
      "Albany County",
      "county",
      25980547,
    ]);
    expect(first.map((r) => r.recipient_name)).toEqual(
      expect.arrayContaining(["New York City", "City of Albany"]),
    );
    expect(rows.every((r) => r.state === "NY" && r.allocation_share === null)).toBe(true);
  });

  it("fails when a table's heading or the 'were made' note changes", () => {
    expect(() =>
      parseNyInitialPayments(html.replace("Year 2 Payments", "Year 2 Estimates")),
    ).toThrow(/table 2: heading/);
    expect(() =>
      parseNyInitialPayments(html.replace("were made in April 2022", "are expected in April 2022")),
    ).toThrow(/note after it changed/);
  });

  it("fails when a table is added or removed", () => {
    expect(() => parseNyInitialPayments(html.replace(/<table\b[\s\S]*?<\/table>/, ""))).toThrow(
      /4 tables, expected 5/,
    );
  });

  it("reads a bare name as the county", () => {
    expect(nyRecipientName("Albany")).toBe("Albany County");
    expect(nyRecipientName("St. Lawrence")).toBe("St. Lawrence County");
    expect(nyRecipientName("City of  Yonkers")).toBe("City of Yonkers");
    expect(nyRecipientName("New York City")).toBe("New York City");
  });
});

// ---------------------------------------------------------------------------------------------
// Ohio payment 1 breakdown (pdftotext -layout lines copied from the 2022-06-23 file)

const OHIO = `Column F Assumes 30% of Ohio's full
Incentive A value of $34,531,805.13
for Payment Year 1 ($10,359,541.54)
minus Local Governemnt share of
LGFF ($1,717,094.01) = $8,642,447.54

                                                                           DIRECT     OneOhio Allocation Net Yr. 1 Direct
ENTITY                                 COUNTY             PARTICIPATING?   PAYMENT?   to 10 decimals        Payments to be issued
Adams County                           ADAMS COUNTY       Y                Y                   0.003473545               $30,019.93
Lima City                              ALLEN COUNTY       Y                Y                   0.001727455               $14,929.44
Shawnee Township                       ALLEN COUNTY       Y                Y                     0.00028983               $2,504.84
Geneva-On-The-Lake Village             ASHTABULA COUNTY   Y                Y                    5.20119E-05                  $449.51
Cuyahoga County             CUYAHOGA COUNTY     NA   AGGREGATED SHARE ONLY               $758.05
Columbus City            MULTIPLE COUNTIES   Y   Y   0.040358742   $348,798.31
Portage County            PORTAGE COUNTY      Y   Y                0.009187057     $81,102.16
`;

describe("parseOhioPayment1", () => {
  it("reads each subdivision with its county and allocation; skips aggregate-only rows", () => {
    const { rows, skipped } = parseOhioPayment1(OHIO);
    expect(
      rows.map((r) => [r.recipient_name, r.recipient_kind, r.recipient_county, r.amount_cents]),
    ).toEqual([
      ["Adams County", "county", "ADAMS COUNTY", 3001993],
      ["Lima City", "municipal", "ALLEN COUNTY", 1492944],
      ["Shawnee Township", "township", "ALLEN COUNTY", 250484],
      ["Geneva-On-The-Lake Village", "municipal", "ASHTABULA COUNTY", 44951],
      ["Columbus City", "municipal", null, 34879831],
      ["Portage County", "county", "PORTAGE COUNTY", 8110216],
    ]);
    expect(rows[3]?.allocation_share).toBeCloseTo(5.20119e-5, 12);
    expect(
      rows.every((r) => r.amount_kind === "computed_from_notice" && r.round_date === "2022-06"),
    ).toBe(true);
    expect(skipped).toEqual(["Cuyahoga County CUYAHOGA COUNTY NA AGGREGATED SHARE ONLY $758.05"]);
    expect(OH_PAYMENT1_TOTAL_CENTS).toBe(864244754);
  });

  it("checks each payment against its share: exact for places, at least the share for counties", () => {
    expect(() => parseOhioPayment1(OHIO.replace("$14,929.44", "$14,929.47"))).toThrow(
      /Lima City is paid/,
    );
    expect(() => parseOhioPayment1(OHIO.replace("$30,019.93", "$30,000.00"))).toThrow(
      /Adams County is paid/,
    );
    expect(() => parseOhioPayment1(OHIO.replace("$8,642,447.54", "$9,000,000.00"))).toThrow(
      /stated total/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// National dashboards (pdftotext -layout lines copied from the 9/1/26 Distributor dashboard)

const DASHBOARD = `                                                                       (As of 9/1/26)
                                                         Distributor Settlement Dashboard
                Section 11: Saturation of Prepayments of Years 7 and 18 by State
 9.      Not A Table              1                1            $1,000        $1,000          100.00%
                                                                                                   Section 12: Payment Table by State
 1.            Alaska                10               10           $15,624,525       $15,624,525          100.00%         $11,743,775        $11,743,775         100.00%
 2.       American Samoa              1                1            $1,128,321        $1,128,321          100.00%           $866,992          $866,992           100.00%
               © 2026 BrownGreer PLC                                                                                                         Page 11 of 34
                                                                                   Distributor Settlement Dashboard
                                                                                              (As of 9/1/26)
                                                                                      Section 12: Payment Table by State
     35.               New York¹                         59                   59              $353,374,508          $353,307,818         99.98%
 4.     Totals          70           70        $370,127,354      $370,060,664        99.98%
                         Section 13: Prepayments of Payment Years 7 and 18
           1.                         Alaska                         $1,186,061           $1,186,061             100.00%
                                                         Janssen Settlement Dashboard
                                                                       (As of 9/1/26)
                                                      Section 10: Payment Table by State
 1.            Alaska                10               10           $7,000,000.50       $7,000,000          100.00%
 2.     Totals          10               10        $7,000,001      $7,000,000        100.00%
`;

describe("parseDashboardStateTables", () => {
  it("reads state rows inside Payment Table sections only, per settlement", () => {
    const rows = parseDashboardStateTables(DASHBOARD);
    expect(rows.map((r) => `${r.settlement}|${r.state_name}`)).toEqual([
      "distributors|Alaska",
      "distributors|American Samoa",
      "distributors|New York",
      "janssen|Alaska",
    ]);
    expect(rows[2]).toEqual({
      settlement: "distributors",
      as_of: "2026-09-01",
      state_name: "New York",
      beneficiaries_eligible: 59,
      beneficiaries_paid: 59,
      total_allocated_cents: 35337450800,
      total_paid_cents: 35330781800,
    });
    expect(rows[3]?.total_allocated_cents).toBe(700000050);
  });

  it("fails when the rows do not add up to the Totals row, or it is missing", () => {
    expect(() =>
      parseDashboardStateTables(DASHBOARD.replace("Totals          70 ", "Totals          71 ")),
    ).toThrow(/distributors state rows do not add up/);
    expect(() => parseDashboardStateTables(DASHBOARD.replace(/^ 2\. {5}Totals.*$/m, ""))).toThrow(
      /no Totals row for janssen/,
    );
  });

  it("fails on two different As of dates", () => {
    expect(() =>
      parseDashboardStateTables(DASHBOARD.replace("(As of 9/1/26)", "(As of 6/1/26)")),
    ).toThrow(/one "As of" date/);
  });
});

// ---------------------------------------------------------------------------------------------
// Matching

const GOVS: OpioidGovernment[] = [
  { id: "1", name: "COUNTY OF AITKIN", gov_type: "county", state: "MN" },
  { id: "2", name: "CITY OF ANDOVER", gov_type: "municipal", state: "MN" },
  { id: "3", name: "TOWNSHIP OF ANDOVER", gov_type: "township", state: "MN" },
  { id: "4", name: "COUNTY OF ST LOUIS", gov_type: "county", state: "MN" },
  { id: "5", name: "CITY OF ST LOUIS PARK", gov_type: "municipal", state: "MN" },
  { id: "6", name: "COUNTY OF ALBANY", gov_type: "county", state: "NY" },
  { id: "7", name: "CITY OF ALBANY", gov_type: "municipal", state: "NY" },
  { id: "8", name: "CITY OF NEW YORK", gov_type: "municipal", state: "NY" },
  { id: "9", name: "CITY OF SPRINGFIELD", gov_type: "municipal", state: "MN" },
  { id: "10", name: "CITY OF SPRINGFIELD", gov_type: "municipal", state: "MN" },
  {
    id: "20",
    name: "TOWNSHIP OF LIBERTY",
    gov_type: "township",
    state: "OH",
    county_name: "BUTLER",
  },
  {
    id: "21",
    name: "TOWNSHIP OF LIBERTY",
    gov_type: "township",
    state: "OH",
    county_name: "DELAWARE",
  },
  {
    id: "22",
    name: "CITY OF COLUMBUS",
    gov_type: "municipal",
    state: "OH",
    county_name: "FRANKLIN",
  },
  { id: "23", name: "COUNTY OF ADAMS", gov_type: "county", state: "OH", county_name: "ADAMS" },
  {
    id: "24",
    name: "VILLAGE OF GENEVA-ON-THE-LAKE",
    gov_type: "municipal",
    state: "OH",
    county_name: "ASHTABULA",
  },
];

describe("matchOpioidRecipient", () => {
  const index = indexOpioidGovernments(GOVS);
  const types = new Map(GOVS.map((g) => [g.id, g.gov_type]));
  const m = (state: string, name: string) =>
    matchOpioidRecipient(
      { state, recipient_name: name, recipient_kind: recipientKind(name) },
      index,
      types,
    );

  it("links a type-qualified name to the one government it names", () => {
    expect(m("MN", "AITKIN COUNTY")).toEqual({ status: "matched", governmentId: "1" });
    expect(m("MN", "Andover city")).toEqual({ status: "matched", governmentId: "2" });
    expect(m("MN", "ST. LOUIS COUNTY")).toEqual({ status: "matched", governmentId: "4" });
    expect(m("MN", "St. Louis Park city")).toEqual({ status: "matched", governmentId: "5" });
    expect(m("NY", "Albany County")).toEqual({ status: "matched", governmentId: "6" });
    expect(m("NY", "City of Albany")).toEqual({ status: "matched", governmentId: "7" });
    expect(m("NY", "New York City")).toEqual({ status: "matched", governmentId: "8" });
  });

  it("uses the listed county to tell same-named townships apart", () => {
    const o = (name: string, county: string | null) =>
      matchOpioidRecipient(
        {
          state: "OH",
          recipient_name: name,
          recipient_kind: recipientKind(name),
          recipient_county: county,
        },
        index,
        types,
      );
    expect(o("Liberty Township", "BUTLER COUNTY")).toEqual({
      status: "matched",
      governmentId: "20",
    });
    expect(o("Liberty Township", "DELAWARE COUNTY")).toEqual({
      status: "matched",
      governmentId: "21",
    });
    expect(o("Liberty Township", null)).toEqual({
      status: "ambiguous",
      governmentIds: ["20", "21"],
    });
    expect(o("Liberty Township", "WOOD COUNTY")).toEqual({ status: "unmatched" });
    expect(o("Columbus City", null)).toEqual({ status: "matched", governmentId: "22" });
    expect(o("Columbus City", "PICKAWAY COUNTY")).toEqual({ status: "unmatched" });
    expect(o("Adams County", "ADAMS COUNTY")).toEqual({ status: "matched", governmentId: "23" });
    expect(o("Geneva-On-The-Lake Village", "ASHTABULA COUNTY")).toEqual({
      status: "matched",
      governmentId: "24",
    });
    // A township's name is not a city's.
    expect(o("Liberty City", "BUTLER COUNTY")).toEqual({ status: "unmatched" });
  });

  it("never guesses: a bare name, another state or two candidates are not linked", () => {
    expect(m("NY", "Albany")).toEqual({ status: "unmatched" });
    expect(m("NY", "AITKIN COUNTY")).toEqual({ status: "unmatched" });
    expect(m("MN", "Springfield city")).toEqual({
      status: "ambiguous",
      governmentIds: ["9", "10"],
    });
    expect(m("WY", "Albany County")).toEqual({ status: "unmatched" });
  });

  it("explains each distinct recipient once", () => {
    const rows = [
      { state: "MN", recipient_name: "AITKIN COUNTY", recipient_kind: "county" as const },
      { state: "MN", recipient_name: "AITKIN COUNTY", recipient_kind: "county" as const },
      { state: "MN", recipient_name: "Springfield city", recipient_kind: "municipal" as const },
      {
        state: "OH",
        recipient_name: "Liberty Township",
        recipient_kind: "township" as const,
        recipient_county: "BUTLER COUNTY",
      },
      {
        state: "OH",
        recipient_name: "Liberty Township",
        recipient_kind: "township" as const,
        recipient_county: "DELAWARE COUNTY",
      },
    ];
    expect(explainOpioidMatches(rows, GOVS).map((x) => x.match.status)).toEqual([
      "matched",
      "ambiguous",
      "matched",
      "matched",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Validation

const ROW: OpioidPaymentRow = {
  row_no: 0,
  state: "MN",
  settlement: "distributors",
  round_label: "Payment 1 (April 2022)",
  round_date: "2022-04",
  recipient_name: "AITKIN COUNTY",
  recipient_kind: "county",
  recipient_county: null,
  amount_cents: 4131411,
  amount_kind: "computed_from_notice",
  allocation_share: 0.0057,
};

describe("validation", () => {
  it("accepts a well-formed row and rejects bad values", () => {
    expect(validateOpioidPaymentRow(ROW)).toEqual(ROW);
    expect(() => validateOpioidPaymentRow({ ...ROW, settlement: "purdue" })).toThrow(/settlement/);
    expect(() => validateOpioidPaymentRow({ ...ROW, amount_kind: "received" })).toThrow(
      /amount_kind/,
    );
    expect(() => validateOpioidPaymentRow({ ...ROW, amount_cents: 1.5 })).toThrow(/amount_cents/);
    expect(() => validateOpioidPaymentRow({ ...ROW, amount_cents: -1 })).toThrow(/amount_cents/);
    expect(() => validateOpioidPaymentRow({ ...ROW, state: "mn" })).toThrow(/state/);
    expect(() => validateOpioidPaymentRow({ ...ROW, round_date: "April 2022" })).toThrow(
      /round_date/,
    );
    expect(() => validateOpioidPaymentRow({ ...ROW, allocation_share: 2 })).toThrow(
      /allocation_share/,
    );
    expect(() => validateOpioidPaymentRow({ ...ROW, recipient_kind: "village" })).toThrow(
      /recipient_kind/,
    );
    expect(
      validateOpioidPaymentRow({
        ...ROW,
        recipient_kind: "township",
        recipient_county: "ALLEN COUNTY",
      }),
    ).toMatchObject({
      recipient_kind: "township",
      recipient_county: "ALLEN COUNTY",
    });
    expect(() => validateOpioidPaymentRow({ ...ROW, recipient_county: "" })).toThrow(
      /recipient_county/,
    );
    expect(() => validateOpioidPaymentRow(null)).toThrow(OpioidInputError);
  });

  it("validates state rows", () => {
    const s = {
      settlement: "teva",
      as_of: "2026-09-01",
      state_name: "Ohio",
      beneficiaries_eligible: 424,
      beneficiaries_paid: 423,
      total_allocated_cents: 1,
      total_paid_cents: 1,
    };
    expect(validateOpioidStatePaymentRow(s)).toEqual(s);
    expect(() => validateOpioidStatePaymentRow({ ...s, as_of: "9/1/26" })).toThrow(/as_of/);
    expect(() => validateOpioidStatePaymentRow({ ...s, beneficiaries_paid: -1 })).toThrow(
      /beneficiaries_paid/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Writes against the real schema

async function seeded() {
  const { db, sqlite } = await migratedD1();
  sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
    VALUES (1, 'opioid_mn_ag_payments', 'u', 'k', 's', 1, '2026-12-04T00:00:00Z'),
           (2, 'opioid_dashboard_teva_allergan', 'u', 'k2', 's2', 1, '2026-12-04T00:00:00Z'),
           (3, 'census_gus', 'u', 'k3', 's3', 1, '2026-12-04T00:00:00Z')`);
  sqlite.exec(`INSERT INTO governments (id, name, gov_type, state, snapshot_id, updated_at, is_active) VALUES
    ('1', 'COUNTY OF AITKIN', 'county', 'MN', 3, 'x', 1),
    ('2', 'CITY OF ANDOVER', 'municipal', 'MN', 3, 'x', 1),
    ('9', 'CITY OF SPRINGFIELD', 'municipal', 'MN', 3, 'x', 1),
    ('10', 'CITY OF SPRINGFIELD', 'municipal', 'MN', 3, 'x', 1),
    ('11', 'CITY OF EDINA', 'municipal', 'MN', 3, 'x', 0)`);
  return { db, sqlite };
}

describe("upsertOpioidPayments / upsertOpioidStatePayments / status", () => {
  it("writes rows, links only unique matches, and is idempotent", async () => {
    const { db, sqlite } = await seeded();
    const rows: OpioidPaymentRow[] = [
      ROW,
      {
        ...ROW,
        row_no: 1,
        recipient_name: "Andover city",
        recipient_kind: "municipal",
        amount_cents: 978902,
      },
      {
        ...ROW,
        row_no: 2,
        recipient_name: "Springfield city",
        recipient_kind: "municipal",
        amount_cents: 5,
      },
      {
        ...ROW,
        row_no: 3,
        recipient_name: "Edina city",
        recipient_kind: "municipal",
        amount_cents: 7,
        amount_kind: "projected",
      },
    ];
    expect(await upsertOpioidPayments(db, 1, rows)).toEqual({
      upserted: 4,
      matched: 2,
      ambiguous: 1,
      unmatched: 1, // Edina is inactive
    });
    await upsertOpioidPayments(db, 1, rows);
    const stored = sqlite
      .prepare(
        `SELECT row_no, government_id, match_status FROM src_opioid_payments ORDER BY row_no`,
      )
      .all();
    expect(stored).toEqual([
      { row_no: 0, government_id: "1", match_status: "matched" },
      { row_no: 1, government_id: "2", match_status: "matched" },
      { row_no: 2, government_id: null, match_status: "ambiguous" },
      { row_no: 3, government_id: null, match_status: "unmatched" },
    ]);
    // Not complete until the loader records the row count: nothing is listed as not linked.
    const loading = await opioidPaymentsStatus(db);
    expect(loading.snapshots[0]).toMatchObject({ rows: 4, row_count: null, complete: false });
    expect(loading.not_linked).toEqual([]);
    // A load that stopped part way (5 rows recorded, 4 stored) is not complete either.
    sqlite.exec(`UPDATE source_snapshots SET row_count = 5 WHERE id = 1`);
    expect((await opioidPaymentsStatus(db)).not_linked).toEqual([]);
    sqlite.exec(`UPDATE source_snapshots SET row_count = 4 WHERE id = 1`);
    const status = await opioidPaymentsStatus(db);
    expect(status.snapshots).toEqual([
      expect.objectContaining({
        snapshot_id: 1,
        source: "opioid_mn_ag_payments",
        rows: 4,
        row_count: 4,
        complete: true,
        recipients: 4,
        matched_recipients: 2,
        ambiguous_recipients: 1,
        unmatched_recipients: 1,
        cents_by_kind: { computed_from_notice: 4131411 + 978902 + 5, projected: 7 },
      }),
    ]);
    expect(status.not_linked.map((n) => n.recipient_name)).toEqual([
      "Edina city",
      "Springfield city",
    ]);
  });

  it("refuses the wrong snapshot, another state's rows and duplicate row numbers", async () => {
    const { db } = await seeded();
    await expect(upsertOpioidPayments(db, 2, [ROW])).rejects.toThrow(
      /not one of opioid_mn_ag_payments/,
    );
    await expect(upsertOpioidPayments(db, 3, [ROW])).rejects.toThrow(/census_gus/);
    await expect(upsertOpioidPayments(db, 99, [ROW])).rejects.toThrow(/unknown snapshot/);
    await expect(upsertOpioidPayments(db, 1, [{ ...ROW, state: "NY" }])).rejects.toThrow(
      /must be in MN/,
    );
    await expect(upsertOpioidPayments(db, 1, [ROW, ROW])).rejects.toThrow(/duplicate row_no/);
  });

  it("writes state rows from a dashboard snapshot only", async () => {
    const { db, sqlite } = await seeded();
    const s = {
      settlement: "teva" as const,
      as_of: "2026-09-01",
      state_name: "Ohio",
      beneficiaries_eligible: 424,
      beneficiaries_paid: 423,
      total_allocated_cents: 10,
      total_paid_cents: 9,
    };
    expect(await upsertOpioidStatePayments(db, 2, [s])).toEqual({ upserted: 1 });
    expect(await upsertOpioidStatePayments(db, 2, [{ ...s, total_paid_cents: 10 }])).toEqual({
      upserted: 1,
    });
    expect(sqlite.prepare(`SELECT total_paid_cents FROM src_opioid_state_payments`).all()).toEqual([
      { total_paid_cents: 10 },
    ]);
    await expect(upsertOpioidStatePayments(db, 1, [s])).rejects.toThrow(
      /not one of opioid_dashboard/,
    );
    const status = await opioidPaymentsStatus(db);
    expect(status.state_snapshots).toEqual([
      { snapshot_id: 2, source: "opioid_dashboard_teva_allergan", as_of: "2026-09-01", rows: 1 },
    ]);
  });

  it("migration 0031 adds two tables and changes no existing table", async () => {
    const before = await migratedD1({ through: "0030_census_bps.sql" });
    const after = await migratedD1({ through: "0031_opioid_payments.sql" });
    const schema = (s: typeof before.sqlite) =>
      s
        .prepare(
          `SELECT name, sql FROM sqlite_master WHERE type IN ('table','index') AND sql IS NOT NULL ORDER BY name`,
        )
        .all() as { name: string; sql: string }[];
    const a = schema(before.sqlite);
    const b = schema(after.sqlite);
    expect(b.filter((x) => !a.some((y) => y.name === x.name)).map((x) => x.name)).toEqual([
      "idx_src_opioid_payments_government",
      "src_opioid_payments",
      "src_opioid_state_payments",
    ]);
    for (const x of a) expect(b).toContainEqual(x);
    expect(OPIOID_SOURCES.opioid_mn_ag_payments.state).toBe("MN");
  });
});
