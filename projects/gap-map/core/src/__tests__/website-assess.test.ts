import { describe, it, expect } from "vitest";
import {
  CANDIDATE_VERDICTS,
  ACCEPT_SCORE,
  assessHomepage,
  clientRedirectTarget,
  nameForms,
  normalizeText,
  type CheckVerdict,
  type FetchedPage,
  type GovernmentIdentity,
} from "../website-assess.js";
import { acceptOnSource } from "../website-verify.js";

const sycamore: GovernmentIdentity = {
  name: "CITY OF SYCAMORE",
  gov_type: "municipal",
  state: "IL",
};

function page(body: string | null, over: Partial<FetchedPage> = {}): FetchedPage {
  return {
    status: body === null ? null : 200,
    finalUrl: "https://www.cityofsycamore.com/",
    contentType: "text/html; charset=utf-8",
    body,
    ...over,
  };
}

const NAV = `<nav><a>Agendas &amp; Minutes</a><a>City Council</a><a>Mayor</a><a>City Clerk</a>
  <a>Departments</a><a>Zoning</a></nav>`;
const official = (title: string, text = "") =>
  `<html><head><title>${title}</title></head><body>${NAV}<p>${text}</p></body></html>`;

describe("verdict vocabulary (completeness)", () => {
  // One fixture per outcome a check can produce; the other verdicts are job states.
  const fixtures: Record<CheckVerdict, () => CheckVerdict> = {
    accepted: () =>
      assessHomepage(sycamore, page(official("Sycamore, IL | Official Website"))).verdict,
    rejected: () => assessHomepage(sycamore, page("<title>Buy this domain</title>")).verdict,
    unreachable: () => assessHomepage(sycamore, page(null, { networkError: "dns" })).verdict,
    inconclusive: () => assessHomepage(sycamore, page("<p>Forbidden</p>", { status: 403 })).verdict,
  };
  it("every check outcome is reachable and is a known verdict", () => {
    for (const [want, run] of Object.entries(fixtures)) expect(run()).toBe(want);
    const outcomes = Object.keys(fixtures);
    expect([...outcomes, "pending", "checking"].sort()).toEqual([...CANDIDATE_VERDICTS].sort());
  });
});

describe("nameForms", () => {
  it("drops a repeated type word (CITY OF MT JULIET CITY is Mount Juliet)", () => {
    const gov = { name: "CITY OF MT JULIET CITY", gov_type: "municipal", state: "TN" };
    expect(nameForms(gov).names).toContain(" mt juliet ");
    const body = official("Mount Juliet, TN | Official Website");
    const a = assessHomepage(gov, page(body, { finalUrl: "https://www.mtjuliet-tn.gov/" }));
    expect(a.verdict).toBe("accepted");
  });
  it("adds the everyday form of a Spanish long name (EL PASO DE ROBLES is Paso Robles)", () => {
    const gov = { name: "CITY OF EL PASO DE ROBLES", gov_type: "municipal", state: "CA" };
    expect(nameForms(gov).names).toContain(" paso robles ");
    const body = official("Paso Robles, CA | Official Website");
    expect(assessHomepage(gov, page(body, { finalUrl: "https://www.prcity.com/" })).verdict).toBe(
      "accepted",
    );
  });
  describe("a different type after the name (TOWN OF POST OAK BEND CITY)", () => {
    const pob = { name: "TOWN OF POST OAK BEND CITY", gov_type: "municipal", state: "TX" };
    it("adds the bare name and the trailing type's phrases", () => {
      const f = nameForms(pob);
      expect(f.names).toContain(" post oak bend ");
      expect(f.phrases).toEqual(
        expect.arrayContaining([" city of post oak bend ", " post oak bend city "]),
      );
    });
    it.each(["City of Post Oak Bend", "Post Oak Bend City, TX", "Post Oak Bend, TX"])(
      "accepts a site titled %s",
      (title) => {
        const a = assessHomepage(
          pob,
          page(official(title), { finalUrl: "https://www.postoakbendcity.com/" }),
        );
        expect(a.verdict).toBe("accepted");
      },
    );
    it("does not accept another place with a shared word or a different state's name", () => {
      for (const [title, finalUrl] of [
        ["City of Post Oak", "https://www.postoak.org/"],
        ["Oak Bend Village", "https://www.oakbend.org/"],
        ["City of Bend, OR", "https://www.bendoregon.gov/"],
      ] as const) {
        const a = assessHomepage(pob, page(official(title), { finalUrl }));
        expect(a.verdict).not.toBe("accepted");
        expect(a.reasons[0]).toBe("name_not_found");
      }
    });
    it("leaves same-type names alone (CITY OF X CITY still drops the repeat only)", () => {
      const f = nameForms({ name: "CITY OF MT JULIET CITY", gov_type: "municipal", state: "TN" });
      expect(f.phrases).not.toContain(" town of mt juliet ");
    });
  });
  it("keeps a two-word Spanish name whole (LA PORTE, DE SOTO)", () => {
    const porte = nameForms({ name: "CITY OF LA PORTE", gov_type: "municipal", state: "TX" });
    expect(porte.names).toEqual([" la porte "]);
  });

  it("strips the Census prefix and folds spelling variants", () => {
    const f = nameForms({ name: "VILLAGE OF ST JOSEPH", gov_type: "municipal", state: "IL" });
    expect(f.names).toContain(" st joseph ");
    expect(f.phrases).toEqual(
      expect.arrayContaining([" village of st joseph ", " st joseph village "]),
    );
    expect(normalizeText("Village of Saint Joseph")).toContain(" village of st joseph ");
    expect(normalizeText("St. Joseph")).toBe(" st joseph ");
  });

  it("splits consolidated names into their parts", () => {
    const f = nameForms({
      name: "UNIFIED GOVERNMENT OF ATHENS-CLARKE COUNTY",
      gov_type: "county",
      state: "GA",
    });
    expect(f.names).toEqual(expect.arrayContaining([" athens ", " clarke "]));
  });

  describe("names joined by 'and' (Peapack and Gladstone NJ, 2026-12-03)", () => {
    const pg: GovernmentIdentity = {
      name: "BOROUGH OF PEAPACK AND GLADSTONE",
      gov_type: "municipal",
      state: "NJ",
    };
    const pgUrl = "https://peapackgladstone.org/";

    it("adds the form without 'and', never a single part", () => {
      const f = nameForms(pg);
      expect(f.names).toEqual(
        expect.arrayContaining([" peapack and gladstone ", " peapack gladstone "]),
      );
      // Run together, the form is matched only as a whole host label, never as a substring.
      expect(f.compacts).not.toContain("peapackgladstone");
      expect(f.joinedLabels).toEqual(["peapackgladstone"]);
      expect(f.phrases).toContain(" borough of peapack gladstone ");
      expect(f.names).not.toContain(" peapack ");
      expect(f.names).not.toContain(" gladstone ");
    });

    it("accepts the borough's site whose title and host drop 'and'", () => {
      const a = assessHomepage(pg, page(official("Peapack Gladstone - Home"), { finalUrl: pgUrl }));
      expect(a.verdict).toBe("accepted");
      expect(a.reasons).toEqual(expect.arrayContaining(["title_name", "host_name"]));
    });

    it("matches the 'and'-less form only as whole words or a whole host label", () => {
      // "towncountry" runs inside "downtowncountryclub": not Town and Country MO.
      const tc = { name: "CITY OF TOWN AND COUNTRY", gov_type: "municipal", state: "MO" };
      expect(nameForms(tc).compacts).not.toContain("towncountry");
      for (const [title, finalUrl] of [
        ["Downtown Country Club", "https://downtowncountryclub.com/"],
        ["Uptown Country Store", "https://uptowncountrystore.com/"],
      ] as const) {
        const a = assessHomepage(tc, page(official(title), { finalUrl }));
        expect(a.verdict).not.toBe("accepted");
        expect(a.reasons[0]).toBe("name_not_found");
      }
      // The whole label, bare or typed, is the name.
      for (const finalUrl of ["https://towncountry.org/", "https://cityoftowncountry.org/"]) {
        const a = assessHomepage(tc, page(official("Home"), { finalUrl }));
        expect(a.reasons).toContain("host_name");
      }
    });

    it.each(["Peapack-Gladstone, NJ", "Borough of Peapack &amp; Gladstone"])(
      "accepts the title %s",
      (title) => {
        const a = assessHomepage(pg, page(official(title), { finalUrl: pgUrl }));
        expect(a.verdict).toBe("accepted");
      },
    );

    it("does not take a government that shares one part of the name", () => {
      // Gladstone OR's site is not Peapack and Gladstone's ...
      const other = assessHomepage(
        pg,
        page(official("City of Gladstone"), { finalUrl: "https://www.ci.gladstone.or.us/" }),
      );
      expect(other.verdict).not.toBe("accepted");
      expect(other.reasons[0]).toBe("name_not_found");
      const peapackOnly = assessHomepage(
        pg,
        page(official("Peapack Reformed Church"), { finalUrl: "https://peapackchurch.org/" }),
      );
      expect(peapackOnly.verdict).not.toBe("accepted");
      // The 'and'-less form is added only to the joined name's own forms: Gladstone MO keeps
      // its one name. (Gladstone MO accepting a "Borough of Peapack and Gladstone" page is
      // older behaviour, unchanged here.)
      const gladstoneMo = { name: "CITY OF GLADSTONE", gov_type: "municipal", state: "MO" };
      expect(nameForms(gladstoneMo).names).toEqual([" gladstone "]);
    });

    it("leaves a name without a joining 'and' alone", () => {
      const f = nameForms({ name: "TOWN OF ANDOVER", gov_type: "municipal", state: "MA" });
      expect(f.names).toEqual([" andover "]);
      // 'and' at the edge of a name is not a join.
      const g = nameForms({ name: "TOWNSHIP OF AND", gov_type: "township", state: "OH" });
      expect(g.names).toEqual([" and "]);
    });
  });

  it("marks names that identify nothing on their own as generic", () => {
    expect(nameForms({ name: "TOWNSHIP OF LAKE", gov_type: "township", state: "OH" }).generic).toBe(
      true,
    );
    expect(nameForms({ name: "COUNTY OF IOWA", gov_type: "county", state: "IA" }).generic).toBe(
      true,
    );
    expect(nameForms(sycamore).generic).toBe(false);
  });
});

