import { describe, expect, it } from "vitest";
import {
  doubtful,
  governmentWords,
  investmentFacts,
  investmentYear,
  isJointPlan,
  isOtherBody,
  mergedYears,
  namedOwner,
  otherOwner,
  planKind,
  planListRow,
  reportedValue,
  surveyPlans,
  withoutEmptyLines,
  withoutPerson,
  type CensusPensionBundle,
  type InvestmentYear,
} from "../census-pensions.js";
import { NUMBER_DATASETS } from "../numbers.js";
// Every plan and figure below is made up, or a real name with made-up figures.

const row = (item: string, value: string, edit = "R", source = "S", id = "123") => [
  "2025",
  "ELM  CITY PLAN",
  id,
  "OH",
  "2",
  item,
  value,
  edit,
  source,
  "1",
];
const items = (...rows: string[][]) => surveyPlans(rows, 2025)[0]!.items;

describe("the survey's files", () => {
  it("groups a year's rows by plan and refuses another year's", () => {
    const [plan, ...more] = surveyPlans([row("RZ01", "5"), row("RZ10", "")], 2025);
    expect(more).toEqual([]);
    expect(plan).toMatchObject({
      plan_id: "000123",
      name: "ELM CITY PLAN",
      state: "OH",
      type: "2",
    });
    expect(plan!.items.get("RZ10")!.value).toBeNull();
    expect(() => surveyPlans([row("RZ01", "5")], 2024)).toThrow();
  });

  it("reads the plan lists by their fixed places", () => {
    expect(planListRow("162000123 36201001800100 ELM CITY PLAN")).toEqual(
      expect.objectContaining({ plan_id: "000123", unit_id: "36201001800100" }),
    );
  });
});

describe("what counts as reported", () => {
  it("leaves out Census's own estimates and unanswered lines", () => {
    expect(reportedValue(items(row("RX91", "7")), "RX91")).toBe(7);
    expect(reportedValue(items(row("RX91", "7", "R", "I")), "RX91")).toBeNull();
    for (const flag of ["A", "C", "G", "M", "W"])
      expect(reportedValue(items(row("RX91", "7", flag)), "RX91"), flag).toBeNull();
    expect(reportedValue(items(row("RX91", "7", "")), "RX91")).toBeNull();
    expect(reportedValue(items(row("RX91", "")), "RX91")).toBeNull();
  });

  it("counts a sum only when both parts are reported and make it up", () => {
    const sum = (part: string[], total = "30") =>
      reportedValue(items(row("RZ01", total, "R", "A"), row("RZ10", "10"), part), "RZ01");
    expect(sum(row("RZ90", "20"))).toBe(30);
    expect(sum(row("RZ90", "20", "M", "I"))).toBeNull();
    expect(sum(row("RZ90", "15"))).toBeNull();
  });

  it("takes a long-term line worked out from a reported total and cash (2017 and 2018)", () => {
    const long = (total: string[]) =>
      reportedValue(items(total, row("RZ10", "10"), row("RZ90", "20", "S", "A")), "RZ90");
    expect(long(row("RZ01", "30"))).toBe(20);
    expect(long(row("RZ01", "30", "M", "I"))).toBeNull();
    expect(long(row("RZ01", "30", "S", "A"))).toBeNull(); // two sums prove nothing
  });

  it("leaves out the person a plan's name says to write to", () => {
    expect(withoutPerson("ELM FIREFIGHTERS PENSION FUND  C/O THE TREASURER")).toBe(
      "ELM FIREFIGHTERS PENSION FUND",
    );
    expect(withoutPerson("ELM POLICE PENSION, ATTN: TREASURER")).toBe("ELM POLICE PENSION");
    expect(withoutPerson("ELM CO POLICE PENSION")).toBe("ELM CO POLICE PENSION");
  });

  it("takes a 0 without flags as unanswered", () => {
    expect(reportedValue(items(row("RX91", "0", "", "")), "RX91")).toBeNull();
  });

  it("keeps whole dollars, and takes an assumed return of 0 as unanswered", () => {
    const [plan] = surveyPlans([row("RZ01", "5058498.9999"), row("RP05", "0")], 2025);
    expect(investmentYear(plan!)).toEqual([2025, 5058499, null, null, null, null, null]);
  });

  it("leaves out a total that the plan's net position contradicts", () => {
    expect(doubtful(0, 39_173_845)).toBe(true); // Easton, Pennsylvania 2025
    expect(doubtful(17_000_000, 919_000_000)).toBe(true);
    expect(doubtful(900, 1_000)).toBe(false);
    expect(doubtful(1_290_695_232, 1_290_087)).toBe(false); // the net position is in thousands
    expect(doubtful(870, 870_000)).toBe(true); // the total is
    expect(doubtful(5, null)).toBe(false);
    expect(doubtful(0, 0)).toBe(false);
    const [plan] = surveyPlans([row("RZ01", "0"), row("RP01", "500"), row("RP08", "14")], 2025);
    expect(investmentYear(plan!)).toEqual([2025, null, null, null, 14, null, null, 1]);
  });

  it("takes a $0 beside another year's amount as a line left empty", () => {
    expect(withoutEmptyLines([year(2025, 0, { 2: 0, 4: 3 }), year(2024, 5)])).toEqual([
      [2025, null, null, null, 3, null, null, 1],
      year(2024, 5),
    ]);
    expect(withoutEmptyLines([year(2025, 0)])).toEqual([year(2025, 0)]);
  });

  it("reads one plan under two numbers as one", () => {
    expect(mergedYears([year(2022, 5)], [year(2025, 9)])).toEqual([year(2022, 5), year(2025, 9)]);
    expect(mergedYears([year(2022, 500)], [year(2022, 501)])).toEqual([year(2022, 500)]);
    expect(mergedYears([year(2022, null)], [year(2022, 9)])).toEqual([year(2022, 9)]);
    expect(mergedYears([year(2022, 500)], [year(2022, 900)])).toBeNull();
  });
});

