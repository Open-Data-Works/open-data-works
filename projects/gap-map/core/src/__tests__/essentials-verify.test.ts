import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import {
  MAX_VERIFY_REPORTS,
  MAX_WALL_BODY_CHARS,
  MAX_VERIFY_TRIES,
  RECHECK_KEPT_STATUS,
  RECHECK_RETRY_STATUS,
  VERIFY_ACCESS,
  VERIFY_REASONS,
  budgetDocumentLinks,
  checkPage,
  clearGovAnswer,
  judgeFeatures,
  pageFeatures,
  MAX_REQUEUE_LOCATIONS,
  isVendorEmptyShell,
  isVendorPage,
  locationsOnHost,
  MAX_HOST_LOCATIONS,
  parseHostQuery,
  parseRequeue,
  tenantProbeUrl,
  parseVerifyReports,
  recordVerifications,
  renderedKey,
  rejectLocations,
  rejudgeWalledVendorLocations,
  requeueLocations,
  verifyQueue,
  heldLocations,
  releaseHeldLocations,
} from "../essentials-verify.js";
import { readStoredLocation } from "../stored-pages.js";
import type { VerifyPage } from "../essentials-verify.js";
import type { VendorCategory } from "../vendors.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const AGENDAS = `<html><head><title>Agendas &amp; Minutes | Union Township</title></head><body>
  <nav><a href="/budget">Budget</a></nav>
  <h1>Agendas &amp; Minutes</h1><p>${"Trustee meeting agenda and minutes archive. ".repeat(10)}</p>
  <footer>Elections</footer></body></html>`;

const page = (over: Partial<VerifyPage> = {}): VerifyPage => ({
  category: "meetings",
  url: "https://union.gov/agendas",
  access: "ok",
  status: 200,
  body: AGENDAS,
  ...over,
});

describe("pageFeatures", () => {
  it("reads title and headings, and drops scripts, styles and site chrome", () => {
    const f = pageFeatures(
      `<title>Budget</title><style>.a{}</style><script>var election=1</script>
       <header>Elections</header><h2>Adopted &amp; proposed</h2><p>Text</p><footer>Permits</footer>`,
    );
    expect(f.title).toBe("Budget");
    expect(f.headings).toEqual(["Adopted & proposed"]);
    expect(f.text).not.toMatch(/election|permits|\.a/i);
  });

  it("drops a style or script cut off by the page size limit", () => {
    expect(pageFeatures("<title>T</title><p>Hello</p><style>.x{color:red").text).toBe("T Hello");
  });
});

describe("checkPage: Tyler/Munis (2026-11-26)", () => {
  it("rejects a Tyler host for the budget whatever it shows, and judges an own page by content", () => {
    for (const url of [
      "https://cityx.munisselfservice.com/ess/",
      "https://itax.tylertech.com/DivideND/",
      "https://empower.tylertech.com/Bristol-Vermont.html",
    ])
      expect(checkPage(page({ category: "budget_finance", url, ownSiteLink: true })), url).toEqual({
        verdict: "rejected",
        reason: "vendor_not_portal",
      });
    const finance = `<title>Finance Department Invoices</title><h1>Finance Department</h1>
      <p>${"Annual budget and financial reports. ".repeat(6)}</p>
      <a href="/finance/fy2026-adopted-budget.pdf">FY2026 Adopted Budget</a>`;
    expect(
      checkPage(
        page({
          category: "budget_finance",
          url: "https://www.como.gov/finance/munis-css-payments/",
          body: finance,
        }),
      ).verdict,
    ).toBe("confirmed");
  });
});

describe("checkPage: gWorks (2026-11-30)", () => {
  it("rejects a gWorks host for the budget whatever it shows", () => {
    for (const url of [
      "https://dodge.gworks.com/",
      "https://otoe.gworks.com/",
      "https://ubi.gworks.com/oiltonok/",
      "https://ops.gworks.com/HWDOTNET/redirect.aspx?tp=HWCRM/request_menu.aspx",
      "https://portal.gworks.com/index.html",
      "https://www.gworks.com/legal/msatos",
    ])
      expect(checkPage(page({ category: "budget_finance", url, ownSiteLink: true })), url).toEqual({
        verdict: "rejected",
        reason: "vendor_not_portal",
      });
  });
});

describe("checkPage: sign-in pages and private addresses (2026-11-26)", () => {
  const form = `<html><head><title>Log In - Tyler Munis Self Service</title></head><body>
    <h1>Employee Self Service</h1><form><input name="u"><input type="password" name="p"></form>
    </body></html>`;

  it("rejects a sign-in address, even a vendor portal or one walled to us", () => {
    const login = { verdict: "rejected", reason: "login_page" };
    expect(
      checkPage(
        page({ category: "permits_licensing", url: "https://us.cloudpermit.com/gov/login" }),
      ),
    ).toEqual(login);
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://aca-prod.accela.com/PALMDALE/Login.aspx",
          access: "blocked_waf",
          status: 403,
          body: "",
          ownSiteLink: true,
        }),
      ),
    ).toEqual(login);
    expect(
      checkPage(
        page({
          url: "https://cpauthentication.civicplus.com/Identity/Account/Login?ReturnUrl=%2Fconnect%2Fauthorize%2Fcallback%3Fclient_id%3Dabc",
        }),
      ),
    ).toEqual(login);
  });

  it("rejects an address carrying an email or a token, before any fetch result", () => {
    const priv = { verdict: "rejected", reason: "private_url" };
    expect(
      checkPage(
        page({
          category: "ordinances_code",
          url: "https://ecode360.com/login/confirmed/jane.doe@example.net/LA3343",
          access: "blocked_waf",
          status: 403,
          body: "",
          ownSiteLink: true,
        }),
      ),
    ).toEqual(priv);
    expect(
      checkPage(page({ url: "https://union.gov/agendas/?preview_nonce=0de147730f&preview=true" })),
    ).toEqual(priv);
  });

  it("rejects a page that sent us to a sign-in form", () => {
    expect(
      checkPage(page({ finalUrl: "https://union.gov/account/login?returnUrl=%2Fagendas" })),
    ).toEqual({ verdict: "rejected", reason: "login_page" });
  });

  it("rejects a password form titled as a sign-in, even on a vendor portal address", () => {
    expect(
      checkPage(
        page({
          category: "budget_finance",
          url: "https://cityx.munisselfservice.com/ess/default.aspx",
          body: form,
          ownSiteLink: true,
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "login_page" });
    // A member-login widget on a real agendas page does not.
    const widget = AGENDAS.replace("</body>", `<form><input type="password"></form></body>`);
    expect(checkPage(page({ body: widget }))).toEqual({
      verdict: "confirmed",
      reason: "heading_match",
    });
  });
});

describe("checkPage", () => {
  it("confirms a page whose title or heading names the category, ignoring the nav", () => {
    expect(checkPage(page())).toEqual({ verdict: "confirmed", reason: "heading_match" });
    // The nav names Budget; the page does not.
    expect(checkPage(page({ category: "budget_finance" })).verdict).toBe("rejected");
  });

  it("counts dated agendas and minutes listed in a drop-down", () => {
    const filler = "Town public documents, grouped by calendar year and by category. ".repeat(4);
    const list = (options: string[]) =>
      `<title>County Public Documents System</title><p>${filler} Board Minutes</p><select>${options
        .map((o) => `<option value="1">${o}</option>`)
        .join("")}</select>`;
    const url = "https://documents.county.gov/TownOfUnion/index.xhtml";
    const verdict = (options: string[]) => checkPage(page({ url, body: list(options) }));
    expect(
      verdict(["October 2016 Minutes", "Sept 10, 2026 Mtg Agenda", "8/20/26 Board Minutes"]),
    ).toEqual({ verdict: "confirmed", reason: "body_match" });
    const none = { verdict: "rejected", reason: "no_category_content" };
    // A filter's choices carry no date, one board's minutes are not the town's, a repeat is one.
    expect(verdict(["Agendas", "Minutes", "Board Minutes", "Agendas and Minutes"])).toEqual(none);
    expect(verdict(["2024", "2025", "2026"].map((y) => `Planning Board Minutes ${y}`))).toEqual(
      none,
    );
    expect(verdict(["May 2026 Minutes", "May 2026 Minutes", "May 2026 Minutes"])).toEqual(none);
    // Only meetings: the same page is not the budget.
    const budget = checkPage(
      page({
        category: "budget_finance",
        url,
        body: list(["May 2026 Minutes", "June 2026 Minutes", "July 2026 Minutes"]),
      }),
    );
    expect(budget.verdict).toBe("rejected");
  });

  it("confirms by body mentions, or by address plus a mention", () => {
    const filler = "Residents may find information here about the township. ".repeat(6);
    const body = (text: string) => `<title>Documents</title><h1>Documents</h1><p>${text}</p>`;
    expect(
      checkPage(page({ body: body(`${filler} agenda minutes agendas. Minutes. ${filler}`) })),
    ).toMatchObject({ verdict: "confirmed", reason: "body_match" });
    expect(
      checkPage(page({ url: "https://union.gov/page/Agendas", body: body(`${filler} agenda`) })),
    ).toMatchObject({ verdict: "confirmed", reason: "url_and_body" });
    expect(checkPage(page({ body: body(filler) }))).toMatchObject({
      verdict: "rejected",
      reason: "no_category_content",
    });
  });

  it("trusts a category vendor's portal, but not a state page", () => {
    const vendor = page({
      category: "ordinances_code",
      url: "https://library.municode.com/oh/union",
      body: "<html></html>",
    });
    expect(checkPage(vendor)).toEqual({ verdict: "confirmed", reason: "vendor_page" });
    const state = page({
      category: "elections",
      url: "https://sos.state.oh.us/elections/",
      body: "<title>Home</title><p>Welcome to the secretary of state website for businesses.</p>",
    });
    expect(checkPage(state).reason).not.toBe("vendor_page");
  });

  // Real answers of 2026-11-29 to our User-Agent (fixtures/vendor-shells): a vendor that hosts no
  // such tenant must not confirm one (tasks/odw-vendor-shell-guard).
  const shell = (name: string) =>
    readFileSync(resolve(__dirname, `fixtures/vendor-shells/${name}.html`), "utf8");

  // The shells are copies of third-party pages: a key a vendor embeds in its page (Accela's
  // Grayquarter wizard apikey) is not ours to publish, so a fixture keeps a placeholder instead.
  it("vendor-shell fixtures carry no embedded api keys", () => {
    const keyed =
      /(?:api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["'][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}["']/i;
    expect(keyed.test('let apikey = "00000000-0000-4000-8000-000000000000";')).toBe(true);
    const files = readdirSync(resolve(__dirname, "fixtures/vendor-shells"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => keyed.test(shell(f.replace(/\.html$/, ""))))).toEqual([]);
  });

  it("rejects a Legistar tenant that does not exist, on any path, but keeps a real one", () => {
    const empty = shell("legistar-unknown-tenant");
    for (const url of [
      "https://zzqxnotreal.legistar.com/Calendar.aspx",
      "https://zzqxnotreal.legistar.com/",
      "https://zzqxnotreal.legistar.com/Legislation.aspx",
    ])
      expect(checkPage(page({ url, body: empty }))).toEqual({
        verdict: "rejected",
        reason: "soft_404",
      });
    // With the trailing newline or bare, and whatever category it was proposed for.
    expect(
      checkPage(
        page({
          category: "ordinances_code",
          url: "https://x.legistar.com/Legislation.aspx",
          body: "Invalid parameters!\n",
        }),
      ).reason,
    ).toBe("soft_404");
    // Where the fetch ended up decides: a government's own link that lands on the shell.
    expect(
      checkPage(
        page({
          url: "https://union.gov/agendas",
          finalUrl: "https://zzqxnotreal.legistar.com/Calendar.aspx",
          body: empty,
        }),
      ).reason,
    ).toBe("soft_404");
    const real = shell("legistar-real-tenant-head");
    expect(
      checkPage(page({ url: "https://sanantonio.legistar.com/Calendar.aspx", body: real })),
    ).toEqual({ verdict: "confirmed", reason: "vendor_page" });
    // The text alone on another host is not Legistar's shell, and a page that only quotes it is
    // not the shell.
    expect(isVendorEmptyShell("https://union.gov/agendas", empty)).toBe(false);
    expect(isVendorEmptyShell("https://notlegistar.com/", empty)).toBe(false);
    expect(
      isVendorEmptyShell("https://x.legistar.com/Calendar.aspx", `<p>${empty}</p><p>Agenda</p>`),
    ).toBe(false);
    expect(isVendorEmptyShell("not a url", empty)).toBe(false);
  });

  it("rejects Legistar's other nothing-here answers and an empty legistar1 root", () => {
    // A real tenant's detail link with a wrong id gets the same bare text.
    expect(
      checkPage(
        page({
          url: "https://sanantonio.legistar.com/LegislationDetail.aspx?ID=abc&GUID=x",
          body: shell("legistar-unknown-tenant"),
        }),
      ).reason,
    ).toBe("soft_404");
    const feed = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title /><link>https://x.legistar.com/</link><item><title>Invalid feed</title><description>This feed is no longer valid</description></item></channel></rss>`;
    expect(
      checkPage(
        page({
          url: "https://x.legistar.com/Feed.ashx?M=Calendar",
          contentType: "text/xml; charset=utf-8",
          body: feed,
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "soft_404" });
    // A gone record redirects to a full page saying so.
    expect(
      checkPage(
        page({
          url: "https://sanantonio.legistar.com/View.ashx?M=A&ID=1&GUID=0",
          finalUrl: "https://sanantonio.legistar.com/Confirmation.aspx?M1=Gone",
          body: "<title></title><p>This record no longer exists. It might have been deleted.</p>",
        }),
      ).reason,
    ).toBe("soft_404");
    expect(
      isVendorEmptyShell("https://sanantonio.legistar.com/Confirmation.aspx?M1=Saved", ""),
    ).toBe(false);
    // legistar1.com answers its root with 200 and no body, real tenant or not: nothing to judge.
    for (const body of ["", " \n"])
      expect(checkPage(page({ url: "https://zzqxnotreal.legistar1.com/", body }))).toEqual({
        verdict: "unreadable",
        reason: "empty_page",
      });
    // A real feed is not the shell.
    expect(
      isVendorEmptyShell(
        "https://x.legistar.com/Feed.ashx?M=Calendar",
        "<rss><channel><title>City Council - Calendar</title></channel></rss>",
      ),
    ).toBe(false);
  });

  it("keeps a Cloudpermit address that names the government, and no page shared by all", () => {
    const at = (path: string, host = "us.cloudpermit.com") => {
      const url = `https://${host}${path}`;
      const body = "<title>Cloudpermit</title><p>Active loading indicator</p>";
      return checkPage(page({ category: "permits_licensing", url, ownSiteLink: true, body }));
    };
    for (const own of ["/town-of-union-ny", "/union/create-complaint", "/gov/map/US-KS12425"])
      expect(at(own).verdict, own).toBe("confirmed");
    const no = { verdict: "rejected", reason: "vendor_not_portal" };
    for (const shared of ["/", "/gov", "/gov/", "/gov/dashboard", "/gov/registration", "/gov/map"])
      expect(at(shared), shared).toEqual(no);
    expect(at("/registration")).toEqual(no);
    expect(at("/support/home", "support.cloudpermit.com")).toEqual(no);
    expect(at("/request-a-demo", "cloudpermit.com")).toEqual(no);
    expect(at("/en/a", "help.cloudpermit.com")).toEqual(no);
    expect(at("/privacy-policy")).toEqual(no);
    expect(at("/en/registration")).toEqual(no);
  });

  it("rejects Citizenserve's 'Not Enabled' page, but keeps a working portal", () => {
    const at = (title: string, text: string) =>
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://www.citizenserve.com/Portal/PortalController?Action=showHomePage&installationID=1",
          ownSiteLink: true,
          body: `<html><head><title>${title}</title></head><body><font id='errorMessage'>${text}</font></body></html>`,
        }),
      );
    expect(at("PORTAL NOT ENABLED", "Not Enabled")).toEqual({
      verdict: "rejected",
      reason: "soft_404",
    });
    expect(at("Home | Citizenserve Online Portal", "Apply for a permit").verdict).toBe("confirmed");
  });

  it("rejects Accela's unconfigured 'City of Metropolis' demo tenant, but keeps a real one", () => {
    // aca-prod.accela.com/MONTGOMERY (and DOUGLAS, YONKERS, JOHNSONCO, RENO), 2026-11-30.
    const demo = shell("accela-unconfigured-tenant");
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://aca-prod.accela.com/MONTGOMERY/Default.aspx",
          body: demo,
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "soft_404" });
    // A self-hosted CitizenAccess serving the demo, reached through a redirect.
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://permits.example.gov/",
          finalUrl: "https://permits.example.gov/CitizenAccess/Default.aspx",
          body: demo,
        }),
      ).reason,
    ).toBe("soft_404");
    // A configured tenant (Shelby County TN's Develop901) is still Accela's portal.
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://aca-prod.accela.com/SHELBYCO/Default.aspx",
          body: shell("accela-real-tenant"),
        }),
      ),
    ).toEqual({ verdict: "confirmed", reason: "vendor_page" });
    // Only the demo itself: a page that names Metropolis without its welcome line is not it, and
    // the demo text elsewhere than Accela or a CitizenAccess path is not Accela's answer.
    expect(
      isVendorEmptyShell(
        "https://aca-prod.accela.com/METRO/Default.aspx",
        "<title>City of Metropolis - Citizen Portal</title><h2>Welcome</h2>",
      ),
    ).toBe(false);
    expect(isVendorEmptyShell("https://metropolisil.gov/permits", demo)).toBe(false);
  });

  it("rejects the homepage served again as a soft 404 (Oswego NY's /budget)", () => {
    // The homepage's dining blurb says "budget options": url_and_body would confirm it.
    const echo = page({
      category: "budget_finance",
      url: "https://www.oswegony.gov/budget",
      body: `<title>City of Oswego, NY</title><h1>Welcome to the City of Oswego</h1><p>${"Downtown dining with lunch specials. ".repeat(5)}Budget options along the river.</p><a href="/finance/2026-budget.pdf">Budget</a>`,
    });
    expect(checkPage(echo)).toEqual({ verdict: "confirmed", reason: "url_and_body" });
    expect(checkPage({ ...echo, homeEcho: true })).toEqual({
      verdict: "rejected",
      reason: "soft_404",
    });
    expect(checkPage({ ...echo, homeEcho: false }).verdict).toBe("confirmed");
  });

  it("rejects a CivicClerk tenant its API does not know; its page alone still confirms", () => {
    // The same 2.8 KB "Public Portal • CivicClerk" script shell for real and nonexistent tenants.
    const spa = `<!doctype html><html><head><title>Public Portal • CivicClerk</title></head><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>`;
    const fake = page({ url: "https://zzqxnotreal.portal.civicclerk.com/", body: spa });
    expect(checkPage({ ...fake, tenantFound: false })).toEqual({
      verdict: "rejected",
      reason: "not_found",
    });
    expect(checkPage({ ...fake, tenantFound: true })).toEqual({
      verdict: "confirmed",
      reason: "vendor_page",
    });
    expect(checkPage(fake).reason).toBe("vendor_page"); // not probed: as before
    expect(tenantProbeUrl("https://brownsvilletx.portal.civicclerk.com/")).toBe(
      "https://brownsvilletx.api.civicclerk.com/v1/Events?$top=1",
    );
    expect(tenantProbeUrl("https://BrownsvilleTX.civicclerk.com/event/1")).toBe(
      "https://brownsvilletx.api.civicclerk.com/v1/Events?$top=1",
    );
    for (const url of [
      "https://www.civicclerk.com/",
      "https://portal.civicclerk.com/",
      "https://x.api.civicclerk.com/v1/Events",
      "https://civicclerk.com/",
      "https://x.legistar.com/",
      "not a url",
    ])
      expect(tenantProbeUrl(url)).toBeNull();
  });

  it("rejects a ClearGov page whose app shell names no government; keeps every real tenant", () => {
    // ClearGov answers 200 with one app shell for any path or subdomain; its inline settings name
    // the tenant (fixtures trimmed from real answers of 2026-11-29 to our User-Agent).
    const budget = (url: string, body: string, finalUrl?: string) =>
      checkPage(page({ category: "budget_finance", url, body, finalUrl }));
    const confirmed = { verdict: "confirmed", reason: "vendor_page" };
    const gone = { verdict: "rejected", reason: "soft_404" };
    expect(
      budget("https://cleargov.com/texas/williamson/city/georgetown", shell("cleargov-path-real")),
    ).toEqual(confirmed);
    expect(
      budget(
        "https://cleargov.com/texas/williamson/city/zzqnotreal",
        shell("cleargov-path-unknown"),
      ),
    ).toEqual(gone);
    expect(budget("https://georgetown-tx.cleargov.com/", shell("cleargov-subdomain-real"))).toEqual(
      confirmed,
    );
    expect(
      budget("https://zzqnotreal-tx.cleargov.com/", shell("cleargov-subdomain-unknown")),
    ).toEqual(gone);
    expect(
      budget(
        "https://county-wilson-tn-budget-book.cleargov.com/11462",
        shell("cleargov-budget-book-real"),
      ),
    ).toEqual(confirmed);
    // A budget book ClearGov no longer hosts, and one whose shell names nobody.
    expect(
      budget(
        "https://county-chatham-ga-budget-book.cleargov.com/6146",
        shell("cleargov-budget-book-gone"),
      ),
    ).toEqual(gone);
    expect(
      budget(
        "http://village-pleasant-prairie-wi-budget-book.cleargov.com/2022/2022/introduction/transmittal-letter",
        shell("cleargov-budget-book-no-tenant"),
      ),
    ).toEqual(gone);
    // www redirects to the apex: where the fetch ended up decides.
    expect(
      budget(
        "https://www.cleargov.com/texas/williamson/city/zzqnotreal",
        shell("cleargov-path-unknown"),
        "https://cleargov.com/texas/williamson/city/zzqnotreal",
      ),
    ).toEqual(gone);
    // ClearGov's own site is not a government's page, whatever it says about budgets.
    expect(
      budget(
        "https://cleargov.com/about",
        "<title>Learn More About Our Mission and Leadership at ClearGov</title><p>Budget software</p>",
      ),
    ).toEqual({ verdict: "rejected", reason: "vendor_not_portal" });
    // The document and project viewers serve one shell for real and made-up ids: not judged here.
    const viewer = shell("cleargov-cleardoc-shell");
    expect(budget("https://county-zzqnotreal-ga-cleardoc.cleargov.com/11081", viewer)).toEqual(
      confirmed,
    );
    expect(clearGovAnswer("https://cleargov.com/app/tr/313202/capital-project/10393", viewer)).toBe(
      null,
    );
    // Not ClearGov or not an address: no answer.
    expect(clearGovAnswer("https://notcleargov.com/about", "")).toBeNull();
    expect(clearGovAnswer("https://union.gov/budget", shell("cleargov-path-unknown"))).toBeNull();
    expect(clearGovAnswer("not a url", "")).toBeNull();
    // A changed shape of the app shell is never a rejection: settings it cannot read, or none.
    const app = '<script src="https://cleargov.com/assets/js/main.client.min.js"></script>';
    const apexUrl = "https://cleargov.com/texas/williamson/city/georgetown";
    for (const body of [
      `<script>var settings = {broken};\n</script>${app}`,
      `<script>var other = 1;</script>${app}`,
    ]) {
      expect(clearGovAnswer(apexUrl, body)).toBeNull();
      expect(budget(apexUrl, body)).toEqual(confirmed);
    }
    // Minified (no spaces, no newline before </script>): still read.
    const minify = (name: string) =>
      shell(name)
        .replace("var settings = ", "var settings=")
        .replace(/;\s*\n\s*<\/script>/, ";</script>");
    expect(budget(apexUrl, minify("cleargov-path-real"))).toEqual(confirmed);
    expect(budget(apexUrl, minify("cleargov-path-unknown"))).toEqual(gone);
    // An empty or non-HTML answer on the apex is judged as before, not as the marketing site.
    expect(budget(apexUrl, "")).toEqual({ verdict: "unreadable", reason: "empty_page" });
    expect(
      checkPage(
        page({
          category: "budget_finance",
          url: apexUrl,
          contentType: "application/json",
          body: '{"ok":true}',
        }),
      ).reason,
    ).not.toBe("vendor_not_portal");
    expect(budget("https://www.cleargov.com/about", "<title>About ClearGov</title>")).toEqual({
      verdict: "rejected",
      reason: "vendor_not_portal",
    });
    // A ClearGov subdomain with no app shell is not judged by this guard.
    expect(clearGovAnswer("https://help.cleargov.com/", "<title>Help</title>")).toBeNull();
    // Whatever category it was proposed for, a ClearGov shell naming nobody is nothing.
    expect(
      checkPage(
        page({
          category: "meetings",
          url: "https://zzqnotreal-tx.cleargov.com/",
          body: shell("cleargov-subdomain-unknown"),
        }),
      ),
    ).toEqual(gone);
  });

  it("rejects Swagit and Granicus tenants that do not exist by their 404", () => {
    expect(
      checkPage(
        page({
          url: "https://zzqxnotreal.swagit.com/live",
          finalUrl: "https://zzqxnotreal.new.swagit.com/views/default/live",
          status: 404,
          body: shell("swagit-unknown-tenant"),
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "not_found" });
    expect(
      checkPage(
        page({
          url: "https://zzqxnotreal.granicus.com/ViewPublisher.php?view_id=1",
          status: 404,
          body: shell("granicus-unknown-tenant"),
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "not_found" });
    // eScribe: a tenant that does not exist has no DNS name.
    expect(
      checkPage(
        page({ url: "https://pub-zzqxnotreal.escribemeetings.com/", access: "unreachable" }),
      ).verdict,
    ).toBe("unreadable");
  });

  it("rejects a vendor's bare homepage and a tax lookup whatever the page says", () => {
    const marketing = `<title>gWorks | Software for municipalities</title><h1>Budget software</h1><p>${"Budget and budgets and financial reports for every city. ".repeat(8)}</p>`;
    expect(
      checkPage(page({ category: "budget_finance", url: "https://gworks.com/", body: marketing })),
    ).toEqual({ verdict: "rejected", reason: "vendor_not_portal" });
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://bsaonline.com/?uid=136",
          body: marketing,
        }),
      ).reason,
    ).toBe("vendor_not_portal");
  });

  it("confirms a portal that names the government when its vendor walls us, if the government's site linked it", () => {
    const wall = (over: Partial<VerifyPage>) =>
      page({
        category: "ordinances_code",
        url: "https://library.municode.com/oh/union/codes/code_of_ordinances",
        ownSiteLink: true,
        ...over,
      });
    const confirmed = { verdict: "confirmed", reason: "vendor_page_blocked" };
    // Redirected by the portal: to another of the vendor's pages, and away from the vendor.
    const closed = (finalUrl: string) =>
      checkPage(wall({ access: "blocked_robots", status: 0, finalUrl }));
    expect(closed("https://library.municode.com/oh/union/codes")).toMatchObject(confirmed);
    expect(closed("https://parked.example/")).toMatchObject({
      verdict: "unreadable",
      reason: "blocked_robots",
    });
    expect(checkPage(wall({ status: 403, body: "" }))).toEqual(confirmed);
    expect(checkPage(wall({ access: "blocked_waf", status: 0, body: "" }))).toEqual(confirmed);
    expect(checkPage(wall({ access: "blocked_robots", status: 0, body: "" }))).toEqual(confirmed);
    // Not asked now, since it refused us before: the same, unless a redirect led to another site.
    const unasked = {
      access: "blocked_waf" as const,
      status: 403,
      body: "",
      notAsked: true as const,
    };
    expect(checkPage(wall(unasked))).toEqual(confirmed);
    expect(checkPage(wall({ ...unasked, finalUrl: "https://parked.example/" })).verdict).toBe(
      "unreadable",
    );
    // Not without the government's own link, not for a bare vendor homepage, not for a 404 or a
    // timeout, and a tax lookup never.
    expect(checkPage(wall({ ownSiteLink: false, status: 403, body: "" })).verdict).toBe(
      "unreadable",
    );
    expect(checkPage(wall({ url: "https://library.municode.com/", status: 403 })).verdict).not.toBe(
      "confirmed",
    );
    expect(checkPage(wall({ status: 404 })).verdict).toBe("rejected");
    expect(checkPage(wall({ access: "no_answer", status: 0, body: "" })).verdict).toBe(
      "unreadable",
    );
    expect(
      checkPage(
        wall({ category: "budget_finance", url: "https://bsaonline.com/?uid=1", status: 403 }),
      ).verdict,
    ).not.toBe("confirmed");
  });

  it("rejects a missing page and a soft 404", () => {
    expect(checkPage(page({ status: 404 }))).toEqual({ verdict: "rejected", reason: "not_found" });
    expect(
      checkPage(
        page({ body: `<title>Page not found</title><h1>404</h1><p>${"x ".repeat(80)}</p>` }),
      ),
    ).toEqual({ verdict: "rejected", reason: "soft_404" });
  });

  it("never judges what it could not read", () => {
    expect(checkPage(page({ access: "blocked_waf", status: 0, body: "" }))).toEqual({
      verdict: "unreadable",
      reason: "blocked",
    });
    expect(checkPage(page({ access: "blocked_robots", body: "" })).reason).toBe("blocked_robots");
    expect(checkPage(page({ access: "unreachable", body: "" })).reason).toBe("unreachable");
    expect(checkPage(page({ status: 403 })).reason).toBe("blocked");
    expect(checkPage(page({ status: 503 })).reason).toBe("server_error");
    expect(checkPage(page({ contentType: "application/pdf" })).reason).toBe("not_html");
    // A scripted shell with a neutral title: nothing to read.
    expect(
      checkPage(page({ body: "<title>Documents</title><div id=app>Loading…</div>" })).reason,
    ).toBe("empty_page");
  });
});

