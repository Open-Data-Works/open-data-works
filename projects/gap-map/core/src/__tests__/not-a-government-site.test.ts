// Sites accepted as a government's that say they are someone else's, or nobody's: the 2026-12-22
// sweep of accepted websites. Synthetic pages with the live pages' deciding words.
import { describe, expect, it } from "vitest";
import { OTHER_OPERATOR_SITE, assessHomepage, operatorOwnsSite } from "../website-assess.js";
import { acceptOnSource, withdrawsWebsite } from "../website-verify.js";

const ASHLAND = { name: "CITY OF ASHLAND", gov_type: "municipal", state: "KS" };
const html = (title: string, body: string) =>
  `<html><head><title>${title}</title></head><body>${body}</body></html>`;
const page = (body: string, finalUrl = "https://www.ashlandks.com/") => ({
  status: 200,
  finalUrl,
  contentType: "text/html",
  body,
});
const CIVIC =
  "City of Ashland, Kansas. City Council agendas and minutes. City Clerk. Ordinances. Permits.";
const judge = (title: string, body: string, url?: string) =>
  assessHomepage(ASHLAND, page(html(title, body), url));

describe("a site a chamber, tourism body or historical society owns", () => {
  const chamber = `${CIVIC}<footer>&copy; 2026 Ashland Chamber of Commerce. All rights reserved.</footer>`;
  it("is not the city's, whatever city words it carries", () => {
    const a = judge("Home | Ashland, Kansas", chamber);
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons[0]).toBe(OTHER_OPERATOR_SITE);
    for (const owner of [
      "Oklahoma Tourism & Recreation Department",
      "Clark County Historical Society",
    ])
      expect(operatorOwnsSite(`<p>© 2026 ${owner}</p>`), owner).toBe(true);
  });
  it("cannot be vouched for by a listing or research, and is withdrawn", () => {
    const a = judge("Home | Ashland, Kansas", chamber);
    for (const source of ["directory", "ai", "manual"])
      expect(acceptOnSource(source, a).verdict, source).toBe("inconclusive");
    expect(withdrawsWebsite(a)).toBe(true);
  });
  it("leaves the city's own site, a joint one, a photo credit and a .gov", () => {
    const ok = (tail: string, url?: string) =>
      judge("Home | Ashland, Kansas", `${CIVIC}<footer>${tail}</footer>`, url).verdict;
    expect(ok("© 2026 City of Ashland")).toBe("accepted");
    expect(ok("© 2026 City of Ashland and Ashland Chamber of Commerce")).toBe("accepted");
    expect(ok("Photos © Ashland Chamber of Commerce")).toBe("accepted");
    expect(ok('<a href="/chamber">Chamber of Commerce</a> chamber@example.org')).toBe("accepted");
    expect(ok("© 2026 Ashland Chamber of Commerce", "https://ashlandks.gov/")).toBe("accepted");
    expect(ok("© 2026 Ashland Lions Club")).toBe("accepted");
    for (const own of [
      "© 2026 Ashland City & Chamber of Commerce",
      "© 2026 Ashland Tourism and Government",
      "<p>© Ashland Historical Society</p><p>© 2026 City of Ashland</p>",
      "<p>© Ashland Historical Society</p><p>© 2026 Ashland, Kansas</p>",
      "<figcaption>© Ashland Historical Society</figcaption>",
      "<figcaption>© Ashland Historical Society</figcaption><p>© 2026 All Rights Reserved.</p>",
      "<figcaption>© 1921 Ashland Historical Society</figcaption><p>© 2026 City Hall</p>",
    ])
      expect(ok(own), own).toBe("accepted");
  });
  it("leaves a chamber-run site that carries the government's own business", () => {
    const run = "© 2026 Ashland Chamber of Commerce";
    const business = `${CIVIC} Public Notices. Procurement. Zoning. <footer>${run}</footer>`;
    expect(judge("City of Ashland, Kansas", business).verdict).toBe("accepted");
  });
});

describe("a page that says it is not the government's", () => {
  it("is refused", () => {
    for (const said of [
      "PLEASE NOTE: We are not a County Government site and have no information on business.",
    ])
      expect(judge("Ashland, Kansas", `${CIVIC} ${said}`).reasons, said).toEqual([
        "unofficial_site",
      ]);
  });
  it("is not read into a city's own warnings", () => {
    for (const said of [
      "Unofficial election results are posted at City Hall.",
      "The county treasurer is not a city office. Taxes are not a city website service.",
      "You are leaving our website. This is not a Town website and we are not responsible.",
      "You are leaving our website.</p>\n<p>This is not the official Town website.",
      "Neighbors on Facebook: this is not the official town site. Follow ours instead.",
      "You are leaving this site for an external link. This is not the official town website.",
      "Pay your water bill at Xpress. This site is not a town site.",
      "Pine Hill cemetery: it is not a Town site.",
      "Our Facebook page is not the official record of the city.",
    ])
      expect(judge("Ashland, Kansas", `${CIVIC} ${said}`).verdict, said).toBe("accepted");
  });
});

describe("guides that give each place a page", () => {
  it("are never a government's website", () => {
    for (const url of [
      "https://www.travelok.com/Afton",
      "https://encyclopediaofarkansas.net/entries/belleville-6096/",
      "https://michigantownships.org/find-a-township/?fips=1",
      "https://www.lakesnwoods.com/Winton.htm",
      "https://wiktel.com/city/oslo/",
      "https://debaca.nmgenweb.us/",
    ])
      expect(judge("City of Ashland", CIVIC, url).reasons[0], url).toBe("aggregator_site");
  });
  it("does not touch a host that only resembles one", () => {
    for (const url of ["https://mytravelok.com/", "https://genweb.ashlandks.org/"])
      expect(judge("City of Ashland", CIVIC, url).verdict, url).toBe("accepted");
  });
});

describe("a lapsed or never built site", () => {
  it("refuses an expired registration's page and a lapsed domain's /lander", () => {
    const expired = judge(
      "",
      "<h2>Domain registration has\n   expired.</h2> Renewal instructions. Sign in",
    );
    expect(expired).toMatchObject({ verdict: "rejected", reasons: ["parked_domain"] });
    const lander = judge("", "", "https://www.ashlandks.com/lander");
    expect(lander).toMatchObject({ verdict: "rejected", reasons: ["parked_domain"] });
    expect(judge("City of Ashland", CIVIC.repeat(3), "https://x.org/lander").verdict).toBe(
      "accepted",
    );
  });
  it("refuses a host's or builder's starter page", () => {
    for (const body of [
      "Congratulations! You have successfully set up your website! This is the default server page.",
      "Congratulations, the site is created successfully! This is the default index.html, this page",
      "coming soon: website owner, log in here to start building your website now.",
      "ashlandks.com is almost here! Upload your website to get started.",
      "WELCOME ASHLAND info@mysite.example Tel: 123-456-7890\n   500 Terry Francois Street",
    ])
      expect(judge("Ashland Kansas", `${"\n  ".repeat(900)}${body}`).reasons, body).toEqual([
        "placeholder_page",
      ]);
  });
  it("keeps a tiny town's own page over the sample footer", () => {
    const body = "Board meets first Monday 7 pm. 123-456-7890 500 Terry Francois Street";
    expect(judge("City of Ashland, Kansas", body).reasons).not.toContain("placeholder_page");
  });
  it("keeps a real site that left a template's sample address in its footer", () => {
    const body = `${CIVIC.repeat(12)} 123-456-7890 500 Terry Francois Street`;
    expect(judge("City of Ashland", body).verdict).toBe("accepted");
  });
});
