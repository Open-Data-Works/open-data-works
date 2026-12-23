import { describe, expect, it } from "vitest";
import {
  BridgeAggregator,
  NBI_MERGED_GOVERNMENTS,
  NBI_TOWN_CODES,
  NBI_UNMATCHED_REASONS,
  NbiInputError,
  bridgeFacts,
  createNbiMatcher,
  nbiInspectionYear,
  parseNbiRecord,
  type BridgeBundle,
  type NbiBridge,
  type NbiGovernment,
} from "../nbi.js";

const gov = (id: string, name: string, gov_type: string, fips: string, place: string) =>
  ({
    id,
    name,
    gov_type,
    fips_state: fips.slice(0, 2),
    fips_county: fips.slice(2),
    fips_place: place,
  }) satisfies NbiGovernment;

const GOVS = [
  gov("1", "COUNTY OF SUFFOLK", "county", "36103", "99103"),
  gov("2", "TOWN OF SOUTHAMPTON", "township", "36103", "68473"),
  gov("3", "VILLAGE OF SOUTHAMPTON", "municipal", "36103", "68462"),
  gov("4", "TOWN OF RIVERHEAD", "township", "36103", "61984"),
  gov("207957", "CITY OF INDIANAPOLIS", "municipal", "18097", "36003"),
  gov("6", "TOWNSHIP OF CENTER", "township", "18097", "11512"),
  gov("7", "CITY OF ALEXANDRIA", "municipal", "51510", "01000"),
  gov("8", "COUNTY OF MONTGOMERY", "county", "51121", "99121"),
  gov("9", "COUNTY OF COOK", "county", "17031", "99031"),
  gov("10", "CITY OF CHICAGO", "municipal", "17031", "14000"),
  gov("11", "CITY OF HARTFORD", "municipal", "09110", "37000"),
  gov("12", "TOWN OF AVON", "township", "09110", "02060"),
  gov("13", "CITY OF ST LOUIS", "municipal", "29510", "65000"),
  gov("14", "VILLAGE OF BRIGHTWATERS", "municipal", "36103", "08103"),
  gov("15", "BOROUGH OF NORRISTOWN", "municipal", "42091", "54656"),
  gov("16", "TOWNSHIP OF UNITY", "township", "42129", "78528"),
  gov("17", "TOWN OF ACWORTH", "township", "33019", "00180"),
  gov("18", "CITY OF SURPRISE", "municipal", "04013", "71510"),
  gov("19", "CITY OF FRAMINGHAM", "municipal", "25017", "24960"),
];
/** Surprise also reaches into county 04007 here; no other city leaves its county. */
const PLACE_COUNTIES = new Set(["0400771510"]);

const bridge = (fips: string, place: string, owner: NbiBridge["owner"], more = {}): NbiBridge => ({
  state: fips.slice(0, 2),
  county: fips.slice(2),
  place,
  structure: "x",
  owner,
  closed: false,
  condition: "G",
  inspected: 2024,
  ...more,
});
const match = createNbiMatcher(GOVS, PLACE_COUNTIES);
const id = (b: NbiBridge) => {
  const m = match(b);
  return m.government_id ?? m.reason;
};

describe("nbiInspectionYear", () => {
  it("reads MMYY, with or without its leading zero", () => {
    expect(nbiInspectionYear("0624", 2025)).toBe(2024);
    expect(nbiInspectionYear("624", 2025)).toBe(2024);
    expect(nbiInspectionYear("1298", 2025)).toBe(1998);
    for (const v of ["", "24", "1324", "0024", "06/24", "827", "226", "0670"])
      expect(nbiInspectionYear(v, 2025)).toBeNull();
  });
});

