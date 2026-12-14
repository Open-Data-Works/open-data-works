import { describe, it, expect } from "vitest";
import {
  CATEGORY_RULES,
  DETECT_METHODS,
  ESSENTIAL_CATEGORIES,
  bestPerCategory,
  detectFromLinks,
  detectFromSitemap,
  STATE_PERMIT_SERVICE_HOSTS,
  hubLinks,
  isStateSinglePermitService,
  linkPenalty,
} from "../essentials-detect.js";
import { VENDOR_FINGERPRINTS } from "../vendors.js";

const link = (url: string, text = "") => ({ url, text });

describe("ESSENTIAL_CATEGORIES", () => {
  it("is exactly the vendor-fingerprint categories, each with a rule", () => {
    expect(ESSENTIAL_CATEGORIES).toEqual(Object.keys(VENDOR_FINGERPRINTS));
    expect(Object.keys(CATEGORY_RULES).sort()).toEqual([...ESSENTIAL_CATEGORIES].sort());
  });
});

describe("detectFromLinks", () => {
  it("prefers a vendor link over a label, and a label over a bare path", () => {
    const best = bestPerCategory(
      detectFromLinks([
        link("https://x.gov/meetings-info", "Meetings"),
        link("https://x.legistar.com/Calendar.aspx", "Calendar"),
        link("https://x.gov/departments/finance/budget", "Departments"),
        link("https://x.gov/budget-office", "Annual Budget"),
      ]),
    );
    expect(best.meetings).toMatchObject({ method: "vendor_link", vendor: "legistar" });
    expect(best.budget_finance).toMatchObject({
      url: "https://x.gov/budget-office",
      method: "strong_label",
    });
  });

  it("finds categories by label", () => {
    const best = bestPerCategory(
      detectFromLinks([
        link("https://x.gov/123/Open-Records", "Open Records Request"),
        link("https://x.gov/elections", "Elections"),
        link("https://x.gov/p/notices", "Public Notices"),
        link("https://x.gov/p/bldg", "Building Permits"),
      ]),
    );
    expect(best.public_records?.url).toBe("https://x.gov/123/Open-Records");
    expect(best.elections?.url).toBe("https://x.gov/elections");
    expect(best.notices_news?.url).toBe("https://x.gov/p/notices");
    expect(best.permits_licensing?.url).toBe("https://x.gov/p/bldg");
  });

  it("does not take code enforcement for the code of ordinances, or social links for anything", () => {
    const best = bestPerCategory(
      detectFromLinks([
        link("https://x.gov/code-enforcement", "Code Enforcement"),
        link("https://www.facebook.com/xcity/news", "News"),
      ]),
    );
    expect(best.ordinances_code).toBeUndefined();
    expect(best.notices_news).toBeUndefined();
    expect(best.permits_licensing?.url).toBe("https://x.gov/code-enforcement");
  });

  it("only emits known methods", () => {
    const hits = detectFromLinks([
      link("https://x.gov/agendacenter"),
      link("https://library.municode.com/x", "Code"),
      link("https://x.gov/a", "Minutes"),
    ]);
    for (const h of hits) expect(DETECT_METHODS).toContain(h.method);
  });
});

describe("sign-in pages and private addresses (2026-11-26)", () => {
  it("never proposes a sign-in page or an address carrying an email or a token", () => {
    const hits = detectFromLinks([
      link("https://us.cloudpermit.com/gov/login", "Building Permits"),
      link("https://cityx.munisselfservice.com/login.aspx", "Budget"),
      link("https://ecode360.com/login/confirmed/jane.doe@example.net/LA3343", "Town Code"),
      link("https://x.gov/?page_id=6807&preview_nonce=0de147730f&preview=true", "Annual Budget"),
      link("https://x.gov/agendas", "Agendas & Minutes"),
    ]);
    expect(hits.map((h) => h.url)).toEqual(["https://x.gov/agendas"]);
    expect(
      detectFromSitemap(["https://x.gov/budget/login", "https://x.gov/budget"]).map((h) => h.url),
    ).toEqual(["https://x.gov/budget"]);
  });
});

describe("detectFromSitemap", () => {
  it("scores shallow landing pages above deep documents", () => {
    const best = bestPerCategory(
      detectFromSitemap([
        "https://x.gov/news/2026/05/road-closure",
        "https://x.gov/news",
        "https://x.gov/government/agendas-minutes",
      ]),
    );
    expect(best.notices_news?.url).toBe("https://x.gov/news");
    expect(best.meetings?.url).toBe("https://x.gov/government/agendas-minutes");
  });
});