describe("isVendorPage", () => {
  it("trusts a portal that names one government, not a bare vendor homepage or a tax lookup", () => {
    expect(isVendorPage("meetings", "https://toledo.legistar.com/Calendar.aspx")).toBe(true);
    expect(isVendorPage("public_records", "https://niles.nextrequest.com/")).toBe(true);
    expect(isVendorPage("ordinances_code", "http://ecode360.com/PO2986")).toBe(true);
    // A state voter portal is not this government's election office.
    expect(isVendorPage("elections", "https://myvote.wi.gov/en-us/")).toBe(false);
    expect(isVendorPage("permits_licensing", "https://us.cloudpermit.com/")).toBe(false);
    expect(isVendorPage("budget_finance", "https://gworks.com/")).toBe(false);
    expect(isVendorPage("ordinances_code", "https://library.municode.com/")).toBe(false);
    // BS&A Online is a tax and utility lookup: a Girard MI "Tax Information" link is no budget.
    expect(isVendorPage("budget_finance", "https://bsaonline.com/?uid=985")).toBe(false);
    expect(isVendorPage("permits_licensing", "https://bsaonline.com/?uid=985")).toBe(false);
  });
});

describe("parseVerifyReports", () => {
  const report = (over: Record<string, unknown> = {}) => ({
    location_id: 1,
    access: "ok",
    fetched_at: "2026-10-14T05:00:00Z",
    status: 200,
    final_url: "https://union.gov/agendas",
    content_type: "text/html",
    body: AGENDAS,
    ...over,
  });

  it("accepts a well-formed request and refuses bad ones", () => {
    expect(parseVerifyReports({ via: "container", reports: [report()] }).ok).toBe(true);
    for (const bad of [
      { via: "container", reports: [] },
      { reports: [report()] },
      { via: "c", reports: [report({ access: "great" })] },
      { via: "c", reports: [report({ location_id: "1" })] },
      { via: "c", reports: [report({ fetched_at: "yesterday" })] },
      { via: "c", reports: Array.from({ length: MAX_VERIFY_REPORTS + 1 }, () => report()) },
      { via: "c", reports: [report({ tenant_found: "no" })] },
      { via: "c", reports: [report({ home_echo: "yes" })] },
    ])
      expect(parseVerifyReports(bad)).toMatchObject({ ok: false });
  });

  it("carries the vendor API's tenant answer when the script probed it", () => {
    const tenants = (r: Record<string, unknown>) => {
      const p = parseVerifyReports({ via: "c", reports: [report(r)] });
      return p.ok ? p.reports[0]?.tenantFound : "refused";
    };
    expect(tenants({ tenant_found: false })).toBe(false);
    expect(tenants({ tenant_found: true })).toBe(true);
    expect(tenants({})).toBeNull();
    expect(tenants({ tenant_found: null })).toBeNull();
  });

  it("carries the homepage-echo answer when the script compared the two", () => {
    const echo = (r: Record<string, unknown>) => {
      const p = parseVerifyReports({ via: "c", reports: [report(r)] });
      return p.ok ? p.reports[0]?.homeEcho : "refused";
    };
    expect(echo({ home_echo: true })).toBe(true);
    expect(echo({ home_echo: false })).toBe(false);
    expect(echo({})).toBeNull();
  });
});

