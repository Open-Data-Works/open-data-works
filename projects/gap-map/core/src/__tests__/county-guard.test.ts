// Two ways a stored website can be someone else's: a same-named government in another county
// (Jackson Township, Pickaway vs Franklin County OH) and a site that answers every address with
// one generic page (carrollcountyohio.us/townships/…). Found by the blind calibration, 2026-10-14.
import { describe, it, expect } from "vitest";
import { assessHomepage, countyMismatch, siblingMismatch } from "../website-assess.js";
import {
  COUNTY_MISMATCH,
  SIBLING_MISMATCH,
  acceptOnSource,
  applyCountyGuard,
  fetchCandidate,
  nonsenseSiblingPath,
  type CheckResult,
  type GovernmentRow,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { getterFor, noRobots } from "./polite-test.js";

const page = (body: string) =>
  `<html><head><title>Jackson Township</title></head><body>${body}</body></html>`;

describe("countyMismatch", () => {
  const franklin = page("Jackson Township, Franklin County, Ohio. Trustees meet monthly.");
  it("names the other county when the page is theirs and never says ours", () => {
    expect(countyMismatch(franklin, "PICKAWAY", ["FRANKLIN"])).toBe("FRANKLIN");
  });
  it("is silent when the page names our county, names both, or names neither", () => {
    expect(countyMismatch(page("Pickaway County township"), "PICKAWAY", ["FRANKLIN"])).toBeNull();
    expect(
      countyMismatch(page("Pickaway County and Franklin County"), "PICKAWAY", ["FRANKLIN"]),
    ).toBeNull();
    expect(countyMismatch(page("Trustees meet monthly"), "PICKAWAY", ["FRANKLIN"])).toBeNull();
  });
  it("only looks at counties where a same-named government exists", () => {
    expect(countyMismatch(franklin, "PICKAWAY", [])).toBeNull();
    expect(countyMismatch(franklin, "PICKAWAY", ["ROSS"])).toBeNull();
    expect(countyMismatch(franklin, null, ["FRANKLIN"])).toBeNull();
  });
  it("reads saints and parishes the way the page writes them", () => {
    expect(countyMismatch(page("St. Joseph County"), "ELKHART", ["SAINT JOSEPH"])).toBe(
      "SAINT JOSEPH",
    );
    expect(countyMismatch(page("Ouachita Parish"), "CADDO", ["OUACHITA"])).toBe("OUACHITA");
  });
});

describe("a county mismatch is never rescued by a listing or research", () => {
  it("stays inconclusive under acceptOnSource", () => {
    const a = {
      verdict: "inconclusive" as const,
      score: 0.4,
      reasons: [`${COUNTY_MISMATCH}franklin`],
      title: null,
    };
    for (const source of ["ai", "manual", "directory"])
      expect(acceptOnSource(source, a).verdict, source).toBe("inconclusive");
  });
});

describe("applyCountyGuard (real SQL)", () => {
  const gov = (id: string, county: string): [string, GovernmentRow] => [
    id,
    {
      id,
      name: "TOWNSHIP OF JACKSON",
      gov_type: "township",
      state: "OH",
      county_name: county,
      website_candidate_id: null,
    },
  ];
  const result = (govId: string, body: string): CheckResult => ({
    via: "worker",
    candidate: {
      id: 1,
      government_id: govId,
      url: "http://www.jacksontwp.org/",
      source: "census",
      evidence_r2_key: null,
      final_url: null,
      reasons: null,
      source_ref: null,
    },
    page: {
      status: 200,
      finalUrl: "https://jacksontwpfranklinoh.gov/",
      contentType: "text/html",
      body,
    },
    assessment: {
      verdict: "accepted",
      score: 0.9,
      reasons: ["title_phrase", "directory_listed"],
      title: "Jackson Township",
    },
    evidenceKey: null,
  });
  const setup = async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWNSHIP OF JACKSON", state: "OH", county: "PICKAWAY" },
      { id: "2", name: "TOWNSHIP OF JACKSON", state: "OH", county: "FRANKLIN" },
      { id: "3", name: "TOWNSHIP OF ROSE", state: "OH", county: "CARROLL" },
    ]);
    return db;
  };
  const govs = new Map([gov("1", "PICKAWAY"), gov("2", "FRANKLIN")]);

  it("downgrades the Pickaway township accepted on Franklin County's page", async () => {
    const db = await setup();
    const [r] = await applyCountyGuard(db, [result("1", franklinPage())], govs);
    expect(r!.assessment.verdict).toBe("inconclusive");
    expect(r!.assessment.reasons[0]).toBe(`${COUNTY_MISMATCH}franklin`);
    expect(r!.assessment.reasons).not.toContain("directory_listed");
  });
  it("keeps the Franklin township on its own page, and a page that names Pickaway", async () => {
    const db = await setup();
    const out = await applyCountyGuard(
      db,
      [result("2", franklinPage()), result("1", page("Jackson Township, Pickaway County"))],
      govs,
    );
    expect(out.map((r) => r.assessment.verdict)).toEqual(["accepted", "accepted"]);
  });
  it("never looks up a government whose name nobody else bears", async () => {
    const db = await setup();
    const rose = result("3", franklinPage());
    const [r] = await applyCountyGuard(db, [rose], new Map([gov("3", "CARROLL")]));
    expect(r!.assessment.verdict).toBe("accepted");
  });
  function franklinPage() {
    return page("Jackson Township, Franklin County, Ohio. Trustees, zoning, minutes.");
  }
});

