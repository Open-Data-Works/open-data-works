import { describe, expect, it } from "vitest";
import {
  AREA_COLUMNS,
  CsvRecordReader,
  EPA_SDWA_SOURCE,
  LEAD_COLUMNS,
  LeadAggregator,
  SYSTEM_COLUMNS,
  VIOLATION_COLUMNS,
  ViolationAggregator,
  WATER_COVERAGE_FROM,
  WATER_MATCH_METHODS,
  WATER_MATCH_REASONS,
  WATER_MATCH_REASON_KEYS,
  WaterInputError,
  addAreaRecord,
  buildGovernmentIndex,
  buildWaterRows,
  columnIndex,
  epaDate,
  listMatchGovernments,
  matchWaterSystem,
  parseGovernmentName,
  parseSystemName,
  parseSystemRecord,
  quarterEnd,
  systemState,
  EPA_WATER_AS_OF,
  epaAsOfProblem,
  upsertWaterSystems,
  validateWaterRow,
  waterStatus,
  windowStart,
  type MatchGovernment,
  type ServedAreas,
  type WaterMatchReason,
  type WaterSystemRow,
} from "../epa-water.js";
import { migratedD1 } from "./sqlite-d1.js";

/** Feeds text to a reader in pieces of `size` characters, as a stream would. */
function readAll(text: string, size: number): string[][] {
  const reader = new CsvRecordReader();
  const out: string[][] = [];
  for (let i = 0; i < text.length; i += size) out.push(...reader.push(text.slice(i, i + size)));
  out.push(...reader.end());
  return out;
}

/** Builds records for a header the way the loader reads a zip member. */
function table(header: readonly string[], rows: Record<string, string>[]) {
  const get = columnIndex(header, header);
  return { get, records: rows.map((r) => header.map((h) => r[h] ?? "")) };
}

describe("CsvRecordReader", () => {
  const text = '"A","B","C"\r\n"1","say ""hi""","x,y"\n"2","two\nlines",\n3,,"last"';
  const expected = [
    ["A", "B", "C"],
    ["1", 'say "hi"', "x,y"],
    ["2", "two\nlines", ""],
    ["3", "", "last"],
  ];

  it("reads quotes, escaped quotes, commas and newlines in fields, CRLF and a last line", () => {
    expect(readAll(text, text.length)).toEqual(expected);
  });

  it("gives the same records whatever the chunk boundaries (inside quotes and escapes too)", () => {
    for (const size of [1, 2, 3, 5, 7, 11]) expect(readAll(text, size)).toEqual(expected);
  });

  it("keeps a last record that is a lone quoted empty field", () => {
    expect(readAll('a\n""', 1)).toEqual([["a"], [""]]);
  });

  it("a quote inside an unquoted field is a literal quote", () => {
    for (const size of [1, 3, 100]) {
      expect(readAll('a,6" MAIN,b\n"x",y\n', size)).toEqual([
        ["a", '6" MAIN', "b"],
        ["x", "y"],
      ]);
    }
  });

  it("returns nothing for empty input and no phantom record after a final newline", () => {
    expect(readAll("", 4)).toEqual([]);
    expect(readAll("a,b\n", 4)).toEqual([["a", "b"]]);
  });

  it("columnIndex names a missing column", () => {
    expect(() => columnIndex(["PWSID"], ["PWSID", "PWS_NAME"])).toThrow(/PWS_NAME missing/);
  });
});

describe("dates", () => {
  it("epaDate reads MM/DD/YYYY only", () => {
    expect(epaDate("09/28/2026")).toBe("2026-09-28");
    expect(epaDate("")).toBeNull();
    expect(epaDate("2026-09-28")).toBeNull();
  });

  it("quarterEnd and windowStart give the snapshot date and a five-year window", () => {
    expect(quarterEnd("2026Q3")).toBe("2026-09-30");
    expect(quarterEnd("2026Q4")).toBe("2026-12-31");
    expect(() => quarterEnd("2026Q5")).toThrow();
    expect(windowStart("2026-09-30")).toBe("2021-10-01");
    expect(windowStart("2026-12-31")).toBe("2022-01-01");
  });
});

