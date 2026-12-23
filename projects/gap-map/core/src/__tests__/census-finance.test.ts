import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CENSUS_FINANCE_CAUTION,
  CENSUS_FINANCE_SOURCES,
  CENSUS_FINANCE_SOURCE_IDS,
  FINANCE_MEASURES,
  FINANCE_MEASURE_KEYS,
  FinanceInputError,
  buildFinanceRows,
  censusFinanceStatus,
  financeTotals,
  fiscalYearEnded,
  isCensusFinanceSource,
  listedFinanceDollars,
  parseFinanceItems,
  parseFinancePid,
  upsertCensusFinance,
  validateFinanceRow,
  type FinanceUnitRow,
} from "../census-finance.js";
import { SOURCES, isSourceId } from "../sources.js";
import { migratedD1 } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;

/** A Fin_PID_2022.txt record: id, name (64), county (35), place (5), pop (9), ... FY (4), year. */
function pidLine(id: string, name: string, fy: string, surveyYear = "22"): string {
  return (
    id +
    name.padEnd(64) +
    "Jefferson".padEnd(35) +
    "07000" +
    "200733".padStart(9) +
    "22" +
    "".padEnd(7) +
    "  " +
    "  " +
    "  " +
    fy.padEnd(4) +
    surveyYear +
    "\r"
  );
}

/** A 2022FinEstDAT record: id, item code, amount (12, thousands), year, flag. */
function itemLine(id: string, code: string, amount: number, flag = "R", year = 2022): string {
  return `${id}${code}${String(amount).padStart(12)}${year}${flag}\r`;
}

const BHAM = "012073225038"; // Birmingham city, AL (type 2)
const AUTAUGA = "011001100001"; // Autauga County, AL (type 1)
const TWP = "173031000123"; // a township (type 3)
const STATE = "010000226085"; // the state of Alabama (type 0): not kept
const DISTRICT = "014073122640"; // a special district (type 4): not kept

describe("parseFinancePid", () => {
  it("keeps counties, cities and townships, trims names, reads MMDD fiscal year end", () => {
    const text = [
      pidLine(STATE, "ALABAMA", "0930"),
      pidLine(AUTAUGA, "AUTAUGA COUNTY", "0930"),
      pidLine(BHAM, "BIRMINGHAM CITY", "0630"),
      pidLine(TWP, "SOME TOWNSHIP", "    "),
      pidLine(DISTRICT, "BIRMINGHAM AIRPORT AUTHORITY", "0630"),
      "",
    ].join("\n");
    const pid = parseFinancePid(text);
    expect([...pid.keys()]).toEqual([AUTAUGA, BHAM, TWP]);
    expect(pid.get(BHAM)).toEqual({
      financeId: BHAM,
      name: "BIRMINGHAM CITY",
      fiscalYearEnd: "0630",
    });
    expect(pid.get(TWP)!.fiscalYearEnd).toBeNull();
  });
});

describe("parseFinanceItems", () => {
  it("reads amounts, flags and year for kept types only", () => {
    const text = [
      itemLine(STATE, "T01", 999),
      itemLine(BHAM, "T01", 76812),
      itemLine(BHAM, "U11", -5, "I"),
      itemLine(BHAM, "49U", 1591942, "A"),
      itemLine(DISTRICT, "A01", 1),
      "",
    ].join("\n");
    const items = parseFinanceItems(text);
    expect([...items.keys()]).toEqual([BHAM]);
    const b = items.get(BHAM)!;
    expect(Object.fromEntries(b.amounts)).toEqual({ T01: 76812, U11: -5, "49U": 1591942 });
    expect(b.imputed).toBe(1);
    expect(b.reported).toBe(1);
    expect([...b.years]).toEqual([2022]);
  });

  it("throws on a malformed amount or a duplicate item instead of loading a wrong total", () => {
    expect(() => parseFinanceItems(`${BHAM}T01        12x4562022R`)).toThrow(/malformed/);
    expect(() =>
      parseFinanceItems([itemLine(BHAM, "T01", 1), itemLine(BHAM, "T01", 2)].join("\n")),
    ).toThrow(/duplicate/);
  });
});

