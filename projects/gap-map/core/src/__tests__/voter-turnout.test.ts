import { describe, expect, it } from "vitest";
import {
  MISPLACED_ROWS,
  buildTurnout,
  misfit,
  parseAnswer,
  parseTurnoutRow,
  turnoutFacts,
  turnoutMatcher,
  type EarlierRow,
  type TurnoutBundle,
  type TurnoutGovernment,
  type TurnoutRow,
} from "../voter-turnout.js";

const gov = (
  id: string,
  name: string,
  state: string,
  fips: string,
  population = 1000,
): TurnoutGovernment => ({
  id,
  name,
  gov_type: name.startsWith("COUNTY")
    ? "county"
    : /^(CITY|VILLAGE)/.test(name)
      ? "municipal"
      : "township",
  state,
  fips_state: fips.slice(0, 2),
  fips_county: fips.slice(2, 5),
  fips_place: fips.slice(5),
  population,
});
const row = (code: string, name: string, state: string, more: Partial<TurnoutRow> = {}) => ({
  code,
  name,
  state,
  registered: 800,
  active: 700,
  inactive: 100,
  other: "blank" as const,
  voted: 600,
  combined: null,
  note: null,
  ...more,
});

describe("reading the file", () => {
  it("keeps the file's three ways of saying no number apart, and never makes them zero", () => {
    expect(["-88", "-99", "", " 0 ", "28388"].map(parseAnswer)).toEqual([
      "na",
      "unavailable",
      "blank",
      0,
      28388,
    ]);
    for (const bad of ["-1", "1,200", "12.5", "n/a"])
      expect(() => parseAnswer(bad)).toThrow("not a count");
  });

  it("pads the code and keeps a note that a town is counted with a neighbor", () => {
    const cells: Record<string, string> = {
      FIPSCode: "100100000",
      Jurisdiction_Name: " AUTAUGA  COUNTY ",
      State_Abbr: "AL",
      A1a: "46292",
      A1b: "41817",
      A1c: "4475",
      A1d: "",
      F1a: "28388",
      A1Comments: "NUMBERS INCLUDE EDMUNDS TWP",
      F1Comments: "F1G DOES NOT APPLY",
    };
    expect(parseTurnoutRow((c) => cells[c]!)).toEqual({
      code: "0100100000",
      name: "AUTAUGA COUNTY",
      state: "AL",
      registered: 46292,
      active: 41817,
      inactive: 4475,
      other: "blank",
      voted: 28388,
      combined: "NUMBERS INCLUDE EDMUNDS TWP",
      note: null,
    });
    cells["A1Comments"] = "NUMBERS FROM CANVAS";
    expect(parseTurnoutRow((c) => cells[c]!).combined).toBeNull();
    // Only offices on the list are quoted, in their own words.
    cells["FIPSCode"] = "4828300000";
    cells["F1Comments"] = "A1A WAS 4,218  F1A WAS 2,524";
    expect(parseTurnoutRow((c) => cells[c]!).note).toBe("A1A WAS 4,218 F1A WAS 2,524");
  });
});