describe("systems and areas", () => {
  const { get, records } = table(SYSTEM_COLUMNS, [
    {
      SUBMISSIONYEARQUARTER: "2026Q3",
      PWSID: "OR4100041",
      PWS_NAME: "AMITY, CITY OF",
      PWS_ACTIVITY_CODE: "A",
      PWS_TYPE_CODE: "CWS",
      OWNER_TYPE_CODE: "L",
      POPULATION_SERVED_COUNT: "1810",
      SERVICE_CONNECTIONS_COUNT: "700",
      GW_SW_CODE: "SW",
      IS_WHOLESALER_IND: "N",
      STATE_CODE: "OR",
    },
    { PWSID: "OR4100042", PWS_NAME: "X", PWS_ACTIVITY_CODE: "I", PWS_TYPE_CODE: "CWS" },
    { PWSID: "OR4100043", PWS_NAME: "X", PWS_ACTIVITY_CODE: "A", PWS_TYPE_CODE: "NTNCWS" },
  ]);

  it("keeps active community systems only, with no contact fields", () => {
    const rows = records.map((r) => parseSystemRecord(get, r));
    expect(rows[1]).toBeNull();
    expect(rows[2]).toBeNull();
    expect(rows[0]).toEqual({
      pwsid: "OR4100041",
      name: "AMITY, CITY OF",
      state: "OR",
      owner_type: "L",
      population_served: 1810,
      service_connections: 700,
      source_water: "SW",
      is_wholesaler: false,
      as_of: "2026-09-30",
    });
  });

  it("takes the state from the PWSID prefix, else the address state (tribal regions)", () => {
    expect(systemState("MO3171198", "KS")).toBe("MO");
    expect(systemState("083090001", "mt")).toBe("MT");
    // A tribal system with no address state keeps its EPA region, and is still a valid row.
    expect(systemState("063090001", "", "06")).toBe("06");
    expect(validateWaterRow(row({ state: "06", ...unjoined }))).toMatchObject({ state: "06" });
    expect(() => validateWaterRow(row({ state: "6", ...unjoined }))).toThrow(/state/);
    expect(() => validateWaterRow(row({ state: "", ...unjoined }))).toThrow(/state/);
  });

  it("collects county codes and city names per system", () => {
    const t = table(AREA_COLUMNS, [
      { PWSID: "A", AREA_TYPE_CODE: "CN", ANSI_ENTITY_CODE: "097" },
      { PWSID: "A", AREA_TYPE_CODE: "CN", ANSI_ENTITY_CODE: "097" },
      { PWSID: "A", AREA_TYPE_CODE: "CT", CITY_SERVED: "Hawthorn Woods" },
      { PWSID: "A", AREA_TYPE_CODE: "ZC", ANSI_ENTITY_CODE: "999" },
      { PWSID: "A", AREA_TYPE_CODE: "CN", ANSI_ENTITY_CODE: "" },
    ]);
    const areas = new Map<string, ServedAreas>();
    for (const r of t.records) addAreaRecord(areas, t.get, r);
    expect([...areas.get("A")!.counties]).toEqual(["097"]);
    expect([...areas.get("A")!.cities]).toEqual(["HAWTHORN WOODS"]);
  });
});

describe("ViolationAggregator", () => {
  const keep = new Set(["P1"]);
  const v = (o: Record<string, string>) => ({
    PWSID: "P1",
    IS_HEALTH_BASED_IND: "N",
    VIOLATION_STATUS: "Resolved",
    RULE_CODE: "110",
    ...o,
  });
  const { get, records } = table(VIOLATION_COLUMNS, [
    // One violation repeated per enforcement action: counted once.
    v({ VIOLATION_ID: "1", COMPL_PER_BEGIN_DATE: "01/01/2024", IS_HEALTH_BASED_IND: "Y" }),
    v({ VIOLATION_ID: "1", COMPL_PER_BEGIN_DATE: "01/01/2024", IS_HEALTH_BASED_IND: "Y" }),
    v({ VIOLATION_ID: "2", COMPL_PER_BEGIN_DATE: "10/01/2021", RULE_CODE: "350" }),
    // Before the window: not in the 5-year counts, but open and the latest health date can be.
    v({
      VIOLATION_ID: "3",
      COMPL_PER_BEGIN_DATE: "09/30/2021",
      IS_HEALTH_BASED_IND: "Y",
      VIOLATION_STATUS: "Unaddressed",
      RULE_CODE: "350",
    }),
    v({
      VIOLATION_ID: "4",
      COMPL_PER_BEGIN_DATE: "06/01/2025",
      IS_HEALTH_BASED_IND: "Y",
      VIOLATION_STATUS: "Addressed",
    }),
    v({ VIOLATION_ID: "5", COMPL_PER_BEGIN_DATE: "" }),
    v({ PWSID: "OTHER", VIOLATION_ID: "9", COMPL_PER_BEGIN_DATE: "01/01/2025" }),
  ]);

  it("counts distinct violations per system: window, health, open, lead/copper, latest", () => {
    const agg = new ViolationAggregator(keep, "2021-10-01");
    for (const r of records) agg.add(get, r);
    expect(agg.get("P1")).toEqual({
      violations_5y: 3,
      health_violations_5y: 2,
      open_health_violations: 2,
      lead_copper_violations_5y: 1,
      last_health_violation: "2025-06-01",
    });
    expect(agg.get("OTHER")).toEqual(agg.get("NONE"));
    expect(agg.get("NONE").violations_5y).toBe(0);
  });
});

