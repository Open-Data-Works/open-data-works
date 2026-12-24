import { describe, expect, it } from "vitest";
import { NUMBER_DATASETS, NO_TAX_LINE } from "../numbers.js";
import {
  NUMBER_CHECKS,
  alteredAnswersThatPass,
  numbersDrawRows,
  numbersDrawSql,
  numbersSample,
  questionLeaks,
  shownNumbers,
} from "../numbers-check.js";
import {
  PROPERTY_TAX_ROWS_SOURCE,
  TAX_STATES,
  isTaxHeader,
  parseCtTax,
  parseIaTax,
  parseMnTax,
  parseNyTax,
  parseTxCityTax,
  parseTxCountyTax,
  taxEntries,
  taxHeaderStack,
  taxRowPlace,
  taxJumped,
  txCountyNumbers,
  type PropertyTaxBundle,
  type TaxRow,
  type TaxStateCode,
} from "../property-tax.js";
import { stateFileRowLines, stateFileTable } from "../state-file-rows.js";
import {
  STATE_FILE_FIPS,
  StateFileMatcher,
  cellNumber,
  joinStateFile,
  looksLikeStateFile,
  tableAt,
  type SheetValues,
  type StateFileGovernment,
  type StateFileKind,
} from "../state-file-match.js";

import { migratedD1 } from "./sqlite-d1.js";

// Every government, place and figure below is made up, or a real name with made-up figures.
let next = 100_001;
function gov(
  state: string,
  name: string,
  gov_type: string,
  county: string,
  fips_county: string,
  fips_place = "00001",
): StateFileGovernment {
  return {
    id: String(next++),
    name,
    gov_type,
    fips_state: STATE_FILE_FIPS[state]!,
    fips_county,
    fips_place,
    county_name: county,
  };
}
const place = (state: string, kind: StateFileKind, name: string, county: string | null = null) => ({
  state,
  kind,
  name,
  county,
  year: 2025,
});
const idOf = (govs: StateFileGovernment[], name: string) => govs.find((g) => g.name === name)!.id;

