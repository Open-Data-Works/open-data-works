// The hosted-page misses of the 2026-12-22 re-check (docs/audits/websites-recheck-2026-12-22.md):
// a page about one government on a county's, a township association's or a state portal's site,
// accepted on the host's own menu, footer or records. Synthetic pages in each failing shape, and
// the pages next to them that must stay.
import { describe, it, expect } from "vitest";
import {
  assessHomepage,
  ASSOCIATION_HOST_CONTACT,
  COUNTY_HOST_CONTACT,
  maybeHosted,
  NAMES_OWN_SITE,
  NO_GOVERNMENT_BUSINESS,
  OWN_SITE,
  ownContentHtml,
  ownSiteNamed,
  STATE_HOST_CONTACT,
  type GovernmentIdentity,
} from "../website-assess.js";
import { acceptOnSource, recordExternalPages, withdrawsWebsite } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const town: GovernmentIdentity = { name: "TOWNSHIP OF OAKMERE", gov_type: "township", state: "PA" };
const page = (finalUrl: string, title: string, body: string) => ({
  status: 200,
  finalUrl,
  contentType: "text/html",
  body: `<html><head><title>${title}</title></head><body>${body}</body></html>`,
});
const judge = (url: string, title: string, body: string, gov = town) =>
  assessHomepage(gov, page(url, title, body));

/** A county's menu, long enough to pass for a page of its own. */
const MENU = ["Agendas &amp; Minutes", "Forms", "Public Notices", "Budget", "Ordinances", "Permits"]
  .map((w) => `<li><a href="/county/${w.length}">${w}</a></li>`)
  .join("")
  .repeat(12);
const HISTORY = "The Township of Oakmere was created in 1853 beside Elk Creek. ".repeat(60);
const OFFICERS = `<h2>Supervisors</h2><p>Member One</p><p>Member Two</p>
  <p>Phone: 570-555-0133</p><p>Meeting: 1st Wednesday of the month at 6 pm</p>`;

/** CivicPlus: the main column is a div with role="main"; quick links sit in a plain div. */
const civicPlus = (content: string) =>
  `<div id="divToolbars"><a href="/list.aspx">Notification subscriptions, forms</a></div>
   <div id="bodyWrapper"><header id="headerContainerTS"><nav>${MENU}</nav></header>
   <div id="mainWrapTS" class="mainWrap" role="main"><div id="contentWrapTS">
     <div id="breadCrumbs">Home Residents</div><div id="moduleContent"><h1>Oakmere Township</h1>${content}</div></div>
     <div id="siteSidebarTS"><nav id="secondaryNav">${MENU}</nav></div></div>
   <div id="gbsContainerTS"><ul>${MENU}</ul></div>
   <footer id="footerContainerTS">Copyright Notices</footer></div>`;
const CP_URL = "https://www.thornburycountypa.gov/220/Oakmere-Township";
const CP_TITLE = "Oakmere Township | Thornbury County, PA";

/** CivicLive: no main column, the menu twice in divs. */
const civicLive = (content: string) =>
  `<div id="header">Where the Sky Meets the Prairie!</div>
   <div class="contentWrapper"><div id="menubar"><div class="RadMenu"><ul>${MENU}</ul></div></div>
   <div id="page"><div class="mainContent"><h1>Oakmere Township</h1>${content}</div></div></div>
   <div id="footer">Forms</div>`;
const CL_URL = "https://www.thornburycountynd.org/offices/tax_equalization/oakmere_township";