describe("LeadAggregator", () => {
  const l = (o: Record<string, string>) => ({
    PWSID: "P1",
    CONTAMINANT_CODE: "PB90",
    UNIT_OF_MEASURE: "mg/L",
    ...o,
  });
  const { get, records } = table(LEAD_COLUMNS, [
    l({ SAMPLE_ID: "a", SAMPLING_END_DATE: "12/31/2019", SAMPLE_MEASURE: ".030" }),
    l({ SAMPLE_ID: "b", SAMPLING_END_DATE: "06/30/2023", SAMPLE_MEASURE: ".020" }),
    l({ SAMPLE_ID: "b", SAMPLING_END_DATE: "06/30/2023", SAMPLE_MEASURE: ".020" }),
    l({ SAMPLE_ID: "c", SAMPLING_END_DATE: "06/30/2025", SAMPLE_MEASURE: ".004" }),
    l({ SAMPLE_ID: "d", SAMPLING_END_DATE: "06/30/2025", SAMPLE_MEASURE: ".006" }),
    l({
      SAMPLE_ID: "e",
      SAMPLING_END_DATE: "06/30/2026",
      CONTAMINANT_CODE: "CU90",
      SAMPLE_MEASURE: "1.5",
    }),
    l({
      SAMPLE_ID: "f",
      SAMPLING_END_DATE: "06/30/2026",
      UNIT_OF_MEASURE: "ug/L",
      SAMPLE_MEASURE: "9",
    }),
    l({ SAMPLE_ID: "g", SAMPLING_END_DATE: "06/30/2026", SAMPLE_MEASURE: "" }),
  ]);

  it("keeps the newest PB90 (ug/L converted; higher on a tie) and counts recent exceedances once", () => {
    const agg = new LeadAggregator(new Set(["P1"]), "2021-10-01");
    for (const r of records) agg.add(get, r);
    expect(agg.get("P1")).toEqual({
      lead_90th_mg_l: 0.009,
      lead_90th_date: "2026-06-30",
      lead_exceedances_5y: 1,
    });
    expect(agg.get("P2")).toEqual({
      lead_90th_mg_l: null,
      lead_90th_date: null,
      lead_exceedances_5y: 0,
    });
  });
});

describe("LeadAggregator precision", () => {
  it("does not round a mg/L result down to the action level; ug/L is divided exactly", () => {
    const { get, records } = table(LEAD_COLUMNS, [
      {
        PWSID: "P1",
        SAMPLE_ID: "a",
        SAMPLING_END_DATE: "06/30/2025",
        CONTAMINANT_CODE: "PB90",
        UNIT_OF_MEASURE: "mg/L",
        SAMPLE_MEASURE: "0.0150004",
      },
      {
        PWSID: "P2",
        SAMPLE_ID: "b",
        SAMPLING_END_DATE: "06/30/2025",
        CONTAMINANT_CODE: "PB90",
        UNIT_OF_MEASURE: "ug/L",
        SAMPLE_MEASURE: "15.0000004",
      },
      {
        PWSID: "P3",
        SAMPLE_ID: "c",
        SAMPLING_END_DATE: "06/30/2025",
        CONTAMINANT_CODE: "PB90",
        UNIT_OF_MEASURE: "ug/L",
        SAMPLE_MEASURE: "15",
      },
    ]);
    const agg = new LeadAggregator(new Set(["P1", "P2", "P3"]), "2021-10-01");
    for (const r of records) agg.add(get, r);
    expect(agg.get("P1")).toMatchObject({ lead_90th_mg_l: 0.0150004, lead_exceedances_5y: 1 });
    expect(agg.get("P2").lead_exceedances_5y).toBe(1);
    expect(agg.get("P3")).toMatchObject({ lead_90th_mg_l: 0.015, lead_exceedances_5y: 0 });
  });
});

