// The wrong-government guard (other-government.ts) on the cases of the 2026-12 audit
// (docs/audits/2026-12-wrong-government.md): each "other" case was a confirmed budget or code
// location a person judged another government's; each "own" case one judged correct.
import { describe, expect, it } from "vitest";
import {
  NameIndex,
  OTHER_GOVERNMENT_SIGNALS,
  coreName,
  countyMeetingsPage,
  otherGovernment,
  selfNames,
  typeWord,
  vendorTenant,
} from "../other-government.js";
import type { GovName } from "../other-government.js";

let n = 0;
const gov = (name: string, govType = "municipal"): GovName => ({ id: String(++n), name, govType });

// A few states' governments, as the Census names them.
const WI = [
  gov("COUNTY OF RUSK", "county"),
  gov("COUNTY OF VERNON", "county"),
  gov("COUNTY OF PEPIN", "county"),
  gov("TOWN OF HAWKINS", "township"),
  gov("TOWN OF BERGEN", "township"),
  gov("TOWN OF GREENVILLE", "township"),
  gov("VILLAGE OF GREENVILLE"),
  gov("VILLAGE OF PEPIN"),
  gov("TOWN OF SOMERS", "township"),
  gov("VILLAGE OF SOMERS"),
  gov("TOWN OF PRINCETON", "township"),
  gov("CITY OF PRINCETON"),
  gov("VILLAGE OF OXFORD"),
  gov("TOWN OF OXFORD", "township"),
];
const NY = [
  gov("COUNTY OF SCHOHARIE", "county"),
  gov("TOWN OF SHARON", "township"),
  gov("TOWN OF SHERMAN", "township"),
  gov("VILLAGE OF SHERMAN"),
  gov("TOWN OF CANTON", "township"),
  gov("VILLAGE OF CANTON"),
  gov("TOWN OF WOODSTOCK", "township"),
  gov("TOWN OF MONTGOMERY", "township"),
  gov("VILLAGE OF MAYBROOK"),
  gov("TOWN OF PARISH", "township"),
  gov("VILLAGE OF PARISH"),
  gov("COUNTY OF OSWEGO", "county"),
];
const VT = [
  gov("TOWN OF LUDLOW", "township"),
  gov("VILLAGE OF LUDLOW"),
  gov("VILLAGE OF WOODSTOCK"),
  gov("TOWN OF WOODSTOCK", "township"),
];
const AL = [gov("COUNTY OF FAYETTE", "county"), gov("CITY OF FAYETTE")];
const GA = [
  gov("COUNTY OF MCDUFFIE", "county"),
  gov("CITY OF THOMSON"),
  gov("COUNTY OF DEKALB", "county"),
  gov("CITY OF DUNWOODY"),
];
const IL = [
  gov("TOWNSHIP OF ARCOLA", "township"),
  gov("CITY OF ARCOLA"),
  gov("COUNTY OF COOK", "county"),
  gov("TOWNSHIP OF OAK PARK", "township"),
  gov("VILLAGE OF OAK PARK"),
];
const TN = [gov("METROPOLITAN GOVERNMENT OF HARTSVILLE-TROUSDALE COUNTY")];
const PA = [
  gov("TOWNSHIP OF CLINTON", "township"),
  gov("COUNTY OF CLINTON", "county"),
  gov("COUNTY OF FULTON", "county"),
];

const STATES: Record<string, GovName[]> = { WI, NY, VT, AL, GA, IL, TN, PA };
const index = (st: string) => new NameIndex(STATES[st] ?? []);
const find = (st: string, name: string): GovName => {
  const g = STATES[st]?.find((x) => x.name === name);
  if (!g) throw new Error(`no ${name} in ${st}`);
  return g;
};

function check(
  st: string,
  name: string,
  url: string,
  opts: { lead?: string; label?: string; website?: string } = {},
): string | null {
  return otherGovernment({
    gov: find(st, name),
    url,
    websiteUrl: opts.website ?? null,
    lead: opts.lead ?? "",
    label: opts.label,
    index: index(st),
  });
}
const kind = (s: string | null) => s?.split(":")[0] ?? null;

