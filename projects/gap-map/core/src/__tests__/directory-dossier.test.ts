// The directory pre-pass (directory-dossier.ts): what a dossier fetches for one government, how it
// reads each answer, and the one thing it may decide alone (a wall skip). Never a none, never a site.
import { describe, expect, it } from "vitest";
import {
  AUTO_ACTIONS,
  DOSSIER_ROLES,
  WALL_OUTCOMES,
  autoHandle,
  countyHostsToRead,
  dossierLeads,
  dossierText,
  infoboxWebsite,
  linksNaming,
  newestMeetingYear,
  readPage,
  sitemapPagesNaming,
  wikipediaArticleUrl,
  type Dossier,
  type DossierFetch,
  type DossierSubject,
} from "../directory-dossier.js";

const TWP: DossierSubject = {
  id: "100001",
  name: "TOWNSHIP OF BRYANT",
  gov_type: "township",
  state: "SD",
  county_name: "ROBERTS",
  population: 340,
  candidates: [],
};
const CITY: DossierSubject = {
  id: "100002",
  name: "TOWN OF CLYDE PARK",
  gov_type: "municipal",
  state: "MT",
  county_name: "PARK",
  population: 330,
  candidates: [
    {
      url: "http://clydepark.org/",
      source: "census",
      verdict: "unreachable",
      reason: "network:dns",
    },
    {
      url: "https://www.clydeparkmt.net/",
      source: "wikidata",
      verdict: "inconclusive",
      reason: "blocked:403",
    },
    { url: "https://clydepark.example/", source: "guess", verdict: "rejected", reason: "no_name" },
  ],
};

const fetched = (
  over: Partial<DossierFetch> & Pick<DossierFetch, "url" | "role">,
): DossierFetch => ({
  why: "test",
  outcome: "fetched",
  ...over,
});

describe("wikipediaArticleUrl", () => {
  it("names a township by township and county, a town by state, a county by county", () => {
    expect(wikipediaArticleUrl(TWP)).toBe(
      "https://en.wikipedia.org/wiki/Bryant_Township,_Roberts_County,_South_Dakota",
    );
    expect(wikipediaArticleUrl(CITY)).toBe("https://en.wikipedia.org/wiki/Clyde_Park,_Montana");
    expect(
      wikipediaArticleUrl({ ...CITY, name: "ROBERTS COUNTY", gov_type: "county", state: "SD" }),
    ).toBe("https://en.wikipedia.org/wiki/Roberts_County,_South_Dakota");
    // "COUNTY" already in county_name is not doubled; "St" stays as Wikipedia spells it.
    expect(
      wikipediaArticleUrl({
        ...TWP,
        name: "TOWNSHIP OF ST CLAIR",
        county_name: "Kent County",
        state: "MI",
      }),
    ).toBe("https://en.wikipedia.org/wiki/St_Clair_Township,_Kent_County,_Michigan");
  });

  it("keeps a type word that is part of the name: Village of Rising City is Rising City", () => {
    expect(wikipediaArticleUrl({ ...CITY, name: "VILLAGE OF RISING CITY", state: "NE" })).toBe(
      "https://en.wikipedia.org/wiki/Rising_City,_Nebraska",
    );
  });

  it("names a town that the Census types as a township (Wisconsin, New York) as a place", () => {
    expect(
      wikipediaArticleUrl({
        ...TWP,
        name: "TOWN OF LITTLE GRANT",
        county_name: "GRANT",
        state: "WI",
      }),
    ).toBe("https://en.wikipedia.org/wiki/Little_Grant,_Wisconsin");
  });

  it("gives null for an unknown state rather than a wrong article", () => {
    expect(wikipediaArticleUrl({ ...CITY, state: "ZZ" })).toBeNull();
  });
});