describe("names", () => {
  it("parses Census unit names into a kind and a place", () => {
    expect(parseGovernmentName("CITY OF ST. LOUIS")).toEqual({ kind: "CITY", base: "SAINT LOUIS" });
    expect(parseGovernmentName("CHARTER TOWNSHIP OF HIGHLAND")).toEqual({
      kind: "TOWNSHIP",
      base: "HIGHLAND",
    });
    expect(parseGovernmentName("CITY AND COUNTY OF DENVER").kind).toBe("COUNTY");
    expect(parseGovernmentName("COUNTY OF LAKE OF THE WOODS")).toEqual({
      kind: "COUNTY",
      base: "LAKE OF THE WOODS",
    });
  });

  it.each([
    ["CITY OF LEWISVILLE", [{ base: "LEWISVILLE", kind: "CITY" }]],
    [
      "FOREST GROVE, CITY OF",
      [
        { base: "FOREST GROVE", kind: "CITY" },
        { base: "FOREST GROVE CITY", kind: null },
      ],
    ],
    ["VILLAGE OF MERMENTAU WATER SYSTEM", [{ base: "MERMENTAU", kind: "VILLAGE" }]],
    ["PERRYTON MUNICIPAL WATER SYSTEM", [{ base: "PERRYTON", kind: null }]],
    [
      "KANSAS CITY WATER SERVICES",
      [
        { base: "KANSAS", kind: "CITY" },
        { base: "KANSAS CITY", kind: null },
      ],
    ],
    [
      "DARLINGTON CITY OF (SC1610001)",
      [
        { base: "DARLINGTON", kind: "CITY" },
        { base: "DARLINGTON CITY", kind: null },
      ],
    ],
    [
      "SEMINOLE COUNTY NORTHWEST",
      [
        { base: "SEMINOLE", kind: "COUNTY" },
        { base: "SEMINOLE COUNTY NORTHWEST", kind: null },
      ],
    ],
    [
      "ELLSWORTH BORO WATER DEPT",
      [
        { base: "ELLSWORTH", kind: "BOROUGH" },
        { base: "ELLSWORTH BOROUGH", kind: null },
      ],
    ],
    [
      "CAÑON CITY",
      [
        { base: "CANON", kind: "CITY" },
        { base: "CANON CITY", kind: null },
      ],
    ],
    ["CITY OF COLLEGE STATION", [{ base: "COLLEGE STATION", kind: "CITY" }]],
    ["GROSSE POINTE PARK", [{ base: "GROSSE POINTE PARK", kind: null }]],
    // A village word in the middle is not read as the village ("a subdivision of Lake").
    ["LAKE VILLAGE ESTATES", [{ base: "LAKE VILLAGE ESTATES", kind: null }]],
  ])("reads %s", (name, readings) => {
    expect(parseSystemName(name)).toEqual({ ok: true, readings });
  });

  it.each([
    ["DALLAS COUNTY MUD 4", "district_or_company_name"],
    ["EASTERN MUNICIPAL WD", "district_or_company_name"],
    ["EAST WINDSOR MUA", "district_or_company_name"],
    ["BROOKE COUNTY PSD", "district_or_company_name"],
    ["DUVAL COUNTY CRD BENAVIDES", "district_or_company_name"],
    ["FULTON COUNTY WATER AUTHORI", "district_or_company_name"],
    ["BARTON COUNTY COMMUNITY COLLEGE", "district_or_company_name"],
    ["HANLEY VILLAGE WATER ASSOCIATION", "district_or_company_name"],
    ["NORTHERN PERRY CO WATER", "district_or_company_name"],
    ["GENEVA WD #13", "district_or_company_name"],
    ["ALEXANDER TOWN 2", "numbered_system"],
    ["WATER DEPARTMENT", "no_place_name"],
  ])("rejects %s (%s)", (name, reason) => {
    expect(parseSystemName(name)).toEqual({ ok: false, reason });
  });
});

