// The 2026-12 budget accuracy audit (docs/audits/2026-12-budget-accuracy.md): fresh accuracy was
// 81.4%. Its rejects were OpenGov product hosts that are not a budget, and office pages with no
// budget documents (rulings/odw-budget-office-pages). These guards keep both from confirming.
import { describe, expect, it } from "vitest";
import { detectFromLinks } from "../essentials-detect.js";
import { VERIFY_REASONS, budgetDocumentLinks, checkPage } from "../essentials-verify.js";
import type { VerifyPage } from "../essentials-verify.js";
import { isOpenGovBudgetProduct, vendorStanding } from "../vendors.js";

const page = (over: Partial<VerifyPage>): VerifyPage => ({
  category: "budget_finance",
  url: "https://town.gov/finance",
  access: "ok",
  status: 200,
  contentType: "text/html",
  body: "",
  ...over,
});

// Every OpenGov host shape the audit's addendum counted (283 rejects; 28 + 39 kept).
const OPENGOV_NOT_BUDGET = [
  "https://cityofx.portal.opengov.com/",
  "https://cityofx.portal.opengov.com/categories/1072/record-types/6789",
  "https://cityofx.portal.opengov.com/search",
  "https://procurement.opengov.com/portal/cityofx",
  "https://procurement.opengov.com/signup",
  "https://cityofx.pay.opengov.com/utility",
  "https://cityofx.taxandrevenue.opengov.com/",
  "https://communityfeedback.opengov.com/portal/cityofx",
  // OpenGov's own site: marketing, not a government's page.
  "https://opengov.com/products/budgeting-and-planning",
  "https://www.opengov.com/budgeting",
];
const OPENGOV_BUDGET = [
  "https://stories.opengov.com/cityofx/published/abc123",
  "https://cityofx.opengov.com/",
  "https://cityofx.opengov.com/transparency#/12345/accountType=revenues",
  "https://cityofx.opengov.com/data",
];

describe("OpenGov: only its budget and transparency products are the budget", () => {
  it("rejects permitting, procurement, payment, tax and forum hosts", () => {
    for (const url of OPENGOV_NOT_BUDGET) {
      expect(isOpenGovBudgetProduct(url), url).toBe(false);
      expect(vendorStanding("budget_finance", url), url).toBe("not_portal");
      const body = `<title>Online Permitting</title><h1>Budget</h1><p>${"Annual budget. ".repeat(20)}</p>`;
      expect(checkPage(page({ url, body, ownSiteLink: true })), url).toEqual({
        verdict: "rejected",
        reason: "vendor_not_portal",
      });
    }
  });

  it("keeps budget stories and a government's transparency site", () => {
    for (const url of OPENGOV_BUDGET) {
      expect(isOpenGovBudgetProduct(url), url).toBe(true);
      expect(vendorStanding("budget_finance", url), url).toBe("portal");
      expect(checkPage(page({ url, body: "<div id=app></div>", ownSiteLink: true })), url).toEqual({
        verdict: "confirmed",
        reason: "vendor_page",
      });
    }
  });

  it("classifies every host shape the audit found (completeness)", () => {
    const shapes = [...OPENGOV_NOT_BUDGET, ...OPENGOV_BUDGET].map((u) =>
      new URL(u).hostname.replace(/^cityofx\./, "<tenant>."),
    );
    expect(new Set(shapes)).toEqual(
      new Set([
        "<tenant>.portal.opengov.com",
        "procurement.opengov.com",
        "<tenant>.pay.opengov.com",
        "<tenant>.taxandrevenue.opengov.com",
        "communityfeedback.opengov.com",
        "opengov.com",
        "www.opengov.com",
        "stories.opengov.com",
        "<tenant>.opengov.com",
      ]),
    );
  });

  it("is never detected as the budget, so the government's real budget link wins", () => {
    const hits = detectFromLinks([
      { url: "https://cityofx.portal.opengov.com/", text: "Online Permitting" },
      { url: "https://procurement.opengov.com/portal/cityofx", text: "Bid Postings" },
      { url: "https://town.gov/budget", text: "Budget" },
    ]).filter((h) => h.category === "budget_finance");
    expect(hits.map((h) => h.url)).toEqual(["https://town.gov/budget"]);
  });

  it("rejects OpenGov's own service hosts, but not an address that only carries one", () => {
    for (const url of [
      "https://go.opengov.com/budget",
      "https://help.opengov.com/x",
      "https://community.opengov.com/",
      "https://login.opengov.com/",
      "https://permits.opengov.com/x",
      "https://controlpanel.opengov.com/transparency-reporting/cityofx",
      "https://stories.opengov.com/",
    ])
      expect(vendorStanding("budget_finance", url), url).toBe("not_portal");
    expect(vendorStanding("budget_finance", "https://cityofx.opengov.com./transparency")).toBe(
      "portal",
    );
    // A CMS redirect wrapper on the government's own host is judged as before (a portal by its query).
    expect(
      vendorStanding(
        "budget_finance",
        "https://town.gov/redirect?url=https://cityofx.opengov.com/transparency",
      ),
    ).toBe("portal");
  });

  it("rejects a transparency address that redirects into a non-budget OpenGov app", () => {
    expect(
      checkPage(
        page({
          url: "https://cityofx.opengov.com/",
          finalUrl: "https://cityofx.portal.opengov.com/",
          body: "<title>Permitting</title><div id=app></div>",
          ownSiteLink: true,
        }),
      ),
    ).toEqual({ verdict: "rejected", reason: "vendor_not_portal" });
  });

  it("does not touch other vendors or categories (ClearGov budget books stay)", () => {
    expect(
      vendorStanding("budget_finance", "https://county-wilson-tn-budget-book.cleargov.com/11462"),
    ).toBe("portal");
    expect(vendorStanding("meetings", "https://cityofx.portal.opengov.com/")).toBeNull();
  });
});

