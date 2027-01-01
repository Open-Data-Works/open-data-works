import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NUMBER_DATASETS, NUMBER_DRAFTS, type NumberCard } from "../numbers.js";
import {
  NUMBERS_CHECK_MIN,
  NUMBER_CHECKS,
  alteredAnswer,
  alteredAnswersThatPass,
  answerMatches,
  compareNumbers,
  numbersDrawRows,
  numbersDrawSql,
  numbersSample,
  passingRecord,
  questionLeaks,
  shownNumbers,
  type NumbersRecordRow,
  type NumbersSampleRow,
  type ShownNumber,
} from "../numbers-check.js";
import type { PlantRecord } from "../epa-wastewater.js";
import type { GrantTotals } from "../federal-grants.js";
import type { StoredElectric } from "../city-electric.js";
import type { StoredTransit } from "../city-transit.js";
import type { StoredHud } from "../hud-allocations.js";
import type { StoredLibrary } from "../libraries.js";
import type { CaliforniaReturnsBundle } from "../california-returns.js";
import type { CensusPensionBundle, InvestmentYear } from "../census-pensions.js";
import type { PensionBundle } from "../pensions.js";
import type { PropertyTaxBundle } from "../property-tax.js";
import type { TurnoutTuple } from "../voter-turnout.js";
import type { BridgeTotals } from "../nbi.js";
import { DRAFT_SECTION_IDS, type BundledFiles } from "../profile-section.js";
import { migratedD1 } from "./sqlite-d1.js";

const SEED = 20261223;
const AUDITS = new URL("../../../../../docs/audits/", import.meta.url).pathname;

/** Every committed record: docs/audits/numbers-<anything>/sample.json. */
const records = readdirSync(AUDITS)
  .filter((d) => d.startsWith("numbers-") && existsSync(`${AUDITS}${d}/sample.json`))
  .map((d) => JSON.parse(readFileSync(`${AUDITS}${d}/sample.json`, "utf8")) as NumbersRecordRow[]);

describe("the gate", () => {
  it.each(NUMBER_DATASETS.map((d) => d.id))(
    "%s is public, so a passing blind check of it is committed",
    (id) => {
      expect(
        records.some((r) => passingRecord(r, id)),
        `no passing record for "${id}": keep it in NUMBER_DRAFTS until scripts/numbers-check.mjs passes`,
      ).toBe(true);
    },
  );

  it("every dataset, public or draft, says how it is checked", () => {
    const all = [...NUMBER_DATASETS, ...NUMBER_DRAFTS].map((d) => d.id);
    expect(Object.keys(NUMBER_CHECKS).sort()).toEqual([...all].sort());
    expect(new Set(all).size).toBe(all.length);
    expect(NUMBER_DRAFTS.map((d) => d.section)).toEqual([...DRAFT_SECTION_IDS]);
    for (const c of Object.values(NUMBER_CHECKS))
      expect(new Set(c.strata.map((s) => s.id)).size).toBe(c.strata.length);
  });

  it("a record passes on 60 values, 12 of the dataset, 95% right, and not below", () => {
    const rows = (n: number, wrong: number, dataset = "money"): NumbersRecordRow[] =>
      Array.from({ length: n }, (_, i) => ({
        n: i,
        dataset,
        stratum: "any",
        government_id: "1",
        value: "x",
        shown: "1",
        read: "1",
        verdict: i < wrong ? "wrong" : "correct",
      }));
    expect(passingRecord(rows(NUMBERS_CHECK_MIN, 3), "money")).toBe(true);
    expect(passingRecord(rows(NUMBERS_CHECK_MIN, 4), "money")).toBe(false);
    expect(passingRecord(rows(NUMBERS_CHECK_MIN - 1, 0), "money")).toBe(false);
    expect(passingRecord(rows(NUMBERS_CHECK_MIN, 0), "jobs")).toBe(false);
    expect(passingRecord([...rows(60, 0), ...rows(11, 0, "jobs")], "jobs")).toBe(false);
    expect(passingRecord([...rows(60, 0), ...rows(12, 1, "jobs")], "jobs")).toBe(false);
    const unread = rows(60, 0).map((r) => ({ ...r, verdict: "unreadable" as const }));
    expect(passingRecord(unread, "money")).toBe(false);
  });
});

