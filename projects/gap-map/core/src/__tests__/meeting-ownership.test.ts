import { describe, expect, it } from "vitest";
import { isHomePage, tenantOfOther, tenantSpells } from "../meeting-ownership.js";
import type { GovName } from "../other-government.js";

const gov = (id: string, name: string, govType = "municipal"): GovName => ({ id, name, govType });

describe("isHomePage", () => {
  it("takes a homepage with a path as a homepage, and a page as a page", () => {
    for (const u of [
      "https://x.gov",
      "http://www.x.gov/",
      "https://x.gov/index.php",
      "https://x.gov/Home",
      "https://x.gov/home.aspx",
      "https://x.gov/1/Home",
      "https://x.gov/default.aspx",
    ])
      expect(isHomePage(u), u).toBe(true);
    for (const u of [
      "https://x.gov/372/Elm-Township",
      "https://x.gov/QuickLinks.aspx?CID=90",
      "https://x.gov/index.aspx?nid=407",
      "https://x.gov/homeland",
      "not a url",
    ])
      expect(isHomePage(u), u).toBe(false);
  });
});

describe("tenantOfOther", () => {
  const lee = gov("1", "COUNTY OF LEE", "county");
  const charlotte = gov("2", "COUNTY OF CHARLOTTE", "county");
  const rowan = gov("3", "CITY OF ROWAN");
  const rowanPark = gov("4", "CITY OF ROWAN PARK");
  const rowanCounty = gov("5", "COUNTY OF ROWAN", "county");
  const ada = gov("6", "CITY OF ADA");
  const all = [lee, charlotte, rowan, rowanPark, rowanCounty, ada];
  const other = (tenant: string, g: GovName) => tenantOfOther(tenant, "FL", g, all)?.id ?? null;

  it("names the other government whose name the tenant is, with or without government words", () => {
    expect(other("leecofl", charlotte)).toBe("1");
    expect(other("LeeCounty", charlotte)).toBe("1");
    expect(other("pub-rowan", charlotte)).toBe("3");
    expect(other("cityofrowanfl", charlotte)).toBe("3");
    expect(other("rowan-county", charlotte)).toBe("5");
  });

  it("tells a county from the city of the same name when the tenant says which", () => {
    expect(other("rowancountyfl", rowan)).toBe("5");
    expect(other("cityofrowan", rowanCounty)).toBe("3");
    expect(other("rowanfl", rowan)).toBeNull();
    expect(other("rowanfl", rowanCounty)).toBeNull();
  });

  it("abstains on the government's own name, a short form of it, and names it cannot place", () => {
    expect(other("charlottecountyfl", charlotte)).toBeNull();
    expect(other("rowanfl", rowanPark)).toBeNull(); // the park's short form, though Rowan exists
    expect(other("rowandale", charlotte)).toBeNull(); // merely contains Rowan
    expect(other("ada", charlotte)).toBeNull(); // as likely an acronym
    expect(other("adacityfl", charlotte)).toBe("6");
    expect(other("nrhtx", charlotte)).toBeNull();
    expect(tenantOfOther("leecofl", "FL", gov("9", "TOWN OF X"), all)).toBeNull();
  });

  it("holds a town on its county's tenant although the town's name contains the county's", () => {
    const lake = gov("7", "COUNTY OF LAKE", "county");
    const lakeForest = gov("8", "CITY OF LAKE FOREST");
    const kane = gov("9", "COUNTY OF KANE", "county");
    const kaneville = gov("10", "TOWNSHIP OF KANEVILLE", "township");
    const il = [lake, lakeForest, kane, kaneville];
    expect(tenantOfOther("lakecountyil", "IL", lakeForest, il)?.id).toBe("7");
    expect(tenantOfOther("countyofkane", "IL", kaneville, il)?.id).toBe("9");
    expect(tenantOfOther("lakecity", "IL", lakeForest, il)).toBeNull();
    // Colorado: "co" after a name is the state, not county.
    expect(tenantOfOther("lakeco", "CO", lakeForest, il)).toBeNull();
    expect(tenantOfOther("lakecountyco", "CO", lakeForest, il)?.id).toBe("7");
  });

  it("spells a government's own tenant", () => {
    expect(tenantSpells("leecofl", "FL", lee)).toBe(true);
    expect(tenantSpells("leecofl", "FL", charlotte)).toBe(false);
  });
});