function mockBucket() {
  const puts: { key: string; meta: Record<string, string> | undefined }[] = [];
  const bucket = {
    put: (key: string, _body: string, opts?: { customMetadata?: Record<string, string> }) => {
      puts.push({ key, meta: opts?.customMetadata });
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

async function withPending() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Union Township", status: "found", population: 5000 },
    { id: "2", name: "Sharon Township", status: "found", population: 700, state: "OH" },
  ]);
  const site = (gid: string, cid: number, url: string) => {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid, url);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      )
      .all(url, cid, gid);
  };
  site("1", 11, "https://union.gov/");
  site("2", 22, "https://sharon.gov/");
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (99, '2', 'https://sharon.org/', 'manual', '2026-10-02', 'accepted')`,
    )
    .all();
  const loc = (gid: string, cid: number, category: string, url: string) =>
    Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, found_at) VALUES (?, ?, ?, ?, 'own_site', 'strong_label', '2026-10-14')
           RETURNING id`,
        )
        .get(gid, cid, category, url)?.id,
    );
  const meetings = loc("1", 11, "meetings", "https://union.gov/agendas");
  const budget = loc("1", 11, "budget_finance", "https://union.gov/budget");
  const other = loc("2", 22, "meetings", "https://sharon.gov/agendas");
  return { db, sqlite, meetings, budget, other };
}

const rep = (locationId: number, over: Record<string, unknown> = {}) => ({
  locationId,
  access: "ok" as const,
  fetchedAt: "2026-10-14T05:00:00.000Z",
  status: 200,
  finalUrl: "https://union.gov/agendas",
  contentType: "text/html",
  body: AGENDAS,
  ...over,
});

describe("verifyQueue", () => {
  it("gives a page that asks for a minute between requests to nobody but who asks for those", async () => {
    const { db, sqlite, meetings } = await withPending();
    const url = "http://uniontown.iqm2.com/Citizens/Default.aspx";
    sqlite.prepare(`UPDATE essential_locations SET url = ? WHERE id = ?`).all(url, meetings);
    expect((await verifyQueue(db)).map((l) => l.url)).not.toContain(url);
    expect(await verifyQueue(db)).toHaveLength(2);
    expect(await verifyQueue(db, { reader: "worker" })).toHaveLength(2);
    expect((await verifyQueue(db, { slowSites: true })).map((l) => l.url)).toEqual([url]);
  });
  it("lists pending locations of current websites, most populous first, with filters", async () => {
    const { db, sqlite, meetings } = await withPending();
    expect((await verifyQueue(db)).map((l) => l.government_id)).toEqual(["1", "1", "2"]);
    expect((await verifyQueue(db, { state: "OH" })).map((l) => l.government_id)).toEqual(["2"]);
    expect((await verifyQueue(db, { category: "budget_finance" })).map((l) => l.url)).toEqual([
      "https://union.gov/budget",
    ]);
    sqlite
      .prepare(
        `UPDATE essential_locations SET verdict = 'confirmed', verified_at = '2026-10-14' WHERE id = ?`,
      )
      .all(meetings);
    expect(await verifyQueue(db)).toHaveLength(2);
    // A confirmed location sent back for a recheck (verified_at cleared) is served again.
    sqlite.prepare(`UPDATE essential_locations SET verified_at = NULL WHERE id = ?`).all(meetings);
    expect(await verifyQueue(db)).toHaveLength(3);
    sqlite
      .prepare(`UPDATE essential_locations SET verified_at = '2026-10-14' WHERE id = ?`)
      .all(meetings);
    // Lane A withdraws a website: its locations leave the queue.
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 99 WHERE government_id = '2'`)
      .all();
    expect((await verifyQueue(db)).map((l) => l.government_id)).toEqual(["1"]);
  });
});

describe("recordVerifications: a vendor tenant that does not exist", () => {
  it("rejects it as not_found and logs the API's answer", async () => {
    const { db, sqlite } = await withPending();
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, found_at) VALUES ('1', 11, 'meetings',
             'https://zzqxnotreal.portal.civicclerk.com/', 'vendor', 'research', '2026-11-29')
           RETURNING id`,
        )
        .get()?.id,
    );
    const spa = '<title>Public Portal • CivicClerk</title><div id="root"></div>';
    const r = rep(id, {
      finalUrl: "https://zzqxnotreal.portal.civicclerk.com/",
      body: spa,
      tenantFound: false,
    });
    const { bucket, puts } = mockBucket();
    expect(await recordVerifications(db, bucket, [r], "test")).toMatchObject({ rejected: 1 });
    // The stored evidence carries the API's answer the verdict rests on.
    expect(puts[0]?.meta).toMatchObject({ tenant_found: "false" });
    expect(sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(id)).toEqual({
      verdict: "rejected",
    });
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).toMatchObject({ reason: "not_found", tenant_found: false });
  });

  it("rejects a homepage echo and keeps the comparison beside the evidence", async () => {
    const { db, sqlite, meetings } = await withPending();
    const r = rep(meetings, { body: `<title>Union</title><h1>Agendas</h1>`, homeEcho: true });
    const { bucket, puts } = mockBucket();
    expect(await recordVerifications(db, bucket, [r], "test")).toMatchObject({ rejected: 1 });
    expect(puts[0]?.meta).toMatchObject({ home_echo: "true" });
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).toMatchObject({ reason: "soft_404", home_echo: true });
  });
});

describe("recordVerifications: a rendered budget page (tasks/odw-budget-rendered-check)", () => {
  const office = (content: string) =>
    `<title>Treasurer | Union</title><h1>Treasurer</h1><p>${"The treasurer manages the township budget and taxes. ".repeat(4)}</p>${content}`;

  it("confirms on the rendered copy's budget link and keeps the copy beside the raw page", async () => {
    const { db, sqlite, budget } = await withPending();
    const r = rep(budget, {
      finalUrl: "https://union.gov/budget",
      body: office(`<div id="books"></div>`),
      renderedBody: office(`<a href="/files/2026-adopted-budget.pdf">2026 Adopted Budget</a>`),
    });
    const { bucket, puts } = mockBucket();
    expect(await recordVerifications(db, bucket, [r], "test")).toMatchObject({ confirmed: 1 });
    expect(puts).toHaveLength(2);
    expect(puts[1]?.key).toBe(renderedKey(puts[0]!.key));
    expect(puts[1]?.key).toMatch(/-rendered\.html$/);
    expect(puts[0]?.meta).toMatchObject({ rendered_r2_key: puts[1]?.key });
    expect(puts[1]?.meta).toMatchObject({
      rendered_from: puts[0]?.key,
      location_id: String(budget),
    });
    const row = sqlite
      .prepare(`SELECT verdict, evidence_r2_key FROM essential_locations WHERE id = ?`)
      .get(budget) as { verdict: string; evidence_r2_key: string };
    expect(row).toEqual({ verdict: "confirmed", evidence_r2_key: puts[0]?.key });
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).toMatchObject({ rendered_documents: 1 });
  });

  it("rejects when the rendered copy links nothing either, and logs that it looked", async () => {
    const { db, sqlite, budget } = await withPending();
    const body = office(`<a href="/tax-bills.pdf">2026 Tax Bills</a>`);
    const r = rep(budget, { finalUrl: "https://union.gov/budget", body, renderedBody: body });
    const { bucket } = mockBucket();
    expect(await recordVerifications(db, bucket, [r], "test")).toMatchObject({ rejected: 1 });
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).toMatchObject({
      reason: "budget_office_no_documents",
      rendered_documents: 0,
    });
  });

  it("logs nothing about rendering when no rendered copy was sent", async () => {
    const { db, sqlite, budget } = await withPending();
    const r = rep(budget, { finalUrl: "https://union.gov/budget", body: office("") });
    const { bucket, puts } = mockBucket();
    await recordVerifications(db, bucket, [r], "test");
    expect(puts).toHaveLength(1);
    const run = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { detail: string };
    expect(JSON.parse(run.detail)).not.toHaveProperty("rendered_documents");
  });
});

describe("locationsOnHost", () => {
  it("lists a host's locations and its subdomains', in id order, paged, nothing else", async () => {
    const { db, sqlite, meetings } = await withPending();
    const add = (url: string, verdict: string) =>
      Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, found_at, verdict)
             VALUES ('1', 11, 'meetings', ?, 'vendor', 'research', '2026-11-01', ?) RETURNING id`,
          )
          .get(url, verdict)?.id,
      );
    const a = add("https://union.legistar.com/Calendar.aspx", "confirmed");
    add("https://notlegistar.com/Calendar.aspx", "confirmed");
    add("https://union.gov/go?to=legistar.com", "confirmed");
    const c = add("https://Sharon.Legistar.com/", "confirmed");
    const pend = add("https://legistar.com/x", "pending");
    const all = await locationsOnHost(db, { host: "legistar.com" });
    expect(all.next).toBeNull();
    expect(all.items.map((l) => l.location_id)).toEqual([a, c, pend]);
    expect(all.items[0]).toMatchObject({ government_id: "1", current: 1, method: "research" });
    const confirmed = await locationsOnHost(db, { host: "legistar.com", verdict: "confirmed" });
    expect(confirmed.items.map((l) => l.location_id)).toEqual([a, c]);
    // One per page: the cursor resumes after the last row read, skipping non-matching rows.
    const p1 = await locationsOnHost(db, { host: "legistar.com", verdict: "confirmed", limit: 1 });
    expect(p1).toEqual({ items: [expect.objectContaining({ location_id: a })], next: a });
    const p2 = await locationsOnHost(db, {
      host: "legistar.com",
      verdict: "confirmed",
      limit: 1,
      afterId: a,
    });
    expect(p2.items.map((l) => l.location_id)).toEqual([c]);
    const p3 = await locationsOnHost(db, {
      host: "legistar.com",
      verdict: "confirmed",
      limit: 1,
      afterId: p2.next ?? 0,
    });
    expect(p3).toEqual({ items: [], next: null });
    // A withdrawn website: still listed, marked not current.
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 99 WHERE government_id = '1'`)
      .all();
    expect((await locationsOnHost(db, { host: "union.gov" })).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ location_id: meetings, current: 0 })]),
    );
  });

  it("hands a long scan of other hosts' rows back to the caller", async () => {
    const { db, sqlite } = await withPending();
    const ins = sqlite.prepare(
      `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
         host_kind, method, found_at, verdict)
       VALUES ('1', 11, 'meetings', ?, 'vendor', 'research', '2026-11-01', 'confirmed') RETURNING id`,
    );
    for (let i = 0; i < 25; i++) ins.get(`https://notlegistar.com/${i}`);
    const real = Number(ins.get("https://x.legistar.com/Calendar.aspx")?.id);
    const first = await locationsOnHost(db, { host: "legistar.com", limit: 1 });
    expect(first.items).toEqual([]);
    expect(first.next).not.toBeNull();
    const rest = await locationsOnHost(db, {
      host: "legistar.com",
      limit: 1,
      afterId: first.next ?? 0,
    });
    expect(rest.items.map((l) => l.location_id)).toEqual([real]);
  });

  it("parses the query and caps the page", () => {
    expect(parseHostQuery({ host: "Legistar.com", verdict: "confirmed", limit: "9999" })).toEqual({
      ok: true,
      host: "legistar.com",
      verdict: "confirmed",
      afterId: 0,
      limit: MAX_HOST_LOCATIONS,
    });
    for (const bad of [
      {},
      { host: "legistar" },
      { host: "%" },
      { host: "a.com/x" },
      { host: "a.com", verdict: "found" },
      { host: "a.com", after_id: "-1" },
      { host: "a.com", limit: "0" },
      { host: "a.com", limit: "x" },
    ])
      expect(parseHostQuery(bad).ok).toBe(false);
  });
});

