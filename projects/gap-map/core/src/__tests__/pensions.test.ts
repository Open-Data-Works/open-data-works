import { describe, expect, it } from "vitest";
import {
  NUMBER_CHECKS,
  alteredAnswersThatPass,
  numbersDrawRows,
  numbersDrawSql,
  numbersSample,
  questionLeaks,
  shownNumbers,
} from "../numbers-check.js";
import { COUNTY_PENSION_LINE, NO_PENSION_LINE, NUMBER_DATASETS } from "../numbers.js";
import {
  PENSION_STATES,
  isPensionHeader,
  parseCaPensions,
  parseCtPensions,
  parsePaPensions,
  pensionEntries,
  pensionFacts,
  pensionNearMisses,
  pensionRowPlace,
  pensionYear,
  type PensionBundle,
  type PensionPlan,
} from "../pensions.js";
import { StateFileMatcher } from "../state-file-match.js";
import { stateFileTable } from "../state-file-rows.js";
import { migratedD1 } from "./sqlite-d1.js";

const MAIN = "Governmental funds (most tax-paid services)";
// Every place and figure below is made up, or a real name with made-up figures.

describe("each state's pension file", () => {
  it("Pennsylvania: governments only, every plan whatever its size", () => {
    const head = [
      "County",
      "Municipality",
      "Plan Type",
      "Active Members",
      "Accrued Liabilty",
      "Assets",
    ];
    const rows = parsePaPensions(
      [
        head,
        ["ADA", "ELM TWP", "N", 1, 1000, 900],
        ["ADA", "ELM TWP", "P2", 12, 5000, 6000],
        [null, null, null, null, null, null],
        ["ADA", "ELM TWP", "P2", 12, 5000, 6000],
        ["ADA", "Elm Regional Police Department", "P", 5, 1, 1],
        ["ADA", "Oak Borough", "p", 5, 1, 1],
      ],
      2023,
    );
    expect(rows.map((r) => [r.kind, r.name, r.county, r.plan, r.promised, r.set_aside])).toEqual([
      ["TOWNSHIP", "ELM", "Adams", "Other employees", 1000, 900],
      ["TOWNSHIP", "ELM", "Adams", "Police, plan 2", 5000, 6000],
      ["BOROUGH", "OAK", "Adams", "Police", 1, 1],
    ]);
    expect(() => parsePaPensions([head, ["ZZZ", "ELM TWP", "N", 1, 1, 1]], 2023)).toThrow(/ZZZ/);
  });

  it("California: liability minus asset by fund, a fund with neither left out", () => {
    const rows = parseCaPensions([
      {
        kind: "MUNICIPAL",
        rows: [
          [
            "entity_name",
            "fiscal_year",
            "governmental_funds_net_pension",
            "governmental_funds_net_pension_1",
            "enterprise_funds_net_pension",
            "enterprise_funds_net_pension_1",
            "intenal_service_funds_net",
            "intenal_service_funds_net_1",
          ],
          ["Elm", "2025", "100", "1000", "50", "", "", ""],
        ],
      },
    ]);
    expect(rows.map((r) => [r.plan, r.short])).toEqual([
      [MAIN, 900],
      ["Utility and other enterprise funds", -50],
    ]);
  });

  it("California: a fund that had an amount and is now blank leaves the year without a total", () => {
    const head = [
      "entity_name",
      "fiscal_year",
      "governmental_funds_net_pension",
      "governmental_funds_net_pension_1",
      "enterprise_funds_net_pension",
      "enterprise_funds_net_pension_1",
      "intenal_service_funds_net",
      "intenal_service_funds_net_1",
    ];
    const rows = parseCaPensions([
      {
        kind: "MUNICIPAL",
        rows: [
          head,
          ["Elm", "2025", "", "", "", "30", "", "0"],
          ["Elm", "2024", "", "", "", "30", "", "0"],
          ["Elm", "2023", "", "44", "", "31", "", ""],
          ["Oak", "2025", "", "", "", "30", "", ""],
          ["Oak", "2024", "", "0", "", "31", "", ""],
        ],
      },
    ]);
    const short = (name: string) =>
      rows.filter((r) => r.name === name && r.year === 2025).map((r) => r.short);
    expect(short("Elm")).toEqual([null, 30, 0]);
    expect(short("Oak")).toEqual([30]);
    // Blank first and filled later is missing too, for the funds every city has.
    const early = parseCaPensions([
      {
        kind: "MUNICIPAL",
        rows: [
          head,
          ["Fir", "2022", "", "80", "", "17", "", ""],
          ["Fir", "2021", "", "", "", "17", "", ""],
        ],
      },
    ]);
    expect(early.filter((r) => r.year === 2021).map((r) => r.short)).toEqual([null, 17]);
  });

  it("Connecticut: a plan paid as it goes has nothing set aside", () => {
    const rows = parseCtPensions([
      [
        "year",
        "entity_name",
        "c_2_plan_name",
        "j_6_total_pension_liability",
        "j_8_plan_fiduciary_net",
        "j_10_net_pension_liability",
      ],
      ["2023", "ELM (CITY)", "Fire Plan", "2000", "", "2000"],
      ["2023", "ELM", "Town Plan", "2000", "", ""],
    ]);
    expect(rows.map((r) => [r.kind, r.name, r.set_aside])).toEqual([
      ["CITY", "ELM", 0],
      ["TOWN", "ELM", null],
    ]);
  });

  it("gives no total when a plan's amount is missing", () => {
    const y = pensionYear([
      2023,
      [
        ["A", 100, 50, null],
        ["B", 100, null, null],
      ],
    ]);
    expect(y).toBeNull();
    expect(pensionYear([2023, [["A", 0, 0, null]]])).toMatchObject({ short: 0, share: null });
  });

  it("groups plans by year, newest first", () => {
    const m = new StateFileMatcher(
      [
        {
          id: "100001",
          name: "TOWN OF ELM",
          gov_type: "township",
          fips_state: "09",
          fips_county: "001",
          fips_place: "00001",
          county_name: "X",
        },
      ],
      new Set(),
    );
    const row = (year: number, plan: string) => ({
      state: "CT",
      kind: "TOWN" as const,
      name: "Elm",
      county: null,
      year,
      plan,
      promised: 2,
      set_aside: 1,
      short: null,
    });
    const { governments } = pensionEntries(
      "CT",
      [row(2022, "A"), row(2023, "A"), row(2023, "B")],
      m,
    );
    expect(Object.values(governments)[0]).toEqual([
      "CT",
      [
        2023,
        [
          ["A", 2, 1, null],
          ["B", 2, 1, null],
        ],
      ],
      [2022, [["A", 2, 1, null]]],
    ]);
  });

  it("Pennsylvania: reads the four governments the file misspells in some years", () => {
    const at = (County: string, Municipality: string) => {
      const p = pensionRowPlace("PA", (c) => ({ County, Municipality })[c] ?? "");
      return p && `${p.kind} ${p.name}`;
    };
    expect(at("WES", "Latrobe City")).toBe("BOROUGH CITY OF LATROBE");
    expect(at("WES", "Latrobe")).toBe("BOROUGH CITY OF LATROBE");
    expect(at("COL", "Bloomsburg Town Borough")).toBe(at("COL", "BLOOMSBURG TOWN"));
    expect(at("CEN", "Harris Township Township")).toBe(at("CEN", "HARRIS TOWNSHIP"));
    expect(at("LEH", "Lower Macungie")).toBe("TOWNSHIP LOWER MACUNGIE");
    expect(at("WES", "Latrobe Municipal Authority")).toBeNull();
  });

  it("Pennsylvania: numbers plans that share a letter in one year", () => {
    const head = ["County", "Municipality", "Plan Type", "Accrued Liabilty", "Assets", "UAL $"];
    const row = (name: string, promised: number, aside: number, gap: number) => [
      "ADA",
      name,
      "N",
      promised,
      aside,
      gap,
    ];
    const rows = [row("ELM TWP", 5, 4, 1), row("OAK TWP", 5, 4, 1), row("ELM TWP", 7, 7, 0)];
    expect(parsePaPensions([head, ...rows], 2023).map((r) => r.plan)).toEqual([
      "Other employees, plan 1",
      "Other employees",
      "Other employees, plan 2",
    ]);
    expect(() => parsePaPensions([head, row("ELM TWP", 5, 4, 9)], 2023)).toThrow(/ELM.*add up/);
  });

  it("California: reads a blank with the other file of the same kind", () => {
    const head = [
      "entity_name",
      "fiscal_year",
      "governmental_funds_net_pension",
      "governmental_funds_net_pension_1",
      "enterprise_funds_net_pension",
      "enterprise_funds_net_pension_1",
      "intenal_service_funds_net",
      "intenal_service_funds_net_1",
    ];
    const newer = [
      head,
      ["Elm", "2021", "", "900", "", "30", "", ""],
      ["Kings", "2022", "", "900", "", "", "", "12"],
      ["Kings", "2021", "", "900", "", "", "", ""],
      ["Oak", "2021", "", "900", "", "", "", ""],
      ["Fir", "2023", "", "900", "", "", "", "12"],
      ["Fir", "2022", "", "900", "", "", "", ""],
      ["Fir", "2021", "", "900", "", "", "", "0"],
      ["Yew", "2023", "", "900", "", "", "", ""],
      ["Yew", "2022", "", "900", "", "", "", "11"],
      ["Ash", "2022", "", "900", "", "", "", "0"],
      ["Ash", "2021", "", "900", "", "", "", ""],
    ];
    const older = [
      head,
      ["Elm", "2020", "", "", "", "30", "", ""],
      ["Kings", "2020", "", "900", "", "", "", "11"],
      ["Oak", "2020", "", "900", "", "", "", "11"],
      ["Fir", "2020", "", "900", "", "", "", "11"],
      ["Ash", "2020", "", "900", "", "", "", "11"],
    ];
    const short = (kind: "MUNICIPAL" | "COUNTY", name: string, year: number) =>
      parseCaPensions([
        { kind: "MUNICIPAL", rows: newer },
        { kind, rows: older },
      ])
        .filter((r) => r.name === name && r.year === year)
        .map((r) => r.short);
    // The main fund has an amount only in the newer file: 2020 is not complete.
    expect(short("MUNICIPAL", "Elm", 2020)).toEqual([null, 30]);
    // An amount before and after the blank: missing. Only before it, or $0 after it: a closed fund.
    expect(short("MUNICIPAL", "Kings", 2021)).toEqual([900, null]);
    expect(short("MUNICIPAL", "Oak", 2021)).toEqual([900]);
    expect(short("MUNICIPAL", "Ash", 2021)).toEqual([900]);
    // Only the amounts next to the blank count: $0 before it is a fund not in use yet.
    expect(short("MUNICIPAL", "Fir", 2022)).toEqual([900]);
    // Blank after an amount in the same file, with nothing later: missing.
    expect(short("MUNICIPAL", "Yew", 2023)).toEqual([900, null]);
    // Another kind of government with the same name says nothing about it.
    expect(short("COUNTY", "Kings", 2021)).toEqual([900]);
    expect(short("COUNTY", "Elm", 2020)).toEqual([30]);
    expect(() => parseCaPensions([{ kind: "COUNTY", rows: [head] }])).toThrow(/COUNTY.*no rows/);
  });

  it("California: a county and a city of one name are two places", () => {
    const head = [
      "entity_name",
      "fiscal_year",
      "governmental_funds_net_pension",
      "governmental_funds_net_pension_1",
      "enterprise_funds_net_pension",
      "enterprise_funds_net_pension_1",
      "intenal_service_funds_net",
      "intenal_service_funds_net_1",
    ];
    const elm = [head, ["Elm", "2020", "", "1,000", "", "", "", ""]];
    const rows = parseCaPensions([
      { kind: "MUNICIPAL", rows: elm },
      { kind: "COUNTY", rows: elm },
    ]);
    expect(rows.map((r) => [r.kind, r.name, r.short])).toEqual([
      ["MUNICIPAL", "Elm", 1000],
      ["COUNTY", "Elm", 1000],
    ]);
    const gov = { fips_state: "06", fips_county: "001", county_name: "ELM" };
    const matcher = new StateFileMatcher(
      [
        { ...gov, id: "1", name: "COUNTY OF ELM", gov_type: "county", fips_place: "99001" },
        { ...gov, id: "2", name: "CITY OF ELM", gov_type: "municipal", fips_place: "00001" },
      ],
      new Set(),
    );
    expect(Object.keys(pensionEntries("CA", rows, matcher).governments).sort()).toEqual(["1", "2"]);
    const get = () => "Elm";
    expect(pensionRowPlace("CA", get, "COUNTY")?.kind).toBe("COUNTY");
    expect(pensionRowPlace("CA", get)?.kind).toBe("MUNICIPAL");
  });

  it("Pennsylvania: names what a left-out spelling could be, and is quiet about known bodies", () => {
    const near = (Municipality: string) =>
      pensionNearMisses("PA", (c) => ({ County: "ADA", Municipality })[c] ?? "").map(
        (p) => `${p.kind} ${p.name} ${p.county}`,
      );
    expect(near("Elm Boro.")).toContain("BOROUGH ELM Adams");
    expect(near("Elm")).toContain("TOWNSHIP ELM Adams");
    expect(near("Elm Water Authority")).toEqual([]);
    expect(pensionNearMisses("CA", () => "Elm")).toEqual([]);
  });

  it("finds each file's header, and keeps every row of a sheet without one", () => {
    expect(isPensionHeader(["County", "Municipality"])).toBe(true);
    expect(isPensionHeader(["year", "entity_name"])).toBe(true);
    expect(isPensionHeader(["Elm Borough"])).toBe(false);
    expect(() => stateFileTable([["Elm Borough"]], isPensionHeader)).toThrow(/no header/);
    expect(stateFileTable([["Elm Borough"], [], ["Oak Borough"]], null)).toEqual({
      notes: [],
      columns: ["column 1"],
      rows: [
        { row: 1, cells: ["Elm Borough"] },
        { row: 3, cells: ["Oak Borough"] },
      ],
    });
  });
});

