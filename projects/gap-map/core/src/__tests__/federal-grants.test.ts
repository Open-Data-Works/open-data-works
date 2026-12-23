import { describe, expect, it } from "vitest";
import {
  GRANT_NAME_ALIASES,
  GrantAggregator,
  createGrantMatcher,
  grantFacts,
  parseGrantRecord,
  type GrantBundle,
  type GrantGovernment,
  type GrantRow,
} from "../federal-grants.js";

const gov = (
  id: string,
  name: string,
  gov_type: GrantGovernment["gov_type"],
  state: string,
  fips_state: string,
  fips_county: string,
): GrantGovernment => ({ id, name, gov_type, state, fips_state, fips_county });

const GOVS = [
  gov("1", "COUNTY OF KING", "county", "WA", "53", "033"),
  gov("2", "CITY OF CHICAGO", "municipal", "IL", "17", "031"),
  gov("3", "CITY OF AUSTIN", "municipal", "TX", "48", "453"),
  gov("4", "COUNTY OF FLOYD", "county", "KY", "21", "071"),
  gov("5", "TOWN OF SOUTHAMPTON", "township", "NY", "36", "103"),
  gov("6", "VILLAGE OF SOUTHAMPTON", "municipal", "NY", "36", "103"),
  gov("7", "CITY OF LA VERNE", "municipal", "CA", "06", "037"),
  gov("8", "COUNTY OF BALDWIN", "county", "AL", "01", "003"),
  gov("9", "TOWNSHIP OF YORK", "township", "OH", "39", "103"),
  gov("10", "TOWNSHIP OF YORK", "township", "OH", "39", "149"),
  gov("11", "CITY OF OCEAN CITY", "municipal", "MD", "24", "047"),
  gov("12", "PARISH OF ACADIA", "county", "LA", "22", "001"),
  gov("14", "CITY OF EGEGIK", "municipal", "AK", "02", "164"),
  gov("15", "CITY OF COLLEGE STATION", "municipal", "TX", "48", "041"),
  gov("16", "COUNTY OF INDIAN RIVER", "county", "FL", "12", "061"),
  gov("17", "CITY OF OGDEN", "municipal", "UT", "49", "057"),
  gov("18", "CITY OF CEDAR CITY", "municipal", "UT", "49", "021"),
  gov("19", "TOWNSHIP OF SUPERIOR", "township", "MI", "26", "033"),
  gov("20", "CHARTER TOWNSHIP OF SUPERIOR", "township", "MI", "26", "161"),
  gov("21", "CITY OF ST ANTHONY", "municipal", "MN", "27", "145"),
  gov("22", "CITY OF ST ANTHONY VILLAGE", "municipal", "MN", "27", "053"),
  gov("23", "CITY OF SOUTHBRIDGE TOWN", "municipal", "MA", "25", "027"),
  gov("24", "TOWN OF TOWN CREEK", "municipal", "AL", "01", "079"),
  gov("124214", "CITY OF WASHINGTON DC", "municipal", "DC", "11", "001"),
  gov("13", "CITY OF OAKLAND", "municipal", "CA", "06", "001"),
];
const match = createGrantMatcher(GOVS);
const id = (name: string, state: string, county: string, types = "C", parent = "") =>
  match({ name, parent, state, county, business_types: types }).government_id;