describe("FINANCE_MEASURES", () => {
  // Every item code the 2022 file carries for counties, cities and townships (Dec 2026 dry run).
  const CODES_2022 =
    "19U 29U 39U 49U 61V 64V A01 A03 A09 A10 A12 A16 A18 A21 A36 A44 A45 A50 A59 A60 A61 A80 A81 A87 A89 A90 A91 A92 A93 A94 B89 C89 D89 E01 E03 E04 E05 E12 E16 E18 E22 E23 E24 E25 E29 E31 E32 E36 E44 E45 E50 E52 E59 E60 E61 E62 E66 E77 E79 E80 E81 E87 E89 E90 E91 E92 E93 E94 F01 F03 F04 F05 F12 F16 F18 F22 F23 F24 F25 F29 F31 F32 F36 F44 F45 F50 F52 F59 F60 F61 F62 F66 F77 F79 F80 F81 F87 F89 F90 F91 F92 F93 F94 I89 I91 I92 I93 I94 J19 L89 M89 T01 T09 T10 T11 T12 T13 T14 T15 T16 T19 T20 T21 T22 T24 T25 T27 T28 T29 T40 T41 T50 T51 T53 T99 U01 U11 U20 U30 U40 U41 U50 U95 U99 Y01 Y02 Y05 Y07 Y08".split(
      " ",
    );
  /**
   * In no total, by design: balances (beginning debt, trust fund cash) and insurance trust flows,
   * which Census's 2022 Table 1 leaves out of Revenue and Expenditure.
   */
  const BALANCES = new Set(["19U", "61V", "Y07", "Y08", "Y01", "Y02", "Y05"]);
  const inGroup = (key: keyof typeof FINANCE_MEASURES, code: string) =>
    FINANCE_MEASURES[key].test(code);

  it("puts every 2022 item code in exactly one of revenue, spending, debt flow, or the balances", () => {
    for (const code of CODES_2022) {
      const homes = [
        inGroup("total_revenue", code),
        inGroup("total_expenditure", code),
        inGroup("debt_outstanding", code) ||
          inGroup("long_term_debt_issued", code) ||
          inGroup("long_term_debt_retired", code),
        BALANCES.has(code),
      ].filter(Boolean).length;
      expect([code, homes]).toEqual([code, 1]);
    }
  });

  it("nests the sub-totals inside their totals", () => {
    const within = {
      general_revenue: "total_revenue",
      taxes: "general_revenue",
      property_tax: "taxes",
      general_sales_tax: "taxes",
      charges: "general_revenue",
      intergovernmental_revenue: "general_revenue",
      utility_revenue: "total_revenue",
      current_operations: "total_expenditure",
      capital_outlay: "total_expenditure",
      interest_on_debt: "total_expenditure",
      intergovernmental_expenditure: "total_expenditure",
      long_term_debt_outstanding: "debt_outstanding",
    } as const;
    for (const [part, whole] of Object.entries(within)) {
      for (const code of CODES_2022) {
        if (inGroup(part as keyof typeof FINANCE_MEASURES, code)) {
          expect([part, code, inGroup(whole, code)]).toEqual([part, code, true]);
        }
      }
    }
  });

  it("leaves insurance trust (Y) and pension (X) codes out of the totals, as Census Table 1 does", () => {
    // Washington DC (112001124214) is the one 2022 county/city/township unit with Y01/Y02/Y05.
    for (const code of ["Y01", "Y02", "Y04", "Y05", "Y14", "X01", "X30"]) {
      expect([code, inGroup("total_revenue", code), inGroup("total_expenditure", code)]).toEqual([
        code,
        false,
        false,
      ]);
    }
  });

  it("keeps liquor stores and utilities out of charges, and utilities out of general revenue", () => {
    expect(inGroup("charges", "A90")).toBe(false);
    expect(inGroup("charges", "A91")).toBe(false);
    expect(inGroup("general_revenue", "A92")).toBe(false);
    expect(inGroup("total_revenue", "A90")).toBe(true);
    expect(inGroup("utility_revenue", "A94")).toBe(true);
    expect(inGroup("debt_outstanding", "64V")).toBe(true);
    expect(inGroup("long_term_debt_outstanding", "64V")).toBe(false);
  });
});