const govs: MatchGovernment[] = [
  {
    id: "100001",
    name: "CITY OF AMITY",
    gov_type: "municipal",
    state: "OR",
    fips_county: "071",
    population: 1767,
  },
  {
    id: "100002",
    name: "COUNTY OF MONTGOMERY",
    gov_type: "county",
    state: "NC",
    fips_county: "123",
    population: 25000,
  },
  {
    id: "100003",
    name: "VILLAGE OF GLADSTONE",
    gov_type: "municipal",
    state: "IL",
    fips_county: "071",
    population: 280,
  },
  {
    id: "100004",
    name: "TOWNSHIP OF GLADSTONE",
    gov_type: "township",
    state: "IL",
    fips_county: "071",
    population: 500,
  },
  {
    id: "100005",
    name: "TOWN OF ALMA",
    gov_type: "township",
    state: "WI",
    fips_county: "011",
    population: 300,
  },
  {
    id: "100006",
    name: "VILLAGE OF ALMA",
    gov_type: "municipal",
    state: "WI",
    fips_county: "011",
    population: 700,
  },
  {
    id: "100007",
    name: "CITY OF ALMA",
    gov_type: "municipal",
    state: "WI",
    fips_county: "011",
    population: 800,
  },
  {
    id: "100008",
    name: "CITY OF SPRINGFIELD",
    gov_type: "municipal",
    state: "OH",
    fips_county: "023",
    population: 58000,
  },
  {
    id: "100009",
    name: "TOWNSHIP OF SPRINGFIELD",
    gov_type: "township",
    state: "OH",
    fips_county: "023",
    population: 11000,
  },
  {
    id: "100010",
    name: "CITY OF KANSAS CITY",
    gov_type: "municipal",
    state: "MO",
    fips_county: "095",
    population: 508000,
  },
  {
    id: "100011",
    name: "CITY OF COCOA",
    gov_type: "municipal",
    state: "FL",
    fips_county: "009",
    population: 19000,
  },
  {
    id: "100012",
    name: "CITY OF EUBANK",
    gov_type: "municipal",
    state: "KY",
    fips_county: "199",
    population: 300,
  },
  {
    id: "100013",
    name: "BOROUGH OF SPRINGFIELD",
    gov_type: "municipal",
    state: "PA",
    fips_county: "045",
    population: 900,
  },
  {
    id: "100014",
    name: "TOWN OF MERTENS",
    gov_type: "municipal",
    state: "TX",
    fips_county: "109",
    population: 149,
  },
  {
    id: "100015",
    name: "CITY OF UNION",
    gov_type: "municipal",
    state: "TN",
    fips_county: "131",
    population: 1000,
  },
  {
    id: "100016",
    name: "VILLAGE OF UNION CITY",
    gov_type: "municipal",
    state: "TN",
    fips_county: "131",
    population: 1100,
  },
];
const index = buildGovernmentIndex(govs);
const sys = (
  name: string,
  state: string,
  population_served: number | null = 1000,
  owner_type = "L",
) => ({
  name,
  state,
  owner_type,
  population_served,
});
const counties = (...c: string[]) => new Set(c);

