// The lane-B pilot as a regression floor: 50 hand-checked governments (2026-10-14), with
// the detector's disputed picks independently judged ("also" = serves the category too,
// "not" = wrong). A rule change that lowers recall or precision below the floor fails here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ESSENTIAL_CATEGORIES,
  bestPerCategory,
  detectFromLinks,
  detectFromSitemap,
} from "../essentials-detect.js";
import type { OutboundLink } from "../html.js";
import type { VendorCategory } from "../vendors.js";

interface PilotCategory {
  status: "found" | "absent" | "unknown";
  url: string | null;
  also: string[];
  not: string[];
}
interface PilotGovernment {
  id: string;
  website: string;
  home: { url: string; links: [string, string][] } | null;
  level2: { url: string; links: [string, string][] }[];
  sitemap: string[];
  categories: Record<VendorCategory, PilotCategory>;
}

// Node's URL and the Workers URL type differ; the file read itself is plain Node.
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const fixture = JSON.parse(
  readText(new URL("./fixtures/essentials-pilot.json", import.meta.url), "utf8"),
) as { governments: PilotGovernment[] };

const links = (ls: [string, string][]): OutboundLink[] => ls.map(([url, text]) => ({ url, text }));

function norm(u: string): string {
  try {
    const x = new URL(u);
    return (
      x.hostname.replace(/^www\./, "") +
      x.pathname.replace(/\/+$/, "") +
      x.search
    ).toLowerCase();
  } catch {
    return u;
  }
}

/** Same page, or one is a section of the other (/AgendaCenter vs /AgendaCenter/Search). */
function samePlace(a: string, b: string): boolean {
  const A = norm(a);
  const B = norm(b);
  return A === B || A.startsWith(B + "/") || B.startsWith(A + "/");
}

function measure(): { recall: number; precision: number; perCategory: Record<string, number> } {
  let found = 0;
  let correct = 0;
  let predicted = 0;
  const perCategory: Record<string, number> = {};
  for (const c of ESSENTIAL_CATEGORIES) {
    let cFound = 0;
    let cCorrect = 0;
    for (const g of fixture.governments) {
      if (!g.home) continue;
      const truth = g.categories[c];
      if (truth.status === "unknown") continue;
      const siteHost = new URL(g.website).hostname.replace(/^www\./, "");
      const best = bestPerCategory(
        detectFromLinks(links(g.home.links), { siteHost }),
        ...g.level2.map((p) => detectFromLinks(links(p.links), { siteHost })),
        detectFromSitemap(g.sitemap),
      )[c];
      if (best) predicted++;
      if (truth.status !== "found") continue;
      cFound++;
      if (best && [truth.url!, ...truth.also].some((u) => samePlace(u, best.url))) cCorrect++;
    }
    found += cFound;
    correct += cCorrect;
    perCategory[c] = cCorrect / cFound;
  }
  return { recall: correct / found, precision: correct / predicted, perCategory };
}

describe("essentials pilot fixture", { timeout: 30_000 }, () => {
  it("covers 50 governments and every category", () => {
    expect(fixture.governments).toHaveLength(50);
    for (const g of fixture.governments)
      expect(Object.keys(g.categories).sort()).toEqual([...ESSENTIAL_CATEGORIES].sort());
  });

  it("holds the detector at or above the pilot's measured floor", () => {
    const m = measure();
    // Measured 2026-11-26 (unjudged picks count as wrong): 0.660 / 0.639 (budget 0.556 after the
    // committee/treasurer penalties and the vendor-not-portal skip).
    // Measured 2026-11-25: 0.651 / 0.6296 (elections 0.586,
    // ordinances 0.677, public records 0.652); was 0.632 / 0.611 before the weak-category
    // vocabulary, 0.598 / 0.592 before the link penalties. Raise these as rules improve.
    expect(m.recall).toBeGreaterThanOrEqual(0.66);
    expect(m.precision).toBeGreaterThanOrEqual(0.635);
    expect(m.perCategory.meetings).toBeGreaterThanOrEqual(0.85);
    expect(m.perCategory.budget_finance).toBeGreaterThanOrEqual(0.55);
    expect(m.perCategory.elections).toBeGreaterThanOrEqual(0.58);
    expect(m.perCategory.ordinances_code).toBeGreaterThanOrEqual(0.67);
    expect(m.perCategory.permits_licensing).toBeGreaterThanOrEqual(0.58);
    expect(m.perCategory.public_records).toBeGreaterThanOrEqual(0.65);
    expect(m.perCategory.notices_news).toBeGreaterThanOrEqual(0.67);
  });
});