const office = (content: string, extra = "") =>
  `<html><head><title>Treasurer | Town of X</title></head><body>
  <nav><a href="/">Home</a><a href="/departments">Departments</a></nav>${extra}
  <h1>Treasurer</h1><p>${"The treasurer collects taxes and manages the town's budget and finances. ".repeat(4)}</p>
  ${content}
  <footer><a href="/contact">Contact</a></footer></body></html>`;

describe("office pages must hold or link budget documents (rulings/odw-budget-office-pages)", () => {
  const check = (body: string, url = "https://town.gov/treasurer") =>
    checkPage(page({ url, body }));

  it("rejects an office page whose only documents are tax lists, election notices or job forms", () => {
    const body = office(`<ul>
      <li><a href="/docs/FY26+RE+Delinquent+Tax+List.pdf">FY26 Delinquent Real Estate Tax List</a></li>
      <li><a href="/docs/2026-tax-bills.pdf">2026 Tax Bills</a></li>
      <li><a href="/elections/campaign-finance">Campaign Financial Reports</a></li>
      <li><a href="/docs/election-notice.pdf">Notice of Election</a></li>
      <li><a href="/docs/job-application.pdf">Job Application</a></li>
      <li><a href="/pay">Pay Your Taxes Online</a></li></ul>`);
    expect(budgetDocumentLinks(body, "https://town.gov/treasurer")).toBe(0);
    expect(check(body)).toEqual({ verdict: "rejected", reason: "budget_office_no_documents" });
  });

  it("confirms an office page that holds budget or audit documents", () => {
    for (const link of [
      `<a href="/uploads/audited-statements-2025.pdf">Audited Financial Statements</a>`,
      `<a href="/DocumentCenter/View/123">FY 2026 Adopted Budget</a>`,
      `<a href="/files/acfr_2025.pdf">Download</a>`,
      `<a href="/docs/presupuesto-2026.pdf">Presupuesto 2026</a>`,
    ]) {
      const body = office(link);
      expect(budgetDocumentLinks(body, "https://town.gov/treasurer"), link).toBeGreaterThan(0);
      expect(check(body).verdict, link).toBe("confirmed");
    }
  });

  it("confirms an office page one hop from its budget documents (Hidalgo County's budget process page)", () => {
    const body = office(`<a href="/2027-budget-process">2027 Budget Process</a>`);
    expect(check(body, "https://county.gov/auditor").verdict).toBe("confirmed");
  });

  it("counts a department's sub-pages in its menu or sidebar (CivicPlus lists them in <nav> and <aside>)", () => {
    const body = office(
      "",
      `<aside><nav><a href="/1881/Budget-Resources">Budget Resources</a></nav></aside>`,
    );
    expect(check(body, "https://www.cocoafl.gov/1891/Treasury").verdict).toBe("confirmed");
  });

  it("finds document links in collapsed or late sections of the page", () => {
    const body = office(
      `<div class="accordion" style="display:none"><a href="/files/budget-2026.pdf">2026</a></div>`,
    );
    expect(check(body).verdict).toBe("confirmed");
  });

  it("does not count an energy audit, a utility bill, a share button or a link to the page itself", () => {
    const url = "https://town.gov/finance-and-budget";
    const body = office(`<a href="/home-energy-audit">Home Energy Audit</a>
      <a href="/utility-billing">Utility Billing</a>
      <a href="https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}">Share on X</a>
      <a href="https://www.facebook.com/sharer.php?u=${url}">Facebook</a>
      <a href="${url}/">Finance and Budget</a>
      <a href="javascript:__doPostBack('budget')">Budget</a>`);
    expect(budgetDocumentLinks(body, url)).toBe(0);
    expect(check(body, url)).toEqual({ verdict: "rejected", reason: "budget_office_no_documents" });
  });

  it("leaves a page whose title names the budget or a financial report to the content check", () => {
    // Its documents may load by script, or carry labels such as "May 2026 Report" (2026-12 replay).
    for (const title of ["Budget & Planning", "Financial Report"]) {
      const body = `<title>${title}</title><h1>${title}</h1><p>${"The township board reviews the budget each month. ".repeat(4)}</p>`;
      expect(check(body, "https://town.gov/p").verdict, title).toBe("confirmed");
    }
  });

  it("holds an office page with nothing to read as unreadable, never rejected", () => {
    const body = `<title>Treasurer</title><h1>Treasurer</h1><h2>Office</h2><h2>Staff</h2><h3>Budget</h3><div id="root">Loading...</div>`;
    expect(check(body)).toEqual({ verdict: "unreadable", reason: "empty_page" });
  });

  it("does not count the site-wide menu in the header or footer", () => {
    const body = office(
      '<a href="/docs/2026-tax-bills.pdf">2026 Tax Bills</a>',
      `<header><nav><a href="/government/budget">Budget</a><a href="/transparency">Financial Transparency</a></nav></header>`,
    ).replace("<footer>", `<footer><a href="/acfr">ACFR</a>`);
    expect(budgetDocumentLinks(body, "https://town.gov/treasurer")).toBe(0);
    expect(check(body)).toEqual({ verdict: "rejected", reason: "budget_office_no_documents" });
  });

  it("does not count fiscal-year labels, other bodies' reports or the audit committee", () => {
    for (const link of [
      `<a href="/docs/fy26-holiday-schedule.pdf">FY26 Holiday Schedule</a>`,
      `<a href="/docs/rates.pdf">FY2026 Water and Sewer Rates</a>`,
      `<a href="/docs/tax-rate.pdf">FY2026 Tax Rate</a>`,
      `<a href="/docs/abatement.pdf">FY26 Abatement Application</a>`,
      `<a href="/police/annual-report">Police Annual Report</a>`,
      `<a href="/boards/audit-committee">Audit Committee</a>`,
      `<a href="/rec">Budget-friendly recreation</a>`,
    ])
      expect(budgetDocumentLinks(office(link), "https://town.gov/treasurer"), link).toBe(0);
    expect(
      budgetDocumentLinks(
        office(`<a href="/budget-input">Budget: Share your input</a>`),
        "https://town.gov/treasurer",
      ),
    ).toBe(1);
  });

  it("reads the same lead as the content check: a logo <h1> does not hide the page's budget heading", () => {
    const body = `<title>City of X</title><div class="logo"><h1>City of X</h1></div><h2>Annual Budget</h2>
      <p>${"The adopted budget is shown below. ".repeat(6)}</p><iframe src="https://docs.x.gov/embed/budget"></iframe>`;
    expect(check(body, "https://x.gov/departments/budget").verdict).toBe("confirmed");
  });

  it("leaves other categories alone", () => {
    const body = `<title>Clerk</title><h1>Clerk</h1><p>${"Council meeting agendas and minutes. ".repeat(6)}</p>`;
    expect(
      checkPage(page({ category: "meetings", url: "https://town.gov/agendas", body })).verdict,
    ).toBe("confirmed");
  });

  it("names the new reason in the registry", () => {
    expect(VERIFY_REASONS).toContain("budget_office_no_documents");
  });

  it("handles empty, malformed and non-ASCII pages", () => {
    expect(budgetDocumentLinks("", "https://town.gov/")).toBe(0);
    expect(budgetDocumentLinks(`<a href="http://[bad">Budget</a>`, "https://town.gov/")).toBe(0);
    expect(budgetDocumentLinks(`<a href="/doc/r%E9sum%">Budget</a>`, "https://town.gov/")).toBe(1);
    expect(
      budgetDocumentLinks(
        `<a href="/doc/r%C3%A9sum%C3%A9-budget.pdf">Résumé — Budget</a>`,
        "https://town.gov/",
      ),
    ).toBe(1);
  });
});