describe("hubLinks: sign-in pages (2026-11-26)", () => {
  it("does not crawl a hub link to a sign-in page or a tokened address", () => {
    expect(
      hubLinks("https://www.x.gov/", [
        link("https://www.x.gov/admin/login?returnUrl=%2F", "Administration"),
        link("https://www.x.gov/government?token=abc", "Government"),
        link("https://www.x.gov/departments", "Departments"),
      ]),
    ).toEqual(["https://www.x.gov/departments"]);
  });
});

describe("hubLinks", () => {
  it("keeps same-site hub pages, most promising first", () => {
    const hubs = hubLinks("https://www.x.gov/", [
      link("https://x.gov/departments", "Departments"),
      link("https://other.gov/government", "Government"),
      link("https://www.x.gov/government", "Government"),
      link("https://www.x.gov/parks", "Parks"),
    ]);
    expect(hubs).toEqual(["https://www.x.gov/government", "https://x.gov/departments"]);
  });
});

describe("item pages", () => {
  it("ranks a listing page above a news.asp?aid= item for the same category", () => {
    const best = detectFromLinks([
      { url: "https://x.gov/news.asp?aid=31", text: "New Noise Ordinance" },
      { url: "https://x.gov/ordinances.asp", text: "Ordinances" },
    ]).find((h) => h.category === "ordinances_code");
    expect(best?.url).toBe("https://x.gov/ordinances.asp");
  });

  it("reads 'Board Meetings' as naming the meetings page", () => {
    const hit = detectFromLinks([{ url: "https://x.gov/page1.html", text: "Board Meetings" }]).find(
      (h) => h.category === "meetings",
    );
    expect(hit?.method).toBe("strong_label");
  });
});

describe("public records vocabulary", () => {
  const pick = (links: { url: string; text: string }[]) =>
    bestPerCategory(detectFromLinks(links)).public_records;

  it("reads the names states give the request process", () => {
    for (const text of [
      "FOIL",
      "Record Request",
      "Public Information Request",
      "Public Information Act",
      "Freedom of Access",
      "Sunshine Law",
      "Request Public Information",
    ])
      expect(pick([{ url: "https://x.gov/a", text }])?.method, text).toBe("strong_label");
    expect(
      pick([{ url: "https://lancastertx.mycusthelp.com/webapp/_rs", text: "Portal" }]),
    ).toMatchObject({
      method: "vendor_link",
      vendor: "mycusthelp",
    });
  });

  it("keeps bare 'Public Information' as a weak fallback: the press office uses it too", () => {
    expect(pick([{ url: "https://x.gov/pi", text: "Public Information" }])?.method).toBe(
      "weak_label",
    );
    expect(
      pick([
        { url: "https://x.gov/pi", text: "Public Information" },
        { url: "https://x.gov/records", text: "Public Records Requests" },
      ])?.url,
    ).toBe("https://x.gov/records");
    expect(
      pick([{ url: "https://x.gov/pio", text: "Public Information Officer" }]),
    ).toBeUndefined();
  });

  it("ignores Cloudflare's obfuscated e-mail links", () => {
    expect(
      pick([{ url: "https://x.gov/cdn-cgi/l/email-protection#a3efc1", text: "Records" }]),
    ).toBeUndefined();
  });
});