describe("recordVerifications", () => {
  it("stores the page raw, judges the location and re-derives the government's essentials", async () => {
    const { db, sqlite, meetings, budget } = await withPending();
    const { bucket, puts } = mockBucket();
    const summary = await recordVerifications(
      db,
      bucket,
      [rep(meetings), rep(budget, { finalUrl: "https://union.gov/budget" })],
      "container",
    );
    // The budget page's text is about meetings: rejected.
    expect(summary).toEqual({
      checked: 2,
      skipped: 0,
      confirmed: 1,
      rejected: 1,
      unreadable: 0,
      noAnswer: 0,
    });
    expect(puts[0]!.key).toMatch(
      new RegExp(`^essentials/1/11/verify/20261014T050000Z/${meetings}-[0-9a-f]{24}\\.html$`),
    );
    expect(puts[0]!.meta).toMatchObject({ location_id: String(meetings), http_status: "200" });
    const rows = sqlite
      .prepare(
        `SELECT id, verdict, verified_at, evidence_r2_key FROM essential_locations ORDER BY id`,
      )
      .all();
    expect(rows[0]).toMatchObject({
      verdict: "confirmed",
      verified_at: "2026-10-14T05:00:00.000Z",
    });
    expect(rows[0]!.evidence_r2_key).toBe(puts[0]!.key);
    expect(rows[1]).toMatchObject({ verdict: "rejected" });
    const status = sqlite
      .prepare(`SELECT category, status, location_id FROM government_essentials ORDER BY category`)
      .all();
    expect(status).toContainEqual({ category: "meetings", status: "found", location_id: meetings });
    expect(status).toContainEqual({
      category: "budget_finance",
      status: "unresolved",
      location_id: null,
    });
    expect(
      sqlite.prepare(`SELECT status, detail FROM flow_runs WHERE flow = 'essentials_verify'`).all(),
    ).toHaveLength(2);
  });

  it("records an unreadable page without judging it, and skips judged or stale locations", async () => {
    const { db, sqlite, meetings, other } = await withPending();
    const { bucket, puts } = mockBucket();
    const blocked = rep(meetings, { access: "blocked_waf", status: 0, body: "" });
    expect(await recordVerifications(db, bucket, [blocked], "c")).toMatchObject({
      checked: 1,
      unreadable: 1,
    });
    expect(puts).toHaveLength(0);
    // Already judged: a second report changes nothing.
    expect(await recordVerifications(db, bucket, [rep(meetings)], "c")).toMatchObject({
      checked: 0,
      skipped: 1,
    });
    // Stale: lane A's website changed.
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 99 WHERE government_id = '2'`)
      .all();
    expect(await recordVerifications(db, bucket, [rep(other)], "c")).toMatchObject({ skipped: 1 });
    expect(await recordVerifications(db, bucket, [rep(9999)], "c")).toMatchObject({ skipped: 1 });
  });
});

describe("recordVerifications: the wrong-government guard", () => {
  const BUDGET = `<html><head><title>Finance | Adams County</title></head><body>
    <h1>Annual Budget</h1><p>${"The adopted budget and audited financial statements. ".repeat(8)}</p>
    <a href="/finance/2026-adopted-budget.pdf">2026 Adopted Budget</a>
    </body></html>`;

  /** Union Township (IN) with a budget page on Adams County's host, and the county itself. */
  async function seeded() {
    const s = await withPending();
    s.sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, population,
           updated_at) VALUES ('9', 'COUNTY OF ADAMS', 'county', 'IN', 'ADAMS', 1, 30000, '2026-10-01')`,
      )
      .all();
    const add = (category: string, url: string, label: string | null = null) =>
      Number(
        s.sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, label, found_at)
             VALUES ('1', 11, ?, ?, 'other_site', 'strong_label', ?, '2026-12-01') RETURNING id`,
          )
          .get(category, url, label)?.id,
      );
    return { ...s, add };
  }
  const verdictOf = (sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"], id: number) =>
    sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(id)?.verdict;
  const lastVerify = (sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"]) =>
    JSON.parse(
      String(
        sqlite
          .prepare(`SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
          .get()?.detail,
      ),
    ) as Record<string, unknown>;

  it("holds a county's budget page credited to a town as unreadable, with the signal logged", async () => {
    const { db, sqlite, add } = await seeded();
    const id = add("budget_finance", "https://co.adams.in.us/finance");
    const { bucket, puts } = mockBucket();
    const r = rep(id, { finalUrl: "https://co.adams.in.us/finance", body: BUDGET });
    expect(await recordVerifications(db, bucket, [r], "test")).toMatchObject({
      checked: 1,
      confirmed: 0,
      unreadable: 1,
    });
    expect(verdictOf(sqlite, id)).toBe("unreadable");
    expect(puts).toHaveLength(1);
    expect(lastVerify(sqlite)).toMatchObject({
      reason: "other_government",
      other_government: "county_site:co.adams.in.us",
    });
    const status = sqlite
      .prepare(`SELECT status FROM government_essentials WHERE category = 'budget_finance'`)
      .get();
    expect(status?.status).not.toBe("found");
  });

  it("rejects a town's meetings page that is its county's own", async () => {
    const { db, sqlite, add } = await seeded();
    sqlite.prepare(`UPDATE governments SET county_name = 'ADAMS' WHERE id = '1'`).all();
    sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, status, website_url, candidate_id, updated_at)
         VALUES ('9', 'found', 'https://co.adams.in.us/', NULL, '2026-12-01')`,
      )
      .all();
    const url = "https://co.adams.in.us/minutes";
    const page = (extra: string) => `<html><head><title>Agendas & Minutes</title></head><body>
      <h1>Agendas & Minutes</h1><p>${"County commissioners meeting minutes and agendas. ".repeat(8)}${extra}</p>
      <a href="/m/2026-10-01.pdf">Minutes</a></body></html>`;
    const { bucket } = mockBucket();
    const id = add("meetings", url);
    await recordVerifications(db, bucket, [rep(id, { finalUrl: url, body: page("") })], "t");
    expect(verdictOf(sqlite, id)).toBe("rejected");
    expect(lastVerify(sqlite)).toMatchObject({ reason: "meetings_county_page" });
    const named = add("meetings", `${url}/all`);
    const r = rep(named, { finalUrl: `${url}/all`, body: page("Union Township minutes") });
    await recordVerifications(db, bucket, [r], "t");
    expect(verdictOf(sqlite, named)).toBe("confirmed");
  });

  it("holds by our link's label alone when the vendor walls us", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, population,
           updated_at) VALUES ('8', 'CITY OF UNION', 'municipal', 'IN', 'ADAMS', 1, 900, '2026-10-01')`,
      )
      .all();
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, label, found_at) VALUES ('1', 11, 'ordinances_code',
             'https://ecode360.com/UN1234', 'vendor', 'vendor_link', 'City of Union Code', '2026-12-01')
           RETURNING id`,
        )
        .get()?.id,
    );
    const { bucket } = mockBucket();
    const walled = rep(id, {
      access: "blocked_waf",
      status: 0,
      body: "",
      finalUrl: "https://ecode360.com/UN1234",
    });
    expect(await recordVerifications(db, bucket, [walled], "test")).toMatchObject({
      unreadable: 1,
    });
    expect(lastVerify(sqlite)).toMatchObject({
      reason: "other_government",
      other_government: "title_other:CITY OF UNION",
    });
  });

  it("leaves the government's own page, and other categories, alone", async () => {
    const { db, sqlite, add } = await seeded();
    const own = add("budget_finance", "https://co.adams.in.us/townships/union/budget");
    // A county's elections page legitimately serves its towns: not guarded.
    const meetings = add("meetings", "https://co.adams.in.us/agendas");
    const { bucket } = mockBucket();
    const summary = await recordVerifications(
      db,
      bucket,
      [
        rep(own, { finalUrl: "https://co.adams.in.us/townships/union/budget", body: BUDGET }),
        rep(meetings, { finalUrl: "https://co.adams.in.us/agendas" }),
      ],
      "test",
    );
    expect(summary).toMatchObject({ confirmed: 2, unreadable: 0 });
    expect(verdictOf(sqlite, own)).toBe("confirmed");
    expect(verdictOf(sqlite, meetings)).toBe("confirmed");
  });

  it("lists held locations; a person's release confirms one and it is never held again", async () => {
    const { db, sqlite, add, budget } = await seeded();
    const id = add("budget_finance", "https://co.adams.in.us/finance");
    const { bucket } = mockBucket();
    const r = rep(id, { finalUrl: "https://co.adams.in.us/finance", body: BUDGET });
    await recordVerifications(db, bucket, [r], "test");
    expect(await heldLocations(db)).toEqual({
      items: [
        {
          location_id: id,
          government_id: "1",
          name: "Union Township",
          state: "IN",
          category: "budget_finance",
          url: "https://co.adams.in.us/finance",
          label: null,
          signal: "county_site:co.adams.in.us",
        },
      ],
      next: null,
    });
    expect((await heldLocations(db, { afterId: id })).items).toEqual([]);
    expect((await heldLocations(db, { limit: 1 })).next).toBe(id);
    // Only held locations are released: a pending one is skipped.
    expect(await releaseHeldLocations(db, [id, budget, 9999], "hand_check")).toEqual({
      released: 1,
      skipped: 2,
    });
    expect(verdictOf(sqlite, id)).toBe("confirmed");
    expect(verdictOf(sqlite, budget)).toBe("pending");
    expect(
      sqlite.prepare(`SELECT method, detail FROM flow_runs WHERE flow = 'essentials_review'`).get(),
    ).toMatchObject({ method: "hand_check" });
    expect((await heldLocations(db)).items).toEqual([]);
    // An unreadable location held for another reason (a wall) is not released.
    const walledId = add("budget_finance", "https://union.gov/budget-walled");
    await recordVerifications(
      db,
      bucket,
      [rep(walledId, { access: "blocked_waf", status: 0, body: "" })],
      "test",
    );
    expect(verdictOf(sqlite, walledId)).toBe("unreadable");
    expect(await releaseHeldLocations(db, [walledId], "hand_check")).toEqual({
      released: 0,
      skipped: 1,
    });
    // Released twice: nothing to do.
    expect(await releaseHeldLocations(db, [id], "hand_check")).toEqual({ released: 0, skipped: 1 });
    // Re-judged later (a rule change): the review stands.
    await requeueLocations(db, [id], "rule_change");
    expect(await recordVerifications(db, bucket, [r], "test")).toMatchObject({ confirmed: 1 });
    expect(verdictOf(sqlite, id)).toBe("confirmed");
  });
});

describe("vendor walls", () => {
  const walled = (id: number) => ({
    locationId: id,
    access: "blocked_waf" as const,
    fetchedAt: "2026-10-14T05:00:00.000Z",
    status: 0,
    finalUrl: "https://library.municode.com/oh/union/codes/code_of_ordinances",
    contentType: null,
    body: "",
  });

  async function seededVendor() {
    const s = await withPending();
    const insert = (method: string, url: string) =>
      Number(
        s.sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url, host_kind,
               vendor, method, found_at) VALUES ('1', 11, 'ordinances_code', ?, 'vendor', 'municode', ?, '2026-10-14')
             RETURNING id`,
          )
          .get(url, method)?.id,
      );
    const linked = insert(
      "vendor_link",
      "https://library.municode.com/oh/union/codes/code_of_ordinances",
    );
    return { ...s, linked, bare: insert("vendor_link", "https://library.municode.com/") };
  }

  const CRAWLED = "2026-10-13T08:00:00.000Z";
  const PREFIX = "essentials/1/11/20261013T080000Z/";
  /** The crawl that found every vendor link so far, and its stored pages: address to HTML. */
  function crawled(
    sqlite: Seeded["sqlite"],
    pages: Record<string, string>,
    status = 200,
    landed: Record<string, string> = {},
  ) {
    const crawl = sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched,
           evidence_r2_prefix, crawled_at) VALUES ('1', 11, 'ok', 2, ?, ?) RETURNING id`,
      )
      .get(PREFIX, CRAWLED) as { id: number };
    sqlite
      .prepare(
        `UPDATE essential_locations SET crawl_id = ?, found_on_url = 'https://union.gov/code'
         WHERE method = 'vendor_link'`,
      )
      .all(crawl.id);
    const objects = Object.keys(pages).map((_, i) => ({ key: `${PREFIX}${i}.html` }));
    const puts: string[] = [];
    const bucket = {
      put: (key: string) => Promise.resolve(void puts.push(key)),
      list: ({ prefix }: { prefix: string }) =>
        Promise.resolve({ objects: objects.filter((o) => o.key.startsWith(prefix)) }),
      get: (key: string) => {
        const [url, body] = Object.entries(pages)[objects.findIndex((o) => o.key === key)]!;
        return Promise.resolve({
          customMetadata: { url, final_url: landed[url] ?? url, http_status: String(status) },
          text: () => Promise.resolve(body),
        });
      },
    } as unknown as R2Bucket;
    return { bucket, puts };
  }
  type Seeded = Awaited<ReturnType<typeof seededVendor>>;
  const website = (sqlite: Seeded["sqlite"]) =>
    sqlite.prepare("SELECT website_url FROM government_websites WHERE candidate_id = 11").get()![
      "website_url"
    ] as string;
  const linkTo = (...urls: string[]) => urls.map((u) => `<a href="${u}">Code</a>`).join("");
  const MUNICODE = "https://library.municode.com/oh/union/codes/code_of_ordinances";
  const row = (sqlite: Seeded["sqlite"], id: number) =>
    sqlite
      .prepare("SELECT verdict, verified_at, evidence_r2_key FROM essential_locations WHERE id = ?")
      .get(id);
  const logged = (sqlite: Seeded["sqlite"]) =>
    JSON.parse(
      sqlite
        .prepare(
          "SELECT detail FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC LIMIT 1",
        )
        .get()!["detail"] as string,
    ) as Record<string, unknown>;

  it.each([
    ["walled now", {}],
    ["not asked, refused before", { status: 403, notAsked: true as const }],
    ["a wall with a page of its own", { status: 403, body: "<title>Denied</title>" }],
  ])("confirms a vendor's portal by the stored page that links to it: %s", async (_, over) => {
    const { db, sqlite, linked } = await seededVendor();
    const { bucket, puts } = crawled(sqlite, {
      "https://union.gov/": linkTo(MUNICODE),
      "https://union.gov/code": linkTo(`${MUNICODE}/`),
    });
    expect(
      await recordVerifications(db, bucket, [{ ...walled(linked), ...over }], "cron"),
    ).toMatchObject({ checked: 1, confirmed: 1 });
    // Dated by our reading of the government's page; the vendor's page has no stored copy.
    expect(row(sqlite, linked)).toEqual({
      verdict: "confirmed",
      verified_at: CRAWLED,
      evidence_r2_key: null,
    });
    expect(puts).toEqual([]);
    expect(logged(sqlite)).toMatchObject({
      reason: "vendor_page_blocked",
      link_page: { key: `${PREFIX}1.html`, url: "https://union.gov/code", readAt: CRAWLED },
    });
  });

  it("confirms nothing without that page: no crawl, no such link, or an error page", async () => {
    for (const [pages, status] of [
      [{}, 200],
      [{ "https://union.gov/code": linkTo("https://library.municode.com/oh/other/codes") }, 200],
      [{ "https://union.gov/code": linkTo(MUNICODE) }, 404],
    ] as const) {
      const { db, sqlite, linked } = await seededVendor();
      const { bucket } = crawled(sqlite, pages, status);
      await recordVerifications(db, bucket, [walled(linked)], "cron");
      expect(row(sqlite, linked)).toMatchObject({ verdict: "unreadable" });
      expect(logged(sqlite)).toMatchObject({ reason: "blocked" });
    }
    const { db, sqlite, linked } = await seededVendor();
    await recordVerifications(db, mockBucket().bucket, [walled(linked)], "cron");
    expect(row(sqlite, linked)).toMatchObject({ verdict: "unreadable" });
  });

  it("takes no page the site redirected to somebody else's, but its frames and its new address", async () => {
    const county = { "https://union.gov/code": "https://county.example/code" };
    const clerk = { "https://union.gov/code": "https://clerk.union.gov/code" };
    const moved = { ...county, "https://union.gov/": "https://county.example/" };
    for (const [page, landed, verdict] of [
      ["https://union.gov/code", county, "unreadable"],
      ["https://union.gov/code", moved, "confirmed"],
      ["https://union.gov/code", clerk, "confirmed"],
      ["https://frame.example/main.html", {}, "confirmed"],
    ] as const) {
      const { db, sqlite, linked } = await seededVendor();
      // The candidate's address is not where the website is.
      sqlite.exec(
        "UPDATE website_candidates SET url = 'union.gov/government/page.php' WHERE id = 11",
      );
      const { bucket } = crawled(
        sqlite,
        { [website(sqlite)]: "<p>Home</p>", [page]: linkTo(MUNICODE) },
        200,
        landed,
      );
      await recordVerifications(db, bucket, [walled(linked)], "cron");
      expect(row(sqlite, linked), page).toMatchObject({ verdict });
    }
  });

  it("uses the website's latest crawl for a link the standard check found", async () => {
    const { db, sqlite, linked } = await seededVendor();
    const { bucket } = crawled(sqlite, { "https://union.gov/code": linkTo(MUNICODE) });
    // A later crawl that got no page says nothing.
    sqlite.exec(`UPDATE essential_locations SET crawl_id = NULL;
      INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched,
        evidence_r2_prefix, crawled_at) VALUES ('1', 11, 'unreachable', 0, 'essentials/1/11/x/', '2026-12-01')`);
    await recordVerifications(db, bucket, [walled(linked)], "cron");
    expect(row(sqlite, linked)).toMatchObject({ verdict: "confirmed", verified_at: CRAWLED });
  });

  it("rejudges by the last check, and not where a redirect led to another site", async () => {
    const { db, sqlite, linked } = await seededVendor();
    const { bucket } = crawled(sqlite, { "https://union.gov/code": linkTo(MUNICODE) });
    const parked = { ...walled(linked), notAsked: true as const };
    await recordVerifications(
      db,
      bucket,
      [{ ...parked, finalUrl: "https://parked.example/" }],
      "cron",
    );
    expect(await rejudgeWalledVendorLocations(db, bucket, { reason: "r" })).toMatchObject({
      confirmed: 0,
    });
    const log = (reason: string) =>
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at) VALUES ('essentials_verify',
             '1', 'unreadable', json_object('location_id', ?, 'reason', ?), '2026-12-24')`,
        )
        .all(linked, reason);
    log("blocked");
    log("empty_page");
    expect(await rejudgeWalledVendorLocations(db, bucket, { reason: "r" })).toMatchObject({
      confirmed: 0,
    });
    log("blocked");
    expect(await rejudgeWalledVendorLocations(db, bucket, { reason: "r" })).toMatchObject({
      confirmed: 1,
    });
  });

  it("a recheck never holds an opened page by its address alone", async () => {
    const { db, sqlite, linked } = await seededVendor();
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, population,
           updated_at) SELECT '9', 'COUNTY OF ADAMS', 'county', state, 'ADAMS', 1, 30000, '2026-10-01'
         FROM governments WHERE id = '1'`,
      )
      .all();
    const { bucket } = crawled(sqlite, {});
    sqlite
      .prepare(
        `UPDATE essential_locations SET url = 'https://library.municode.com/in/adams_county/codes/code',
           verdict = 'confirmed', verified_at = '2026-10-20', evidence_r2_key = 'own.html' WHERE id = ?`,
      )
      .all(linked);
    await requeueLocations(db, [linked], "rule_change");
    await recordVerifications(db, bucket, [{ ...walled(linked), notAsked: true }], "cron");
    expect(row(sqlite, linked)).toEqual({
      ...{ verdict: "confirmed", verified_at: "2026-10-20", evidence_r2_key: "own.html" },
    });
  });

  it("a recheck that meets the wall leaves a page we once opened as it was", async () => {
    const { db, sqlite, linked } = await seededVendor();
    const { bucket } = crawled(sqlite, { "https://union.gov/code": linkTo(MUNICODE) });
    const before = { verdict: "confirmed", verified_at: "2026-10-20", evidence_r2_key: "own.html" };
    sqlite
      .prepare(
        "UPDATE essential_locations SET verdict = 'confirmed', verified_at = '2026-10-20', evidence_r2_key = 'own.html' WHERE id = ?",
      )
      .all(linked);
    await requeueLocations(db, [linked], "rule_change");
    await recordVerifications(db, bucket, [{ ...walled(linked), notAsked: true }], "cron");
    expect(row(sqlite, linked)).toEqual(before);
  });

  it("writes the refusal down although the page cannot be kept", async () => {
    const { db, sqlite, linked } = await seededVendor();
    const broken = { put: () => Promise.reject(new Error("r2")) } as unknown as R2Bucket;
    const report = { ...walled(linked), status: 200, wallBody: "<p>captcha</p>" };
    await expect(recordVerifications(db, broken, [report], "container")).rejects.toThrow("r2");
    expect(
      sqlite.prepare(`SELECT status, detail FROM flow_runs WHERE flow = 'site_refusal'`).all(),
    ).toEqual([
      { status: "refused", detail: expect.stringContaining('"http_status":200') as string },
    ]);
  });

  it("keeps the page it called a block, named in the log and never as the evidence", async () => {
    const { db, sqlite, linked } = await seededVendor();
    const { bucket, puts } = crawled(sqlite, { "https://union.gov/code": linkTo(MUNICODE) });
    const page = `<title>Portal</title><div class="captcha"></div>${"x".repeat(MAX_WALL_BODY_CHARS)}`;
    const parsed = parseVerifyReports({
      via: "container",
      reports: [
        {
          location_id: linked,
          access: "blocked_waf",
          fetched_at: "2026-10-14T05:00:00.000Z",
          status: 200,
          final_url: walled(linked).finalUrl,
          body: "",
          wall_body: page,
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordVerifications(db, bucket, parsed.reports, "container");
    expect(puts).toHaveLength(1);
    expect(puts[0]!).toMatch(/\/verify\/20261014T050000Z\/\d+-[0-9a-f]{24}\.wall\.html$/);
    expect(
      sqlite
        .prepare(`SELECT verdict, evidence_r2_key FROM essential_locations WHERE id = ?`)
        .get(linked),
    ).toEqual({ verdict: "confirmed", evidence_r2_key: null });
    const stored = {
      get: (key: string) =>
        Promise.resolve(key === puts[0]! ? { text: () => Promise.resolve("as stored") } : null),
    } as unknown as R2Bucket;
    expect(await readStoredLocation(db, stored, linked)).toMatchObject({
      id: linked,
      verdict: "confirmed",
      page: null,
      blocked: { served_for: "page", http_status: 200, page: "as stored" },
    });
    expect(await readStoredLocation(db, stored, 9999)).toBeNull();
  });

  it("keeps no page of a site it did not ask, nor of an address carrying an email", async () => {
    const { db, linked, bare } = await seededVendor();
    const { bucket, puts } = mockBucket();
    await recordVerifications(
      db,
      bucket,
      [
        { ...walled(linked), notAsked: true as const, wallBody: "x" },
        { ...walled(bare), wallBody: "x", finalUrl: "https://v.example/?login_hint=a@b.example" },
      ],
      "c",
    );
    expect(puts).toHaveLength(0);
    const refused = {
      fetched_at: "2026-10-14T05:00:00.000Z",
      status: 200,
      final_url: "https://a.example/",
      body: "",
    };
    for (const over of [{ access: "ok" }, { access: "blocked_waf", asked: false }])
      expect(
        parseVerifyReports({
          via: "c",
          reports: [{ location_id: 1, ...refused, ...over, wall_body: "x" }],
        }).ok,
      ).toBe(false);
  });

  it("does not rejudge a portal whose redirect led to a page robots.txt closes", async () => {
    const { db, sqlite, linked } = await seededVendor();
    const { url } = sqlite
      .prepare(`SELECT url FROM essential_locations WHERE id = ?`)
      .get(linked) as { url: string };
    const closed = (finalUrl: string) => ({
      locationId: linked,
      access: "blocked_robots" as const,
      fetchedAt: "2026-12-23T12:00:00Z",
      status: 0,
      finalUrl,
      contentType: null,
      body: "",
    });
    const { bucket } = crawled(sqlite, { "https://union.gov/code": linkTo(url) });
    await recordVerifications(db, bucket, [closed("https://parked.example/")], "cron");
    expect(await rejudgeWalledVendorLocations(db, bucket, { reason: "r" })).toMatchObject({
      confirmed: 0,
    });
    // The vendor's own address closed: the government's link still stands for it.
    sqlite.prepare(`UPDATE essential_locations SET verdict = 'pending' WHERE id = ?`).all(linked);
    expect(await recordVerifications(db, bucket, [closed(url)], "cron")).toMatchObject({
      confirmed: 1,
    });
  });

  it("rejudges locations already stuck unreadable behind a wall, only the qualifying ones, paged", async () => {
    const { db, sqlite, linked, bare, meetings } = await seededVendor();
    // Verified before the rule existed: unreadable with the reason 'blocked'.
    for (const id of [linked, bare, meetings]) {
      sqlite.prepare(`UPDATE essential_locations SET verdict = 'unreadable' WHERE id = ?`).all(id);
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
           VALUES ('essentials_verify', '1', 'unreadable', json_object('location_id', ?, 'reason', 'blocked'), '2026-10-14')`,
        )
        .all(id);
    }
    const { bucket } = crawled(sqlite, { "https://union.gov/code": linkTo(MUNICODE) });
    expect(await rejudgeWalledVendorLocations(db, bucket, { reason: "r", dryRun: true })).toEqual({
      confirmed: 1,
      skipped: 1,
      next: null,
    });
    expect(row(sqlite, linked)).toMatchObject({ verdict: "unreadable" });
    // Paged one row at a time: the portal naming the government qualifies; the bare vendor homepage
    // is offered once and stays; the meetings location is not a vendor_link and is never offered.
    const first = await rejudgeWalledVendorLocations(db, bucket, {
      reason: "vendor_wall_rule",
      limit: 1,
    });
    expect(first).toEqual({ confirmed: 1, skipped: 0, next: linked });
    expect(row(sqlite, linked)).toMatchObject({ verdict: "confirmed", verified_at: CRAWLED });
    expect(logged(sqlite)).toMatchObject({ asked: false, link_page: { readAt: CRAWLED } });
    const second = await rejudgeWalledVendorLocations(db, bucket, {
      reason: "vendor_wall_rule",
      afterId: linked,
      limit: 1,
    });
    expect(second).toEqual({ confirmed: 0, skipped: 1, next: bare });
    expect(
      await rejudgeWalledVendorLocations(db, bucket, {
        reason: "vendor_wall_rule",
        afterId: bare,
        limit: 1,
      }),
    ).toEqual({ confirmed: 0, skipped: 0, next: null });
    const verdicts = sqlite
      .prepare(`SELECT id, verdict FROM essential_locations WHERE id IN (?, ?, ?) ORDER BY id`)
      .all(meetings, linked, bare);
    expect(Object.fromEntries(verdicts.map((v) => [v.id, v.verdict]))).toEqual({
      [meetings]: "unreadable",
      [linked]: "confirmed",
      [bare]: "unreadable",
    });
    expect(
      sqlite
        .prepare(
          `SELECT status FROM government_essentials WHERE government_id = '1' AND category = 'ordinances_code'`,
        )
        .get(),
    ).toEqual({ status: "found" });
  });

  it("does not rejudge a walled neighbour's tenant into confirmed (the wrong-government guard)", async () => {
    const { db, sqlite } = await seededVendor();
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id, population,
           updated_at) VALUES ('9', 'COUNTY OF ADAMS', 'county', 'IN', 'ADAMS', 1, 30000, '2026-10-01')`,
      )
      .all();
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, vendor, method, found_at, verdict) VALUES ('1', 11, 'ordinances_code',
             'https://library.municode.com/in/adams_county/codes/code', 'vendor', 'municode',
             'vendor_link', '2026-10-14', 'unreadable') RETURNING id`,
        )
        .get()?.id,
    );
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
         VALUES ('essentials_verify', '1', 'unreadable', json_object('location_id', ?, 'reason', 'blocked'), '2026-10-14')`,
      )
      .all(id);
    const { bucket } = crawled(sqlite, {
      "https://union.gov/code": linkTo("https://library.municode.com/in/adams_county/codes/code"),
    });
    expect(await rejudgeWalledVendorLocations(db, bucket, { reason: "r" })).toMatchObject({
      confirmed: 0,
      skipped: 1,
    });
    expect(sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(id)).toEqual({
      verdict: "unreadable",
    });
  });

  it("never confirms a walled sign-in link, and keeps no copy of a page at a private address", async () => {
    const { db, sqlite } = await seededVendor();
    const insert = (url: string) =>
      Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url, host_kind,
               vendor, method, found_at) VALUES ('1', 11, 'ordinances_code', ?, 'vendor', 'ecode360', 'vendor_link', '2026-10-14')
             RETURNING id`,
          )
          .get(url)?.id,
      );
    const login = insert("https://ecode360.com/login/confirmed/jane.doe@example.net/UN1234");
    sqlite.prepare(`UPDATE essential_locations SET verdict = 'unreadable' WHERE id = ?`).all(login);
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
         VALUES ('essentials_verify', '1', 'unreadable', json_object('location_id', ?, 'reason', 'blocked'), '2026-10-14')`,
      )
      .all(login);
    const stored = crawled(sqlite, {
      "https://union.gov/code": linkTo(
        "https://ecode360.com/login/confirmed/jane.doe@example.net/UN1234",
      ),
    });
    await rejudgeWalledVendorLocations(db, stored.bucket, { reason: "vendor_wall_rule" });
    expect(
      sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(login),
    ).toEqual({ verdict: "unreadable" });

    const pending = insert("https://ecode360.com/UN1234?token=abc");
    const { bucket, puts } = mockBucket();
    const r = await recordVerifications(
      db,
      bucket,
      [{ ...walled(pending), access: "ok", status: 200, body: "<title>Code</title>" }],
      "c",
    );
    expect(r).toMatchObject({ checked: 1, rejected: 1 });
    expect(puts).toEqual([]);
    expect(
      sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(pending),
    ).toEqual({ verdict: "rejected" });

    // A sign-in redirect that carries an email: rejected, and nothing kept.
    const redirected = insert("https://library.municode.com/oh/union/codes/code");
    const second = await recordVerifications(
      db,
      bucket,
      [
        {
          ...walled(redirected),
          access: "ok",
          status: 200,
          finalUrl: "https://idp.example.net/authorize?login_hint=jane.doe@example.net",
          body: "<title>Sign in</title>",
        },
      ],
      "c",
    );
    expect(second).toMatchObject({ checked: 1, rejected: 1 });
    expect(puts).toEqual([]);
  });

  it("never hands a refused address out for fetching, nor requeues one", async () => {
    const { db, sqlite } = await seededVendor();
    const insert = (url: string, verdict: string) =>
      Number(
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url, host_kind,
               method, verdict, found_at) VALUES ('1', 11, 'permits_licensing', ?, 'vendor', 'vendor_link', ?, '2026-10-14')
             RETURNING id`,
          )
          .get(url, verdict)?.id,
      );
    const login = insert("https://us.cloudpermit.com/gov/login", "pending");
    const queued = (await verifyQueue(db, { limit: 200 })).map((q) => q.location_id);
    expect(queued).not.toContain(login);
    // Refused rows at the top of the order do not starve the queue: the next page is read.
    const refused = [2, 3, 4].map((n) => insert(`https://x.gov/login${n}`, "pending"));
    const fresh = insert("https://x.gov/permits", "pending");
    const one = (await verifyQueue(db, { limit: 1, category: "permits_licensing" })).map(
      (q) => q.location_id,
    );
    expect(one).toEqual([fresh]);
    expect(refused.some((id) => one.includes(id))).toBe(false);
    const judged = insert("https://aca-prod.accela.com/UNION/Login.aspx", "confirmed");
    expect(await requeueLocations(db, [judged], "x")).toEqual({ requeued: 0, skipped: 1 });
    expect(await rejectLocations(db, [judged], "x")).toEqual({ rejected: 1, skipped: 0 });
  });
});