describe("matchWaterSystem", () => {
  const cases: [
    string,
    ReturnType<typeof sys>,
    Set<string>,
    string | null,
    WaterMatchReason,
    string | null,
  ][] = [
    [
      "a typed name in a county it serves",
      sys("AMITY, CITY OF", "OR", 1810),
      counties("071"),
      "100001",
      "matched",
      "name_type_county_population",
    ],
    [
      "a private owner, whatever the name",
      sys("AMITY, CITY OF", "OR", 1810, "P"),
      counties("071"),
      null,
      "owner_not_local_government",
      null,
    ],
    [
      "a public/private partnership owner",
      sys("AMITY WATER DEPT", "OR", 1810, "M"),
      counties("071"),
      "100001",
      "matched",
      "name_county_population",
    ],
    [
      "a district name",
      sys("AMITY WATER DISTRICT", "OR"),
      counties("071"),
      null,
      "district_or_company_name",
      null,
    ],
    [
      "a place with no government",
      sys("CITY OF NOWHERE", "OR"),
      counties("071"),
      null,
      "no_government_name_match",
      null,
    ],
    [
      "the right name in another state",
      sys("CITY OF AMITY", "AR"),
      counties("071"),
      null,
      "no_government_name_match",
      null,
    ],
    ["no county listed", sys("CITY OF AMITY", "OR"), counties(), null, "no_county_served", null],
    [
      "a county the government is not in",
      sys("CITY OF AMITY", "OR"),
      counties("005"),
      null,
      "county_mismatch",
      null,
    ],
    [
      "a county system",
      sys("MONTGOMERY COUNTY WATER SYSTEM", "NC", 15000),
      counties("123"),
      "100002",
      "matched",
      "name_type_county_population",
    ],
    [
      "a bare name never joins a county",
      sys("MONTGOMERY WATER", "NC", 15000),
      counties("123"),
      null,
      "no_government_name_match",
      null,
    ],
    [
      "a bare name: the village over the township",
      sys("GLADSTONE", "IL", 387),
      counties("071"),
      "100003",
      "matched",
      "name_county_population_municipal",
    ],
    [
      "a township name joins the township",
      sys("GLADSTONE TOWNSHIP", "IL", 400),
      counties("071"),
      "100004",
      "matched",
      "name_type_county_population",
    ],
    [
      "a bare name with a city AND a village of it",
      sys("ALMA WATERWORKS", "WI", 769),
      counties("011"),
      null,
      "ambiguous",
      null,
    ],
    [
      "the type word picks the village",
      sys("ALMA VILLAGE", "WI", 650),
      counties("011"),
      "100006",
      "matched",
      "name_type_county_population",
    ],
    [
      "a city word with a city and a village: the city",
      sys("CITY OF ALMA", "WI", 790),
      counties("011"),
      "100007",
      "matched",
      "name_type_county_population",
    ],
    [
      "a bare name far too large for the city",
      sys("SPRINGFIELD", "OH", 800_000),
      counties("023"),
      null,
      "population_implausible",
      null,
    ],
    [
      "a bare name far too small for the city",
      sys("SPRINGFIELD", "OH", 100),
      counties("023"),
      null,
      "population_implausible",
      null,
    ],
    [
      "Kansas City (type word inside the name)",
      sys("KANSAS CITY WATER SERVICES", "MO", 500_000),
      counties("095"),
      "100010",
      "matched",
      "name_county_population",
    ],
    [
      "a typed name may serve many times its people",
      sys("COCOA, CITY OF", "FL", 294_039),
      counties("009"),
      "100011",
      "matched",
      "name_type_county_population",
    ],
    [
      "a bare name may not",
      sys("EUBANK WATER SYSTEM", "KY", 12_492),
      counties("199"),
      null,
      "population_implausible",
      null,
    ],
    [
      "a township word never joins a borough",
      sys("SPRINGFIELD TOWNSHIP", "PA", 800),
      counties("045"),
      null,
      "no_government_name_match",
      null,
    ],
    [
      "a city word joins a Census town (TX)",
      sys("CITY OF MERTENS", "TX", 180),
      counties("109"),
      "100014",
      "matched",
      "name_type_county_population",
    ],
    [
      "Union City: the city of Union or the place Union City",
      sys("UNION CITY", "TN", 1000),
      counties("131"),
      null,
      "ambiguous",
      null,
    ],
    [
      "an unknown population is not held against a join",
      sys("CITY OF AMITY", "OR", null),
      counties("071"),
      "100001",
      "matched",
      "name_type_county_population",
    ],
  ];

  it.each(cases)("%s", (_label, s, c, id, reason, method) => {
    expect(matchWaterSystem(s, c, index)).toEqual({
      government_id: id,
      match_reason: reason,
      match_method: method,
    });
  });

  it("every reason and method is described, and the cases above reach every one but the store's", () => {
    for (const k of WATER_MATCH_REASON_KEYS) expect(WATER_MATCH_REASONS[k].trim()).not.toBe("");
    const reached = new Set<string>(cases.map((c) => c[4]));
    reached.add("numbered_system"); // parseSystemName cases
    reached.add("no_place_name");
    reached.add("government_not_in_directory"); // upsertWaterSystems, below
    expect([...reached].sort()).toEqual([...WATER_MATCH_REASON_KEYS].sort());
    expect(new Set(cases.map((c) => c[5]).filter(Boolean))).toEqual(
      new Set(Object.keys(WATER_MATCH_METHODS)),
    );
  });
});

const unjoined = {
  government_id: null,
  match_method: null,
  match_reason: "no_government_name_match",
} as const;

function row(over: Partial<WaterSystemRow> = {}): WaterSystemRow {
  return {
    pwsid: "OR4100041",
    name: "AMITY, CITY OF",
    state: "OR",
    owner_type: "L",
    population_served: 1810,
    service_connections: 700,
    source_water: "SW",
    is_wholesaler: false,
    counties_served: "071",
    cities_served: "AMITY",
    violations_5y: 1,
    health_violations_5y: 1,
    open_health_violations: 0,
    lead_copper_violations_5y: 0,
    last_health_violation: "2024-01-01",
    lead_90th_mg_l: 0.004,
    lead_90th_date: "2025-06-30",
    lead_exceedances_5y: 0,
    government_id: "100001",
    match_method: "name_type_county_population",
    match_reason: "matched",
    ...over,
  };
}

describe("buildWaterRows", () => {
  it("puts areas, aggregates and the match on each system", () => {
    const areas = new Map<string, ServedAreas>([
      ["OR4100041", { counties: new Set(["071", "005"]), cities: new Set(["AMITY"]) }],
    ]);
    const keep = new Set(["OR4100041"]);
    const [r] = buildWaterRows(
      [
        {
          pwsid: "OR4100041",
          name: "AMITY, CITY OF",
          state: "OR",
          owner_type: "L",
          population_served: 1810,
          service_connections: 700,
          source_water: "SW",
          is_wholesaler: false,
          as_of: "2026-09-30",
        },
      ],
      areas,
      new ViolationAggregator(keep, "2021-10-01"),
      new LeadAggregator(keep, "2021-10-01"),
      index,
    );
    expect(r).toMatchObject({
      counties_served: "005,071",
      cities_served: "AMITY",
      violations_5y: 0,
      lead_90th_mg_l: null,
      government_id: "100001",
      match_reason: "matched",
    });
    expect(validateWaterRow(r)).toEqual(r);
  });
});