describe("which government a state file means", () => {
  const govs = [
    gov("TX", "COUNTY OF GREGG", "county", "GREGG", "183"),
    gov("TX", "COUNTY OF RED RIVER", "county", "RED RIVER", "387"),
    gov("TX", "COUNTY OF UPSHUR", "county", "UPSHUR", "459"),
    gov("TX", "CITY OF CLARKSVILLE", "municipal", "RED RIVER", "387", "15112"),
    gov("TX", "CITY OF GLADEWATER", "municipal", "GREGG", "183", "29672"),
    gov("TX", "VILLAGE OF HILL COUNTRY", "municipal", "GREGG", "183", "33968"),
    gov("NY", "TOWN OF GREEN", "township", "ALDER", "001"),
    gov("NY", "VILLAGE OF GREEN", "municipal", "ALDER", "001", "2"),
    gov("NY", "TOWN OF GREEN", "township", "BIRCH", "003"),
    gov("CT", "TOWN OF GROTON", "township", "NEW LONDON", "011"),
    gov("CT", "CITY OF GROTON", "municipal", "NEW LONDON", "011", "3"),
    gov("CA", "CITY OF REDWOOD", "municipal", "SAN MATEO", "081", "4"),
    gov("PA", "CITY OF OIL CITY", "municipal", "VENANGO", "121", "5"),
    gov("CA", "CITY OF TWIN", "municipal", "ONE", "001", "6"),
    gov("CA", "TOWN OF TWIN", "municipal", "TWO", "003", "7"),
    gov("TX", "CITY OF COLORADO CITY", "municipal", "UPSHUR", "459", "16120"),
  ];
  // Gladewater, listed in Gregg County, also reaches into Upshur County.
  const m = new StateFileMatcher(govs, new Set(["4845929672"]));
  const id = (p: ReturnType<typeof place>) => {
    const r = m.match(p);
    return "id" in r ? govs.find((g) => g.id === r.id)!.name : r.reason;
  };

  it("refuses the only one of a name when the file puts it in another county", () => {
    // Gregg County's Clarksville is Clarksville City, not the one in Red River County.
    expect(id(place("TX", "MUNICIPAL", "Clarksville", "Gregg"))).toBe("other_county");
    expect(id(place("TX", "MUNICIPAL", "Clarksville", "Red River"))).toBe("CITY OF CLARKSVILLE");
  });

  it("takes a city in a second county only where Census says it reaches", () => {
    expect(id(place("TX", "MUNICIPAL", "Gladewater", "Upshur County"))).toBe("CITY OF GLADEWATER");
    expect(id(place("TX", "MUNICIPAL", "Gladewater", "Red River"))).toBe("other_county");
  });

  it("keeps a town, a village and a town of another county apart", () => {
    const town = m.match(place("NY", "TOWN", "Green", "Birch"));
    expect(town).toEqual({ id: govs[8]!.id });
    expect(m.match(place("NY", "TOWN", "Green", "Alder"))).toEqual({ id: govs[6]!.id });
    expect(id(place("NY", "VILLAGE", "Green", "Alder"))).toBe("VILLAGE OF GREEN");
    expect(id(place("NY", "TOWN", "Green"))).toBe("unclear");
  });

  it("prefers the word the file uses", () => {
    expect(id(place("CT", "TOWN", "Groton"))).toBe("TOWN OF GROTON");
    expect(id(place("CT", "CITY", "GROTON"))).toBe("CITY OF GROTON");
  });

  it("does not take a village for a town, except Connecticut's towns that became cities", () => {
    const own = [
      gov("NY", "VILLAGE OF TUXEDO", "municipal", "ORANGE", "071"),
      gov("CT", "CITY OF BRISTOL", "municipal", "X", "003"),
      gov("MN", "TOWN OF CAMBRIDGE", "township", "ISANTI", "059"),
      gov("PA", "MUNICIPALITY OF MONROEVILLE", "municipal", "ALLEGHENY", "003"),
    ];
    const x = new StateFileMatcher(own, new Set());
    expect(x.match(place("NY", "TOWN", "Tuxedo", "Orange"))).toEqual({ reason: "none" });
    expect(x.match(place("CT", "TOWN", "Bristol"))).toEqual({ id: own[1]!.id });
    expect(x.match(place("MN", "TOWNSHIP", "Cambridge", "Isanti"))).toEqual({ id: own[2]!.id });
    expect(x.match(place("PA", "BOROUGH", "Monroeville", "Allegheny"))).toEqual({ id: own[3]!.id });
  });

  it("reads City and Village as a name or as a kind, only when the words agree", () => {
    expect(id(place("CA", "MUNICIPAL", "Redwood City"))).toBe("CITY OF REDWOOD");
    expect(id(place("CA", "MUNICIPAL", "Redwood Village"))).toBe("none");
    expect(id(place("TX", "MUNICIPAL", "Hill Country Village", "Gregg"))).toBe(
      "VILLAGE OF HILL COUNTRY",
    );
    expect(id(place("TX", "MUNICIPAL", "Colorado", "Upshur"))).toBe("CITY OF COLORADO CITY");
    expect(id(place("TX", "MUNICIPAL", "Colorado", "Gregg"))).toBe("other_county");
    expect(id(place("PA", "CITY", "OIL", "Venango"))).toBe("CITY OF OIL CITY");
  });

  it("never guesses between two, or across states", () => {
    expect(id(place("CA", "MUNICIPAL", "Twin"))).toBe("unclear");
    expect(id(place("IA", "MUNICIPAL", "Clarksville"))).toBe("none");
  });

  it("refuses two places of one year on one government, not two spellings over the years", () => {
    const both = [
      place("CA", "MUNICIPAL", "Redwood"),
      { ...place("CA", "MUNICIPAL", "Redwood City"), year: 2025 },
    ];
    expect([...joinStateFile(m, both).values()]).toEqual([
      { reason: "two_places" },
      { reason: "two_places" },
    ]);
    const later = [both[0]!, { ...both[1]!, year: 2024 }];
    const one = { id: idOf(govs, "CITY OF REDWOOD") };
    expect([...joinStateFile(m, later).values()]).toEqual([one, one]);
  });
});