/** Bridge totals of the same forty governments, as the api's bundled file holds them. */
const FILES: BundledFiles = {
  bridges: {
    source: "fhwa_nbi",
    source_url: "https://example.gov/fhwa_nbi",
    data_year: 2025,
    fetched_at: "2026-12-23T00:00:00Z",
    sha256: "0",
    bridges: 1,
    matched: 1,
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, BridgeTotals] => [
        String(150_000 + i * 7),
        [105 + i, 100, 2 + i, 3, i % 2, 2021, 2025],
      ]),
    ),
    held: Array.from({ length: 13 }, (_, i) => String(150_000 + i * 21)),
  },
  grants: {
    source: "usaspending_grants",
    source_url: "https://example.gov/usaspending_grants",
    fiscal_year: 2025,
    fetched_at: "2026-12-23T00:00:00Z",
    files: [],
    matched: 1,
    programs: { "20.106": ["AIRPORT IMPROVEMENT PROGRAM", "Department of Transportation"] },
    // The others have HUD money and no grants total.
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, GrantTotals] => [
        String(150_000 + i * 7),
        [i > 36 ? 37 - i : 20_000_000 + i, 1 + i, [["20.106", 20_000_000 + i]]],
      ]).filter((_, i) => i % 4 !== 1 || i > 36),
    ),
    in_parts: Array.from({ length: 13 }, (_, i) => String(150_000 + i * 21)),
  },
  turnout: {
    source: "eac_eavs",
    source_url: "https://example.gov/eac_eavs",
    election: "2024-11-05",
    fetched_at: "2026-12-23T23:05:00Z",
    files: [],
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, TurnoutTuple] => [
        String(150_000 + i * 7),
        [600 + i, 800 + i, 700, 100 + i, "blank", i % 3 ? ["X"] : ["X 01", "X 02"]],
      ]),
    ),
    combined: {},
    notes: {},
    inside: {},
    merged: {},
    voted_2020: {},
    held: { "150007": ["voted"] },
  },
  hud: {
    source: "hud_cpd_formula",
    source_url: "https://example.gov/hud",
    fiscal_year: 2026,
    fetched_at: "2026-12-24T00:39:00Z",
    sha256: "0",
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, StoredHud] => [
        String(150_000 + i * 7),
        [[900 + i, 800, 70, 60, 0, 0], i % 3 ? 0 : 1],
      ]),
    ),
  },
  transit: {
    source: "fta_ntd",
    year: 2025,
    fetched_at: "2026-12-24T15:45:57Z",
    files: [],
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, StoredTransit] => [
        String(150_000 + i * 7),
        [
          [`City of Place ${i}`],
          [(i % 2 ? 900 : 90_000) + i, 8000 + i, 700, 80],
          [800, 850, 870],
          ["Bus"],
          [],
          [],
          1,
        ],
      ]),
    ),
  },
  electric: {
    source: "eia_861",
    source_url: "https://example.gov/eia",
    year: 2025,
    fetched_at: "2026-12-24T00:39:00Z",
    sha256: "0",
    governments: {
      ...Object.fromEntries(
        Array.from({ length: 40 }, (_, i): [string, StoredElectric] => [
          String(150_000 + i * 7),
          [
            i % 3 ? `City of Place ${i}` : `Place ${i} Utilities`,
            i % 2 ? 1 : 0,
            i % 2
              ? [900 + i, 8000, 900_000, null, null, null, null]
              : [900 + i, 8000, 900_000, 800, 5000, 600_000, 90.4],
          ],
        ]),
      ),
    },
  },
  property_tax: {
    source: "state_property_tax",
    files: {
      MN: [
        {
          filename: "mn-2026.xlsx",
          source_url: "https://example.gov/mn",
          fetched_at: "2026-12-24T00:39:00Z",
          sha256: "0",
        },
      ],
    },
    latest: { MN: 2026 },
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, PropertyTaxBundle["governments"][string]] => [
        String(150_000 + i * 7),
        ["MN", [2026, i % 4 ? 50_000 + i * 100 : 0, null], [2025, 40_000 + i, null]],
      ]),
    ),
  },
  pensions: {
    source: "state_pensions",
    files: {
      CT: [
        {
          filename: "ct.csv",
          source_url: "https://example.gov/ct",
          fetched_at: "2026-12-24T00:39:00Z",
          sha256: "0",
        },
      ],
    },
    latest: { CT: 2023 },
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, PensionBundle["governments"][string]] => [
        String(151_000 + i),
        ["CT", [2023, [["Town Plan", 90_000 + i * 100, 40_000 + i, null]]]],
      ]),
    ),
  },
  census_pensions: {
    source: "census_aspp",
    files: [
      {
        filename: "u.dsv",
        source_url: "https://example.gov/u",
        fetched_at: "2026-12-24T05:00:00Z",
        sha256: "0",
      },
    ],
    latest: 2025,
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, CensusPensionBundle["governments"][string]] => {
        const plan = (name: string, other: 0 | 1, assumed: number | null) => ({
          name,
          other,
          years: [[2025, 90_000 + i, 10_000, 80_000 + i, 6.1, 512, assumed]] as [InvestmentYear],
        });
        const kinds = [
          [plan("Town Plan", 0, 7)],
          [plan("Town Plan", 0, null)],
          [plan("Town Plan", 0, 7), plan("Police Plan", 0, 7)],
          [plan("Town Hospital Plan", 1, 7)],
        ];
        return [String(151_000 + i), { plans: kinds[i % 4]! }];
      }),
    ),
  },
  california_returns: {
    source: "state_pensions",
    files: [],
    latest: 2024,
    governments: Object.fromEntries(
      Array.from(
        { length: 40 },
        (_, i): [string, CaliforniaReturnsBundle["governments"][string]] => [
          String(151_000 + i),
          {
            plans: [
              {
                name: "Town Plan",
                other: 0,
                years: [
                  [2024, 8.1, 4.2, 7.3, 9.4, null, 6.5, 7.6, 810_000 + i, 57_000 + i],
                  [2012, i % 2 ? 1.5 : null, null, null, 2.5, null, null, null, null, null],
                ],
              },
            ],
          },
        ],
      ),
    ),
  },
  libraries: {
    source: "imls_pls",
    source_url: "https://example.gov/pls",
    year: "2024",
    fetched_at: "2026-12-24T00:39:00Z",
    files: [],
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, StoredLibrary[]] => {
        const one: StoredLibrary = [
          `LIBRARY ${i}`,
          "2023-07-01",
          "2024-06-30",
          [1, 0, 0],
          0,
          [100 + i, 90, 80, 70, 60, 50, 40, 30],
        ];
        return [String(150_000 + i * 7), i % 5 ? [one] : [one, one]];
      }),
    ),
  },
  wastewater: {
    source: "epa_npdes",
    source_url: "https://example.gov/epa_npdes",
    file_date: "2026-12-20",
    fetched_at: "2026-12-23T08:56:00Z",
    sha256: "0",
    build: 1,
    quarters: [
      "20241",
      "20242",
      "20243",
      "20244",
      "20251",
      "20252",
      "20253",
      "20254",
      "20261",
      "20262",
      "20263",
      "20264",
    ],
    governments: Object.fromEntries(
      Array.from({ length: 40 }, (_, i): [string, PlantRecord[]] => [
        String(150_000 + i * 7),
        Array.from(
          { length: (i % 4) + 1 },
          (_x, k): PlantRecord => [
            `XX${String(i * 10 + k).padStart(7, "0")}`,
            `PLANT ${k}`,
            "",
            Math.max(0, 1 + (i % 11) - k),
            i % 3,
            i % 5 === 0 ? 2 : 0,
          ],
        ),
      ]),
    ),
    others: {},
  },
};