describe("siblingMismatch (same name, another kind, one county)", () => {
  const CITY = { name: "CITY OF PORT WASHINGTON", gov_type: "municipal", state: "WI" };
  const TOWN = { name: "TOWN OF PORT WASHINGTON", gov_type: "township", state: "WI" };
  const title = "Town of Port Washington, Ozaukee, Wisconsin";
  it("names the town when the city holds the town's site", () => {
    expect(siblingMismatch(title, CITY, [TOWN.name])).toBe(TOWN.name);
    expect(
      siblingMismatch("Galien Township", { ...CITY, name: "VILLAGE OF GALIEN" }, [
        "TOWNSHIP OF GALIEN",
      ]),
    ).toBe("TOWNSHIP OF GALIEN");
  });
  it("leaves the town on its own site", () => {
    expect(siblingMismatch(title, TOWN, [CITY.name])).toBeNull();
  });
  it("leaves a shared site, a title with no type word, and a government with no namesake", () => {
    const avon = { name: "TOWN OF AVON", gov_type: "township", state: "NY" };
    expect(siblingMismatch("The Town &amp; Village of Avon, NY", avon, ["VILLAGE OF AVON"])).toBe(
      null,
    );
    expect(siblingMismatch("Port Washington, WI", CITY, [TOWN.name])).toBeNull();
    expect(siblingMismatch(title, CITY, [])).toBeNull();
    expect(siblingMismatch(null, CITY, [TOWN.name])).toBeNull();
  });
  it("leaves a title that runs the own type word into the name (Cambria Twp PA, 2026-11-28)", () => {
    const cambria = { name: "TOWNSHIP OF CAMBRIA", gov_type: "township", state: "PA" };
    const t = "CambriaTownship, Cambria County - Ebensburg, PA";
    expect(siblingMismatch(t, cambria, ["COUNTY OF CAMBRIA"])).toBeNull();
    expect(
      siblingMismatch("TownshipofCambria | Cambria County", cambria, ["COUNTY OF CAMBRIA"]),
    ).toBeNull();
    const stClair = { name: "TOWNSHIP OF ST CLAIR", gov_type: "township", state: "MI" };
    expect(
      siblingMismatch("St. ClairTownship, St. Clair County, MI", stClair, ["COUNTY OF ST CLAIR"]),
    ).toBeNull();
    expect(siblingMismatch("St. Clair County, MI", stClair, ["COUNTY OF ST CLAIR"])).toBe(
      "COUNTY OF ST CLAIR",
    );
    // Without the township's own name, the county's title is still the county's.
    expect(siblingMismatch("Cambria County, PA", cambria, ["COUNTY OF CAMBRIA"])).toBe(
      "COUNTY OF CAMBRIA",
    );
  });
  it("is not fooled by a Census type the site does not use (TOWN OF X calling itself a city)", () => {
    const loxley = { name: "TOWN OF LOXLEY", gov_type: "municipal", state: "AL" };
    expect(siblingMismatch("City of Loxley", loxley, [])).toBeNull();
  });
});

