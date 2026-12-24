import { describe, it, expect } from "vitest";
import {
  extractOutboundLinks,
  extractOutboundLinksWithText,
  matchVendor,
  isDocumentUrl,
  sameOrigin,
  compactHtml,
  pageBaseUrl,
} from "../html.js";
import { VENDOR_FINGERPRINTS } from "../vendors.js";

const DEFAULT_VENDOR_PATTERNS = VENDOR_FINGERPRINTS.meetings;

describe("extractOutboundLinks", () => {
  it("resolves relative and absolute hrefs against the base URL, deduped", () => {
    const html = `
      <a href="/agendas">Agendas</a>
      <a href="https://portal.civicclerk.com/gov-city">CivicClerk</a>
      <a href="https://portal.civicclerk.com/gov-city">duplicate</a>
      <a href="#section">skip me</a>
    `;
    const links = extractOutboundLinks(html, "https://x.gov/council/meetings");
    expect(links).toEqual(["https://x.gov/agendas", "https://portal.civicclerk.com/gov-city"]);
  });

  it("returns an empty array for a page with no links", () => {
    expect(extractOutboundLinks("<p>no links here</p>", "https://x.gov/")).toEqual([]);
  });
});

describe("matchVendor", () => {
  it("returns the first pattern (priority order) that matches any link", () => {
    const links = ["https://x.gov/about", "https://cityofx.granicus.com/ViewPublisher.php"];
    const match = matchVendor(links, DEFAULT_VENDOR_PATTERNS);
    expect(match).toEqual({ vendor: "granicus", resolvedUrl: links[1] });
  });

  it("returns null when no link matches any pattern", () => {
    const links = ["https://x.gov/about", "https://x.gov/contact"];
    expect(matchVendor(links, DEFAULT_VENDOR_PATTERNS)).toBeNull();
  });
});

describe("isDocumentUrl / sameOrigin", () => {
  it("recognizes document extensions", () => {
    expect(isDocumentUrl("https://x.gov/agendas/foo.pdf")).toBe(true);
    expect(isDocumentUrl("https://x.gov/agendas/foo.PDF?v=2")).toBe(true);
    expect(isDocumentUrl("https://x.gov/agendas/")).toBe(false);
  });

  it("compares origins", () => {
    expect(sameOrigin("https://x.gov/a", "https://x.gov/b")).toBe(true);
    expect(sameOrigin("https://x.gov/a", "https://other.com/b")).toBe(false);
  });
});

describe("extractOutboundLinksWithText", () => {
  it("captures each link's first-seen anchor text, tags stripped", () => {
    const html = `<a href="https://y.org/"><span>Go to</span> City Council</a>`;
    const links = extractOutboundLinksWithText(html, "https://x.gov/departments/council/");
    expect(links).toEqual([{ url: "https://y.org/", text: "Go to City Council" }]);
  });
});

describe("VENDOR_FINGERPRINTS", () => {
  it("every pattern compiles and every label is unique within its category", () => {
    for (const rules of Object.values(VENDOR_FINGERPRINTS)) {
      const labels = rules.map((r) => r.label);
      expect(new Set(labels).size).toBe(labels.length);
      for (const r of rules) expect(() => new RegExp(r.pattern, "i")).not.toThrow();
    }
  });
});

describe("extractOutboundLinksWithText — pilot cases", () => {
  it("reads unquoted hrefs, image alt text and title-only labels", () => {
    const html = `
      <a href=/rtk/form.pdf>Right-to-Know Form</a>
      <a href="/permits"><img src="p.png" alt="Building Permits"></a>
      <a href="/faq" title="Elections"></a>
      <a href="/a?x=1&amp;y=2">Agendas &amp; Minutes</a>`;
    expect(extractOutboundLinksWithText(html, "https://x.gov/")).toEqual([
      { url: "https://x.gov/rtk/form.pdf", text: "Right-to-Know Form" },
      { url: "https://x.gov/permits", text: "Building Permits" },
      { url: "https://x.gov/faq", text: "Elections" },
      { url: "https://x.gov/a?x=1&y=2", text: "Agendas & Minutes" },
    ]);
  });
});

