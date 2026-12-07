// A state directory's listing no longer vouches for a page with no government evidence that
// reads as a festival, tourism or community site, or carries no municipal-service word
// (2026-11-28 audit: 13 of 30 such acceptances were junk, every real one had a service word).
import { describe, it, expect } from "vitest";
import {
  assessHomepage,
  carriesAds,
  civicLinkFor,
  LINKED_CIVIC,
  LINKED_SERVICE_MIN,
  linkedCivicService,
  LISTING_TEXT_MIN,
  NO_CIVIC_SERVICE,
  PLACE_ORG_TITLE,
  type FetchedPage,
  type GovernmentIdentity,
} from "../website-assess.js";
import { acceptOnSource, followCivicLink, robotsRulesFor } from "../website-verify.js";

const tignall: GovernmentIdentity = { name: "TOWN OF TIGNALL", gov_type: "municipal", state: "GA" };

function page(title: string, text: string, finalUrl = "https://tignallgeorgia.com/"): FetchedPage {
  return {
    status: 200,
    finalUrl,
    contentType: "text/html",
    body: `<html><head><title>${title}</title></head><body>${text}</body></html>`,
  };
}

/** Enough community text to be judged: history, events, nearby lakes; no service word. */
const COMMUNITY = (
  "Tignall is a small Georgia community with deep roots. Our history goes back to the railroad. " +
  "Events this season include the spring fair and the fall parade. Nearby you will find lakes, " +
  "trails and fishing. "
).repeat(6);

const judge = (source: string, p: FetchedPage) =>
  acceptOnSource(source, assessHomepage(tignall, p));

describe("listing doubt", () => {
  it("the fixture community text is long enough to be judged", () => {
    expect(COMMUNITY.length).toBeGreaterThan(LISTING_TEXT_MIN);
  });

  it("a festival, tourism or reference title is not vouched for by a listing", () => {
    for (const title of [
      "Tignall Pumpkin Festival | Tignall, GA",
      "Home | Visit Tignall",
      "Tignall, GA - Geographic Facts & Maps - MapSof.net",
      "Tignall Georgia - Coming Soon",
    ]) {
      const a = judge("directory", page(title, "Welcome to Tignall, Georgia."));
      expect(a.verdict, title).toBe("inconclusive");
      expect(a.reasons, title).toContain(PLACE_ORG_TITLE);
    }
  });

  it("a long page with no municipal-service word is not vouched for by a listing", () => {
    const a = judge("directory", page("Home - Tignall, Georgia", COMMUNITY));
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons).toEqual(expect.arrayContaining(["no_government_evidence", NO_CIVIC_SERVICE]));
  });

  it("research keeps its own rule (its source was checked when proposed)", () => {
    expect(judge("ai", page("Home - Tignall, Georgia", COMMUNITY)).verdict).toBe("accepted");
  });

  it("a listed page with one service word is still accepted (a small town's own site)", () => {
    for (const word of ["Pay Your Water Bill", "Court Fines", "Village Board", "Utilities"]) {
      const a = judge("directory", page("Home - Tignall, Georgia", `${COMMUNITY} ${word}`));
      expect(a.verdict, word).toBe("accepted");
      expect(a.reasons[0], word).toBe("directory_listed");
    }
  });

  it("a thin page (script-rendered builder) is not judged on service words", () => {
    const a = judge("directory", page("Home - Tignall, Georgia", "Welcome to Tignall, Georgia."));
    expect(a.verdict).toBe("accepted");
    expect(a.reasons).not.toContain(NO_CIVIC_SERVICE);
  });

  it("a county's page devoted to the town is not judged on service words", () => {
    const a = judge(
      "directory",
      page("Tignall - Wilkes County Georgia", COMMUNITY, "https://wilkescountyga.example/tignall/"),
    );
    expect(a.reasons).not.toContain(NO_CIVIC_SERVICE);
  });

  it("a page with government evidence never carries a listing doubt", () => {
    const a = assessHomepage(
      tignall,
      page("Town of Tignall, Georgia", `${COMMUNITY} council minutes agenda clerk`),
    );
    expect(a.verdict).toBe("accepted");
    expect(a.reasons).not.toContain(NO_CIVIC_SERVICE);
    expect(a.reasons).not.toContain(PLACE_ORG_TITLE);
  });
});