describe("createGrantMatcher", () => {
  it.each([
    ["CITY OF AUSTIN", "TX", "48453", "3"],
    ["AUSTIN, CITY OF", "TX", "48453", "3"],
    ["AUSTIN CITY OF", "TX", "48453", "3"],
    ["CITY OF AUSTIN (INC)", "TX", "48453", "3"],
    ["CITY OF AUSTIN AVIATION DEPARTMENT", "TX", "48453", "3"],
    ["PORT DEPARTMENT OF THE CITY OF OAKLAND", "CA", "06001", "13"],
    ["KING COUNTY", "WA", "53033", "1"],
    ["KING COUNTY OF WASHINGTON", "WA", "53033", "1"],
    ["KING COUNTY METRO TRANSIT", "WA", "53033", "1"],
    ["FLOYD COUNTY FISCAL COURT", "KY", "21071", "4"],
    ["BOARD OF SUPERVISORS OF FLOYD COUNTY", "KY", "21071", "4"],
    ["CITY OF LAVERNE", "CA", "06037", "7"],
    ["MAYOR AND CITY COUNCIL OF OCEAN CITY", "MD", "24047", "11"],
    ["ACADIA PARISH POLICE JURY", "LA", "22001", "12"],
    ["CITY OF COLLEGE STATION", "TX", "48041", "15"],
    ["INDIAN RIVER COUNTY", "FL", "12061", "16"],
    ["TOWN OF SOUTHBRIDGE", "MA", "25027", "23"],
    ["SOUTHBRIDGE TOWN OFFICES", "MA", "25027", "23"],
    ["COUNTY KING", "WA", "53033", "1"],
    ["SUPERIOR CHARTER TWP", "MI", "26161", "20"],
    ["CHARTER TWP SUPERIOR", "MI", "26161", "20"],
    ["BOARD OF COUNTY COMMISSIONERS, FLOYD COUNTY, KENTUCKY", "KY", "21071", "4"],
    ["FLOYD COUNTY BOARD OF COMMISIONERS", "KY", "21071", "4"],
    ["FLOYD CNTY BOARD OF COMMISS", "KY", "21071", "4"],
    ["OGDEN CITY CORPORATION", "UT", "49057", "17"],
    ["CEDAR CITY CORP", "UT", "49021", "18"],
    ["CITY OF OGDEN A MUNICIPAL CORPORATION", "UT", "49057", "17"],
    ["BOARD OF COUNTY COMMISSIONERS, FLOYD COUNTY", "KY", "21071", "4"],
    ["KING COUNTY HUMAN SERVICES AGENCY", "WA", "53033", "1"],
    ["DISTRICT OF COLUMBIA, GOVERNMENT OF", "DC", "11001", "124214"],
  ])("reads %s", (name, state, county, want) => {
    expect(id(name, state, county)).toBe(want);
  });

  it.each([
    ["AUSTIN INDEPENDENT SCHOOL DISTRICT", "TX", "48453"],
    ["HOUSING AUTHORITY OF THE CITY OF AUSTIN", "TX", "48453"],
    ["KING COUNTY REGIONAL HOMELESSNESS AUTHORITY", "WA", "53033"],
    ["HABITAT FOR HUMANITY OF KING COUNTY", "WA", "53033"],
    ["KING COUNTY AIRPORT BOARD", "WA", "53033"],
    ["KING COUNTY PLANNING COMMISSION", "WA", "53033"],
    ["YORK TOWNSHIP FIRE DEPARTMENT", "OH", "39103"],
    ["ACADIA PARISH SHERIFFS OFFICE", "LA", "22001"],
    ["DEPARTMENT OF PUBLIC SAFETY", "TX", "48453"],
    ["KING COUNTY HEALTH SERVICES INC", "WA", "53033"],
    ["AUSTIN CITY COUNTY HEALTH DEPARTMENT", "TX", "48453"],
    ["FAMILY SERVICES OF KING COUNTY", "WA", "53033"],
    ["COMMUNITY SERVICES OF KING COUNTY, INCORPORATED", "WA", "53033"],
    ["KING COUNTY COMMUNITY ACTION AGENCY", "WA", "53033"],
    ["COLLEGE STATION INDEPENDENT SCHOOL DISTRICT", "TX", "48041"],
    ["UNIVERSITY OF THE DISTRICT OF COLUMBIA", "DC", "11001"],
    ["EGEGIK VILLAGE", "AK", "02164"],
  ])("leaves %s out", (name, state, county) => {
    expect(id(name, state, county)).toBeNull();
  });

  it("uses the county for a name two governments share, and never guesses without it", () => {
    expect(id("YORK TOWNSHIP", "OH", "39149")).toBe("10");
    expect(id("YORK TOWNSHIP", "OH", "39001")).toBeNull();
    expect(id("TOWN OF SOUTHAMPTON", "NY", "36103")).toBe("5");
    expect(id("VILLAGE OF SOUTHAMPTON", "NY", "36103")).toBe("6");
  });

  it("takes a department without the word city only from a self-declared city", () => {
    expect(id("OGDEN MUNICIPAL AIRPORT", "UT", "49057", "C")).toBe("17");
    expect(id("OGDEN POLICE DEPARTMENT", "UT", "49057", "C")).toBe("17");
    expect(id("OGDEN MUNICIPAL AIRPORT", "UT", "49057", "D")).toBeNull();
    expect(id("OGDEN MUNICIPAL AIRPORT", "UT", "49021", "C")).toBeNull();
    expect(id("OGDEN FIRE DEPARTMENT", "UT", "49057", "C")).toBeNull();
    expect(id("OGDEN INTERNATIONAL AIRPORT", "UT", "49057", "C")).toBeNull();
    expect(id("OGDEN REGIONAL AIRPORT", "UT", "49057", "C")).toBeNull();
    expect(id("AIRPORT", "UT", "49057", "C")).toBeNull();
  });

  it("uses the parent to settle a department that could be a charity", () => {
    expect(id("KING COUNTY SOCIAL SERVICES", "WA", "53033", "X")).toBeNull();
    expect(id("KING COUNTY SOCIAL SERVICES", "WA", "53033", "X", "KING, COUNTY OF")).toBe("1");
    // One that keeps its own books is not the county, whoever its parent is.
    for (const own of ["KING COUNTY HEALTH SYSTEM", "KING COUNTY FAMILY HEALTH SERVICES"])
      expect(id(own, "WA", "53033", "X", "KING, COUNTY OF"), own).toBeNull();
    const housing = "KING COUNTY HOUSING & COMMUNITY DEVELOPMENT";
    expect(id(housing, "WA", "53033", "X", "KING, COUNTY OF")).toBe("1");
    // A clinic that lists itself as its own parent proves nothing.
    const clinic = "KING COUNTY HEALTH AND DENTISTRY";
    expect(id(clinic, "WA", "53033", "X", clinic)).toBeNull();
    // Recorded parents are often wrong, so a government's own full name wins: Pueblo's transit,
    // airport and block grants list its housing authority as the parent.
    const authority = "HOUSING AUTHORITY OF THE CITY OF AUSTIN";
    expect(id("CITY OF AUSTIN", "TX", "48453", "C", authority)).toBe("3");
  });

  it("reads COUNTY KING only from a local government, and never a company", () => {
    expect(id("COUNTY KING", "WA", "53033", "X")).toBeNull();
    expect(id("CITY AUSTIN INC", "TX", "48453", "M")).toBeNull();
    expect(id("CITY AUSTIN", "TX", "48453", "M")).toBeNull();
    // The place's own name starts with the word.
    expect(id("TOWN CREEK TOWN", "AL", "01079", "C")).toBe("24");
  });

  it("does not read a county airport's board as the county", () => {
    const board = "BOARD OF COMMISSIONERS OF FLOYD COUNTY AIRPORT";
    expect(id(board, "KY", "21071", "B")).toBeNull();
  });

  it("takes a county office recorded under a state type", () => {
    expect(id("KING COUNTY OFFICE OF HUMAN RIGHTS", "WA", "53033", "A")).toBe("1");
  });

  it("does not move money to a namesake in another county", () => {
    expect(id("SUPERIOR TOWNSHIP OF", "MI", "26161")).toBe("20");
    expect(id("SUPERIOR TOWNSHIP OF", "MI", "26033")).toBe("19");
    expect(id("CITY OF SAINT ANTHONY", "MN", "27053")).toBeNull();
    expect(id("CITY OF SAINT ANTHONY", "MN", "27145")).toBe("21");
  });

  it("finds a city whose address is in another county, but not in another state", () => {
    expect(id("CITY OF CHICAGO", "IL", "17167")).toBe("2");
    expect(id("CITY OF CHICAGO", "IN", "18089")).toBeNull();
  });

  it("uses the parent only when the recipient's own name says nothing", () => {
    expect(id("CHICAGO DEPARTMENT OF TRANSPORTATION", "IL", "17031", "C", "CITY OF CHICAGO")).toBe(
      "2",
    );
    expect(id("CHICAGO HOUSING AUTHORITY", "IL", "17031", "C", "CITY OF CHICAGO")).toBeNull();
    for (const name of [
      "CHICAGO HOUSING COMMISSION",
      "CHICAGO HOUSING AUTHORUTY",
      "CHICAGO WATER SYSTEM",
      "CHICAGO SCENE, INC.",
      "CHICAGO AREA HEALTH NETWORK",
    ])
      expect(id(name, "IL", "17031", "C", "CITY OF CHICAGO"), name).toBeNull();
    expect(id("CITY OF CHICAGO HOUSING", "IL", "17031", "C", "CITY OF CHICAGO")).toBe("2");
    expect(id("SPRINGFIELD CLINIC", "IL", "17031", "C", "CHICAGO SCHOOL DISTRICT")).toBeNull();
  });

  it("does not trust the recipient type alone, either way", () => {
    // HUD block grants record cities as "other" or nothing.
    expect(id("CITY OF AUSTIN", "TX", "48453", "X")).toBe("3");
    expect(id("KING COUNTY", "WA", "53033", "")).toBe("1");
    // A school system under the county's bare name, a city that files as a school system.
    expect(id("BALDWIN COUNTY", "AL", "01003", "G")).toBeNull();
    expect(id("COUNTY OF BALDWIN", "AL", "01003", "G")).toBe("8");
    expect(id("CITY OF AUSTIN", "TX", "48453", "M")).toBe("3");
    expect(id("KING COUNTY", "WA", "53033", "M")).toBe("1");
    expect(id("KING COUNTY HEALTH DEPARTMENT", "WA", "53033", "M")).toBeNull();
    expect(id("KING COUNTY LEGAL SERVICES", "WA", "53033", "X")).toBeNull();
    expect(id("KING COUNTY HEALTH DEPARTMENT", "WA", "53033", "X")).toBe("1");
  });

  it("writes every alias the way names are read", () => {
    for (const key of Object.keys(GRANT_NAME_ALIASES))
      expect(key).toMatch(/^[A-Z]{2}\|[A-Z]+( [A-Z]+)*$/);
  });
});