describe("which government a row belongs to", () => {
  const match = turnoutMatcher([
    gov("1", "COUNTY OF DE KALB", "AL", "0104999049"),
    gov("162236", "CITY OF CHICAGO", "IL", "1703114000"),
    gov("102545", "COUNTY OF COOK", "IL", "1703199031"),
    gov("3", "CITY OF ALEXANDRIA", "VA", "5151001000"),
    gov("207957", "CITY OF INDIANAPOLIS", "IN", "1809736003"),
    gov("4", "CITY OF SPEEDWAY", "IN", "1809771828"),
    gov("5", "CITY OF NEW YORK", "NY", "3606151000"),
    gov("6", "TOWN OF BROOKLYN", "WI", "5504710125"),
    gov("7", "VILLAGE OF BROOKLYN", "WI", "5502510100"),
    gov("8", "CITY OF LACONIA", "NH", "3300140180"),
    gov("9", "CITY OF BRIDGEPORT", "CT", "0900108000"),
    gov("10", "TOWN OF ALBURGH", "VT", "5001300860"),
    gov("11", "VILLAGE OF ALBURGH", "VT", "5001300850"),
    gov("12", "CITY OF OLD TOWN", "ME", "2301955225"),
    gov("13", "TOWN OF OLD ORCHARD BEACH", "ME", "2303155085"),
    gov("14", "CITY OF SOUTH BURLINGTON", "VT", "5000766175"),
    gov("15", "VILLAGE OF YORKVILLE", "WI", "5510189575"),
  ]);
  const id = (code: string, name: string, state: string) =>
    match(row(code, name, state)).government_id;

  it("matches a county, a city that is its own county, and a merged city", () => {
    expect(id("0104900000", "DEKALB COUNTY", "AL")).toBe("1");
    expect(id("5151000000", "ALEXANDRIA CITY", "VA")).toBe("3");
    expect(id("1809700000", "MARION COUNTY", "IN")).toBe("207957");
  });

  it("keeps a city with its own election board apart from its county", () => {
    expect(id("1714000000", "CHICAGO CITY", "IL")).toBe("162236");
    expect(id("1703100000", "COOK COUNTY", "IL")).toBe("102545");
  });

  it("gives the five boroughs to New York City and wards to their city", () => {
    expect(id("3604700000", "KINGS COUNTY", "NY")).toBe("5");
    expect(id("3300140183", "LACONIA 03", "NH")).toBe("8");
  });

  it("matches towns by code, and only when the name agrees", () => {
    expect(id("0000010125", "TOWN OF BROOKLYN - GREEN LAKE COUNTY", "WI")).toBe("6");
    expect(id("0000010100", "VILLAGE OF BROOKLYN - MULTIPLE COUNTIES", "WI")).toBe("7");
    expect(id("0900108070", "BRIDGEPORT TOWN", "CT")).toBe("9");
    expect(id("5000766175", "SOUTH BURLINGTO", "VT")).toBe("14");
    expect(match(row("0000010125", "TOWN OF BERLIN - GREEN LAKE COUNTY", "WI"))).toEqual({
      government_id: null,
      reason: "name_differs",
    });
  });

  it("puts right two towns that carry each other's code, by name", () => {
    expect(id("2303155085", "OLD TOWN", "ME")).toBe("12");
    expect(id("2301955225", "OLD ORCHARD BEACH", "ME")).toBe("13");
    expect(id("0000089550", "VILLAGE OF YORKVILLE - RACINE COUNTY", "WI")).toBe("15");
  });

  it("takes the town, not the village of the same name", () => {
    expect(id("5001300700", "ALBURG", "VT")).toBe("10");
  });

  it("leaves a place that is no government of ours without one", () => {
    expect(id("0200000000", "ALASKA", "AK")).toBeNull();
    expect(id("3300704100", "BEAN'S GRANT 00", "NH")).toBeNull();
  });
});

describe("numbers that do not fit", () => {
  const w = {
    population: 1000,
    registered_before: [790, 780],
    voted_before: 610,
    state_registered: 0.8,
    state_voted: 0.75,
  };
  const no = { registered: false, voted: false };

  it("lets ordinary change through", () => {
    expect(misfit({ registered: 800, voted: 600 }, w)).toEqual(no);
    expect(misfit({ registered: 1100, voted: 500 }, w)).toEqual(no);
    expect(misfit({ registered: "na", voted: "blank" }, w)).toEqual(no);
  });

  it("holds a count only when the earlier surveys and the size both speak against it", () => {
    expect(misfit({ registered: 2000, voted: 600 }, w)).toEqual({ registered: true, voted: false });
    // The place grew: its size agrees with the new count.
    expect(misfit({ registered: 2000, voted: 1500 }, { ...w, population: 2500 })).toEqual(no);
    // One earlier survey was wrong, the other agrees.
    expect(misfit({ registered: 800, voted: 600 }, { ...w, registered_before: [90, 780] })).toEqual(
      no,
    );
    // Split in two between the surveys: voters fell with the registered.
    expect(
      misfit({ registered: 400, voted: 300 }, { ...w, registered_before: [410, 780] }),
    ).toEqual(no);
  });

  it("holds voters that fit neither the registered nor the last presidential election", () => {
    expect(misfit({ registered: 800, voted: 23 }, w)).toEqual({ registered: false, voted: true });
    expect(misfit({ registered: 800, voted: 950 }, w)).toEqual({ registered: false, voted: true });
    // More voters than registered is possible where people register on the day.
    expect(misfit({ registered: 600, voted: 620 }, w)).toEqual(no);
  });

  it("holds the count that moved when nearly everyone on the list would have voted", () => {
    // Laclede County, Missouri: voters up 1.7 times, the list unchanged.
    const mo = { ...w, population: 36000, registered_before: [23420, 24093], voted_before: 12852 };
    expect(misfit({ registered: 23961, voted: 21997 }, { ...mo, state_voted: 0.71 })).toEqual({
      registered: false,
      voted: true,
    });
    // Tuscarawas County, Ohio: the list shrank by a quarter, voters did not.
    const oh = { ...w, population: 93000, registered_before: [58781, 59638], voted_before: 44580 };
    expect(misfit({ registered: 44321, voted: 43684 }, { ...oh, state_voted: 0.72 })).toEqual({
      registered: true,
      voted: false,
    });
    // A share far above the state's with counts that did not move is shown.
    expect(misfit({ registered: 800, voted: 740 }, { ...w, voted_before: 700 })).toEqual(no);
  });

  it("holds voters that only repeat a registered count that is held", () => {
    const il = { ...w, population: 34000, registered_before: [21912, 39692], voted_before: 19004 };
    expect(misfit({ registered: 10767, voted: 10767 }, { ...il, state_registered: 0.7 })).toEqual({
      registered: true,
      voted: true,
    });
  });

  it("holds a registered count that is nearly the whole population and far from earlier ones", () => {
    const il = { ...w, population: 53159, registered_before: [30454, 27410], voted_before: 22718 };
    expect(misfit({ registered: 48465, voted: 24421 }, il)).toEqual({
      registered: true,
      voted: false,
    });
  });

  it("never lets zero voters stand beside registered ones", () => {
    expect(misfit({ registered: 800, voted: 0 }, { ...w, voted_before: null }).voted).toBe(true);
  });
});