// ── The card ──────────────────────────────────────────────────────────────────────────────────

const file = [
  {
    filename: "f",
    source_url: "https://example.gov/f",
    fetched_at: "2026-12-24T01:00:00Z",
    sha256: "0",
  },
];
const pensionBundle: PensionBundle = {
  source: "state_pensions",
  files: { PA: file, CA: file },
  latest: { PA: 2023, CA: 2025 },
  governments: {
    nil: ["PA", [2023, [["Police", 0, 0, null]]]],
    old: ["PA", [2019, [["Police", 100, 40, null]]]],
    gone: ["CA", [2025, [[MAIN, null, null, null]]], [2024, [[MAIN, null, null, 7]]]],
    one: ["PA", [2023, [["Police", 1_000_000, 999_900, null]]]],
    two: [
      "PA",
      [
        2023,
        [
          ["Police", 100, 150, null],
          ["Other employees", 300, 50, null],
        ],
      ],
      [2021, [["Police", 90, 45, null]]],
    ],
    idle: ["PA", [2023, [["Police", 0, 370, null]]]],
    zero: [
      "PA",
      [
        2023,
        [
          ["Police", 100, 50, null],
          ["Other employees", 0, 0, null],
        ],
      ],
    ],
    own: ["PA", [2023, [["Other employees", 700, 700, null]]]],
    part: ["PA", [2023, [["Police", 100, null, null]]]],
    ca: [
      "CA",
      [
        2025,
        [
          [MAIN, null, null, 900],
          ["Internal service funds", null, null, -100],
        ],
      ],
    ],
    over: ["CA", [2025, [[MAIN, null, null, -5]]]],
    even: ["CA", [2025, [[MAIN, null, null, 0]]]],
  },
};
const dataset = NUMBER_DATASETS.find((d) => d.id === "pensions")!;
const card = (id: string, state: string) =>
  dataset.read(
    [],
    { id, name: "City of Elm", gov_type: "municipal", state },
    { pensions: pensionBundle },
  );
