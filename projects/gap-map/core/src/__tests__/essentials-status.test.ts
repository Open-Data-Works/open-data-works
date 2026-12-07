import { describe, expect, it } from "vitest";
import { ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import {
  MAX_BLOCKED_LIST,
  STATUS_CLASSES,
  essentialsBlocked,
  essentialsStatus,
} from "../essentials-status.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Union Township", status: "found", population: 6000, state: "OH" },
    { id: "2", name: "Sharon Township", status: "found", population: 4000, state: "OH" },
    { id: "3", name: "Walled Township", status: "found", population: 100, state: "PA" },
    { id: "4", name: "No Site Township", population: 900, state: "PA" },
  ]);
  for (const [gid, cid] of [
    ["1", 11],
    ["2", 22],
    ["3", 33],
  ] as const) {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, 'https://x.gov/', 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://x.gov/', candidate_id = ? WHERE government_id = ?`,
      )
      .all(cid, gid);
  }
  const crawl = (gid: string, cid: number, access: string) =>
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES (?, ?, ?, 1, '2026-10-14')`,
      )
      .all(gid, cid, access);
  crawl("1", 11, "ok");
  crawl("3", 33, "blocked_waf");
  const loc = (category: string, verdict: string) =>
    sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url, host_kind,
           method, verdict, found_at) VALUES ('1', 11, ?, ?, 'own_site', 'strong_label', ?, '2026-10-14')`,
      )
      .all(category, `https://x.gov/${category}`, verdict);
  loc("meetings", "confirmed");
  loc("budget_finance", "pending");
  loc("ordinances_code", "unreadable");
  loc("permits_licensing", "rejected");
  const ess = (category: string, status: string) =>
    sqlite
      .prepare(
        `INSERT INTO government_essentials (government_id, category, website_candidate_id, status, updated_at)
         VALUES ('1', ?, 11, ?, '2026-10-14')`,
      )
      .all(category, status);
  ess("meetings", "found");
  ess("elections", "none_found");
  ess("public_records", "unresolved");
  ess("notices_news", "confirmed_none");
  return db;
}

describe("essentialsStatus", () => {
  it("classifies every (government, category) of the websites we stand behind", async () => {
    const st = await essentialsStatus(await seeded(), new Date("2026-10-28T00:00:00Z"));
    expect(st.at).toBe("2026-10-28T00:00:00.000Z");
    expect(st.sites).toEqual({ total: 3, crawled: 2, population: 10100 });
    const cell = (state: string, category: string) =>
      st.cells.find((c) => c.state === state && c.category === category);
    const one = (category: string) => cell("OH", category);
    // Government 1 (OH, crawled ok) and government 2 (OH, never crawled) share a state: split them.
    const byClass = (category: string) =>
      Object.fromEntries(
        st.cells.filter((c) => c.state === "OH" && c.category === category).map((c) => [c.cls, c]),
      );
    expect(byClass("meetings")["found"]).toMatchObject({ n: 1, pop: 6000 });
    expect(byClass("budget_finance")["pending"]).toMatchObject({ n: 1 });
    expect(byClass("ordinances_code")["unreadable"]).toMatchObject({ n: 1 });
    expect(byClass("permits_licensing")["rejected"]).toMatchObject({ n: 1 });
    expect(byClass("elections")["none_found"]).toMatchObject({ n: 1 });
    expect(byClass("public_records")["unresolved"]).toMatchObject({ n: 1 });
    expect(byClass("notices_news")["confirmed_none"]).toMatchObject({ n: 1 });
    // Government 2 was never crawled: every category is not_crawled.
    for (const c of ESSENTIAL_CATEGORIES)
      expect(byClass(c)["not_crawled"]).toMatchObject({ n: 1, pop: 4000 });
    // Government 3's crawl met a wall: blocked in every category. Government 4 has no website: absent.
    for (const c of ESSENTIAL_CATEGORIES)
      expect(cell("PA", c)).toMatchObject({ cls: "blocked", n: 1, pop: 100 });
    expect(one("meetings")).toBeDefined();
    // Every government appears exactly once per category, and only known classes are used.
    for (const c of ESSENTIAL_CATEGORIES)
      expect(st.cells.filter((x) => x.category === c).reduce((a, x) => a + x.n, 0)).toBe(3);
    for (const x of st.cells) expect(STATUS_CLASSES).toContain(x.cls);
    expect(st.crawls).toEqual(
      expect.arrayContaining([
        { site_access: "ok", n: 1 },
        { site_access: "blocked_waf", n: 1 },
      ]),
    );
    expect(st.locations).toEqual(
      expect.arrayContaining([
        { verdict: "confirmed", n: 1 },
        { verdict: "pending", n: 1 },
      ]),
    );
  });

  it("treats a row keyed to a website lane A has since changed as not ours", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "Union", status: "found", state: "OH" }]);
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (11, '1', 'https://a.gov/', 'manual', '2026-10-01', 'accepted'), (12, '1', 'https://b.gov/', 'manual', '2026-10-02', 'accepted')`,
      )
      .all();
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://b.gov/', candidate_id = 12 WHERE government_id = '1'`,
      )
      .all();
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES ('1', 11, 'ok', 1, '2026-10-14')`,
      )
      .all();
    const st = await essentialsStatus(db);
    // Only the old website (11) was crawled: the current one (12) is not crawled yet.
    expect(st.sites.crawled).toBe(0);
    for (const x of st.cells) expect(x.cls).toBe("not_crawled");
  });
});

describe("essentialsBlocked", () => {
  it("lists the blocked pairs of one category, with the candidate research must quote", async () => {
    const db = await seeded();
    const st = await essentialsStatus(db);
    for (const c of ESSENTIAL_CATEGORIES) {
      const items = await essentialsBlocked(db, { category: c, limit: 50 });
      // Same rule as the scoreboard: the list is exactly its blocked cells.
      const blocked = st.cells.filter((x) => x.category === c && x.cls === "blocked");
      expect(items.length).toBe(blocked.reduce((a, x) => a + x.n, 0));
    }
    expect(await essentialsBlocked(db, { category: "meetings", limit: 50 })).toEqual([
      {
        government_id: "3",
        name: "Walled Township",
        gov_type: "township",
        state: "PA",
        population: 100,
        website_url: "https://x.gov/",
        website_candidate_id: 33,
        site_access: "blocked_waf",
      },
    ]);
    expect(await essentialsBlocked(db, { category: "meetings", state: "OH", limit: 50 })).toEqual(
      [],
    );
    expect(await essentialsBlocked(db, { category: "meetings", limit: 50, offset: 1 })).toEqual([]);
  });

  it("leaves out a walled government whose category was already found off the wall", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "3", name: "Walled", status: "found", population: 9, state: "PA" },
    ]);
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (33, '3', 'https://w.gov/', 'manual', '2026-10-01', 'accepted')`,
      )
      .all();
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://w.gov/', candidate_id = 33 WHERE government_id = '3'`,
      )
      .all();
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES ('3', 33, 'blocked_waf', 0, '2026-10-14')`,
      )
      .all();
    sqlite
      .prepare(
        `INSERT INTO government_essentials (government_id, category, website_candidate_id, status, updated_at)
         VALUES ('3', 'meetings', 33, 'found', '2026-11-29')`,
      )
      .all();
    expect(await essentialsBlocked(db, { category: "meetings", limit: 5 })).toEqual([]);
    expect(await essentialsBlocked(db, { category: "budget_finance", limit: 5 })).toHaveLength(1);
  });

  it("caps the page", () => {
    expect(MAX_BLOCKED_LIST).toBe(500);
  });
});