describe("assessHomepage — accepts", () => {
  it("an official homepage with the name in the title", () => {
    const a = assessHomepage(sycamore, page(official("Sycamore, IL | Official Website")));
    expect(a.verdict).toBe("accepted");
    expect(a.score).toBeGreaterThanOrEqual(ACCEPT_SCORE);
    // "Name, ST | Official Website" reads like "City of Sycamore".
    expect(a.reasons).toEqual(expect.arrayContaining(["title_phrase", "host_name", "civic_words"]));
  });

  it("a page titled 'Home' when the host and text name the government", () => {
    const a = assessHomepage(
      { name: "TOWNSHIP OF DEERFIELD", gov_type: "township", state: "MI" },
      page(official("Home Page", "Welcome to Deerfield Township, Michigan"), {
        finalUrl: "https://www.deerfieldtownship.net/",
      }),
    );
    expect(a.verdict).toBe("accepted");
  });

  it("a town site hosted on Google Sites (not a search engine)", () => {
    const a = assessHomepage(
      sycamore,
      page(official("City of Sycamore"), {
        finalUrl: "https://sites.google.com/view/cityofsycamore/home",
      }),
    );
    expect(a.verdict).toBe("accepted");
  });

  it.each([
    [
      "CITY OF BOSCOBEL",
      "WI",
      "Welcome to Boscobel Wisconsin – City Government and Economic Development",
      "https://boscobelwisconsin.com/",
    ],
    [
      "CITY OF FRUITVALE",
      "TX",
      "City of Fruitvale Texas | Economic Development",
      "https://www.cityoffruitvaletx.org/",
    ],
    [
      "TOWNSHIP OF NEPTUNE",
      "NJ",
      "Neptune Township | Where Community, Business &amp; Tourism Prosper",
      "https://www.neptunetownship.org/",
    ],
  ])(
    "a government page that mentions economic development (%s)",
    (name, state, title, finalUrl) => {
      const a = assessHomepage(
        { name, gov_type: name.startsWith("TOWNSHIP") ? "township" : "municipal", state },
        page(official(title), { finalUrl }),
      );
      expect(a.verdict).toBe("accepted");
    },
  );

  it("does not mistake CSS class names for spam", () => {
    const body = official("Village of Green Oaks").replace(
      "</head>",
      "<style>.menu__logo-slot{} .logo-slot img{} .slot a{} .slot b{} .slot c{}</style></head>",
    );
    const a = assessHomepage(
      { name: "VILLAGE OF GREEN OAKS", gov_type: "municipal", state: "IL" },
      page(body, { finalUrl: "https://www.greenoaks.org/" }),
    );
    expect(a.verdict).toBe("accepted");
  });
});