describe("applyCountyGuard on a same-named sibling (real SQL)", () => {
  const city: GovernmentRow = {
    id: "188014",
    name: "CITY OF PORT WASHINGTON",
    gov_type: "municipal",
    state: "WI",
    county_name: "OZAUKEE",
    website_candidate_id: null,
  };
  const result = (govId: string, title: string): CheckResult => ({
    via: "worker",
    candidate: {
      id: 22864,
      government_id: govId,
      url: "https://townofportwashingtonwi.gov/",
      source: "cisa_dotgov",
      evidence_r2_key: null,
      final_url: null,
      reasons: null,
      source_ref: null,
    },
    page: {
      status: 200,
      finalUrl: "https://townofportwashingtonwi.gov/",
      contentType: "text/html",
      body: `<html><head><title>${title}</title></head><body>Ozaukee County</body></html>`,
    },
    assessment: { verdict: "accepted", score: 1, reasons: ["title_name"], title },
    evidenceKey: null,
  });
  const setup = async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "188014", name: "CITY OF PORT WASHINGTON", state: "WI", county: "OZAUKEE" },
      { id: "177624", name: "TOWN OF PORT WASHINGTON", state: "WI", county: "OZAUKEE" },
      { id: "9", name: "TOWN OF PORT WASHINGTON", state: "WI", county: "DANE" },
    ]);
    return db;
  };
  const TITLE = "Town of Port Washington, Ozaukee, Wisconsin";

  it("downgrades the city accepted on the town's site", async () => {
    const db = await setup();
    const [r] = await applyCountyGuard(db, [result("188014", TITLE)], new Map([["188014", city]]));
    expect(r!.assessment.verdict).toBe("inconclusive");
    expect(r!.assessment.reasons[0]).toBe(`${SIBLING_MISMATCH}town of port washington`);
  });
  it("keeps the town on its own site, and the city on a page titled as the city", async () => {
    const db = await setup();
    const town: GovernmentRow = { ...city, id: "177624", name: "TOWN OF PORT WASHINGTON" };
    const out = await applyCountyGuard(
      db,
      [result("177624", TITLE), result("188014", "City of Port Washington, WI")],
      new Map([
        ["188014", city],
        ["177624", town],
      ]),
    );
    expect(out.map((r) => r.assessment.verdict)).toEqual(["accepted", "accepted"]);
  });
  it("is never rescued by a listing or research", () => {
    const a = {
      verdict: "inconclusive" as const,
      score: 0.6,
      reasons: [`${SIBLING_MISMATCH}town of port washington`],
      title: null,
    };
    for (const source of ["ai", "manual", "directory"])
      expect(acceptOnSource(source, a).verdict, source).toBe("inconclusive");
  });
});