describe("financeTotals", () => {
  it("sums each group and gives null only when there are no items", () => {
    const t = financeTotals(
      new Map([
        ["T01", 100],
        ["T09", 50],
        ["A61", 10],
        ["A91", 40],
        ["C89", 7],
        ["U11", -2],
        ["E62", 80],
        ["F44", 20],
        ["I89", 5],
        ["M89", 3],
        ["49U", 1000],
        ["64V", 30],
        ["29U", 200],
        ["39U", 90],
        ["19U", 890],
      ]),
    );
    expect(t).toEqual({
      total_revenue: 205,
      general_revenue: 165,
      taxes: 150,
      property_tax: 100,
      general_sales_tax: 50,
      charges: 10,
      intergovernmental_revenue: 7,
      utility_revenue: 40,
      total_expenditure: 108,
      current_operations: 80,
      capital_outlay: 20,
      interest_on_debt: 5,
      intergovernmental_expenditure: 3,
      debt_outstanding: 1030,
      long_term_debt_outstanding: 1000,
      long_term_debt_issued: 200,
      long_term_debt_retired: 90,
    });
    const none = financeTotals(new Map());
    expect(FINANCE_MEASURE_KEYS.every((k) => none[k] === null)).toBe(true);
    // Items present but none in a group: 0, not null (Census omits zero items).
    expect(financeTotals(new Map([["T01", 1]])).debt_outstanding).toBe(0);
  });
});

function fixtureRows(): FinanceUnitRow[] {
  const pid = parseFinancePid(
    [
      pidLine(AUTAUGA, "AUTAUGA COUNTY", "0930"),
      pidLine(BHAM, "BIRMINGHAM CITY", "0630"),
      pidLine(TWP, "SOME TOWNSHIP", "1231"),
    ].join("\n"),
  );
  const items = parseFinanceItems(
    [
      itemLine(BHAM, "T01", 76812),
      itemLine(BHAM, "49U", 1591942),
      itemLine(AUTAUGA, "T01", 5000, "I"),
      itemLine(AUTAUGA, "E44", 7000, "I"),
    ].join("\n"),
  );
  return buildFinanceRows(pid, items);
}

describe("buildFinanceRows", () => {
  it("makes one row per PID unit, flags all-imputed units, and leaves totals null without items", () => {
    const rows = fixtureRows();
    expect(rows.map((r) => [r.finance_id, r.unit_type, r.pid6, r.fips_state])).toEqual([
      [AUTAUGA, "county", "100001", "01"],
      [BHAM, "municipal", "225038", "01"],
      [TWP, "township", "000123", "17"],
    ]);
    const [autauga, bham, twp] = rows;
    expect(autauga).toMatchObject({
      imputed: true,
      item_count: 2,
      imputed_item_count: 2,
      reported_item_count: 0,
    });
    expect(bham).toMatchObject({
      imputed: false,
      item_count: 2,
      reported_item_count: 2,
      property_tax: 76812,
      debt_outstanding: 1591942,
      fiscal_year_end: "0630",
      data_year: 2022,
    });
    expect(twp).toMatchObject({
      item_count: 0,
      imputed: false,
      total_revenue: null,
      data_year: null,
    });
  });

  it("refuses items whose unit is missing from the PID file", () => {
    expect(() => buildFinanceRows(new Map(), parseFinanceItems(itemLine(BHAM, "T01", 1)))).toThrow(
      /no PID entry/,
    );
  });
});

describe("validateFinanceRow", () => {
  it("accepts what buildFinanceRows produces, unchanged", () => {
    for (const row of fixtureRows()) expect(validateFinanceRow(row)).toEqual(row);
  });

  it("rejects ids, types, flags and totals that do not agree", () => {
    const [, bham] = fixtureRows();
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ finance_id: "014073122640" }, /type 1-3/],
      [{ unit_type: "county" }, /match the finance id/],
      [{ fips_state: "02" }, /match the finance id/],
      [{ imputed: true }, /every item is imputed/],
      [{ total_revenue: null }, /null only when/],
      [{ taxes: 1.5 }, /must be an integer/],
      [{ fiscal_year_end: "June" }, /MMDD/],
      [{ reported_item_count: 3 }, /counts that fit/],
      [{ name: " " }, /name/],
    ];
    for (const [patch, msg] of bad) {
      expect(() => validateFinanceRow({ ...bham, ...patch })).toThrow(msg);
    }
    expect(() => validateFinanceRow(null)).toThrow(FinanceInputError);
  });
});