// 2026-11-28 batch 1: two real sites went inconclusive because their civic content is one
// click deep. The verifier follows one same-site Government / Residents link before it lets the
// doubt stand (followCivicLink); a community site that defers to the village's own site stays.
const arrowRock: GovernmentIdentity = {
  name: "TOWN OF ARROW ROCK",
  gov_type: "municipal",
  state: "MO",
};
const clayCenter: GovernmentIdentity = {
  name: "CITY OF CLAY CENTER",
  gov_type: "municipal",
  state: "NE",
};
const amesville: GovernmentIdentity = {
  name: "VILLAGE OF AMESVILLE",
  gov_type: "municipal",
  state: "OH",
};

const STORY = (
  "Step back in time in this Missouri river town. Walk the boardwalks, see the tavern, the " +
  "theatre and the museums, plan a visit and stay the night in our lodging and campground. "
).repeat(8);
const ARROW_HOME = `<html><head><title>The Village of Arrow Rock | At home with history</title></head>
<body><nav><a href="https://arrowrock.org/about-the-village-scene/">The Village Scene</a>
<a href="https://arrowrock.org/events/">Events</a>
<a href="https://arrowrock.org/residents/">Residents</a>
<a href="https://friendsofarrowrock.org/">Friends of Arrow Rock</a></nav>
<p>Arrow Rock, Missouri. ${STORY}</p></body></html>`;
const ARROW_RESIDENTS = `<html><head><title>Residents | The Village of Arrow Rock</title></head><body>
<p>Residents in Arrow Rock can benefit from a variety of City Services. Information about our Town
Board of Trustees and its members. The Arrow Rock Town Board meets 1st Monday of month.
Town Clerk: 660-837-3608. Chairman of the Town Board (Mayor). Board of Trustees.
CITY SERVICES: a list of Arrow Rock services, fees and ordinances. New water rates.</p>
<a href="https://friendsofarrowrock.org/">Friends of Arrow Rock</a>
<a href="https://www.fws.gov/">Fish and Wildlife</a></body></html>`;
const CLAY_HOME = `<html><head><title>Clay Center, Nebraska</title></head><body>
<nav><a href="/live-here/education">Education</a><a href="/live-here/government">Government</a>
<a href="/play-here">Play Here</a></nav><p>Clay Center, Nebraska. ${STORY}</p>
<a href="mailto:name.removed@clay-center.net">Government</a></body></html>`;
const CLAY_GOVERNMENT = `<html><head><title>Government | Live Here | Clay Center, Nebraska</title></head><body>
<p>Clay Center has a Mayor-Council form of government. The four member City Council meets on the
3rd Tuesday of each month. City Council Members: Mayor, President. City Council Minutes.
City Office.</p><a href="http://visitnebraska.com/">Visit Nebraska</a></body></html>`;
const AMES_HOME = `<html><head><title>amesvilleohio.org - Home</title></head><body>
<nav><a href="/history.html">History</a><a href="/tourism.html">Tourism</a>
<a href="/government.html">Government</a></nav><p>Amesville, Ohio. ${STORY}</p></body></html>`;
const AMES_GOVERNMENT = `<html><head><title>Government - amesvilleohio.org</title></head><body>
<p>Amesville is governed by a Village Council (6 members). The Village elects a Mayor. Council
meetings are the second Wednesday. More information can be found at
<a href="http://www.amesvilleohiogov.weebly.com">www.amesvilleohiogov.weebly.com</a>.
Sewer: Lee Van Dyke. Water Billing. Property tax slideshow.</p>
<a href="http://www.amesville.ohiocheckbook.com">Checkbook</a></body></html>`;