const details = (r: ReturnType<typeof card>) =>
  r.card!.details.map((d) => (d.heading ? `# ${d.label}` : `${d.label}: ${d.value}`));

describe("pension card", () => {
  it("holds what every publisher says about reuse, and when that page was opened", () => {
    for (const [code, { terms }] of Object.entries(PENSION_STATES)) {
      expect(terms.page, code).toMatch(/^https:/);
      expect(terms.opened, code).toMatch(/^20\d\d-\d\d-\d\d$/);
      expect(terms.says.length, code).toBeGreaterThan(20);
    }
  });

  it("leads with the total and lists each plan as published, one or many", () => {
    const r = card("two", "PA");
    expect(r.card!.headline).toBe("$200 set aside for $400 in promised pensions");
    expect(details(r)).toEqual([
      "Promised: $400",
      "Set aside: $200",
      "Share set aside: 50.0%",
      "Difference: $200 more promised",
      "# Each plan, as the state lists it",
      "Police: $150 of $100 (150.0%)",
      "Other employees: $50 of $300 (16.7%)",
      "# Earlier years",
      "2021: $45 of $90 (50.0%)",
    ]);
    expect(details(card("one", "PA"))).toContain("Share set aside: just under 100%");
  });

  it("California has only the difference, either way round", () => {
    const r = card("ca", "CA");
    expect(r.card!.headline).toBe("$800 more in pensions promised than set aside");
    expect(details(r)).toContain("Internal service funds: $100 more set aside");
    const over = card("over", "CA").card!;
    expect(over.headline).toBe("$5 more set aside than promised in pensions");
    expect(over.cautions.join(" ")).not.toContain("go unpaid");
    expect(card("even", "CA").card!.headline).toMatch(/^\$0 difference/);
  });

  it("says when the newest report is missing or not complete, and shows the last complete one", () => {
    const old = card("old", "PA").card!;
    expect(old.period).toBe("State report of 2019");
    expect(old.cautions[0]).toBe("The state's file has no complete 2023 figures for this place.");
    const gone = card("gone", "CA").card!;
    expect(gone.headline).toBe("$7 more in pensions promised than set aside");
    expect(gone.cautions[0]).toContain("no complete 2025 figures");
    expect(card("two", "PA").card!.cautions.join()).not.toContain("complete");
    for (const [id, state] of [
      ["even", "CA"],
      ["nil", "PA"],
    ] as const)
      expect(card(id, state).card!.cautions[0]).toContain("no amount was reported");
  });

  it("shows no card for a part of a total, and never says there is no pension", () => {
    expect(card("part", "PA")).toMatchObject({ card: null });
    expect(card("part", "PA").section.checked).toContain("not every amount");
    expect(card("nobody", "PA").section.checked).toBe(NO_PENSION_LINE);
    expect(card("one", "OH").section.checked).toBe("We hold no pension file for Ohio.");
  });

  it("says when the years may not cover the same plans", () => {
    const said = (id: string, state: string) => card(id, state).card!.cautions.join(" ");
    expect(said("two", "PA")).toContain("not the same every year (2023: 2, 2021: 1)");
    expect(said("one", "PA")).not.toContain("number of plans");
    expect(said("ca", "CA")).not.toContain("number of plans");
  });

  it("explains two equal amounts, and does not call them a gap", () => {
    const said = card("own", "PA").card!.cautions.join(" ");
    expect(said).toContain("an account of their own");
    expect(said).not.toContain("A gap does not");
    expect(card("two", "PA").card!.cautions.join(" ")).not.toContain("account of their own");
  });

  it("does not leave $0 promised without a word", () => {
    const idle = card("idle", "PA").card!;
    expect(idle.headline).toBe("$370 set aside for $0 in promised pensions");
    expect(idle.cautions[0]).toContain("may have no members now");
    expect(card("two", "PA").card!.cautions.join(" ")).not.toContain("no members now");
  });

  it("says $0 of $0 is what the file holds, and that it may be no amount", () => {
    const r = card("zero", "PA");
    expect(details(r)).toContain("Other employees: $0 in the state's file");
    expect(r.card!.cautions.join(" ")).toContain("the total may leave something out");
  });

  it("tells a county that the file has no county in it", () => {
    const county = { id: "x", name: "Elm County", gov_type: "county", state: "PA" };
    const r = dataset.read([], county, { pensions: pensionBundle });
    expect(r.section.checked).toBe(COUNTY_PENSION_LINE);
  });

  it("sends a California county to the state's county file, a city to the city one", () => {
    const place = { id: "ca", name: "Elm", state: "CA" };
    const url = (gov_type: string) =>
      dataset.read([], { ...place, gov_type }, { pensions: pensionBundle }).card!.source.url;
    expect(url("county")).toBe(PENSION_STATES.CA.county_page_url);
    expect(url("municipal")).toBe(PENSION_STATES.CA.page_url);
    // The years before 2021 are in other files, which the card names.
    const governments = {
      ca: ["CA", [2021, [[MAIN, null, null, 5]]], [2020, [[MAIN, null, null, 4]]]],
    } as PensionBundle["governments"];
    const said = (gov_type: string, bundle: PensionBundle) =>
      dataset
        .read([], { ...place, gov_type }, { pensions: bundle })
        .card!.cautions.filter((c) => c.includes("older file"))
        .map((c) => c.split(": ")[1]);
    const old = { ...pensionBundle, governments };
    expect(said("county", old)).toEqual([PENSION_STATES.CA.older.county_page_url]);
    expect(said("municipal", old)).toEqual([PENSION_STATES.CA.older.page_url]);
    expect(said("municipal", pensionBundle)).toEqual([]);
    // A year between the others that has no total is named, not skipped in silence.
    const gap = {
      ca: [
        "CA",
        [2021, [[MAIN, null, null, 5]]],
        [2020, [[MAIN, null, null, null]]],
        [2019, [[MAIN, null, null, 4]]],
        [2018, [[MAIN, null, null, null]]],
      ],
    } as PensionBundle["governments"];
    const cautions = dataset
      .read(
        [],
        { ...place, gov_type: "county" },
        { pensions: { ...pensionBundle, governments: gap } },
      )
      .card!.cautions.join(" ");
    expect(cautions).toContain("so they are not listed: 2020.");
    // No entry in a state that has a file for counties: not "does not cover counties".
    const none = dataset.read([], { ...place, id: "x", gov_type: "county" }, { pensions: old });
    expect(none.section.checked).toBe(NO_PENSION_LINE);
  });

  it("says a California figure can hold a plan the state runs, and others only listed plans", () => {
    const said = (id: string, state: string) => card(id, state).card!.cautions.join(" ");
    expect(said("ca", "CA")).toContain("such as CalPERS");
    expect(said("ca", "CA")).not.toContain("only the plans");
    expect(said("two", "PA")).toContain("only the plans the state lists");
  });

  it("notes a jump, a repeated year and different plans or funds", () => {
    type Entry = PensionBundle["governments"][string];
    const facts = (entry: Entry) =>
      pensionFacts({ ...pensionBundle, governments: { x: entry } }, "x")!;
    expect(
      facts([
        "PA",
        [2023, [["Police", 40, 90, null]]],
        [2021, [["Police", 400, 95, null]]],
        [2019, [["Police", 390, 95, null]]],
      ]),
    ).toMatchObject({ jumps: [2023], repeats: [], changed: null });
    expect(
      facts([
        "PA",
        [
          2023,
          [
            ["Other employees, plan 1", 9, 9, null],
            ["Other employees, plan 2", 9, 9, null],
          ],
        ],
        [
          2021,
          [
            ["Other employees", 9, 9, null],
            ["Police", 9, 9, null],
          ],
        ],
      ]).changed,
    ).toBe("kinds");
    const both: Entry[1] = [
      2025,
      [
        ["A", null, null, 5],
        ["B", null, null, 7],
      ],
    ];
    expect(facts(["CA", both, [2024, both[1]], [2023, [["A", null, null, 5]]]])).toMatchObject({
      changed: "funds",
      repeats: [[2025, 2024]],
      jumps: [],
    });
  });

  it("neither grades nor ranks", () => {
    const words = JSON.stringify([card("one", "PA"), card("two", "PA"), card("ca", "CA")]);
    expect(words).not.toMatch(
      /underfunded|unfunded|healthy|poor|worst|highest|lowest|average|failed/i,
    );
  });
});

