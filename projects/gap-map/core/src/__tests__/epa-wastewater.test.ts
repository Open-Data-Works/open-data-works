import { describe, expect, it } from "vitest";
import {
  type SewagePermit,
  type WastewaterGovernment,
  WASTEWATER_HOLDERS,
  WASTEWATER_MATCH_REASONS,
  WastewaterRecords,
  createWastewaterMatcher,
  fiscalQuarterEnd,
  wastewaterQuarters,
} from "../epa-wastewater.js";

const gov = (
  id: string,
  name: string,
  gov_type: string,
  state: string,
  fips: string,
): WastewaterGovernment => ({
  id,
  name,
  gov_type,
  state,
  fips_state: fips.slice(0, 2),
  fips_county: fips.slice(2),
  population: null,
});
const GOVS = [
  gov("1", "VILLAGE OF PHELPS", "municipal", "NY", "36069"),
  gov("2", "TOWN OF PHELPS", "township", "NY", "36069"),
  gov("3", "CITY OF OMAHA", "municipal", "NE", "31055"),
  gov("4", "COUNTY OF PUTNAM", "county", "OH", "39137"),
  gov("5", "BOROUGH OF BIG RUN", "municipal", "PA", "42065"),
  gov("6", "CITY OF PRINCETON", "municipal", "MN", "27095"),
  gov("7", "CITY OF OPP", "municipal", "AL", "01039"),
  gov("8", "CITY OF NEW YORK", "municipal", "NY", "36061"),
  gov("9", "CITY OF LEWISTON", "municipal", "ME", "23001"),
  gov("10", "CITY OF AUBURN", "municipal", "ME", "23001"),
  gov("11", "COUNTY OF CAMDEN", "county", "MO", "29029"),
  gov("12", "BOROUGH OF MCKEAN", "municipal", "PA", "42049"),
  gov("13", "CITY OF POUGHKEEPSIE", "municipal", "NY", "36027"),
  gov("15", "CITY OF PALMER TOWN", "municipal", "MA", "25013"),
  gov("16", "TOWN OF TOLLAND", "township", "CT", "09110"),
  gov("17", "COUNTY OF STARK", "county", "OH", "39151"),
  gov("18", "CITY OF FRANKLIN", "municipal", "OH", "39165"),
  gov("19", "CITY OF NEW FRANKLIN", "municipal", "OH", "39153"),
  gov("20", "TOWN OF WAUPUN", "township", "WI", "55039"),
  gov("21", "CITY OF WAUPUN", "municipal", "WI", "55027"),
  gov("22", "TOWN OF ALGOMA", "township", "WI", "55139"),
  gov("23", "CITY OF ALGOMA", "municipal", "WI", "55061"),
  gov("24", "TOWN OF WINFIELD", "municipal", "IN", "18089"),
  gov("25", "TOWNSHIP OF WINFIELD", "township", "IN", "18089"),
  gov("14", "TOWN OF HOLYOKE", "township", "MA", "25013"),
  gov("26", "BOROUGH OF PORT ROYAL", "municipal", "PA", "42067"),
  gov("27", "TOWNSHIP OF SILVER LAKE", "township", "PA", "42115"),
  gov("28", "BOROUGH OF ADAMSTOWN", "municipal", "PA", "42071"),
  gov("29", "CITY OF JAMESTOWN", "municipal", "NY", "36013"),
  gov("30", "COUNTY OF BLACK HAWK", "county", "IA", "19013"),
  gov("31", "COUNTY OF LAKE", "county", "OH", "39085"),
  gov("132369", "COUNTY OF FAIRFIELD", "county", "OH", "39045"),
  gov("32", "COUNTY OF HOLMES", "county", "OH", "39075"),
  gov("33", "COUNTY OF CALLAWAY", "county", "MO", "29027"),
  gov("34", "CITY OF STROUD", "municipal", "OK", "40081"),
  { ...gov("35", "CITY OF LINCOLN CENTER", "municipal", "KS", "20105"), mail_city: "LINCOLN" },
  gov("36", "CITY OF MONTGOMERY CITY", "municipal", "MO", "29139"),
  { ...gov("37", "VILLAGE OF MATAMORAS", "municipal", "OH", "39167"), mail_city: "NEW MATAMORAS" },
  { ...gov("38", "CITY OF HORACE", "municipal", "KS", "20071"), mail_city: "TRIBUNE" },
];
const match = createWastewaterMatcher(
  GOVS,
  new Map([
    ["6", ["27141"]],
    ["21", ["55039"]],
  ]),
);
const permit = (holder: string, state: string, county: string, more: Partial<SewagePermit> = {}) =>
  match({ id: "XX0000001", name: holder, holder, state, county, owner: "MWD", ...more });