const fetched = (finalUrl: string, body: string): FetchedPage => ({
  status: 200,
  finalUrl,
  contentType: "text/html",
  body,
});

/** A fetch stand-in serving `pages` by URL (robots.txt 404 unless given); records each URL. */
function siteFetch(pages: Record<string, string | number>) {
  const urls: string[] = [];
  const fn = ((input: string) => {
    urls.push(input);
    const p = pages[input];
    if (p === undefined || typeof p === "number")
      return Promise.resolve(
        new Response("not found", { status: typeof p === "number" ? p : 404 }),
      );
    return Promise.resolve(
      Object.defineProperty(new Response(p, { status: 200 }), "url", { value: input }),
    );
  }) as unknown as typeof fetch;
  return { fn, urls };
}

async function followAndJudge(
  gov: GovernmentIdentity,
  home: FetchedPage,
  pages: Record<string, string | number>,
) {
  const { fn, urls } = siteFetch(pages);
  const a = assessHomepage(gov, home);
  const { assessment } = await followCivicLink(fn, gov, home, a);
  return {
    before: acceptOnSource("directory", a),
    after: acceptOnSource("directory", assessment),
    urls,
  };
}

describe("civicLinkFor", () => {
  it("picks the first same-site government section link", () => {
    expect(civicLinkFor(ARROW_HOME, "https://arrowrock.org/")).toBe(
      "https://arrowrock.org/residents/",
    );
    expect(civicLinkFor(CLAY_HOME, "https://claycenterne.com/")).toBe(
      "https://claycenterne.com/live-here/government",
    );
  });

  it("accepts the usual names and ignores other links", () => {
    for (const text of [
      "Government",
      "City Hall",
      "Town Hall",
      "Village Council",
      "Departments",
      "Our Government",
      "City Gov.",
      "City",
      "City of Grand Rivers",
      "City Information",
      "City Office",
      "Town Govt",
    ]) {
      const html = `<a href="/x">${text}</a>`;
      expect(civicLinkFor(html, "https://a.example/"), text).toBe("https://a.example/x");
    }
    for (const text of [
      "Government Grants Blog",
      "Visit",
      "History",
      "Council Bluffs hotels",
      "City Tours",
      "Town Square Shops",
    ]) {
      expect(civicLinkFor(`<a href="/x">${text}</a>`, "https://a.example/"), text).toBeNull();
    }
  });

  it("never follows off-site, mailto, javascript or self links", () => {
    for (const href of [
      "https://other.example/gov",
      "mailto:clerk@a.example",
      "javascript:void(0)",
      "https://a.example/#top",
      "/",
    ]) {
      expect(
        civicLinkFor(`<a href="${href}">Government</a>`, "https://a.example/"),
        href,
      ).toBeNull();
    }
    expect(
      civicLinkFor(`<a href="https://www.a.example/gov">Government</a>`, "https://a.example/"),
    ).toBe("https://www.a.example/gov");
  });

  it("returns null on a page without links", () => {
    expect(civicLinkFor("", "https://a.example/")).toBeNull();
    expect(civicLinkFor("<p>Government</p>", "https://a.example/")).toBeNull();
  });
});

describe("linkedCivicService", () => {
  it("clears a Residents or Government page with the clerk, the board and the services", () => {
    expect(
      linkedCivicService(arrowRock, ARROW_RESIDENTS, "https://arrowrock.org/residents/").cleared,
    ).toBe(true);
    expect(
      linkedCivicService(
        clayCenter,
        CLAY_GOVERNMENT,
        "https://claycenterne.com/live-here/government",
      ).cleared,
    ).toBe(true);
  });

  it("does not clear a page that hands readers to the government's own site elsewhere", () => {
    expect(
      linkedCivicService(
        amesville,
        AMES_GOVERNMENT,
        "https://www.amesvilleohio.org/government.html",
      ),
    ).toEqual({
      cleared: false,
      reason: "defers_to:amesvilleohiogov.weebly.com",
    });
  });

  it("does not clear a tourism blurb with one or two service words", () => {
    const blurb =
      "<p>City Hall is on Main Street; the mayor welcomes visitors to the festival.</p>";
    expect(linkedCivicService(arrowRock, blurb, "https://arrowrock.org/government/")).toEqual({
      cleared: false,
      reason: "linked_no_service",
    });
    expect(LINKED_SERVICE_MIN).toBe(3);
  });
});