describe("its blind check", () => {
  it("draws every kind, finds each value on the card, and cannot pass a changed answer", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite.exec("PRAGMA foreign_keys = OFF");
    const add = (id: string, state: string, type = "municipal") =>
      sqlite
        .prepare(
          `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, is_active, census_gid, updated_at)
           VALUES (?, 'ELM', ?, ?, 'X', 1, 1, ?, '2026-12-24')`,
        )
        .all(id, type, state, id);
    const plans: PensionBundle["governments"] = {};
    for (let i = 0; i < 120; i++) {
      const st = (["PA", "CT", "CA"] as const)[i % 3]!;
      const id = String(400_000 + i);
      add(id, st, st === "CA" && i % 2 ? "county" : "municipal");
      const one = (n: number): [string, number | null, number | null, number | null] =>
        st === "CA" ? [MAIN, null, null, 500 - 40 * n] : ["Plan", 9000 + n, 800 + n, null];
      plans[id] = [
        st,
        [2023, i % 2 ? [one(i)] : [one(i), one(i + 1)]],
        ...(st === "CA" ? [[2018, [one(i + 2)]] as [number, PensionPlan[]]] : []),
      ];
    }
    // No complete year, so no card and nothing to ask.
    add("500000", "PA");
    plans["500000"] = ["PA", [2023, [["Police", 100, null, null]]]];
    const files = {
      pensions: { ...pensionBundle, files: { PA: file, CA: file, CT: file }, governments: plans },
    };
    const check = NUMBER_CHECKS.pensions!;
    const { results } = await db
      .prepare(numbersDrawSql(check, 20261224))
      .bind(check.frameInput!(files))
      .all<Record<string, unknown>>();
    const drawn = numbersDrawRows(check, 20261224, results);
    const ids = drawn.map((x) => x.government_id);
    const sample = numbersSample("pensions", drawn, await shownNumbers(db, dataset, ids, files));
    expect([...new Set(sample.map((r) => r.stratum))].sort()).toEqual(
      check.strata.map((s) => s.id).sort(),
    );
    expect(ids).not.toContain("500000");
    expect(alteredAnswersThatPass(sample)).toEqual([]);
    expect(questionLeaks(sample)).toEqual([]);
    expect(sample.some((r) => r.shown.startsWith("-$"))).toBe(true);
  });
});