describe("assessHomepage — rejects", () => {
  it.each([
    ["a parked domain", "<title>Directnic Parking</title>", "parked_domain"],
    ["a GoDaddy lander", `<script>window.location.href="/lander"</script>`, "parked_domain"],
    ["a default server page", "<title>Welcome to nginx!</title>", "placeholder_page"],
    [
      "a hosting account's new-domain page",
      "<title>U.S.NEXT New Domain</title><p>This domain has just been registered.</p>",
      "placeholder_page",
    ],
    [
      "a hijacked domain selling bets",
      "<title>GrandPashaBet</title><p>casino bonus</p>",
      "spam_content",
    ],
    [
      "a resold domain in another script",
      "<title>収納術でお部屋をスッキリ！</title>",
      "foreign_language_site",
    ],
  ])("%s", (_label, body, reason) => {
    const a = assessHomepage(sycamore, page(body));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe(reason);
  });

  it.each([
    ["https://www.google.com/search?q=Sycamore", "search_engine"],
    ["https://google.co.uk/sorry/index", "search_engine"],
    ["https://www.bing.com/search?q=Sycamore", "search_engine"],
    ["https://expireddomains.com/domain/cityofsycamore.com", "parked_domain"],
  ])("a landing on %s", (finalUrl, reason) => {
    const a = assessHomepage(sycamore, page(official("City of Sycamore"), { finalUrl }));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe(reason);
  });

  it("an egress proxy's error is no answer, not a site blocking bots", () => {
    const a = assessHomepage(
      sycamore,
      page(
        "upstream connect error or disconnect/reset before headers. retried and the latest reset reason: connection timeout",
        { status: 503, contentType: "text/plain" },
      ),
    );
    expect(a).toMatchObject({ verdict: "unreachable", reasons: ["network:proxy_error"] });
  });

  it.each([
    ["https://en.wikipedia.org/wiki/Sycamore,_Illinois", "reference_site"],
    ["https://web.archive.org/web/20030715234729/http://www.cityofsycamore.com/", "reference_site"],
    ["http://nebraska.hometownlocator.com/ne/boone/primrose.cfm", "reference_site"],
    ["https://portal.arkansas.gov/counties/drew/", "state_portal_entry"],
  ])("a reference site or state portal entry (%s)", (finalUrl, reason) => {
    const a = assessHomepage(sycamore, page(official("Sycamore, IL"), { finalUrl }));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe(reason);
  });

  it("does not reject a state portal page that is not a county entry, or a look-alike host", () => {
    for (const finalUrl of [
      "https://portal.arkansas.gov/",
      "https://www.notwikipedia.org/",
      "https://cityofsycamore.archive.org.example.com/",
    ])
      expect(
        assessHomepage(sycamore, page(official("City of Sycamore"), { finalUrl })).reasons[0],
      ).not.toMatch(/reference_site|state_portal_entry/);
  });

  it("a social media page", () => {
    const a = assessHomepage(
      sycamore,
      page(official("City of Sycamore"), { finalUrl: "https://www.facebook.com/cityofsycamore" }),
    );
    expect(a.reasons[0]).toBe("social_media");
  });

  it.each([
    [
      "COUNTY OF ROOKS",
      "county",
      "KS",
      "Rooks County Economic Development",
      "https://www.rookscounty.net/",
    ],
    [
      "COUNTY OF LEWIS",
      "county",
      "WV",
      "Lewis County Economic Development Authority",
      "https://lceda.org/",
    ],
    [
      "COUNTY OF O'BRIEN",
      "county",
      "IA",
      "O&#039;Brien County EDC",
      "https://www.obriencounty.com/",
    ],
    [
      "CITY OF BRODHEAD",
      "municipal",
      "KY",
      "Brodhead - Rockcastle County Industrial Development Authority",
      "https://rockcastlecountyky.com/broadhead",
    ],
    [
      "COUNTY OF ROCKCASTLE",
      "county",
      "KY",
      "Mt. Vernon – Rockcastle County Tourism – Kentucky's Music Capital",
      "https://www.rockcastletourism.com",
    ],
    [
      "CITY OF LOHRVILLE",
      "municipal",
      "IA",
      "Calhoun County Economic Development",
      "https://www.calhouncountyiowa.com/communities/lohrville/",
    ],
  ])(
    "an economic development organisation's site (%s)",
    (name, gov_type, state, title, finalUrl) => {
      const a = assessHomepage({ name, gov_type, state }, page(official(title), { finalUrl }));
      expect(a.verdict).not.toBe("accepted");
      expect(a.reasons).toContain("non_government_title");
    },
  );

  // standard-search v2 (run 2a, Humboldt IL): a village's only site, titled for its utility on
  // the village's own typed domain, carrying the village's code and meetings.
  it.each([
    ["Village of Humboldt Utilities", true],
    ["Humboldt Water & Utilities", true],
    ["Humboldt Electric Department", true],
    ["Humboldt Public Library", false],
    ["Humboldt Utilities and Library", false],
  ])("a utility title on the village's own domain: %s (utility only: %s)", (title, own) => {
    const body = `<html><head><title>${title}</title></head><body><p>Pay your bill.</p><p>Village Code and ordinances. Board meeting agendas and minutes.</p><p>Humboldt, Illinois</p></body></html>`;
    const gov = { name: "TOWN OF HUMBOLDT", gov_type: "municipal", state: "IL" };
    const onOwn = assessHomepage(gov, page(body, { finalUrl: "https://villageofhumboldt.com/" }));
    expect(onOwn.reasons.includes("non_government_title")).toBe(!own);
    // Elsewhere (not the village's typed domain) a utility title is still another organisation's.
    const elsewhere = assessHomepage(gov, page(body, { finalUrl: "https://humboldtwater.com/" }));
    expect(elsewhere.reasons).toContain("non_government_title");
  });

  it("a chamber of commerce site", () => {
    const a = assessHomepage(
      { name: "CITY OF PELHAM", gov_type: "municipal", state: "GA" },
      page(official("Pelham Chamber of Commerce"), { finalUrl: "https://www.pelhamchamber.org/" }),
    );
    expect(a.verdict).toBe("rejected");
    expect(a.reasons).toContain("chamber_site");
  });

  it("a site that never names the government", () => {
    const a = assessHomepage(
      sycamore,
      page("<title>News, Politics, Sports - AOL.com</title><p>Headlines</p>", {
        finalUrl: "https://www.aol.com/",
      }),
    );
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe("name_not_found");
  });

  it("a generic name alone is not evidence", () => {
    const a = assessHomepage(
      { name: "TOWNSHIP OF LAKE", gov_type: "township", state: "OH" },
      page("<title>Lake Fishing Reports</title><p>Best lake trips</p>", {
        finalUrl: "https://lakefishing.example.com/",
      }),
    );
    expect(a.verdict).not.toBe("accepted");
  });
});

describe("assessHomepage — live false positives (2026-10-08) stay unaccepted", () => {
  const gov = (name: string, gov_type: string, state: string) => ({ name, gov_type, state });
  it.each([
    [
      "a consulting firm sharing the name",
      gov("CITY OF WEST MONROE", "municipal", "LA"),
      "<title>Global business and technology consulting firm | West Monroe</title><p>West Monroe helps clients</p>",
      "https://www.westmonroe.com/",
      "inconclusive",
    ],
    [
      "a blog sharing the name",
      gov("COUNTY OF MACON-BIBB", "county", "GA"),
      "<title>Blog di Luca Macon</title><p>Macon</p>",
      "https://cityofmacon.net/",
      "inconclusive",
    ],
    [
      "the county site listed for a city",
      gov("CITY OF GALLIPOLIS", "municipal", "OH"),
      `<title>Welcome to Gallia County, Ohio</title>${NAV}<p>City of Gallipolis is the county seat</p>`,
      "https://galliacountyoh.gov/",
      "inconclusive",
    ],
    [
      "the city site listed for the township of the same name",
      gov("TOWNSHIP OF WEST HOPE", "township", "ND"),
      `<title>Home | City of Westhope</title>${NAV}`,
      "https://www.westhopend.com/",
      "inconclusive",
    ],
    [
      "the town library",
      gov("TOWN OF LYME", "township", "NH"),
      `<title>Converse Free Library</title>${NAV}<p>Town of Lyme residents</p>`,
      "http://lymenhlibrary.org/",
      "inconclusive",
    ],
    [
      "a parking redirect",
      gov("VILLAGE OF SHEFFIELD", "municipal", "IL"),
      "<title>sheffieldillinois.us</title>",
      "http://ww547.sheffieldillinois.us/?tkn=19vnMT3S",
      "rejected",
    ],
    [
      "a title that is only the domain",
      gov("TOWNSHIP OF BELGRADE", "township", "MN"),
      "<title>Belgradetownship.com</title><p>Belgrade</p>",
      "http://www.belgradetownship.com/",
      "inconclusive",
    ],
  ])("%s", (_label, g, body, finalUrl, want) => {
    expect(assessHomepage(g, page(body, { finalUrl })).verdict).toBe(want);
  });

  it("still accepts a short form of the government's own name", () => {
    const a = assessHomepage(
      gov("CITY OF CARMEL BY THE SEA", "municipal", "CA"),
      page(`<title>City of Carmel</title>${NAV}<p>City of Carmel-by-the-Sea</p>`, {
        finalUrl: "https://ci.carmel.ca.us/",
      }),
    );
    expect(a.verdict).toBe("accepted");
  });
});

describe("assessHomepage — live false negatives (2026-10-10)", () => {
  const fairfield: GovernmentIdentity = {
    name: "CITY OF FAIRFIELD",
    gov_type: "municipal",
    state: "OH",
  };
  it("accepts 'Name, ST | Official Website' even for a common name", () => {
    const a = assessHomepage(fairfield, page(official("Fairfield, OH | Official Website")));
    expect(a.verdict).toBe("accepted");
    expect(a.reasons[0]).toBe("title_phrase");
  });
  it("still treats a common name without its state as no evidence", () => {
    expect(assessHomepage(fairfield, page(official("Fairfield | Home"))).verdict).not.toBe(
      "accepted",
    );
  });
  it("needs the comma: a two-letter state code is also a word", () => {
    const lake: GovernmentIdentity = { name: "COUNTY OF LAKE", gov_type: "county", state: "IN" };
    expect(
      assessHomepage(lake, page(official("Lake in the Hills | Official Website"))).reasons,
    ).not.toContain("title_phrase");
  });
  it("matches a Massachusetts 'CITY OF X TOWN' by its town name", () => {
    const methuen: GovernmentIdentity = {
      name: "CITY OF METHUEN TOWN",
      gov_type: "municipal",
      state: "MA",
    };
    expect(assessHomepage(methuen, page(official("Methuen, MA | Official Website"))).verdict).toBe(
      "accepted",
    );
  });
  it("does not call a town's own landmark spam (one word repeated)", () => {
    const lwb: GovernmentIdentity = {
      name: "CITY OF LAKE WORTH BEACH",
      gov_type: "municipal",
      state: "FL",
    };
    const casino =
      "The Casino at Lake Worth Beach. Casino hours. Casino events. Casino rentals. Casino parking.";
    expect(
      assessHomepage(
        lwb,
        page(official("Home | Lake Worth Beach", `City of Lake Worth Beach. ${casino}`)),
      ).verdict,
    ).toBe("accepted");
  });
  it("still rejects injected spam that mixes words", () => {
    const spam = "slot gacor togel casino betting casino judi poker";
    expect(assessHomepage(sycamore, page(official("Sycamore, IL", spam))).reasons).toContain(
      "spam_content",
    );
  });
});