// Misses from the pilot (fixture `essentials-pilot.json`) and the production verdicts of
// 2026-11-25, for the three thinnest categories: ordinances, public records, elections.
describe("weak-category vocabulary (2026-11-25)", () => {
  const best = (links: { url: string; text: string }[], siteHost?: string) =>
    bestPerCategory(detectFromLinks(links, siteHost ? { siteHost } : {}));

  it("reads a village's /laws page, bylaws and an Ohio township's zoning resolution as the code", () => {
    expect(
      best([link("https://oriskany.gov/laws", "Local Government")]).ordinances_code,
    ).toMatchObject({ method: "url_path" });
    for (const text of [
      "Town Bylaws",
      "Zoning Bylaw",
      "Zoning Resolution",
      "Unified Development Ordinance",
      "City Charter",
    ])
      expect(best([link("https://x.gov/p", text)]).ordinances_code?.method, text).toBe(
        "strong_label",
      );
  });

  it("does not let a board's bylaws or a path word outrank the code", () => {
    expect(
      best([
        link("https://t.gov/boards/planning/bylaws", "Planning Board Bylaws"),
        link("https://t.gov/ordinance", "Ordinances"),
      ]).ordinances_code?.url,
    ).toBe("https://t.gov/ordinance");
    expect(best([link("https://t.gov/ordinance", "Ordinances")]).ordinances_code?.score).toBe(0.88);
    // A charter township's name is not its charter.
    expect(
      best([link("https://canton-mi.org/news", "Charter Township of Canton News")]).ordinances_code,
    ).toBeUndefined();
    // A code page filed under the code-enforcement department is still the code.
    expect(
      best([link("https://t.gov/dept/code-enforcement/city-code", "City Code")]).ordinances_code
        ?.method,
    ).toBe("strong_label");
  });

  it("does not take 'Codes Enforcement' for the code", () => {
    expect(best([link("https://oriskany.gov/codes", "Codes Enforcement")]).ordinances_code).toBe(
      undefined,
    );
  });

  it("prefers the code of ordinances over its zoning title or one topic's ordinance", () => {
    const code = "https://library.municode.com/va/hampton/codes/code_of_ordinances";
    expect(
      best([
        link("http://library.municode.com/va/hampton/codes/zoning", "Zoning Ordinance"),
        link(code, "Code of Ordinances"),
      ]).ordinances_code?.url,
    ).toBe(code);
    expect(
      best([
        link("https://x.gov/dog", "Dog Ordinance"),
        link("https://x.gov/hearing", "Public Hearing - Zoning Ordinance Amendment"),
        link("https://x.gov/ordinances", "Ordinances"),
      ]).ordinances_code?.url,
    ).toBe("https://x.gov/ordinances");
    // Alone, a part of the code still stands.
    expect(best([link("https://x.gov/dog", "Dog Ordinance")]).ordinances_code?.url).toBe(
      "https://x.gov/dog",
    );
  });

  it("names the local election office", () => {
    for (const text of [
      "Registrar of Voters",
      "Voter Registrar",
      "Election Commission",
      "Board of Elections",
      "Elections Office",
    ])
      expect(best([link("https://x.gov/p", text)]).elections?.method, text).toBe("strong_label");
  });

  it("ranks the local office above a state voter portal named vote<state>.gov", () => {
    const local = "https://www.landercountynv.org/government/clerk/election_information.php";
    for (const portal of [
      "https://www.registertovotenv.gov/",
      "https://voteidaho.gov/",
      "https://results.voteidaho.gov/results/public/id/elections/may2026",
      "https://www.govotecolorado.gov/",
      "https://ohiovotes.gov/",
    ])
      expect(
        best([link(portal, "Register to vote"), link(local, "Voter & Election Information")])
          .elections?.url,
        portal,
      ).toBe(local);
    // A county board of elections is not a state portal.
    const county = "https://www.voteloraincountyohio.gov/";
    expect(
      best([link(county, "Board of Elections"), link("https://x.gov/vote", "Vote")]).elections?.url,
    ).toBe(county);
  });

  it("does not read court, land or vital records searches as the public records request", () => {
    for (const text of [
      "Judicial Records Search",
      "Official Public Records",
      "Land Records",
      "Vital Records",
    ])
      expect(best([link("https://x.gov/p", text)]).public_records, text).toBeUndefined();
  });

  it("prefers the request page over the page about its officers or fees", () => {
    expect(
      best([
        link("https://www.hampton.gov/3069/FOIA-Officers", "FOIA Officers"),
        link("https://www.hampton.gov/1957/Freedom-of-Information-Act-Requests", "FOIA"),
      ]).public_records?.url,
    ).toBe("https://www.hampton.gov/1957/Freedom-of-Information-Act-Requests");
  });
});