describe("no-answer attempts", () => {
  const noAnswer = (id: number, at = "2026-10-14T05:00:00.000Z") => ({
    locationId: id,
    access: "no_answer" as const,
    fetchedAt: at,
    status: 0,
    finalUrl: "https://union.gov/agendas",
    contentType: null,
    body: "",
  });

  it("logs an attempt and leaves the location pending, giving up on the third", async () => {
    const { db, sqlite, meetings } = await withPending();
    const { bucket, puts } = mockBucket();
    for (const attempt of [1, 2]) {
      expect(await recordVerifications(db, bucket, [noAnswer(meetings)], "c")).toMatchObject({
        checked: 0,
        noAnswer: 1,
        unreadable: 0,
      });
      expect(
        sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(meetings),
      ).toEqual({ verdict: "pending" });
      expect(
        sqlite
          .prepare(
            `SELECT COUNT(*) n FROM flow_runs WHERE flow = 'essentials_verify' AND status = 'no_answer'`,
          )
          .get(),
      ).toEqual({ n: attempt });
    }
    expect(await recordVerifications(db, bucket, [noAnswer(meetings)], "c")).toMatchObject({
      noAnswer: 1,
      unreadable: 1,
    });
    expect(
      sqlite
        .prepare(`SELECT verdict, verified_at FROM essential_locations WHERE id = ?`)
        .get(meetings),
    ).toEqual({ verdict: "unreadable", verified_at: "2026-10-14T05:00:00.000Z" });
    expect(puts).toHaveLength(0);
    const reasons = sqlite
      .prepare(
        `SELECT json_extract(detail, '$.reason') reason FROM flow_runs WHERE status = 'unreadable'`,
      )
      .all();
    expect(reasons).toEqual([{ reason: "no_answer" }]);
    // A judged location takes no more attempts.
    expect(await recordVerifications(db, bucket, [noAnswer(meetings)], "c")).toMatchObject({
      skipped: 1,
      noAnswer: 0,
    });
  });

  it("sorts locations that had no answer after every fresh one", async () => {
    const { db, budget, meetings, other } = await withPending();
    const { bucket } = mockBucket();
    expect((await verifyQueue(db)).map((l) => l.location_id)).toEqual([meetings, budget, other]);
    await recordVerifications(db, bucket, [noAnswer(meetings)], "c");
    // meetings (the most populous government's first location) had no answer: it sinks.
    expect((await verifyQueue(db)).map((l) => l.location_id)).toEqual([budget, other, meetings]);
  });

  it("is accepted by the request parser", () => {
    expect(
      parseVerifyReports({
        via: "c",
        reports: [
          {
            location_id: 1,
            access: "no_answer",
            fetched_at: "2026-10-14T05:00:00Z",
            status: 0,
            final_url: "https://x.gov/",
            body: "",
          },
        ],
      }).ok,
    ).toBe(true);
  });
});

