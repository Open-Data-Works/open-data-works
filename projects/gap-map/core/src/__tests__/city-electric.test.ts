import { describe, expect, it } from "vitest";
import {
  ELECTRIC_HEADS,
  buildElectric,
  electricFacts,
  electricMatcher,
  parseElectric,
  type ElectricGovernment,
  type ElectricSheets,
  type ElectricUtility,
} from "../city-electric.js";

const gov = (
  id: string,
  name: string,
  state: string,
  counties: string[] = ["OAK"],
): ElectricGovernment => ({
  id,
  name,
  state,
  counties,
  gov_type: /^COUNTY/.test(name)
    ? "county"
    : /^TOWNSHIP/.test(name) || (/^TOWN OF/.test(name) && ["NY", "MA", "WI"].includes(state))
      ? "township"
      : "municipal",
});
const GOVS = [
  gov("1", "CITY OF ELM", "IL"),
  gov("2", "TOWNSHIP OF ELM", "IL"),
  gov("3", "COUNTY OF ELM", "TN", ["ELM"]),
  gov("4", "VILLAGE OF ASH", "NY"),
  gov("5", "TOWN OF ASH", "NY"),
  gov("6", "TOWN OF BIRCH", "IN"),
  gov("7", "TOWNSHIP OF CEDAR", "IL"),
  gov("8", "CITY OF PINE CITY", "KS"),
  gov("9", "CITY OF ST. ROWAN", "MN", ["ST LOUIS"]),
  gov("10", "VILLAGE OF FIR", "WI"),
  gov("11", "TOWN OF FIR", "WI"),
  gov("12", "TOWN OF HAZEL", "WI"),
  gov("13", "TOWN OF HAZEL", "MA"),
  gov("14", "BOROUGH OF YEW", "PA", ["OAK"]),
  gov("15", "BOROUGH OF YEW", "PA", ["LAKE"]),
  gov("16", "CITY OF NEW ELM", "IL"),
  gov("17", "CITY OF FAR", "IL", ["LAKE"]),
];
const utility = (
  name: string,
  state: string,
  counties = ["Oak"],
  over: Partial<ElectricUtility> = {},
): ElectricUtility => ({
  number: "999999",
  name,
  state,
  counties,
  short_form: false,
  power_only: false,
  customers: 100,
  mwh: 1000,
  revenue: 90_000,
  homes: null,
  home_mwh: null,
  home_revenue: null,
  minutes_out: null,
  ...over,
});
const match = electricMatcher(GOVS);
const id = (...args: Parameters<typeof utility>): string => {
  const m = match(utility(...args));
  return m.government_id ?? m.reason;
};

describe("whose electric utility it is", () => {
  it("reads the place at the start of the name", () => {
    expect(id("City of Elm - (IL)", "IL")).toBe("1");
    expect(id("Elm Light & Power Comm", "IL")).toBe("1");
    expect(id("New Elm Municipal Utilities", "IL")).toBe("16");
    expect(id("City Utilities of Elm - (IL)", "IL")).toBe("1");
    expect(id("City of Elm Utilities", "IL")).toBe("1");
    expect(id("City of Pine", "KS")).toBe("8");
    expect(id("City of Saint Rowan", "MN", ["St Louis"])).toBe("9");
    expect(id("Elm County Electric System", "TN", ["Elm"])).toBe("3");
  });

  it("takes the kind of place the name says, and a city or village before a township", () => {
    expect(id("Town of Ash - (NY)", "NY")).toBe("5");
    expect(id("Village of Ash - (NY)", "NY")).toBe("4");
    expect(id("Ash Municipal Comm", "NY")).toBe("4");
    expect(id("City of Birch", "IN")).toBe("6");
    expect(id("Fir Electric Utility", "WI")).toBe("10");
    expect(id("Hazel Utility Comm", "WI")).toBe("12");
    expect(id("City of Hazel - (MA)", "MA")).toBe("13");
    expect(id("City of Cedar - (IL)", "IL")).toBe("no government");
  });

  it("asks for a county the utility serves, unless the name is whole and alone in the state", () => {
    expect(id("Far Utilities", "IL")).toBe("no government");
    expect(id("City of Far", "IL")).toBe("17");
    expect(id("Borough of Yew - (PA)", "PA", ["Lake"])).toBe("15");
    expect(id("Borough of Yew - (PA)", "PA", ["Oak", "Lake"])).toBe("namesake");
    expect(id("Borough of Yew - (PA)", "PA", ["Clay"])).toBe("no government");
  });

  it("leaves out bodies of their own", () => {
    expect(id("Port of Elm", "IL")).toBe("own body");
    expect(id("Elm Light & Power Dist", "IL")).toBe("own body");
    expect(id("City of Jackson - (TN)", "TN", ["Oak"], { number: "9612" })).toBe("own body");
    expect(id("Bozrah Light & Power Company", "CT", ["Oak"], { number: "2089" })).toBe("own body");
    expect(() => match(utility("JEA", "FL", ["Duval"], { number: "9617" }))).toThrow(
      /no government/,
    );
  });

  it("gives a government with two utilities neither", () => {
    const two = [
      utility("City of Elm", "IL"),
      utility("Elm Utilities", "IL", ["Oak"], { number: "2" }),
    ];
    const built = buildElectric(two, GOVS);
    expect(built.governments).toEqual({});
    expect(built.joins.map((j) => j.match)).toEqual(
      two.map(() => ({ government_id: null, reason: "several utilities" })),
    );
  });
});