describe("reading a table", () => {
  it("does not take a web page for the file", () => {
    const is = (name: string, text: string) =>
      looksLikeStateFile(name, new TextEncoder().encode(text));
    expect(is("a.xlsx", "PK\u0003\u0004")).toBe(true);
    expect(is("a.xlsx", "<!DOCTYPE html>")).toBe(false);
    expect(is("a.csv", "\ufeffyear,rate")).toBe(true);
    expect(is("a.zip", "PK\u0003\u0004")).toBe(true);
    expect(is("a.csv", "PK\u0003\u0004")).toBe(false); // Iowa sends its CSV in a zip
    for (const page of ["<html>", '\n {"error":true}', ""]) expect(is("a.csv", page)).toBe(false);
  });
  it("stops when a column is gone, instead of reading another one", () => {
    expect(() => tableAt([["Name", "Rate"]], ["Name", "Levy"])).toThrow(/no header row/);
  });
  it("tells an empty cell from a zero", () => {
    expect([null, "", " ", "0", 0, "$1,234.50", "n/a"].map(cellNumber)).toEqual([
      null,
      null,
      null,
      0,
      0,
      1234.5,
      null,
    ]);
  });
});

const NY_RATE = "Full Value Tax Rate (Levy per $1,000 Full Value)";
const nySheet = (levy: string, ...rows: SheetValues): SheetValues => [
  ["Real property tax levies"],
  ["LG Snapshot Date", null, "Calendar Year", "CY 2026"],
  ["Municipal Code", "Company Name", "County ", levy, "Other", NY_RATE],
  ...rows,
];