describe("compactHtml", () => {
  it("leaves a page under the cap as it is", () => {
    const page = "<html><script>var a=1</script><a href='/x'>x</a></html>";
    expect(compactHtml(page, 1000)).toBe(page);
  });

  it("keeps the links behind a huge inline head (juneau.org)", () => {
    const head = `<head><style>${"a{}".repeat(200_000)}</style><script src="/app.js"></script><script>${"x".repeat(400_000)}</script><!-- ${"c".repeat(50_000)} --></head>`;
    const page = `<html>${head}<body><nav><a href="/assembly">Assembly</a></nav></body></html>`;
    expect(page.slice(0, 300_000)).not.toContain('href="/assembly"');
    const out = compactHtml(page, 300_000);
    expect(out).toContain('<a href="/assembly">Assembly</a>');
    expect(out).toContain('<script src="/app.js"></script>');
    expect(out.length).toBeLessThan(1000);
  });

  it("does not mistake <scripts> or <styled> for tags, and cuts an unclosed script", () => {
    const pad = "y".repeat(100);
    expect(compactHtml(`<scripts>${pad}</scripts><a href="/a">a</a>`, 50)).toContain("<scripts>");
    expect(compactHtml(`<a href="/a">a</a><SCRIPT>${pad}`, 50)).toBe('<a href="/a">a</a><SCRIPT>');
  });

  it("empties inline SVG ahead of the menu (victoridaho.gov)", () => {
    const logo = `<svg viewBox="0 0 10 10"><path d="${"M1,2 ".repeat(130_000)}"/></svg>`;
    const page = `<html><body>${logo}${logo}<nav><a href="/government">Government</a></nav></body></html>`;
    const out = compactHtml(page, 300_000);
    expect(out).toContain('<a href="/government">Government</a>');
    expect(out).toContain('<svg viewBox="0 0 10 10"></svg>');
  });

  it("slims a tag full of attribute bulk, keeping link and label attributes (Squarespace)", () => {
    const styles = "{&quot;a&quot;:1}".repeat(30_000);
    const page = `<header id="header" data-current-styles="${styles}"><a href="/council" title="Council" data-x="${styles}">Council</a></header><meta name="description" content="${"town ".repeat(120_000)}"><a href="/clerk">Clerk</a>`;
    const out = compactHtml(page, 300_000);
    expect(out).toContain("<header>");
    expect(out).not.toContain("data-current-styles");
    expect(out).toContain('<a href="/council" title="Council">Council</a>');
    expect(out).toContain('<meta name="description">');
    expect(out).toContain('<a href="/clerk">Clerk</a>');
    expect(out.length).toBeLessThan(500);
  });

  it("stays linear on a page of unclosed angle brackets", () => {
    const page = `${"< ".repeat(1_000_000)}<a href="/x">x</a>`;
    const t = Date.now();
    expect(compactHtml(page, 3_000_000 - 1)).toContain('<a href="/x">x</a>');
    expect(Date.now() - t).toBeLessThan(2_000);
  });
});

describe("pageBaseUrl", () => {
  it("resolves relative links against <base href>, else the fetch's final URL", () => {
    const html = `<base href="https://cdn.x.gov/docs/"><a href="a.pdf">Agenda 11/3/2026</a>`;
    expect(pageBaseUrl(html, "https://x.gov/minutes/", "https://x.gov/minutes")).toBe(
      "https://cdn.x.gov/docs/",
    );
    expect(pageBaseUrl("<p>", "https://x.gov/gov/minutes/", "https://x.gov/gov/minutes")).toBe(
      "https://x.gov/gov/minutes/",
    );
    expect(pageBaseUrl("<base href='javascript:x'>", "ftp://x", "https://x.gov/m")).toBe(
      "https://x.gov/m",
    );
  });

  it("reads every link of a page from its base, not its folder (Revize)", () => {
    const page = "https://www.osceola-county.org/residents/townships/union/index.php";
    const html = `<head><base href="https://www.osceola-county.org/" /></head>
      <a href="residents/townships/union/minutes.php">Minutes</a><a href="/clerk">Clerk</a>`;
    const want = [
      "https://www.osceola-county.org/residents/townships/union/minutes.php",
      "https://www.osceola-county.org/clerk",
    ];
    expect(extractOutboundLinks(html, page).filter((u) => !want.includes(u))).toEqual([
      "https://www.osceola-county.org/", // the base tag's own href
    ]);
    expect(extractOutboundLinksWithText(html, page).map((l) => l.url)).toEqual(want);
    // A relative base, a base with no href and a <basefont> tag.
    expect(pageBaseUrl('<base target="_blank">', null, page)).toBe(page);
    expect(pageBaseUrl("<base href=/docs/>", null, page)).toBe(
      "https://www.osceola-county.org/docs/",
    );
    expect(pageBaseUrl('<basefont href="/x/">', null, page)).toBe(page);
  });
});