// Round 2 (2026-11-26): budget and permits were the weakest categories after records. Production
// verdicts showed the detector's picks losing to links verification never accepts.
describe("budget and permits picks (2026-11-26)", () => {
  const best = (links: { url: string; text: string }[], siteHost?: string) =>
    bestPerCategory(detectFromLinks(links, siteHost ? { siteHost } : {}));

  it("never proposes a link verification always rejects: BS&A Online, a vendor's bare homepage", () => {
    // 1,057 budget and 570 permit picks were BS&A tax lookups, rejected as vendor_not_portal.
    const picks = best([
      link("https://bsaonline.com/?uid=846", "Online Services"),
      link("https://twp.gov/budget", "Budget"),
      link("https://twp.gov/building", "Building Department"),
    ]);
    expect(picks.budget_finance?.url).toBe("https://twp.gov/budget");
    expect(picks.permits_licensing?.url).toBe("https://twp.gov/building");
    // Alone, it proposes nothing rather than a page that cannot confirm.
    expect(best([link("https://www.bsaonline.com/?uid=684", "BS&A Online")]).budget_finance).toBe(
      undefined,
    );
    expect(best([link("https://gworks.com/", "Finance")]).budget_finance).toBeUndefined();
    expect(
      best([link("https://us.cloudpermit.com/", "Permits")]).permits_licensing,
    ).toBeUndefined();
    // A portal that names the government still wins.
    expect(
      best([
        link("https://twp.gov/budget", "Budget"),
        link("https://stories.opengov.com/twpmi/published/abc", "Budget Book"),
      ]).budget_finance,
    ).toMatchObject({ method: "vendor_link", vendor: "opengov" });
    // Cloudpermit's shared sign-in page is not one (2026-11-26: refused, see refused-urls.ts).
    expect(
      best([link("https://us.cloudpermit.com/gov/login", "Permits")]).permits_licensing,
    ).toBeUndefined();
  });

  it("does not read Munising, MI as Tyler Munis", () => {
    for (const url of ["https://cityofmunising.org/", "https://munisingtownship.gov/"])
      expect(best([link(url, "Munising")]).budget_finance, url).toBeUndefined();
  });

  it("never proposes Tyler/Munis self-service or tax lookups for the budget (2026-11-26)", () => {
    for (const url of [
      "https://city.munisselfservice.com/citizens/default.aspx",
      "https://cityx.munisselfservice.com/ess/employmentopportunities/default.aspx",
      "https://itax.tylertech.com/DivideND/",
      "https://empower.tylertech.com/Union-County-PA.html",
      "https://munis.salisburync.gov/",
      "https://cityx.tylerhost.net/prod/munis/selfservice/",
      "https://munisselfserve.lyon-county.org/MSS/employmentopportunities/default.aspx",
    ])
      expect(best([link(url, "Budget")]).budget_finance, url).toBeUndefined();
    // The government's own finance page that mentions Munis is judged like any other page.
    expect(
      best([link("https://www.como.gov/finance/munis-css-payments/", "Finance Department")])
        .budget_finance?.url,
    ).toBe("https://www.como.gov/finance/munis-css-payments/");
  });

  it("never proposes a gWorks link for the budget: GIS, property search, bill pay (2026-11-30)", () => {
    // All 71 confirmed gWorks budget locations live on 2026-11-30 were one of these, none a budget.
    for (const url of [
      "https://dodge.gworks.com/",
      "https://otoe.gworks.com/",
      "https://ubi.gworks.com/oiltonok/",
      "https://ops.gworks.com/HWDOTNET/redirect.aspx?tp=HWCRM/request_menu.aspx",
      "https://portal.gworks.com/index.html",
      "https://www.gworks.com/legal/msatos",
    ])
      expect(best([link(url, "Budget")]).budget_finance, url).toBeUndefined();
  });

  it("prefers a finance or budget page to a committee's page or the treasurer's office", () => {
    expect(
      best([
        link(
          "https://sherwoodar.gov/page/audit-committee",
          "Audit and Financial Affairs Committee",
        ),
        link("https://sherwoodar.gov/page/finance-department", "Finance Department"),
      ]).budget_finance?.url,
    ).toBe("https://sherwoodar.gov/page/finance-department");
    expect(
      best([
        link("https://lander.gov/government/treasurer/", "Treasurer"),
        link("https://lander.gov/departments/finance_department/", "Finance Department"),
      ]).budget_finance?.url,
    ).toBe("https://lander.gov/departments/finance_department/");
    // Alone, each still stands.
    expect(best([link("https://x.gov/treasurer", "Treasurer")]).budget_finance?.method).toBe(
      "weak_label",
    );
    expect(
      best([link("https://x.gov/budget-committee", "Budget Committee")]).budget_finance,
    ).toMatchObject({ method: "strong_label" });
    // The body that holds the budget is not penalised: Oregon's budget committee, a Connecticut
    // board of finance.
    for (const text of ["Budget Committee", "Board of Finance"])
      expect(best([link("https://x.gov/b", text)]).budget_finance?.score, text).toBeGreaterThan(
        0.55,
      );
    // A clerk-treasurer page that names the budget is not penalised.
    expect(
      best([link("https://x.gov/treasurer-budget", "Treasurer - Budget & Finance")]).budget_finance
        ?.score,
    ).toBeGreaterThan(0.85);
  });

  it("takes an Ohio township's Fiscal Officer as a weak budget label, not Kentucky's Fiscal Court", () => {
    // 2026-11-30 research: 6 of 26 fiscal-labelled links confirmed, 5 of them OH townships.
    for (const text of ["Fiscal Officer", "Fiscal Office", "Township Fiscal Officer"])
      expect(best([link("https://x.gov/officials", text)]).budget_finance, text).toMatchObject({
        method: "weak_label",
      });
    // The county legislature, and a clerk's office under it, are not the budget.
    for (const text of ["Fiscal Court", "Fiscal Court Agendas", "Fiscal Court Clerk's Office"])
      expect(best([link("https://x.gov/court", text)]).budget_finance, text).toBeUndefined();
    // An officer's page is mostly staff and taxes: a finance page wins, as over the treasurer.
    expect(
      best([
        link("https://x.gov/fiscal-officer", "Fiscal Officer"),
        link("https://x.gov/finance", "Finance Department"),
      ]).budget_finance?.url,
    ).toBe("https://x.gov/finance");
  });

  it("does not take a planning or zoning board, a zoning map or a trip planner for permits", () => {
    for (const text of [
      "Planning Commission",
      "Planning Board",
      "Zoning Board of Appeals",
      "Board of Zoning Appeals",
      "Zoning Hearing Board",
      "Zoning Commission",
      "Zoning Map",
      "Start planning your trip",
      // Plurals and health services (redetect dry run, 2026-11-26).
      "Zoning Boards & Commissions",
      "Planning Commissions",
      "Boards of Zoning Appeals",
      "Family Planning and Reproductive Health",
    ])
      expect(best([link("https://x.gov/p", text)]).permits_licensing, text).toBeUndefined();
    // A label that names permits outright still counts, board or not.
    for (const text of ["Planning Board & Building Permits", "Zoning Maps and Permits"])
      expect(best([link("https://x.gov/p", text)]).permits_licensing?.method, text).toBe(
        "strong_label",
      );
    for (const text of ["Planning & Zoning", "Zoning", "Code Enforcement"])
      expect(best([link("https://x.gov/p", text)]).permits_licensing?.method, text).toBe(
        "weak_label",
      );
  });

  it("reads 'Building & Zoning' as the permits office", () => {
    for (const text of ["Building & Zoning", "Building and Codes", "Zoning & Building"])
      expect(best([link("https://x.gov/p", text)]).permits_licensing?.method, text).toBe(
        "strong_label",
      );
  });
});