// 2026-12-02 follow-up: label fixes found by the post-merge hand check, and a guard for budget
// notices, events, minutes, committee and empty pages (18 of 33 wrong cells in the fresh sample).
describe("budget document labels the first rule missed", () => {
  const count = (link: string) => budgetDocumentLinks(office(link), "https://town.gov/treasurer");

  it("reads a word glued to a year in the address (Lowhill Twp PA's 2026budget.pdf)", () => {
    expect(count(`<a href="/forms/2026budget.pdf">HERE</a>`)).toBeGreaterThan(0);
    expect(count(`<a href="/forms/budget2026.pdf">HERE</a>`)).toBeGreaterThan(0);
  });

  it("counts financial records, financial information, a government's finances and auditor's reports", () => {
    for (const link of [
      `<a href="/public-records/by-category/finance">Financial Records</a>`,
      `<a href="/auditor/financial-information">Financial Information</a>`,
      `<a href="/countyfinances.html">County Finances</a>`,
      `<a href="/docs/x.pdf">AUDITOR_REPORT FY2024.pdf</a>`,
      `<a href="/docs/y.pdf">Independent Auditor's Report 2025</a>`,
    ])
      expect(count(link), link).toBeGreaterThan(0);
    // Personal or business finances are not a government's.
    expect(count(`<a href="/blog/tag/business-finances/">Business Finances</a>`)).toBe(0);
  });

  it("reads the sentence before an 'Archive Center' or 'here' link (Sibley County MN)", () => {
    expect(
      count(
        `<p>Annual Budget View the Annual Budget in the <a href="/Archive.aspx?AMID=3">Archive Center</a>.</p>`,
      ),
    ).toBeGreaterThan(0);
    expect(
      count(
        `<p>Aggregate Tax Reports View the Aggregate Tax Reports in the <a href="/Archive.aspx?AMID=4">Archive Center</a>.</p>`,
      ),
    ).toBe(0);
    expect(count(`<p>Contact the office for directions. <a href="/map">here</a></p>`)).toBe(0);
  });
});