describe("assessHomepage — a common name typed in the hostname (2026-10-10)", () => {
  const monroe: GovernmentIdentity = {
    name: "CHARTER TOWNSHIP OF MONROE",
    gov_type: "township",
    state: "MI",
  };
  const at = (host: string) => ({ finalUrl: `http://${host}/` });
  it("counts 'monroechartertownship.org' as the name", () => {
    const a = assessHomepage(
      monroe,
      page(official("Home | Monroe"), at("monroechartertownship.org")),
    );
    expect(a.reasons).toContain("host_name");
  });
  it("counts the name plus the state code as the whole hostname ('clintontn.net')", () => {
    const clinton: GovernmentIdentity = {
      name: "CITY OF CLINTON",
      gov_type: "municipal",
      state: "TN",
    };
    expect(
      assessHomepage(clinton, page(official("Home"), at("www.clintontn.net"))).reasons,
    ).toContain("host_name");
    expect(
      assessHomepage(clinton, page(official("Home"), at("clintontnplumbing.com"))).reasons,
    ).not.toContain("host_name");
  });
  it("does not count a bare common name in the hostname", () => {
    const a = assessHomepage(monroe, page(official("Home | Monroe"), at("monroeautos.com")));
    expect(a.reasons).not.toContain("host_name");
  });
});

describe("assessHomepage — unreachable and inconclusive", () => {
  it("a network failure is unreachable with its kind", () => {
    const a = assessHomepage(sycamore, page(null, { networkError: "dns" }));
    expect(a).toMatchObject({ verdict: "unreachable", reasons: ["network:dns"] });
  });

  it("an HTTP error or the host's error page is unreachable", () => {
    expect(assessHomepage(sycamore, page("<title>x</title>", { status: 404 })).reasons).toEqual([
      "http_404",
    ]);
    expect(assessHomepage(sycamore, page("<title>404 File Not Found</title>")).reasons).toEqual([
      "soft_error_page",
    ]);
  });

  it("a WAF block or challenge is inconclusive, not a rejection", () => {
    expect(assessHomepage(sycamore, page("denied", { status: 403 })).reasons).toEqual([
      "blocked:http_403",
    ]);
    expect(
      assessHomepage(sycamore, page("<title>Just a moment...</title><p>checking</p>")).reasons,
    ).toEqual(["blocked:challenge_page"]);
    const firewall =
      "<title>Error</title>This page can't be displayed. Contact support for additional information.<br/>The incident ID is: N/A.";
    expect(assessHomepage(sycamore, page(firewall)).reasons).toEqual(["blocked:challenge_page"]);
  });

  it("a form's captcha on a real homepage is no wall (Weebly recaptchaUrl, a reCAPTCHA key)", () => {
    // Weebly hosts most small township sites (jaytownship.com, yorktwp.com, villageofsidney.com:
    // 15-19 KB) and every page carries this config line; CivicLive sites a RecaptchaSiteKey.
    const pad = "<p>Welcome to the City of Sycamore. Board meeting notices and minutes.</p>".repeat(
      150,
    );
    const weebly = official(
      "Sycamore, IL | Official Website",
      `<script type="text/javascript"> _W.recaptchaUrl = "https://www.google.com/recaptcha/api.js"; </script>${pad}`,
    );
    expect(weebly.length).toBeGreaterThan(10_000);
    expect(weebly.length).toBeLessThan(20_000);
    expect(assessHomepage(sycamore, page(weebly)).verdict).toBe("accepted");
    const civicLive = official(
      "Sycamore, IL | Official Website",
      `<script>var cfg = {"RecaptchaSiteKey":"6LeCLkUUAAAA"};</script>${pad}`,
    );
    expect(assessHomepage(sycamore, page(civicLive)).verdict).toBe("accepted");
  });

  it("a 10-20 KB captcha page that is not plainly the site stays a wall, never worse", () => {
    const css = `<style>${".w{max-width:600px}".repeat(600)}</style>`;
    // AWS WAF's captcha on a 405: not unreachable (that would withdraw the website).
    const waf = `<title>Human Verification</title>${css}<script src="https://x.captcha.awswaf.com/captcha.js"></script>`;
    expect(waf.length).toBeGreaterThan(10_000);
    expect(waf.length).toBeLessThan(20_000);
    expect(assessHomepage(sycamore, page(waf, { status: 405 })).reasons).toEqual([
      "blocked:challenge_page",
    ]);
    // A splash on a .gov: keeps its blocked: reason, so a CISA registration still accepts it.
    const splash = `<title>Captcha</title>${css}<p>Please complete the captcha to continue</p>`;
    const onGov = { finalUrl: "https://www.syc-il.gov/" };
    expect(assessHomepage(sycamore, page(splash, onGov))).toMatchObject({
      verdict: "inconclusive",
      reasons: ["blocked:challenge_page"],
    });
    expect(
      acceptOnSource("cisa_dotgov", assessHomepage(sycamore, page(splash, onGov))),
    ).toMatchObject({ verdict: "accepted" });
    // A script shell with a reCAPTCHA tag and no identity: a wall as before, not name_not_found.
    const shell = `<title>Home</title><script>${"var a=1;".repeat(1500)}</script><script src="https://www.google.com/recaptcha/api.js"></script>`;
    expect(
      assessHomepage(sycamore, page(shell, { finalUrl: "https://example-town.org/" })).reasons,
    ).toEqual(["blocked:challenge_page"]);
  });

  it("a bare wall phrase on a real homepage is no wall (Turnstile widget, cookie notice)", () => {
    // crestonwa.gov (11 KB, 2026-11-28): a contact form's Cloudflare Turnstile script.
    const pad = "<p>Welcome to the City of Sycamore. Board meeting notices and minutes.</p>".repeat(
      150,
    );
    const pages = [
      `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`,
      `<p>Members: access denied? Reset your password.</p>`,
      `<noscript>Please enable cookies to use the bill-pay portal.</noscript>`,
      `<p>Just a moment... loading the calendar.</p>`,
      `<footer>DDoS protection by our hosting provider.</footer>`,
    ].map((snippet) => official("Sycamore, IL | Official Website", `${snippet}${pad}`));
    for (const home of pages) {
      expect(home.length).toBeGreaterThan(10_000);
      expect(home.length).toBeLessThan(20_000);
      expect(assessHomepage(sycamore, page(home)).verdict).toBe("accepted");
    }
  });

  it("real Cloudflare, Akamai, Imperva, Sucuri and F5 walls stay walls", () => {
    const css = `<style>${".w{max-width:600px}".repeat(600)}</style>`;
    const walls = [
      // Akamai: a few hundred bytes, but some answer 200.
      `<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1>You don't have permission to access "http://www.cityofsycamore.com/" on this server.<p>Reference #18.6e2b3b17</p></body></html>`,
      // Cloudflare managed challenge served with 200, and padded past 10 KB.
      `<title>Just a moment...</title><script src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>${css}`,
      `<title>Just a moment...</title><p>Please enable cookies.</p>`,
      // Cloudflare block, 10-20 KB.
      `<title>Attention Required! | Cloudflare</title>${css}<p>Please enable cookies.</p>`,
      `<title>Request Rejected</title>${css}<p>The requested URL was rejected. Please consult with your administrator.</p>`,
      `<html><script src="/_Incapsula_Resource?SWJIYLWA=5074a744"></script>${css}</html>`,
      `<title>Sucuri WebSite Firewall - Access Denied</title>${css}`,
    ];
    // 10-20 KB Cloudflare and Akamai pages served with 200 that name the government's own host.
    for (const host of ["www.cityofsycamore.com", "sycamoreil.gov"]) {
      walls.push(
        `<title>Just a moment...</title>${css}<p>${host} needs to review the security of your connection before proceeding.</p><script src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x.js"></script>`,
        `<title>Access Denied</title>${css}<h1>Access Denied</h1><p>You don't have permission to access "http://${host}/" on this server.</p>`,
      );
    }
    for (const wall of walls) {
      expect(wall.length).toBeLessThan(20_000);
      expect(assessHomepage(sycamore, page(wall))).toMatchObject({
        verdict: "inconclusive",
        reasons: ["blocked:challenge_page"],
      });
    }
  });

  it("a 10-20 KB page with only a bare wall phrase that is not plainly the site stays a wall", () => {
    const css = `<style>${".w{max-width:600px}".repeat(600)}</style>`;
    const gate = `<title>Please wait</title>${css}<p>Access denied. Please enable cookies and reload.</p>`;
    expect(gate.length).toBeGreaterThan(10_000);
    expect(
      assessHomepage(sycamore, page(gate, { finalUrl: "https://example-town.org/" })),
    ).toMatchObject({ verdict: "inconclusive", reasons: ["blocked:challenge_page"] });
  });

  it("a real homepage that mentions verifying your browser is no wall", () => {
    const home = official(
      "Sycamore, IL | Official Website",
      "Having trouble? Try verifying your browser is up to date.",
    );
    expect(assessHomepage(sycamore, page(home)).verdict).toBe("accepted");
  });

  it("a page too small to be a site that asks for a captcha is still a wall", () => {
    expect(
      assessHomepage(
        sycamore,
        page(`<title>Sycamore, IL | Official Website</title><p>Please complete the captcha.</p>`),
      ).reasons,
    ).toEqual(["blocked:challenge_page"]);
    // A proof-of-work gate (laurelpark.org, HTTP 511) is ~10 KB of inline CSS and script with
    // "captcha" only in its code: not plainly the site, so it stays the wall it always was.
    const gate = `<title>Verifying…</title><style>${".pow-wrap{max-width:600px}".repeat(400)}</style>
      <p>Verifying your browser before you continue…</p><script>p.captcha_token=t;</script>`;
    expect(gate.length).toBeGreaterThan(10_000);
    expect(assessHomepage(sycamore, page(gate, { status: 511 })).reasons).toEqual([
      "blocked:challenge_page",
    ]);
    // SiteGround's challenge, whatever its size.
    expect(
      assessHomepage(
        sycamore,
        page(`<title>x</title><script src="/.well-known/sgcaptcha/?r=%2F"></script>`),
      ).reasons,
    ).toEqual(["blocked:challenge_page"]);
  });

  it("a small homepage that only loads Google's reCAPTCHA script is the site; one not its own is no worse", () => {
    const loader = `<script src="https://www.google.com/recaptcha/api.js" async defer></script>`;
    const small = official("Sycamore, IL | Official Website", loader);
    expect(small.length).toBeLessThan(10_000);
    expect(assessHomepage(sycamore, page(small)).verdict).toBe("accepted");
    const widget = official(
      "Sycamore, IL | Official Website",
      `${loader}<div class="g-recaptcha"></div>`,
    );
    expect(assessHomepage(sycamore, page(widget)).reasons).toEqual(["blocked:challenge_page"]);
    const shell = `<title>Home</title>${loader}`;
    expect(
      assessHomepage(sycamore, page(shell, { finalUrl: "https://example-town.org/" })).reasons,
    ).toEqual(["blocked:challenge_page"]);
  });

  it("Cloudflare's page for a host that no longer resolves is unreachable, not a challenge", () => {
    const dead = (title: string, status: number) =>
      assessHomepage(
        sycamore,
        page(
          `<title>${title}</title><div id="cf-wrapper"><p>Please enable cookies.</p><div id="cf-error-details"></div></div>`,
          { status },
        ),
      );
    expect(dead("DNS resolution error | www.ci.brule.ne.us | Cloudflare", 409)).toMatchObject({
      verdict: "unreachable",
      reasons: ["dead_host:cloudflare_dns"],
    });
    expect(dead("Origin DNS error | harlem-mt.gov | Cloudflare", 530).reasons).toEqual([
      "dead_host:cloudflare_dns",
    ]);
    // A site's own page that happens to mention DNS is judged as usual.
    expect(
      assessHomepage(sycamore, page("<title>DNS resolution error help | Sycamore IL</title>"))
        .reasons,
    ).not.toContain("dead_host:cloudflare_dns");
  });

  it("an empty shell page is inconclusive", () => {
    expect(
      assessHomepage(sycamore, page("<html><body>Live1 Server</body></html>")).reasons,
    ).toEqual(["empty_page"]);
  });
});