describe("the form's sheets", () => {
  const head = (sheet: keyof ElectricSheets): string[] => {
    const h = ELECTRIC_HEADS[sheet];
    return Array.from(
      { length: 1 + Math.max(...Object.keys(h).map(Number)) },
      (_, i) => h[i] ?? "",
    );
  };
  const sale = (over: Record<number, string | number>): (string | number)[] =>
    Array.from(
      { length: 24 },
      (_, i) =>
        ({ 0: 2025, 1: 7, 2: "City of Elm - (IL)", 3: "A", 6: "IL", 7: "Municipal", ...over })[i] ??
        ".",
    );
  const numbers = { 9: 60.4, 10: 500, 11: 40, 21: 90, 22: 1000, 23: 50 };
  const sheets = (over: Partial<ElectricSheets> = {}): ElectricSheets => ({
    sales: [["Utility Characteristics"], head("sales"), sale(numbers), ["A footnote"]],
    short: [head("short"), [2025, 8, "Village of Ash", "Municipal", "NY", "NA", 12.5, 90, 30]],
    counties: [head("counties"), [2025, 7, "", "", "IL", "Oak"], [2025, 8, "", "Y", "NY", "Oak"]],
    reliability: [
      head("reliability"),
      [2025, 7, "", "IL", "Municipal", "."].concat(Array(11).fill("."), 75.5),
    ],
    ...over,
  });

  it("reads both forms, in dollars, with a dot as no answer", () => {
    expect(parseElectric(sheets())).toEqual([
      utility("City of Elm - (IL)", "IL", ["Oak"], {
        number: "7",
        customers: 50,
        homes: 40,
        home_mwh: 500,
        home_revenue: 60_400,
        minutes_out: 75.5,
      }),
      utility("Village of Ash", "NY", ["Oak"], {
        number: "8",
        short_form: true,
        customers: 30,
        mwh: 90,
        revenue: 12_500,
      }),
    ]);
    const none = parseElectric(sheets({ sales: [head("sales"), sale({})] }))[0]!;
    expect(none).toMatchObject({ customers: null, revenue: null, homes: null });
  });

  it("drops minutes that contradict themselves", () => {
    const minutes = (over: Record<number, number>): number | null => {
      const row = Array.from({ length: 21 }, (_, i) => over[i] ?? ".");
      const cells = [2025, 7, "", "IL", "Municipal", ...row.slice(5)];
      const reliability = [head("reliability"), cells];
      return parseElectric(sheets({ reliability }))[0]!.minutes_out;
    };
    expect(minutes({ 5: 0, 8: 83 })).toBeNull();
    expect(minutes({ 5: 90, 8: 83 })).toBe(90);
    expect(minutes({ 5: 0, 8: 0 })).toBe(0);
    expect(minutes({ 17: 40, 20: 12 })).toBe(40);
    expect(minutes({ 5: 7 })).toBeNull(); // the utility's own number, typed in the wrong cell
  });

  it("adds up a utility's states and power-only sales, and leaves out delivery and companies", () => {
    const rows = [
      sale(numbers),
      sale({ ...numbers, 6: "WI", 23: 5 }),
      sale({ 3: "B", 23: 2 }),
      sale({ ...numbers, 3: "C" }),
      sale({ ...numbers, 1: 9, 7: "Investor Owned" }),
    ];
    const all = parseElectric(sheets({ sales: [head("sales"), ...rows] })).filter(
      (u) => !u.short_form,
    );
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ state: "IL", customers: 57, homes: 80, power_only: true });
  });

  it("stops on changed columns, another year and a double row", () => {
    expect(() => parseElectric(sheets({ sales: [["Data Year", "Name"]] }))).toThrow(/columns have/);
    expect(() => parseElectric(sheets({ sales: [head("sales"), sale({ 0: 2024 })] }))).toThrow(
      /year/,
    );
    const twice = [head("sales"), sale(numbers), sale(numbers)];
    expect(() => parseElectric(sheets({ sales: twice }))).toThrow(/listed twice/);
  });

  it("keeps the numbers through the stored file", () => {
    const { governments } = buildElectric(parseElectric(sheets()), GOVS);
    const file = {
      source: "",
      source_url: "",
      year: 2025,
      fetched_at: "",
      sha256: "",
      governments,
    };
    expect(electricFacts(file, "1")).toMatchObject({ customers: 50, minutes_out: 75.5 });
    expect(electricFacts(file, "4")).toMatchObject({
      short_form: true,
      revenue: 12_500,
      homes: null,
    });
    expect(electricFacts(file, "toString")).toBeNull();
  });
});
