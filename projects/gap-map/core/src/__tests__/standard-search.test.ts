// The standard search (standard-search.ts; Desk rulings/directory-not-found v2): fixed queries and
// name forms, the step-5 platform addresses, and what the script may settle without a model (a
// site the homepage rules accept, or a wall), never a none or a not found.
import { describe, expect, it } from "vitest";
import type { Dossier, DossierFetch, DossierSubject, PageRead } from "../directory-dossier.js";
import {
  DOSSIER_ROLES,
  dossierText,
  guessedPlatformAnswer,
  readPage,
} from "../directory-dossier.js";
import {
  GOVERNMENTS_PER_RESEARCHER,
  RESEARCHERS_PER_WAVE,
  SEARCHES_PER_GOVERNMENT,
  STEP_FOUR_RULES,
  WEB_SEARCH_TURN_LIMIT,
  WEB_SEARCH_WAVE_SHARE,
  lapsedListing,
  stepFourWaves,
  HOSTING_PLATFORMS,
  PLATFORM_LABELS,
  ROLE_STEP,
  STANDARD_SEARCH_STEPS,
  nameVariants,
  platformLeads,
  scriptedSteps,
  settle,
  settleAll,
  otherHostSpelling,
  standardProbeHosts,
  standardQueries,
  stepFourBrief,
  searchTypeWord,
} from "../standard-search.js";

const TWP: DossierSubject = {
  id: "100001",
  name: "TOWNSHIP OF BRYANT",
  gov_type: "township",
  state: "SD",
  county_name: "ROBERTS",
  population: 340,
  candidates: [],
};
const TOWN: DossierSubject = {
  id: "100002",
  name: "TOWN OF CLYDE PARK",
  gov_type: "municipal",
  state: "MT",
  county_name: "PARK",
  population: 330,
  candidates: [],
};
const SAINT: DossierSubject = {
  id: "100003",
  name: "CITY OF ST JOSEPH",
  gov_type: "municipal",
  state: "MI",
  county_name: "BERRIEN",
  population: 7000,
  candidates: [],
};
const COUNTY: DossierSubject = {
  id: "100004",
  name: "ALCORN COUNTY",
  gov_type: "county",
  state: "MS",
  county_name: "ALCORN",
  population: 34000,
  candidates: [],
};

const read = (over: Partial<PageRead> = {}): PageRead => ({
  title: "Town of Clyde Park, Montana",
  namesGovernment: true,
  namesState: true,
  namesCounty: true,
  score: 0.8,
  verdict: "accepted",
  newestMeetingYear: 2026,
  stale: false,
  ...over,
});
const f = (over: Partial<DossierFetch> & Pick<DossierFetch, "url" | "role">): DossierFetch => ({
  why: "test",
  outcome: "fetched",
  ...over,
});
const dossier = (subject: DossierSubject, fetches: DossierFetch[], notChecked: string[] = []) =>
  ({ subject, fetches, notChecked, priorSkips: [] }) as Dossier;

describe("searchTypeWord and nameVariants", () => {
  it("reads the type from the Census name, and Township for a bare township", () => {
    expect(searchTypeWord(TWP)).toBe("Township");
    expect(searchTypeWord(TOWN)).toBe("Town");
    expect(searchTypeWord(COUNTY)).toBe("County");
    expect(searchTypeWord({ ...COUNTY, state: "LA" })).toBe("Parish");
    expect(searchTypeWord({ ...TWP, name: "BRYANT" })).toBe("Township");
    expect(searchTypeWord({ ...TOWN, name: "CLYDE PARK TOWN" })).toBe("Town");
  });

  it("tries the listed name and its common forms: Town of, X Town, Twp, Saint/St.", () => {
    expect(nameVariants(TWP)).toEqual(
      expect.arrayContaining(["Township of Bryant", "Bryant Township", "Bryant Twp", "Bryant"]),
    );
    expect(nameVariants(TOWN)).toEqual(
      expect.arrayContaining(["Town of Clyde Park", "Clyde Park Town", "Clyde Park"]),
    );
    expect(nameVariants(TOWN)).not.toContain("Clyde Park Twp");
    expect(nameVariants(SAINT)).toEqual(
      expect.arrayContaining(["City of St Joseph", "Saint Joseph"]),
    );
    expect(new Set(nameVariants(SAINT)).size).toBe(nameVariants(SAINT).length);
  });
});

