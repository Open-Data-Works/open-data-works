// The three misses of the 2026-12-19 re-check (docs/audits/websites-recheck-2026-12-19.md), each
// as the shape of its failing page, and the pages next to them that must keep their verdicts.
import { describe, it, expect } from "vitest";
import {
  assessHomepage,
  countyNoBusinessCard,
  LISTING_DOUBTS,
  nameForms,
  OTHER_OPERATOR,
  otherOperator,
  ownContentHtml,
  VENUE_TITLE,
  type FetchedPage,
  type GovernmentIdentity,
} from "../website-assess.js";
import { acceptOnSource } from "../website-verify.js";

function page(body: string, finalUrl: string): FetchedPage {
  return { status: 200, finalUrl, contentType: "text/html", body };
}

describe("a county page with the city's roster and meeting time (Coates MN)", () => {
  const coates: GovernmentIdentity = { name: "CITY OF COATES", gov_type: "municipal", state: "MN" };
  const url = "https://examplecountymn.gov/government/public-entities/cities-townships/coates";
  // The county's menu carries business words of its own and is long: read alone it kept the page.
  const MENU =
    [
    "Residents", "Businesses", "Government", "Licenses, Permits &amp; Certificates",
    "Voting &amp; Elections", "Property Taxes &amp; Values", "Board of Commissioners",
    "Budget &amp; Financial Reports", "County Policies", "Public Notices", "Calendar",
  ] // prettier-ignore
      .map((w) => `<a href="/x">${w}</a>`)
      .join("")
      .repeat(8);
  const ROSTER = `<h1>City of Coates</h1><p>Email: coatesclerk@example.com</p>
    <p><b>Council Meetings:</b> Second Monday of the month, 6:30 p.m.<br>
    <b>Meeting Location:</b> Example Community Hall, 100 Main St.</p>
    <h2>Clerk-Treasurer</h2><p>The clerk's office<br>100 Main St<br>Exampleton, MN 55000<br>651-555-9020</p>
    <h2>City Mayor</h2><p>The mayor's office<br>651-555-2214</p>
    <h2>City Council</h2><p>Member One</p><p>Member Two</p><p>Member Three</p>
    <h2>Building Inspector</h2><p>Example Inspections<br>651-555-6626</p>`;
  const coatesPage = (content = "") =>
    page(
      `<html><head><title>City of Coates</title></head><body>
       <header><nav>${MENU}</nav></header>
       <main>${ROSTER}${content}<p>For more information, contact: Office of the County Manager
       651-555-4418</p></main>
       <footer><nav>${MENU}</nav><p>Administration Center, Hastings, MN</p></footer>
       </body></html>`,
      url,
    );

  it("the fixture's county menu alone is over the card bound (the rule must read past it)", () => {
    expect(MENU.length).toBeGreaterThan(3_000);
  });

  it("rejects it, before and after a directory listing", () => {
    const a = assessHomepage(coates, coatesPage());
    expect(a.verdict).toBe("rejected");
    expect(a.reasons.slice(0, 2)).toEqual(["county_host_contact_page", "no_government_business"]);
    expect(acceptOnSource("directory", a).verdict).toBe("rejected");
  });

  it("keeps it when the page itself carries the city's business or a document", () => {
    for (const extra of [
      `<p><a href="/coates/agendas">Council agendas</a></p>`,
      "<p>Meeting minutes are posted after approval.</p>",
      "<p>Ordinances of the City of Coates.</p>",
      `<p><a href="/sites/coates/2026-levy.pdf">2026</a></p>`,
      "<p>Building permit forms.</p>",
    ]) {
      expect(assessHomepage(coates, coatesPage(extra)).reasons, extra).not.toContain(
        "county_host_contact_page",
      );
    }
  });

  it("reads a long page by its own content too, and never the county's chrome as content", () => {
    // Long history in a marked main column was kept until Overton Township PA (2026-12-22): its
    // length is the page's own, and it still carries none of the city's business.
    const long = `<p>${"Coates history and its people. ".repeat(120)}</p>`;
    expect(assessHomepage(coates, coatesPage(long)).reasons).toContain("county_host_contact_page");
    expect(assessHomepage(coates, coatesPage(`${long}<p>Agendas</p>`)).reasons).not.toContain(
      "county_host_contact_page",
    );
    expect(ownContentHtml(coatesPage().body!)).not.toContain("Public Notices");
  });

  it("reads the whole page, without its chrome, when there is no <main>", () => {
    const html = `<nav>Agendas Minutes Notices</nav><p>Clerk 651-555-0101</p><footer>Forms</footer>`;
    expect(countyNoBusinessCard(coates, "examplecountymn.gov", html)).toBe(true);
    const own = `<nav>Agendas</nav><p>Clerk 651-555-0101. Agendas.</p>`;
    expect(countyNoBusinessCard(coates, "examplecountymn.gov", own)).toBe(false);
  });

  it("keeps the city's own sub-menu, sidebar or document center outside <main> (review)", () => {
    const h = "examplecountymn.gov";
    const card = (around: string, inMain = "") =>
      `${around}<main><h1>City of Coates</h1><p>Clerk 651-555-0101 ${inMain}</p></main>`;
    for (const [around, inMain] of [
      [`<nav class="subnav"><a href="${url}/agendas">Council Agendas</a></nav>`, ""],
      [`<aside><a href="${url}/minutes">Minutes</a></aside>`, ""],
      [`<nav><a href="/coates/ordinances">City Code</a></nav>`, ""],
      ["", `<a href="/DocumentCenter/View/1234/2026-Levy">2026</a>`],
      ["", `<a href="/files/Coates 2026 Levy.pdf">2026</a>`],
      ["", "2026 levy certified."],
      ["", "Meeting packet."],
      ["", "To pay your City of Coates utility bill online, click here."],
    ]) {
      expect(countyNoBusinessCard(coates, h, card(around!, inMain), url), around! + inMain!).toBe(
        false,
      );
    }
    // The county's own site-wide menu does not lead under the city's page.
    const county = `<nav><a href="/government/notices">Public Notices</a></nav>`;
    expect(countyNoBusinessCard(coates, h, card(county), url)).toBe(true);
  });

  it("reads chrome tags linearly: nested, unclosed and look-alike tags", () => {
    expect(ownContentHtml("<nav>a<nav>b</nav>c</nav>keep")).toBe(" keep");
    expect(ownContentHtml("keep<nav>never closed")).toBe("keep<nav>never closed");
    expect(ownContentHtml("<nav-menu>keep</nav-menu>")).toBe("<nav-menu>keep</nav-menu>");
    const big = "<nav x>".repeat(20_000) + "x".repeat(1_000_000);
    const t = Date.now();
    ownContentHtml(big);
    ownContentHtml("<main x>".repeat(20_000) + big);
    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it("leaves the city's own host and the county itself alone", () => {
    const own = page(coatesPage().body!, "https://www.coatesmn.gov/");
    expect(assessHomepage(coates, own).reasons).not.toContain("county_host_contact_page");
    const county = { name: "COUNTY OF EXAMPLE", gov_type: "county", state: "MN" };
    expect(assessHomepage(county, coatesPage()).reasons).not.toContain("county_host_contact_page");
  });
});

describe("a community association's site on the town's listed URL (Cement OK)", () => {
  const cement: GovernmentIdentity = { name: "TOWN OF CEMENT", gov_type: "municipal", state: "OK" };
  const cementPage = (contact: string, footer = "&copy; 2025 by Example Web Studio") =>
    page(
      `<html><head><title>Home | Cement Oklahoma</title></head><body>
       <nav><a>Home</a><a>Jesse James</a><a>Contact</a></nav>
       <h1>WELCOME TO CEMENT</h1><p>Jesse James Festival &amp; Car Show - Sept 6, 2025</p>
       <p>Cement Oklahoma is a small town located in the Keechi Hills of Oklahoma, with its
       historic mainstreet and small-town charm. Come and explore Cement Oklahoma.</p>
       <p>Discover our Businesses. Plan Your Visit.</p>
       <p>PO Box 100 Cement, OK 73000 ${contact} 405-555-0135</p>
       <footer>${footer}</footer></body></html>`,
      "https://www.cementoklahoma.example/",
    );

  it("a listing does not vouch for a page whose only contact is an association's", () => {
    const a = assessHomepage(cement, cementPage("CementCommunityAssociation@example.com"));
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons).toEqual(expect.arrayContaining(["no_government_evidence", OTHER_OPERATOR]));
    expect(acceptOnSource("directory", a).verdict).toBe("inconclusive");
  });

  it("reads the contact past 300 KB of builder markup (the real page is a Wix site)", () => {
    const padded = cementPage("CementCommunityAssociation@example.com");
    const body = padded.body!.replace(
      "<h1>",
      `<div class="wix">${'<span data-x="y"></span>'.repeat(20_000)}</div><h1>`,
    );
    expect(body.length).toBeGreaterThan(400_000);
    const a = assessHomepage(cement, { ...padded, body });
    expect(a.reasons).toContain(OTHER_OPERATOR);
  });

  it("nor one whose copyright line is a club's, chamber's or association's", () => {
    for (const footer of [
      "&copy; 2025 Cement Community Association. All rights reserved.",
      "Copyright 2024 by the Cement Lions Club",
      "© 2019-2025 Cement Area Chamber",
    ]) {
      const a = assessHomepage(cement, cementPage("405-555-0100", footer));
      expect(a.reasons, footer).toContain(OTHER_OPERATOR);
      expect(acceptOnSource("directory", a).verdict, footer).toBe("inconclusive");
    }
  });

  it("is a listing doubt, so the verifier's linked-civic follow may still clear it", () => {
    expect(LISTING_DOUBTS).toContain(OTHER_OPERATOR);
  });

  it("still accepts the listing when the page has the town's mailbox or a web-designer credit", () => {
    for (const [contact, footer] of [
      ["clerk@cementok.example", undefined],
      ["townofcement@example.com", undefined],
      ["CementCommunityAssociation@example.com clerk@cementok.example", undefined],
      ["405-555-0100", "&copy; 2025 by Example Web Studio"],
      ["405-555-0100", "&copy; 2025 Town of Cement and the Cement Community Association"],
    ] as const) {
      const a = assessHomepage(cement, cementPage(contact, footer));
      expect(a.reasons, contact).not.toContain(OTHER_OPERATOR);
      expect(acceptOnSource("directory", a).verdict, contact).toBe("accepted");
    }
  });

  it("does not touch a page with government evidence, or research's own rule", () => {
    const official = page(
      cementPage("CementCommunityAssociation@example.com").body!.replace(
        "Home | Cement Oklahoma",
        "Town of Cement, OK | Official Website",
      ),
      "https://www.cementoklahoma.example/",
    );
    expect(assessHomepage(cement, official).verdict).toBe("accepted");
    const a = assessHomepage(cement, cementPage("CementCommunityAssociation@example.com"));
    expect(acceptOnSource("ai", a).verdict).toBe("accepted");
  });

  it("otherOperator reads entities and needs every mailbox to be an organisation's", () => {
    expect(otherOperator("<p>&#169; 2025 Hartsburg Historical Society</p>")).toBe(true);
    expect(otherOperator("festival@example.org info@example.org")).toBe(false);
    expect(otherOperator("festival@example.org chamber@example.org")).toBe(true);
    expect(otherOperator("no contact at all")).toBe(false);
  });

  it("never reads the government's own name as an operator (review)", () => {
    const own = (name: string, gov_type = "municipal", state = "IL") =>
      nameForms({ name, gov_type, state }).names;
    expect(
      otherOperator("<footer>© 2025 Country Club Hills, Illinois</footer>", own("CITY OF COUNTRY CLUB HILLS")),
    ).toBe(false);
    expect(otherOperator("<p>townofsocietyhill@example.com</p>", own("TOWN OF SOCIETY HILL", "municipal", "SC"))).toBe(false);
    expect(otherOperator("<p>chamberlaincityhall@example.com</p>", own("CITY OF CHAMBERLAIN", "municipal", "SD"))).toBe(false);
    expect(otherOperator("<p>© Country Club, Missouri</p>", own("VILLAGE OF COUNTRY CLUB", "municipal", "MO"))).toBe(false);
    // The town's name does not hide another operator's word.
    expect(otherOperator("<p>societyhillgardenclub@example.com</p>", own("TOWN OF SOCIETY HILL", "municipal", "SC"))).toBe(true);
  }); // prettier-ignore

  it("reads only the copyright's own text, and skips content and photo credits (review)", () => {
    for (const html of [
      "<footer>© 2025 Smithville Missouri</footer><nav><a>Parks</a><a>Garden Club</a></nav>",
      "<p>Photos copyright 2024 Jim Smith.</p><nav><a>Festival</a></nav>",
      "<p>All site content copyright the Smithville Historical Society, used with permission</p>",
      "<p>Photos © Smithville Historical Society</p>",
    ]) {
      expect(otherOperator(html), html).toBe(false);
    }
    expect(otherOperator("<footer>Copyright © 2024 by the Cement Lions Club. All rights reserved.</footer>")).toBe(true);
  }); // prettier-ignore
});

describe("second review (2026-12-20)", () => {
  const own = (name: string, state = "IL", gov_type = "municipal") =>
    nameForms({ name, gov_type, state }).names;
  it("reads a chamber of commerce or 'X of Y' organisation as the owner", () => {
    for (const html of [
      "<footer>&copy; 2025 Cement Chamber of Commerce</footer>",
      "<footer>Copyright: Smithville Historical Society</footer>",
      "<footer>© 2025 | Smithville Chamber</footer>",
      "<footer>© 2025 Historical Society of Smithville</footer>",
      "<p>chamberofcommerce@example.com</p>",
    ]) {
      expect(otherOperator(html), html).toBe(true);
    }
  });
  it("skips credits wherever the credit word sits in the line", () => {
    for (const html of [
      "<p>Historic photos: © Smithville Historical Society</p>",
      "<p>Images on this site © Smithville Historical Society</p>",
      "<p>Photo courtesy of and © Smithville Historical Society</p>",
      "<p>Photo by a resident, © Smithville Historical Society</p>",
    ]) {
      expect(otherOperator(html), html).toBe(false);
    }
  });
  it("never reads a surname in a mailbox as an organisation", () => {
    for (const box of ["dchambers", "jchamberlain", "clubb", "mclub"]) {
      expect(otherOperator(`<p>${box}@example.com</p>`), box).toBe(false);
    }
    expect(otherOperator("<p>info.chamber@example.com</p>")).toBe(true);
    expect(otherOperator("<p>societyhillgardenclub@example.com</p>", own("TOWN OF SOCIETY HILL", "SC"))).toBe(true);
  }); // prettier-ignore

  const h = "levycounty.org";
  const card = (main: string, url: string, around = "") =>
    `${around}<main><h1>Town</h1><p>Town Hall 352-555-2354. ${main}</p></main>`;
  it("Levy County's name is not a levy; a levy of the town's is", () => {
    const bronson = { name: "TOWN OF BRONSON", gov_type: "municipal", state: "FL" };
    const url = "https://www.levycounty.org/229/Town-of-Bronson";
    expect(countyNoBusinessCard(bronson, h, card("The county seat of Levy County.", url), url)).toBe(true);
    expect(countyNoBusinessCard(bronson, h, card("Mayor: Example Levy.", url), url)).toBe(true);
    for (const line of ["The 2026 levy is certified.", "Tax levy hearing.", "Town documents."]) {
      expect(countyNoBusinessCard(bronson, h, card(line, url), url), line).toBe(false);
    }
  }); // prettier-ignore
  it("a distance in minutes is not minutes", () => {
    const g = { name: "CITY OF COATES", gov_type: "municipal", state: "MN" };
    const url = "https://co.dakota.mn.us/coates";
    expect(countyNoBusinessCard(g, "co.dakota.mn.us", card("Coates is 20 minutes south of St. Paul.", url), url)).toBe(true);
  }); // prettier-ignore
  it("a %-encoded own path counts; a county-named path does not", () => {
    const sh = { name: "TOWN OF SOCIETY HILL", gov_type: "municipal", state: "SC" };
    const url = "https://darlingtoncounty.org/towns/society-hill.aspx";
    const nav = `<aside><a href="/Towns/Society%20Hill/Minutes">Minutes</a></aside>`;
    expect(countyNoBusinessCard(sh, "darlingtoncounty.org", card("", url, nav), url)).toBe(false);
    const fr = { name: "FRANKLIN TOWNSHIP", gov_type: "township", state: "OH" };
    const furl = "https://franklincountyohio.gov/townships/franklin-township";
    const cnav = `<nav><a href="/franklin-county-forms">Forms</a></nav>`;
    expect(countyNoBusinessCard(fr, "franklincountyohio.gov", card("", furl, cnav), furl)).toBe(true);
  }); // prettier-ignore
  it("stays fast on tags that never close", () => {
    const t = Date.now();
    ownContentHtml("<nav ".repeat(60_000));
    ownContentHtml("<main ".repeat(50_000));
    ownContentHtml("<header ".repeat(37_000));
    expect(Date.now() - t).toBeLessThan(1_500);
  });
});

describe("a hotel and wedding venue named like the village (Unity Village MO)", () => {
  const unity: GovernmentIdentity = {
    name: "VILLAGE OF UNITY VILLAGE",
    gov_type: "municipal",
    state: "MO",
  };
  const venue = (title: string, text = "", url = "https://www.unityvillage.example/") =>
    page(
      `<html><head><title>${title}</title></head><body>
       <nav><a>Stay</a><a>Weddings</a><a>Meetings</a><a>Retreats</a><a>Dining</a></nav>
       <h1>Welcome to Unity Village</h1><p>Unity Village, Missouri: historic grounds near Kansas
       City for your wedding, retreat or meeting. Book a room at our hotel. ${text}</p>
       </body></html>`,
      url,
    );

  it("is not accepted on the name, and a listing cannot vouch for it", () => {
    const a = assessHomepage(
      unity,
      venue("Unity Village: Weddings, Meetings, Hotel | Kansas City"),
    );
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons[0]).toBe("non_government_title");
    expect(a.reasons).toContain(VENUE_TITLE);
    expect(acceptOnSource("directory", a).verdict).toBe("inconclusive");
    expect(acceptOnSource("ai", a).verdict).toBe("inconclusive");
  });

  it("covers lodging, resort, banquet and event-venue titles", () => {
    for (const title of [
      "Unity Village Lodging",
      "Unity Village Resort & Spa",
      "Unity Village Banquet Hall",
      "Unity Village Event Center",
      "Unity Village Bed & Breakfast",
    ]) {
      expect(assessHomepage(unity, venue(title)).reasons, title).toContain(VENUE_TITLE);
    }
  });

  it("keeps the village's own pages: civic words, a self-naming title, or a .gov host", () => {
    const civic = venue(
      "Unity Village Hotel and Events",
      "Village Hall. Board of Trustees agendas and minutes. Village Clerk. Ordinances.",
    );
    expect(assessHomepage(unity, civic).reasons).not.toContain(VENUE_TITLE);
    const typed = venue("Village of Unity Village - Lodging and Visitors");
    expect(assessHomepage(unity, typed).reasons).not.toContain(VENUE_TITLE);
    const gov = venue("Unity Village Hotel Tax", "", "https://www.unityvillagemo.gov/");
    expect(assessHomepage(unity, gov).reasons).not.toContain(VENUE_TITLE);
  });
});
