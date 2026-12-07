import { describe, it, expect } from "vitest";
import {
  CisaLoadError,
  indexGovernmentNames,
  isDepartmentDomain,
  websiteHostRank,
  isVendorOriginHost,
  websiteRank,
  loadCisaSnapshot,
  matchCisaRow,
  nameAndCounty,
  organizationKey,
  parseCisaCsv,
  type CisaRow,
  type IndexedGovernment,
} from "../cisa-dotgov.js";
import { parseCsv } from "../csv.js";

const HEADER =
  "Domain name,Domain type,Organization name,Suborganization name,City,State,Security contact email";

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, commas and CRLF", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
  });
});

describe("parseCisaCsv", () => {
  it("maps columns by header and never keeps the contact email", () => {
    const rows = parseCisaCsv(
      `\uFEFF${HEADER}\nAberdeenWA.gov,City,City of Aberdeen,,Aberdeen,wa,someone@aberdeenwa.gov\n`,
    );
    expect(rows).toEqual([
      {
        domain: "aberdeenwa.gov",
        domain_type: "City",
        organization: "City of Aberdeen",
        suborganization: null,
        city: "Aberdeen",
        state: "WA",
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("@");
  });

  it("refuses a file whose header changed", () => {
    expect(() => parseCisaCsv("domain,kind\nx.gov,City\n")).toThrow(/unexpected CISA header/);
  });
});

describe("organizationKey", () => {
  it.each([
    ["City of Advance Missouri", "MO", "city of advance"],
    ["Town of Auburn NH", "NH", "town of auburn"],
    ["City of O'Fallon, Illinois", "IL", "city of ofallon"],
    ["DeKalb County Government", "GA", "dekalb county"],
    ["The City of Burbank Illinois", "IL", "city of burbank"],
    ["Incorporated Village of Port Jefferson", "NY", "village of port jefferson"],
  ])("%s → %s", (org, state, key) => expect(organizationKey(org, state)).toBe(key));
});

const gov = (id: string, name: string, gov_type: string, state: string): IndexedGovernment => ({
  id,
  name,
  gov_type,
  state,
});
const GOVS = [
  gov("1", "CITY OF ABERDEEN", "municipal", "WA"),
  gov("2", "COUNTY OF HARRIS", "county", "TX"),
  gov("3", "CITY OF FLOWER MOUND", "municipal", "TX"),
  gov("4", "VILLAGE OF BRISTOL", "municipal", "WI"),
  gov("5", "TOWN OF BRISTOL", "township", "WI"),
  gov("6", "TOWNSHIP OF ALLEN", "township", "OH"),
  gov("7", "TOWNSHIP OF ALLEN", "township", "OH"),
  gov("8", "CITY OF OXNARD", "municipal", "CA"),
  gov("9", "VILLAGE OF DE FOREST", "municipal", "WI"),
  gov("10", "CITY OF ST PETERSBURG", "municipal", "FL"),
];
const index = indexGovernmentNames(GOVS);
const row = (organization: string, state: string, domain_type = "City"): CisaRow => ({
  domain: "x.gov",
  domain_type,
  organization,
  suborganization: null,
  city: null,
  state,
});

describe("matchCisaRow", () => {
  it.each([
    ["City of Aberdeen", "WA", "City", "1"],
    ["Harris County", "TX", "County", "2"],
    ["Town of Flower Mound", "TX", "City", "3"], // Census calls it a city
    ["Village of Bristol", "WI", "City", "4"],
    ["Town of Bristol", "WI", "City", "5"], // not confused with the village
    ["Oxnard", "CA", "City", "8"], // bare name
    ["Village of DeForest", "WI", "City", "9"], // spacing differs
    ["City of Saint Petersburg", "FL", "City", "10"],
  ])("%s (%s) → government %s", (org, state, type, id) => {
    expect(matchCisaRow(row(org, state, type), index)).toEqual({
      kind: "matched",
      governmentId: id,
    });
  });

  it("does not guess between two governments with the same name", () => {
    expect(matchCisaRow(row("Allen Township", "OH"), index).kind).toBe("ambiguous");
  });

  it("does not match departments, other states or non-local registrations", () => {
    expect(matchCisaRow(row("Aberdeen Police Department", "WA"), index).kind).toBe("unmatched");
    expect(matchCisaRow(row("City of Aberdeen", "SD"), index).kind).toBe("unmatched");
    expect(matchCisaRow(row("City of Aberdeen", "WA", "City - Election"), index).kind).toBe(
      "skipped",
    );
  });
});

describe("isDepartmentDomain", () => {
  const g = (name: string, gov_type: string, state: string) => ({ name, gov_type, state });
  it.each([
    ["navajocountysheriff.gov", g("COUNTY OF NAVAJO", "county", "AZ")],
    ["dallasfire.gov", g("CITY OF DALLAS", "municipal", "TX")],
    ["condadodemonterey.gov", g("COUNTY OF MONTEREY", "county", "CA")],
    ["myphx311.gov", g("CITY OF PHOENIX", "municipal", "AZ")],
    ["readysouthtexas.gov", g("CITY OF SAN ANTONIO", "municipal", "TX")],
    ["joinirvinepd.gov", g("CITY OF IRVINE", "municipal", "CA")],
    // Accepted as the government's website until 2026-11-26.
    ["webercountyem.gov", g("COUNTY OF WEBER", "county", "UT")],
    ["traviscountyemergency.gov", g("COUNTY OF TRAVIS", "county", "TX")],
    ["oem.traviscountytx.gov", g("COUNTY OF TRAVIS", "county", "TX")],
    ["yavapaicoesa.gov", g("COUNTY OF YAVAPAI", "county", "AZ")],
    ["colusasutteryolochildsupport.gov", g("COUNTY OF YOLO", "county", "CA")],
    ["bedfordcountyvaes.gov", g("COUNTY OF BEDFORD", "county", "VA")],
    ["somersetmeema.gov", g("COUNTY OF SOMERSET", "county", "ME")],
    ["leacountyfair.gov", g("COUNTY OF LEA", "county", "NM")],
    ["novatogymnastics.gov", g("CITY OF NOVATO", "municipal", "CA")],
    ["novatoseniors.gov", g("CITY OF NOVATO", "municipal", "CA")],
    ["amsterdamnyfd.gov", g("CITY OF AMSTERDAM", "municipal", "NY")],
    ["elsegundofd.gov", g("CITY OF EL SEGUNDO", "municipal", "CA")],
    ["retired.austintexas.gov", g("CITY OF AUSTIN", "municipal", "TX")],
    ["covidcolorado.gov", g("COUNTY OF DENVER", "county", "CO")],
  ])("%s is a department's", (domain, gov) => expect(isDepartmentDomain(domain, gov)).toBe(true));

  it.each([
    ["navajocountyaz.gov", g("COUNTY OF NAVAJO", "county", "AZ")],
    ["clearwater-fl.gov", g("CITY OF CLEARWATER", "municipal", "FL")],
    ["fortrecoveryohio.gov", g("VILLAGE OF FORT RECOVERY", "municipal", "OH")],
    ["greenparkmo.gov", g("CITY OF GREEN PARK", "municipal", "MO")],
    ["hollandtownshipnj.gov", g("TOWNSHIP OF HOLLAND", "township", "NJ")],
    ["chi.gov", g("CITY OF CHICAGO", "municipal", "IL")],
    ["webercountyutah.gov", g("COUNTY OF WEBER", "county", "UT")],
    ["www.traviscountytx.gov", g("COUNTY OF TRAVIS", "county", "TX")],
    ["yavapaiaz.gov", g("COUNTY OF YAVAPAI", "county", "AZ")],
    ["yolocounty.gov", g("COUNTY OF YOLO", "county", "CA")],
    ["greenvillecountysc.gov", g("COUNTY OF GREENVILLE", "county", "SC")],
    ["bedfordcountyva.gov", g("COUNTY OF BEDFORD", "county", "VA")],
    ["somersetcountyme.gov", g("COUNTY OF SOMERSET", "county", "ME")],
    ["mesaaz.gov", g("CITY OF MESA", "municipal", "AZ")],
    ["austintexas.gov", g("CITY OF AUSTIN", "municipal", "TX")],
  ])("%s is the government's own", (domain, gov) =>
    expect(isDepartmentDomain(domain, gov)).toBe(false),
  );
});

describe("websiteHostRank", () => {
  const g = (name: string, gov_type: string, state: string) => ({ name, gov_type, state });
  const GREENVILLE = g("COUNTY OF GREENVILLE", "county", "SC");
  it("ranks the government's named host over an unnamed one over a department's", () => {
    expect(websiteHostRank("https://greenvillecountysc.gov/", GREENVILLE)).toBe(2);
    expect(websiteHostRank("https://ggsc.gov/", GREENVILLE)).toBe(1);
    expect(websiteHostRank("https://www.greenvillecountyfire.gov/", GREENVILLE)).toBe(0);
    expect(
      websiteHostRank(
        "https://www.cityofhenderson.com/",
        g("CITY OF HENDERSON", "municipal", "NV"),
      ),
    ).toBe(2);
    expect(websiteHostRank("not a url", GREENVILLE)).toBe(1);
  });
  it("ranks a vendor's origin host below the named custom domain, whatever name it carries", () => {
    const DORCHESTER = g("COUNTY OF DORCHESTER", "county", "MD");
    expect(websiteHostRank("https://dorchestermd.gov/", DORCHESTER)).toBe(2);
    for (const origin of [
      "https://dorchestermd.civicplus.com/",
      "https://DORCHESTERMD.CivicPlus.com./",
      "https://dorchestercounty.wpenginepowered.com/",
      "https://dorchestercounty.myftpupload.com/",
      "https://dorchester-md.webflow.io/",
      "https://dorchestercounty.squarespace.com/",
      "https://dorchestercounty.azurewebsites.net/",
    ])
      expect(websiteHostRank(origin, DORCHESTER)).toBe(1);
    // A department's origin still ranks lowest; a host that only resembles a vendor is not one.
    expect(websiteHostRank("https://dorchestersheriff.civicplus.com/", DORCHESTER)).toBe(0);
    expect(websiteHostRank("https://dorchestercivicplus.com/", DORCHESTER)).toBe(2);
    expect(isVendorOriginHost("civicplus.com")).toBe(true);
    expect(isVendorOriginHost("notcivicplus.com")).toBe(false);
  });
});

describe("websiteRank", () => {
  const LEHI = { name: "CITY OF LEHI", gov_type: "municipal", state: "UT" };
  const NOVATO = { name: "CITY OF NOVATO", gov_type: "municipal", state: "CA" };
  it("ranks the homepage over a department page on the same host", () => {
    expect(websiteRank("https://www.lehi-ut.gov/", LEHI)).toBeGreaterThan(
      websiteRank("https://www.lehi-ut.gov/departments/lehi-fiber/", LEHI),
    );
    expect(websiteRank("https://www.novato.gov/", NOVATO)).toBeGreaterThan(
      websiteRank(
        "https://www.novato.gov/government/parks-recreation-community-services/margaret-todd-senior-center/",
        NOVATO,
      ),
    );
    const CAROLINE = { name: "COUNTY OF CAROLINE", gov_type: "county", state: "VA" };
    expect(websiteRank("https://co.caroline.va.us/", CAROLINE)).toBeGreaterThan(
      websiteRank("https://co.caroline.va.us/149/Visitors", CAROLINE),
    );
    expect(websiteRank("https://www.lehi-ut.gov", LEHI)).toBe(5);
  });
  it("does not prefer a shared host's homepage over a government's own section of it", () => {
    const BOWMAN = { name: "COUNTY OF BOWMAN", gov_type: "county", state: "ND" };
    expect(websiteRank("https://bowmannd.com/county/", BOWMAN)).toBe(
      websiteRank("https://bowmannd.com/", BOWMAN),
    );
    const HUNTINGTON = { name: "CITY OF HUNTINGTON", gov_type: "municipal", state: "IN" };
    expect(websiteRank("https://www.huntington.in.us/city/", HUNTINGTON)).toBe(
      websiteRank("https://www.huntington.in.us/", HUNTINGTON),
    );
    // "visitors" only as a word, not inside one ("parkside", "firestone" are place names).
    expect(websiteRank("https://firestoneco.gov/parkside-news", LEHI)).toBe(
      websiteRank("https://firestoneco.gov/", LEHI),
    );
  });
  it("still ranks the host first: a department's homepage loses to the government's page", () => {
    expect(websiteRank("https://www.lehi-ut.gov/about/", LEHI)).toBeGreaterThan(
      websiteRank("https://lehipolice.gov/", LEHI),
    );
  });
});

describe("loadCisaSnapshot", () => {
  const FILE = [
    HEADER,
    "aberdeenwa.gov,City,City of Aberdeen,,Aberdeen,WA,(blank)",
    "harriscountytx.gov,County,Harris County,,Houston,TX,(blank)",
    "aberdeenpd.gov,City,Aberdeen Police Department,,Aberdeen,WA,(blank)",
    "harriscountysheriff.gov,County,Harris County,,Houston,TX,(blank)",
    "usa.gov,Federal - Executive,General Services Administration,,Washington,DC,(blank)",
  ].join("\n");

  function fakes(source = "cisa_dotgov") {
    const batches: { sql: string; binds: unknown[] }[][] = [];
    const runs: string[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...binds: unknown[]) => ({
          sql,
          binds,
          first: () => Promise.resolve({ source, r2_key: "sources/cisa_dotgov/x.csv" }),
          run: () => {
            runs.push(sql);
            return Promise.resolve({ meta: { changes: 1 } });
          },
        }),
        all: () => Promise.resolve({ results: GOVS }),
      }),
      batch: (stmts: { sql: string; binds: unknown[] }[]) => {
        batches.push(stmts);
        return Promise.resolve(stmts.map(() => ({ meta: { changes: 1 } })));
      },
    } as unknown as D1Database;
    const bucket = {
      get: () => Promise.resolve({ text: () => Promise.resolve(FILE) }),
    } as unknown as R2Bucket;
    return { db, bucket, batches, runs };
  }

  it("shapes city and county rows and proposes matched domains, resumably", async () => {
    const { db, bucket, batches, runs } = fakes();
    const first = await loadCisaSnapshot(db, bucket, 2, { offset: 0, limit: 2, now: "t" });
    expect(first).toMatchObject({ total: 4, processed: 2, nextOffset: 2, matched: 2 });
    const cand = batches[0]!.find((s) => s.sql.includes("INSERT INTO website_candidates"))!;
    expect(cand.binds).toEqual([
      "1",
      "https://aberdeenwa.gov/",
      "cisa_dotgov",
      "snapshot:2",
      "t",
      "2",
      "https://harriscountytx.gov/",
      "cisa_dotgov",
      "snapshot:2",
      "t",
    ]);
    expect(runs.some((s) => s.includes("row_count"))).toBe(false);

    const last = await loadCisaSnapshot(db, bucket, 2, { offset: 2, limit: 2, now: "t" });
    expect(last).toMatchObject({
      processed: 2,
      nextOffset: null,
      matched: 0,
      unmatched: 1,
      departments: 1,
    });
    expect(last.unmatchedSample[0]).toContain("Aberdeen Police Department");
    expect(runs.some((s) => s.includes("row_count"))).toBe(true);
  });

  it("refuses a snapshot from another source", async () => {
    const { db, bucket } = fakes("census_gus");
    await expect(loadCisaSnapshot(db, bucket, 1)).rejects.toBeInstanceOf(CisaLoadError);
  });
});

