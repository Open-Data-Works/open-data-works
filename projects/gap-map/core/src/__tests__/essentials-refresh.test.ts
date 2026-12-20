import { describe, expect, it } from "vitest";
import { RESEARCH_METHOD, refreshEssentials } from "../essentials-crawl.js";
import { ESSENTIALS_RESEARCH_PUBLISHER } from "../essentials-research.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// Which confirmed location a government's essential points at (refreshEssentials).
// 2026-12-20 re-check: Rockport TX moved its meetings from AgendaCenter to CivicClerk in 2024.
// Platform re-discovery (PR #41) proposed the CivicClerk portal through research and it was
// confirmed, but the published meetings location stayed on the old AgendaCenter: research
// locations carry no score and lost to the crawl's 0.9.
async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "Rockport", status: "found", state: "TX" }]);
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (11, '1', 'https://x.gov/', 'manual', '2026-10-01', 'accepted')`,
    )
    .all();
  sqlite
    .prepare(
      `UPDATE government_websites SET website_url = 'https://x.gov/', candidate_id = 11 WHERE government_id = '1'`,
    )
    .all();
  const add = (
    category: string,
    url: string,
    method: string,
    score: number | null,
    found = "2026-10-28",
    verdict = "confirmed",
  ) =>
    Number(
      (
        sqlite
          .prepare(
            `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
               host_kind, method, score, verdict, found_at, verified_at)
             VALUES ('1', 11, ?, ?, 'vendor', ?, ?, ?, ?, ?) RETURNING id`,
          )
          .get(category, url, method, score, verdict, found, found) as { id: number }
      ).id,
    );
  const published = (category: string) =>
    (
      sqlite
        .prepare(
          `SELECT location_id FROM government_essentials WHERE government_id = '1' AND category = ?`,
        )
        .get(category) as { location_id: number } | undefined
    )?.location_id;
  return { db, add, published };
}

describe("refreshEssentials: which location is published", () => {
  it("knows research finds by the research route's own method", () => {
    expect(RESEARCH_METHOD).toBe(ESSENTIALS_RESEARCH_PUBLISHER);
  });

  it("publishes the re-discovered meetings platform over the old crawl find", async () => {
    const { db, add, published } = await seeded();
    add("meetings", "https://x.gov/agendacenter", "vendor_link", 0.9);
    const now = add("meetings", "https://x.portal.civicclerk.com/", "research", null, "2026-12-20");
    await refreshEssentials(db, "1", 11, "2026-12-20");
    expect(published("meetings")).toBe(now);
  });

  it("takes the newest confirmed research find when there are several", async () => {
    const { db, add, published } = await seeded();
    add("meetings", "https://x.gov/agendacenter", "vendor_link", 0.9);
    add("meetings", "https://x.legistar.com/", "research", null, "2026-11-01");
    const newest = add(
      "meetings",
      "https://x.portal.civicclerk.com/",
      "research",
      null,
      "2026-12-20",
    );
    await refreshEssentials(db, "1", 11, "2026-12-20");
    expect(published("meetings")).toBe(newest);
  });

  it("keeps a newer crawl find over an older research find", async () => {
    const { db, add, published } = await seeded();
    add("meetings", "https://x.legistar.com/", "research", null, "2025-06-01");
    const crawl = add(
      "meetings",
      "https://x.portal.civicclerk.com/",
      "vendor_link",
      0.9,
      "2026-12-01",
    );
    await refreshEssentials(db, "1", 11, "2026-12-20");
    expect(published("meetings")).toBe(crawl);
  });

  it("ignores a research find that is not confirmed", async () => {
    const { db, add, published } = await seeded();
    const crawl = add("meetings", "https://x.gov/agendacenter", "vendor_link", 0.9);
    add("meetings", "https://x.portal.civicclerk.com/", "research", null, "2026-12-20", "pending");
    await refreshEssentials(db, "1", 11, "2026-12-20");
    expect(published("meetings")).toBe(crawl);
  });

  it("keeps the highest score for other categories", async () => {
    const { db, add, published } = await seeded();
    const crawl = add("budget_finance", "https://x.gov/budget", "strong_label", 0.9);
    add("budget_finance", "https://x.gov/finance", "research", null, "2026-12-20");
    await refreshEssentials(db, "1", 11, "2026-12-20");
    expect(published("budget_finance")).toBe(crawl);
  });
});