describe("upsertCensusFinance + censusFinanceStatus (real SQLite)", () => {
  async function seeded() {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '2026-10-01'),
                (2, 'census_finance_2022', 'y', 'k2', 't', 2, '2026-12-02')`,
      )
      .all();
    const gov = sqlite.prepare(
      `INSERT INTO governments (id, name, gov_type, state, fips_state, population, snapshot_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, '2026-10-01')`,
    );
    gov.all("100001", "AUTAUGA COUNTY", "county", "AL", "01", 60000);
    gov.all("225038", "BIRMINGHAM", "municipal", "AL", "01", 200000);
    // Same PID6 as the finance township but a different state: must not join.
    gov.all("000123", "OTHER TOWNSHIP", "township", "IN", "18", 40000);
    gov.all("999999", "NO FINANCE CITY", "municipal", "AL", "01", 100000);
    return { db, sqlite };
  }

  it("joins only on PID6 + FIPS state + type, replaces on re-post, and reports the join rate", async () => {
    const { db, sqlite } = await seeded();
    const rows = fixtureRows();
    expect(await upsertCensusFinance(db, 2, rows)).toEqual({ upserted: 3, joined: 2 });
    expect(await upsertCensusFinance(db, 2, rows.slice(1, 2))).toEqual({ upserted: 1, joined: 1 });
    const stored = sqlite
      .prepare(
        `SELECT finance_id, government_id, imputed, reported_item_count, property_tax
         FROM src_census_finance ORDER BY finance_id`,
      )
      .all();
    expect(stored).toEqual([
      {
        finance_id: AUTAUGA,
        government_id: "100001",
        imputed: 1,
        reported_item_count: 0,
        property_tax: 5000,
      },
      {
        finance_id: BHAM,
        government_id: "225038",
        imputed: 0,
        reported_item_count: 2,
        property_tax: 76812,
      },
      {
        finance_id: TWP,
        government_id: null,
        imputed: 0,
        reported_item_count: 0,
        property_tax: null,
      },
    ]);

    const status = await censusFinanceStatus(db);
    expect(status.snapshots).toEqual([
      {
        source: "census_finance_2022",
        year: 2022,
        id: 2,
        sha256: "t",
        fetched_at: "2026-12-02",
        r2_key: "k2",
        row_count: null,
        rows: 3,
        joined_rows: 2,
        unjoined_rows: 1,
        governments: 2,
        pct: 50,
        pop_pct: 65,
      },
    ]);
    expect(status.latest_year).toEqual([{ data_year: 2022, governments: 2, pop_pct: 65 }]);
    expect(status.caution).toEqual(CENSUS_FINANCE_CAUTION);
    expect(status.coverage[0]).toEqual({
      gov_type: "all",
      governments: 4,
      with_finance: 2,
      pct: 50,
      pop_pct: 65, // (60k + 200k) / 400k
      with_figures: 2,
      figures_pct: 50,
      figures_pop_pct: 65,
      with_revenue: 2,
      with_expenditure: 1,
      with_debt: 1,
      imputed: 1,
      imputed_pop_pct: 15,
    });
  });

  it("reports the newest finished load, not a later one that stopped partway", async () => {
    const { db, sqlite } = await seeded();
    await upsertCensusFinance(db, 2, fixtureRows());
    sqlite.prepare(`UPDATE source_snapshots SET row_count = 3 WHERE id = 2`).all();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (3, 'census_finance_2022', 'y', 'k3', 'u', 2, '2027-01-01')`,
      )
      .all();
    await upsertCensusFinance(db, 3, fixtureRows().slice(0, 1)); // stopped after one row
    expect((await censusFinanceStatus(db)).snapshots).toMatchObject([{ id: 2, rows: 3 }]);
    sqlite.prepare(`UPDATE source_snapshots SET row_count = 1 WHERE id = 3`).all();
    expect((await censusFinanceStatus(db)).snapshots).toMatchObject([{ id: 3, rows: 1 }]);
  });

  it("refuses a snapshot of another source and an unknown snapshot", async () => {
    const { db } = await seeded();
    await expect(upsertCensusFinance(db, 1, fixtureRows())).rejects.toThrow(
      /census_gus, not one of census_finance_2022, census_finance_2024/,
    );
    await expect(upsertCensusFinance(db, 9, fixtureRows())).rejects.toThrow(/unknown snapshot/);
  });

  it("migration 0023 adds one table and changes no existing table", async () => {
    const before = await migratedD1({ through: "0022_meetings_keys.sql" });
    const after = await migratedD1({ through: "0023_census_finance.sql" });
    const tables = (s: typeof after.sqlite) =>
      (
        s.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as {
          name: string;
        }[]
      ).map((r) => r.name);
    const old = tables(before.sqlite);
    expect(tables(after.sqlite).filter((t) => !old.includes(t))).toEqual(["src_census_finance"]);
    for (const t of old) {
      const cols = (s: typeof after.sqlite) => s.prepare(`PRAGMA table_info(${t})`).all();
      expect([t, cols(after.sqlite)]).toEqual([t, cols(before.sqlite)]);
    }
  });

  it("reports an empty status before any load", async () => {
    const { db } = await migratedD1();
    expect(await censusFinanceStatus(db)).toMatchObject({
      snapshots: [],
      coverage: [],
      latest_year: [],
    });
  });

  it("refuses rows whose data year is not the snapshot's survey year, before writing any", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (4, 'census_finance_2024', 'z', 'k4', 'v', 2, '2026-12-03')`,
      )
      .all();
    // fixtureRows carry data_year 2022 (and the township none): not 2024 rows.
    await expect(upsertCensusFinance(db, 4, fixtureRows())).rejects.toThrow(
      /011001100001: data_year 2022 does not match census_finance_2024 \(2024\)/,
    );
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM src_census_finance`).get()).toEqual({ n: 0 });
    // A unit without figures (data_year null) is fine under any year.
    expect(await upsertCensusFinance(db, 4, fixtureRows().slice(2))).toEqual({
      upserted: 1,
      joined: 0,
    });
  });

  it("with 2022 and 2024 loaded, takes each government's latest year with figures", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count)
         VALUES (4, 'census_finance_2024', 'z', 'k4', 'v', 2, '2026-12-03', 2)`,
      )
      .all();
    sqlite.prepare(`UPDATE source_snapshots SET row_count = 3 WHERE id = 2`).all();
    expect(await upsertCensusFinance(db, 2, fixtureRows())).toEqual({ upserted: 3, joined: 2 });
    // 2024: Birmingham reports again with new figures; Autauga is in the PID file but has no items.
    const pid = parseFinancePid(
      [
        pidLine(AUTAUGA, "AUTAUGA COUNTY", "0930", "24"),
        pidLine(BHAM, "BIRMINGHAM CITY", "0630", "24"),
      ].join("\n"),
    );
    const items = parseFinanceItems(
      [itemLine(BHAM, "T01", 80000, "R", 2024), itemLine(BHAM, "E44", 10, "R", 2024)].join("\n"),
    );
    const rows24 = buildFinanceRows(pid, items);
    expect(await upsertCensusFinance(db, 4, rows24)).toEqual({ upserted: 2, joined: 2 });

    const status = await censusFinanceStatus(db);
    expect(status.snapshots.map((s) => [s.source, s.year, s.id, s.rows, s.joined_rows])).toEqual([
      ["census_finance_2022", 2022, 2, 3, 2],
      ["census_finance_2024", 2024, 4, 2, 2],
    ]);
    expect(status.snapshots[1]).toMatchObject({ governments: 2, pct: 50, pop_pct: 65 });
    // Birmingham shows 2024; Autauga keeps its 2022 figures (its 2024 row has none).
    expect(status.latest_year).toEqual([
      { data_year: 2022, governments: 1, pop_pct: 15 },
      { data_year: 2024, governments: 1, pop_pct: 50 },
    ]);
    expect(status.coverage[0]).toMatchObject({
      gov_type: "all",
      governments: 4,
      with_finance: 2,
      with_figures: 2,
      with_revenue: 2,
      with_expenditure: 2, // Birmingham's 2024 E44, Autauga's 2022 E44
      with_debt: 0, // Birmingham's 2022 debt is not mixed into its 2024 row
      imputed: 1,
    });
    // Each government is counted once, whatever the number of snapshots.
    expect(status.coverage.slice(1).reduce((n, c) => n + c.governments, 0)).toBe(4);
  });
});

describe("censusFinanceStatus snapshot choice and inactive governments", () => {
  it("picks per source, ignores sources outside the registry, and leaves inactive governments out of coverage", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count)
         VALUES (1, 'census_gus', 'x', 'k1', 's', 1, '2026-10-01', NULL),
                (2, 'census_finance_2022', 'a', 'k2', 'a', 1, '2026-12-01', 2),
                (3, 'census_finance_2024', 'b', 'k3', 'b', 1, '2026-12-02', 1),
                (5, 'census_finance_2024', 'c', 'k5', 'c', 1, '2026-12-03', NULL),
                (6, 'census_finance_1999', 'd', 'k6', 'd', 1, '2026-12-04', 1)`,
      )
      .all();
    const gov = sqlite.prepare(
      `INSERT INTO governments (id, name, gov_type, state, fips_state, population, snapshot_id, updated_at, is_active)
       VALUES (?, ?, ?, 'AL', '01', ?, 1, '2026-10-01', ?)`,
    );
    gov.all("100001", "AUTAUGA COUNTY", "county", 60000, 1);
    gov.all("225038", "BIRMINGHAM", "municipal", 200000, 0); // inactive
    const rows = fixtureRows().slice(0, 2); // Autauga, Birmingham (2022)
    await upsertCensusFinance(db, 2, rows);
    const as2024 = rows.map((r) => ({ ...r, data_year: r.data_year && 2024 }));
    await upsertCensusFinance(db, 3, as2024.slice(0, 1)); // finished 2024 load: Autauga
    await upsertCensusFinance(db, 5, as2024); // newer 2024 load, stopped partway
    // A row under a source outside the registry (written directly) must not be read.
    sqlite
      .prepare(
        `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type,
           name, data_year, item_count, imputed_item_count, reported_item_count, imputed)
         VALUES (6, '011001100001', '100001', '01', 'county', 'X', 2030, 1, 0, 1, 0)`,
      )
      .all();
    const status = await censusFinanceStatus(db);
    expect(status.snapshots.map((s) => [s.source, s.id, s.rows, s.joined_rows])).toEqual([
      ["census_finance_2022", 2, 2, 2],
      ["census_finance_2024", 3, 1, 1],
    ]);
    // Birmingham joined (joined_rows) but inactive: not in governments/pct or coverage.
    expect(status.snapshots[0]).toMatchObject({ governments: 1, pct: 100, pop_pct: 100 });
    expect(status.latest_year).toEqual([{ data_year: 2024, governments: 1, pop_pct: 100 }]);
    expect(status.coverage[0]).toMatchObject({ governments: 1, with_finance: 1 });
  });
});

