import { describe, expect, it } from "vitest";
import {
  TRANSIT_COLUMNS,
  TRANSIT_NUMBERS,
  buildTransit,
  parseTransit,
  transitFacts,
  transitMatcher,
  type TransitGovernment,
} from "../city-transit.js";

const gov = (id: string, name: string, state = "IL", counties = ["OAK"]): TransitGovernment => ({
  id,
  name,
  state,
  counties,
  gov_type: /^(?:COUNTY|PARISH)/.test(name)
    ? "county"
    : /^TOWNSHIP/.test(name)
      ? "township"
      : "municipal",
});
const GOVS = [
  gov("1", "CITY OF ELM"),
  gov("2", "TOWNSHIP OF ELM"),
  gov("3", "COUNTY OF ELM"),
  gov("4", "CITY OF PINE CITY"),
  gov("5", "TOWNSHIP OF PINE"),
  gov("6", "TOWNSHIP OF ASH", "IL", ["OAK"]),
  gov("7", "TOWNSHIP OF ASH", "IL", ["LAKE"]),
  gov("8", "CITY OF FAR", "IL", ["LAKE"]),
  gov("9", "PARISH OF ST ROWAN", "LA"),
  gov("10", "CITY OF NEW YORK", "NY"),
  gov("11", "COUNTY OF DE KALB", "AL"),
];
const match = transitMatcher(GOVS);
const id = (name: string, state = "IL", city = ""): string => {
  const m = match({ id: "x", name, state, city });
  return m.government_id ?? m.reason;
};

describe("whose transit agency it is", () => {
  it("reads the place and its kind, however the name is written", () => {
    expect(id("City of Elm, dba: Oak Rides")).toBe("1");
    expect(id("Elm, City of")).toBe("1");
    expect(id("City of Elm, Illinois")).toBe("1");
    expect(id("City of Elm, IL")).toBe("1");
    expect(id("Elm Township")).toBe("2");
    expect(id("Board of County Commissioners, Elm County")).toBe("3");
    expect(id("Elm County Board of Commissioners, dba: The Bus")).toBe("3");
    expect(id("The County of Elm")).toBe("3");
    expect(id("St. Rowan Parish Police Jury", "LA")).toBe("9");
    expect(id("Dekalb County Commission", "AL")).toBe("11");
    expect(id("City of New York", "NY")).toBe("10");
  });

  it("never gives a city's agency to a township", () => {
    expect(id("City of Pine")).toBe("4");
    expect(id("City of Ash")).toBe("no government");
  });

  it("tells namesakes apart by the head office, and leaves them out when it cannot", () => {
    expect(id("Ash Township", "IL", "Far")).toBe("7");
    expect(id("Ash Township", "IL", "Elsewhere")).toBe("namesake");
  });

  it("leaves out bodies of their own and names that say no kind of government", () => {
    expect(id("Elm County Transportation Authority")).toBe("own body");
    expect(id("Elm County Council on Aging")).toBe("own body");
    expect(id("Elm Area Transit")).toBe("no government");
    expect(id("Elm County Senior Services Program")).toBe("no government");
  });

  it("uses the list read by hand, and fails when a government on it is gone", () => {
    expect(() => match({ id: "50171", name: "Fond du Lac", state: "WI", city: "" })).toThrow(
      /no government 177141/,
    );
    expect(match({ id: "70250", name: "City of Elm", state: "IL", city: "" })).toEqual({
      government_id: null,
      reason: "own body",
    });
  });
});

type Row = Record<string, string>;
const metric = (over: Row = {}): Row => ({
  ...Object.fromEntries(TRANSIT_COLUMNS.metrics.map((c) => [c, ""])),
  agency: "City of Elm",
  city: "Elm",
  state: "IL",
  ntd_id: "5",
  organization_type: "City, County or Local Government Unit or Department of Transportation",
  report_year: "2025",
  mode_name: "Bus",
  unlinked_passenger_trips: "100",
  total_operating_expenses: "1000",
  fare_revenues_earned: "50",
  vehicle_revenue_hours: "10",
  ...over,
});
const totals = (values: string[], year = "2025", ntd_id = "5"): Row[] =>
  TRANSIT_NUMBERS.map(([, , field], i) => ({
    ntd_id,
    field,
    report_year: year,
    value: values[i]!,
  }));