describe("standardQueries", () => {
  it("gives the ruling's four fixed queries, in order", () => {
    expect(standardQueries(TWP)).toEqual([
      "Bryant Township South Dakota",
      "Bryant Township Roberts County South Dakota official website",
      "Bryant South Dakota board meeting minutes",
      "Bryant Township South Dakota clerk",
    ]);
    expect(standardQueries(TOWN)[2]).toBe("Clyde Park Montana council meeting minutes");
  });

  it("says Parish in Louisiana and Borough in Alaska", () => {
    const scott = { ...TOWN, name: "CITY OF SCOTT", state: "LA", county_name: "LAFAYETTE PARISH" };
    expect(standardQueries(scott)[1]).toBe(
      "Scott City Lafayette Parish Louisiana official website",
    );
    const kenai = { ...COUNTY, name: "KENAI PENINSULA BOROUGH", state: "AK", county_name: null };
    expect(searchTypeWord(kenai)).toBe("Borough");
    expect(standardQueries(kenai)[1]).toBe("Kenai Peninsula Borough Alaska official website");
  });

  it("does not repeat the county for a county, and does without a county name", () => {
    expect(standardQueries(COUNTY)[1]).toBe("Alcorn County Mississippi official website");
    expect(standardQueries(COUNTY)[2]).toBe("Alcorn Mississippi commission meeting minutes");
    expect(standardQueries({ ...TWP, county_name: null })[1]).toBe(
      "Bryant Township South Dakota official website",
    );
  });
});

describe("otherHostSpelling", () => {
  it("toggles www. on https: Panhandle's registry www. host does not answer, the bare one does", () => {
    expect(otherHostSpelling("http://www.panhandletx.govoffice2.com")).toBe(
      "https://panhandletx.govoffice2.com/",
    );
    expect(otherHostSpelling("https://clydepark.org/town")).toBe("https://www.clydepark.org/town");
    expect(otherHostSpelling("mailto:name.removed@y.org")).toBeNull();
    expect(otherHostSpelling("not a url")).toBeNull();
  });
});

describe("standardProbeHosts", () => {
  it("keeps the calibrated probe's hosts where it makes any", () => {
    expect(standardProbeHosts(TOWN)[0]).toEqual({
      host: "clydeparktown.org",
      pattern: "name+type||org",
    });
  });

  it("still tries a short name with its type word: Coe Township's coetownship.com", () => {
    const coe = { ...TWP, name: "TOWNSHIP OF COE", state: "MI" };
    const hosts = standardProbeHosts(coe).map((h) => h.host);
    expect(hosts).toContain("coetownship.com");
    expect(hosts).toContain("townshipofcoe.org");
    expect(hosts).toContain("coetownshipmi.gov");
    expect(hosts).not.toContain("coe.com");
    expect(platformLeads(coe).map((l) => l.url)).toContain("https://coetownship.govoffice.com/");
  });
});

describe("platformLeads", () => {
  it("tries every platform with the likeliest labels, never a bare short name", () => {
    const leads = platformLeads(TOWN);
    expect(leads).toHaveLength(HOSTING_PLATFORMS.length * PLATFORM_LABELS);
    expect(leads.every((l) => l.role === "platform")).toBe(true);
    expect(leads.map((l) => l.url)).toContain("https://clydeparktown.govoffice.com/");
    const short = platformLeads({ ...TWP, name: "TOWNSHIP OF AMES" }).map((l) => l.url);
    expect(short.some((u) => /\/\/ames\./.test(u))).toBe(false);
  });
});

