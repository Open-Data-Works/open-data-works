import { describe, expect, it } from "vitest";
import {
  californiaFacts,
  californiaOwner,
  parseCaliforniaReturns,
  yearRuns,
  type CaliforniaFiles,
  type CaliforniaReturnsBundle,
  type CaliforniaYear,
} from "../california-returns.js";
import type { CensusPensionBundle } from "../census-pensions.js";
import { NUMBER_DATASETS } from "../numbers.js";
// Real plan names with made-up figures.

const MARIN = "Marin County Employees' Retirement Association";
const NEWER = [
  "entity_name",
  "fiscal_year",
  "_1_year_dollar_weighted_rate",
  "_3_year_dollar_weighted_rate",
  "_5_year_dollar_weighted_rate",
  "_1_year_time_weighted_rate",
  "_3_year_time_weighted_rate",
  "_5_year_time_weighted_rate",
  "annual_money_weight_rate_of_return_net_of_investment_expense_",
];
const OLDER = [...NEWER.slice(0, 2), ...NEWER.slice(2, 8).map((n) => `${n}_of_return`)];
const COSTS = ["entity_name", "fiscal_year", "entity_type", "line_description", "value"];
const files = (over: Partial<CaliforniaFiles> = {}): CaliforniaFiles => ({
  returns: [NEWER, [MARIN, "2024", "9", "", "6", "8", "4", "7", "0"]],
  older_returns: [OLDER, [MARIN, "20152016", "0", "NULL", "0", "1.5", "2", "3"]],
  additions: [
    COSTS,
    [MARIN, "2024", "County", "Investment Expense", "-500"],
    [MARIN, "2016", "County", "Investment Expense_Investments", "-400"],
    [MARIN, "2024", "County", "Securities Lending Expense", "-9"],
  ],
  deductions: [
    COSTS,
    [MARIN, "2024", "County", "Administrative Expenses", "70"],
    [MARIN, "2016", "County", "Administrative Expenses", "0"],
  ],
  ...over,
});

describe("the state's files", () => {
  it("puts returns and costs of one plan and year together, each kind in its place", () => {
    expect(parseCaliforniaReturns(files()).get(MARIN)!.years).toEqual([
      [2024, 8, 4, 7, 9, null, 6, 0, 500, 70],
      // In the older file a 0 is a blank; so is a cost of 0 in any year.
      [2016, 1.5, 2, 3, null, null, null, null, 400, null],
    ]);
  });

  it("marks a return for a year whose lines for investment income are all empty", () => {
    const income = (year: string, value: string) => [MARIN, year, "County", "Interest", value];
    const read = (...rows: string[][]) =>
      parseCaliforniaReturns(files({ additions: [COSTS, ...rows] })).get(MARIN)!.no_income;
    expect(read(income("2024", "0"))).toEqual([2024]);
    expect(read(income("2024", "0"), [MARIN, "2024", "County", "Dividends", "-5"])).toEqual([]);
    // No such lines at all say nothing.
    expect(read([MARIN, "2024", "County", "Investment Expense", "-5"])).toEqual([]);
  });

  it("does not take an amount with the wrong sign for a cost", () => {
    const additions = [COSTS, [MARIN, "2024", "County", "Investment Expense", "500"]];
    expect(parseCaliforniaReturns(files({ additions })).get(MARIN)!.years[0]![8]).toBeNull();
  });

  it("stops at a new city plan, a year twice, a cost twice, or a year it cannot read", () => {
    const row = ["City of Elm Plan", "2024", "City", "Investment Expense", "-5"];
    expect(() => parseCaliforniaReturns(files({ additions: [COSTS, row] }))).toThrow(/Elm/);
    const district = [...row.slice(0, 2), "Special District", ...row.slice(3)];
    expect(parseCaliforniaReturns(files({ additions: [COSTS, district] })).size).toBe(1);
    const [head, r] = files().returns as [string[], string[]];
    expect(() => parseCaliforniaReturns(files({ returns: [head, r, r] }))).toThrow(/twice/);
    const cost = [MARIN, "2024", "County", "Administrative Expenses", "70"];
    expect(() => parseCaliforniaReturns(files({ deductions: [COSTS, cost, cost] }))).toThrow(
      /twice/,
    );
    const bad = [OLDER, [MARIN, "20142016", "1", "", "", "", "", ""]];
    expect(() => parseCaliforniaReturns(files({ older_returns: bad }))).toThrow(/budget year/);
  });

  it("stops at a city's plan that only a file without the mark names", () => {
    const named = (name: string) =>
      files({ older_returns: [OLDER, [name, "20152016", "1", "", "", "", "", ""]] });
    expect(() => parseCaliforniaReturns(named("Marin County Retirement"))).toThrow(/is new/);
    expect(parseCaliforniaReturns(named("Elm Water Plan")).size).toBe(1);
  });

  it("knows whose a plan is by its full name only", () => {
    expect(californiaOwner(MARIN)).toEqual({ name: "COUNTY OF MARIN", body: false });
    expect(
      californiaOwner("City of Los Angeles Water and Power Employees' Retirement Plan"),
    ).toMatchObject({ body: true });
    expect(californiaOwner("Marin County Transit District 401 (a) Plan")).toBeNull();
    expect(californiaOwner("constructor")).toBeNull();
  });
});