describe("CENSUS_FINANCE_SOURCES registry", () => {
  it("names every census_finance_* source in SOURCES and nothing else", () => {
    const inSources = Object.keys(SOURCES).filter((id) => id.startsWith("census_finance_"));
    expect([...CENSUS_FINANCE_SOURCE_IDS].sort()).toEqual(inSources.sort());
    expect(CENSUS_FINANCE_SOURCE_IDS).toEqual(["census_finance_2022", "census_finance_2024"]);
    for (const id of CENSUS_FINANCE_SOURCE_IDS) {
      expect(isSourceId(id)).toBe(true);
      expect(isCensusFinanceSource(id)).toBe(true);
    }
    expect(isCensusFinanceSource("census_gus")).toBe(false);
    expect(isCensusFinanceSource("toString")).toBe(false);
  });

  it("ties each source to its year: id, Census url, zip name and member files", () => {
    for (const id of CENSUS_FINANCE_SOURCE_IDS) {
      const { year, files } = CENSUS_FINANCE_SOURCES[id];
      expect(id).toBe(`census_finance_${year}`);
      expect(SOURCES[id].url).toMatch(
        new RegExp(`^https://www2\\.census\\.gov/programs-surveys/gov-finances/tables/${year}/`),
      );
      expect(SOURCES[id].filename).toMatch(new RegExp(`^${year}_Individual_Unit_Files?\\.zip$`));
      expect(files.items).toMatch(new RegExp(`/${year}FinEstDAT_\\d+modp\\.txt$`));
      expect(files.pid).toMatch(new RegExp(`/Fin_PID_${year}\\.txt$`));
    }
  });
});