describe("each state's tax file", () => {
  it("New York: four sheets, the total levy, and a late filer left out", () => {
    const rows = parseNyTax(
      new Map([
        [
          "County",
          nySheet("Total County Tax Levy", ["010000000000", "County of Alder", null, 5e6, 1, 4.5]),
        ],
        [
          "City",
          nySheet("City Levy", [
            "010200000000",
            "City of New York City",
            "New York City",
            9e9,
            1,
            25.1,
          ]),
        ],
        [
          "Town",
          nySheet(
            "Total Tax Levy",
            ["010300000000", "Town of Green", "Alder", 1000.4, 1, 0.1234567],
            ["010300000001", "Town of Late", "Alder", null, null, null],
            ["Total", null, null, 1, 1, 1],
          ),
        ],
        [
          "Village",
          nySheet(
            "Village Levy",
            ["010400000000", "Village of Green", "Alder", 0, 0, 0],
            // Its full value is missing, not its levy (West Hampton Dunes, 2022).
            ["010400000001", "Village of Dune", "Alder", 1_835_113, null, null],
            ["010400000002", "Village of Blank", "Alder", 0, null, null],
          ),
        ],
      ]),
    );
    expect(rows.map((r) => [r.kind, r.name, r.county, r.year, r.levy, r.rate])).toEqual([
      ["COUNTY", "Alder", "Alder", 2026, 5_000_000, 4.5],
      ["CITY", "New York", "New York City", 2026, 9_000_000_000, 25.1],
      ["TOWN", "Green", "Alder", 2026, 1000, 0.123457],
      ["VILLAGE", "Green", "Alder", 2026, 0, 0],
      ["VILLAGE", "Dune", "Alder", 2026, 1_835_113, null],
    ]);
    expect(() => parseNyTax(new Map())).toThrow(/no sheet "County"/);
  });

  const txCounties: SheetValues = [
    ["2025 County Rates"],
    ["CAD ID", "COUNTY NAME", "TAXING UNIT ID", "TOTAL COUNTY TAX RATE", "CALCULATED LEVY"],
    ["001", "Alder County", "001-000-00", 0.61, 17_000_000],
    ["002", "Birch", "002-000-00-001", 0.5, 2_000_000],
  ];
  it("Texas: counties, and one row per city with the county its number names", () => {
    expect(parseTxCountyTax(txCounties, 2025).map((r) => [r.name, r.levy, r.rate])).toEqual([
      ["Alder", 17_000_000, 0.61],
      ["Birch", 2_000_000, 0.5],
    ]);
    const cities = parseTxCityTax(
      [
        ["2025 City Rates"],
        ["TAXING UNIT ID", "TAXING UNIT NAME", "TOTAL TAX RATE", "CALCULATED LEVY"],
        ["002-101-03", "City of Elm", 0.25, 146_164],
        ["999-101-03", "Nowhere", 0.25, 1],
      ],
      2025,
      txCountyNumbers(txCounties),
    );
    expect(cities).toEqual([
      {
        state: "TX",
        kind: "MUNICIPAL",
        name: "Elm",
        county: "Birch",
        year: 2025,
        levy: 146_164,
        rate: 0.25,
      },
    ]);
  });
  it("Texas: leaves out a county's year whose total counts one part twice", () => {
    const head = [
      "COUNTY NAME",
      "TAXING UNIT ID",
      "VOTER-APPROVAL RATE",
      "GF M&O TAX RATE",
      "GF I&S TAX RATE",
      "GF TOTAL RATE",
      "R&B TOTAL RATE",
      "FMFC TOTAL RATE",
      "TOTAL COUNTY TAX RATE",
      "CALCULATED LEVY",
    ];
    const row = (name: string, ...rates: (number | null)[]) => [name, "001-000-00", ...rates, 100];
    const rows = parseTxCountyTax(
      [
        head,
        row("Whole rate in the general fund", 0.4607, 0.302, 0.11, 0.412, 0.024, 0.388, 0.824),
        row("Repeated in FMFC", 0.4177, 0.2996, 0, 0.2996, 0.1, 0.2996, 0.6992),
        row("Repeated as debt", 0.6868, 0.68675, 0.68675, 1.3735, null, null, 1.3735),
        // High, but no part is a repeat: shown.
        row("High", 0.3, 0.3, 0.2, 0.5, 0.1, null, 0.6),
        // Two equal parts under the voter rate: a real rate.
        row("Equal parts", 0.6, 0.25, 0, 0.25, 0, 0.25, 0.5),
        row("No voter rate", null, 0.25, 0.25, 0.5, 0, 0, 0.5),
      ],
      2025,
    );
    expect(rows.map((r) => r.name)).toEqual(["High", "Equal parts", "No voter rate"]);
  });
  it("Texas: a starred row with nothing in it was not reported, and is not $0", () => {
    const head = ["CAD NAME", "COUNTY NAME", "TAXING UNIT ID", "TOTAL COUNTY TAX RATE", "LEVY"];
    const rows = parseTxCountyTax(
      [
        head,
        ["Alder", "Alder *", "001-000-00", 0, 0],
        ["Birch *", "Birch", "002-000-00", 0, null],
        ["Cedar", "Cedar *", "003-000-00", 0.4, 500],
        ["Elm", "Elm", "004-000-00", 0, 0],
      ],
      2025,
    );
    expect(rows.map((r) => r.rate)).toEqual([0.4, 0]);
    const cities = parseTxCityTax(
      [
        ["TAXING UNIT ID", "TAXING UNIT NAME", "TOTAL TAX RATE", "CALCULATED LEVY"],
        ["001-101-03", "Oak *", 0, 0],
        ["001-102-03", "Ash *", 0.3, 100],
      ],
      2025,
      new Map([[1, "Alder"]]),
    );
    expect(cities.map((r) => r.levy)).toEqual([100]);
  });
  it("Texas: stops when the sheet is of another year", () => {
    expect(() => parseTxCountyTax(txCounties, 2024)).toThrow(/says 2025, not 2024/);
  });

  it("Iowa: the city's total line only", () => {
    const rows = parseIaTax([
      ["fiscal_year", "city_name", "levy_category", "levy_component", "levy_rate"],
      ["2026", "ELM", "General Levy", "General Levy", "7.8"],
      ["2026", "ELM", "City Ag Levy", "Ag Land", "3.0"],
      ["2026", "ELM", "Total City Levy", "Total Property Taxes", "17.84417"],
    ]);
    expect(rows.map((r) => [r.name, r.year, r.levy, r.rate])).toEqual([
      ["ELM", 2026, null, 17.84417],
    ]);
  });

  it("Connecticut: the newer column first, the single older one after, a slip left out", () => {
    const rows = parseCtTax([
      ["fiscal_year", "municipality", "mill_rate", "mill_rate_real_personal"],
      ["2027", "Elm", "", "10.125"],
      ["2019", "Elm", "33.95", ""],
      ["2021", "Elm", "", "0.026"],
      ["2027", "Elm - Lake District", "", "1.5"],
      ["2018", "Elm, Town of", "24.17", ""],
      ["2027", "Elm Fire District", "", "2.5"],
    ]);
    expect(rows.map((r) => [r.name, r.year, r.rate])).toEqual([
      ["Elm", 2027, 10.125],
      ["Elm", 2019, 33.95],
      ["Elm", 2018, 24.17],
      ["Elm Fire District", 2027, 2.5],
    ]);
    const m = new StateFileMatcher([gov("CT", "TOWN OF ELM", "township", "X", "001")], new Set());
    const { governments, report } = taxEntries("CT", rows, m);
    expect(Object.values(governments)).toEqual([
      ["CT", [2027, null, 10.125], [2019, null, 33.95], [2018, null, 24.17]],
    ]);
    expect(report.unmatched.none).toHaveLength(1);
  });

  const mnSheet = (name: string, ...rows: SheetValues): SheetValues => [
    [null, null, null, null, "Pay 2025", "Pay 2026"],
    [null, null, null, null, "Final", "Certified"],
    [name, "CO", "CT", "COUNTY", "Levy", "Levy"],
    ...rows,
  ];
  it("Minnesota: two years of dollars, no rate, City kept in a city's name", () => {
    const rows = parseMnTax(
      new Map([
        ["CountySum", mnSheet("COUNTY NAME", ["ALDER COUNTY", "01", null, null, 10, 11])],
        ["CitySum", mnSheet("CITY NAME", ["HILL CITY", "01", "1", "ALDER COUNTY", 5, 6])],
        [
          "TownSum",
          mnSheet(
            "TOWNSHIP NAME",
            ["ELM TOWN OF", "01", "2", "ALDER", 0, 3],
            ["UNORG 1", "01", "3", "ALDER", 1, 1],
          ),
        ],
      ]),
    );
    expect(rows.map((r) => [r.kind, r.name, r.year, r.levy, r.rate])).toEqual([
      ["COUNTY", "ALDER COUNTY", 2025, 10, null],
      ["COUNTY", "ALDER COUNTY", 2026, 11, null],
      ["CITY", "HILL CITY", 2025, 5, null],
      ["CITY", "HILL CITY", 2026, 6, null],
      ["TOWNSHIP", "ELM", 2025, 0, null],
      ["TOWNSHIP", "ELM", 2026, 3, null],
    ]);
  });

  it("stops when one place has two different figures for a year", () => {
    const m = new StateFileMatcher([gov("IA", "CITY OF ELM", "municipal", "X", "001")], new Set());
    const row = (rate: number): TaxRow => ({
      state: "IA",
      kind: "MUNICIPAL",
      name: "Elm",
      county: null,
      year: 2026,
      levy: null,
      rate,
    });
    expect(() => taxEntries("IA", [row(1), row(2)], m)).toThrow(/two different rows/);
    expect(taxEntries("IA", [row(1), row(1)], m).report.matched).toBe(1);
  });
});