const dataset = NUMBER_DATASETS.find((d) => d.id === "pension_investments")!;
const year = (y: number, over: Record<number, number> = {}): CaliforniaYear =>
  Array.from({ length: 10 }, (_, i) => (i ? (over[i] ?? null) : y)) as CaliforniaYear;
const provenance = [
  {
    filename: "f",
    source_url: "https://example.gov/f",
    fetched_at: "2026-12-25T01:00:00Z",
    sha256: "0",
  },
];
const bundle = (
  years: CaliforniaYear[],
  name = MARIN,
  other: 0 | 1 = 0,
): CaliforniaReturnsBundle => ({
  source: "state_pensions",
  files: provenance,
  latest: 2024,
  governments: { "1": { plans: [{ name, other, years }] } },
});
const census: CensusPensionBundle = {
  source: "census_aspp",
  files: provenance,
  latest: 2025,
  governments: {
    "1": {
      plans: [
        { name: "MARIN PLAN", other: 0, years: [[2025, 90_000, 9_000, 81_000, 11, 512, 6.7]] },
      ],
    },
  },
};
const place = { id: "1", name: "County of Marin", gov_type: "county", state: "CA" };
const read = (california_returns: CaliforniaReturnsBundle, withCensus = true) =>
  dataset.read([], place, {
    california_returns,
    ...{ census_pensions: withCensus ? census : { ...census, governments: {} } },
  });
const lines = (r: ReturnType<typeof read>) =>
  r.card!.details.map((d) => (d.heading ? `# ${d.label}` : `${d.label}: ${d.value}`));