describe("the host's menu, banner and footer are not the page's own content", () => {
  it("drops CivicPlus's and CivicLive's plain-div chrome", () => {
    for (const html of [civicPlus(OFFICERS), civicLive(OFFICERS)]) {
      const own = ownContentHtml(html);
      expect(own).toContain("Member One");
      expect(own).not.toMatch(/Agendas|Forms|Notices|Budget/);
    }
  });

  it("closes an element on its own tag, and keeps one that never closes", () => {
    expect(ownContentHtml(`<div id="menubar"><div>a</div>b</div>keep`)).toBe(" keep");
    expect(ownContentHtml(`<header><nav>never closed</header>keep`)).toBe(" keep");
    expect(ownContentHtml(`keep<div id="footer">open`)).toBe(`keep<div id="footer">open`);
    expect(ownContentHtml(`<div role="main"><div>a</div>b</div>c`)).toBe("<div>a</div>b");
  });

  it("keeps the page's own elements: a class or a longer id marks nothing", () => {
    for (const own of [
      `<div class="header">Agendas</div>`,
      `<div class="menu">Forms</div>`,
      `<div id="header-notices">Notices</div>`,
      `<div data-id="footer">Budget</div>`,
      `<div id="main">Agendas</div>`,
    ])
      expect(ownContentHtml(own), own).toBe(own);
  });

  it("does not read a tag inside a script or a comment", () => {
    expect(ownContentHtml(`<script>"<main>"</script>keep<!-- <nav> -->`)).toBe(" keep ");
  });

  it("ends an unclosed banner where the content opens", () => {
    const h = `<div id="header"><div><img></div><div id="content"><p>Budget</p></div></div><p>End</p>`;
    expect(ownContentHtml(h)).toContain("Budget");
    expect(ownContentHtml(h)).toContain("End");
  });

  it("stays fast on hostile input", () => {
    const t = Date.now();
    for (const bad of ["<div ", `<div role="main">`, `<div id="menubar">`, "<script>", "<!--"])
      ownContentHtml(bad.repeat(60_000));
    ownContentHtml(`<div ${"role ".repeat(300)}>`.repeat(180));
    expect(Date.now() - t).toBeLessThan(3_000);
  });
});

describe("a county's page about a town with none of its business", () => {
  const card = [COUNTY_HOST_CONTACT, NO_GOVERNMENT_BUSINESS];

  it("turns down a long history in the page's marked main column (Overton Township PA)", () => {
    const a = judge(CP_URL, CP_TITLE, civicPlus(`<p>${HISTORY}</p>${OFFICERS}`));
    expect(a.verdict).toBe("rejected");
    expect(a.reasons.slice(0, 2)).toEqual(card);
    expect(acceptOnSource("directory", a).verdict).toBe("rejected");
    expect(withdrawsWebsite(a)).toBe(true);
  });

  it("turns down the county's assessment book about it (Long Creek Township ND)", () => {
    const body = civicLive(`<a href="/File/County%20Offices/Tax%20Office/Meeting%20Sheets.docx">Meeting Sheets</a>
      <p>Oakmere Township lies in the north of the county, along the river road.</p>
      <a href="/UserFiles/book.pdf">Oakmere Assessment book</a>`);
    const nd = { ...town, state: "ND" };
    expect(judge(CL_URL, "Oakmere Township - Thornbury County, ND", body, nd).reasons.slice(0, 2)).toEqual(card);
  }); // prettier-ignore

  it("keeps the town's own tax and assessment documents", () => {
    for (const text of ["2026 tax rates", "Special assessment policy", "Tax levy ordinance"]) {
      const body = civicPlus(`${OFFICERS}<a href="/DocumentCenter/View/12">${text}</a>`);
      expect(judge(CP_URL, CP_TITLE, body).verdict, text).toBe("accepted");
    }
  });

  it("does not take a commented-out main column for one", () => {
    const body = `<!-- <main> --><h1>Oakmere Township</h1><p>${HISTORY}</p>${OFFICERS}`;
    expect(judge(CP_URL, CP_TITLE, body).reasons).not.toContain(NO_GOVERNMENT_BUSINESS);
  });

  it("turns down a population and the council's names, with no phone or email (Livonia IN)", () => {
    const livonia = { name: "TOWN OF OAKMERE", gov_type: "municipal", state: "IN" };
    const body = `<nav>${MENU}</nav><main><p>The Town of Oakmere is located in Example Township.
      The population was 128 at the 2010 census.</p><p>Council Members: Member One, Member Two</p></main>`;
    const url = "https://www.thornburycounty.in.gov/communities/town_of_oakmere.php";
    expect(judge(url, "Welcome to Thornbury", body, livonia).reasons.slice(0, 2)).toEqual(card);
    // A shell that shows almost nothing is no evidence either way.
    expect(judge(url, "Town of Oakmere", "<main>Town of Oakmere</main>", livonia).reasons).not.toContain(card[0]);
  }); // prettier-ignore

  it("keeps the town's own documents, agendas, budget, ordinances, forms and notices", () => {
    for (const own of [
      `<a href="/DocumentCenter/View/12/Budget">2026</a>`,
      `<a href="/files/annual.pdf">2025</a>`,
      `<a href="/220/zoning">Zoning Regulations</a>`,
      `<a href="/Calendar.aspx?EID=31">Oakmere Board Meeting</a>`,
      "<p>Holiday Closings: July 3 - Closed</p>",
      "<p>Meeting minutes and agendas</p>",
      "<p>Township budget</p>",
      "<p>Burn ordinance</p>",
      "<p>Permit forms</p>",
      "<p>Notice of hearing</p>",
      `<a href="${CP_URL}/minutes">2026</a>`,
    ])
      for (const wrap of [civicPlus, civicLive]) {
        const a = judge(CP_URL, CP_TITLE, wrap(OFFICERS + own));
        expect(a.reasons, own).not.toContain(NO_GOVERNMENT_BUSINESS);
      }
  });

  it("leaves a county under a neutral name, and a state's platform for town sites, alone", () => {
    const body = civicPlus(OFFICERS);
    for (const url of [
      "https://www.thornbury.us/394/Oakmere-Township",
      "https://www.in.gov/townships/oakmere17/",
      "https://local.wv.gov/oakmere/Pages/default.aspx",
      "https://www.oakmeretownship.org/220/Oakmere",
    ])
      expect(judge(url, CP_TITLE, body).reasons, url).not.toContain(NO_GOVERNMENT_BUSINESS);
  });
});