describe("dossierLeads", () => {
  it("lists every earlier candidate once, the Wikipedia article and the likeliest probe hosts", () => {
    const leads = dossierLeads(CITY, { probeLimit: 3 });
    const byRole = (r: string) => leads.filter((l) => l.role === r).map((l) => l.url);
    expect(byRole("candidate")).toEqual([
      "http://clydepark.org/",
      "https://www.clydeparkmt.net/",
      "https://clydepark.example/",
    ]);
    expect(byRole("wikipedia_article")).toEqual([
      "https://en.wikipedia.org/wiki/Clyde_Park,_Montana",
    ]);
    expect(byRole("probe").length).toBeLessThanOrEqual(3);
    // A probe host already listed as a candidate is not fetched twice.
    const all = leads.map((l) => l.url);
    expect(new Set(all).size).toBe(all.length);
    // Every candidate lead says where it came from and what it was judged.
    expect(leads.find((l) => l.url === "https://www.clydeparkmt.net/")!.why).toContain("wikidata");
    expect(leads.find((l) => l.url === "https://www.clydeparkmt.net/")!.priorVerdict).toBe(
      "inconclusive",
    );
  });

  it("drops a probe host only when a candidate is the same address, a trailing slash aside", () => {
    const withCandidate = (url: string) =>
      dossierLeads(
        { ...CITY, candidates: [{ url, source: "census", verdict: "unreachable", reason: null }] },
        { probeLimit: 100 },
      ).filter((l) => /^https?:\/\/(www\.)?clydeparkmt\.gov\/?$/.test(l.url));
    // The probe does generate https://clydeparkmt.gov/.
    expect(withCandidate("https://clydeparkmt.gov").map((l) => l.role)).toEqual(["candidate"]);
    // Another scheme or www. is another address: http on a bare domain can wall where https on
    // www. serves the site, so both are fetched.
    expect(withCandidate("http://www.clydeparkmt.gov").map((l) => l.role)).toEqual([
      "candidate",
      "probe",
    ]);
  });
});

describe("readPage", () => {
  const html = `<html><head><title>Town of Clyde Park, Montana</title></head><body>
    <a href="/agendas/2025-03-agenda.pdf">Council agenda March 2025</a>
    <a href="/minutes/2019.pdf">Minutes 2019</a>
    <a href="/news/2031">News</a></body></html>`;

  it("reads the title, whether it names the government and state, and the newest meeting year", () => {
    const r = readPage(
      CITY,
      {
        url: "https://www.clydeparkmt.net/",
        finalUrl: "https://www.clydeparkmt.net/",
        status: 200,
        body: html,
        contentType: "text/html",
      },
      new Date("2026-12-09T00:00:00Z"),
    );
    expect(r.title).toBe("Town of Clyde Park, Montana");
    expect(r.namesGovernment).toBe(true);
    expect(r.namesState).toBe(true);
    expect(r.newestMeetingYear).toBe(2025);
    expect(r.stale).toBe(false);
  });

  it("says a page that names another place does not name the government", () => {
    const r = readPage(
      CITY,
      {
        url: "https://x.org/",
        finalUrl: "https://x.org/",
        status: 200,
        body: "<title>Best plumbing in Ohio</title><p>call us</p>",
        contentType: "text/html",
      },
      new Date("2026-12-09T00:00:00Z"),
    );
    expect(r.namesGovernment).toBe(false);
    expect(r.newestMeetingYear).toBeNull();
  });

  it("marks a site whose newest agenda or minutes are over three years old as stale", () => {
    const r = readPage(
      CITY,
      {
        url: "https://x.org/",
        finalUrl: "https://x.org/",
        status: 200,
        body: `<title>Town of Clyde Park</title><a href="/m.pdf">Minutes 2021</a>`,
        contentType: "text/html",
      },
      new Date("2026-12-09T00:00:00Z"),
    );
    expect(r.newestMeetingYear).toBe(2021);
    expect(r.stale).toBe(true);
  });
});

describe("newestMeetingYear", () => {
  it("ignores years in the future and links that are not agendas or minutes", () => {
    const now = new Date("2026-12-09T00:00:00Z");
    expect(
      newestMeetingYear(
        `<a href="/a">Agenda 2027</a><a href="/b">Budget 2026</a>`,
        "https://x.org/",
        now,
      ),
    ).toBe(2027);
    expect(
      newestMeetingYear(
        `<a href="/a">Agenda 2031</a><a href="/b">Budget 2026</a>`,
        "https://x.org/",
        now,
      ),
    ).toBeNull();
    expect(newestMeetingYear("", "https://x.org/", now)).toBeNull();
  });
});

describe("infoboxWebsite", () => {
  it("reads the website row of a Wikipedia infobox", () => {
    const html = `<table class="infobox"><tr><th scope="row" class="infobox-label">Website</th>
      <td class="infobox-data"><span class="url"><a rel="nofollow" class="external text" href="https://clydeparkmt.net/">clydeparkmt.net</a></span></td></tr></table>`;
    expect(infoboxWebsite(html)).toBe("https://clydeparkmt.net/");
  });

  it("gives null with no website row, or a row with no link", () => {
    expect(
      infoboxWebsite(
        `<table class="infobox"><tr><th class="infobox-label">Area</th><td>3 sq mi</td></tr></table>`,
      ),
    ).toBeNull();
    expect(
      infoboxWebsite(
        `<th class="infobox-label">Website</th><td class="infobox-data">none</td></tr>`,
      ),
    ).toBeNull();
  });
});