describe("the bundle", () => {
  const governments = [
    gov("1", "TOWN OF A", "VT", "5000100100"),
    gov("2", "TOWN OF SOUTH HERO", "VT", "5001367000"),
    gov("3", "CITY OF KEENE", "NH", "3300539300", 2000),
    gov("4", "TOWN OF DENNYSVILLE", "ME", "2302917320", 300),
  ];
  const rows: TurnoutRow[] = [
    row("5000100100", "A", "VT", { voted: 20, note: "ABOUT 3 OFF" }),
    row("5001367000", "SOUTH HERO", "VT"),
    row("3300539301", "KEENE 01", "NH"),
    row("3300539302", "KEENE 02", "NH", { inactive: "na" }),
    row("2302917320", "DENNYSVILLE", "ME", { combined: "NUMBERS INCLUDE EDMUNDS TWP" }),
  ];
  const old: EarlierRow[] = rows.map((r) => ({
    ...r,
    registered: r.state === "ME" ? 250 : 800,
    voted: 600,
  }));
  const built = buildTurnout(rows, { "2022": old, "2020": old }, governments);

  it("adds up wards, and a missing part leaves the total missing", () => {
    expect(built.governments["3"]).toEqual([
      1200,
      1600,
      1400,
      "na",
      "blank",
      ["KEENE 01", "KEENE 02"],
    ]);
  });

  it("holds back misfits and the misplaced Vermont rows, but not a town that covers a neighbor", () => {
    expect(built.held).toEqual({ "1": ["voted"], "2": ["row"] });
    expect(built.combined).toEqual({ "4": "NUMBERS INCLUDE EDMUNDS TWP" });
    expect(MISPLACED_ROWS.size).toBe(17);
  });

  it("knows which cities a merged city and county counts", () => {
    const merged = buildTurnout(
      [row("1809700000", "MARION COUNTY", "IN")],
      { "2022": [], "2020": [] },
      [
        gov("207957", "CITY OF INDIANAPOLIS", "IN", "1809736003"),
        gov("4", "CITY OF SPEEDWAY", "IN", "1809771828"),
        gov("5", "CITY OF CARMEL", "IN", "1805710342"),
      ],
    );
    expect(merged.inside).toEqual({ "4": "207957" });
    expect(merged.merged).toEqual({ "207957": ["CITY OF INDIANAPOLIS", 1] });
  });

  it("refuses two rows for one government that are not its parts", () => {
    const twice = [rows[0]!, { ...rows[0]! }];
    expect(() => buildTurnout(twice, { "2022": [], "2020": [] }, governments)).toThrow(
      "all match 1",
    );
  });

  it("reads one government's facts back", () => {
    const file = { ...built } as unknown as TurnoutBundle;
    expect(turnoutFacts(file, "1")).toMatchObject({
      voted: 20,
      held: ["voted"],
      combined: null,
      note: "ABOUT 3 OFF",
    });
    expect(turnoutFacts(file, "toString")).toBeNull();
  });
});