describe("settle — the script settles only a site the rules accept, or a wall", () => {
  it("settles a website on a probe page the homepage rules accept, naming the state", () => {
    const d = dossier(TOWN, [
      f({ url: "https://clydeparkmt.net/", role: "probe", read: read() }),
      f({ url: "https://en.wikipedia.org/wiki/Clyde_Park,_Montana", role: "wikipedia_article" }),
    ]);
    expect(settle(d)).toMatchObject({ action: "website", url: "https://clydeparkmt.net/" });
  });

  it("needs a guessed address to name the county too: a same-named place in the state", () => {
    const otherAuburn = read({ namesCounty: false });
    for (const role of ["probe", "platform", "wikipedia_site"] as const)
      expect(
        settle(dossier(TOWN, [f({ url: "https://a.example/", role, read: otherAuburn })])),
      ).toMatchObject({ action: "model" });
    const guess = f({
      url: "https://a.example/",
      role: "candidate",
      source: "guess",
      read: otherAuburn,
    });
    expect(settle(dossier(TOWN, [guess])).action).toBe("model");
    // A registry lists the address for this government: name and state are enough.
    const census = { ...guess, source: "census" };
    expect(settle(dossier(TOWN, [census])).action).toBe("website");
    // A county is its own county.
    const countyProbe = f({ url: "https://a.example/", role: "probe", read: otherAuburn });
    expect(settle(dossier(COUNTY, [countyProbe])).action).toBe("website");
  });

  it("keeps the address where a redirect landed", () => {
    const d = dossier(TOWN, [
      f({
        url: "https://clydepark.org/",
        finalUrl: "https://www.clydeparkmt.net/",
        role: "probe",
        read: read(),
      }),
    ]);
    expect(settle(d)).toMatchObject({ url: "https://www.clydeparkmt.net/" });
  });

  it("never settles on a page that is not accepted, misses the state, is stale, or was rejected", () => {
    for (const fetch of [
      f({ url: "https://a.example/", role: "probe", read: read({ verdict: "inconclusive" }) }),
      f({ url: "https://a.example/", role: "probe", read: read({ namesState: false }) }),
      f({ url: "https://a.example/", role: "probe", read: read({ stale: true }) }),
      f({ url: "https://a.example/", role: "candidate", priorVerdict: "rejected", read: read() }),
      f({ url: "https://a.example/", role: "county_page", read: read() }),
      f({ url: "https://a.example/", role: "probe", outcome: "wall_403" }),
    ]) {
      expect(settle(dossier(TOWN, [fetch])).action).toBe("model");
    }
  });

  it("skips for a wall on an earlier candidate's own host (the pre-pass rule)", () => {
    const d = dossier({ ...TOWN, candidates: [] }, [
      f({
        url: "https://www.clydeparkmt.net/",
        role: "candidate",
        source: "wikidata",
        priorVerdict: "inconclusive",
        outcome: "wall_403",
      }),
    ]);
    expect(settle(d).action).toBe("skip");
  });

  it("sends a government with nothing found to step 4: never a none or a not found", () => {
    expect(settle(dossier(TWP, []))).toMatchObject({ action: "model" });
    const actions = new Set(
      [dossier(TWP, []), dossier(TOWN, [f({ url: "https://x/", role: "probe", read: read() })])]
        .map((d) => settle(d))
        .map((s) => s.action),
    );
    for (const a of actions) expect(["website", "skip", "model"]).toContain(a);
  });

  it("settles a site for no one when two governments land on it", () => {
    const page = f({ url: "https://parkcounty.example/", role: "probe", read: read() });
    const out = settleAll([dossier(TOWN, [page]), dossier(SAINT, [page])]);
    expect(out.map((s) => s.action)).toEqual(["model", "model"]);
  });
});

describe("scriptedSteps", () => {
  it("files every dossier role under one step, and none under web search", () => {
    for (const role of DOSSIER_ROLES) expect(STANDARD_SEARCH_STEPS).toContain(ROLE_STEP[role]);
    expect(Object.values(ROLE_STEP)).not.toContain("web_search");
  });

  it("counts what each step checked, what answered, named it or walled, and its gaps", () => {
    const steps = scriptedSteps(
      dossier(
        TWP,
        [
          f({ url: "https://a.example/", role: "candidate", outcome: "wall_403" }),
          f({ url: "https://en.wikipedia.org/wiki/X", role: "wikipedia_article" }),
          f({ url: "https://roberts.example/twp", role: "county_page" }),
          f({ url: "https://bryanttownship.org/", role: "probe", outcome: "no_answer" }),
          f({
            url: "https://x.weebly.com/",
            role: "platform",
            read: read({ namesGovernment: false }),
          }),
        ],
        [
          "county sitemap https://roberts.example/sitemap.xml: http_404",
          "address probe: x",
          "Wikipedia: no article at https://en.wikipedia.org/wiki/Bryant_Township,_Roberts_County,_South_Dakota (http_404)",
        ],
      ),
    );
    expect(steps.registries).toMatchObject({
      checked: 2,
      answered: 1,
      walls: ["https://a.example/"],
    });
    // The article title holds "County", but the gap is step 1's.
    expect(steps.registries.gaps).toHaveLength(1);
    expect(steps.parent_pages).toMatchObject({
      checked: 1,
      naming: ["https://roberts.example/twp"],
    });
    expect(steps.parent_pages.gaps).toHaveLength(1);
    expect(steps.address_probes).toMatchObject({
      checked: 1,
      answered: 0,
      gaps: ["address probe: x"],
    });
    expect(steps.hosting_platforms).toMatchObject({ checked: 1, answered: 1, naming: [] });
  });
});