describe("budget notices, events, minutes, committees and empty pages need a document", () => {
  const check = (url: string, title: string, text: string, extra = "") =>
    checkPage(
      page({ url, body: `<title>${title}</title><h1>${title}</h1><p>${text}</p>${extra}` }),
    );
  const prose = "The board will review the township budget for next year in the town hall. ".repeat(
    3,
  );

  it("rejects a hearing notice, a workshop, minutes, a news post and an event with no document", () => {
    const pages: [string, string][] = [
      ["https://town.gov/2027-budget-hearing-notice/", "2027 Budget Hearing Notice"],
      ["https://town.gov/post/budget-workshop", "Budget Workshop and Approval of Expenses"],
      [
        "https://town.gov/august-27-2025-budget-workshop",
        "August 27, 2025 Budget Workshop Minutes",
      ],
      [
        "https://county.gov/news/supervisors-pass-fy27-budget/",
        "Supervisors pass FY27 budget | County News",
      ],
      ["https://town.gov/event/2AUQ/town-budget-meeting", "Town Budget meeting"],
      ["https://village.gov/notices/2025-financial-report/", "2025 Financial Report"],
      ["https://city.gov/2019/01/09/1681-budget-fy-2019/", "1681 – Budget FY 2019"],
    ];
    for (const [url, title] of pages)
      expect(check(url, title, prose), title).toEqual({
        verdict: "rejected",
        reason: "budget_no_documents",
      });
  });

  it("rejects a budget committee page with no document, and keeps one that links the budget", () => {
    expect(check("https://town.gov/budgetcommittee/", "Budget Committee", prose).reason).toBe(
      "budget_no_documents",
    );
    expect(
      check(
        "https://city.gov/budget.php",
        "Budget Committee",
        prose,
        `<a href="/annual-budget-reports.php">Annual Budget Reports</a>`,
      ).verdict,
    ).toBe("confirmed");
  });

  it("keeps a hearing notice that links the proposed budget", () => {
    expect(
      check(
        "https://town.gov/notices/budget-hearing",
        "Budget Hearing Notice",
        prose,
        `<a href="/docs/2027-proposed-budget.pdf">Proposed 2027 Budget</a>`,
      ).verdict,
    ).toBe("confirmed");
  });

  it("rejects a budget page that says it has no documents yet", () => {
    for (const text of [
      "Budget No documents found.",
      "Information about the FY2021 Budget will be added as it becomes available.",
      "No documents have been uploaded to this archive yet.",
    ])
      expect(check("https://town.gov/budget/", "Budget", `${text} ${prose}`), text).toEqual({
        verdict: "rejected",
        reason: "budget_no_documents",
      });
    // ... unless its list does hold documents (Port Leyden NY's "No files found." above a file list).
    expect(
      check(
        "https://village.gov/financial-information",
        "Financial Information",
        `No files found. ${prose}`,
        `<a href="/download_file/1">General Budget 26-27.pdf</a>`,
      ).verdict,
    ).toBe("confirmed");
  });

  it("leaves a budget page with its documents, and other categories, alone", () => {
    expect(
      check("https://town.gov/budget", "Budget", prose, `<a href="/b.pdf">2026 Adopted Budget</a>`)
        .verdict,
    ).toBe("confirmed");
    expect(
      checkPage(
        page({
          category: "meetings",
          url: "https://town.gov/news/meeting-notice",
          body: `<title>Council Meeting Notice</title><h1>Council Meeting Notice</h1><p>${"Council meeting agendas and minutes. ".repeat(6)}</p>`,
        }),
      ).verdict,
    ).toBe("confirmed");
  });

  it("does not count a link to the hearing notice itself, and reads news-and-notices sections", () => {
    const notice = `<a href="/wp-content/plugins/pdfjs/viewer.html?file=/uploads/2027-Budget-Hearing-Meeting-Notice.pdf">View Fullscreen</a>`;
    expect(budgetDocumentLinks(notice, "https://town.gov/x")).toBe(0);
    expect(
      check(
        "https://village.gov/news-and-notices/2025-financial-report/",
        "2025 Financial Report",
        prose,
      ),
    ).toEqual({ verdict: "rejected", reason: "budget_no_documents" });
  });

  it("names the new reason in the registry", () => {
    expect(VERIFY_REASONS).toContain("budget_no_documents");
  });
});