describe("clientRedirectTarget", () => {
  it("reads a meta refresh and a script redirect", () => {
    expect(
      clientRedirectTarget(
        `<meta http-equiv="refresh" content="0; url=/home/">`,
        "https://x.gov/index.html",
      ),
    ).toBe("https://x.gov/home/");
    expect(
      clientRedirectTarget(`<script>window.location = "https://y.gov/"</script>`, "https://x.gov/"),
    ).toBe("https://y.gov/");
  });

  it("ignores full pages and non-http targets", () => {
    expect(
      clientRedirectTarget(
        `<script>location.href="/a"</script>${" ".repeat(9000)}`,
        "https://x.gov/",
      ),
    ).toBeNull();
    expect(
      clientRedirectTarget(`<script>location.href="javascript:void(0)"</script>`, "https://x.gov/"),
    ).toBeNull();
  });
});

// Parked and taken-over websites found accepted in the 2026-11-27 audit (lane A): the page a
// lapsed or never-configured domain serves must never pass verification, and a listing or the
// .gov registry must not vouch for it either (acceptOnSource never overrides a rejection).
describe("assessHomepage — parked and taken-over sites", () => {
  const blog = (title: string, posts: string) =>
    `<html><head><title>${title}</title></head><body><nav><a>Home</a><a>Our Blog</a>` +
    `<a>Privacy Policy</a></nav>${posts}</body></html>`;

  it.each([
    [
      "a GoDaddy lander behind window.onload (114 bytes)",
      `<!DOCTYPE html><html><head><script>window.onload=function(){window.location.href="/lander"}</script></head></html>`,
      "parked_domain",
    ],
    [
      "a Hostinger parked domain",
      "<title>Parked Domain name on Hostinger DNS system</title><p>This domain is parked.</p>",
      "parked_domain",
    ],
    [
      "a site builder with no site connected, even behind a 403",
      "<title>Error: Active domain connection for this domain not found</title>",
      "parked_domain",
    ],
    [
      "an SEO link farm on a township domain",
      official("How to Build a Strong Brand Online | Sycamore", "seo reseller melbourne"),
      "content_farm",
    ],
    [
      "a news site asking for guest posts",
      official("Local News | Sycamore IL", "Write For Us"),
      "content_farm",
    ],
    [
      "a gambling sponsor's links on a resold domain",
      official("Sycamore Softball", "Soft2Bet sponsors our league."),
      "content_farm",
    ],
    [
      "a site that says it is unofficial",
      official("Discover Sycamore, Illinois | Unofficial Website"),
      "unofficial_site",
    ],
    [
      "an independent history pointing to the official site",
      official(
        "Sycamore History",
        "An independent history. The official site is cityofsycamore.org",
      ),
      "unofficial_site",
    ],
  ])("rejects %s", (_label, body, reason) => {
    const a = assessHomepage(sycamore, page(body, { status: 200 }));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe(reason);
  });

  // Found accepted in the 2026-11-28 audit of the low-yield pool (lane A).
  it.each([
    [
      "a Bluehost welcome page (ci.dearborn-heights.mi.us)",
      `<html><head><title>Welcome ci.sycamore.il.us - BlueHost.com</title></head><body>
        Affordable, Reliable Web Hosting Solutions. Web Hosting - courtesy of www.bluehost.com
        </body></html>`,
      "placeholder_page",
    ],
    [
      "a .us community registrar's page (seneca.ny.us)",
      official(
        "Community page for Sycamore",
        "The City of Sycamore. This is the community Internet domain for Sycamore IL.",
      ),
      "placeholder_page",
    ],
    [
      "a rehab SEO site on a lapsed county domain (warrencountygov.com)",
      official(
        "City of Sycamore Gov - Substance Abuse Treatment Services",
        "What is the Cost of Detox?",
      ),
      "content_farm",
    ],
    [
      "a business directory for a same-named place (adamscounty.com)",
      official("Sycamore Local Business Directory, Government, Public Schools, Parks"),
      "content_farm",
    ],
    [
      "a short page saying the site moved (eminencekentucky.com)",
      `<html><head><title>Sycamore Illinois</title></head><body><p>We are now hosted on a new
        server. Visit us @ <a href="https://sycamoreil.gov/">CITY OF SYCAMORE</a>. City Hall
        hours: Monday 7:30 AM</p></body></html>`,
      "moved_notice",
    ],
  ])("rejects %s", (_label, body, reason) => {
    const a = assessHomepage(sycamore, page(body, { status: 200 }));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe(reason);
  });

  it("keeps a .gov homepage whose title mentions its business directory (mentonealabama.gov)", () => {
    const body = official("Sycamore, Illinois - a community hub, including a business directory");
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://sycamoreil.gov/" }));
    expect(a.verdict).toBe("accepted");
  });

  it("rejects a county chamber of commerce but keeps a joint city and chamber site", () => {
    const county: GovernmentIdentity = {
      name: "COUNTY OF FLEMING",
      gov_type: "county",
      state: "KY",
    };
    const chamber = assessHomepage(
      county,
      page(official("Home - Fleming County Chamber of Commerce"), {
        finalUrl: "https://flemingkychamber.com/",
      }),
    );
    expect(chamber.verdict).toBe("rejected");
    expect(chamber.reasons).toContain("chamber_site");
    const joint = assessHomepage(
      sycamore,
      page(
        official(
          "Welcome to the official site for the City of Sycamore and the Sycamore Area Chamber of Commerce",
        ),
      ),
    );
    expect(joint.verdict).toBe("accepted");
  });

  it("keeps a full homepage that announces its new website or links a treatment program", () => {
    const body = official(
      "City of Sycamore, IL | Official Website",
      "Welcome to our new website! Our site has moved to a new platform. " +
        "Addiction Treatment Services: call the county health department. " +
        "x".repeat(4000),
    );
    expect(assessHomepage(sycamore, page(body)).verdict).toBe("accepted");
  });

  it("rejects a parked page the registry or a listing vouches for", () => {
    const parked = assessHomepage(
      sycamore,
      page("<title>Error: Active domain connection for this domain not found</title>", {
        status: 403,
      }),
    );
    expect(acceptOnSource("cisa_dotgov", parked).verdict).toBe("rejected");
    expect(acceptOnSource("directory", parked).verdict).toBe("rejected");
  });

  it("rejects a travel blog that kept the town's name (cityofsaccity.org)", () => {
    const body = blog(
      "The Main Tourist Attractions Of City of Sycamore | City of Sycamore",
      "<p>Sycamore, Illinois is known for its farm ground. Posted on March 12. Read More. " +
        "Things to do in Sycamore. Recent Posts. Categories. Archives.</p>",
    );
    const a = assessHomepage(sycamore, page(body));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe("content_site");
  });

  it("keeps a real city homepage that also has a blog", () => {
    const body = official(
      "City of Sycamore, IL | Official Website",
      "Posted on March 12. Read More. Things to do. Recent Posts. Categories. Archives.",
    );
    expect(assessHomepage(sycamore, page(body)).verdict).toBe("accepted");
  });

  it("keeps a 1-2 MB WordPress homepage whose inline CSS runs past the text bound (juneau.org)", () => {
    // juneau.org, cityofmentor.com, fortpayne.org (2026-11-28): ~400k of inline CSS whose class
    // names read as blog marks, with the navigation after it.
    const css = ".categories{color:red}.recent-posts{margin:0}.read-more{padding:1px}\n".repeat(
      6000,
    );
    const body =
      `<html><head><title>City of Sycamore</title><style>${css}</style></head>` +
      `<body>${NAV}<p>Read More. Recent Posts. Categories.</p></body></html>`;
    expect(body.length).toBeGreaterThan(300_000);
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://www.cityofsycamore.org/" }));
    expect(a.reasons).not.toContain("content_site");
    expect(a.verdict).toBe("accepted");
  });

  it("reads the navigation after a long inline script (waynetwp.org shape)", () => {
    const js = "var cfg = {a: 1, b: [2, 3]};\n".repeat(14000);
    const body =
      `<html><head><title>City of Sycamore</title><script>${js}</script></head>` +
      `<body>${NAV}</body></html>`;
    expect(body.length).toBeGreaterThan(300_000);
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://www.cityofsycamore.org/" }));
    expect(a.verdict).toBe("accepted");
    expect(a.reasons).toContain("civic_words");
  });

  it("keeps a town news list that repeats one blog mark (townofcameron.us)", () => {
    const body =
      "<html><head><title>Town of Sycamore, IL</title></head><body>" +
      "<p>Highway Superintendent. Town Historian. Building Code. Town Laws.</p>" +
      "<p>Read More</p><p>Read More</p><p>Read More</p><p>Read More</p><p>Read More</p></body></html>";
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://www.townofsycamore.us/" }));
    expect(a.reasons).not.toContain("content_site");
  });

  it("keeps a .gov homepage that links resources 'not affiliated with the City' (tangentor.gov)", () => {
    const body = official(
      "City of Sycamore",
      "Health and Safety Resources that are not affiliated with the City of Sycamore. Learn More",
    );
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://www.sycamoreil.gov/" }));
    expect(a.verdict).toBe("accepted");
  });

  it("reads no CSS as text when a truncated body ends inside a <style> block", () => {
    const body = `<html><head><title>City of Sycamore</title></head><body>${NAV}<style>.categories{}.categories{}.categories{}.categories{}.recent-posts{}`;
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://www.cityofsycamore.org/" }));
    expect(a.reasons).not.toContain("content_site");
  });

  it("keeps a .gov homepage whose menu loads by script (no civic words in the HTML)", () => {
    const body = blog("City of Sycamore", "<p>Read More. Recent Posts. Categories. Archives.</p>");
    const a = assessHomepage(sycamore, page(body, { finalUrl: "https://sycamoreil.gov/" }));
    expect(a.reasons[0]).not.toBe("content_site");
  });

  it("keeps a county attorney's office but not a law firm using the county's name", () => {
    const firm = assessHomepage(sycamore, page(official("Home - CITY OF SYCAMORE LAWYERS")));
    expect(firm.verdict).toBe("inconclusive");
    expect(firm.reasons[0]).toBe("non_government_title");
    const office = assessHomepage(sycamore, page(official("City of Sycamore | City Attorney")));
    expect(office.verdict).toBe("accepted");
  });
});

