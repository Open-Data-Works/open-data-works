// A township settled to, and accepted on, its same-named city's website (run 4a, 2026-12-12):
// Hendricks Township MN got hendricksmn.net ("City of Hendricks") and Red Lake Falls Township MN
// got redlakefalls.com ("Red Lake Falls, MN", Mayor & Council, City Hall). The fixtures keep the
// live pages' titles and the words that decide the rule. A township page on a shared domain
// (Andover Township's page on andovervillage.com) is still the township's.
import { describe, expect, it } from "vitest";
import type { DossierFetch, DossierSubject } from "../directory-dossier.js";
import { readPage } from "../directory-dossier.js";
import { settle } from "../standard-search.js";
import {
  assessHomepage,
  namesOwnTownship,
  placeSiblingFor,
  placeSiteMark,
} from "../website-assess.js";
import {
  SIBLING_MISMATCH,
  applyCountyGuard,
  type CheckResult,
  type GovernmentRow,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const HENDRICKS_HTML = `<html><head><title>Hendricks Minnesota &#8211; The Little Town by the Lake</title></head>
<body><nav>Home Page About Hendricks Hendricks Campground Electronic Message Board Community Calendar
Local Information Hendricks Library Lincoln County Pioneer Museum Business Directory
City of Hendricks City Departments City Staff City Council City Code Utility Rates
TextMyGov &#8211; Hendricks, MN</nav>
<main>Recent Hendricks News. Hendricks Summerfest 2026. Contact the City office for more
information. Drop off at city hall. Hendricks, Minnesota, Lincoln County.</main></body></html>`;

const RED_LAKE_FALLS_HTML = `<html><head><title>Red Lake Falls, MN</title></head>
<body>City Hall will be closed Thursday, December 24th. No council meeting Monday, December 28th.
Red Lake Falls MN. Home Community Airport Cardin Hunt Arena City Campgrounds Community Hall Rental
Government Mayor &amp; Council Agendas &amp; Minutes 2026 Meetings Boards &amp; Committees
City Forms &amp; Publications Code of Ordinances Elections. Red Lake County, Minnesota.</body></html>`;

const ANDOVER_TWP_HTML = `<html><head><title>Andover Township | andover-village</title></head>
<body>Village of Andover. Council Andover Township Mayors Court POLICE Safety Forces Directory.
Andover Township Trustees meet the first Monday of the month at the Township Hall.
Fiscal Officer. Andover Township, Ashtabula County, Ohio.</body></html>`;

const HENDRICKS_TWP = {
  name: "TOWNSHIP OF HENDRICKS",
  gov_type: "township",
  state: "MN",
};
const RLF_TWP = { name: "TOWNSHIP OF RED LAKE FALLS", gov_type: "township", state: "MN" };
const ANDOVER_TWP = { name: "TOWNSHIP OF ANDOVER", gov_type: "township", state: "OH" };

describe("namesOwnTownship — the page names the township itself as the government", () => {
  it("is false on the two cities' homepages (run 4a)", () => {
    expect(namesOwnTownship(HENDRICKS_TWP, HENDRICKS_HTML)).toBe(false);
    expect(namesOwnTownship(RLF_TWP, RED_LAKE_FALLS_HTML)).toBe(false);
  });
  it("is true for a township page on a shared domain, by its title", () => {
    expect(namesOwnTownship(ANDOVER_TWP, ANDOVER_TWP_HTML)).toBe(true);
  });
  it("is true for the township's typed name next to its board, meetings or officials", () => {
    const page = (body: string) =>
      `<html><head><title>Home</title></head><body>${body}</body></html>`;
    expect(
      namesOwnTownship(
        HENDRICKS_TWP,
        page("Hendricks Township Board of Supervisors meets monthly"),
      ),
    ).toBe(true);
    expect(
      namesOwnTownship(HENDRICKS_TWP, page("Minutes of the Township of Hendricks annual meeting")),
    ).toBe(true);
    expect(namesOwnTownship(HENDRICKS_TWP, page("Hendricks Twp clerk: Jane Roe"))).toBe(true);
  });
  it("is false for a passing mention with no board, meetings or officials near it", () => {
    const page = `<html><head><title>City of Hendricks</title></head><body>
      The city sits in Hendricks Township, a short drive from the lake and the golf course and the
      campground on the north shore of beautiful Lake Hendricks.</body></html>`;
    expect(namesOwnTownship(HENDRICKS_TWP, page)).toBe(false);
  });
  it("does not read 'Little Town' or 'the town of X' as a township naming itself", () => {
    const page = `<html><head><title>The Little Town by the Lake</title></head><body>
      Welcome to the town of Hendricks. Town hall.</body></html>`;
    expect(namesOwnTownship(HENDRICKS_TWP, page)).toBe(false);
  });
  it("reads a Census town by its own word: Town of Avon on a town-and-village site", () => {
    const avon = { name: "TOWN OF AVON", gov_type: "township", state: "NY" };
    const page = `<html><head><title>The Town &amp; Village of Avon, NY</title></head><body>
      Town Board meeting agendas</body></html>`;
    expect(namesOwnTownship(avon, page)).toBe(true);
    const village = `<html><head><title>Village of Avon, NY</title></head><body>
      Village Board meets Tuesdays. Mayor.</body></html>`;
    expect(namesOwnTownship(avon, village)).toBe(false);
  });
  it("accepts the own word run into the name, as a host-like title does", () => {
    const page = `<html><head><title>HendricksTownship, Lincoln County</title></head><body>
      </body></html>`;
    expect(namesOwnTownship(HENDRICKS_TWP, page)).toBe(true);
  });
  // The ways real township sites with a same-named city or village name themselves, from the
  // read-only pass over accepted websites (2026-12-12).
  const shell = (title: string, body = "") =>
    `<html><head><title>${title}</title></head><body>${body}</body></html>`;
  it("reads 'Charter Township' and 'X MN Township' in the title", () => {
    const grassLake = { name: "TOWNSHIP OF GRASS LAKE", gov_type: "township", state: "MI" };
    expect(namesOwnTownship(grassLake, shell("Grass Lake Charter Township"))).toBe(true);
    const ironwood = { name: "CHARTER TOWNSHIP OF IRONWOOD", gov_type: "township", state: "MI" };
    expect(namesOwnTownship(ironwood, shell("Ironwood Charter Township, Michigan"))).toBe(true);
    const hinckley = { name: "TOWNSHIP OF HINCKLEY", gov_type: "township", state: "MN" };
    expect(namesOwnTownship(hinckley, shell("Hinckley MN Township"))).toBe(true);
  });
  it("reads its own board, clerk or hall: 'Town Board', 'Township Hall'", () => {
    const dryden = { name: "TOWN OF DRYDEN", gov_type: "township", state: "NY" };
    const page = shell("Dryden, NY | Official Website", "Dec 17 Town Board 2nd Meeting");
    expect(namesOwnTownship(dryden, page)).toBe(true);
    const niles = { name: "TOWNSHIP OF NILES", gov_type: "township", state: "MI" };
    expect(namesOwnTownship(niles, shell("", "Government Township Hall Board Members"))).toBe(true);
    // A township's word is never "town": a city's "Town Hall meeting" is not a township's.
    expect(namesOwnTownship(HENDRICKS_TWP, shell("Hendricks", "Town Hall meeting"))).toBe(false);
  });
  it("reads its typed name in the address, for script shells with no text", () => {
    const martin = { name: "TOWNSHIP OF MARTIN", gov_type: "township", state: "MI" };
    expect(namesOwnTownship(martin, shell(""), "https://www.martintownship.org/")).toBe(true);
    const niles = { name: "TOWNSHIP OF NILES", gov_type: "township", state: "MI" };
    expect(namesOwnTownship(niles, shell(""), "https://www.nilestwpmi.gov/")).toBe(true);
    const dryden = { name: "TOWN OF DRYDEN", gov_type: "township", state: "NY" };
    expect(namesOwnTownship(dryden, shell(""), "https://www.townofdrydenny.gov/")).toBe(true);
    const spring = { name: "TOWN OF SPRING GREEN", gov_type: "township", state: "WI" };
    const tn = "https://tn.springgreen.wi.gov/SitePages/Home.aspx";
    expect(namesOwnTownship(spring, shell("HOME"), tn)).toBe(true);
    expect(namesOwnTownship(spring, shell("HOME"), "https://vi.springgreen.wi.gov/")).toBe(false);
    expect(namesOwnTownship(HENDRICKS_TWP, HENDRICKS_HTML, "https://hendricksmn.net/")).toBe(false);
  });
  // Independent review, 2026-12-12.
  it("reads a Minnesota township that calls itself a town (legally it is one)", () => {
    expect(namesOwnTownship(HENDRICKS_TWP, shell("Town of Hendricks, Lincoln County"))).toBe(true);
    const board = shell("Hendricks", "The Town Board of Supervisors meets monthly");
    expect(namesOwnTownship(HENDRICKS_TWP, board)).toBe(true);
    // ...but not a city's prose about its town and its town hall.
    const prose = shell("Hendricks", "Welcome to the town of Hendricks town hall and park");
    expect(namesOwnTownship(HENDRICKS_TWP, prose)).toBe(false);
  });
  it("is not fooled by a passing mention near the city's own council, minutes or hall", () => {
    const city = shell(
      "Hendricks, MN",
      "City Council meeting. Hendricks Township residents may drop off brush at city hall.",
    );
    expect(namesOwnTownship(HENDRICKS_TWP, city)).toBe(false);
    const rlf = shell(
      "Red Lake Falls, MN",
      "Agendas &amp; Minutes. Red Lake Falls Township residents: brush pickup Monday.",
    );
    expect(namesOwnTownship(RLF_TWP, rlf)).toBe(false);
    const links = shell("Hendricks, MN", "Links: County, School, Township offices");
    expect(namesOwnTownship(HENDRICKS_TWP, links)).toBe(false);
  });
  it("reads the address's host and path only, from the start of a label or segment", () => {
    const q = "https://hendricksmn.net/?s=hendricks+township";
    expect(namesOwnTownship(HENDRICKS_TWP, HENDRICKS_HTML, q)).toBe(false);
    const lake = { name: "TOWNSHIP OF LAKE", gov_type: "township", state: "MN" };
    expect(namesOwnTownship(lake, shell(""), "https://clearlaketwp.org/")).toBe(false);
    expect(namesOwnTownship(lake, shell(""), "https://laketwp.org/")).toBe(true);
    expect(namesOwnTownship(HENDRICKS_TWP, shell(""), "not a url")).toBe(false);
  });
  // Second review, 2026-12-12.
  it("does not let 'and City Hall', 'contact' or 'report' after the name count", () => {
    for (const body of [
      "Hendricks Township and City Hall share a parking lot.",
      "Hendricks Township residents contact the city for brush pickup.",
      "Hendricks Township fire report: city fire dept responded.",
    ])
      expect(namesOwnTownship(HENDRICKS_TWP, shell("Hendricks, MN", body)), body).toBe(false);
    const hall = shell("Hendricks, MN", "Hendricks Township Hall, 2nd St");
    expect(namesOwnTownship(HENDRICKS_TWP, hall)).toBe(true);
  });
  it("reads a path segment only when it is the typed name, not a news slug", () => {
    const page = shell("");
    const base = "https://hendricksmn.net";
    expect(namesOwnTownship(HENDRICKS_TWP, page, `${base}/hendricks-township`)).toBe(true);
    expect(namesOwnTownship(HENDRICKS_TWP, page, `${base}/Hendricks%20Township/`)).toBe(true);
    expect(namesOwnTownship(HENDRICKS_TWP, page, `${base}/twp/hendricks-township.html`)).toBe(true);
    const slug = `${base}/news/hendricks-township-road-closure`;
    expect(namesOwnTownship(HENDRICKS_TWP, page, slug)).toBe(false);
  });
  it("reads a typed tn. host in Wisconsin only", () => {
    expect(namesOwnTownship(HENDRICKS_TWP, shell(""), "https://twp.example.com/")).toBe(false);
    const avon = { name: "TOWN OF AVON", gov_type: "township", state: "NY" };
    expect(namesOwnTownship(avon, shell(""), "https://tn.avon.example.com/")).toBe(false);
  });
});

describe("placeSiblingFor — the verifier, which knows the county's same-named governments", () => {
  it("names the city when a township's page does not name the township", () => {
    expect(placeSiblingFor(HENDRICKS_TWP, HENDRICKS_HTML, ["CITY OF HENDRICKS"])).toBe(
      "CITY OF HENDRICKS",
    );
    expect(placeSiblingFor(RLF_TWP, RED_LAKE_FALLS_HTML, ["CITY OF RED LAKE FALLS"])).toBe(
      "CITY OF RED LAKE FALLS",
    );
  });
  it("keeps a township page on the village's shared domain", () => {
    expect(placeSiblingFor(ANDOVER_TWP, ANDOVER_TWP_HTML, ["VILLAGE OF ANDOVER"])).toBeNull();
  });
  it("only looks at a city, village or borough, only for a township, only with a namesake", () => {
    expect(placeSiblingFor(HENDRICKS_TWP, HENDRICKS_HTML, ["COUNTY OF HENDRICKS"])).toBeNull();
    expect(placeSiblingFor(HENDRICKS_TWP, HENDRICKS_HTML, [])).toBeNull();
    const city = { name: "CITY OF HENDRICKS", gov_type: "municipal", state: "MN" };
    expect(placeSiblingFor(city, HENDRICKS_HTML, ["TOWNSHIP OF HENDRICKS"])).toBeNull();
    expect(
      placeSiblingFor({ ...HENDRICKS_TWP, name: "TOWN OF HENDRICKS" }, HENDRICKS_HTML, [
        "BOROUGH OF HENDRICKS",
      ]),
    ).toBe("BOROUGH OF HENDRICKS");
  });
});

describe("a same-named TOWN OF beside a TOWNSHIP OF (South Dakota, Indiana; 2026-12-22)", () => {
  // Five South Dakota townships were settled and accepted on the towns' sites. Synthetic page.
  const gov = { name: "TOWNSHIP OF HAYTI", gov_type: "township", state: "SD" };
  const page = (title: string, body: string) =>
    `<html><head><title>${title}</title></head><body>${body}</body></html>`;
  const town = page(
    "Town of Hayti, South Dakota",
    "Town Board minutes. Finance officer. Ordinances",
  );
  it("names the town when only the town is on the page", () => {
    expect(placeSiblingFor(gov, town, ["TOWN OF HAYTI"])).toBe("TOWN OF HAYTI");
    const meets = page("Hayti", "The Town of Hayti Board meets monthly. Town Clerk.");
    expect(placeSiblingFor(gov, meets, ["TOWN OF HAYTI"])).toBe("TOWN OF HAYTI");
  });
  it("keeps a page that names the township, and a page on the township's typed host", () => {
    const own = page("Town of Hayti", "Hayti Township Board meets in March.");
    expect(placeSiblingFor(gov, own, ["TOWN OF HAYTI"])).toBeNull();
    expect(placeSiblingFor(gov, town, ["TOWN OF HAYTI"], "https://haytitownship.org/")).toBeNull();
    expect(placeSiblingFor(gov, page("Hayti", "Township Trustee"), ["TOWN OF HAYTI"])).toBeNull();
  });
  it("still reads 'town' as the township's own word where no TOWN OF shares the name", () => {
    expect(placeSiblingFor(gov, town, ["CITY OF HAYTI"])).toBeNull();
    expect(placeSiblingFor(gov, town, [])).toBeNull();
  });
  it("never holds a TOWN OF government to it", () => {
    const wi = { name: "TOWN OF HAYTI", gov_type: "township", state: "WI" };
    expect(placeSiblingFor(wi, town, ["TOWNSHIP OF HAYTI"])).toBeNull();
  });
});

describe("placeSiteMark — the settle, which does not know the county's governments", () => {
  it("finds the city's marks on the two cities' homepages", () => {
    expect(placeSiteMark(HENDRICKS_TWP, HENDRICKS_HTML)).not.toBeNull();
    expect(placeSiteMark(RLF_TWP, RED_LAKE_FALLS_HTML)).not.toBeNull();
  });
  it("is null for the township's own page, a page with no city marks, and a non-township", () => {
    expect(placeSiteMark(ANDOVER_TWP, ANDOVER_TWP_HTML)).toBeNull();
    const plain = `<html><head><title>Hendricks, MN</title></head><body>Lincoln County</body></html>`;
    expect(placeSiteMark(HENDRICKS_TWP, plain)).toBeNull();
    const city = { name: "CITY OF HENDRICKS", gov_type: "municipal", state: "MN" };
    expect(placeSiteMark(city, HENDRICKS_HTML)).toBeNull();
  });
});

describe("applyCountyGuard — a township accepted on its same-named city's site (real SQL)", () => {
  const twp: GovernmentRow = {
    id: "107056",
    name: "TOWNSHIP OF HENDRICKS",
    gov_type: "township",
    state: "MN",
    county_name: "LINCOLN",
    website_candidate_id: null,
  };
  const andover: GovernmentRow = {
    id: "172710",
    name: "TOWNSHIP OF ANDOVER",
    gov_type: "township",
    state: "OH",
    county_name: "ASHTABULA",
    website_candidate_id: null,
  };
  const result = (govId: string, url: string, body: string): CheckResult => ({
    via: "worker",
    candidate: {
      id: 133806,
      government_id: govId,
      url,
      source: "standard_search",
      evidence_r2_key: null,
      final_url: null,
      reasons: null,
      source_ref: null,
    },
    page: { status: 200, finalUrl: url, contentType: "text/html", body },
    assessment: { verdict: "accepted", score: 1, reasons: ["title_name", "host_name"], title: "" },
    evidenceKey: null,
  });
  const setup = async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "107056", name: "TOWNSHIP OF HENDRICKS", state: "MN", county: "LINCOLN" },
      { id: "9001", name: "CITY OF HENDRICKS", state: "MN", county: "LINCOLN" },
      { id: "172710", name: "TOWNSHIP OF ANDOVER", state: "OH", county: "ASHTABULA" },
      { id: "9002", name: "VILLAGE OF ANDOVER", state: "OH", county: "ASHTABULA" },
    ]);
    return db;
  };

  it("the homepage rules alone accept Hendricks Township on the city's site (the bug)", () => {
    const a = assessHomepage(HENDRICKS_TWP, {
      status: 200,
      finalUrl: "https://hendricksmn.net/",
      contentType: "text/html",
      body: HENDRICKS_HTML,
    });
    expect(a.verdict).toBe("accepted");
  });
  it("downgrades Hendricks Township accepted on the City of Hendricks' site", async () => {
    const db = await setup();
    const [r] = await applyCountyGuard(
      db,
      [result("107056", "https://hendricksmn.net/", HENDRICKS_HTML)],
      new Map([["107056", twp]]),
    );
    expect(r!.assessment.verdict).toBe("inconclusive");
    expect(r!.assessment.reasons[0]).toBe(`${SIBLING_MISMATCH}city of hendricks`);
  });
  it("holds a CISA or research acceptance to the rule, stripping its source's word", async () => {
    const db = await setup();
    const r0 = result("107056", "https://hendricksmn.net/", HENDRICKS_HTML);
    const listed: CheckResult = {
      ...r0,
      candidate: { ...r0.candidate, source: "ai" },
      assessment: { ...r0.assessment, reasons: ["research_confirmed", "title_name"] },
    };
    const [r] = await applyCountyGuard(db, [listed], new Map([["107056", twp]]));
    expect(r!.assessment.verdict).toBe("inconclusive");
    expect(r!.assessment.reasons).not.toContain("research_confirmed");
  });
  it("leaves a block page accepted on its source's word: it says nothing of whose site", async () => {
    const db = await setup();
    const r0 = result(
      "107056",
      "https://hendricks.example.gov/",
      "<title>Just a moment...</title>",
    );
    const blocked: CheckResult = {
      ...r0,
      candidate: { ...r0.candidate, source: "cisa_dotgov" },
      page: { ...r0.page, status: 403 },
      assessment: {
        verdict: "accepted",
        score: 0.6,
        reasons: ["registry_owner", "blocked:http_403"],
        title: "Just a moment...",
      },
    };
    const [r] = await applyCountyGuard(db, [blocked], new Map([["107056", twp]]));
    expect(r!.assessment.verdict).toBe("accepted");
  });
  it("keeps Andover Township's own page on the village's domain", async () => {
    const db = await setup();
    const [r] = await applyCountyGuard(
      db,
      [result("172710", "https://www.andovervillage.com/andover-township", ANDOVER_TWP_HTML)],
      new Map([["172710", andover]]),
    );
    expect(r!.assessment.verdict).toBe("accepted");
  });
});