const row = (over: Partial<GrantRow>): GrantRow => ({
  key: `k${++n}`,
  award: "a1",
  uei: "U1",
  cents: 100_00,
  name: "CITY OF AUSTIN",
  parent: "",
  state: "TX",
  county: "48453",
  program: "20.106",
  program_title: "AIRPORT IMPROVEMENT PROGRAM",
  agency: "Department of Transportation",
  business_types: "C",
  ...over,
});
let n = 0;
const run = (...rows: GrantRow[]) => {
  const agg = new GrantAggregator(GOVS);
  rows.forEach((r) => agg.learn(r));
  const how = rows.map((r) => agg.add(r));
  return { agg, how };
};

describe("GrantAggregator", () => {
  it("nets cuts, counts each award once and names the largest programs", () => {
    const { agg } = run(
      row({ cents: 500_00 }),
      row({ cents: -200_40 }),
      row({ award: "a2", program: "14.218", program_title: "CDBG", cents: 900_00 }),
      row({ award: "a3", program: "97.044", cents: -50_00 }),
    );
    expect(agg.governments()).toEqual({
      "3": [
        1150,
        3,
        [
          ["14.218", 900],
          ["20.106", 300],
        ],
      ],
    });
    expect(Object.keys(agg.programs())).toEqual(["14.218", "20.106"]);
    expect(agg.inParts()).toEqual([]);
  });

  it("lets a row with an unclear type follow its recipient id, wherever it comes in the file", () => {
    const { agg, how } = run(
      row({ name: "AUSTIN", business_types: "M", cents: 1_00 }),
      row({ cents: 2_00 }),
      row({ name: "AUSTIN HOUSING AUTHORITY", cents: 4_00 }),
    );
    expect(how.map((m) => m.government_id)).toEqual(["3", "3", null]);
    expect(agg.governments()["3"]![0]).toBe(3);
  });

  it("does not follow an id that named two governments", () => {
    const { how } = run(
      row({}),
      row({ name: "CITY OF OAKLAND", state: "CA", county: "06001" }),
      row({ name: "AUSTIN", business_types: "M" }),
    );
    expect(how.map((m) => m.government_id)).toEqual(["3", "13", null]);
  });

  it("refuses the same row twice, and lists governments with more than one recipient id", () => {
    const one = row({});
    expect(() => run(one, one)).toThrow(/twice/);
    const { agg } = run(row({}), row({ uei: "U2", name: "CITY OF AUSTIN POLICE DEPARTMENT" }));
    expect(agg.inParts()).toEqual(["3"]);
  });
});