describe("guessed hosting-platform addresses (tasks/odw-v-precheck-hosting-wall)", () => {
  const WP = "https://exampletownship.wordpress.com/";
  const TYPO = "https://wordpress.com/typo/?subdomain=exampletownship";
  const GOOGLE = "https://sites.google.com/view/exampletownship/";
  const SIGN_IN = `https://accounts.google.com/v3/signin/identifier?continue=${GOOGLE}&service=wise`;
  const wp = (over: Partial<DossierFetch> = {}) =>
    f({ url: WP, role: "platform", outcome: "robots", finalUrl: TYPO, ...over });
  const platform = (x: DossierFetch) => scriptedSteps(dossier(TWP, [x])).hosting_platforms;

  it("reads WordPress.com's typo redirect for the same name as absent, not a wall", () => {
    expect(platform(wp())).toEqual({
      checked: 1,
      answered: 0,
      naming: [],
      walls: [],
      gaps: [],
      absent: [WP],
    });
    // Should its robots.txt ever allow the typo page, the page is still not a site.
    expect(platform(wp({ outcome: "fetched" }))).toMatchObject({ answered: 0, absent: [WP] });
  });

  it.each<[string, Partial<DossierFetch>]>([
    ["a site that disallows crawlers on its own host", { finalUrl: WP }],
    ["a login page", { finalUrl: "https://wordpress.com/log-in?redirect_to=x" }],
    ["a typo page for another name", { finalUrl: "https://wordpress.com/typo/?subdomain=other" }],
    ["a typo page naming nothing", { finalUrl: "https://wordpress.com/typo/" }],
    [
      "a look-alike host",
      { finalUrl: "https://wordpress.com.example/typo/?subdomain=exampletownship" },
    ],
    ["a refused page", { outcome: "wall_403", finalUrl: WP }],
  ])("keeps %s a wall", (_name, over) => {
    const s = platform(wp(over));
    expect(s.walls).toEqual([WP]);
    expect(s.absent).toBeUndefined();
  });

  it("keeps a robots answer with no final address a wall", () => {
    expect(platform(f({ url: WP, role: "platform", outcome: "robots" })).walls).toEqual([WP]);
  });

  it("keeps a Google Sites sign-in unread: a gap, never absent and never a page that answered", () => {
    const s = platform(f({ url: GOOGLE, role: "platform", finalUrl: SIGN_IN }));
    expect(s).toMatchObject({ checked: 1, answered: 0, naming: [], walls: [] });
    expect(s.absent).toBeUndefined();
    expect(s.gaps).toEqual([expect.stringContaining("cannot tell")]);
    // A public Google Site that was read counts as before.
    const open = f({
      url: GOOGLE,
      role: "platform",
      finalUrl: GOOGLE,
      read: read({ namesGovernment: false }),
    });
    expect(platform(open)).toMatchObject({
      answered: 1,
      gaps: [],
    });
  });

  it("reads GovOffice's 404 page, served as a 200, as absent", () => {
    const url = "https://exampletownship.govoffice.com/";
    const missing = `${url}404.htm?aspxerrorpath=/index.asp`;
    expect(platform(f({ url, role: "platform", finalUrl: missing }))).toMatchObject({
      answered: 0,
      gaps: [],
      absent: [url],
    });
  });

  it("keeps a blocked GovOffice 404 page a wall, and a failing one a gap", () => {
    const url = "https://exampletownship.govoffice.com/";
    const at = (outcome: string) =>
      platform(f({ url, role: "platform", outcome, finalUrl: `${url}404.htm` }));
    expect(at("wall_403").walls).toEqual([url]);
    expect(at("wall_403").absent).toBeUndefined();
    expect(at("http_500").gaps).toEqual([expect.stringContaining("http_500")]);
    expect(at("http_500").absent).toBeUndefined();
  });

  it.each(["http_503", "no_answer", "robots_unreachable", "host_stopped"])(
    "makes a %s platform guess a gap",
    (o) => {
      const s = platform(f({ url: WP, role: "platform", outcome: o }));
      expect(s.gaps).toEqual([expect.stringContaining(o)]);
    },
  );

  it("makes a platform page that answered but was not read a gap: it may be the site", () => {
    const s = platform(f({ url: WP, role: "platform", finalUrl: WP }));
    expect(s.answered).toBe(1);
    expect(s.gaps).toEqual([expect.stringContaining("not read")]);
  });

  it("tells a researcher plainly, without the word robots", () => {
    const text = dossierText(
      dossier(TWP, [wp(), f({ url: GOOGLE, role: "platform", finalUrl: SIGN_IN })]),
    );
    expect(text).toContain(`${WP} → no such site on the platform`);
    expect(text).toContain(`${GOOGLE} → sign-in page`);
    expect(text).not.toContain("robots");
  });

  it("judges guesses only: a listed address keeps its wall", () => {
    const listed = wp({ role: "candidate" });
    expect(guessedPlatformAnswer(listed)).toBeNull();
    expect(scriptedSteps(dossier(TWP, [listed])).registries.walls).toEqual([WP]);
    expect(guessedPlatformAnswer(wp({ finalUrl: "not a url" }))).toBeNull();
  });
});