describe("the file that keeps every column", () => {
  const raw = {
    filename: "mn.xlsx",
    source_url: "https://example.gov/mn",
    fetched_at: "2026-12-24T05:24:49Z",
    sha256: "0",
  };
  const lines = (...a: Parameters<typeof stateFileRowLines>) =>
    [...stateFileRowLines(...a)].map((l) => JSON.parse(l) as Record<string, unknown>);

  it("names a column by its whole header, and keeps one without a name", () => {
    const t = stateFileTable(
      [
        ["Certified levies"],
        [null, "Pay 2025", "Pay 2026"],
        [null, "Final", "Certified"],
        ["CITY NAME", "Levy", "Levy"],
        ["TOTALS", 5, 6],
        [],
        ["ELM", 5, 6, "note"],
      ],
      isTaxHeader,
      taxHeaderStack("MN"),
    );
    expect(t.notes).toEqual(["Certified levies"]);
    expect(t.columns).toEqual([
      "CITY NAME",
      "Pay 2025 Final Levy",
      "Pay 2026 Certified Levy",
      "column 4",
    ]);
    expect(t.rows).toEqual([
      { row: 5, cells: ["TOTALS", 5, 6] },
      { row: 7, cells: ["ELM", 5, 6, "note"] },
    ]);
    const twice = stateFileTable([["Muni Code", "Levy", "Levy"]], isTaxHeader);
    expect(twice.columns).toEqual(["Muni Code", "Levy", "Levy (2)"]);
    expect(() => stateFileTable([["Name", "Tax"]], isTaxHeader)).toThrow(/no header row/);
  });

  it("puts the matched government beside each row, and none beside a total", () => {
    const t = stateFileTable([["CITY NAME", "COUNTY"], ["TOTALS"], ["ELM", "ALDER"]], isTaxHeader);
    const [about, ...rows] = lines(
      { source: PROPERTY_TAX_ROWS_SOURCE, state: "MN", raw },
      new Map([["CitySum", t]]),
      (sheet, get) => taxRowPlace("MN", sheet, get, new Map())?.name ?? null,
    );
    expect(about).toMatchObject({ raw, build: 1, tables: [{ sheet: "CitySum", rows: 2 }] });
    expect(rows).toEqual([
      { sheet: "CitySum", row: 2, government_id: null, cells: ["TOTALS"] },
      { sheet: "CitySum", row: 3, government_id: "ELM", cells: ["ELM", "ALDER"] },
    ]);
  });

  it("reads the same place as the parser does, in every table of every state", () => {
    const at = (state: TaxStateCode, sheet: string, row: Record<string, string>) =>
      taxRowPlace(state, sheet, (c) => row[c] ?? "", new Map([[2, "Birch"]]));
    expect(
      at("NY", "City", { "Entity Name": "City of New York City", County: "New York City" }),
    ).toEqual({ state: "NY", kind: "CITY", name: "New York", county: "New York City" });
    expect(at("NY", "County", { "Company Name": "County of Alder" })?.county).toBe("Alder");
    expect(at("NY", "Town", { "Company Name": "Total" })).toBeNull();
    // A part of a city in a second county keeps the county its number names.
    const part = {
      "TAXING UNIT ID": "002-101-03-001",
      "TAXING UNIT NAME": "Elm",
      "COUNTY NAME": "Alder",
    };
    expect(at("TX", "Detail", part)).toMatchObject({
      kind: "MUNICIPAL",
      name: "Elm",
      county: "Birch",
    });
    expect(at("TX", "Detail", { "COUNTY NAME": "Alder County" })).toMatchObject({
      kind: "COUNTY",
      name: "Alder",
    });
    expect(at("IA", "csv", { city_name: "ELM", levy_category: "City Ag Levy" })?.name).toBe("ELM");
    expect(at("CT", "csv", { municipality: "Elm" })?.kind).toBe("TOWN");
    expect(at("MN", "TownSum", { "TOWNSHIP NAME": "ELM TOWN OF", COUNTY: "ALDER" })?.name).toBe(
      "ELM",
    );
    expect(
      at("NY", "Delinquent List", { "Entity Name": "Village of Elm", "County Desc": "Alder" }),
    ).toEqual({ state: "NY", kind: "VILLAGE", name: "Elm", county: "Alder" });
    expect(at("CT", "csv", { municipality: "Elm, Town of" })?.name).toBe("Elm");
    expect(at("CT", "csv", { municipality: "Elm - Long Point Association" })).toBeNull();
    for (const [sheet, row] of [
      ["SchoolSum", { "SCHOOL DISTRICT NAME": "ELM" }],
      ["TownSum", { "TOWNSHIP NAME": "UNORG 1" }],
    ] as const)
      expect(at("MN", sheet, row)).toBeNull();
  });
});