// Hand check r4-r6 (2026-12-09): 118 confirmed permits locations on 41 hosts were burn-permit
// pages, most of them a state's single-permit service (Maine's burn-permit portal for Patten ME).
// Such a service is one permit, run by the state: never the government's permits page.
describe("state single-permit services (2026-12-09)", () => {
  const best = (links: { url: string; text: string }[], siteHost?: string) =>
    bestPerCategory(detectFromLinks(links, siteHost ? { siteHost } : {}));

  // Taken from the confirmed locations the hand check found (label as the town's site linked it).
  const SERVICES: [string, string][] = [
    ["http://apps1.web.maine.gov/burnpermit/public/index.html", "BURN PERMITS"],
    ["http://www.dnr.state.mi.us/burnpermits/", "Burn Permit"],
    ["https://www2.dnr.state.mi.us/BurnPermits/", "Can I Burn Today?"],
    ["https://nh.burnsafeamerica.com/", "Online Fire Permits"],
    ["https://dnr.wisconsin.gov/topic/forestfire/permits", "Burning Permit"],
    ["http://dnr.wi.gov/topic/ForestFire/permits.html", "Permits"],
    ["http://www.dnr.state.mn.us/forestry/fire/questions.html", "Burning Permits"],
    ["http://www.michigandnr.com/burnpermits", "Department of Natural Resources"],
    ["https://www.michigan.gov/dnr/0,4570,7-350-79136_79237_80917_81046---,00.html", "Burn Permit"],
    ["https://gatrees.org/burn-permits-and-notifications", "Burn Permits"],
    ["https://apps.dnr.wi.gov/burnpermits", "Apply for Burning Permit"],
    ["https://www.ncforestservice.gov/burn_permits/burn_permits_main.htm", "Burn Permit"],
    ["https://tn.firesponse.com/burn-permit/public-restrictions/", "Obtain a Burn Permit"],
    ["https://sfm.nebraska.gov/fire-departments/burn-permits", "Burn Permit"],
    ["https://burnpermit.fire.ca.gov/", "On-Line Burning Permits"],
    ["https://app.georgiaburnpermits.com/", "Burn Permits"],
    ["https://app.egovmt.com/burnpermit/", "Click Here to Get a Burn Permit"],
  ];

  it("recognises every state single-permit service the hand check found", () => {
    for (const [url, text] of SERVICES)
      expect(isStateSinglePermitService(url, text), url).toBe(true);
    // Every listed service host is one of them, with no label at all.
    for (const host of STATE_PERMIT_SERVICE_HOSTS)
      expect(isStateSinglePermitService(`https://${host}/`, ""), host).toBe(true);
  });

  it("does not take a state's other pages, or a town's own pages, for one", () => {
    for (const [url, text] of [
      // A town's own site on a state domain (Auburn KY), its own burn page or permits page.
      ["https://auburn.ky.gov/burn-permits", "Burn Permits"],
      ["https://www.townofx.nh.gov/building-permits", "Building Permits"],
      // A state's licensing page that is not one permit.
      ["https://www.maine.gov/pfr/professionallicensing", "Professional Licensing"],
      // A town-run form on a state forms service is not a burn permit.
      ["https://secure.kentucky.gov/formservices/Auburn/YardSalePermit", "Yard Sale Permit"],
      ["https://www.burkburnett.org/permits", "Permits"],
    ] as const)
      expect(isStateSinglePermitService(url, text, "auburn.ky.gov"), url).toBe(false);
  });

  it("judges a town on a state's domain by the link's host, not the site's", () => {
    // Its own pages are never one; the state agency it links still is (verification agrees).
    expect(
      isStateSinglePermitService(
        "https://auburn.ky.gov/burn-permits",
        "Burn Permits",
        "auburn.ky.gov",
      ),
    ).toBe(false);
    expect(
      isStateSinglePermitService("https://forestry.ky.gov/burn", "Burn Permit", "auburn.ky.gov"),
    ).toBe(true);
    expect(
      best([link("https://forestry.ky.gov/burn", "Burn Permit")], "auburn.ky.gov")
        .permits_licensing,
    ).toBeUndefined();
  });

  it("does not read a place name as burning", () => {
    for (const [url, text] of [
      ["https://www.dnr.state.mn.us/parks/burnsville.html", "Parks"],
      ["https://mn.gov/x", "Burnsville Permits"],
      ["https://www.maine.gov/burnham/licenses", "Licenses"],
    ] as const)
      expect(isStateSinglePermitService(url, text), url).toBe(false);
  });

  it("does not penalise the site's own pages from its sitemap", () => {
    // Sitemap URLs are the site's own: auburn.ky.gov's building page keeps its score.
    const own = detectFromSitemap(["https://auburn.ky.gov/building-permits"]);
    expect(own.find((h) => h.category === "permits_licensing")?.score).toBeGreaterThan(0.45);
    expect(
      linkPenalty("permits_licensing", "https://auburn.ky.gov/permits", "Permits", "auburn.ky.gov"),
    ).toBe(0);
  });

  it("never proposes one for permits, even as the only link", () => {
    for (const [url, text] of SERVICES)
      expect(best([link(url, text)], "pattenmaine.org").permits_licensing, url).toBeUndefined();
    expect(
      best(
        [
          link("http://apps1.web.maine.gov/burnpermit/public/index.html", "Burn Permits"),
          link("https://pattenmaine.org/forms", "Forms and Permits"),
        ],
        "pattenmaine.org",
      ).permits_licensing?.url,
    ).toBe("https://pattenmaine.org/forms");
  });

  it("penalises any other state page for permits, as for elections", () => {
    const state = "https://www.maine.gov/pfr/professionallicensing";
    expect(linkPenalty("permits_licensing", state, "Licensing", "pattenmaine.org")).toBeGreaterThan(
      0.3,
    );
    // A site that is itself a state's is not penalised for linking one.
    expect(linkPenalty("permits_licensing", state, "Licensing", "www.maine.gov")).toBe(0);
    expect(
      best(
        [link(state, "Licenses"), link("https://pattenmaine.org/permits", "Permits")],
        "pattenmaine.org",
      ).permits_licensing?.url,
    ).toBe("https://pattenmaine.org/permits");
  });

  it("leaves the state service for other categories alone", () => {
    expect(
      linkPenalty("notices_news", "http://apps1.web.maine.gov/burnpermit/public/index.html", ""),
    ).toBe(0);
  });
});