describe("stepFourBrief", () => {
  it("gives the dossier, the name forms and the four queries", () => {
    const brief = stepFourBrief(dossier(TWP, []), "## 100001 TOWNSHIP OF BRYANT");
    expect(brief).toContain("## 100001");
    expect(brief).toContain("Bryant Twp");
    for (const q of standardQueries(TWP)) expect(brief).toContain(q);
  });
});

// Runs 2a and 2b (docs/benchmarks/directory-standard-search-run-2a.md, -2b.md): North Bend NE's
// registry address is now an unrelated blog; Humboldt IL's site is titled for its water
// department; WebSearch's per-turn limit cut 44 governments' searches short.
const NORTH_BEND: DossierSubject = {
  id: "169592",
  name: "CITY OF NORTH BEND",
  gov_type: "municipal",
  state: "NE",
  county_name: "DODGE",
  population: 1200,
  candidates: [],
};
const HUMBOLDT: DossierSubject = {
  id: "207776",
  name: "TOWN OF HUMBOLDT",
  gov_type: "municipal",
  state: "IL",
  county_name: "COLES",
  population: 400,
  candidates: [],
};

describe("lapsedListing — a listed domain that lapsed widens the search (rulings/lapsed-domains)", () => {
  const blog = read({
    title: "North Bend NE - travel and lifestyle",
    verdict: "rejected",
    reasons: ["content_site", "host:northbendne.org"],
    score: 0,
  });

  it("marks a registry address that now serves a blog, parking or spam", () => {
    const fetch = f({
      url: "https://northbendne.org/",
      role: "candidate",
      source: "wikidata",
      read: blog,
    });
    expect(lapsedListing(fetch)).toEqual({
      url: "https://northbendne.org/",
      reason: "content_site",
      hint: "not its site",
    });
    const parked = f({
      url: "https://x.example/",
      finalUrl: "https://ww12.x.example/",
      role: "candidate",
      source: "cisa",
      read: read({ verdict: "rejected", reasons: ["parked_domain"] }),
    });
    expect(lapsedListing(parked)).toMatchObject({
      url: "https://ww12.x.example/",
      reason: "parked_domain",
    });
    // The infobox site of a guessed article can be a same-named place's: never marked.
    expect(lapsedListing({ ...parked, role: "wikipedia_site" })).toBeNull();
  });

  it("marks spam as lapsed-or-hacked: a live site with injected spam stays a hacked site", () => {
    const spam = f({
      url: "https://spicelandtown.org/",
      role: "candidate",
      source: "census",
      read: read({ verdict: "rejected", reasons: ["spam_content"] }),
    });
    expect(lapsedListing(spam)).toMatchObject({
      reason: "spam_content",
      hint: expect.stringContaining("hacked site, left open") as unknown,
    });
  });

  // The reasons the homepage rules gave the live pages on 2026-12-10.
  it("marks North Bend's lapsed .org, read inconclusive with no government evidence and no civic word", () => {
    const fetch = f({
      url: "http://www.northbendne.org",
      role: "candidate",
      source: "census",
      read: read({
        verdict: "inconclusive",
        reasons: [
          "no_government_evidence",
          "title_name",
          "host_name",
          "text_name",
          "host:northbendne.org",
        ],
      }),
    });
    expect(lapsedListing(fetch)).toMatchObject({
      reason: "no_government_content",
      hint: expect.stringContaining("lapsed unless") as unknown,
    });
  });

  it("does not mark Humboldt's own site: inconclusive too, but with a civic word", () => {
    const fetch = f({
      url: "https://www.villageofhumboldt.com/",
      role: "candidate",
      source: "ai",
      read: read({
        verdict: "inconclusive",
        reasons: [
          "no_government_evidence",
          "title_name",
          "host_name",
          "text_name",
          "civic_word",
          "state",
          "host:villageofhumboldt.com",
        ],
      }),
    });
    expect(lapsedListing(fetch)).toBeNull();
  });

  it("marks a rejected listed page that does not name the government as unrelated", () => {
    const other = f({
      url: "https://gackle.example/",
      role: "candidate",
      source: "cisa",
      read: read({ verdict: "rejected", reasons: ["other_government"], namesGovernment: false }),
    });
    expect(lapsedListing(other)).toMatchObject({ reason: "unrelated" });
    // An older read without reasons still counts when it names nothing.
    const old = f({
      url: "https://gackle.example/",
      role: "candidate",
      source: "cisa",
      read: read({ verdict: "rejected", namesGovernment: false }),
    });
    expect(lapsedListing(old)).toMatchObject({ reason: "unrelated" });
  });

  it("leaves guesses, live pages, walls and inconclusive pages alone", () => {
    for (const fetch of [
      f({ url: "https://a.example/", role: "probe", read: blog }),
      f({ url: "https://a.example/", role: "platform", read: blog }),
      f({ url: "https://a.example/", role: "candidate", source: "guess", read: blog }),
      f({ url: "https://a.example/", role: "county_page", read: blog }),
      f({ url: "https://a.example/", role: "candidate", source: "census", read: read() }),
      f({
        url: "https://a.example/",
        role: "candidate",
        source: "census",
        read: read({ verdict: "inconclusive", reasons: ["empty_page"], namesGovernment: false }),
      }),
      f({ url: "https://a.example/", role: "candidate", source: "census", outcome: "wall_403" }),
      f({ url: "https://a.example/", role: "candidate", source: "census", outcome: "no_answer" }),
      // Rejected for a reason that is not lapsing, on a page that names the government.
      f({
        url: "https://a.example/",
        role: "candidate",
        source: "census",
        read: read({ verdict: "rejected", reasons: ["chamber_site"] }),
      }),
    ])
      expect(lapsedListing(fetch)).toBeNull();
  });

  it("keeps the reasons readPage got from the homepage rules", () => {
    const parked = readPage(
      NORTH_BEND,
      {
        url: "https://northbendne.org/",
        finalUrl: "https://northbendne.org/",
        status: 200,
        contentType: "text/html",
        body: "<html><head><title>northbendne.org is for sale</title></head><body>This domain is for sale. Buy this domain today.</body></html>",
      },
      new Date("2026-12-10T00:00:00Z"),
    );
    expect(parked.verdict).toBe("rejected");
    expect(parked.reasons).toContain("parked_domain");
    const fetch = f({
      url: "https://northbendne.org/",
      role: "candidate",
      source: "wikidata",
      read: parked,
    });
    expect(lapsedListing(fetch)).toMatchObject({ reason: "parked_domain" });
  });

  it("never ends the search: the government goes to step 4 with a LAPSED line and a record", () => {
    const d = dossier(NORTH_BEND, [
      f({ url: "https://northbendne.org/", role: "candidate", source: "wikidata", read: blog }),
    ]);
    expect(settle(d)).toMatchObject({ action: "model" });
    const brief = stepFourBrief(d, "## 169592 CITY OF NORTH BEND");
    expect(brief).toContain(
      "LAPSED: https://northbendne.org/ (content_site): not its site; search on (rulings/lapsed-domains)",
    );
    for (const q of standardQueries(NORTH_BEND)) expect(brief).toContain(q);
    expect(scriptedSteps(d).registries.lapsed).toEqual(["https://northbendne.org/ (content_site)"]);
    // Nothing lapsed, nothing listed.
    expect(scriptedSteps(dossier(TWP, [])).registries.lapsed).toBeUndefined();
    expect(stepFourBrief(dossier(TWP, []), "## x")).not.toContain("LAPSED");
  });

  it("tells the researcher to judge spam: lapsed, unless it carries the government's content", () => {
    const d = dossier(TOWN, [
      f({
        url: "https://clydepark.example/",
        role: "candidate",
        source: "census",
        read: read({ verdict: "rejected", reasons: ["spam_content"] }),
      }),
    ]);
    expect(stepFourBrief(d, "## x")).toContain("(then a hacked site, left open)");
  });
});