describe("county pages", () => {
  const county = `<a href="https://robertscountysd.gov/townships/bryant">Bryant Township</a>
    <a href="https://robertscountysd.gov/townships/">Townships</a>
    <a href="https://robertscoauditor.org/">County Auditor</a>
    <a href="https://vote.robertscounty.org/">Elections</a>
    <a href="https://www.facebook.com/robertsco">Facebook</a>
    <a href="https://results.enr.clarityelections.com/SD/Roberts/1/">Election results</a>
    <a href="https://countyelectionresults.southdakota.gov/">County election results</a>
    <a href="https://sdsos.gov/elections-voting/">Secretary of State elections</a>
    <a href="https://myvote.sd.gov/">Register to vote</a>
    <a href="https://robertscountysd.gov/roads">Roads</a>`;

  it("finds links whose text names the government", () => {
    expect(linksNaming(TWP, county, "https://robertscountysd.gov/").map((l) => l.url)).toEqual([
      "https://robertscountysd.gov/townships/bryant",
    ]);
  });

  it("picks the county's other official hosts: clerk, auditor, election sites; not social media, vendors or the state's", () => {
    expect(
      countyHostsToRead(county, "https://robertscountysd.gov/", "SD", "ROBERTS").map((l) => l.url),
    ).toEqual(["https://robertscoauditor.org/", "https://vote.robertscounty.org/"]);
  });

  it("keeps a county host on the state's domain only when it names the county", () => {
    const html = `<a href="https://co.grant.wi.gov/clerk">County Clerk</a>
      <a href="https://myvote.wi.gov/">Register to vote</a>`;
    expect(
      countyHostsToRead(html, "https://gcinternetwebsite.co.grant.wi.gov/", "WI", "GRANT").map(
        (l) => l.url,
      ),
    ).toEqual(["https://co.grant.wi.gov/clerk"]);
  });

  it("finds sitemap pages whose address names the government", () => {
    const xml = `<urlset><url><loc>https://robertscountysd.gov/248/Bryant-Township</loc></url>
      <url><loc>https://robertscountysd.gov/250/Lake-Township</loc></url>
      <url><loc>https://robertscountysd.gov/elections/precinct-maps/bryant-township</loc></url></urlset>`;
    expect(sitemapPagesNaming(TWP, xml)).toEqual([
      "https://robertscountysd.gov/248/Bryant-Township",
    ]);
  });
});

const dossier = (fetches: DossierFetch[], subject: DossierSubject = CITY): Dossier => ({
  subject,
  fetches,
  notChecked: [],
  priorSkips: [],
});