describe("requeueLocations", () => {
  it("sends a confirmed location back for a recheck, still published; others back to pending", async () => {
    const { db, sqlite, meetings, budget, other } = await withPending();
    const { bucket } = mockBucket();
    await recordVerifications(db, bucket, [rep(meetings)], "c");
    const before = sqlite
      .prepare(`SELECT verdict, verified_at, evidence_r2_key FROM essential_locations WHERE id = ?`)
      .get(meetings) as { verdict: string; verified_at: string; evidence_r2_key: string };
    expect(before.verdict).toBe("confirmed");
    const evidence = before.evidence_r2_key;
    const out = await requeueLocations(db, [meetings, budget, 9999], "vendor_rule");
    // budget was already pending, 9999 does not exist.
    expect(out).toEqual({ requeued: 1, skipped: 2 });
    // Still confirmed, evidence kept, only the verification date cleared: it stays published.
    expect(
      sqlite
        .prepare(
          `SELECT verdict, verified_at, evidence_r2_key FROM essential_locations WHERE id = ?`,
        )
        .get(meetings),
    ).toEqual({ verdict: "confirmed", verified_at: null, evidence_r2_key: evidence });
    expect(
      sqlite
        .prepare(
          `SELECT status, location_id FROM government_essentials WHERE government_id = '1' AND category = 'meetings'`,
        )
        .get(),
    ).toEqual({ status: "found", location_id: meetings });
    expect(
      sqlite
        .prepare(`SELECT method, detail FROM flow_runs WHERE flow = 'essentials_requeue'`)
        .all(),
    ).toEqual([
      {
        method: "vendor_rule",
        detail: JSON.stringify({
          location_id: meetings,
          was: "confirmed",
          verified_at: before.verified_at,
        }),
      },
    ]);
    expect((await verifyQueue(db)).map((l) => l.location_id)).toContain(meetings);
    // Already waiting for its recheck: not requeued twice.
    expect((await requeueLocations(db, [meetings], "again")).requeued).toBe(0);
    // A rejected location goes back to pending as before.
    sqlite
      .prepare(
        `UPDATE essential_locations SET verdict = 'rejected', verified_at = '2026-10-14' WHERE id = ?`,
      )
      .all(budget);
    expect((await requeueLocations(db, [budget], "x")).requeued).toBe(1);
    expect(
      sqlite
        .prepare(`SELECT verdict, verified_at FROM essential_locations WHERE id = ?`)
        .get(budget),
    ).toEqual({ verdict: "pending", verified_at: null });
    // A location of a website lane A has changed is not touched.
    await recordVerifications(db, bucket, [rep(other)], "c");
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 99 WHERE government_id = '2'`)
      .all();
    expect((await requeueLocations(db, [other], "x")).requeued).toBe(0);
  });

  describe("a recheck of a confirmed location (chief's ruling 2026-12-20)", () => {
    const rechecking = async () => {
      const w = await withPending();
      await recordVerifications(w.db, mockBucket().bucket, [rep(w.meetings)], "c");
      const v = (
        w.sqlite
          .prepare(`SELECT verified_at FROM essential_locations WHERE id = ?`)
          .get(w.meetings) as {
          verified_at: string;
        }
      ).verified_at;
      await requeueLocations(w.db, [w.meetings], "recheck");
      const state = () =>
        w.sqlite
          .prepare(
            `SELECT l.verdict, l.verified_at, e.status, e.location_id FROM essential_locations l
             JOIN government_essentials e ON e.government_id = l.government_id AND e.category = l.category
             WHERE l.id = ?`,
          )
          .get(w.meetings) as {
          verdict: string;
          verified_at: string | null;
          status: string;
          location_id: number;
        };
      const statuses = () =>
        (
          w.sqlite
            .prepare(`SELECT status FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id`)
            .all() as { status: string }[]
        ).map((r) => r.status);
      return { ...w, verifiedAt: v, state, statuses };
    };
    const blocked = (id: number) => rep(id, { access: "blocked_waf", status: 403, body: "" });

    it.each([
      ["no answer", (id: number) => rep(id, { access: "no_answer", status: 0, body: "" })],
      ["a server error", (id: number) => rep(id, { status: 503, body: "" })],
    ])(
      "keeps it published through %s, then leaves it confirmed after MAX_VERIFY_TRIES",
      async (_n, answer) => {
        const w = await rechecking();
        for (let i = 1; i <= MAX_VERIFY_TRIES; i++) {
          const sum = await recordVerifications(
            w.db,
            mockBucket().bucket,
            [answer(w.meetings)],
            "cron",
          );
          expect(sum).toMatchObject({ unreadable: 0, rejected: 0 });
          const st = w.state();
          expect(st).toMatchObject({
            verdict: "confirmed",
            status: "found",
            location_id: w.meetings,
          });
          // Queued until the last attempt; then its old verification date comes back.
          expect(st.verified_at).toBe(i < MAX_VERIFY_TRIES ? null : w.verifiedAt);
        }
        expect(w.statuses().slice(1)).toEqual([
          ...Array<string>(MAX_VERIFY_TRIES).fill(RECHECK_RETRY_STATUS),
          RECHECK_KEPT_STATUS,
        ]);
        expect((await verifyQueue(w.db)).map((l) => l.location_id)).not.toContain(w.meetings);
      },
    );

    it("keeps it published through a 403 wall, and asks no second time", async () => {
      const w = await rechecking();
      const sum = await recordVerifications(w.db, mockBucket().bucket, [blocked(w.meetings)], "c");
      expect(sum).toMatchObject({ unreadable: 0, rejected: 0 });
      expect(w.state()).toMatchObject({ verdict: "confirmed", verified_at: w.verifiedAt });
      expect(w.statuses().slice(1)).toEqual([RECHECK_RETRY_STATUS, RECHECK_KEPT_STATUS]);
      expect((await verifyQueue(w.db)).map((l) => l.location_id)).not.toContain(w.meetings);
    });

    it("names the kept page of a wall in a recheck's log too", async () => {
      const w = await rechecking();
      const { bucket, puts } = mockBucket();
      const r = { ...blocked(w.meetings), wallBody: "<title>Access Denied</title>" };
      await recordVerifications(w.db, bucket, [r], "c");
      const logged = w.sqlite
        .prepare(
          `SELECT json_extract(detail, '$.wall_r2_key') k FROM flow_runs
           WHERE flow = 'essentials_verify' ORDER BY id DESC LIMIT 1`,
        )
        .get();
      expect(logged).toEqual({ k: puts[0]!.key });
    });

    it("rejects it on a readable page that fails the check", async () => {
      const w = await rechecking();
      await recordVerifications(
        w.db,
        mockBucket().bucket,
        [
          rep(w.meetings, {
            body:
              "<html><title>Parks</title><h1>Parks</h1><p>" +
              "Trails and picnic shelters. ".repeat(20) +
              "</p></html>",
          }),
        ],
        "cron",
      );
      expect(w.state()).toMatchObject({ verdict: "rejected", status: "unresolved" });
    });

    it("rejects it only on the second 404", async () => {
      const w = await rechecking();
      const gone = rep(w.meetings, { status: 404, body: "Not found" });
      await recordVerifications(w.db, mockBucket().bucket, [gone], "cron");
      expect(w.state()).toMatchObject({ verdict: "confirmed", verified_at: null, status: "found" });
      await recordVerifications(w.db, mockBucket().bucket, [gone], "cron");
      expect(w.state()).toMatchObject({ verdict: "rejected" });
    });

    it("confirms it again with a new date on a good page", async () => {
      const w = await rechecking();
      await recordVerifications(
        w.db,
        mockBucket().bucket,
        [rep(w.meetings, { fetchedAt: "2026-12-21T00:00:00.000Z" })],
        "cron",
      );
      expect(w.state()).toMatchObject({
        verdict: "confirmed",
        verified_at: "2026-12-21T00:00:00.000Z",
      });
    });

    it("counts attempts from the latest requeue only", async () => {
      const w = await rechecking();
      const silent = (id: number) => rep(id, { access: "no_answer", status: 0, body: "" });
      for (let i = 0; i < MAX_VERIFY_TRIES; i++)
        await recordVerifications(w.db, mockBucket().bucket, [silent(w.meetings)], "cron");
      expect(w.state().verified_at).toBe(w.verifiedAt);
      await requeueLocations(w.db, [w.meetings], "recheck-2");
      await recordVerifications(w.db, mockBucket().bucket, [silent(w.meetings)], "cron");
      expect(w.state()).toMatchObject({ verdict: "confirmed", verified_at: null });
    });

    it("leaves a new (pending) location's unreadable verdict as before", async () => {
      const w = await withPending();
      await recordVerifications(w.db, mockBucket().bucket, [blocked(w.budget)], "cron");
      expect(
        w.sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(w.budget),
      ).toEqual({ verdict: "unreadable" });
    });
  });

  it("rejects a judged location an audit found wrong, keeping the row, and logs it", async () => {
    const { db, sqlite, meetings, other } = await withPending();
    await recordVerifications(db, mockBucket().bucket, [rep(meetings)], "c");
    expect(await rejectLocations(db, [meetings, meetings, 9999], "audit_wrong")).toEqual({
      rejected: 1,
      skipped: 2,
    });
    expect(
      sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(meetings),
    ).toEqual({ verdict: "rejected" });
    expect(
      sqlite
        .prepare(
          `SELECT status FROM government_essentials WHERE government_id = '1' AND category = 'meetings'`,
        )
        .get(),
    ).toEqual({ status: "unresolved" });
    expect(
      sqlite.prepare(`SELECT method, status FROM flow_runs WHERE flow = 'essentials_reject'`).all(),
    ).toEqual([{ method: "audit_wrong", status: "rejected" }]);
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 99 WHERE government_id = '2'`)
      .all();
    expect((await rejectLocations(db, [other], "x")).rejected).toBe(0);
  });

  it("validates the request", () => {
    expect(parseRequeue({ reason: "vendor_rule", location_ids: [1, 1, 2] })).toEqual({
      ok: true,
      reason: "vendor_rule",
      locationIds: [1, 2],
    });
    for (const bad of [
      { reason: "Bad Reason", location_ids: [1] },
      { reason: "ok", location_ids: [] },
      { reason: "ok", location_ids: ["1"] },
      {
        reason: "ok",
        location_ids: Array.from({ length: MAX_REQUEUE_LOCATIONS + 1 }, (_, i) => i),
      },
    ])
      expect(parseRequeue(bad)).toMatchObject({ ok: false });
  });
});

describe("vocabularies", () => {
  it("lists every access and reason the verifier can report", () => {
    expect(VERIFY_ACCESS).toEqual([
      "ok",
      "blocked_waf",
      "blocked_robots",
      "unreachable",
      "no_answer",
    ]);
    // checkPage only ever emits reasons the registry names: run it across the inputs it handles.
    const seen = new Set<string>();
    const statuses = [200, 404, 403, 503, 301];
    for (const category of ESSENTIAL_CATEGORIES)
      for (const access of VERIFY_ACCESS)
        for (const status of statuses)
          for (const body of [AGENDAS, "", "<title>Not found</title>", "<p>x</p>"])
            for (const contentType of ["text/html", "application/pdf"])
              seen.add(
                checkPage({
                  category,
                  url: ["https://x.gov/agendas", "https://x.gov/login", "https://x.gov/a?token=1"][
                    status % 3
                  ]!,
                  access,
                  status,
                  contentType,
                  body,
                }).reason,
              );
    for (const reason of seen) expect(VERIFY_REASONS).toContain(reason);
  });
});

// The content check against pages fetched live from the pilot's 50 governments (2026-10-14):
// "pos" = the hand-checked page (or one judged to serve the category), "neg" = a detector pick
// the pilot judged wrong.
interface FixturePage {
  kind: "pos" | "neg";
  category: VendorCategory;
  url: string;
  final_url: string;
  title: string;
  headings: string[];
  text: string;
}
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const fixture = JSON.parse(
  readText(new URL("./fixtures/essentials-verify-pilot.json", import.meta.url), "utf8"),
) as { pages: FixturePage[] };

describe("content check on the pilot pages", () => {
  const verdicts = fixture.pages.map((p) => ({
    ...p,
    ...judgeFeatures(p.category, p.final_url, p),
  }));

  it("confirms nearly every readable page the pilot found, and rejects some of its wrong picks", () => {
    const pos = verdicts.filter((v) => v.kind === "pos");
    const neg = verdicts.filter((v) => v.kind === "neg");
    const recall = pos.filter((v) => v.verdict === "confirmed").length / pos.length;
    const falseConfirm = neg.filter((v) => v.verdict === "confirmed").length / neg.length;
    // Measured 2026-10-14 on the readable, non-vendor pages: 0.85 and 0.50. A wrong pick that is still a real page about the
    // category (BZA minutes for "meetings") passes by design: verification confirms that a page
    // serves the category, not that it is the best page. Raise the floor, never lower it.
    expect(recall).toBeGreaterThanOrEqual(0.82);
    expect(falseConfirm).toBeLessThanOrEqual(0.55);
  });

  it("holds every category's recall", () => {
    for (const category of ESSENTIAL_CATEGORIES) {
      const pos = verdicts.filter((v) => v.kind === "pos" && v.category === category);
      if (pos.length < 5) continue;
      const hit = pos.filter((v) => v.verdict === "confirmed").length / pos.length;
      expect(hit, category).toBeGreaterThanOrEqual(0.75);
    }
  });
});

// A PDF linked from the government's own site under a label naming the whole thing: production had
// 1,169 public-records and 595 ordinance locations stuck `unreadable` (not_html) on 2026-11-25,
// most of them a FOIA form or a zoning ordinance — often all a small township publishes.
describe("documents confirmed by their own government's label", () => {
  const pdf = (over: Partial<VerifyPage>): VerifyPage => ({
    category: "public_records",
    url: "https://twp.gov/wp-content/uploads/2023/05/foia.pdf",
    access: "ok",
    status: 200,
    contentType: "application/pdf",
    body: "%PDF-1.7 ...",
    method: "strong_label",
    label: "FOIA Request Form",
    hostKind: "own_site",
    ...over,
  });

  it("confirms a records request form or policy, and a code or zoning ordinance", () => {
    for (const label of [
      "FOIA Request Form",
      "Right-to-Know Request Form",
      "OPRA Request Form (PDF)",
      "Public Records Policy",
      "GRAMA Request For Records",
    ])
      expect(checkPage(pdf({ label })), label).toEqual({
        verdict: "confirmed",
        reason: "document_label",
      });
    for (const label of [
      "Zoning Ordinance",
      "Code of Ordinances",
      "Town Charter",
      "Zoning Resolution",
    ])
      expect(checkPage(pdf({ category: "ordinances_code", label })).reason, label).toBe(
        "document_label",
      );
  });

  it("keeps fees, other offices' records, one topic's ordinance and drafts unreadable", () => {
    for (const label of [
      "FOIA Fee Itemization Form",
      "Vital Records Request Form",
      "Official Public Records (Land Records)",
      "Download",
      "FOIA Log",
      "FOIA Annual Report 2023",
      "Public Records Retention Schedule",
      "Public Records Training Certificate",
    ])
      expect(checkPage(pdf({ label })).reason, label).toBe("not_html");
    for (const label of [
      "Adopted Zoning Ordinance",
      "Zoning Ordinance (as amended through 2023)",
      "Code of Ordinances, as amended",
      "Zoning Bylaw",
      "Home Rule Charter",
    ])
      expect(checkPage(pdf({ category: "ordinances_code", label })).reason, label).toBe(
        "document_label",
      );
    for (const label of ["FOIA Policy 2021", "FOIA Request Form (rev. 2019)"])
      expect(checkPage(pdf({ label })).reason, label).toBe("document_label");
    for (const label of [
      "Zoning Ordinance No. 12",
      "Charter Township of Canton Newsletter",
      "Ordinance No. 2023-14 Amending Zoning Regulations",
      "Ordinance 2024-05 Adopting the Zoning Code",
      "Ordinances 2023",
      "Charter School Agreement",
      "Planning Board Bylaws",
    ])
      expect(checkPage(pdf({ category: "ordinances_code", label })).reason, label).toBe("not_html");
    for (const label of [
      "Dog Ordinance",
      "Zoning Code Maps - Draft",
      "Public Hearing Notice - Ordinances",
    ])
      expect(checkPage(pdf({ category: "ordinances_code", label })).reason, label).toBe("not_html");
  });

  it("needs a label link on the government's own site, a 200, and a category documents serve", () => {
    expect(checkPage(pdf({ hostKind: "other_site" })).reason).toBe("not_html");
    expect(checkPage(pdf({ method: "url_path" })).reason).toBe("not_html");
    expect(checkPage(pdf({ method: "sitemap_path", label: null })).reason).toBe("not_html");
    expect(checkPage(pdf({ status: 404 })).verdict).toBe("rejected");
    // An election PDF is a precinct list or a ballot application, not the election office.
    expect(
      checkPage(pdf({ category: "elections", label: "Voter Registration and Elections" })).reason,
    ).toBe("not_html");
    // An HTML page is still judged by its content.
    expect(
      checkPage(pdf({ contentType: "text/html", body: "<title>Parks</title><p>Swings</p>" }))
        .verdict,
    ).not.toBe("confirmed");
  });

  it("records the label as the evidence when the report comes in", async () => {
    const { db, sqlite, budget } = await withPending();
    sqlite
      .prepare(
        `UPDATE essential_locations SET category = 'public_records', label = 'FOIA Request Form',
           url = 'https://union.gov/foia.pdf' WHERE id = ?`,
      )
      .all(budget);
    const { bucket } = mockBucket();
    const summary = await recordVerifications(
      db,
      bucket,
      [
        rep(budget, {
          contentType: "application/pdf",
          body: "%PDF-1.7",
          finalUrl: "https://union.gov/foia.pdf",
        }),
      ],
      "test",
    );
    expect(summary.confirmed).toBe(1);
    const run = sqlite
      .prepare(
        `SELECT json_extract(detail, '$.reason') r FROM flow_runs WHERE flow = 'essentials_verify'`,
      )
      .get();
    expect(run?.r).toBe("document_label");
    expect(
      sqlite
        .prepare(
          `SELECT status, location_id FROM government_essentials WHERE category = 'public_records'`,
        )
        .get(),
    ).toEqual({ status: "found", location_id: budget });
  });
});

// Round 2 (2026-11-26): 584 budget and 652 permit locations on governments' own sites were stuck
// `unreadable` (not_html), most of them the budget itself or a building permit application.
describe("budget and permit documents confirmed by their own government's label", () => {
  const pdf = (over: Partial<VerifyPage>): VerifyPage => ({
    category: "budget_finance",
    url: "https://twp.gov/wp-content/uploads/2026/01/budget.pdf",
    access: "ok",
    status: 200,
    contentType: "application/pdf",
    body: "%PDF-1.7 ...",
    method: "strong_label",
    label: "2026 Adopted Budget",
    hostKind: "own_site",
    ...over,
  });
  const reason = (category: VerifyPage["category"], label: string) =>
    checkPage(pdf({ category, label })).reason;

  it("confirms the budget, the audit or the financial report itself", () => {
    for (const label of [
      "2026 Adopted Budget",
      "Budget",
      "FY 2026-2027 Budget Ordinance",
      "2027 Proposed Budget",
      "2024 Audit",
      "Annual Financial Report 2025",
      "Comprehensive Annual Financial Report (CAFR)",
      "November 2025 Financial Statements",
    ])
      expect(reason("budget_finance", label), label).toBe("document_label");
  });

  it("keeps hearings, minutes, drafts, forms, other funds' and old budgets unreadable", () => {
    for (const label of [
      "Budget Public Hearing",
      "Notice of Budget Hearing",
      "12/29/22 Budget Meeting Minutes",
      "Budget Workshop 11-5-26",
      "2027 DRAFT BUDGET",
      "Budget Amendment 2023-2024",
      "Budget Request Form FY 27-28",
      "Budget Billing Enrollment Form",
      "Water Dept. Budget",
      "Fire Department Annual Report",
      "2024-2025 MS4 Annual Report",
      "Annual Report",
      "2018 Approved Budget",
      "FY 2016 Budget",
      "FY19 Budget",
      "FY 18 Audit",
      "August 31 – Budget",
      "Budget Adoption and Tax Levy Resolution",
      "RFQ 26-01 for Audit Services",
      "Download",
    ])
      expect(reason("budget_finance", label), label).toBe("not_html");
  });

  it("confirms a building, zoning or business license application", () => {
    for (const label of [
      "Building Permit Application",
      "Application for Building Permit",
      "Zoning Permit Application",
      "Business License Application",
      "Building Permit",
    ])
      expect(reason("permits_licensing", label), label).toBe("document_label");
  });

  it("keeps one kind of permit, fees, rules and hearings unreadable", () => {
    for (const label of [
      "Burn Permit",
      "Sign Permit Application",
      "Driveway Permit Application",
      "Building Permit Fee Schedule",
      "Emergency Moratorium On Issuing Building Permits",
      "Special Use Permit Application",
      "Floodplain Development Permit Application",
      "Business License Renewal Information",
      "Demolition Permit",
      "Zoning Map",
      "Permit Application",
    ])
      expect(reason("permits_licensing", label), label).toBe("not_html");
  });

  it("needs the government's own label: another site's or a path-only link stays unreadable", () => {
    expect(checkPage(pdf({ hostKind: "other_site" })).reason).toBe("not_html");
    expect(checkPage(pdf({ method: "url_path" })).reason).toBe("not_html");
    expect(checkPage(pdf({ category: "notices_news", label: "Public Notice" })).reason).toBe(
      "not_html",
    );
  });
});

