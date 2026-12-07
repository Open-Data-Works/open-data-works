import { describe, it, expect } from "vitest";
import { inCountyNumber, inGovNameSlug, inGovTownshipAddresses } from "../in-gov-townships.js";

describe("inCountyNumber", () => {
  it("numbers Indiana's counties alphabetically from the FIPS code", () => {
    expect(inCountyNumber("001")).toBe(1); // Adams
    expect(inCountyNumber("141")).toBe(71); // St. Joseph
    expect(inCountyNumber("157")).toBe(79); // Tippecanoe
    expect(inCountyNumber("183")).toBe(92); // Whitley
  });
  it("refuses a code Indiana does not use", () => {
    for (const c of ["000", "002", "185", "abc", ""]) expect(inCountyNumber(c)).toBeNull();
  });
});

describe("inGovNameSlug", () => {
  it("keeps letters only and drops the civil-township marker", () => {
    expect(inGovNameSlug("PIPE CREEK")).toBe("pipecreek");
    expect(inGovNameSlug("CIVIL NEW DURHAM")).toBe("newdurham");
    expect(inGovNameSlug("BRANDYWINE CIVIL")).toBe("brandywine");
    expect(inGovNameSlug("ST MARYS")).toBe("stmarys");
  });
});

describe("inGovTownshipAddresses", () => {
  it("builds the platform page and host for a township", () => {
    expect(inGovTownshipAddresses("SALT CREEK", "105")).toEqual({
      pageUrl: "https://www.in.gov/townships/saltcreek53/",
      hosts: ["saltcreektownship53.in.gov", "salt-creektownship53.in.gov"],
    });
    expect(inGovTownshipAddresses("MIAMI", "017")).toEqual({
      pageUrl: "https://www.in.gov/townships/miami9/",
      hosts: ["miamitownship9.in.gov"],
    });
  });
  it("returns null without a usable county code or name", () => {
    expect(inGovTownshipAddresses("MIAMI", "000")).toBeNull();
    expect(inGovTownshipAddresses("123", "017")).toBeNull();
  });
});