// ── The cards ─────────────────────────────────────────────────────────────────────────────────

const file = [
  {
    filename: "f",
    source_url: "https://example.gov/f",
    fetched_at: "2026-12-23T01:00:00Z",
    sha256: "0",
  },
];
const taxBundle: PropertyTaxBundle = {
  source: "state_property_tax",
  files: { NY: file, TX: file, IA: file, CT: file, MN: file },
  latest: { NY: 2026, TX: 2025, IA: 2026, CT: 2027, MN: 2026 },
  governments: {
    ny: ["NY", [2026, 121_000, 2.21], [2025, 110_000, 2.4], [2023, 90_000, 2.5]],
    late: ["NY", [2025, 110_000, 2.4]],
    zero: ["NY", [2026, 0, 0], [2025, 100, 0.001]],
    tx: ["TX", [2025, 9_100_000, 1.2854], [2024, 4_400_000, 0.6007]],
    spike: ["TX", [2025, 15, 1], [2024, 14, 1], [2023, 74, 1], [2022, 16, 1]],
    ct: ["CT", [2027, null, 10.125], [2026, null, 10.1251]],
    half: ["TX", [2025, 61_799, 0.77745], [2024, 58_711, 0.78155]],
    mn: ["MN", [2026, 64_000, null], [2025, 60_000, null]],
  },
};
const card = (dataset: string, id: string, state: string, gov_type = "municipal", files = {}) =>
  NUMBER_DATASETS.find((d) => d.id === dataset)!.read(
    [],
    { id, name: "City of Elm", gov_type, state },
    { property_tax: taxBundle, ...files },
  );