describe("other hosts that list each government", () => {
  const url = "https://tcta.example/townships/oakmere-township/";
  const title = "Oakmere Township &#8211; Thornbury County Township Association";

  it("treats a county township association like the county (Gilead Township OH)", () => {
    const a = judge(url, title, `<nav>Forms</nav>${OFFICERS}`);
    expect(a.reasons.slice(0, 2)).toEqual([ASSOCIATION_HOST_CONTACT, NO_GOVERNMENT_BUSINESS]);
    const own = judge(url, title, `<h1>Oakmere Township</h1>${OFFICERS}<p>Township budget 2026</p>`);
    expect(own.reasons).not.toContain(NO_GOVERNMENT_BUSINESS);
  }); // prettier-ignore

  it("turns down a state portal's card for a city, not one that is the city's own site", () => {
    const city = { name: "CITY OF OAKMERE", gov_type: "municipal", state: "GA" };
    const at = "https://georgia.gov/cities-counties/oakmere";
    const card = "<main><h1>City of Oakmere</h1><p>City Hall 229-555-0144</p></main>";
    expect(judge(at, "Oakmere | Georgia.gov", card, city).reasons[0]).toBe(STATE_HOST_CONTACT);
    const self = card.replace("</main>", "<p>The official website of the City of Oakmere</p></main>");
    expect(judge(at, "Oakmere", self, city).reasons).not.toContain(STATE_HOST_CONTACT);
  }); // prettier-ignore
});

