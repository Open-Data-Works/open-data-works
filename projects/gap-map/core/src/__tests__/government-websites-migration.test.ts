// Migration 0005 moves layer 1's results off `governments`: the backfill must leave every
// coverage number exactly where it was, and a government with no row reads as unresolved.
import { describe, it, expect } from "vitest";
import { directoryStatus } from "../status.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

describe("migration 0005 government_websites", () => {
  it("backfills from the old columns without moving any coverage number", async () => {
    // The schema 0005 ran on: before 0010 drops the columns it copies from.
    const { db, sqlite } = await migratedD1({ through: "0006_civic_essentials.sql" });
    seedGovernments(sqlite, [
      { id: "1", name: "A", population: 5000 },
      { id: "2", name: "B", population: 300 },
      { id: "3", name: "C", population: 20 },
      { id: "4", name: "D", population: 70 },
      { id: "5", name: "E", population: 9 },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
      VALUES (1, '1', 'https://a.example/', 'census', '2026-10-01', 'accepted');
      UPDATE governments SET website_url = 'https://a.example/', website_status = 'found',
        website_candidate_id = 1, website_checked_at = '2026-10-02' WHERE id = '1';
      UPDATE governments SET website_status = 'none_found' WHERE id = '2';
      UPDATE governments SET website_status = 'confirmed_none' WHERE id = '3';
    `);
    // The state before the migration, computed from the old columns.
    const before = sqlite
      .prepare(
        `SELECT website_status s, COUNT(*) n, SUM(population) pop FROM governments
         WHERE is_active = 1 GROUP BY 1 ORDER BY 1`,
      )
      .all();

    // Re-run the migration's backfill against the freshly seeded old columns.
    sqlite.exec("DELETE FROM government_websites");
    const { readFileSync } = (await import(/* @vite-ignore */ "node:fs")) as unknown as {
      readFileSync: (path: URL, enc: "utf8") => string;
    };
    const sql = readFileSync(
      new URL("../../../migrations/0005_government_websites.sql", import.meta.url),
      "utf8",
    );
    sqlite.exec(sql.slice(sql.indexOf("INSERT INTO government_websites")));

    const after = sqlite
      .prepare(
        `SELECT COALESCE(w.status, 'unresolved') s, COUNT(*) n, SUM(g.population) pop
         FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id
         WHERE g.is_active = 1 GROUP BY 1 ORDER BY 1`,
      )
      .all();
    expect(after).toEqual(before);

    const row = sqlite.prepare("SELECT * FROM government_websites WHERE government_id = '1'").get();
    expect(row).toMatchObject({
      website_url: "https://a.example/",
      status: "found",
      candidate_id: 1,
      checked_at: "2026-10-02",
    });

    // And the same numbers through the status report the admin console prints.
    const all = (await directoryStatus(db)).coverage.find((c) => c.gov_type === "all");
    expect(all).toMatchObject({ governments: 5, found: 1, none_found: 1, confirmed_none: 1 });
  });

  it("reads a government with no layer-1 row as unresolved", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "A" }]);
    sqlite.exec("DELETE FROM government_websites");
    const all = (await directoryStatus(db)).coverage.find((c) => c.gov_type === "all");
    expect(all).toMatchObject({ governments: 1, found: 0, resolved: 0 });
  });
});

describe("migration 0010 drops the old columns", () => {
  it("leaves governments with the Census registry only, and coverage unchanged", async () => {
    const { db, sqlite } = await migratedD1();
    const columns = sqlite
      .prepare("SELECT name FROM pragma_table_info('governments')")
      .all()
      .map((c) => c.name);
    for (const gone of [
      "website_url",
      "website_status",
      "website_candidate_id",
      "website_checked_at",
    ])
      expect(columns, gone).not.toContain(gone);
    expect(columns).toEqual(expect.arrayContaining(["id", "name", "census_website", "is_active"]));
    const indexes = sqlite
      .prepare("SELECT name FROM pragma_index_list('governments')")
      .all()
      .map((i) => i.name);
    expect(indexes).not.toContain("idx_governments_status");

    seedGovernments(sqlite, [
      { id: "1", name: "A", status: "found" },
      { id: "2", name: "B", status: "confirmed_none" },
      { id: "3", name: "C" },
    ]);
    const all = (await directoryStatus(db)).coverage.find((c) => c.gov_type === "all");
    expect(all).toMatchObject({ governments: 3, found: 1, confirmed_none: 1, resolved: 2 });
  });
});