describe("names", () => {
  it("reads the core name and type of Census names", () => {
    expect(coreName("COUNTY OF FAYETTE")).toBe("fayette");
    expect(coreName("CHARTER TOWNSHIP OF CLINTON")).toBe("clinton");
    expect(coreName("Union Township")).toBe("union");
    // A place called Parish keeps its name.
    expect(coreName("TOWN OF PARISH")).toBe("parish");
    expect(typeWord(gov("CHARTER TOWNSHIP OF X", "township"))).toBe("township");
    expect(typeWord(gov("METRO TOWNSHIP OF WHITE CITY"))).toBe("township");
    expect(typeWord(gov("Union Township", "township"))).toBe("township");
    expect(typeWord(gov("COUNTY OF X", "county"))).toBe("county");
    expect(typeWord(gov("PLANTATION OF X"))).toBe("municipal");
    expect(selfNames(find("TN", "METROPOLITAN GOVERNMENT OF HARTSVILLE-TROUSDALE COUNTY"))).toEqual(
      expect.arrayContaining(["hartsville", "trousdale"]),
    );
  });

  it("finds the customer a vendor address names, and none in a coded id", () => {
    expect(vendorTenant("https://library.municode.com/wi/rusk_county/codes/code")).toEqual({
      v: "municode",
      t: "rusk_county",
    });
    expect(vendorTenant("https://chathamcountync.portal.opengov.com/categories/1080")).toEqual({
      v: "opengov",
      t: "chathamcountync",
    });
    expect(vendorTenant("https://ecode360.com/SO4253")).toBeNull();
    expect(vendorTenant("not a url")).toBeNull();
  });

  it("every signal it can return is in the registry", () => {
    const outs = [
      check("GA", "CITY OF THOMSON", "https://library.municode.com/ga/mcduffie_county/codes/x"),
      check("WI", "TOWN OF HAWKINS", "https://ruskcounty.org/finance"),
      check("AL", "COUNTY OF FAYETTE", "https://fayetteal.org/budget", { lead: "City of Fayette" }),
      check("NY", "VILLAGE OF MAYBROOK", "https://villageofmaybrook.com/town-of-montgomery-law/"),
      check("NY", "VILLAGE OF SHERMAN", "https://www.shermanny.gov/town-code"),
      check("VT", "VILLAGE OF WOODSTOCK", "https://www.townofwoodstock.org/budget"),
      check("VT", "VILLAGE OF LUDLOW", "https://ludlow.vt.us/x", {
        lead: "Town of Ludlow Ordinances",
      }),
      check("GA", "CITY OF DUNWOODY", "https://library.municode.com/ga/dekalb_county/codes/x"),
    ];
    for (const s of outs) {
      expect(s).not.toBeNull();
      expect(OTHER_GOVERNMENT_SIGNALS).toContain(kind(s));
    }
  });
});

describe("otherGovernment: the audit's wrong-government pages are held", () => {
  it("a county's code tenant for a town (tenant_county)", () => {
    expect(
      kind(
        check("WI", "TOWN OF BERGEN", "https://library.municode.com/wi/vernon_county/codes/code"),
      ),
    ).toBe("tenant_county");
    expect(
      kind(
        check("GA", "CITY OF THOMSON", "https://library.municode.com/ga/mcduffie_county/codes/c"),
      ),
    ).toBe("tenant_county");
  });

  it("a county's page for a town, on the county's host, that never names the town", () => {
    expect(
      check("WI", "TOWN OF HAWKINS", "https://ruskcounty.org/finance", { lead: "Finance" }),
    ).toBe("county_site:ruskcounty.org");
    expect(
      kind(check("IL", "TOWNSHIP OF OAK PARK", "https://www.cookcountytreasurer.com/default.aspx")),
    ).toBe("county_site");
    // Schoharie County's budgets index for a town: by host, and by our link's label alone.
    expect(
      kind(
        check(
          "NY",
          "TOWN OF SHARON",
          "https://www2.schohariecounty-ny.gov/EdocWebApp/faces/SchoCo/BudgetsIndex.xhtml",
        ),
      ),
    ).toBe("county_site");
  });

  it("a city's page for the same-named county (Fayette AL)", () => {
    expect(
      check("AL", "COUNTY OF FAYETTE", "https://fayetteal.org/about-2/municipal-code/", {
        lead: "Municipal Code | City of Fayette",
        website: "https://fayetteal.org/",
      }),
    ).toBe("muni_for_county:title CITY OF FAYETTE");
  });

  it("the address names another government", () => {
    expect(
      kind(
        check(
          "NY",
          "VILLAGE OF MAYBROOK",
          "https://www.villageofmaybrook.com/town-of-montgomery-vehicles/",
        ),
      ),
    ).toBe("path_other");
    expect(kind(check("NY", "VILLAGE OF SHERMAN", "https://www.shermanny.gov/town-code"))).toBe(
      "path_namesake",
    );
  });

  it("the same-named government's host (townofwoodstock.org for the village, co.pepin for the village)", () => {
    expect(check("VT", "VILLAGE OF WOODSTOCK", "https://www.townofwoodstock.org/fy26-budget")).toBe(
      "host_namesake:TOWN OF WOODSTOCK",
    );
    expect(check("WI", "VILLAGE OF PEPIN", "https://www.co.pepin.wi.us/finance")).toBe(
      "host_namesake:COUNTY OF PEPIN",
    );
    expect(
      kind(check("WI", "TOWN OF PRINCETON", "https://www.cityofprincetonwi.com/ordinances")),
    ).toBe("host_namesake");
  });

  it("the page's title or our link's label names the other one", () => {
    expect(
      check("VT", "VILLAGE OF LUDLOW", "https://ludlow.vt.us/town-ordinances", {
        lead: "Town Ordinances - Ludlow, VT | Town of Ludlow Ordinances & Rules",
      }),
    ).toBe("title_other:TOWN OF LUDLOW");
    expect(
      check("NY", "TOWN OF CANTON", "https://www.ecode360.com/?custId=CA0020", {
        label: "Village of Canton Code",
      }),
    ).toBe("title_other:VILLAGE OF CANTON");
    expect(
      check("WI", "TOWN OF SOMERS", "https://ecode360.com/SO4253", {
        label: "Ordinances &amp; Village of Somers",
      }),
    ).toBe("title_other:VILLAGE OF SOMERS");
  });
});