// Hand check r4-r6 (2026-12-09): Patten ME's permits location was Maine's burn-permit portal,
// confirmed because the page is about permits. A state's single-permit service is one permit run
// by the state, not the town's permits page.
describe("state single-permit services (2026-12-09)", () => {
  const BURN = `<html><head><title>Maine Burn Permit</title></head><body><h1>Burn Permits</h1>
    <p>${"Apply online for a permit to burn brush. Permits are issued daily. ".repeat(8)}</p></body></html>`;

  it("rejects one for permits, whatever the page says", () => {
    for (const url of [
      "http://apps1.web.maine.gov/burnpermit/public/index.html",
      "https://nh.burnsafeamerica.com/",
      "https://dnr.wisconsin.gov/topic/forestfire/permits",
    ])
      expect(
        checkPage(page({ category: "permits_licensing", url, body: BURN, hostKind: "other_site" })),
        url,
      ).toEqual({ verdict: "rejected", reason: "state_single_permit" });
    // By the link's label too (michigan.gov's address names nothing).
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://www.michigan.gov/dnr/0,4570,7-350-79136_79237_80917_81046---,00.html",
          label: "Burn Permit",
          body: BURN,
          hostKind: "other_site",
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "state_single_permit" });
  });

  it("keeps the government's own burn page and other categories to the content check", () => {
    expect(
      checkPage(
        page({
          category: "permits_licensing",
          url: "https://auburn.ky.gov/burn-permits",
          body: BURN,
          hostKind: "own_site",
        }),
      ).reason,
    ).not.toBe("state_single_permit");
    expect(
      checkPage(
        page({
          category: "notices_news",
          url: "http://apps1.web.maine.gov/burnpermit/public/index.html",
          body: BURN,
          hostKind: "other_site",
        }),
      ).reason,
    ).not.toBe("state_single_permit");
  });

  it("names the reason in the registry", () => {
    expect(VERIFY_REASONS).toContain("state_single_permit");
  });
});

// Redetect hand check (2026-12-09, tasks/odw-essentials-redetect-run): 4 of 20 new confirmations
// were wrong, all permits: pages for one permit (Traverse City MI's parking permits, Combine TX's
// commercial vehicle form, Juneau Co WI's manure storage permit) and Mecosta Twp MI's zoning-only
// page. The 20-location sample of confirmed permits that followed found a heavy-load permit
// (Jackson Parish LA), a dumpster permit (East Vandergrift PA) and monthly permit reports (South
// Elgin IL). Pages trimmed from the fetched copies; the reasons are what the content check alone
// missed: any heading naming a permit confirmed the page.
describe("one kind of permit, zoning only, permit reports (2026-12-09)", () => {
  const filler = (s: string) => `<p>${s.repeat(6)}</p>`;
  const html = (title: string, headings: string[], text: string) =>
    `<html><head><title>${title}</title></head><body>${headings
      .map((h) => `<h2>${h}</h2>`)
      .join("")}${text}</body></html>`;
  const permits = (over: Partial<VerifyPage>) =>
    checkPage(page({ category: "permits_licensing", hostKind: "own_site", ...over }));

  const WRONG: [string, Partial<VerifyPage>, string][] = [
    [
      "Traverse City MI: parking permits",
      {
        url: "https://www.traversecitymi.gov/government/city-departments/public-parking/services/permits.html",
        label: "Parking Permits",
        body: html(
          "Permits | City of Traverse City",
          [
            "Parking Permits",
            "Parking Structure Permits",
            "Downtown Surface Lots Permits",
            "Other Permits",
          ],
          filler("Purchase a monthly parking permit for the structure or a surface lot. "),
        ),
      },
      "single_permit",
    ],
    [
      "Combine TX: commercial vehicle permit form",
      {
        url: "https://form.jotform.com/250055961489061",
        label: "Commercial Vehicle Parking Permit",
        hostKind: "other_site",
        body: html(
          "Commercial Vehicle Permit",
          ["COMBINE POLICE DEPARTMENT", "REV 12/24"],
          filler("A permit is required to park a commercial vehicle on a residential street. "),
        ),
      },
      "single_permit",
    ],
    [
      "Juneau Co WI: manure storage permit",
      {
        url: "https://www.co.juneau.wi.gov/departments/land_and_water/manure_storage_permit.php",
        label: "Manure Storage Permit",
        body: html(
          "Manure Storage Permit",
          ["Manure Storage Permit", "Share this page"],
          filler("A permit is required before constructing a manure storage facility. "),
        ),
      },
      "single_permit",
    ],
    [
      "Jay ME: the fire department's burn-permit section",
      {
        url: "https://www.jay-maine.org/fire-department/#bp",
        label: "How do I obtain a burn permit?",
        body: html(
          "Fire Department - Town of Jay, Maine",
          ["Fire Department", "Fire Department", "Dedicated to Service"],
          filler("Burn permits are issued by the fire department. Get your permit online. "),
        ),
      },
      "single_permit",
    ],
    [
      "Jackson Parish LA: heavy load permit",
      {
        url: "https://www.jacksonparishpolicejury.org/roaddepartment/page/heavy-load-permit",
        label: "Heavy Load Permit",
        body: html(
          "Heavy Load Permit | Jackson Parish Police Jury",
          ["Contact Information", "Heavy Load Permit"],
          filler("Heavy load permit regulations for parish roads. "),
        ),
      },
      "single_permit",
    ],
    [
      "East Vandergrift PA: dumpster permit",
      {
        url: "https://evboro.com/download/dumpster-permit-application/",
        label: "Dumpster Permit Application",
        body: html(
          "Dumpster Permit Application &#8211; East Vandergrift Borough",
          ["Dumpster Permit Application", "Dumpster Permit Application", "Quick Links"],
          filler("Download Dumpster Permit Application. File Size 142 KB. "),
        ),
      },
      "single_permit",
    ],
    // 2026-12-20 re-check (seed 20261220): pages for one kind of permit the kind list missed.
    ...(
      [
        [
          "burial permits",
          "Burial Permits",
          "Burial Permits | Town of X, MA",
          "Burial permits are issued by the Board of Health to funeral homes. ",
        ],
        [
          "pistol permits",
          "Pistol Permits",
          "Pistol Permit Application Process | Town of X, CT",
          "Apply for a temporary state pistol permit at the resident state trooper's office. ",
        ],
        [
          "dredge and fill permits",
          "Dredge & Fill Permits",
          "Dredge & Fill Permits | Town of X, NH",
          "Dredge and fill permits for work in wetlands are issued by the state. ",
        ],
        [
          "fire permits",
          "Fire Permits",
          "Fire Permits - Town of X, Maine",
          "A fire permit is required for any outdoor burning. ",
        ],
      ] as const
    ).map(([name, label, title, text]): [string, Partial<VerifyPage>, string] => [
      `one kind (2026-12-20): ${name}`,
      {
        url: `https://www.town-x.gov/${label.toLowerCase().replace(/\W+/g, "-")}`,
        label,
        body: html(title, [title.split(/ [|-] /)[0]!, "Contact Us"], filler(text)),
      },
      "single_permit",
    ]),
    [
      "Mecosta Twp MI: zoning ordinance, map and plans only",
      {
        url: "https://www.mecostatwp.org/building-and-zoning/",
        label: "Zoning",
        method: "weak_label",
        body: html(
          "Building and Zoning &#8211; Mecosta Township",
          ["Building and Zoning", "Zoning", "Future Use"],
          "<p>Mecosta Township Recreation Plan</p><p>Mecosta Township Compiled Zoning Ordinance February 14, 2024</p><p>Zoning Map</p><p>Future Land Use Map</p><p>Master Plan</p>",
        ),
      },
      "permits_no_permit_content",
    ],
    [
      "South Elgin IL: monthly building permit reports",
      {
        url: "https://www.southelgin.com/government/departments/community_development/monthly_permit_reports/index.php",
        label: "Building Permit Activity Report",
        body: html(
          "welcome to Village of South Elgin, IL",
          [
            "Building Permit - Monthly Activity Reports",
            "Document Center",
            "2026 Report 11 documents",
          ],
          filler("Permit Report November 2026 document date 12-01-2026. "),
        ),
      },
      "permit_reports",
    ],
  ];

  it.each(WRONG)("rejects %s", (_name, over, reason) => {
    expect(permits(over)).toEqual({ verdict: "rejected", reason });
  });

  const RIGHT: [string, Partial<VerifyPage>][] = [
    ...["Building & Fire Permits", "Building and Fire Permits", "Gun Barrel City Permits"].map(
      (t): [string, Partial<VerifyPage>] => [
        `a general office: ${t}`,
        {
          url: "https://www.town-x.gov/permits",
          label: t,
          body: html(
            `${t} | Town of X`,
            [t, "Contact Us"],
            filler("Apply for permits with the town office. "),
          ),
        },
      ],
    ),
    [
      "a fire and building permits office (2026-12-20 kinds added)",
      {
        url: "https://www.town-x.gov/fire-building-permits",
        label: "Fire & Building Permits",
        body: html(
          "Fire & Building Permits | Town of X",
          ["Fire & Building Permits", "Building permits", "Fire permits"],
          filler("Apply for building, electrical and fire permits with the building inspector. "),
        ),
      },
    ],
    [
      "Warrenville IL: building permit information listing kinds of work",
      {
        url: "https://www.warrenville.il.us/580/Building-Permit-Information",
        label: "Building Permit Information",
        body: html(
          "Building Permit Information | Warrenville, IL - Official Website",
          [
            "Building Permit Information",
            "Permitting Process",
            "What Kind of Permit Do You Need?",
            "Decks",
          ],
          filler("Submit permit applications, inspection requests and plans. "),
        ),
      },
    ],
    [
      "Cedar Rapids IA: licenses, permits and taxes",
      {
        url: "https://www.cedar-rapids.org/business/licenses_permits_and_taxes/index.php",
        label: "Licenses, Permits & Taxes",
        body: html(
          "Licenses, Permits & Taxes",
          ["Licenses, Permits & Taxes", "Alcohol and Tobacco", "Transportation"],
          filler("Many types of business need a license or permit from the City Clerk. "),
        ),
      },
    ],
    [
      "Exeter WI: forms and permits listing a fireworks permit",
      {
        url: "https://townofexeter-wi.gov/forms-permits",
        label: "Fireworks Permit",
        body: html(
          "Forms & Permits | Town of Exeter",
          ["Forms & Permits"],
          filler("Building Permit Application. Driveway Permit Ordinance. Fireworks Permit. "),
        ),
      },
    ],
    [
      "Jackson Twp PA: forms and zoning with the zoning permit",
      {
        url: "https://jacksontownship.us/forms-zoning/",
        label: "Forms & Zoning",
        method: "weak_label",
        body: html(
          "Forms &#038; Zoning",
          ["Forms &#038; Zoning", "Zoning", "Forms"],
          filler(
            "For new construction submit a zoning permit, a driveway permit and a sewage permit. ",
          ),
        ),
      },
    ],
    [
      "Orland CA: building department",
      {
        url: "https://www.cityoforland.com/building-department/",
        label: "Building Department",
        body: html(
          "Building Department &#8211; City of Orland",
          ["Building Department"],
          filler("The Building staff accepts and reviews permit applications and inspects work. "),
        ),
      },
    ],
    [
      "a building department page that names no permit by word still serves inspections",
      {
        url: "https://x.gov/building",
        label: "Building Department",
        body: html(
          "Building Department | X",
          ["Building Department"],
          filler("Call the building inspector to schedule an inspection of your project. "),
        ),
      },
    ],
    [
      "a permits page whose first heading is a general office, with a sign permit section",
      {
        url: "https://x.gov/permits",
        label: "Sign Permits",
        body: html(
          "Permits | X",
          ["Building & Zoning Permits", "Sign Permits", "Fence Permits"],
          filler("Apply for a building permit, a sign permit or a fence permit here. "),
        ),
      },
    ],
    // Independent review: general pages the first version of the guard rejected.
    [
      "a Permits page whose sections are several kinds of permit",
      {
        url: "https://x.gov/permits",
        label: "Permits",
        body: html(
          "Permits | Town of X",
          ["Burn Permits", "Driveway Permits", "Dumpster Permits"],
          filler("Apply at the town office for a burn, driveway or dumpster permit. "),
        ),
      },
    ],
    [
      "a building official's page reached by a sign permit label",
      {
        url: "https://x.gov/building-official",
        label: "Building & Sign Permits",
        body: html(
          "Building Official | Town of X",
          ["Building Official"],
          filler("The building official issues permits and inspects construction. "),
        ),
      },
    ],
    [
      "a zoning administrator's page reached by a sign permit label",
      {
        url: "https://x.gov/zoning",
        label: "Zoning & Sign Permits",
        body: html(
          "Zoning Administrator | X Township",
          ["Zoning Administrator"],
          filler("Zoning permits are issued by the zoning administrator. "),
        ),
      },
    ],
    [
      "a site-first title naming permits, reached by a burn permit label",
      {
        url: "https://x.gov/permits",
        label: "Burn Permits",
        body: html(
          "Town of X - Permits",
          ["Town of X"],
          filler("Permits issued by the town clerk: building, burn and driveway. "),
        ),
      },
    ],
    [
      "trade permits at the building department",
      {
        url: "https://x.gov/trade-permits",
        label: "Electrical, Plumbing & HVAC Permits",
        body: html(
          "Electrical, Plumbing &amp; HVAC Permits | City of X",
          ["Electrical, Plumbing & HVAC Permits"],
          filler("Licensed contractors apply for trade permits online. "),
        ),
      },
    ],
    [
      "a county's environmental health permits",
      {
        url: "https://x.gov/eh/permits",
        label: "Well & Septic Permits",
        body: html(
          "Environmental Health Permits | X County",
          ["Well and Septic Permits"],
          filler("Apply for a well or septic permit with environmental health. "),
        ),
      },
    ],
    [
      "a permit tracking page",
      {
        url: "https://x.gov/permits",
        label: "Permits",
        body: html(
          "Permits | City of X",
          ["Permit Search and Activity"],
          filler("Search permits, apply, pay and track activity. "),
        ),
      },
    ],
    [
      "a permits page inviting sign-ups for alerts",
      {
        url: "https://x.gov/permits",
        label: "Permits",
        body: html(
          "Permits | City of X",
          ["Sign up for permit alerts"],
          filler("Apply for building permits online. "),
        ),
      },
    ],
  ];

  it.each(RIGHT)("keeps %s", (_name, over) => {
    expect(permits(over).verdict).toBe("confirmed");
  });

  it("leaves other categories and vendor portals alone", () => {
    expect(
      checkPage(
        page({
          category: "notices_news",
          url: "https://x.gov/news/parking-permits",
          label: "Parking Permits notice",
          body: html(
            "Public Notices | X",
            ["Public Notices", "Parking Permits"],
            filler("Notice. "),
          ),
        }),
      ).reason,
    ).not.toMatch(/permit/);
  });

  it("keeps permit reports filed as documents unreadable", () => {
    for (const label of [
      "Building Permit Monthly Activity Report",
      "Building Permits Issued - October",
      "Permit Statistics",
    ])
      expect(
        permits({
          url: "https://x.gov/report.pdf",
          label,
          method: "strong_label",
          contentType: "application/pdf",
          body: "%PDF",
        }).reason,
        label,
      ).toBe("not_html");
  });

  it("names the reasons in the registry", () => {
    for (const r of ["single_permit", "permits_no_permit_content", "permit_reports"])
      expect(VERIFY_REASONS).toContain(r);
  });
});