describe("the two files", () => {
  it("adds up the kinds of service and keeps earlier trips", () => {
    const rows = [
      metric(),
      metric({ mode_name: "Ferryboat", unlinked_passenger_trips: "20", vehicle_revenue_hours: "" }),
      metric({ report_year: "2024" }),
    ];
    const [a] = parseTransit(rows, [
      ...totals(["120", "2000", "100", "10"]),
      ...totals(["90", "", "", ""], "2024"),
      ...totals(["80", "", "", ""], "2023"), // no row in the first file for 2023
    ]);
    expect(a).toMatchObject({
      numbers: { trips: 120, cost: 2000, fares: 100, hours: 10 },
      before: [null, null, 90],
      modes: ["Bus", "Ferryboat"],
    });
  });

  it("leaves out a cost the files disagree on, and a missing number, but keeps a 0", () => {
    const parse = (values: string[], over: Row = {}) =>
      parseTransit([metric(over)], totals(values))[0]!.numbers;
    expect(parse(["100", "1500", "", "10"])).toMatchObject({ trips: 100, cost: null, fares: null });
    // 0 in one file and nothing in the other is not a 0.
    expect(parse(["100", "1000", "", "10"], { fare_revenues_earned: "0" }).fares).toBeNull();
    expect(parse(["100", "1000", "0", "10"], { fare_revenues_earned: "0" }).fares).toBe(0);
    expect(() => parse(["101.9", "1000", "50", "10"])).toThrow(/differs between the files/);
  });

  it("keeps the marks, and stops on one it does not know", () => {
    const over = { fare_revenues_earned_1: "Q", vehicle_revenue_hours_1: "W" };
    const values = totals(["100", "1000", "50", "10"]);
    expect(parseTransit([metric(over)], values)[0]).toMatchObject({
      questionable: ["fares"],
      waived: ["hours"],
    });
    // An earlier year's mark counts for its trips only: nothing else of that year is shown.
    const past = metric({ report_year: "2023", unlinked_passenger_trips_1: "Q", ...over });
    const both = [...values, ...totals(["90", "", "", ""], "2023")];
    expect(parseTransit([metric(), past], both)[0]).toMatchObject({
      before: [null, 90, null],
      questionable: ["trips 2023"],
      waived: [],
    });
    expect(() => parseTransit([metric(), past], [...both, ...both.slice(4)])).toThrow(/twice/);
    expect(() => parseTransit([metric({ fare_revenues_earned_1: "Z" })], values)).toThrow(/mark Z/);
    expect(() => parseTransit([metric()], [...values, ...values])).toThrow(/twice/);
    expect(() => parseTransit([metric()], [])).toThrow(/no Unlinked/);
  });

  it("reads local governments only, and drops a web address given as a trade name", () => {
    const values = totals(["100", "1000", "50", "10"]);
    expect(parseTransit([metric({ organization_type: "Tribe" })], values)).toEqual([]);
    const name = (agency: string) => parseTransit([metric({ agency })], values)[0]!.name;
    expect(name("City of Elm, dba: https://elm.gov/bus")).toBe("City of Elm");
    expect(name("City of Elm, dba: C92WRY5J6HA7")).toBe("City of Elm");
    expect(name("City of Elm, dba: Oak  Rides")).toBe("City of Elm, dba: Oak Rides");
  });
});

describe("one row per government", () => {
  it("adds up several reports only when each has the number", () => {
    const agencies = parseTransit(
      [metric(), metric({ ntd_id: "6", agency: "City of Elm: North", mode_name: "Ferryboat" })],
      [...totals(["100", "1000", "50", "10"]), ...totals(["100", "1000", "", "10"], "2025", "6")],
    ).map((a) => ({ ...a, name: a.id === "6" ? "Elm, City of" : a.name }));
    const { governments, joins } = buildTransit(agencies, GOVS);
    expect(joins.map((j) => j.match.government_id)).toEqual(["1", "1"]);
    const file = { source: "s", year: 2025, fetched_at: "", files: [], governments };
    expect(transitFacts(file, "1")).toEqual({
      names: ["City of Elm", "Elm, City of"],
      trips: 200,
      cost: 2000,
      fares: null,
      hours: 20,
      before: [2022, 2023, 2024].map((year) => ({ year, trips: null })),
      modes: ["Bus", "Ferryboat"],
      questionable: [],
      waived: [],
      reports: 2,
    });
    expect(transitFacts(file, "toString")).toBeNull();
  });
});