describe("real Census records (fixtures cut from the stored zips)", () => {
  // Each fixture holds every record of ~10 units from the real file (counties, cities, townships,
  // a unit with no items, imputed, A/S/M flags, a negative amount, Washington DC), plus a state
  // and a special district that must be dropped. expected-<year>.json was written by the parser
  // as it stood before the 2024 registry (main at 93c98e6), so 2022 output stays byte-identical.
  const fixture = (name: string) =>
    readText(new URL(`./fixtures/census-finance/${name}`, import.meta.url), "utf8");

  for (const id of CENSUS_FINANCE_SOURCE_IDS) {
    const { year } = CENSUS_FINANCE_SOURCES[id];
    it(`${id}: shapes the real records exactly as before`, () => {
      const rows = buildFinanceRows(
        parseFinancePid(fixture(`Fin_PID_${year}.txt`)),
        parseFinanceItems(fixture(`${year}FinEstDAT.txt`)),
      );
      const expected = JSON.parse(fixture(`expected-${year}.json`)) as FinanceUnitRow[];
      expect(JSON.stringify(rows)).toBe(JSON.stringify(expected));
      expect(rows.length).toBeGreaterThanOrEqual(10);
      expect(new Set(rows.map((r) => r.unit_type))).toEqual(
        new Set(["county", "municipal", "township"]),
      );
      for (const r of rows) {
        expect([r.finance_id, r.data_year]).toEqual([r.finance_id, r.item_count ? year : null]);
        expect(validateFinanceRow(r)).toEqual(r);
      }
    });
  }
});