describe("a department-branded site on the government's own domain (Humboldt IL)", () => {
  it("is left to step 4: the Census says Town, the site says Village, so the rules cannot settle it", () => {
    const page = readPage(
      HUMBOLDT,
      {
        url: "https://www.villageofhumboldt.com/",
        finalUrl: "https://www.villageofhumboldt.com/",
        status: 200,
        contentType: "text/html",
        body:
          "<html><head><title>Village of Humboldt Water Department | Humboldt, IL</title></head><body>" +
          "<nav>Home Pay Water Bill Village Code Board Meetings</nav>" +
          "<p>Humboldt, Illinois.</p><p>2026 Village Code and ordinances.</p></body></html>",
      },
      new Date("2026-12-10T00:00:00Z"),
    );
    expect(page.namesGovernment).toBe(true);
    expect(page.verdict).not.toBe("accepted");
    const d = dossier(HUMBOLDT, [
      f({
        url: "https://www.villageofhumboldt.com/",
        role: "candidate",
        source: "census",
        read: page,
      }),
    ]);
    expect(settle(d).action).toBe("model");
    // Not a lapsed domain: the researcher judges it under the department rule.
    expect(stepFourBrief(d, "## 207776")).not.toContain("LAPSED");
  });

  it("is a step-4 rule every researcher reads", () => {
    const rule = STEP_FOUR_RULES.find((r) => /department or utility/.test(r));
    expect(rule).toBeDefined();
    expect(rule).toMatch(/own domain/);
    expect(rule).toMatch(/code or ordinances, its board or council meetings, or its officials/);
  });
});

