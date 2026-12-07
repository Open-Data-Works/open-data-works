// Budget guard false rejects after #229 (docs/audits/2026-12-budget-guards.md, addendum): Rome NY
// lists its budget books by script, Tattnall County GA links its budget files with javascript:
// download links, and Leicester NY's budget post holds the PDF in a Wix file widget past the page
// cap. A guard reject only stands when neither the page nor its rendered copy links a document.
import { describe, expect, it } from "vitest";
import {
  BUDGET_GUARD_REASONS,
  VERIFY_REASONS,
  budgetDocumentLinks,
  checkPage,
  needsRenderedCheck,
  parseVerifyReports,
  MAX_VERIFY_PAGE_CHARS,
} from "../essentials-verify.js";
import type { VerifyPage } from "../essentials-verify.js";

const page = (over: Partial<VerifyPage>): VerifyPage => ({
  category: "budget_finance",
  url: "https://romeny.gov/treasurer-purchasing/",
  access: "ok",
  status: 200,
  contentType: "text/html",
  body: "",
  ...over,
});

const office = (content: string) =>
  `<html><head><title>Treasurer &amp; Purchasing | City of Rome</title></head><body>
  <h1>Treasurer &amp; Purchasing</h1><p>${"The treasurer collects taxes and manages the city's budget and purchasing. ".repeat(4)}</p>
  ${content}</body></html>`;

const n = (html: string, base = "https://town.gov/finance") => budgetDocumentLinks(html, base);

describe("script download links (Tattnall County GA's document center)", () => {
  it("counts a javascript: download link whose label names a budget document", () => {
    expect(n(`<a href="javascript:DownloadFile(10276);">FY 2026 Budget Resolution</a>`)).toBe(1);
    expect(n(`<a href="javascript:DownloadFile(10493);">Financial Report FY2025</a>`)).toBe(1);
    expect(n(`<a href='javascript:openDocument("abc")'>2025 Audit</a>`)).toBe(1);
  });

  it("does not count menu toggles, other documents, notices or void links", () => {
    expect(n(`<a href="javascript:void(0)">Budget</a>`)).toBe(0);
    expect(n(`<a href="javascript:;">Finance &amp; Budget</a>`)).toBe(0);
    expect(n(`<a href="javascript:toggleMenu('budget')">Budget</a>`)).toBe(0);
    // Tabs, windows and "more" toggles are not downloads, whatever they are labelled.
    expect(n(`<a href="javascript:openTab('budget')">Budget</a>`)).toBe(0);
    expect(n(`<a href="javascript:window.open('/notices/x')">Budget</a>`)).toBe(0);
    expect(n(`<a href="javascript:viewMore()">Annual Budget</a>`)).toBe(0);
    expect(n(`<a href="javascript:document.getElementById('b').click()">Budget</a>`)).toBe(0);
    expect(n(`<a href="javascript:DownloadFile(10611);">2026 Tax Digest</a>`)).toBe(0);
    expect(
      n(`<a href="javascript:DownloadFile(10605);">Public Hearing Notice - FY 2027 Budget</a>`),
    ).toBe(0);
  });

  it("confirms Tattnall's Finance folder instead of rejecting it", () => {
    const body = office(`<ul>
      <li><a href="javascript:DownloadFile(10611);">2026 Tax Digest and 5-Year History of Levy</a></li>
      <li><a href="javascript:DownloadFile(10276);">FY 2026 Budget Resolution</a></li></ul>`);
    expect(
      checkPage(page({ url: "https://county.gov/document_center.cfm?fid=438", body })).verdict,
    ).toBe("confirmed");
  });
});

describe("file widgets and embedded documents", () => {
  const wix = (name: string, ext = ".pdf") =>
    `<div data-hook="file-upload-viewer"><button type="button"><div><span class="a" data-hook="file-upload-name">${name}</span><span data-hook="file-upload-extension">${ext}</span></div><div>Download PDF • 402KB</div></button></div>`;

  it("counts a Wix file widget whose file names a budget document (Leicester NY)", () => {
    expect(n(wix("2027  Preliminary History - Leicester"))).toBe(0); // no budget word in the name
    expect(n(wix("2027 Preliminary Budget"))).toBe(1);
    expect(n(wix("Annual Financial Report 2025", ".xlsx"))).toBe(1);
  });

  it("does not count a widget file that is not a budget document", () => {
    expect(n(wix("Budget Hearing Notice"))).toBe(0);
    expect(n(wix("Dog License Form"))).toBe(0);
  });

  it("counts an embedded budget PDF, not an embedded map or video", () => {
    expect(n(`<iframe src="/files/2026-adopted-budget.pdf"></iframe>`)).toBe(1);
    expect(n(`<embed type="application/pdf" src="https://town.gov/docs/FY26_Budget.pdf">`)).toBe(1);
    expect(n(`<object data="/docs/audit-2025.pdf"></object>`)).toBe(1);
    expect(n(`<iframe src="https://www.youtube.com/embed/budget-workshop"></iframe>`)).toBe(0);
    expect(n(`<iframe src="https://maps.google.com/?q=budget+inn"></iframe>`)).toBe(0);
  });
});