describe("on the card", () => {
  const full = [
    year(2024, { 1: 8.71, 2: 1.4, 3: 7.3, 4: 11.1, 7: 9, 8: 1_188, 9: 387 }),
    year(2022, { 1: -9 }),
  ];
  it("stands under its own heading and leaves every figure of the survey as it was", () => {
    const alone = dataset.read([], place, { census_pensions: census });
    const both = read(bundle(full));
    expect(both.card).toMatchObject({
      headline: alone.card!.headline,
      period: alone.card!.period,
      source: alone.card!.source,
    });
    expect(lines(both).slice(0, alone.card!.details.length)).toEqual(lines(alone));
    expect(lines(both).slice(alone.card!.details.length)).toEqual([
      `# ${MARIN} (State Controller, budget year ending in 2024)`,
      "Return over 1 year: 8.71% time-weighted, 11.1% dollar-weighted, 9% money-weighted after investment costs",
      "Return over 3 years, a year: 1.4% time-weighted",
      "Return over 5 years, a year: 7.3% time-weighted",
      "Investment costs: $1,188",
      "Administration costs: $387",
      `# ${MARIN}: return over 1 year, earlier years`,
      "2023: Not reported",
      "2022: -9% time-weighted",
    ]);
    const said = both.card!.cautions.join(" ");
    expect(said).toContain("We show both and say which is which");
    expect(said).toContain(
      "By type of investment, such as stocks or bonds: not in the files we could read.",
    );
    expect(said).not.toContain("older file");
    expect(both.section.rows).toHaveLength(3);
  });

  it("heads a card of its own where the survey has nothing, but never with 0%", () => {
    const r = read(bundle(full), false);
    expect(r.card!.headline).toBe("8.71% time-weighted return on pension investments");
    expect(r.card!.period).toBe("Budget year ending in 2024");
    expect(r.card!.source.label).toBe("California State Controller");
    expect(r.card!.cautions[0]).toContain("do not show how much is invested");
    expect(read(bundle([year(2024, { 1: 0 })]), false).card).toBeNull();
    expect(read(bundle(full, MARIN, 1), false).card).toBeNull();
    expect(read(bundle([year(2024, { 9: 5 })]), false).card).toBeNull();
  });

  it("shows no plan without a figure in the last five years, and the newest year with a return", () => {
    expect(californiaFacts(bundle([year(2019, { 1: 5 })]), "1")).toBeNull();
    expect(californiaFacts(bundle([year(2020, { 1: 5 })]), "1")!.plans[0]!.now[0]).toBe(2020);
    const later = bundle([year(2024, { 9: 5 }), year(2023, { 1: 5 })]);
    expect(californiaFacts(later, "1")!.plans[0]!.now[0]).toBe(2023);
    expect(californiaFacts(later, "2")).toBeNull();
  });

  it("shows a return for a plan without investment income as filed, and says so", () => {
    const b = bundle([year(2024, { 1: 1 }), year(2023, { 1: 1 }), year(2022, { 1: 1 })]);
    const plan = b.governments["1"]!.plans[0]!;
    plan.no_income = [2024, 2023, 2022];
    const { card } = read(b, false);
    expect(card!.headline).toBe(
      "1% time-weighted return reported for a pension plan with no investment income",
    );
    expect(card!.cautions.join(" ")).toContain(
      "the county reported this return for a plan with no investment income in the state's files (2022 to 2024).",
    );
    expect(read(b).card!.cautions.join(" ")).toContain("with no investment income");
    // A plan that has investment income heads the card before it.
    b.governments["1"]!.plans.push({ name: "Elm", other: 0, years: [year(2024, { 1: 7 })] });
    expect(read(b, false).card!.headline).toBe("7% time-weighted return on pension investments");
  });

  it("notes 1-year returns that are far apart", () => {
    const said = (net: number) =>
      read(bundle([year(2024, { 4: -14.4, 7: net })])).card!.cautions.join(" ");
    expect(said(10.44)).toContain("the 1-year returns for 2024 are more than 5 points apart");
    expect(said(-10)).not.toContain("points apart");
  });

  it("writes years as runs", () => {
    expect(yearRuns([2024, 2022, 2021, 2020, 2016, 2015])).toBe("2024, 2020 to 2022, 2016, 2015");
  });

  it("notes an odd return, a 0% and years from the older file", () => {
    const said = (...years: CaliforniaYear[]) => read(bundle(years)).card!.cautions.join(" ");
    expect(said(year(2024, { 1: 43 }))).toContain("looks unusual");
    expect(said(year(2024, { 1: 5 }), year(2021, { 4: 43 }))).toContain("looks unusual");
    expect(said(year(2024, { 1: 33 }))).not.toContain("looks unusual");
    expect(said(year(2024, { 1: 0 }))).toContain("can mean that none was reported");
    expect(said(year(2024, { 1: 5 }), year(2016, { 1: 3 }))).toContain("older file");
  });
});