describe("reject rules: county-host contact cards, suspended hosting, aggregators", () => {
  const dover: GovernmentIdentity = {
    name: "DOVER TOWNSHIP",
    gov_type: "township",
    state: "OH",
  };
  const card = (body: string, url = "https://www.fultoncountyoh.com/townships/") =>
    page(`<html><head><title>Townships</title></head><body>${body}</body></html>`, {
      finalUrl: url,
    });

  it("rejects a county-host officer list that never names the government", () => {
    const a = assessHomepage(
      dover,
      card(
        "<p>Trustee Jane Roe 419-555-0101. Clerk John Poe. Treasurer Ann Lee. Trustee Bo Fox.</p>",
      ),
    );
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe("county_host_contact_page");
  });
  it("rejects a county-host contact path with a phone", () => {
    const a = assessHomepage(
      dover,
      card("<p>Call 419-555-0101 or write us.</p>", "https://www.fultoncountyoh.com/contact"),
    );
    expect(a.reasons[0]).toBe("county_host_contact_page");
  });
  it("leaves a named county-host officer list to the business rule (2026-12-19)", () => {
    // PR #14's rule needs a page that never names the government; a named roster with nothing of
    // the township's business is caught by countyNoBusinessCard instead.
    const roster = assessHomepage(
      dover,
      card("<p>Dover Township trustees 419-555-0101. Clerk. Treasurer. Trustee.</p>"),
    );
    expect(roster.reasons).toEqual(
      expect.arrayContaining(["county_host_contact_page", "no_government_business"]),
    );
    const business = assessHomepage(
      dover,
      card("<p>Dover Township trustees 419-555-0101. Agendas and minutes of each meeting.</p>"),
    );
    expect(business.reasons).not.toContain("county_host_contact_page");
  });
  it("never applies to a county or to a non-county host", () => {
    const body = "<p>Trustee A 419-555-0101. Clerk B. Treasurer C.</p>";
    const county = { name: "FULTON COUNTY", gov_type: "county", state: "OH" };
    expect(assessHomepage(county, card(body)).reasons).not.toContain("county_host_contact_page");
    const other = card(body, "https://www.example-hosting.com/townships/");
    expect(assessHomepage(dover, other).reasons).not.toContain("county_host_contact_page");
  });
  it("rejects suspended-hosting pages", () => {
    for (const html of [
      "<title>Suspended Page</title><p>x</p>",
      "<title>Site</title><h1>This website has been suspended</h1>",
      "<title>Site</title><p>Bandwidth Limit Exceeded</p>",
    ]) {
      const a = assessHomepage(sycamore, page(html));
      expect(a.verdict).toBe("rejected");
      expect(a.reasons).toContain("placeholder_page");
    }
  });
  it("keeps a live homepage whose body mentions a suspended site or a bandwidth error", () => {
    const a = assessHomepage(
      sycamore,
      page(
        official(
          "Sycamore, IL | Official Website",
          "The yard waste site has been suspended until spring. " +
            "Agendas and minutes are posted for every public meeting of the council. ".repeat(12) +
            "<script>var e='Bandwidth Limit Exceeded'</script>",
        ),
      ),
    );
    expect(a.verdict).toBe("accepted");
  });
  it("rejects a short page headed as suspended", () => {
    const a = assessHomepage(sycamore, page("<title>Hi</title><h1>Website Suspended</h1>"));
    expect(a.reasons).toContain("placeholder_page");
  });
  it("a county-host page whose URL names the township, or a two-office list, needs business", () => {
    // Not PR #14's unnamed card (the URL names it; two offices are not a list), but with no
    // business of the township's it is the county's card all the same (2026-12-19).
    const body = "<p>Trustee A 419-555-0101. Clerk B. Treasurer C.</p>";
    const slug = card(body, "https://www.fultoncountyoh.com/township/dover/");
    expect(assessHomepage(dover, slug).reasons).toContain("no_government_business");
    const two = card("<p>Clerk B 419-555-0101. Treasurer C.</p>");
    expect(assessHomepage(dover, two).reasons).toContain("no_government_business");
    const withForms = card(
      "<p>Trustee A 419-555-0101. Clerk B. Zoning forms.</p>",
      "https://www.fultoncountyoh.com/township/dover/",
    );
    expect(assessHomepage(dover, withForms).reasons).not.toContain("county_host_contact_page");
  });
  it("counts an emailed office list and the co.<name>.<st>.us host form", () => {
    const a = assessHomepage(
      dover,
      card(
        "<p>Trustees, Clerk, Treasurer: office" + "@" + "example.org</p>",
        "https://co.mason.wa.us/townships/",
      ),
    );
    expect(a.reasons[0]).toBe("county_host_contact_page");
  });
  it("leaves lookalike aggregator hosts alone", () => {
    const a = assessHomepage(
      sycamore,
      page(official("Sycamore, IL | Official Website"), {
        finalUrl: "https://www.cityofxusa.com/",
      }),
    );
    expect(a.reasons).not.toContain("aggregator_site");
  });
  it("rejects aggregator hosts, even one that names the government", () => {
    for (const host of ["www.gacities.com", "www.city-data.com"]) {
      const a = assessHomepage(
        sycamore,
        page(official("City of Sycamore, IL | Official Website"), {
          finalUrl: `https://${host}/city/sycamore`,
        }),
      );
      expect(a.verdict).toBe("rejected");
      expect(a.reasons[0]).toBe("aggregator_site");
    }
  });
});