describe("otherGovernment: the government's own pages pass", () => {
  it("its own site, tenant and county page", () => {
    expect(
      check("WI", "VILLAGE OF GREENVILLE", "https://library.municode.com/wi/greenville/codes/code"),
    ).toBeNull();
    expect(check("IL", "CITY OF ARCOLA", "https://www.arcolaillinois.org/budget")).toBeNull();
    expect(
      check("WI", "COUNTY OF RUSK", "https://library.municode.com/wi/rusk_county/codes/code"),
    ).toBeNull();
    expect(check("WI", "COUNTY OF RUSK", "https://ruskcounty.org/finance")).toBeNull();
    // A town's page on the county's site that names it.
    expect(
      check(
        "NY",
        "TOWN OF SHARON",
        "https://www.schohariecounty-ny.gov/towns/town_of_sharon/budget",
      ),
    ).toBeNull();
    // ... or whose title names it.
    expect(
      check("WI", "TOWN OF HAWKINS", "https://ruskcounty.org/index.asp?SEC=1", {
        lead: "Town of Hawkins | Rusk County",
      }),
    ).toBeNull();
  });

  it("a joint town-and-village page names both", () => {
    expect(
      check("WI", "VILLAGE OF SOMERS", "https://somerswi.gov/budgets-and-audits/", {
        lead: "Budgets and Audits - Village & Town of Somers, WI",
      }),
    ).toBeNull();
    expect(
      check("WI", "TOWN OF SOMERS", "https://somerswi.gov/budgets-and-audits/", {
        lead: "Budgets and Audits - Village & Town of Somers, WI",
      }),
    ).toBeNull();
  });

  it("a host that says this government's type and name, whatever the path says", () => {
    expect(
      check("WI", "VILLAGE OF OXFORD", "https://villageofoxfordwi.com/town-budget"),
    ).toBeNull();
  });

  it("a township whose host mentions its county is not the county's", () => {
    expect(
      check("PA", "TOWNSHIP OF CLINTON", "https://www.clintontownshipfultoncounty.com/budget"),
    ).toBeNull();
  });

  it("a joint city-county name and a place called Parish", () => {
    expect(
      check(
        "TN",
        "METROPOLITAN GOVERNMENT OF HARTSVILLE-TROUSDALE COUNTY",
        "https://www.trousdalecountytn.gov/government/county_codes_ordinances/index.php",
      ),
    ).toBeNull();
    expect(
      check("NY", "TOWN OF PARISH", "https://townofparish-ny.us/index.php/budget-info/"),
    ).toBeNull();
    expect(
      check("NY", "VILLAGE OF PARISH", "https://villageofparish-ny.us/index.php/category/budget/"),
    ).toBeNull();
  });

  it("a malformed escape in a tenant slug is read as is, never thrown", () => {
    expect(() =>
      check("WI", "TOWN OF HAWKINS", "https://library.municode.com/wi/big%_bend/codes"),
    ).not.toThrow();
  });

  it("a city's own PDF about the same-named county's levy is the city's", () => {
    const IA = [gov("CITY OF IOWA CITY"), gov("COUNTY OF IOWA", "county")];
    const g = IA[0]!;
    expect(
      otherGovernment({
        gov: g,
        url: "https://www.icgov.org/finance/county-tax-levy.pdf",
        websiteUrl: "https://www.icgov.org/",
        lead: "",
        index: new NameIndex(IA),
      }),
    ).toBeNull();
  });

  it("a Colorado .co.us host is not a county's", () => {
    const CO = [gov("CITY OF BOULDER"), gov("COUNTY OF LARIMER", "county")];
    expect(
      otherGovernment({
        gov: CO[0]!,
        url: "https://ci.bldr.co.us/budget",
        websiteUrl: null,
        lead: "",
        index: new NameIndex(CO),
      }),
    ).toBeNull();
  });

  it("St. Cloud goes by Saint Cloud", () => {
    const MN = [gov("CITY OF ST. CLOUD"), gov("TOWNSHIP OF ST. CLOUD", "township")];
    expect(
      otherGovernment({
        gov: MN[0]!,
        url: "https://www.ci.stcloud.mn.us/budget",
        websiteUrl: null,
        lead: "Budget | City of Saint Cloud",
        index: new NameIndex(MN),
      }),
    ).toBeNull();
  });

  it("a name too short to look for is never judged", () => {
    const X = [gov("TOWN OF AB", "township"), gov("COUNTY OF RUSKWOOD", "county")];
    expect(
      otherGovernment({
        gov: X[0]!,
        url: "https://library.municode.com/xx/ruskwood_county/codes",
        websiteUrl: null,
        lead: "",
        index: new NameIndex(X),
      }),
    ).toBeNull();
  });

  it("vendor hosts and state portals name nobody", () => {
    expect(check("WI", "TOWN OF HAWKINS", "https://ecode360.com/HA1234")).toBeNull();
    expect(check("WI", "TOWN OF HAWKINS", "https://hawkinswi.civicplus.com/budget")).toBeNull();
    expect(check("WI", "TOWN OF HAWKINS", "https://www.in.gov/hawkins/budget")).toBeNull();
    expect(check("WI", "TOWN OF HAWKINS", "not a url")).toBeNull();
  });

  it("a same name with a type that no government of the state has is not another government", () => {
    // No Village of Hawkins exists: a page calling the town a village is still the town's.
    expect(
      check("WI", "TOWN OF HAWKINS", "https://townofhawkins.gov/village-code", {
        lead: "Village of Hawkins Code",
      }),
    ).toBeNull();
  });
});