// Strict-standard guards (tasks/odw-essentials-fixes-2): the failure kinds of the 2026-12-14
// re-check (seed 20261214) for elections, meetings, ordinances and records.
describe("categoryGuard: elections, meetings, ordinances, records", () => {
  const filler = (s: string) => `<p>${s.repeat(8)}</p>`;
  const html = (title: string, h1: string, text: string) =>
    `<html><head><title>${title}</title></head><body><h1>${h1}</h1>${text}</body></html>`;
  const check = (category: VendorCategory, over: Partial<VerifyPage>) =>
    checkPage(page({ category, hostKind: "own_site", ...over }));

  const WRONG: [string, VendorCategory, Partial<VerifyPage>, string][] = [
    [
      "a state election portal on another site",
      "elections",
      {
        url: "https://sos.state.mi.us/elections",
        hostKind: "other_site",
        body: html("Elections | Michigan", "Elections", filler("Voting information. ")),
      },
      "elections_state_portal",
    ],
    [
      "a news post about an election",
      "elections",
      {
        url: "https://x.gov/news/2024/election-day-hours",
        body: html(
          "Election Day hours | X",
          "Election Day hours",
          filler("Polls open. Election. "),
        ),
      },
      "elections_single_item",
    ],
    [
      "one election's results",
      "elections",
      {
        url: "https://x.gov/results",
        body: html(
          "November 5, 2024 General Election Results | X",
          "General Election Results",
          filler("Election results canvass. "),
        ),
      },
      "elections_single_item",
    ],
    [
      "one meeting's agenda page",
      "meetings",
      {
        url: "https://x.gov/agenda-march",
        body: html(
          "City Council Agenda - March 4, 2025 | X",
          "City Council Agenda",
          filler("Agenda for the council meeting. "),
        ),
      },
      "meetings_single_item",
    ],
    [
      "a calendar event page",
      "meetings",
      {
        url: "https://x.gov/calendar/event/council-meeting-3",
        body: html(
          "Council Meeting | X",
          "Council Meeting",
          filler("Meeting agenda and minutes. "),
        ),
      },
      "meetings_single_item",
    ],
    [
      "one board's page",
      "meetings",
      {
        url: "https://x.gov/planning",
        body: html(
          "Planning Commission Agendas | X",
          "Planning Commission",
          filler("Agendas and minutes. "),
        ),
      },
      "meetings_one_board",
    ],
    [
      "a meetings hub that names no agenda, minutes or video and links no document",
      "meetings",
      {
        url: "https://x.gov/government/meetings",
        body: html(
          "Public Meetings | X",
          "Public Meetings",
          filler("The council meets on the first Monday at 7 pm at the town hall. "),
        ),
      },
      "meetings_no_documents",
    ],
    [
      "an ordinances page confirmed by mentions alone",
      "ordinances_code",
      {
        url: "https://x.gov/clerk/services",
        body: html(
          "City Clerk | X",
          "City Clerk",
          filler("The ordinance process: an ordinance is read twice; see each ordinance. "),
        ),
      },
      "body_match_only",
    ],
    [
      "a police department's records unit",
      "public_records",
      {
        url: "https://x.gov/police/records",
        body: html(
          "Police Records Unit | X",
          "Police Department Records",
          `<p>${"Accident reports and arrest records for the department. ".repeat(15)}</p>${filler("Public records request forms: a public records request, a public records request fee. ")}`,
        ),
      },
      "records_narrow",
    ],
    [
      "an under-construction elections page",
      "elections",
      {
        url: "https://x.gov/elections",
        body: html(
          "Elections | X",
          "Elections",
          "<p>Coming soon. Elections information will be posted.</p>".repeat(3),
        ),
      },
      "placeholder_page",
    ],
    [
      "a town planning board with the town in its name",
      "meetings",
      {
        url: "https://x.gov/planning",
        body: html(
          "Town Planning Board | X",
          "Town Planning Board",
          filler("Agendas and minutes. "),
        ),
      },
      "meetings_one_board",
    ],
    [
      "an ordinances page the link labelled but whose title is another subject",
      "ordinances_code",
      {
        url: "https://x.gov/clerk/services",
        label: "Ordinances",
        body: html(
          "City Clerk | X",
          "City Clerk",
          filler("The ordinance process: an ordinance is read twice; see each ordinance. "),
        ),
      },
      "body_match_only",
    ],
  ];

  it.each(WRONG)("rejects %s", (_name, category, over, reason) => {
    expect(check(category, over)).toEqual({ verdict: "rejected", reason });
  });

  const RIGHT: [string, VendorCategory, Partial<VerifyPage>][] = [
    [
      // 2026-12-20 re-check: a city clerk's Texas Public Information Act page, judged right,
      // was rejected as body_match_only: "Requesting" did not read as "request".
      "a records page titled Requesting Records & Information",
      "public_records",
      {
        url: "https://www.x.tx.us/102/Requesting-Records-Information",
        body: html(
          "Requesting Records & Information | X, TX",
          "Requesting Records & Information",
          filler(
            "The City Clerk administers the Texas Public Information Act. Submit your request online. ",
          ),
        ),
      },
    ],
    [
      "a meetings hub saying check back soon but linking minutes",
      "meetings",
      {
        url: "https://x.gov/meetings",
        body: html(
          "Public Meetings | X",
          "Public Meetings",
          `${filler("Agendas are posted 48 hours ahead. Check back soon. ")}<a href="/DocumentCenter/View/12/January-5-2026">January 5, 2026</a>`,
        ),
      },
    ],
    [
      "an elections page on a news-and-events path",
      "elections",
      {
        url: "https://x.gov/government/news-events/elections",
        body: html("Elections | X", "Elections", filler("Voter registration and polling places. ")),
      },
    ],
    [
      "a calendar listing and a filtered events listing",
      "meetings",
      {
        url: "https://x.gov/events/?tribe_eventcategory=meetings",
        body: html(
          "Public Meetings | X",
          "Public Meetings",
          filler("Council agendas and minutes. "),
        ),
      },
    ],
    [
      "a meetings hub whose heading holds the next meeting's date",
      "meetings",
      {
        url: "https://x.gov/council",
        body: html(
          "City Council Meetings | X",
          "Next meeting: January 13, 2026",
          filler("Agendas and minutes. "),
        ),
      },
    ],
    [
      "a clerk's records division that takes requests",
      "public_records",
      {
        url: "https://x.gov/clerk/public-records-requests",
        body: html(
          "City Clerk - Records Division | X",
          "Records Division",
          filler("Submit a public records request to the Records Division. "),
        ),
      },
    ],
    [
      "a town council with a board in its name",
      "meetings",
      {
        url: "https://x.gov/council",
        body: html("Town Council Meetings | X", "Town Council", filler("Agendas and minutes. ")),
      },
    ],
    [
      "a state portal on the government's own site",
      "elections",
      {
        url: "https://auburn.ky.gov/elections",
        body: html(
          "Elections | Auburn",
          "Elections",
          filler("Voter registration and polling places. "),
        ),
      },
    ],
    [
      "an elections office page",
      "elections",
      {
        url: "https://x.gov/elections",
        body: html(
          "Elections Office | X",
          "Elections Office",
          filler("Voter registration, polling places, results. "),
        ),
      },
    ],
    [
      "a meetings page listing agendas and minutes",
      "meetings",
      {
        url: "https://x.gov/meetings",
        body: html(
          "Public Meetings | X",
          "Public Meetings",
          filler("Council agendas and minutes by year. "),
        ),
      },
    ],
    [
      "a meetings page linking a vendor portal and a pdf",
      "meetings",
      {
        url: "https://x.gov/government/meetings",
        body: html(
          "Public Meetings | X",
          "Public Meetings",
          `${filler("The council meets on the first Monday. ")}<a href="https://x.legistar.com/Calendar.aspx">Calendar</a>`,
        ),
      },
    ],
    [
      "the council's own page",
      "meetings",
      {
        url: "https://x.gov/council",
        body: html(
          "City Council Meetings | X",
          "City Council Meetings",
          filler("Agenda and minutes. "),
        ),
      },
    ],
    [
      "an ordinances page named by its title",
      "ordinances_code",
      {
        url: "https://x.gov/clerk/services",
        body: html("Ordinances | X", "Ordinances", filler("Adopted ordinances by year. ")),
      },
    ],
    [
      "a records page naming the request process",
      "public_records",
      {
        url: "https://x.gov/police/records",
        body: html(
          "Police Records | X",
          "Public Records Requests",
          filler("Submit a FOIA public records request. "),
        ),
      },
    ],
  ];

  it.each(RIGHT)("keeps %s", (_name, category, over) => {
    expect(check(category, over).verdict).toBe("confirmed");
  });

  it("names the reasons in the registry", () => {
    for (const r of [
      "elections_state_portal",
      "elections_single_item",
      "meetings_single_item",
      "meetings_no_documents",
      "meetings_one_board",
      "body_match_only",
      "records_narrow",
      "placeholder_page",
    ])
      expect(VERIFY_REASONS).toContain(r);
  });

  it("leaves a short script-built meetings page and vendor portals alone", () => {
    expect(
      check("meetings", {
        url: "https://x.gov/government/meetings",
        body: html("Public Meetings | X", "Public Meetings", "<p>Loading calendar</p>"),
      }).reason,
    ).not.toBe("meetings_no_documents");
    expect(
      check("meetings", {
        url: "https://x.legistar.com/Calendar.aspx",
        body: "<p>x</p>".repeat(30),
      }).reason,
    ).toBe("vendor_page");
  });
});

// Blind read of 60 links the 2026-12-24 re-crawl confirmed: 11 wrong, four kinds a rule can catch.
describe("narrow pages the blind read of 2026-12-24 found", () => {
  const judge = (
    category: VendorCategory,
    url: string,
    title: string,
    heading: string,
    content: string,
    label?: string,
  ) =>
    checkPage(
      page({
        category,
        url,
        label,
        hostKind: "own_site",
        body: `<html><head><title>${title}</title></head><body><main><h1>${heading}</h1>${content}</main></body></html>`,
      }),
    );
  const text = "<p>Read this page before you call the town office about it. </p>".repeat(12);

  it.each([
    ["Burning Permits / Outdoor Burning", "Town of X, ME"],
    ["Stormwater Permitting", "City Of X, Indiana"],
    ["Storm Water Permit", "X"],
  ])("rejects one kind of permit: %s", (heading, title) => {
    expect(
      judge("permits_licensing", "https://x.gov/permits", title, heading, `${text}<p>permit</p>`),
    ).toEqual({ verdict: "rejected", reason: "single_permit" });
  });

  it("keeps a permits page that lists burning or stormwater among others", () => {
    expect(
      judge(
        "permits_licensing",
        "https://x.gov/permits",
        "Building, Zoning and Stormwater Permits",
        "Building, Zoning and Stormwater Permits",
        text,
      ).verdict,
    ).toBe("confirmed");
    expect(
      judge(
        "permits_licensing",
        "https://x.gov/permits",
        "Permits",
        "Permits",
        `<h2>Burning Permits</h2>${text}<h2>Driveway Permits</h2>${text}`,
      ).verdict,
    ).toBe("confirmed");
  });

  it("rejects a page whose main block is empty, not a full page with one empty block", () => {
    const EMPTY = '<span class="rz-builder-info rz-builder-empty-data">No pagebuilder data.</span>';
    const at = "https://x.gov/news_release.php";
    // Menu and footer links to documents and videos are on every page of the site.
    const footer = '<footer><a href="https://www.youtube.com/@x">Videos</a></footer>';
    expect(
      judge(
        "notices_news",
        at,
        "X County, VA",
        "News Release",
        `<div class="post-content h-100"> <!-- main content --> ${EMPTY} </div>${text}${footer}`,
      ),
    ).toEqual({ verdict: "rejected", reason: "placeholder_page" });
    expect(
      judge(
        "notices_news",
        at,
        "X County, VA",
        "News Release",
        `<div class="hero-caption-wrap">${EMPTY}</div><div class="post-content h-100">${text}</div>`,
      ).verdict,
    ).toBe("confirmed");
  });

  it.each([
    ["Osceola Township Marihuana Ordinances & Resolution", "Welcome to X County, MI"],
    ["Noise Ordinance", "Noise Ordinance | Durham, NH"],
    ["Noise By-Laws &amp; Ordinances", "Noise By-Laws &amp; Ordinances | Halifax, MA"],
    ["Ordinance Regulating Dogs", "Ordinance Regulating Dogs"],
    ["Fire Codes and Ordinances", "Fire Codes and Ordinances"],
    ["Contact", "Fireworks Ordinance | City of X, WV"],
  ])("rejects one topic's ordinance: %s", (heading, title) => {
    expect(
      judge(
        "ordinances_code",
        "https://x.gov/ordinances",
        title,
        heading,
        `${text}<p>ordinance</p>`,
      ),
    ).toEqual({ verdict: "rejected", reason: "ordinances_one_topic" });
  });

  it.each([
    ["Ordinances", "Ordinances | Town of Fence, Wisconsin"],
    ["Ordinances", "Ordinances - Big Water Town"],
    ["Welcome", "Snow Hill Town Ordinances"],
    ["Zoning &amp; Subdivision Ordinance", "Zoning &amp; Subdivision Ordinance | X, VA"],
    ["Code of Ordinances", "Code of Ordinances | Waterford, MI"],
    ["Ordinances, Policies &amp; Procedures", "Ordinances | X"],
  ])("keeps the government's ordinances: %s (%s)", (heading, title) => {
    expect(judge("ordinances_code", "https://x.gov/ordinances", title, heading, text).verdict).toBe(
      "confirmed",
    );
  });

  it.each([
    "Building and Burning Permits",
    "Zoning &amp; Burning Permits",
    "Building, Zoning, Burning Permits",
    "Stormwater, Grading and Right-of-Way Permits",
    "Grading/Stormwater Permits",
  ])("keeps a list of permits: %s", (heading) => {
    expect(
      judge("permits_licensing", "https://x.gov/permits", "Town of X", heading, text).verdict,
    ).toBe("confirmed");
  });

  it.each([
    "Dog, Noise and Blight Ordinances",
    "Noise, Animal, Junk Vehicle &amp; Parking Ordinances",
    "Ordinances: Animals, Noise, Fireworks, Parking",
    "Leash Law &amp; Other Ordinances",
    "Building, Fire and Property Maintenance Codes",
    "Lone Tree Ordinances",
    "Wind Gap Ordinances",
    "Blue Grass Ordinances",
    "Big Water Ordinances",
    "Grass Lake: Ordinances",
    "Ordinances for Wind Gap",
  ])("keeps a list of topics or a place named like one: %s", (heading) => {
    expect(
      judge(
        "ordinances_code",
        "https://x.gov/ordinances",
        "Town of X",
        heading,
        `${text}<p>city code, city code, city code</p>`,
      ).reason,
    ).not.toBe("ordinances_one_topic");
  });

  it("reads two spellings of one topic as one", () => {
    for (const [title, heading] of [
      ["Snow Ordinance", "Snow Removal Ordinance"],
      ["Marijuana Ordinance", "Marihuana Ordinance"],
    ] as const)
      expect(
        judge("ordinances_code", "https://x.gov/ordinances", title, heading, text).reason,
      ).toBe("ordinances_one_topic");
    expect(
      judge(
        "permits_licensing",
        "https://x.gov/permits",
        "Town of X",
        "Storm Water Permit",
        `<h2>Stormwater Permit Fees</h2>${text}`,
      ).reason,
    ).toBe("single_permit");
  });

  it("keeps a list of ordinances whose first heading is one topic", () => {
    expect(
      judge(
        "ordinances_code",
        "https://x.gov/ordinances",
        "Welcome to X",
        "Noise Ordinance",
        `${text}<h2>Dogs</h2>${text}<h2>Fireworks</h2>${text}`,
      ).verdict,
    ).toBe("confirmed");
    expect(
      judge(
        "ordinances_code",
        "https://x.gov/ordinances",
        "Welcome to X",
        "Noise Ordinance",
        `${text}<h2>Fireworks Ordinance</h2>${text}`,
      ).verdict,
    ).toBe("confirmed");
    expect(
      judge(
        "ordinances_code",
        "https://x.gov/ordinances",
        "Welcome to X",
        "Noise Ordinance",
        `${text}<h2>Town Ordinances</h2>${text}`,
      ).verdict,
    ).toBe("confirmed");
  });

  it("does not count a budget committee's own folder as budget documents", () => {
    const at = "https://x.gov/boards/budget_committee/index.php";
    const own =
      '<a href="/boards/budget_committee/forms.php">Forms</a>' +
      '<a href="https://builder.example.com/login?filename=/boards/budget_committee/index.php">Staff Login</a>';
    expect(budgetDocumentLinks(own, at)).toBe(0);
    expect(judge("budget_finance", at, "X", "Service Budget Committee", own + text)).toEqual({
      verdict: "rejected",
      reason: "budget_no_documents",
    });
    // The budget itself, kept in the committee's folder, still counts.
    expect(
      budgetDocumentLinks('<a href="/boards/budget_committee/2026-budget.pdf">2026</a>', at),
    ).toBe(1);
    // So does a file there that does not say so itself, but not the committee's minutes.
    expect(budgetDocumentLinks('<a href="/boards/budget_committee/fy2026.pdf">FY</a>', at)).toBe(1);
    expect(
      budgetDocumentLinks('<a href="/boards/budget_committee/minutes-2026.pdf">May</a>', at),
    ).toBe(0);
    // Another office's folder is read as before.
    expect(
      budgetDocumentLinks(
        '<a href="/budget/forms.php">Forms</a>',
        "https://x.gov/budget/index.php",
      ),
    ).toBe(1);
  });
});