describe("names a second review found missed or mislabeled", () => {
  it.each([
    // PORT and LAKE are part of the place's name here, not a port or lake district.
    ["PORT ROYAL BORO MUNI AUTH JUNIATA CNTY", "PA", "42067", "26", "utility"],
    ["SILVER LAKE TWP MUNI AUTH SUSQUEHANNA CNTY", "PA", "42115", "27", "utility"],
    ["ADAMSTOWN BORO BERKS & LANCASTER CNTY", "PA", "42071", "28", "holder"],
    ["JAMESTOWN (C) BOARD OF PUB UTILITIES", "NY", "36013", "29", "utility"],
    [
      "The Board of Water and Sewer Commissioners for the City of Opp",
      "AL",
      "01039",
      "7",
      "utility",
    ],
    // A hand-checked name is compared after CO is spelled out.
    ["Fairfield Co Utilities", "OH", "39045", "132369", "utility"],
    // A county's own board is the county, not a separate utility.
    ["BLACK HAWK COUNTY BOARD OF SUPERVISORS", "IA", "19013", "30", "holder"],
  ])("%s", (holder, state, county, government_id, how) => {
    expect(permit(holder, state, county)).toEqual({ government_id, how });
  });

  it("still leaves a county's port authority out", () => {
    expect(permit("Lake County Port Authority", "OH", "39085").government_id).toBeNull();
  });
});

describe("kinds the second blind check found missed", () => {
  it.each([
    // Ohio's county commissioners run these: Ohio Revised Code 6117.01.
    ["Holmes County Sewer District", "OH", "39075", "32"],
    ["HOLMES CO SD", "OH", "39075", "32"],
    ["Stroud Utilities Authority-North", "OK", "40081", "34"],
  ])("reads %s as its government's utility", (holder, state, county, id) => {
    expect(permit(holder, state, county)).toEqual({ government_id: id, how: "utility" });
  });

  it("reads an Ohio county's sewer district on an earlier permit", () => {
    expect(
      permit("Mt Hope WWTP", "OH", "39075", { past: ["Holmes County Sewer District"] }),
    ).toEqual({ government_id: "32", how: "utility" });
  });

  it.each([
    ["Holmes County Regional Sewer District", "OH", "39075"], // chapter 6119: its own body
    ["Holmes Co Water & Sewer Dist #2", "OH", "39075"],
    ["Callaway County Sewer District", "MO", "29027"], // another state's law
    ["Holmes County Sewer District No. 9", "OH", "39075"],
    ["Holmes County School District", "OH", "39075"],
  ])("leaves %s out", (holder, state, county) => {
    expect(permit(holder, state, county).government_id).toBeNull();
  });

  it.each([
    ["LINCOLN, CITY OF (WWTP)", "KS", "20105", "35"],
    ["City of Montgomery", "MO", "29139", "36"],
    ["New Matamoras, Village of", "OH", "39167", "37"],
  ])("knows %s by its mailing address or without the last CITY", (holder, state, county, id) => {
    expect(permit(holder, state, county)).toEqual({ government_id: id, how: "holder" });
  });

  it("does not take a neighbour that only shares the post office", () => {
    expect(permit("TRIBUNE, CITY OF", "KS", "20071").government_id).toBeNull();
  });
});

describe("quarters", () => {
  it("are federal fiscal quarters that ended 75 days before the file", () => {
    expect(fiscalQuarterEnd("20241")).toBe("2023-12-31");
    expect(fiscalQuarterEnd("20264")).toBe("2026-09-30");
    expect(() => fiscalQuarterEnd("20265")).toThrow(/not a quarter/);
    const q = wastewaterQuarters("2026-12-20");
    expect([q.length, q[0], q[11]]).toEqual([12, "20241", "20264"]);
    expect(wastewaterQuarters("2026-12-10")[11]).toBe("20263");
    expect(wastewaterQuarters("2027-03-20")[11]).toBe("20271");
  });
});