describe("countyMeetingsPage", () => {
  const COUNTY = "https://www.elmcounty-ny.gov/";
  const at = (name: string, url: string, text: string, websiteUrl: string | null) =>
    countyMeetingsPage({
      gov: gov(name, "municipal"),
      url,
      websiteUrl,
      countyUrl: COUNTY,
      text,
    });
  const SITE = "https://www.elmcounty-ny.gov/villages/village_of_rome/index.php";
  const MINUTES = "https://www2.elmcounty-ny.gov/app/BoardMinutesIndex.xhtml";
  const BOARD = "Elm County Board of Supervisors minutes 2026";

  it("is the county's page: on its site, outside the town's folder, never naming the town", () => {
    expect(at("VILLAGE OF ROME", MINUTES, BOARD, SITE)).toBe(true);
    expect(at("VILLAGE OF ROME", `${COUNTY}AgendaCenter`, BOARD, SITE)).toBe(true);
    expect(at("VILLAGE OF ROME", `${COUNTY}AgendaCenter`, BOARD, `${COUNTY}351/Rome`)).toBe(true);
    // A word that only contains the name does not name it.
    expect(at("VILLAGE OF ROME", MINUTES, `${BOARD}, Jerome Hall`, SITE)).toBe(true);
    // The county of the same name is not the village.
    expect(at("VILLAGE OF ELM", MINUTES, BOARD, null)).toBe(true);
  });

  it("leaves a page alone that is the town's or names it", () => {
    const own = `${COUNTY}villages/village_of_rome/minutes.php`;
    expect(at("VILLAGE OF ROME", own, BOARD, SITE)).toBe(false);
    expect(at("VILLAGE OF ROME", `${COUNTY}rome-minutes`, BOARD, SITE)).toBe(false);
    expect(at("VILLAGE OF ROME", MINUTES, `${BOARD}. Village of Rome minutes`, SITE)).toBe(false);
    expect(at("TOWN OF SUGAR GROVE", MINUTES, "Sugar Grove minutes", SITE)).toBe(false);
    expect(at("VILLAGE OF ELM", MINUTES, "Village of Elm board minutes", null)).toBe(false);
  });

  it("does not judge a shared website, another host or a county page on a state's site", () => {
    expect(at("VILLAGE OF ROME", `${COUNTY}minutes`, BOARD, COUNTY)).toBe(false);
    expect(at("VILLAGE OF ROME", "https://romeny.gov/minutes", BOARD, SITE)).toBe(false);
    expect(
      countyMeetingsPage({
        gov: gov("TOWN OF ROME", "municipal"),
        url: "https://www.in.gov/towns/x/minutes",
        websiteUrl: null,
        countyUrl: "https://www.in.gov/counties/elm/",
        text: BOARD,
      }),
    ).toBe(false);
  });
});