// Independent review of the follow-up (2026-12-02): real budget pages and links that must survive.
describe("budget pages and documents the notice and label rules must keep", () => {
  const yearDocs = `<a href="/DocumentCenter/View/101/FY2026-Adopted">FY 2026 Adopted</a>`;
  const body = (title: string, rest: string) =>
    `<title>${title}</title>${rest}<p>${"The annual budget is the city's financial plan. ".repeat(4)}</p>${yearDocs}`;
  const check = (url: string, html: string) => checkPage(page({ url, body: html }));

  it("keeps a budget page whose site name or section headings carry an event word", () => {
    for (const html of [
      body("Budget | Newport News, VA", "<h1>Budget</h1>"),
      body("Budget - Kanawha County Commission", "<h1>Budget</h1>"),
      body("Annual Budget", "<h1>Annual Budget</h1><h2>Budget Calendar & Public Hearings</h2>"),
      body("Annual Budget", "<h1>Annual Budget</h1><h2>Latest News</h2>"),
    ])
      expect(check("https://city.gov/budget", html).verdict, html.slice(0, 60)).toBe("confirmed");
  });

  it("does not read a widget's 'no events found' or 'coming soon' as an empty budget page", () => {
    const widget = `<div class="widget">${"Town hall news and notes. ".repeat(20)}Upcoming Events: No events found. Check back soon. Online bill pay coming soon!</div>`;
    expect(
      check("https://city.gov/budget", body("Budget", `<h1>Budget</h1>${widget}`)).verdict,
    ).toBe("confirmed");
  });

  it("keeps a dated budget archive address that is not a post", () => {
    expect(
      check("https://county.gov/finance/budget/2025/10/", body("Budget", "<h1>Budget</h1>"))
        .verdict,
    ).toBe("confirmed");
  });

  it("counts a budget document filed under notices or named for its hearing", () => {
    const n = (link: string) => budgetDocumentLinks(link, "https://town.gov/treasurer");
    expect(n(`<a href="/public-notices/2026-adopted-budget.pdf">2026 Adopted Budget</a>`)).toBe(1);
    expect(n(`<a href="/b.pdf">FY2027 Proposed Budget – Public Hearing Presentation</a>`)).toBe(1);
    expect(n(`<a href="/n.pdf">Notice of Budget Hearing</a>`)).toBe(0);
  });

  it("ignores 'here' links that are mail, anchors or the page itself, or follow another block", () => {
    const n = (html: string) => budgetDocumentLinks(html, "https://town.gov/treasurer");
    expect(
      n(
        `<p>For questions about the annual budget email the director <a href="mailto:name.removed@town.gov">here</a></p>`,
      ),
    ).toBe(0);
    expect(n(`<h3>Budget Information</h3><p>Contact us <a href="#">click here</a></p>`)).toBe(0);
    expect(
      n(`<h2>Annual Audit</h2><p>Sign up for e-news alerts <a href="/notify">here</a></p>`),
    ).toBe(0);
    expect(n(`<p>View the annual budget <a href="https://town.gov/treasurer">here</a></p>`)).toBe(
      0,
    );
  });

  it("stays fast on an unclosed anchor tag repeated across a page", () => {
    // Guards against catastrophic regex backtracking, which grows at least quadratically on this
    // 300k-character page; linear parsing takes ~0.4 s locally. The limit was 2 s, which loaded CI
    // runners crossed at random (2.9 s, 3.2 s); 10 s still catches backtracking by a wide margin.
    const html = ("<a href=x " + "q".repeat(300)).repeat(1000);
    const t = performance.now();
    budgetDocumentLinks(html, "https://town.gov/");
    expect(performance.now() - t).toBeLessThan(10_000);
  }, 20_000);
});