describe("autoHandle — only walls are decided without a model", () => {
  it("skips when an earlier candidate answers with a 403 wall and nothing else names the government", () => {
    const d = dossier([
      fetched({
        url: "https://www.clydeparkmt.net/",
        role: "candidate",
        outcome: "wall_403",
        priorVerdict: "inconclusive",
      }),
      fetched({ url: "http://clydepark.org/", role: "candidate", outcome: "no_answer" }),
    ]);
    const a = autoHandle(d);
    expect(a.action).toBe("skip");
    expect(a.action === "skip" && a.note).toContain("https://www.clydeparkmt.net/");
    expect(a.action === "skip" && a.note).toContain("403");
  });

  it("skips for a 406 or a robots.txt block on an earlier candidate's own host", () => {
    for (const outcome of ["http_406", "robots"]) {
      const f = fetched({
        url: "https://a.gov/",
        role: "candidate",
        source: "census",
        priorVerdict: "unreachable",
        outcome,
      });
      expect(autoHandle(dossier([f])).action).toBe("skip");
    }
  });

  it("never skips on the Wikipedia site's wall: a guessed title can be a same-named place's", () => {
    for (const outcome of ["http_406", "robots", "wall_403"]) {
      const f = fetched({ url: "https://a.gov/", role: "wikipedia_site", outcome });
      expect(autoHandle(dossier([f])).action).toBe("model");
    }
  });

  it("never skips on a guessed candidate, or a wall met after a redirect to another host", () => {
    const guess = fetched({
      url: "https://clydepark.com/",
      role: "candidate",
      source: "guess",
      priorVerdict: "inconclusive",
      outcome: "wall_403",
    });
    const moved = fetched({
      url: "http://clydepark.org/",
      role: "candidate",
      source: "census",
      priorVerdict: "unreachable",
      outcome: "robots",
      finalUrl: "https://www.facebook.com/clydepark",
    });
    const sameSite = fetched({
      url: "http://clydepark.org/",
      role: "candidate",
      source: "census",
      priorVerdict: "unreachable",
      outcome: "wall_403",
      finalUrl: "https://www.clydepark.org/home",
    });
    expect(autoHandle(dossier([guess])).action).toBe("model");
    expect(autoHandle(dossier([moved])).action).toBe("model");
    expect(autoHandle(dossier([sameSite])).action).toBe("skip");
  });

  it("sends it to the model when any answering page names the government", () => {
    const d = dossier([
      fetched({ url: "https://www.clydeparkmt.net/", role: "candidate", outcome: "wall_403" }),
      fetched({
        url: "https://clydeparkmt.org/",
        role: "probe",
        outcome: "fetched",
        read: {
          title: "Town of Clyde Park",
          namesGovernment: true,
          namesState: true,
          score: 0.9,
          newestMeetingYear: null,
          stale: false,
        },
      }),
    ]);
    expect(autoHandle(d).action).toBe("model");
  });

  it("sends it to the model when a county page names the government", () => {
    const d = dossier([
      fetched({ url: "https://www.clydeparkmt.net/", role: "candidate", outcome: "wall_403" }),
      fetched({
        url: "https://parkcounty.org/towns/clyde-park",
        role: "county_page",
        outcome: "fetched",
      }),
    ]);
    expect(autoHandle(d).action).toBe("model");
  });

  it("skips, and never sends on to a not found, when a listed site's host had refused us", () => {
    const a = autoHandle(
      dossier([
        fetched({
          url: "https://www.clydeparkmt.net/",
          role: "candidate",
          outcome: "host_stopped",
          stoppedBy: 429,
        }),
      ]),
    );
    expect(a.action).toBe("skip");
    expect(a.action === "skip" && a.note).toContain("was not asked");
  });

  it("never skips on a probe host's wall, a rejected candidate's wall, a 429 or a challenge page", () => {
    for (const f of [
      fetched({ url: "https://clydepark.com/", role: "probe", outcome: "wall_403" }),
      fetched({
        url: "https://clydepark.example/",
        role: "candidate",
        outcome: "wall_403",
        priorVerdict: "rejected",
      }),
      fetched({ url: "https://www.clydeparkmt.net/", role: "candidate", outcome: "wall_429" }),
      fetched({ url: "https://www.clydeparkmt.net/", role: "candidate", outcome: "wall_200" }),
      fetched({ url: "https://parkcounty.org/", role: "county_site", outcome: "wall_403" }),
    ]) {
      expect(autoHandle(dossier([f])).action, `${f.role} ${f.outcome}`).toBe("model");
    }
  });

  it("sends it to the model when nothing answered at all — a none is never decided here", () => {
    const d = dossier([
      fetched({ url: "http://clydepark.org/", role: "candidate", outcome: "no_answer" }),
      fetched({ url: "https://clydeparkmt.gov/", role: "probe", outcome: "no_answer" }),
    ]);
    expect(autoHandle(d)).toEqual({ action: "model", why: expect.any(String) as string });
  });

  it("can only ever say skip or model", () => {
    // The registry the type allows; a new action (none, site) must fail here first.
    expect([...AUTO_ACTIONS].sort()).toEqual(["model", "skip"]);
    expect([...WALL_OUTCOMES].sort()).toEqual([
      "http_403",
      "http_406",
      "robots",
      "wall_403",
      "wall_406",
    ]);
  });
});

describe("dossierText", () => {
  it("lists every fetch with its outcome, what was not checked, prior skips and absences", () => {
    const d: Dossier = {
      subject: {
        ...CITY,
        absences: [{ publisher: "directory_mt_cities", note: "listed without a website" }],
      },
      fetches: [
        fetched({
          url: "https://www.clydeparkmt.net/",
          role: "candidate",
          outcome: "fetched",
          why: "wikidata candidate (inconclusive)",
          read: {
            title: "Town of Clyde Park",
            namesGovernment: true,
            namesState: true,
            score: 0.9,
            newestMeetingYear: 2025,
            stale: false,
          },
        }),
        fetched({ url: "http://clydepark.org/", role: "candidate", outcome: "no_answer" }),
      ],
      notChecked: ["web search (scripts cannot search)"],
      priorSkips: ["round 36: MTAS directory walls 403"],
      auto: { action: "model", why: "a page names it" },
    };
    const t = dossierText(d);
    expect(t).toContain("TOWN OF CLYDE PARK");
    expect(t).toContain("https://www.clydeparkmt.net/");
    expect(t).toContain("Town of Clyde Park");
    expect(t).toContain("2025");
    expect(t).toContain("no_answer");
    expect(t).toContain("NOT CHECKED");
    expect(t).toContain("web search");
    expect(t).toContain("MTAS directory walls 403");
    expect(t).toContain("directory_mt_cities");
  });

  it("names every role it can print", () => {
    expect([...DOSSIER_ROLES].sort()).toEqual(
      [
        "candidate",
        "county_host",
        "county_page",
        "county_site",
        "platform",
        "probe",
        "wikipedia_article",
        "wikipedia_site",
      ].sort(),
    );
  });
});
