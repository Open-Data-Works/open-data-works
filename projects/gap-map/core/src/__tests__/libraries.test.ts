import { describe, expect, it } from "vitest";
import {
  buildLibraries,
  libraryAnswer,
  libraryMatcher,
  parseLibraryRow,
  type LibraryGovernment,
  type LibraryRow,
} from "../libraries.js";

const gov = (
  id: string,
  name: string,
  state: string,
  code: string,
  county: string,
  population = 1000,
) =>
  ({
    id,
    name,
    gov_type: /^COUNTY/.test(name)
      ? "county"
      : /^(CITY|VILLAGE|BOROUGH)/.test(name)
        ? "municipal"
        : "township",
    state,
    fips_state: code.slice(0, 2),
    fips_county: code.slice(2, 5),
    fips_place: code.slice(5),
    county,
    population,
  }) satisfies LibraryGovernment;
const row = (name: string, more: Partial<LibraryRow> = {}): LibraryRow => ({
  key: name,
  state: "IL",
  name,
  city: "ELM",
  county: "ASH",
  basis: "CI",
  public_library: true,
  start: "",
  end: "",
  outlets: [1, 0, 0],
  visits_estimated: false,
  area_type: "PLACE",
  area_code: "1711111",
  numbers: {
    visits: 5,
    lent: 5,
    digital: 5,
    cards: 5,
    hours: 5,
    spent: 5,
    local: 5,
    served: 1000,
  },
  ...more,
});

const GOVS = [
  gov("1", "CITY OF ELM", "IL", "1700111111", "ASH"),
  gov("2", "TOWNSHIP OF ELM", "IL", "1700122222", "ASH"),
  gov("3", "CITY OF OAK CITY", "IL", "1700133333", "ASH"),
  gov("4", "COUNTY OF ASH", "IL", "1700199001", "ASH"),
  gov("5", "TOWN OF DENNIS", "MA", "2500116775", "BARNSTABLE"),
  gov("6", "CITY OF ANSONIA", "CT", "0914001150", "NAUGATUCK VALLEY"),
  gov("7", "TOWN OF BETHEL", "CT", "0919004720", "WESTERN CONNECTICUT"),
  gov("8", "CITY OF PINE HILLS", "IL", "1700144444", "ASH", 9000),
  gov("9", "CITY OF PINE", "IL", "1700155555", "ASH"),
  gov("10", "TOWNSHIP OF MILAN", "MI", "2611554000", "MONROE"),
  gov("11", "CITY OF MILAN", "MI", "2616153980", "WASHTENAW", 6000),
  gov("12", "COUNTY OF BIRCH", "IL", "1700399003", "BIRCH"),
];
const match = libraryMatcher(GOVS);
const id = (r: LibraryRow) => {
  const m = match(r);
  return m.government_id ?? m.reason;
};

describe("reading the file", () => {
  it("keeps a report, and never takes a survey estimate or a missing number for one", () => {
    expect(libraryAnswer("1200", "R_24")).toBe(1200);
    expect(libraryAnswer("0", "R_24")).toBe(0);
    expect(libraryAnswer("1200", "E_24")).toBe(1200);
    for (const flag of ["IQ24", "IG23", "IT24", "", "H_24"])
      expect(libraryAnswer("1200", flag)).toBe("estimated");
    expect(libraryAnswer("-1", "U_24")).toBe("missing");
    expect(libraryAnswer("-9", "H_24")).toBe("missing");
    expect(libraryAnswer("", "R_24")).toBe("missing");
    expect(libraryAnswer("-3", "U_24")).toBe("closed");
  });

  it("reads a row by its column names", () => {
    const r = parseLibraryRow(
      (c) =>
        ({
          LIBNAME: "ELM ",
          C_FSCS: "Y",
          ENDDATE: "06/30/2024",
          VISITRPT: "ES",
          CENTLIB: "0",
          BRANLIB: "2",
          BKMOB: "0",
        })[c as string] ?? "",
    );
    expect(r).toMatchObject({ name: "ELM", end: "2024-06-30", start: "", outlets: [0, 2, 0] });
    expect(r.visits_estimated).toBe(true);
    const closed = parseLibraryRow((c) => (/LIB$|^BKMOB$/.test(c) ? "-3" : ""));
    expect(closed.outlets).toBeNull();
  });
});