/** Forty governments, each with rows in every table the datasets read. */
async function seeded() {
  const { db, sqlite } = await migratedD1();
  sqlite.exec("PRAGMA foreign_keys = OFF");
  /** Inserts the given columns; any other required column gets a filler. */
  const insert = (table: string, row: Record<string, unknown>) => {
    const full = { ...row };
    for (const c of sqlite.prepare(`PRAGMA table_info(${table})`).all())
      if (!(String(c["name"]) in full) && c["notnull"] && c["dflt_value"] === null)
        full[String(c["name"])] = /INT|REAL/i.test(String(c["type"])) ? 0 : "x";
    const names = Object.keys(full);
    sqlite
      .prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map(() => "?").join()})`)
      .all(...Object.values(full));
  };
  const sources = {
    1: "census_gus",
    2: "census_finance_2024",
    3: "census_employment_2022",
    4: "census_bps",
    5: "epa_sdwa",
    6: "opioid_mn_ag_payments",
  };
  for (const [id, source] of Object.entries(sources))
    insert("source_snapshots", {
      id: Number(id),
      source,
      source_url: `https://example.gov/${source}`,
      r2_key: source,
      sha256: source,
      bytes: 5_000_000,
      fetched_at: "2026-12-03T00:00:00Z",
    });
  // Minnesota has no pension file, so those cards need places of their own.
  for (let i = 0; i < 40; i++)
    insert("governments", {
      id: String(151_000 + i),
      name: `TOWN OF PLACE ${i}`,
      gov_type: "township",
      state: "CT",
      county_name: "X",
      snapshot_id: 1,
      is_active: 1,
      census_gid: `ct${i}`,
    });
  for (let i = 0; i < 40; i++) {
    const id = String(150_000 + i * 7);
    const county = i % 4 === 0;
    insert("governments", {
      id,
      name: `CITY OF PLACE ${i}`,
      gov_type: county ? "county" : i % 4 === 3 ? "township" : "municipal",
      state: "MN",
      county_name: "WRIGHT",
      snapshot_id: 1,
      is_active: 1,
      census_gid: id,
    });
    const money = {
      government_id: id,
      finance_id: id,
      snapshot_id: 2,
      item_count: 30,
      imputed_item_count: i % 3,
      reported_item_count: 28,
      total_revenue: 1000 + i,
      taxes: 400 + i,
      property_tax: 300 + i,
      intergovernmental_revenue: 90 + i,
      total_expenditure: 1100 + i,
      capital_outlay: i % 2 ? 0 : 70 + i,
      debt_outstanding: i % 2 ? 500 + i : 0,
      fiscal_year_end: i % 2 ? "1231" : "0630",
    };
    insert("src_census_finance", { ...money, data_year: 2024 });
    const flag = i % 2 ? "R" : "I";
    insert("src_census_employment", {
      snapshot_id: 3,
      unit_id: id,
      government_id: id,
      function_code: "000",
      ft_employees: 100 + i,
      ft_payroll: 500_000 + i,
      pt_employees: 20 + i,
      pt_payroll: 9_000 + i,
      ft_employees_flag: flag,
      ft_payroll_flag: flag,
      pt_employees_flag: "R",
      pt_payroll_flag: "R",
    });
    const permits = {
      snapshot_id: 4,
      period: "2025",
      government_id: id,
      units_1: 10 + i,
      units_5p: 50,
      value_1: 1_000_000 + i,
      rep_units_1: 10 + i,
      rep_units_5p: 50,
      rep_units_2: 0,
      rep_units_3_4: 0,
    };
    if (county) insert("src_census_bps", { ...permits, geo_level: "county", bps_id: `c${id}` });
    for (let part = 0; part < (i % 4 === 1 ? 2 : 1); part++)
      insert("src_census_bps", {
        ...permits,
        geo_level: "place",
        bps_id: `p${id}-${part}`,
        months_reported: i % 4 === 2 ? 7 : 12,
      });
    insert("src_epa_water_systems", {
      snapshot_id: 5,
      pwsid: `MN${1_000_000 + i}`,
      government_id: id,
      name: "SYSTEM",
      state: "MN",
      match_method: "exact_name",
      violations_5y: i % 3,
      health_violations_5y: i % 3 ? 1 : 0,
      open_health_violations: i % 5 ? 0 : 2,
      lead_90th_mg_l: i % 4 ? 0.0021 : 0.0172,
      lead_90th_date: "2024-12-31",
    });
    insert("src_opioid_payments", {
      snapshot_id: 6,
      row_no: i,
      state: "MN",
      settlement: "distributors",
      round_label: "Payment 1 (April 2022)",
      round_date: "2022-04",
      government_id: id,
      recipient_kind: "municipal",
      match_status: "matched",
      amount_cents: 1_234_567 + i,
      amount_kind: "computed_from_notice",
    });
  }
  return { db };
}