describe("parseNbiRecord", () => {
  const record: Record<string, string> = {
    year: "2025",
    state_code_001: "1",
    county_code_003: "75",
    place_code_004: "8",
    structure_number_008: "000005",
    owner_022: "4",
    open_closed_posted_041: "K",
    date_of_inspect_090: "624",
    bridge_condition: "P",
  };
  const parse = (over: Record<string, string> = {}) =>
    parseNbiRecord((c) => ({ ...record, ...over })[c] ?? "", 2025);

  it("pads codes and reads condition, closure and date", () => {
    expect(parse()).toEqual({
      state: "01",
      county: "075",
      place: "00008",
      structure: "000005",
      owner: "4",
      closed: true,
      condition: "P",
      inspected: 2024,
    });
    expect(parse({ place_code_004: "" }).place).toBe("00000");
  });

  it("refuses a record the counts could not state truthfully", () => {
    for (const over of [
      { year: "2024" },
      { owner_022: "1" },
      { bridge_condition: "" },
      { state_code_001: "" },
      { county_code_003: "7x" },
      { place_code_004: "123456" },
    ])
      expect(() => parse(over)).toThrow(NbiInputError);
  });
});

describe("createNbiMatcher", () => {
  it("matches counties by county code, and towns and cities by place code", () => {
    expect(id(bridge("36103", "68473", "2"))).toBe("1");
    expect(id(bridge("36103", "68473", "3"))).toBe("2");
    expect(id(bridge("36103", "68462", "4"))).toBe("3");
    expect(id(bridge("36103", "00000", "3"))).toBe("no_place_code");
    expect(id(bridge("36103", "11111", "4"))).toBe("unknown_place_code");
    expect(id(bridge("36001", "61984", "3"))).toBe("county_differs");
    expect(id(bridge("72001", "61984", "4"))).toBe("not_in_directory");
  });

  it("does not choose between a town and the village of its name", () => {
    expect(match(bridge("36103", "68462", "3"))).toEqual({
      government_id: null,
      reason: "same_name_unclear",
      suspects: ["3", "2"],
    });
  });

  it("reads a town owner with a city's code only where a town cannot surround the city", () => {
    // New York: about two in five such bridges are the surrounding town's.
    expect(match(bridge("36103", "08103", "3"))).toEqual({
      government_id: null,
      reason: "owner_type_unclear",
      suspects: ["14"],
    });
    expect(id(bridge("36103", "08103", "4"))).toBe("14");
    expect(id(bridge("36103", "61984", "4"))).toBe("owner_type_unclear");
    // Pennsylvania's list confirms boroughs filed as 3, not townships filed as 4.
    expect(id(bridge("42091", "54656", "3"))).toBe("15");
    expect(id(bridge("42129", "78528", "4"))).toBe("owner_type_unclear");
    // New Hampshire files every town as 4; Arizona has no townships.
    expect(id(bridge("33019", "00180", "4"))).toBe("17");
    expect(id(bridge("04013", "71510", "3"))).toBe("18");
  });

  it("refuses a city's code on a bridge in a county the city does not reach into", () => {
    expect(id(bridge("04007", "71510", "4"))).toBe("18");
    expect(id(bridge("04019", "71510", "4"))).toBe("county_differs");
  });

  it("knows the second town code of New England cities", () => {
    expect(id(bridge("09003", "37070", "4"))).toBe("11");
    expect(id(bridge("25017", "24925", "3"))).toBe("19");
    for (const [from, to] of Object.entries(NBI_TOWN_CODES)) {
      expect(from).toMatch(/^(09|25)\d{5}$/);
      expect(to.slice(0, 2)).toBe(from.slice(0, 2));
      expect(NBI_TOWN_CODES[to]).toBeUndefined();
    }
  });

  it("gives a merged city-county its county's bridges and its older place code", () => {
    expect(id(bridge("18097", "36000", "4"))).toBe("207957");
    expect(id(bridge("18097", "00000", "2"))).toBe("207957");
    // The old code counts only inside that county.
    expect(id(bridge("18001", "36000", "4"))).toBe("unknown_place_code");
  });

  it("matches a city that is its own county by county code", () => {
    expect(id(bridge("29510", "00000", "2"))).toBe("13");
    expect(id(bridge("51510", "00250", "4"))).toBe("7");
  });

  it("never reads a state's own town number as a federal place code", () => {
    // Virginia's 01000 in Montgomery County is not Alexandria.
    expect(id(bridge("51121", "01000", "3"))).toBe("state_place_codes");
    expect(id(bridge("17031", "14000", "4"))).toBe("state_place_codes");
    expect(id(bridge("17031", "14000", "2"))).toBe("9");
  });

  it("leaves a county with several governments and no county government unmatched", () => {
    expect(id(bridge("09110", "37000", "2"))).toBe("no_county_government");
  });
});