describe("parseGrantRecord", () => {
  const record: Record<string, string> = {
    assistance_transaction_unique_key: "t1",
    action_date: "2024-10-01",
    assistance_type_code: "04",
    federal_action_obligation: "-12.345",
  };
  const parse = (over: Record<string, string> = {}) =>
    parseGrantRecord((c) => ({ ...record, ...over })[c] ?? "", 2025);
  it("reads an amount in cents", () => {
    expect(parse().cents).toBe(-1234);
    expect(parse({ action_date: "2025-09-30" }).key).toBe("t1");
  });
  it("refuses a row of another year, a loan, and a missing amount", () => {
    expect(() => parse({ action_date: "2025-10-01" })).toThrow(/fiscal year 2025/);
    expect(() => parse({ assistance_type_code: "07" })).toThrow(/not a grant/);
    expect(() => parse({ federal_action_obligation: "" })).toThrow(/amount/);
  });
});

describe("grantFacts", () => {
  const bundle = {
    programs: { "20.106": ["AIRPORTS", "DOT"] },
    governments: { "1": [500, 2, [["20.106", 500]]], "2": [0, 1, []], "3": [-9, 1, []] },
  } as unknown as GrantBundle;
  it("gives every matched total, zero and below too, and keeps not matched apart from zero", () => {
    expect(grantFacts(bundle, "1")).toEqual({
      status: "total",
      dollars: 500,
      awards: 2,
      top: [{ title: "AIRPORTS", dollars: 500 }],
    });
    expect(grantFacts(bundle, "2")).toMatchObject({ status: "total", dollars: 0 });
    expect(grantFacts(bundle, "3")).toMatchObject({ status: "total", dollars: -9 });
    expect(grantFacts(bundle, "4").status).toBe("none");
    expect(grantFacts(bundle, "toString").status).toBe("none");
  });
});