describe("rejects from the 2026-12-15 hand check (county pages that are not the township's site)", () => {
  const eden: GovernmentIdentity = { name: "TOWNSHIP OF EDEN", gov_type: "township", state: "IL" };
  const douglas: GovernmentIdentity = {
    name: "COUNTY OF DOUGLAS",
    gov_type: "county",
    state: "MO",
  };
  const siblings = [
    "Adams",
    "Allen",
    "Brookfield",
    "Bruce",
    "Dayton",
    "Deer Park",
    "Eagle",
    "Earl",
  ].map((n) => `${n} Township`);
  const rosterPage = (own: string, url: string, names: readonly string[] = siblings, pad = 0) =>
    page(
      `<html><head><title>${own} | Example County</title></head><body>
       <h1>${own}</h1><p>Supervisor 815-555-0101. Clerk 815-555-0102. Trustee 815-555-0103.</p>
       <ul>${names.map((n) => `<li>${n}</li>`).join("")}</ul><p>${"Agenda and minutes. ".repeat(pad)}</p>
       </body></html>`,
      { finalUrl: url },
    );

  it("rejects an association-of-counties host, whoever it describes", () => {
    for (const host of ["www.mocounties.com", "txcounties.org", "www.wicounties.org"]) {
      const a = assessHomepage(
        douglas,
        page(official("Douglas County — Missouri Association of Counties"), {
          finalUrl: `https://${host}/douglas-county`,
        }),
      );
      expect(a.verdict).toBe("rejected");
      expect(a.reasons[0]).toBe("aggregator_site");
    }
  });
  it("leaves a county's own site on its association's subdomain alone", () => {
    const a = assessHomepage(
      { name: "COUNTY OF ALFALFA", gov_type: "county", state: "OK" },
      page(official("Alfalfa County, Oklahoma | Official Website"), {
        finalUrl: "https://alfalfa.okcounties.org/",
      }),
    );
    expect(a.reasons).not.toContain("aggregator_site");
  });
  it("leaves a county's own host that merely contains the word alone", () => {
    const a = assessHomepage(
      { name: "COUNTY OF DOUGLAS", gov_type: "county", state: "NV" },
      page(official("Douglas County, Nevada | Official Website"), {
        finalUrl: "https://www.douglascountynv.gov/",
      }),
    );
    expect(a.reasons).not.toContain("aggregator_site");
  });

  it("rejects a short county-host page that lists the county's other townships", () => {
    const a = assessHomepage(
      eden,
      rosterPage("Eden Township", "https://www.examplecountyil.gov/315/Eden-Township"),
    );
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe("county_host_roster_page");
  });
  it("keeps a county-host township page with its own content, or fewer siblings", () => {
    const long = rosterPage(
      "Eden Township",
      "https://www.examplecountyil.gov/315/Eden-Township",
      siblings,
      200,
    );
    expect(assessHomepage(eden, long).reasons).not.toContain("county_host_roster_page");
    const few = rosterPage(
      "Eden Township",
      "https://www.examplecountyil.gov/315/Eden-Township",
      siblings.slice(0, 3),
    );
    expect(assessHomepage(eden, few).reasons).not.toContain("county_host_roster_page");
  });
  it("counts five townships in a list, and not ordinary link text", () => {
    const five = rosterPage(
      "Eden Township",
      "https://www.examplecountyil.gov/eden",
      siblings.slice(0, 5),
    );
    expect(assessHomepage(eden, five).reasons[0]).toBe("county_host_roster_page");
    const prose = page(
      `<html><head><title>Eden Township | Example County</title></head><body><p>Supervisor 815-555-0101.
       Welcome To The Township. Contact Our Township. About The Township. Visit Our Township.
       Annual Township meeting. Elected Township officials.</p></body></html>`,
      { finalUrl: "https://www.examplecountyil.gov/eden" },
    );
    expect(assessHomepage(eden, prose).reasons).not.toContain("county_host_roster_page");
  });
  it("applies to townships only", () => {
    const town = { name: "CITY OF EDEN", gov_type: "municipal", state: "IL" };
    const a = assessHomepage(
      town,
      rosterPage("City of Eden", "https://www.examplecountyil.gov/eden"),
    );
    expect(a.reasons).not.toContain("county_host_roster_page");
  });
  it("never applies off a county host or to a county", () => {
    const off = rosterPage("Eden Township", "https://www.example-hosting.com/townships/eden");
    expect(assessHomepage(eden, off).reasons).not.toContain("county_host_roster_page");
    const county = rosterPage("Douglas County", "https://www.examplecountyil.gov/");
    expect(assessHomepage(douglas, county).reasons).not.toContain("county_host_roster_page");
  });
});