describe("validateWaterRow", () => {
  it("accepts a joined and an unjoined row", () => {
    expect(validateWaterRow(row())).toEqual(row());
    const un = row({ government_id: null, match_method: null, match_reason: "ambiguous" });
    expect(validateWaterRow(un)).toEqual(un);
  });

  it.each([
    [{ pwsid: "OR41" }, /pwsid/],
    [{ match_reason: "guessed" }, /match_reason/],
    [{ match_method: "vibes" }, /match_method/],
    [{ government_id: null }, /disagree/],
    [{ match_reason: "ambiguous" }, /disagree/],
    [{ counties_served: "71" }, /counties_served/],
    [{ lead_90th_mg_l: -1 }, /lead_90th_mg_l/],
    [{ violations_5y: 1.5 }, /violations_5y/],
    [{ last_health_violation: "01/01/2024" }, /last_health_violation/],
    [{ is_wholesaler: "N" }, /is_wholesaler/],
  ])("refuses %o", (over, err) => {
    expect(() => validateWaterRow({ ...row(), ...over })).toThrow(err);
  });

  it("refuses a non-object", () => {
    expect(() => validateWaterRow(null)).toThrow(WaterInputError);
  });
});

describe("storage (real SQLite with the migrations)", () => {
  const AS_OF = "2026-09-30"; // EPA_WATER_AS_OF for 2026-12-03, the seeded download day
  async function seeded() {
    const { db, sqlite } = await migratedD1();
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (?, ?, 'u', ?, 'x', 1, '2026-12-03')`,
      )
      .all(1, "census_gus", "k1");
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (?, ?, 'u', ?, 'x', 1, '2026-12-03')`,
      )
      .all(2, EPA_SDWA_SOURCE, "k2");
    const gov = sqlite.prepare(
      `INSERT INTO governments (id, name, gov_type, state, fips_state, fips_county, population,
                                snapshot_id, updated_at, is_active)
       VALUES (?, ?, ?, ?, '41', ?, ?, 1, '2026-10-01', ?)`,
    );
    gov.all("100001", "CITY OF AMITY", "municipal", "OR", "071", 1767, 1);
    gov.all("100002", "CITY OF GONE", "municipal", "OR", "071", 50, 0);
    gov.all("100003", "COUNTY OF YAMHILL", "county", "OR", "071", 110000, 1);
    gov.all("100004", "CITY OF OTHER", "municipal", "WA", "011", 900, 1);
    return { db, sqlite };
  }

  it("refuses a new file until EPA_WATER_AS_OF has its quarter, and says which line to add", async () => {
    const { db, sqlite } = await seeded();
    sqlite.exec("UPDATE source_snapshots SET fetched_at = '2027-01-20T08:00:00Z' WHERE id = 2");
    await expect(upsertWaterSystems(db, 2, "2026-12-31", [])).rejects.toThrow(
      /no entry for this file; add "2027-01-20": "2026-12-31"/,
    );
    await expect(upsertWaterSystems(db, 2, "2026-12-31", [row()])).rejects.toThrow(/no entry/);
    expect(sqlite.prepare("SELECT COUNT(*) n FROM src_epa_water_systems").get()).toEqual({ n: 0 });
    const known = { "2027-01-20": "2026-12-31" };
    expect(epaAsOfProblem("2027-01-20T08:00:00Z", "2026-12-31", known)).toBeNull();
    expect(epaAsOfProblem("2027-01-20", "2026-09-30", known)).toMatch(/runs to 2026-12-31, but/);
    expect(epaAsOfProblem("2027-01-20", "2026-12-30", known)).toMatch(/last day of a quarter/);
  });

  it("every recorded quarter ended before its file was downloaded", () => {
    for (const [day, asOf] of Object.entries(EPA_WATER_AS_OF)) {
      expect(epaAsOfProblem(day, asOf)).toBeNull();
      expect(asOf < day).toBe(true);
    }
  });

  it("refuses another source's snapshot and an unknown one", async () => {
    const { db } = await seeded();
    await expect(upsertWaterSystems(db, 1, AS_OF, [row()])).rejects.toThrow(
      /census_gus, not epa_sdwa/,
    );
    await expect(upsertWaterSystems(db, 9, AS_OF, [row()])).rejects.toThrow(/unknown snapshot/);
    await expect(upsertWaterSystems(db, 2, AS_OF, [row(), row()])).rejects.toThrow(
      /duplicate pwsid/,
    );
  });

  it("stores rows, unjoins an inactive government, replaces on re-post, and reports coverage", async () => {
    const { db, sqlite } = await seeded();
    const rows = [
      row(),
      row({ pwsid: "OR4100099", name: "AMITY WATER 2", population_served: 50 }),
      row({ pwsid: "OR4100100", name: "CITY OF GONE", government_id: "100002" }),
      row({
        pwsid: "OR4100101",
        name: "WILLAMINA WATER DISTRICT",
        owner_type: "L",
        government_id: null,
        match_method: null,
        match_reason: "district_or_company_name",
      }),
      row({
        pwsid: "OR4100102",
        name: "PRIVATE CO",
        owner_type: "P",
        government_id: null,
        match_method: null,
        match_reason: "owner_not_local_government",
      }),
    ];
    expect(await upsertWaterSystems(db, 2, AS_OF, rows)).toEqual({
      upserted: 5,
      joined: 2,
      not_in_directory: 1,
    });
    expect(
      sqlite
        .prepare(
          `SELECT pwsid, government_id, match_method, match_reason, is_wholesaler, lead_90th_mg_l
           FROM src_epa_water_systems ORDER BY pwsid`,
        )
        .all()
        .slice(0, 3),
    ).toEqual([
      {
        pwsid: "OR4100041",
        government_id: "100001",
        match_method: "name_type_county_population",
        match_reason: "matched",
        is_wholesaler: 0,
        lead_90th_mg_l: 0.004,
      },
      {
        pwsid: "OR4100099",
        government_id: "100001",
        match_method: "name_type_county_population",
        match_reason: "matched",
        is_wholesaler: 0,
        lead_90th_mg_l: 0.004,
      },
      {
        pwsid: "OR4100100",
        government_id: null,
        match_method: null,
        match_reason: "government_not_in_directory",
        is_wholesaler: 0,
        lead_90th_mg_l: 0.004,
      },
    ]);
    // Re-posting replaces in place.
    await upsertWaterSystems(db, 2, AS_OF, [row({ open_health_violations: 3 })]);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n, SUM(open_health_violations) o FROM src_epa_water_systems`)
        .get(),
    ).toEqual({ n: 5, o: 3 });

    sqlite.prepare(`UPDATE source_snapshots SET row_count = 5 WHERE id = 2`).all();
    const status = await waterStatus(db);
    expect(status).toMatchObject({ rows: 5, joined_rows: 2, local_owner_rows: 4 });
    expect(status.snapshot?.id).toBe(2);
    expect(status.reasons.find((r) => r.match_reason === "matched")).toEqual({
      match_reason: "matched",
      rows: 2,
      population_served: 1860,
    });
    // Two systems, one government: counted once; the inactive government is not in the base.
    expect(status.coverage.find((c) => c.gov_type === "all")).toMatchObject({
      governments: 3,
      with_system: 1,
      population: 1767 + 110000 + 900,
      pop_with_system: 1767,
    });
    expect(status.coverage.find((c) => c.gov_type === "municipal")).toMatchObject({
      governments: 2,
      with_system: 1,
      pct: 50,
    });
  });

  it("the coverage query scans no derived table in a join (D1 builds no automatic index)", async () => {
    const { sqlite } = await seeded();
    // D1 behaves as if automatic indexes were off; local SQLite would hide a nested-loop scan.
    sqlite.exec("PRAGMA automatic_index = OFF");
    const plan = sqlite
      .prepare(`EXPLAIN QUERY PLAN SELECT g.gov_type, COUNT(*) ${WATER_COVERAGE_FROM} GROUP BY 1`)
      .all(2)
      .map((r) => String(r["detail"]));
    expect(plan.some((d) => /LEFT-JOIN/.test(d))).toBe(false);
    expect(plan.filter((d) => /^SCAN /.test(d))).toEqual(["SCAN governments"]);
  });

  it("status before any load, and the governments list the loader reads", async () => {
    const { db } = await seeded();
    expect(await waterStatus(db)).toMatchObject({ snapshot: null, rows: 0, coverage: [] });
    expect(await listMatchGovernments(db, "OR")).toEqual([
      {
        id: "100001",
        name: "CITY OF AMITY",
        gov_type: "municipal",
        state: "OR",
        fips_county: "071",
        population: 1767,
      },
      {
        id: "100003",
        name: "COUNTY OF YAMHILL",
        gov_type: "county",
        state: "OR",
        fips_county: "071",
        population: 110000,
      },
    ]);
    await expect(listMatchGovernments(db, "Oregon")).rejects.toThrow(/two-letter/);
  });
});