describe("whose plan it is", () => {
  const list = new Map([
    ["ELM", "CITY OF ELM"],
    ["ELM GROVE", "CITY OF ELM GROVE"],
    ["OAK", ""],
  ]);

  const ELM = { name: "CITY OF ELM", gov_type: "municipal" };
  const ASH = { name: "CITY OF ASH", gov_type: "municipal" };

  it("sees a name of another kind of government", () => {
    expect(otherOwner("ELM COUNTY FIREFIGHTERS PENSION", ELM, list)).toBe("ELM COUNTY");
    expect(
      otherOwner("ELM CO POLICE", { name: "COUNTY OF ELM", gov_type: "county" }, list),
    ).toBeNull();
    const merged = { name: "COUNTY OF MACON-BIBB", gov_type: "municipal" };
    expect(otherOwner("MACON-BIBB COUNTY PENSION PLAN", merged, list)).toBeNull();
    const kalb = { name: "CITY OF DE KALB", gov_type: "municipal" };
    expect(otherOwner("DEKALB POLICE PENSION", kalb, new Map([["DEKALB", ""]]))).toBeNull();
    const near = new Map([["TROUT LAKE", "TOWNSHIP OF TROUT LAKE"]]);
    expect(otherOwner("TROUT LAKE FIRE RELIEF", ASH, list, near)).toBe("TOWNSHIP OF TROUT LAKE");
  });

  it("goes by what was read by hand where no word says it", () => {
    expect(planKind("223041", "UPPER PERK POLICE DEPARTMENT", "BOROUGH OF PENNSBURG")).toBe(
      "joint",
    );
    expect(planKind("241563", "NEWTOWN SELECTMEN & BOARD OF ED", "TOWN OF NEWTOWN")).toBe("own");
    expect(planKind("000001", "ELM GAS WORKS", "CITY OF ELM")).toBe("body");
  });

  it("sees when the plan's name is another government's", () => {
    expect(governmentWords("CITY OF ELM GROVE")).toBe("ELM GROVE");
    expect(otherOwner("ELM GROVE FIRE PENSION", ELM, list)).toBeNull();
    expect(otherOwner("ELM GROVE FIRE PENSION", ASH, list)).toBe("CITY OF ELM GROVE");
    expect(otherOwner("MUNICIPAL PENSION", ASH, list)).toBeNull();
  });

  it("takes a name without an id only when one government fits", () => {
    expect(namedOwner("ELM GROVE FIRE PENSION", list)).toBe("CITY OF ELM GROVE");
    expect(namedOwner("OAK FIRE PENSION", list)).toBeNull();
    expect(namedOwner("PLEASANT MANOR PLAN", list)).toBeNull();
  });

  it("keeps plans of separate bodies and of several governments apart", () => {
    expect(isOtherBody("ELM WATER WORKS PLAN", "CITY OF ELM")).toBe(true);
    expect(isOtherBody("ELM PUBLIC SCH EMP (NON-CERT) PENSION", "TOWN OF ELM")).toBe(true);
    expect(isOtherBody("ELM POLICE PENSION", "CITY OF ELM")).toBe(false);
    expect(isJointPlan("SOUTHERN ELM POLICE COMM NONUNIF PENSION", "BOROUGH OF ASH")).toBe(true);
    // The town's own name does not decide.
    expect(isOtherBody("LA GRANGE PARK POLICE PENSION", "VILLAGE OF LAGRANGE PARK")).toBe(false);
    expect(isOtherBody("ELM EMPL (NOT TEACHERS) PENSION", "TOWN OF ELM")).toBe(false);
    expect(isJointPlan("ELM AREA REGIONAL POLICE PENSION", "BOROUGH OF ELM")).toBe(true);
    expect(isJointPlan("ELM REGIONAL HOSPITAL PLAN", "COUNTY OF ELM")).toBe(false);
    expect(isJointPlan("SPRING VALLEY POLICE PENSION", "CITY OF SPRING VALLEY")).toBe(false);
  });
});

