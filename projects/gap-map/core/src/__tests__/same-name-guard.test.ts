import { describe, expect, it } from "vitest";
import { buildSameNameIndex, pickSameName, sameNameOtherType } from "../same-name-guard.js";

const gov = (id: string, name: string, gov_type: string, county = "103", state = "36") => ({
  id,
  name,
  gov_type,
  fips_state: state,
  fips_county: county,
});
const town = gov("1", "TOWN OF SOUTHAMPTON", "township");
const village = gov("2", "VILLAGE OF SOUTHAMPTON", "municipal");
const far = gov("3", "TOWN OF SOUTHAMPTON", "township", "001");
const county = gov("4", "COUNTY OF SOUTHAMPTON", "county");
const city = gov("5", "CITY OF DEKALB", "municipal", "037", "17");
const township = gov("6", "TOWNSHIP OF DEKALB", "township", "037", "17");
const alone = gov("7", "TOWNSHIP OF AFTON", "township", "037", "17");
const texas = gov("8", "TOWN OF ADDISON", "municipal", "113", "48");
const index = buildSameNameIndex([town, village, far, county, city, township, alone, texas]);
const pick = (kind: Parameters<typeof pickSameName>[1]["kind"], base: string, at = town) =>
  pickSameName(index, { fips_state: at.fips_state, fips_county: at.fips_county, kind, base });

describe("sameNameOtherType", () => {
  it("finds the other type in the same county only, never the county itself", () => {
    expect(sameNameOtherType(index, town)).toEqual([village]);
    expect(sameNameOtherType(index, village)).toEqual([town]);
    expect(sameNameOtherType(index, far)).toEqual([]);
    expect(sameNameOtherType(index, county)).toEqual([]);
    expect(sameNameOtherType(index, alone)).toEqual([]);
  });
});

describe("pickSameName", () => {
  it("takes the town for a town and the village for a village", () => {
    expect(pick("TOWN", "SOUTHAMPTON")).toEqual({ ok: true, gov: town });
    expect(pick("VILLAGE", "SOUTHAMPTON")).toEqual({ ok: true, gov: village });
    expect(pick("COUNTY", "SOUTHAMPTON")).toEqual({ ok: true, gov: county });
  });

  it("never reads a city as the township around it", () => {
    expect(pick("CITY", "DEKALB", city)).toEqual({ ok: true, gov: city });
    expect(pick("CITY", "AFTON", city)).toEqual({ ok: false, reason: "none" });
    expect(pick("TOWNSHIP", "DEKALB", city)).toEqual({ ok: true, gov: township });
  });

  it("refuses a bare name two governments share", () => {
    expect(pick(null, "SOUTHAMPTON")).toEqual({ ok: false, reason: "unclear" });
    expect(pick(null, "AFTON", city)).toEqual({ ok: true, gov: alone });
  });

  it("refuses a town word when only a city and a township carry the name", () => {
    expect(pick("TOWN", "DEKALB", city)).toEqual({ ok: false, reason: "unclear" });
    expect(pick("TOWN", "ADDISON", texas)).toEqual({ ok: true, gov: texas });
  });
});