describe("a hosted page that names the government's own website", () => {
  const link = (href: string, text: string) => ownSiteNamed(town, `<main><a href="${href}">${text}</a></main>`, CP_URL); // prettier-ignore

  it("is not the website, even with the town's ordinances on it (Bristol Borough PA)", () => {
    const body = civicPlus(`${OFFICERS}<p>Website: <a href="http://oakmeretwp.org">oakmeretwp.org</a></p>
      <a href="/DocumentCenter/View/9">Zoning Ordinance</a>`);
    const a = judge(CP_URL, CP_TITLE, body);
    expect(a.verdict).toBe("rejected");
    expect(a.reasons.slice(0, 2)).toEqual([NAMES_OWN_SITE, `${OWN_SITE}http://oakmeretwp.org/`]);
    expect(acceptOnSource("ai", a).verdict).toBe("rejected");
  }); // prettier-ignore

  it("reads the address itself or just the words for a site", () => {
    for (const text of ["oakmeretwp.org", "www.oakmeretwp.org", "https://www.oakmeretwp.org/", "Website",
      "Oakmere Township Website", "Township Website", "Official Web Site",
      "Oakmere Township&apos;s website"])
      expect(link("https://www.oakmeretwp.org/", text), text).toBe("https://www.oakmeretwp.org/");
  }); // prettier-ignore

  it("takes a host without the name only when the link says whose site it is", () => {
    expect(link("http://www.otpa.example/", "Oakmere Township Website")).toBe("http://www.otpa.example/");
    expect(link("http://www.otpa.example/", "Website")).toBeNull();
  }); // prettier-ignore

  it("never takes the site of another kind of government of the same name", () => {
    expect(link("https://cityofoakmere.org/", "City of Oakmere website")).toBeNull();
    expect(link("https://cityofoakmere.org/", "cityofoakmere.org")).toBeNull();
    expect(link("https://oakmerevillage.org/", "Website")).toBeNull();
    expect(link("https://oakmere.org/", "Oakmere Borough Website")).toBeNull();
    // A Minnesota township is "Oakmere Town" too; a village's page links the village.
    expect(link("https://townofoakmere.org/", "Website")).toBe("https://townofoakmere.org/");
    const html = `<a href="https://villageofoakmere.org/">Village Website</a>`;
    const village = { ...town, name: "VILLAGE OF OAKMERE", gov_type: "municipal" as const };
    expect(ownSiteNamed(village, html, CP_URL)).toBe("https://villageofoakmere.org/");
  });

  it("leaves a town's own site on a platform alone, whatever other address it prints", () => {
    const body = `<h1>Town of Oakmere</h1><p>Oakmere Township, Pennsylvania. Council meetings and minutes.</p>
      <a href="https://www.oakmeretwp.org/">www.oakmeretwp.org</a>`;
    const a = judge("https://www.in.gov/towns/oakmere/", "Oakmere Township", body);
    expect(a.reasons).not.toContain(NAMES_OWN_SITE);
  });

  it("proposes only a public host name, never a number or a port", () => {
    expect(link("http://169.254.169.254:8080/", "Oakmere Township Website")).toBeNull();
    expect(link("http://169.254.169.254/", "Oakmere Township Website")).toBeNull();
    expect(link("https://oakmeretwp.org:8443/", "Website")).toBeNull();
  });

  it("ignores other sites named after the town, and hosts that do not carry its name", () => {
    expect(link("https://oakmereparks.org/", "Oakmere Township Parks &amp; Rec. Website")).toBeNull();
    expect(link("https://oakmerelibrary.org/", "Library")).toBeNull();
    expect(link("https://oakmere.paybills.example/", "Pay your bill")).toBeNull();
    expect(link("https://oakmeretwp.org/minutes/2026", "Website")).toBeNull();
    expect(link("https://www.facebook.com/", "Website")).toBeNull();
    expect(link("https://thornburymaps.example/", "Website")).toBeNull();
    expect(link("mailto:clerk@oakmere.example", "Oakmere Township Website")).toBeNull();
  }); // prettier-ignore

  it("never applies to the town's own site, or to a county", () => {
    const html = `<a href="https://oakmeretwp.org/">Website</a>`;
    expect(ownSiteNamed(town, html, "https://www.oakmeretownship.com/home")).toBeNull();
    expect(ownSiteNamed(town, html, "https://www.thornburycountypa.gov/")).toBeNull();
    expect(ownSiteNamed({ ...town, gov_type: "county" }, html, CP_URL)).toBeNull();
  });

  it("records the address as a pending guess, and never writes it as the website", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "TOWNSHIP OF OAKMERE", state: "PA" }]);
    sqlite.exec(`UPDATE governments SET gov_type = 'township';
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
        VALUES (7, '1', '${CP_URL}', 'directory', '2026-09-01', 'accepted', '2026-10-08', '["via:worker"]');
      INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
        VALUES ('1', '${CP_URL}', 'found', 7, '2026-10-08')`);
    const body = civicPlus(`${OFFICERS}<a href="https://oakmeretwp.org">Oakmere Township Website</a>`);
    const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
    const check = () => recordExternalPages(db, bucket, [{ candidateId: 7, page: page(CP_URL, CP_TITLE, body) }], "worker");
    await check();
    const leads = () => sqlite.prepare("SELECT url, source, source_ref, verdict FROM website_candidates WHERE id <> 7").all();
    const lead = { url: "https://oakmeretwp.org/", source: "guess", source_ref: "hosted_page:7", verdict: "pending" };
    expect(leads()).toEqual([lead]);
    expect(sqlite.prepare("SELECT website_url, status FROM government_websites").all()).toEqual([
      { website_url: null, status: "unresolved" },
    ]);
    await check();
    expect(leads()).toEqual([lead]);
  }); // prettier-ignore
});

describe("maybeHosted, the pages a hosted-page rule can touch", () => {
  it("takes county hosts and deeper pages of hosts without the name", () => {
    expect(maybeHosted(town, CP_URL)).toBe(true);
    expect(maybeHosted(town, "https://www.thornbury.us/394/Oakmere-Township")).toBe(true);
    expect(maybeHosted(town, "https://www.oakmeretownship.com/home")).toBe(false);
    expect(maybeHosted(town, "https://otwp.example/")).toBe(false);
    expect(maybeHosted({ ...town, gov_type: "county" }, CP_URL)).toBe(false);
  });
});