const year = (y: number, total: number | null, rest: Partial<Record<number, number>> = {}) =>
  [
    y,
    total,
    rest[2] ?? null,
    rest[3] ?? null,
    rest[4] ?? null,
    rest[5] ?? null,
    rest[6] ?? null,
  ] as InvestmentYear;
const file = (governments: CensusPensionBundle["governments"]): CensusPensionBundle => ({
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
  governments,
});
const dataset = NUMBER_DATASETS.find((d) => d.id === "pension_investments")!;
const read = (g: CensusPensionBundle["governments"][string]) =>
  dataset.read(
    [],
    { id: "1", name: "Elm", gov_type: "municipal", state: "OH" },
    { census_pensions: file({ "1": g }) },
  );
const value = (card: NonNullable<ReturnType<typeof read>["card"]>, label: string) =>
  card.details.find((d) => d.label === label)?.value;

describe("the card", () => {
  it("shows the total, its parts and rates, and names what is not reported", () => {
    const { card, section } = read({
      plans: [
        {
          name: "ELM PLAN",
          other: 0,
          years: [year(2025, 1_000_000, { 2: 100_000, 3: 900_000, 4: 7.5 })],
        },
      ],
    });
    expect(card!.headline).toBe("$1.0 million in pension investments");
    expect(card!.period).toBe("Census survey of 2025");
    expect(value(card!, "Cash and short-term")).toMatch(/^\$100,000 \(10/);
    expect(value(card!, "Return for the year")).toBe("7.5%");
    expect(value(card!, "Investment costs")).toBe("Not reported");
    expect(card!.cautions.join(" ")).toContain(
      "Of the 6 figures for this government's plans, 2 are not reported",
    );
    expect(section.status).toBe("data");
  });

  it("prefers the year that covers the most plans, and says so", () => {
    const { card } = read({
      plans: [
        { name: "ELM POLICE", other: 0, years: [year(2025, 500), year(2022, 400_000)] },
        { name: "ELM FIRE", other: 0, years: [year(2022, 600_000)] },
      ],
    });
    expect(card!.period).toBe("Census survey of 2022");
    expect(value(card!, "Total of the plans below")).toBe("$1,000,000");
    expect(value(card!, "2025")).toBe("$500 (1 of 2 plans)");
    expect(card!.cautions.join(" ")).toContain("The newest survey is of 2025.");
  });

  it("says how many plans gave a total when some did not", () => {
    const { card } = read({
      plans: [
        { name: "ELM POLICE", other: 0, years: [year(2022, 400_000)] },
        { name: "ELM FIRE", other: 0, years: [year(2022, null)] },
      ],
    });
    expect(card!.headline).toBe("$400,000 in 1 of 2 pension plans");
    expect(card!.cautions.join(" ")).toContain("1 plan here gave no total for 2022");
  });

  it("never adds a hospital's plan to the town's total", () => {
    const hospital = {
      name: "ELM HOSPITAL PLAN",
      other: 1 as const,
      years: [year(2025, 9_000_000)],
    };
    const both = read({
      plans: [{ name: "ELM PLAN", other: 0, years: [year(2025, 50_000)] }, hospital],
    });
    expect(both.card!.headline).toBe("$50,000 in pension investments");
    expect(both.card!.details.map((d) => d.label)).toContain("Not in the total: ELM HOSPITAL PLAN");
    expect(read({ plans: [hospital] }).card!.headline).toBe(
      "$9.0 million in the pension plan of a separate body",
    );
  });

  it("notes odd rates, $0, tiny totals and a total that jumps", () => {
    const notes = (...years: InvestmentYear[]) =>
      read({ plans: [{ name: "ELM PLAN", other: 0, years }] }).card!.cautions.join(" ");
    expect(notes(year(2025, 90_000, { 6: 675 }))).toContain("looks unusual");
    expect(notes(year(2025, 90_000, { 6: 0.07 }))).toContain("looks unusual");
    expect(notes(year(2025, 90_000, { 4: 13, 6: 7 }))).not.toContain("looks unusual");
    expect(notes(year(2025, 0))).toContain("A total of $0");
    expect(notes(year(2025, 870))).toContain("in thousands");
    expect(notes(year(2025, 90_000), year(2024, 900_000))).toContain("very different");
  });

  it("says what it left out, counted once or could not count", () => {
    const { card } = read({
      plans: [
        { name: "ELM POLICE", other: 0, years: [year(2022, 400_000)] },
        { name: "ELM FIRE", other: 0, years: [year(2022, 400_000)] },
        { name: "ELM STAFF", other: 0, years: [[2022, null, null, null, 9, 5, 7, 1]] },
        { name: "ELM NEW PLAN", other: 0, years: [year(2025, null)] },
      ],
    });
    const notes = card!.cautions.join(" ");
    expect(card!.headline).toBe("$400,000 in 2 of 3 pension plans");
    expect(notes).toContain("We left out one total");
    expect(notes).toContain("so we count it once");
    expect(notes).toContain("1 plan here is in the survey only after 2022");
    expect(notes).not.toContain("gave no total");
    expect(value(card!, "Total investments")).toBe("$400,000");
    expect(card!.details.filter((d) => d.value === "Left out, see the notes")).toHaveLength(3);
  });

  it("does not say a government without a match has no pension", () => {
    const { card, section } = dataset.read(
      [],
      { id: "2", name: "Oak", gov_type: "municipal", state: "OH" },
      { census_pensions: file({}) },
    );
    expect(card).toBeNull();
    expect(section.checked).toMatch(/^Not matched\./);
  });

  it("uses every year from the last full count, else older ones", () => {
    const facts = investmentFacts(
      file({ "1": { plans: [{ name: "P", other: 0, years: [year(2022, null), year(2017, 5)] }] } }),
      "1",
    );
    expect(facts!.now).toMatchObject({ year: 2017, total: 5 });
  });
});