const details = (r: ReturnType<typeof card>) =>
  r.card!.details.map((d) => (d.heading ? `# ${d.label}` : `${d.label}: ${d.value}`));

describe("property tax card", () => {
  it("holds what every publisher says about reuse, and when that page was opened", () => {
    for (const [code, { terms }] of Object.entries(TAX_STATES)) {
      expect(terms.page, code).toMatch(/^https:/);
      expect(terms.opened, code).toMatch(/^20\d\d-\d\d-\d\d$/);
      expect(terms.says.length, code).toBeGreaterThan(20);
    }
  });

  it("links New York's Comptroller by its home page only, as it asks, and names the table", () => {
    const { page_url, table } = TAX_STATES.NY;
    expect(page_url).toBe("https://www.osc.ny.gov/");
    const [id] = Object.entries(taxBundle.governments).find(([, g]) => g[0] === "NY")!;
    const c = card("property_tax", id, "NY").card!;
    expect(c.source.url).toBe(page_url);
    expect(c.source.label).toContain(table.name);
    expect(c.citation).toContain(table.address);
  });

  it("shows a place's tax and rate against its own past", () => {
    const r = card("property_tax", "ny", "NY", "township");
    expect(r.card).toMatchObject({ headline: "$121,000 in property tax", period: "Tax year 2026" });
    expect(details(r)).toEqual([
      "Property tax: $121,000",
      "Rate per $1,000 of full value: $2.21",
      "Tax compared with 2025: $11,000 more (10.0%)",
      "Rate compared with 2025: $0.19 less (7.9%)",
      "# Property tax, earlier years",
      "2025: $110,000",
      "2023: $90,000",
      "# Rate, earlier years",
      "2025: $2.40",
      "2023: $2.50",
    ]);
    expect(r.section.rows).toHaveLength(3);
    expect(r.card!.cautions.join(" ")).toContain("not separate fire districts");
    expect(card("property_tax", "ny", "NY").card!.cautions.join(" ")).not.toContain(
      "fire districts",
    );
  });

  it("Minnesota is dollars only", () => {
    const r = card("property_tax", "mn", "MN");
    expect(JSON.stringify([r.card!.headline, r.card!.details])).not.toMatch(/rate/i);
    expect(r.card!.citation).not.toMatch(/a rate of/);
  });

  it("a state with rates only leads with the rate, and compares the figures as shown", () => {
    const r = card("property_tax", "ct", "CT");
    expect(r.card!.headline).toBe("Property tax rate of $10.125 per $1,000 of assessed value");
    expect(r.card!.period).toBe("Budget year ending in 2027");
    expect(details(r)).toContain("Rate compared with 2026: No change");
  });

  it("says when school tax is in the figure, where the file says so", () => {
    const files = {
      property_tax: { ...taxBundle, governments: { "194805": taxBundle.governments.ny! } },
    };
    const city = card("property_tax", "194805", "NY", "municipal", files).card!.cautions.join(" ");
    expect(city).toContain("includes the tax for the city's schools");
    expect(city).not.toContain("can also include schools");
    const town = card("property_tax", "ct", "CT").card!.cautions.join(" ");
    expect(town).toContain("also pays for its schools");
    expect(town).not.toContain("can also include schools");
    expect(card("property_tax", "ny", "NY").card!.cautions.join(" ")).toContain(
      "can also include schools",
    );
  });

  it("calls a rate very different sooner than a total", () => {
    expect(taxJumped([2026, 150, 1.45], [2025, 100, 1])).toBe(true);
    expect(taxJumped([2026, 150, 1.35], [2025, 100, 1])).toBe(false);
  });

  it("rounds a half up, as the state's own figure rounds", () => {
    const lines = details(card("property_tax", "half", "TX"));
    expect(lines).toContain("Rate per $100 of taxable value: $0.7775");
    expect(lines).toContain("2024: $0.7816");
    expect(lines).toContain("Rate compared with 2024: $0.0041 less (0.5%)");
  });

  it("says when a figure more than doubled, without a reason it cannot know", () => {
    expect(card("property_tax", "tx", "TX").card!.cautions[0]).toMatch(
      /^The figure for 2025 is very different from the year before/,
    );
    expect(card("property_tax", "ny", "NY").card!.cautions[0]).not.toMatch(/very different/);
    expect(taxJumped([2026, 10, null], [2024, 1, null])).toBe(false);
    expect(taxJumped([2026, 10, null], undefined)).toBe(false);
    expect(taxJumped([2026, 0, null], [2025, 1, null])).toBe(true);
    expect(taxJumped([2026, 0, null], [2025, 0, null])).toBe(false);
    const past = card("property_tax", "spike", "TX").card!.cautions[0];
    expect(past).toMatch(/^The figures for 2024, 2023 are very different from the year before/);
  });

  it("says when the newest year is missing, and shows a zero as the file's zero", () => {
    expect(card("property_tax", "late", "NY").card!.cautions[0]).toContain(
      "no 2026 figure we can use",
    );
    const zero = card("property_tax", "zero", "NY");
    expect(zero.card!.headline).toBe("$0 in property tax");
    expect(details(zero)).toContain("2025: under $0.01");
  });

  it("never says a place has no tax", () => {
    const none = card("property_tax", "nobody", "NY");
    expect(none).toMatchObject({ card: null, section: { status: "none", checked: NO_TAX_LINE } });
    expect(card("property_tax", "ny", "OH").section.checked).toBe(
      "We hold no property tax file for Ohio.",
    );
    const empty = { source: "state_property_tax", files: {}, latest: {}, governments: {} };
    expect(
      card("property_tax", "ny", "NY", "municipal", { property_tax: empty }).section.checked,
    ).toBe("We hold no property tax file for New York.");
  });

  it("holds no state whose terms were not cleared", () => {
    expect(Object.keys(TAX_STATES).sort()).toEqual(["CT", "IA", "MN", "NY", "TX"]);
  });
});