describe("registrations that name their county", () => {
  const withCounty = (id: string, name: string, county: string, state: string) => ({
    ...gov(id, name, "township", state),
    county_name: county,
  });
  const idx = indexGovernmentNames([
    withCounty("20", "TOWNSHIP OF HENDERSON", "JEFFERSON", "PA"),
    withCounty("21", "TOWNSHIP OF HENDERSON", "DELAWARE", "PA"),
    withCounty("22", "TOWNSHIP OF LIBERTY", "CENTRE", "PA"),
    withCounty("23", "TOWNSHIP OF LIBERTY", "MERCER", "PA"),
    withCounty("24", "TOWNSHIP OF WARREN", "BELMONT", "OH"),
    withCounty("25", "TOWNSHIP OF WARREN", "TRUMBULL", "OH"),
  ]);
  it.each([
    ["Henderson Twp, Jefferson Co, Pennsylvania", "PA", "20"],
    ["Liberty Township in Centre County", "PA", "22"],
    ["Liberty Township, Mercer County", "PA", "23"],
    ["Warren Township Belmont County Ohio", "OH", "24"],
  ])("%s → government %s", (org, state, id) => {
    expect(matchCisaRow(row(org, state), idx)).toEqual({ kind: "matched", governmentId: id });
  });
  it("does not guess when the county is missing or is none of theirs", () => {
    expect(matchCisaRow(row("Henderson Township", "PA"), idx).kind).toBe("ambiguous");
    // The registration names another county: it matches no Henderson of ours.
    expect(matchCisaRow(row("Henderson Township, Erie County", "PA"), idx).kind).not.toBe(
      "matched",
    );
  });
  it("splits a name from its county", () => {
    expect(nameAndCounty("Henderson Twp, Jefferson Co, Pennsylvania", "PA")).toEqual({
      name: "henderson twp",
      county: "jefferson",
    });
    expect(nameAndCounty("Township of Allen", "OH")).toBeNull();
    expect(nameAndCounty("Pine Lake Township", "MN")).toBeNull();
  });
});