describe("linkedCivicService (review cases)", () => {
  const marion: GovernmentIdentity = { name: "CITY OF MARION", gov_type: "municipal", state: "IA" };
  const SECTION =
    "<p>City Council meets monthly. City Clerk. Mayor. Utilities and permits. Council minutes.</p>";

  it("a link to the county or the state is no rival site", () => {
    const html = `${SECTION}<a href="https://marioncountyiowa.gov/">Marion County</a><a href="https://gov.marion.example/x">Portal</a>`;
    expect(linkedCivicService(marion, html, "https://marion.example/government").cleared).toBe(
      true,
    );
  });

  it("plurals count once; 'staff' and a bare 'minutes' do not count", () => {
    for (const blurb of [
      "<p>City Hall is five minutes from the museum; our friendly staff welcome you to the festival.</p>",
      "<p>Election day parade! The elections office is at City Hall.</p>",
    ]) {
      expect(
        linkedCivicService(arrowRock, blurb, "https://arrowrock.org/government/"),
        blurb,
      ).toEqual({
        cleared: false,
        reason: "linked_no_service",
      });
    }
  });
});

describe("followCivicLink (directory listing doubt)", () => {
  it("accepts arrowrock.org: 'history' in the title, the clerk and trustees under Residents", async () => {
    const r = await followAndJudge(arrowRock, fetched("https://arrowrock.org/", ARROW_HOME), {
      "https://arrowrock.org/residents/": ARROW_RESIDENTS,
    });
    expect(r.before.verdict).toBe("inconclusive");
    expect(r.before.reasons).toContain(PLACE_ORG_TITLE);
    expect(r.after.verdict).toBe("accepted");
    expect(r.after.reasons[0]).toBe("directory_listed");
    expect(r.after.reasons).toContain(`${LINKED_CIVIC}/residents/`);
    expect(r.after.reasons).not.toContain(PLACE_ORG_TITLE);
    expect(r.urls).toEqual([
      "https://arrowrock.org/robots.txt",
      "https://arrowrock.org/residents/",
    ]);
  });

  it("accepts claycenterne.com: the homepage only says 'Government' in the menu", async () => {
    const r = await followAndJudge(clayCenter, fetched("https://claycenterne.com/", CLAY_HOME), {
      "https://claycenterne.com/live-here/government": CLAY_GOVERNMENT,
    });
    expect(r.before.reasons).toContain(NO_CIVIC_SERVICE);
    expect(r.after.verdict).toBe("accepted");
    expect(r.after.reasons).toContain(`${LINKED_CIVIC}/live-here/government`);
  });

  it("keeps amesvilleohio.org out: its Government page defers to the village's own site", async () => {
    const r = await followAndJudge(
      amesville,
      fetched("https://www.amesvilleohio.org/", AMES_HOME),
      {
        "https://www.amesvilleohio.org/government.html": AMES_GOVERNMENT,
      },
    );
    expect(r.after.verdict).toBe("inconclusive");
    expect(r.after.reasons).toEqual(
      expect.arrayContaining([NO_CIVIC_SERVICE, "defers_to:amesvilleohiogov.weebly.com"]),
    );
  });

  it("honours robots.txt: a disallowed section is not fetched and the doubt stands", async () => {
    const r = await followAndJudge(arrowRock, fetched("https://arrowrock.org/", ARROW_HOME), {
      "https://arrowrock.org/robots.txt": "User-agent: *\nDisallow: /residents/\n",
      "https://arrowrock.org/residents/": ARROW_RESIDENTS,
    });
    expect(r.after.verdict).toBe("inconclusive");
    expect(r.after.reasons).toContain("linked_robots");
    expect(r.urls).not.toContain("https://arrowrock.org/residents/");
  });

  it("an unreachable robots.txt or section leaves the doubt standing", async () => {
    const robots5xx = await followAndJudge(
      arrowRock,
      fetched("https://arrowrock.org/", ARROW_HOME),
      {
        "https://arrowrock.org/robots.txt": 503,
        "https://arrowrock.org/residents/": ARROW_RESIDENTS,
      },
    );
    expect(robots5xx.after.reasons).toContain("linked_robots");
    const gone = await followAndJudge(arrowRock, fetched("https://arrowrock.org/", ARROW_HOME), {});
    expect(gone.after.verdict).toBe("inconclusive");
    expect(gone.after.reasons).toContain("linked_unreachable");
  });

  it("the batch-1 junk shapes stay caught (no civic link, or none that reads as the government's)", async () => {
    const junk: [string, string, string][] = [
      [
        "CITY OF MCNEIL",
        "AR",
        `<title>Home</title><p>McNeil Arkansas Pumpkin Festival. ${STORY}</p>`,
      ],
      [
        "CITY OF WADENA",
        "IA",
        `<title>Home | Wadena Iowa</title><p>Wadena, Iowa community. ${STORY}</p><a href="/events">Events</a>`,
      ],
      [
        "CITY OF TIPTON",
        "KS",
        `<title>Tipton Kansas</title><p>Tipton, Kansas. ${STORY}</p><a href="/tourism">Visit</a>`,
      ],
      [
        "CITY OF GARRISON",
        "MN",
        `<title>Garrison Commercial Club</title><p>Garrison, Minnesota. ${STORY}</p><a href="/members">Members</a>`,
      ],
      ["CITY OF JASPER", "FL", `<title>Coming Soon</title><p>jasper-fl.com</p>`],
    ];
    for (const [name, state, body] of junk) {
      const gov = { name, gov_type: "municipal", state };
      const host = `https://${name.slice(8).toLowerCase()}${state.toLowerCase()}.example/`;
      const r = await followAndJudge(gov, fetched(host, body), {});
      expect(r.after.verdict, name).toBe("inconclusive");
      expect(r.urls, name).toEqual([]);
    }
  });

  it("a tourism site whose Government link is a blurb stays caught", async () => {
    const home = `<title>Tignall, Georgia - Our History</title><p>Tignall, Georgia. ${STORY}</p><a href="/government">Government</a>`;
    const r = await followAndJudge(tignall, fetched("https://tignallgeorgia.com/", home), {
      "https://tignallgeorgia.com/government":
        "<p>City Hall is on Main Street. Visit our festival.</p>",
    });
    expect(r.after.verdict).toBe("inconclusive");
    expect(r.after.reasons).toEqual(expect.arrayContaining([PLACE_ORG_TITLE, "linked_no_service"]));
  });

  it("is not followed when something besides the doubt holds the listing back", async () => {
    const home = `<title>Tignall Chamber Tourism Bureau - Our History</title><p>Tignall, Georgia. ${STORY}</p><a href="/government">Government</a>`;
    const r = await followAndJudge(tignall, fetched("https://tignallgeorgia.com/", home), {
      "https://tignallgeorgia.com/government": ARROW_RESIDENTS,
    });
    expect(r.after.verdict).not.toBe("accepted");
    expect(r.urls).toEqual([]);
  });

  it("a section that redirects off the site does not count", async () => {
    const { fn } = siteFetch({});
    const off = ((u: string) =>
      u.endsWith("/robots.txt")
        ? fn(u)
        : Promise.resolve(
            Object.defineProperty(new Response(ARROW_RESIDENTS, { status: 200 }), "url", {
              value: "https://elsewhere.example/residents/",
            }),
          )) as unknown as typeof fetch;
    const home = fetched("https://arrowrock.org/", ARROW_HOME);
    const { assessment } = await followCivicLink(
      off,
      arrowRock,
      home,
      assessHomepage(arrowRock, home),
    );
    expect(assessment.reasons).toContain("linked_off_site");
    expect(acceptOnSource("directory", assessment).verdict).toBe("inconclusive");
  });

  it("a private publisher's site (ads, an Advertise link) is not cleared by its City page", async () => {
    const pawnee: GovernmentIdentity = {
      name: "CITY OF PAWNEE ROCK",
      gov_type: "municipal",
      state: "KS",
    };
    const city = `<title>Government in Pawnee Rock, KS</title><h1>Pawnee Rock city officials</h1><h3>Mayor</h3><h3>City Council</h3><p>The council meets monthly.</p><h3>City clerk and treasurer</h3><h3>Utilities</h3>`;
    for (const extra of [
      '<a href="/advertise.html">Advertise on PawneeRock.org</a>',
      '<script src="https://pagead2.googlesyndication.com/pagead/show_ads.js"></script>',
    ]) {
      const home = `<title>Pawnee Rock, KS</title><p>Pawnee Rock, Kansas. ${STORY}</p><a href="/city/city.html">City</a>${extra}`;
      const r = await followAndJudge(pawnee, fetched("https://www.pawneerock.org/", home), {
        "https://www.pawneerock.org/city/city.html": city,
      });
      expect(r.after.verdict, extra).toBe("inconclusive");
      expect(r.after.reasons, extra).toContain("linked_ads");
      expect(r.urls, extra).toEqual([]);
    }
    // The same section on a site without ads is the city's own.
    const home = `<title>Pawnee Rock, KS</title><p>Pawnee Rock, Kansas. ${STORY}</p><a href="/city/city.html">City</a>`;
    const ok = await followAndJudge(pawnee, fetched("https://www.pawneerock.org/", home), {
      "https://www.pawneerock.org/city/city.html": city,
    });
    expect(ok.after.verdict).toBe("accepted");
    // A tourism page that mentions a radio advertisement is not selling ads.
    expect(carriesAds("<p>Radio Advertisement</p>", "https://x.example/")).toBe(false);
  });

  it("does nothing without a listing doubt (no subrequest)", async () => {
    const r = await followAndJudge(
      tignall,
      fetched(
        "https://tignallgeorgia.com/",
        `<title>Town of Tignall</title><p>${COMMUNITY} council minutes clerk</p><a href="/government">Government</a>`,
      ),
      {},
    );
    expect(r.after.verdict).toBe("accepted");
    expect(r.urls).toEqual([]);
  });
});

describe("robotsRulesFor", () => {
  it("uses our own group when named, else the * group", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: CivicLedgerBot\nDisallow: /private\n";
    expect(robotsRulesFor(txt)).toEqual([{ allow: false, path: "/private" }]);
    expect(robotsRulesFor("User-agent: *\nDisallow: /a # note\nAllow: /a/b\n")).toEqual([
      { allow: false, path: "/a" },
      { allow: true, path: "/a/b" },
    ]);
    expect(robotsRulesFor("User-agent: Googlebot\nDisallow: /\n")).toEqual([]);
    // A token is matched whole: a group for "bot" is not ours.
    expect(robotsRulesFor("User-agent: bot\nDisallow: /\n")).toEqual([]);
    expect(robotsRulesFor("User-agent: CivicLedgerBot/1.0\nDisallow: /x\n")).toEqual([
      { allow: false, path: "/x" },
    ]);
  });

  it("reads grouped user-agent lines as one group", () => {
    expect(robotsRulesFor("User-agent: a\nUser-agent: *\nDisallow: /x\n")).toEqual([
      { allow: false, path: "/x" },
    ]);
  });
});