describe("whose library it is", () => {
  it("takes a city's library when the basis, the code and the name agree", () => {
    expect(id(row("ELM PUBLIC LIBRARY"))).toBe("1");
    expect(id(row("CARNEGIE LIBRARY"))).toBe("1");
    expect(id(row("OAK LIBRARY", { city: "OAK", area_code: "1733333" }))).toBe("3");
  });

  it("does not trust the code alone: it says whom the library serves", () => {
    const oak = { city: "OAK", area_type: "PLACE", area_code: "1711111" };
    expect(id(row("OAK CITY PUBLIC LIBRARY", oak))).toBe("3");
    expect(id(row("CARNEGIE LIBRARY", { ...oak, city: "PINE" }))).toBe("no agreement");
  });

  it("never puts a district, a nonprofit or a joint library under one government", () => {
    for (const basis of ["LD", "SD", "NP", "MJ", "CC", "NL", "OT"])
      expect(id(row("ELM PUBLIC LIBRARY", { basis }))).toBe("basis");
    expect(id(row("ELM LIBRARY ASSOC."))).toBe("private name");
    expect(id(row("ELM DISTRICT LIBRARY"))).toBe("other level");
    expect(id(row("ELM PUBLIC LIBRARY", { public_library: false }))).toBe("definition");
  });

  it("holds a library back when a city and a township share the name and no place code decides", () => {
    const town = { area_type: "COUNTY SUBDIVISION", area_code: "1700122222" };
    expect(id(row("ELM PUBLIC LIBRARY", town))).toBe("namesake");
    expect(id(row("ELM PUBLIC LIBRARY", { area_type: "OTHER", area_code: "" }))).toBe("namesake");
    expect(id(row("ELM TOWNSHIP LIBRARY", town))).toBe("2");
  });

  it("does not take a longer name for a shorter one, or two governments for one", () => {
    const at = { area_type: "COUNTY SUBDIVISION", area_code: "1700155555" };
    expect(id(row("PINE HILLS PUBLIC LIBRARY", { ...at, city: "PINE" }))).toBe("named for another");
    expect(id(row("PINE PUBLIC LIBRARY", { ...at, city: "PINE" }))).toBe("9");
    expect(id(row("PINE+ELM LIBRARY", { ...at, city: "PINE" }))).toBe("several");
    expect(id(row("ELM AND ASH CO LIBRARY"))).toBe("other level");
  });

  it("does not give a township the library of a city of its name in the next county", () => {
    const at = {
      state: "MI",
      city: "MILAN",
      county: "MONROE",
      area_type: "MULTI-COUNTY SUBDIVISION",
      area_code: "",
    };
    const serves = (served: number) => ({ ...row("").numbers, served });
    expect(id(row("MILAN PUBLIC LIBRARY", { ...at, numbers: serves(19_333) }))).toBe("namesake");
    expect(id(row("MILAN PUBLIC LIBRARY", { ...at, numbers: serves(1_100) }))).toBe("10");
  });

  it("holds a library back when the people it serves are not the government's", () => {
    const serves = (served: number) => ({ ...row("").numbers, served });
    const wrongCode = { city: "PINE", area_code: "1799999" };
    expect(id(row("PINE LIBRARY", { ...wrongCode, numbers: serves(1_500) }))).toBe("9");
    expect(id(row("PINE LIBRARY", { ...wrongCode, numbers: serves(7_000) }))).toBe("other area");
    expect(id(row("CARNEGIE LIBRARY", { numbers: serves(200) }))).toBe("other area");
    // A city may serve the country around it.
    expect(id(row("ELM PUBLIC LIBRARY", { numbers: serves(9_000) }))).toBe("1");
  });

  it("holds back a library named for a village inside the town", () => {
    const at = {
      state: "MA",
      county: "BARNSTABLE",
      area_type: "COUNTY SUBDIVISION",
      area_code: "2500116775",
    };
    const port = "DENNIS PORT"; // pr-gate: allow (a village, not a person)
    expect(id(row("DENNIS PUBLIC LIBRARY", { ...at, city: port }))).toBe("5");
    expect(id(row("SOUTH DENNIS LIBRARY", { ...at, city: "SOUTH DENNIS" }))).toBe(
      "named for another",
    );
  });

  it("finds Connecticut's towns under the old county codes", () => {
    const at = { state: "CT", area_type: "COUNTY SUBDIVISION" };
    expect(
      id(
        row("ANSONIA LIBRARY", {
          ...at,
          city: "ANSONIA",
          county: "NEW HAVEN",
          area_code: "0900901220",
        }),
      ),
    ).toBe("6");
    expect(
      id(
        row("BETHEL LIBRARY", {
          ...at,
          city: "BETHEL",
          county: "FAIRFIELD",
          area_code: "0900104720",
        }),
      ),
    ).toBe("7");
  });

  it("gives a county its library, not one named for a city in it", () => {
    const at = { basis: "CO", area_type: "COUNTY", area_code: "17001" };
    expect(id(row("ASH COUNTY LIBRARY", at))).toBe("4");
    expect(id(row("CARNEGIE LIBRARY", at))).toBe("4");
    expect(id(row("ELM PUBLIC LIBRARY", at))).toBe("named for another");
    expect(id(row("CARNEGIE LIBRARY", { ...at, area_type: "PLACE" }))).toBe("no agreement");
    expect(id(row("ASH COUNTY DISTRICT LIBRARY", at))).toBe("other level");
    expect(id(row("ASH-BIRCH COUNTY LIBRARY", at))).toBe("several");
    const few = { ...at, numbers: { ...row("").numbers, served: 100 } };
    expect(id(row("CARNEGIE LIBRARY", few))).toBe("other area");
    expect(id(row("ASH COUNTY LIBRARY", few))).toBe("4");
  });

  it("shows no county total when one of its libraries is not clearly the county's", () => {
    const at = { basis: "CO", area_type: "COUNTY", area_code: "17001" };
    const two = [row("ASH COUNTY LIBRARY", at), row("CARNEGIE LIBRARY", at)];
    expect(buildLibraries(two, GOVS).governments).toEqual({});
    two[1] = row("ASH COUNTY ELM LIBRARY", at);
    expect(buildLibraries(two, GOVS).governments["4"]).toHaveLength(2);
  });
});