describe("its blind check", () => {
  it("draws every kind, finds each value on the card, and cannot pass a changed answer", async () => {
    const { db, sqlite } = await migratedD1();
    sqlite.exec("PRAGMA foreign_keys = OFF");
    const add = (id: string, gov_type: string, state: string) =>
      sqlite
        .prepare(
          `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, is_active, census_gid, updated_at)
           VALUES (?, 'CITY OF ELM', ?, ?, 'X', 1, 1, ?, '2026-12-23')`,
        )
        .all(id, gov_type, state, id);
    const taxes: PropertyTaxBundle["governments"] = {};
    const states = ["NY", "TX", "IA", "CT", "MN"] as const;
    for (let i = 0; i < 100; i++) {
      const st = states[i % 5]!;
      const id = String(200_000 + i);
      const dollars = st === "IA" || st === "CT" ? null : i % 4 === 3 ? 0 : 50_000 + i * 1000;
      const rate = st === "MN" ? null : 3 + i / 8;
      add(id, i % 2 ? "township" : "municipal", st);
      const past = dollars && (i % 3 ? dollars - 7 : dollars * 3);
      taxes[id] = [st, [2026, dollars, rate], [2025, past, rate && rate + 0.25]];
    }
    // One year only: drawn for no "year before" question.
    add("300000", "township", "NY");
    taxes["300000"] = ["NY", [2026, 5000, 1]];
    const files = {
      property_tax: { ...taxBundle, governments: taxes },
    };
    const d = NUMBER_DATASETS.find((x) => x.id === "property_tax")!;
    const check = NUMBER_CHECKS[d.id]!;
    const { results } = await db
      .prepare(numbersDrawSql(check, 20261223))
      .bind(check.frameInput!(files))
      .all<Record<string, unknown>>();
    const drawn = numbersDrawRows(check, 20261223, results);
    const shown = await shownNumbers(
      db,
      d,
      drawn.map((x) => x.government_id),
      files,
    );
    const sample = numbersSample(d.id, drawn, shown);
    expect([...new Set(sample.map((r) => r.stratum))].sort()).toEqual(
      check.strata.map((s) => s.id).sort(),
    );
    expect(alteredAnswersThatPass(sample)).toEqual([]);
    expect(questionLeaks(sample)).toEqual([]);
  });
});

it("the card neither grades nor ranks", () => {
  const words = JSON.stringify([
    ...["ny", "late", "zero"].map((i) => card("property_tax", i, "NY")),
    card("property_tax", "tx", "TX"),
  ]);
  expect(words).not.toMatch(/healthy|poor|worst|highest|lowest|average|failed/i);
});