describe("settle — the script never settles a township on its same-named city's site", () => {
  const subject = (over: Partial<DossierSubject>): DossierSubject => ({
    id: "1",
    name: "TOWNSHIP OF HENDRICKS",
    gov_type: "township",
    state: "MN",
    county_name: "LINCOLN",
    population: 200,
    candidates: [],
    ...over,
  });
  const fetched = (gov: DossierSubject, url: string, body: string): DossierFetch => ({
    url,
    role: "probe",
    why: "probe",
    outcome: "fetched",
    finalUrl: url,
    read: readPage(
      gov,
      { url, finalUrl: url, status: 200, body, contentType: "text/html" },
      new Date("2026-12-12T00:00:00Z"),
    ),
  });
  const dossier = (gov: DossierSubject, f: DossierFetch) => ({
    subject: gov,
    fetches: [f],
    notChecked: [],
    priorSkips: [],
  });

  it("sends Hendricks and Red Lake Falls Townships to step 4", () => {
    const h = subject({});
    const hf = fetched(h, "https://hendricksmn.net/", HENDRICKS_HTML);
    expect(hf.read?.placeSite).toBeTruthy();
    expect(settle(dossier(h, hf)).action).toBe("model");
    const r = subject({ name: "TOWNSHIP OF RED LAKE FALLS", county_name: "RED LAKE" });
    const rf = fetched(r, "https://redlakefalls.com/", RED_LAKE_FALLS_HTML);
    expect(settle(dossier(r, rf)).action).toBe("model");
  });
  it("still settles the city itself on its own site", () => {
    const city = subject({ name: "CITY OF HENDRICKS", gov_type: "municipal" });
    const cf = fetched(city, "https://hendricksmn.net/", HENDRICKS_HTML);
    expect(cf.read?.placeSite ?? null).toBeNull();
    expect(settle(dossier(city, cf))).toMatchObject({ action: "website" });
  });
  it("still settles a township page on a shared domain", () => {
    const a = subject({ name: "TOWNSHIP OF ANDOVER", state: "OH", county_name: "ASHTABULA" });
    const af = fetched(a, "https://www.andovervillage.com/andover-township", ANDOVER_TWP_HTML);
    expect(settle(dossier(a, af))).toMatchObject({ action: "website" });
  });
});