describe("createWastewaterMatcher", () => {
  it.each([
    ["PHELPS (V)", "NY", "36069", "1", "holder"],
    ["PHELPS (T)", "NY", "36069", "2", "holder"],
    ["Omaha, City of - Papillion Creek", "NE", "31055", "3", "holder"],
    ["OMAHA MISSOURI RIVER WWTF", "NE", "31055", "3", "name"],
    ["PUTNAM CO BRD COMM", "OH", "39137", "4", "holder"],
    ["BIG RUN BORO JEFFERSON CNTY", "PA", "42065", "5", "holder"],
    ["BIG RUN BORO MUNI AUTH", "PA", "42065", "5", "utility"],
    ["Utilities Board of the City of Opp", "AL", "01039", "7", "utility"],
    ["NYC DEPT OF ENVIR PROTECTION", "NY", "36061", "8", "holder"],
    ["HOLYOKE W P C F", "MA", "25013", "14", "name"],
    ["PALMER W P C F", "MA", "25013", "15", "name"],
    ["Omaha (City of)", "NE", "31055", "3", "holder"],
    ["Mayor and Council, Town of Phelps", "NY", "36069", "2", "holder"],
    ["CITY OF OMAHA, SEWERAGE & DRAINAGE", "NE", "31055", "3", "holder"],
    ["Omaha Water System", "NE", "31055", "3", "utility"],
    ["City of Omaha Water Pollution Control", "NE", "31055", "3", "holder"],
    // EPA lists the old county, Census the planning region.
    ["TOLLAND WPCF", "CT", "09013", "16", "name"],
    ["Stark Co Comm Sanitary Engineer", "OH", "39151", "17", "holder"],
    ["Stark Co", "OH", "39151", "17", "holder"],
    // The plant is across the county line from its city.
    ["Princeton WWTP", "MN", "27141", "6", "name"],
  ])("%s, %s %s is government %s by %s", (holder, state, county, government_id, how) => {
    expect(permit(holder, state, county)).toEqual({ government_id, how });
  });

  it.each([
    ["CITY OF OMAHA, CITY OF OPP", "NE", "31055"],
    ["Omaha American Water", "NE", "31055"],
    ["PUTNAM COUNTY REGIONAL SEWER DISTRICT", "OH", "39137"],
    ["STARK CO REGIONAL WWTP", "OH", "39151"],
    ["STARK CO BOARD OF EDUCATION", "OH", "39151"],
    ["STARK CO SD NO 11", "OH", "39151"],
    ["Camden County Water Supply No. 5", "MO", "29029"],
    ["LEWISTON-AUBURN WATER POLLUTION", "ME", "23001"],
    ["PUTNAM COUNTY WRD", "OH", "39137"],
    ["PUTNAM CO RWSD #1", "OH", "39137"],
    ["Putnam County Sheriff's Office", "OH", "39137"],
    ["Consolidated Sewerage District #1 - County of Putnam", "OH", "39137"],
    ["MCKEAN TWP SUPERVISORS", "PA", "42049"],
    ["POUGHKEEPSIE (T) ARLINGTON WWTP", "NY", "36027"],
    ["Omaha Estates Homeowners Association", "NE", "31055"],
    ["OPP BOARD OF EDUCATION", "AL", "01039"],
    ["OPP WWTP", "AL", "01041"],
  ])("%s is no government's", (holder, state, county) => {
    expect(permit(holder, state, county).government_id).toBeNull();
  });

  it("gives a private owner's plant to no city unless the city holds the permit", () => {
    expect(permit("OMAHA", "NE", "31055", { owner: "POF" }).government_id).toBeNull();
    expect(permit("City of Omaha", "NE", "31055", { owner: "POF" }).government_id).toBe("3");
  });

  it("reads an earlier permit's holder when the current one names only the plant", () => {
    const plant = (holder: string, past: string[], state = "OH", county = "39137") =>
      permit(holder, state, county, { past });
    expect(plant("Reed Road WWTP", ["Reed Road WWTP", "Putnam Co Comm"])).toEqual({
      government_id: "4",
      how: "earlier",
    });
    // A company or district now holds it, so an earlier holder no longer counts.
    expect(plant("Putnam American Water WWTP", ["Putnam Co Comm"]).government_id).toBeNull();
    expect(plant("Acme Utilities LLC", ["City of Omaha"], "NE", "31055").government_id).toBeNull();
    // The last holder that is not a plant's name settles it, even when that is another body.
    expect(plant("Reed Road WWTP", ["Acme LLC", "Putnam Co Comm"]).government_id).toBeNull();
  });

  it("does not give a namesake across the state a plant that names the longer place", () => {
    const at = (name: string, county: string) =>
      permit("Franklin, City of", "OH", county, { name }).government_id;
    expect(at("CITY OF NEW FRANKLIN", "39153")).toBe("19");
    expect(at("FRANKLIN WWTP", "39165")).toBe("18");
  });

  it("uses the kind of place in the plant's name", () => {
    const more = { name: "WAUPUN CITY WWTF" };
    expect(permit("WAUPUN WWTF", "WI", "55039", more).government_id).toBe("21");
    expect(permit("WAUPUN WWTF", "WI", "55039").government_id).toBe("20");
  });

  it("does not take a district's plant for the town it is named for", () => {
    expect(permit("OPP WWTP", "AL", "01039", { name: "OPP SD WWTP" }).government_id).toBeNull();
  });

  it("trusts the ZIP code's county over EPA's when only a name decides", () => {
    const algoma = (zip_county?: string) =>
      permit("ALGOMA WWTF", "WI", "55139", zip_county ? { zip_county } : {}).government_id;
    expect(algoma()).toBe("22");
    expect(algoma("55061")).toBe("23");
    expect(algoma("55001")).toBe("22");
    expect(permit("Town of Algoma", "WI", "55139", { zip_county: "55061" }).government_id).toBe(
      "22",
    );
  });

  it("does not read an earlier plant name as a holder", () => {
    const past = ["WINFIELD TOWNSHIP WWTP"];
    expect(permit("WINFIELD WWTP", "IN", "18089", { past }).government_id).toBe("24");
  });

  it("finds the county in the names when EPA lists none", () => {
    expect(permit("BIG RUN BORO JEFFERSON CNTY", "PA", "").government_id).toBe("5");
    expect(permit("BIG RUN WWTP", "PA", "")).toMatchObject({ reason: "no_county" });
  });

  it("leaves out storm water and pipes, but not a plant that lists its pipes", () => {
    const name = (n: string) => permit("City of Omaha", "NE", "31055", { name: n });
    expect(name("CITY OF OMAHA MS4")).toMatchObject({ reason: "not_a_plant" });
    expect(name("OMAHA COMBINED SEWER OVERFLOWS")).toMatchObject({ reason: "not_a_plant" });
    for (const n of ["OMAHA LANDFILL", "OMAHA POTABLE WTP", "OMAHA RAW WATER INTAKE"])
      expect(name(n)).toMatchObject({ reason: "not_a_plant" });
    const zoo = { name: "ZOO", id: "TX0133531" };
    expect(permit("City of Omaha", "NE", "31055", zoo)).toMatchObject({ reason: "not_a_plant" });
    expect(name("OMAHA WTP").government_id).toBe("3");
    expect(name("OMAHA WWTP & COMBINED SEWERS").government_id).toBe("3");
  });

  it("names each hand-checked holder once, and explains every reason", () => {
    const keys = WASTEWATER_HOLDERS.map((h) => `${h.state}${h.holder.source}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Object.values(WASTEWATER_MATCH_REASONS).every((r) => r.length > 10)).toBe(true);
  });
});

describe("WastewaterRecords", () => {
  const get =
    (r: Record<string, string>) =>
    (c: string): string =>
      r[c] ?? "";
  const records = new WastewaterRecords(["20263", "20264"]);
  const add = (
    id: string,
    holder: string,
    more: Partial<Record<"kind" | "status" | "version" | "type" | "sic" | "name", string>> = {},
  ) => {
    records.permit(
      get({
        EXTERNAL_PERMIT_NMBR: id,
        VERSION_NMBR: more.version ?? "0",
        FACILITY_TYPE_INDICATOR: more.kind ?? "POTW",
        PERMIT_TYPE_CODE: more.type ?? "NPD",
        PERMIT_STATUS_CODE: more.status ?? "EFF",
        PERMIT_NAME: holder,
      }),
    );
    if (more.sic)
      records.sic(get({ NPDES_ID: id, SIC_CODE: more.sic, PRIMARY_INDICATOR_FLAG: "Y" }));
    records.facility(
      get({
        NPDES_ID: id,
        FACILITY_NAME: more.name ?? "PLANT",
        FACILITY_TYPE_CODE: "MWD",
        STATE_CODE: "OH",
        COUNTY_CODE: "OH137",
      }),
      new Map([["OH", "39"]]),
    );
  };
  const quarter = (id: string, q: string, over: string, late: string) =>
    records.history(get({ NPDES_ID: id, YEARQTR: q, NUME90Q: over, NUMD8090Q: late }));

  add("OH0000001", "Putnam County", { status: "EXP" });
  add("OH0000001", "Old Holder", { version: "3" });
  // Ended, though a past term still reads as effective.
  add("OH0000010", "Putnam County", { status: "TRM" });
  add("OH0000010", "Putnam County", { version: "2" });
  add("OH0000002", "Putnam  County", { sic: "4952" });
  add("OH0000003", "J DOE", { kind: "NON-POTW", sic: "4952", name: "DOE SFTF" });
  add("OH0000004", "Acme Steel", { kind: "NON-POTW", sic: "3312" });
  add("OH0000005", "Putnam County", { status: "TRM" });
  add("OH0000006", "Putnam County", { type: "GPC" });
  add("OHL000007", "Putnam County");
  add("OH0000008", "Putnam County", { sic: "4941" });
  add("OH0000009", "Putnam County", { name: "PUTNAM WTP" });
  quarter("OH0000002", "20263", "4", "0");
  quarter("OH0000002", "20264", "1", "2");
  quarter("OH0000002", "20262", "9", "9");
  quarter("OH0000003", "20264", "0", "1");
  const built = records.build(GOVS, new Map());

  it("keeps active sewage permits once each, by the current version", () => {
    expect(built.joins.map((j) => j.id)).toEqual(["OH0000001", "OH0000002", "OH0000003"]);
    expect(built.joins[0]!.holder).toBe("Putnam County");
  });

  it("counts quarters, not violations, inside the window, worst plant first", () => {
    expect(built.governments).toEqual({
      "4": [
        ["OH0000002", "PLANT", "Putnam County", 2, 1, 0],
        ["OH0000001", "PLANT", "Putnam County", 0, 0, 0],
      ],
    });
  });

  it("lists other holders under the county, named as EPA publishes them", () => {
    expect(built.others).toEqual({ "4": [["OH0000003", "DOE SFTF", "J DOE", 0, 1]] });
  });

  it("finds the ZIP code's usual county when EPA's county stands alone there", () => {
    const r = new WastewaterRecords(["20264"]);
    const facility = (id: string, county: string, zip: string) =>
      r.facility(
        get({
          NPDES_ID: id,
          FACILITY_NAME: "ALGOMA WWTF",
          FACILITY_TYPE_CODE: "MWD",
          STATE_CODE: "WI",
          COUNTY_CODE: county,
          ZIP: zip,
        }),
        new Map([["WI", "55"]]),
      );
    r.permit(
      get({
        EXTERNAL_PERMIT_NMBR: "WI0020745",
        VERSION_NMBR: "0",
        FACILITY_TYPE_INDICATOR: "POTW",
        PERMIT_TYPE_CODE: "NPD",
        PERMIT_STATUS_CODE: "EFF",
        PERMIT_NAME: "ALGOMA WWTF",
      }),
    );
    facility("WI0020745", "WI139", "54201");
    facility("WI0000001", "WI061", "54201-1397");
    facility("WI0000002", "WI061", "54201");
    expect(Object.keys(r.build(GOVS, new Map()).governments)).toEqual(["23"]);
  });

  it("keeps a utility's plants outside its county, unless two governments' utilities share the name", () => {
    const r = new WastewaterRecords(["20264"]);
    const add = (id: string, holder: string, county: string) => {
      r.permit(
        get({
          EXTERNAL_PERMIT_NMBR: id,
          VERSION_NMBR: "0",
          FACILITY_TYPE_INDICATOR: "POTW",
          PERMIT_TYPE_CODE: "NPD",
          PERMIT_STATUS_CODE: "EFF",
          PERMIT_NAME: holder,
        }),
      );
      r.facility(
        get({
          NPDES_ID: id,
          FACILITY_NAME: "NORTH STP",
          FACILITY_TYPE_CODE: "CTG",
          STATE_CODE: "PA",
          COUNTY_CODE: county,
        }),
        new Map([["PA", "42"]]),
      );
    };
    add("PA0000001", "UNION TWP MUNI AUTH", "PA001");
    add("PA0000002", "UNION TWP MUNI AUTH", "PA003");
    add("PA0000003", "UNION TWP MUNI AUTH", "PA005");
    add("PA0000004", "BIG RUN BORO MUNI AUTH", "PA065");
    add("PA0000005", "BIG RUN BORO MUNI AUTH", "PA005");
    const { joins } = r.build(
      [
        ...GOVS,
        gov("30", "TOWNSHIP OF UNION", "township", "PA", "42001"),
        gov("31", "TOWNSHIP OF UNION", "township", "PA", "42003"),
      ],
      new Map(),
    );
    expect(joins.map((j) => j.match.government_id)).toEqual(["30", "31", null, "5", "5"]);
  });
});
