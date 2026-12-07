// Migration 0006 (lane B, layer 2) under the layer rule: every table links to layer 0 by
// government_id and, where tied to a site, to layer 1 by website_candidate_id — by foreign
// key only, so a changed website leaves the old rows stale rather than rewritten.
import { describe, expect, it } from "vitest";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const ESSENTIAL_TABLES = [
  "essential_crawls",
  "essential_locations",
  "essential_absences",
  "government_essentials",
];

describe("migration 0006 — civic essentials", () => {
  it("links every table to governments and website_candidates by foreign key", async () => {
    const { sqlite } = await migratedD1();
    for (const table of ESSENTIAL_TABLES) {
      const fks = sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
        table: string;
        from: string;
      }[];
      const links = fks.map((f) => `${f.from}->${f.table}`);
      expect(links, table).toContain("government_id->governments");
      expect(links, table).toContain("website_candidate_id->website_candidates");
    }
  });

  it("keeps one proposal per (government, website, category, url)", async () => {
    const { sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "Union Township" }]);
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at)
         VALUES (7, '1', 'https://x.gov/', 'manual', '2026-10-14')`,
      )
      .all();
    const insert = () =>
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, found_at)
           VALUES ('1', 7, 'meetings', 'https://x.gov/agendacenter', 'own_site', 'module_path',
             '2026-10-14')`,
        )
        .all();
    insert();
    expect(insert).toThrow(/UNIQUE/);
  });
});