describe("rejects from the 2026-12-18 hand check", () => {
  const westfield: GovernmentIdentity = {
    name: "VILLAGE OF WESTFIELD",
    gov_type: "municipal",
    state: "IL",
  };
  // The shape of the failing page: the county's own chrome, a history paragraph, the village's
  // office address and phone, nothing of the village's business.
  const countyCommunityPage = (extra = "") =>
    page(
      `<html><head><title>The Official Website of Example County, IL - Westfield</title></head>
       <body><nav><a>Community</a><a>Economic Development</a><a>Recreation</a>
       <a>Elected Offices</a><a>Departments</a></nav>
       <h1>Westfield</h1><h2>History</h2>
       <p>A post office was established at Westfield in 1840. The village was incorporated in
       1875. It was the site of a college, from which the village received much of its
       prosperity.</p>
       <p>Westfield Illinois Village Offices 415 N Washington St Westfield, IL 62474
       Phone (217) 555-0111</p><p>Westfield Homecoming Festival Facebook Page</p>${extra}
       <footer><p>The Mission of Example County Government is to be accountable to its citizens in
       providing high quality government services.</p>
       <p>Example County, IL 501 Archer Ave. 217-555-0100</p></footer></body></html>`,
      { finalUrl: "https://www.examplecountyil.org/westfield" },
    );

  it("rejects a county-host page with history and an address but none of the village's business", () => {
    const a = assessHomepage(westfield, countyCommunityPage());
    expect(a.verdict).toBe("rejected");
    expect(a.reasons[0]).toBe("county_host_contact_page");
    expect(a.reasons).toContain("no_government_business");
  });
  it("keeps the same county-host page when it carries the village's own business", () => {
    for (const extra of [
      "<p><a>Village Agendas</a> <a>Village Minutes</a></p>",
      "<p>Village ordinances and the annual budget.</p>",
      "<p>Building permits: apply at the village office.</p>",
    ]) {
      const a = assessHomepage(westfield, countyCommunityPage(extra));
      expect(a.reasons, extra).not.toContain("county_host_contact_page");
    }
  });
  it("leaves a long county-host page, a page with no contact, and non-county hosts alone", () => {
    const long = assessHomepage(
      westfield,
      countyCommunityPage(`<p>${"Westfield history and its people. ".repeat(120)}</p>`),
    );
    expect(long.reasons).not.toContain("county_host_contact_page");
    const own = assessHomepage(
      westfield,
      page(countyCommunityPage().body, { finalUrl: "https://www.westfieldil.org/" }),
    );
    expect(own.reasons).not.toContain("county_host_contact_page");
    const noContact = page(
      `<html><head><title>Westfield</title></head><body><p>Westfield history.</p></body></html>`,
      { finalUrl: "https://www.examplecountyil.org/westfield" },
    );
    expect(assessHomepage(westfield, noContact).reasons).not.toContain("county_host_contact_page");
  });
  it("rejects a named township page with only its board, officers, meeting time or taxes", () => {
    const harmony: GovernmentIdentity = {
      name: "TOWNSHIP OF HARMONY",
      gov_type: "township",
      state: "PA",
    };
    for (const line of [
      "The Board of Supervisors meet the second Monday.",
      "Zoning officer and tax collector.",
      "Township trustees: A, B, C.",
      "Council: A, B. Clerk: C.",
      "Elections are held at the township building.",
    ]) {
      const a = assessHomepage(
        harmony,
        page(
          `<html><head><title>Harmony Township | Beaver County, PA</title></head><body>
           <p>Official page of Harmony Township. ${line} Phone 724-555-5040.</p></body></html>`,
          { finalUrl: "https://www.beavercountypa.gov/harmony-township" },
        ),
      );
      expect(a.reasons, line).toContain("no_government_business");
    }
  });
  it("keeps a named township page that carries its business or documents", () => {
    const harmony: GovernmentIdentity = {
      name: "TOWNSHIP OF HARMONY",
      gov_type: "township",
      state: "PA",
    };
    for (const line of [
      "Board of Supervisors agendas and minutes.",
      "Zoning permits: apply at the township building.",
      "Public notices and hearings.",
      "2026 budget adopted.",
      `Supervisors: A, B. <a href="/files/harmony-2025-audit.PDF">2025</a>`,
    ]) {
      const a = assessHomepage(
        harmony,
        page(
          `<html><head><title>Harmony Township | Beaver County, PA</title></head><body>
           <p>Official page of Harmony Township. ${line} Phone 724-555-5040.</p></body></html>`,
          { finalUrl: "https://www.beavercountypa.gov/harmony-township" },
        ),
      );
      expect(a.reasons, line).not.toContain("county_host_contact_page");
    }
  });
  it("never applies to the county itself", () => {
    const county = { name: "EXAMPLE COUNTY", gov_type: "county", state: "IL" };
    expect(assessHomepage(county, countyCommunityPage()).reasons).not.toContain(
      "county_host_contact_page",
    );
  });

  const emelle: GovernmentIdentity = { name: "TOWN OF EMELLE", gov_type: "municipal", state: "AL" };
  const generated = (generator: string | null, footer: string) =>
    page(
      `<!DOCTYPE html><html><head><title>Emelle, AL | Official Website</title>
       ${generator === null ? "" : `<meta name="generator" content="${generator}"/>`}</head>
       <body><nav><a>Agendas &amp; Minutes</a><a>Town Council</a><a>Mayor</a><a>Town Clerk</a>
       <a>Ordinances &amp; Resolutions</a><a>Budget &amp; Finance</a></nav>
       <p>Official website of the Town of Emelle, Alabama.</p>
       <footer><p>${footer}</p></footer></body></html>`,
      { finalUrl: "https://emelle.org/" },
    );

  it("holds a site-builder page that claims a government web vendor for research", () => {
    for (const g of ["v0.app", "v0.dev", "Lovable", "bolt.new"]) {
      const a = assessHomepage(
        emelle,
        generated(g, 'Government Websites by <a href="https://www.civicplus.com/">CivicPlus®</a>'),
      );
      expect(a.verdict, g).toBe("inconclusive");
      expect(a.reasons[0], g).toBe("generated_lookalike");
      expect(a.reasons, g).toContain(`generator:${g.toLowerCase()}`);
      expect(a.reasons, g).toContain("claims_vendor:civicplus");
    }
  });
  it("reads the generator whatever the attribute order", () => {
    const body = generated(null, "Government Websites by CivicPlus®").body!.replace(
      "</head>",
      '<meta content="v0.app" name="generator"></head>',
    );
    const a = assessHomepage(emelle, page(body, { finalUrl: "https://emelle.org/" }));
    expect(a.reasons[0]).toBe("generated_lookalike");
  });
  it("is never rescued by a listing or research", () => {
    const a = assessHomepage(emelle, generated("v0.app", "Government Websites by CivicPlus®"));
    for (const source of ["directory", "ai", "manual"])
      expect(acceptOnSource(source, a).verdict, source).toBe("inconclusive");
  });
  it("keeps a builder site with no vendor claim, and a vendor's site with no builder", () => {
    // A town may build its own site; only the false vendor claim makes it a look-alike.
    const own = assessHomepage(emelle, generated("v0.app", "© Town of Emelle"));
    expect(own.verdict).toBe("accepted");
    const vendor = assessHomepage(emelle, generated(null, "Government Websites by CivicPlus®"));
    expect(vendor.verdict).toBe("accepted");
    for (const g of ["WordPress 6.4", "Wix.com Website Builder", "Squarespace"]) {
      const a = assessHomepage(emelle, generated(g, "Government Websites by CivicPlus®"));
      expect(a.verdict, g).toBe("accepted");
    }
  });
});