describe("the rendered page decides a guard reject (Rome NY's script-built budget table)", () => {
  const raw = office(`<div id="budgets" data-src="/wp-json/budgets"></div>
    <ul><li><a href="/docs/property-tax-schedule.pdf">Property Tax Schedule</a></li></ul>`);
  const rendered =
    office(`<table><tr><td><a href="https://romeny.gov/wp-content/uploads/2026/02/FINAL-BUDGET-BOOK-11.17.25.pdf">Budget 2026</a></td></tr></table>
    <ul><li><a href="/docs/property-tax-schedule.pdf">Property Tax Schedule</a></li></ul>`);

  it("rejects on the raw page alone, and asks for a rendered check first", () => {
    expect(checkPage(page({ body: raw }))).toEqual({
      verdict: "rejected",
      reason: "budget_office_no_documents",
    });
    expect(needsRenderedCheck(page({ body: raw }))).toBe(true);
  });

  it("confirms when the rendered page links the budget", () => {
    expect(checkPage(page({ body: raw, renderedBody: rendered })).verdict).toBe("confirmed");
    expect(needsRenderedCheck(page({ body: raw, renderedBody: rendered }))).toBe(false);
  });

  it("still rejects when the rendered page links no budget document either", () => {
    expect(checkPage(page({ body: raw, renderedBody: raw }))).toEqual({
      verdict: "rejected",
      reason: "budget_office_no_documents",
    });
    // An empty render (the browser gave up) is no evidence either way: the raw verdict stands.
    expect(checkPage(page({ body: raw, renderedBody: "" }))).toEqual({
      verdict: "rejected",
      reason: "budget_office_no_documents",
    });
  });

  it("counts only links to files in the rendered copy: a script-built menu does not confirm", () => {
    const menu = office(`<div class="quick-links"><a href="/departments/budget">Budget</a>
      <a href="/finance/annual-budget">Annual Budget</a></div>`);
    expect(checkPage(page({ body: raw, renderedBody: menu }))).toEqual({
      verdict: "rejected",
      reason: "budget_office_no_documents",
    });
    // A document center's file, a download handler or an uploads path is a file.
    for (const link of [
      `<a href="/DocumentCenter/View/123/FY26-Budget">FY 2026 Adopted Budget</a>`,
      `<a href="/wp-content/uploads/2026/02/budget-2026">Budget 2026</a>`,
      `<a href="/handler?action=download&id=7">2025 Audit</a>`,
    ])
      expect(checkPage(page({ body: raw, renderedBody: office(link) })).verdict, link).toBe(
        "confirmed",
      );
  });

  it("applies to the notice and empty-page guard too", () => {
    const post = (extra: string) =>
      `<title>2026 Budget Report</title><h1>2026 Budget Report</h1><p>${"The town board reviewed the budget report for next year. ".repeat(3)}</p>${extra}`;
    const url = "https://www.townofleicesterny.gov/post/2026-budget-report";
    expect(checkPage(page({ url, body: post("") }))).toEqual({
      verdict: "rejected",
      reason: "budget_no_documents",
    });
    expect(needsRenderedCheck(page({ url, body: post("") }))).toBe(true);
    const widget = `<span data-hook="file-upload-name">2027 Preliminary Budget</span><span data-hook="file-upload-extension">.pdf</span>`;
    expect(checkPage(page({ url, body: post(""), renderedBody: post(widget) })).verdict).toBe(
      "confirmed",
    );
  });

  it("never changes a page that is not guard-rejected", () => {
    const budget = `<title>Budget | Town</title><h1>Budget</h1><p>${"Adopted budget. ".repeat(10)}</p>`;
    expect(needsRenderedCheck(page({ body: budget }))).toBe(false);
    expect(checkPage(page({ body: budget, renderedBody: raw }))).toEqual(
      checkPage(page({ body: budget })),
    );
    // Other categories, other failures (a 404, a PDF) are never rendered.
    expect(needsRenderedCheck(page({ category: "meetings", body: raw }))).toBe(false);
    expect(needsRenderedCheck(page({ body: raw, status: 404 }))).toBe(false);
    expect(needsRenderedCheck(page({ body: raw, contentType: "application/pdf" }))).toBe(false);
    expect(needsRenderedCheck(page({ body: raw, access: "blocked_waf" }))).toBe(false);
  });

  it("names only registered reasons as guard reasons", () => {
    for (const r of BUDGET_GUARD_REASONS) expect(VERIFY_REASONS).toContain(r);
    expect([...BUDGET_GUARD_REASONS].sort()).toEqual([
      "budget_no_documents",
      "budget_office_no_documents",
    ]);
  });
});

describe("parseVerifyReports: the rendered page", () => {
  const report = (over: Record<string, unknown> = {}) => ({
    location_id: 1,
    access: "ok",
    fetched_at: "2026-12-02T05:00:00Z",
    status: 200,
    final_url: "https://romeny.gov/treasurer-purchasing/",
    content_type: "text/html",
    body: "<h1>Treasurer</h1>",
    ...over,
  });
  const parsed = (over: Record<string, unknown>) => {
    const p = parseVerifyReports({ via: "c", reports: [report(over)] });
    return p.ok ? p.reports[0]?.renderedBody : "refused";
  };

  it("carries it when sent, capped like the page", () => {
    expect(parsed({ rendered_body: "<a>x</a>" })).toBe("<a>x</a>");
    expect(parsed({})).toBeNull();
    expect(parsed({ rendered_body: null })).toBeNull();
    expect(parsed({ rendered_body: "x".repeat(MAX_VERIFY_PAGE_CHARS + 10) })).toHaveLength(
      MAX_VERIFY_PAGE_CHARS,
    );
  });

  it("refuses a rendered page that is not a string", () => {
    expect(parsed({ rendered_body: 3 })).toBe("refused");
    expect(parsed({ rendered_body: { html: "" } })).toBe("refused");
  });
});