async function drawAll(seed = SEED): Promise<NumbersSampleRow[]> {
  const { db } = await seeded();
  const sample: NumbersSampleRow[] = [];
  for (const d of NUMBER_DATASETS) {
    const check = NUMBER_CHECKS[d.id]!;
    const statement = db.prepare(numbersDrawSql(check, seed));
    const input = check.frameInput?.(FILES);
    const { results } = await (input === undefined ? statement : statement.bind(input)).all<
      Record<string, unknown>
    >();
    const drawn = numbersDrawRows(check, seed, results);
    const ids = [...new Set(drawn.map((x) => x.government_id))];
    const shown = await shownNumbers(db, d, ids, FILES);
    sample.push(...numbersSample(d.id, drawn, shown, sample.length + 1));
  }
  return sample;
}

describe("the draw", () => {
  it("draws every kind from the real tables, in the seed's order, and finds each value on the card", async () => {
    const sample = await drawAll();
    for (const d of NUMBER_DATASETS)
      for (const s of NUMBER_CHECKS[d.id]!.strata) {
        // One state's rows are seeded; state-files.test.ts and pensions.test.ts draw every state's.
        if (d.id === "pensions" && s.id !== "CT") continue;
        if (["opioid", "property_tax"].includes(d.id) && s.id !== "MN") continue;
        // Fixed lists of real governments; none is seeded.
        if (["merged city and county", "own election board", "read one by one"].includes(s.id))
          continue;
        expect(
          sample.some((r) => r.dataset === d.id && r.stratum === s.id),
          `${d.id}: ${s.id}`,
        ).toBe(true);
      }
    expect(sample.map((r) => r.n)).toEqual(sample.map((_, i) => i + 1));
    const byValue = (v: string) => sample.find((r) => r.value === v)!;
    expect(byValue("Fiscal year end").shown).toBe("Dec 31, 2023");
    expect(byValue("Estimated items").shown).toMatch(/^[12] of 30$/);
    expect(byValue("Debt at year end").shown).toBe("None listed");
  });

  it("repeats for the same seed and changes with another", async () => {
    const ids = async (seed: number) => (await drawAll(seed)).map((r) => r.government_id).join();
    expect(await ids(SEED)).toBe(await ids(SEED));
    expect(await ids(SEED)).not.toBe(await ids(SEED + 1));
  });

  it("refuses rows that are not in the seed's order", async () => {
    const { db } = await seeded();
    const check = NUMBER_CHECKS["jobs"]!;
    const { results } = await db
      .prepare(numbersDrawSql(check, SEED))
      .all<Record<string, unknown>>();
    expect(() => numbersDrawRows(check, SEED + 1, results)).toThrow(/not the seed's/);
    expect(() => numbersDrawSql(check, 0)).toThrow(/seed/);
  });

  it("stops when a drawn government has no card, instead of leaving it out", () => {
    const place = { id: "1", name: "X", gov_type: "county", state: "MN", county_name: null };
    const shown: Record<string, ShownNumber> = { "1": { place, card: null, rows: [] } };
    const drawn = [{ stratum: "any", government_id: "1", k: 1 }];
    expect(() => numbersSample("money", drawn, shown)).toThrow(/no card/);
    const card = { details: [], cautions: [] } as unknown as NumberCard;
    expect(() => numbersSample("money", drawn, { "1": { place, card, rows: [] } })).toThrow(
      /no "Total revenue"/,
    );
  });
});

describe("the questions", () => {
  it("never carry a value of ours", async () => {
    const sample = await drawAll();
    expect(questionLeaks(sample)).toEqual([]);
    for (const r of sample) expect(Object.keys(r.question)).not.toContain("shown");
    const [r] = sample.filter((x) => x.value === "Total revenue");
    const told = { ...r!, question: { ...r!.question, ask: `Total revenue (${r!.shown})` } };
    expect(questionLeaks([told])).toEqual([told.n]);
    const plain = r!.shown.replace(/[$,]/g, "");
    const inContext = { ...r!, question: { ...r!.question, context: { x: Number(plain) } } };
    expect(questionLeaks([inContext])).toEqual([r!.n]);
  });
});

describe("the comparison", () => {
  const row = (kind: NumbersSampleRow["kind"], shown: string, tolerance = 0) => ({
    n: 1,
    kind,
    shown,
    tolerance,
  });

  it("reads both sides in one form", () => {
    const same: [NumbersSampleRow["kind"], string, unknown][] = [
      ["number", "$1,308,150,000", 1308150000],
      ["number", "0.0172 mg/L", "0.0172"],
      ["number", "80", "80"],
      ["number", "None listed", "Missing"],
      ["number", "No result on file", "missing"],
      ["date", "Feb 29, 2024", "2024-02-29"],
      ["text", "Partly estimated", "partly estimated"],
      ["i_of_n", "14 of 93", "14 of 93"],
    ];
    for (const [k, shown, a] of same) expect(answerMatches(row(k, shown), a), shown).toBe(true);
    expect(answerMatches(row("number", "None listed"), 0)).toBe(false);
    expect(answerMatches(row("number", "0"), "missing")).toBe(false);
    expect(answerMatches(row("number", "$100", 0.5), 100.49)).toBe(true);
    expect(answerMatches(row("number", "$100", 0.5), 101)).toBe(false);
    expect(() => answerMatches(row("number", "about 5"), 5)).toThrow(/cannot compare/);
  });

  it("changes an answer by the smallest step, and each change fails", async () => {
    expect(alteredAnswer(row("number", "0.0172 mg/L"))).toBe(0.0173);
    expect(alteredAnswer(row("number", "$100", 0.5))).toBe(101);
    expect(alteredAnswer(row("date", "Dec 31, 2023"))).toBe("2024-01-01");
    expect(alteredAnswer(row("i_of_n", "14 of 93"))).toBe("15 of 93");
    expect(alteredAnswersThatPass(await drawAll())).toEqual([]);
  });

  it("refuses to give a result when a changed answer would pass", async () => {
    const sample = await drawAll();
    // A tolerance as wide as the page's own step: one dollar off would still "match".
    const loose = sample.map((r, i) => (i ? r : { ...r, tolerance: 1 }));
    expect(alteredAnswersThatPass(loose)).toEqual([1]);
    expect(() => compareNumbers(loose, [])).toThrow(/cannot fail for 1/);
  });

  it("judges every row: right, wrong or unreadable, and refuses a gap or a double answer", async () => {
    const sample = await drawAll();
    const right = sample.map((r) => ({ n: r.n, answer: r.shown }));
    expect(new Set(compareNumbers(sample, right).map((r) => r.verdict))).toEqual(
      new Set(["correct"]),
    );
    const altered = sample.map((r) => ({ n: r.n, answer: alteredAnswer(r) }));
    expect(new Set(compareNumbers(sample, altered).map((r) => r.verdict))).toEqual(
      new Set(["wrong"]),
    );
    const one = [{ n: 1, answer: "unreadable" }, ...right.slice(1)];
    expect(compareNumbers(sample, one)[0]!.verdict).toBe("unreadable");
    expect(() => compareNumbers(sample, right.slice(1))).toThrow(/no answer for 1/);
    expect(() => compareNumbers(sample, [...right, right[0]!])).toThrow(/answered twice/);
  });
});