describe("provenance and the Census caution", () => {
  it("docs/data-card.md quotes every Census cautionary statement verbatim", () => {
    const card = readText(new URL("../../../../../docs/data-card.md", import.meta.url), "utf8")
      .replace(/^>\s?/gm, "") // blockquote markers
      .replace(/\s+/g, " ");
    for (const statement of CENSUS_FINANCE_CAUTION) expect(card).toContain(statement);
  });
});

describe("fiscalYearEnded", () => {
  it("puts a year that ended after June 30 in the calendar year before the survey year", () => {
    expect(fiscalYearEnded(2024, "1231")).toBe("2023-12-31");
    expect(fiscalYearEnded(2022, "0930")).toBe("2021-09-30");
    expect(fiscalYearEnded(2024, "0731")).toBe("2023-07-31");
    expect(fiscalYearEnded(2024, "0630")).toBe("2024-06-30");
    expect(fiscalYearEnded(2022, "0228")).toBe("2022-02-28");
    expect(fiscalYearEnded(2024, "0228")).toBe("2024-02-29");
  });
  it("is null when Census gives no date or an impossible one", () => {
    expect(fiscalYearEnded(2024, null)).toBeNull();
    expect(fiscalYearEnded(null, "1231")).toBeNull();
    expect(fiscalYearEnded(2024, "0000")).toBeNull();
    expect(fiscalYearEnded(2024, "0231")).toBeNull();
  });
});

describe("listedFinanceDollars", () => {
  it("turns a stored 0 into null, and keeps every other amount in dollars", () => {
    expect(listedFinanceDollars(0)).toBeNull();
    expect(listedFinanceDollars(null)).toBeNull();
    expect(listedFinanceDollars(51)).toBe(51_000);
    expect(listedFinanceDollars(-3)).toBe(-3_000);
  });
});