describe("step 4 paced to WebSearch's limit", () => {
  const ids = Array.from({ length: 455 }, (_, i) => String(100000 + i * 2));

  it("plans waves whose searches stay inside the per-turn limit", () => {
    const waves = stepFourWaves(ids);
    expect(GOVERNMENTS_PER_RESEARCHER).toBe(13);
    for (const wave of waves) {
      expect(wave.length).toBeLessThanOrEqual(RESEARCHERS_PER_WAVE);
      for (const r of wave) expect(r.length).toBeLessThanOrEqual(GOVERNMENTS_PER_RESEARCHER);
      const searches = wave.flat().length * SEARCHES_PER_GOVERNMENT;
      expect(searches).toBeLessThanOrEqual(WEB_SEARCH_TURN_LIMIT * WEB_SEARCH_WAVE_SHARE);
    }
    // Every government once, in order; 455 → 35 researchers → 12 waves.
    expect(waves.flat(2)).toEqual(ids);
    expect(waves.flat()).toHaveLength(35);
    expect(waves).toHaveLength(12);
  });

  it("drops duplicate ids and makes no waves for none", () => {
    expect(stepFourWaves(["1", "2", "1"])).toEqual([[["1", "2"]]]);
    expect(stepFourWaves([])).toEqual([]);
  });

  it("tells researchers a search cut short is not searched, never not found", () => {
    const rule = STEP_FOUR_RULES.find((r) => /not_searched/.test(r));
    expect(rule).toMatch(/never not_found/);
    expect(rule).toContain("searches_run");
    expect(STEP_FOUR_RULES.some((r) => r.includes("rulings/lapsed-domains"))).toBe(true);
  });
});