describe("NBI_MERGED_GOVERNMENTS", () => {
  it("has well-formed, unique counties and places", () => {
    const all = Object.values(NBI_MERGED_GOVERNMENTS);
    expect(new Set(all.map((m) => m.county)).size).toBe(all.length);
    for (const m of all) {
      expect(m.county).toMatch(/^\d{5}$/);
      for (const p of m.places) expect(p).toMatch(/^\d{5}$/);
    }
  });
});

const run = (bridges: NbiBridge[]) => {
  const a = new BridgeAggregator(GOVS, PLACE_COUNTIES);
  bridges.forEach((b) => a.add(b));
  return a;
};
const times = (n: number, b: NbiBridge) => Array.from({ length: n }, () => b);

describe("BridgeAggregator", () => {
  it("counts conditions, closures and inspection years", () => {
    const a = run([
      bridge("36103", "0", "2"),
      bridge("36103", "0", "2", { condition: "F", inspected: 2022 }),
      bridge("36103", "0", "2", { condition: "P", closed: true, inspected: null }),
    ]);
    expect(a.governments()).toEqual({ "1": [3, 1, 1, 1, 1, 2022, 2024] });
    expect(a.report()).toMatchObject({ bridges: 3, matched: 3 });
    expect(Object.keys(a.report().unmatched)).toEqual(Object.keys(NBI_UNMATCHED_REASONS));
  });

  it("gives null years when no date is readable", () => {
    const a = run([bridge("36103", "0", "2", { inspected: null })]);
    expect(a.governments()["1"]).toEqual([1, 1, 0, 0, 0, null, null]);
  });

  it("holds a government that is probably missing more than a tenth of its bridges", () => {
    const riverhead = bridge("36103", "61984", "3");
    const lost = bridge("36103", "00000", "3");
    // One lost in ten: a total. Two lost in eleven: held as a minimum, with the towns that matched none.
    expect(run([...times(9, riverhead), lost]).governments()["4"]?.[0]).toBe(9);
    const a = run([...times(9, riverhead), lost, lost]);
    expect(a.governments()["4"]?.[0]).toBe(9);
    expect(a.held()).toEqual(["2", "3", "4", "14"]);
  });

  it("does not hold a big city for a few bridges lost in a neighboring county", () => {
    const surprise = times(50, bridge("04013", "71510", "4"));
    const next = [bridge("04007", "71510", "4"), bridge("04007", "00000", "4")];
    expect(run([...surprise, ...next]).held()).toEqual([]);
  });

  it("holds both governments of a same-name pair the file leaves unclear", () => {
    const a = run([...times(30, bridge("36103", "68473", "3")), bridge("36103", "68462", "3")]);
    expect(a.held()).toEqual(["2", "3"]);
    expect(Object.keys(a.governments())).toEqual(["2"]);
  });

  it("treats Connecticut as one area, because its county codes changed", () => {
    expect(run([bridge("09003", "00000", "4")]).held()).toEqual(["11", "12"]);
  });
});

describe("bridgeFacts", () => {
  const bundle = {
    governments: { "1": [3, 1, 1, 1, 1, 2022, 2024], "7": [2, 2, 0, 0, 0, 2024, 2024] },
    held: ["2", "7"],
  } as unknown as BridgeBundle;
  const facts = (gid: string, state: string, gov_type: string) =>
    bridgeFacts(bundle, { id: gid, state, gov_type }).status;

  it("separates a total, a minimum, a held government, a state's own codes and no match", () => {
    expect(facts("1", "NY", "county")).toBe("total");
    expect(facts("7", "VA", "municipal")).toBe("partial");
    expect(facts("2", "NY", "township")).toBe("held");
    expect(facts("10", "IL", "municipal")).toBe("state_place_codes");
    expect(facts("9", "IL", "county")).toBe("none");
    expect(facts("constructor", "NY", "township")).toBe("none");
  });
});