describe("the soft-404 check", () => {
  const SHELL = `<html><head><title>Carroll County Ohio Official Website</title></head><body>${"x".repeat(2000)}</body></html>`;
  const real = (title: string) =>
    `<html><head><title>${title}</title></head><body>${"y".repeat(900)}</body></html>`;
  const html = (body: string, status = 200) =>
    new Response(body, { status, headers: { "content-type": "text/html" } });
  const fetching = (answer: (u: URL) => Response) => {
    const seen: string[] = [];
    const fn = ((input: RequestInfo | URL) => {
      const u = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      seen.push(u.pathname);
      return Promise.resolve(answer(u));
    }) as typeof fetch;
    return { fn, seen };
  };

  it("marks a deep address that answers a nonsense sibling with the same page", async () => {
    const { fn, seen } = fetching(() => html(SHELL));
    const p = await fetchCandidate(
      getterFor(noRobots(fn)),
      "https://carroll.example/townships/harrisontownship.html",
    );
    expect(p.soft404).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatch(/^\/townships\/zz-no-such-page-[a-z0-9]+\.html$/);
    expect(
      assessHomepage({ name: "TOWNSHIP OF HARRISON", gov_type: "township", state: "OH" }, p),
    ).toMatchObject({
      verdict: "rejected",
      reasons: ["soft_404"],
    });
  });
  it("leaves a real page, whose nonsense sibling is a 404, alone", async () => {
    const { fn } = fetching((u) =>
      u.pathname.includes("zz-no-such-page")
        ? html("not found", 404)
        : html(real("Harrison Township")),
    );
    const p = await fetchCandidate(
      getterFor(noRobots(fn)),
      "https://carroll.example/townships/harrison/",
    );
    expect(p.soft404).toBeUndefined();
  });
  it("leaves a page alone when the sibling's page is a different one", async () => {
    const { fn } = fetching((u) =>
      u.pathname.includes("zz-no-such-page") ? html(SHELL) : html(real("Harrison Township")),
    );
    expect(
      (await fetchCandidate(getterFor(noRobots(fn)), "https://carroll.example/a/harrison")).soft404,
    ).toBeUndefined();
  });
  it("changes the id, not the slug, for an id-routed address (CivicPlus /1921/German)", async () => {
    const { fn, seen } = fetching((u) =>
      u.pathname.startsWith("/1921/") ? html(real("German")) : html(real("Page not found"), 404),
    );
    const p = await fetchCandidate(getterFor(noRobots(fn)), "https://fulton.example/1921/German/");
    expect(p.soft404).toBeUndefined();
    expect(seen[1]).toBe("/99999999/German/");
  });
  it("still marks an id-routed site that serves one shell for every id", async () => {
    const { fn } = fetching(() => html(SHELL));
    expect(
      (await fetchCandidate(getterFor(noRobots(fn)), "https://x.example/12/slug")).soft404,
    ).toBe(true);
  });
  it("never marks the root page under its file name (monroevilleal.gov/Default.asp)", async () => {
    const { fn, seen } = fetching(() => html(SHELL));
    for (const url of [
      "https://monroeville.example/Default.asp",
      "https://logan.example/index.php?lang=en",
    ]) {
      expect((await fetchCandidate(getterFor(noRobots(fn)), url)).soft404).toBeUndefined();
    }
    expect(seen.some((p) => p.includes("zz-no-such-page"))).toBe(false);
  });
  it("builds the sibling path", () => {
    expect(
      nonsenseSiblingPath("/DocumentCenter/View/55/Minutes", [
        "DocumentCenter",
        "View",
        "55",
        "Minutes",
      ]),
    ).toBe("/DocumentCenter/View/99999999/Minutes");
    expect(nonsenseSiblingPath("/a/b.html", ["a", "b.html"])).toMatch(
      /^\/a\/zz-no-such-page-[a-z0-9]+\.html$/,
    );
  });
  it("makes no extra request for a site's root", async () => {
    const { fn, seen } = fetching(() => html(SHELL));
    const p = await fetchCandidate(getterFor(noRobots(fn)), "https://carroll.example/");
    expect(p.soft404).toBeUndefined();
    expect(seen).toEqual(["/"]);
  });
});
