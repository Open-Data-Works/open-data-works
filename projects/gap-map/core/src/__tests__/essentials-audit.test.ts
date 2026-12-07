import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bestPerCategory, detectFromLinks, linkPenalty } from "../essentials-detect.js";
import type { VendorCategory } from "../vendors.js";

// The stronger-model audit of the 646-site production run (2026-10-15) as a regression fixture:
// every "best" location must keep a zero penalty (the penalty never demotes a main page), and
// the weak ones of the kinds the penalty targets must be demoted.
interface AuditRow {
  id: number;
  category: VendorCategory;
  url: string;
  label: string | null;
  site: string;
  grade: "best" | "weak" | "wrong";
  note: string;
}
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const rows = (
  JSON.parse(readText(new URL("./fixtures/essentials-audit.json", import.meta.url), "utf8")) as {
    rows: AuditRow[];
  }
).rows;

const hostOf = (site: string) => new URL(site).hostname.replace(/^www\./, "");
const penalty = (r: AuditRow) => linkPenalty(r.category, r.url, r.label ?? "", hostOf(r.site));

/** Weak locations the penalty is meant to catch (the others need the page, not the link). */
const TARGETED = new Set([832, 1736, 421, 721, 1996, 2051, 465]);

describe("audit fixture", () => {
  it("covers the 38 readable audited locations", () => {
    expect(rows).toHaveLength(38);
    expect(rows.filter((r) => r.grade === "best")).toHaveLength(25);
  });

  it("never penalises a location the audit graded best", () => {
    for (const r of rows.filter((x) => x.grade === "best"))
      expect(penalty(r), `${r.id} ${r.url}`).toBe(0);
  });

  it("demotes the weak kinds it targets: news posts, one year, one permit, state portals", () => {
    for (const r of rows.filter((x) => TARGETED.has(x.id)))
      expect(penalty(r), `${r.id} ${r.url}`).toBeGreaterThan(0);
    expect(rows.filter((r) => r.grade === "weak" && !TARGETED.has(r.id))).toHaveLength(5);
  });
});

describe("linkPenalty", () => {
  it("prefers a local election page to a state portal, but keeps the portal when it is all there is", () => {
    const state = {
      url: "https://www.michigan.gov/vote",
      text: "State of Michigan Voter Information",
    };
    const local = { url: "https://x.gov/clerk/elections", text: "Elections" };
    const pick = (links: { url: string; text: string }[]) =>
      bestPerCategory(detectFromLinks(links, { siteHost: "x.gov" })).elections?.url;
    expect(pick([state, local])).toBe(local.url);
    expect(pick([state])).toBe(state.url);
    // A state's own site does not penalise itself.
    expect(linkPenalty("elections", state.url, state.text, "michigan.gov")).toBe(0);
  });

  it("prefers the permitting hub to one permit, and a listing to a post inside the news section", () => {
    const hub = bestPerCategory(
      detectFromLinks([
        { url: "https://x.gov/burn-permit", text: "Burn Permit" },
        { url: "https://x.gov/building-department", text: "Building Department" },
      ]),
    ).permits_licensing;
    expect(hub?.url).toBe("https://x.gov/building-department");
    const news = bestPerCategory(
      detectFromLinks([
        { url: "https://x.gov/news/water-main-break", text: "Water Notices" },
        { url: "https://x.gov/news", text: "News" },
      ]),
    ).notices_news;
    expect(news?.url).toBe("https://x.gov/news");
  });

  it("treats a code vendor's chapter or common-documents link as an item, not the code", () => {
    const hit = bestPerCategory(
      detectFromLinks([
        { url: "http://ecode360.com/11767308", text: "Local Laws for Refuse" },
        { url: "https://ecode360.com/BU1237", text: "Code of Ordinances" },
      ]),
    ).ordinances_code;
    expect(hit?.url).toBe("https://ecode360.com/BU1237");
  });
});
