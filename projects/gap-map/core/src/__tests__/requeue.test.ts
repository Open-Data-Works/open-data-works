import { describe, it, expect } from "vitest";
import { requeueCandidates } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

describe("requeueCandidates (real SQL)", () => {
  async function setup() {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "TOWN OF GOODWATER", state: "AL" },
      { id: "2", name: "CITY OF FOREST", state: "MS" },
    ]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons)
      VALUES (10, '1', 'https://www.cityofgoodwater.com/', 'directory', '2026-10-01', 'accepted',
              '["directory_listed","blocked:http_503","via:container"]'),
             (11, '1', 'https://goodwater.example/', 'guess', '2026-10-01', 'accepted', '["title_phrase"]'),
             (20, '2', 'https://www.cityofforest.com/', 'directory', '2026-10-01', 'rejected', '["parked_domain"]');
      INSERT OR REPLACE INTO government_websites
        (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('1', 'https://www.cityofgoodwater.com/', 'found', 10, '2026-10-01');
    `);
    return { db, sqlite };
  }

  it("sends accepted candidates back, withdraws the website they gave and logs each step", async () => {
    const { db, sqlite } = await setup();
    const s = await requeueCandidates(
      db,
      [10, 11, 20, 99],
      "proxy_503",
      new Date("2026-10-14T00:00:00Z"),
    );
    expect(s).toEqual({
      requeued: 2,
      websitesWithdrawn: 1,
      websitesPromoted: 0,
      alternatesRechecked: 0,
      skipped: [
        { id: 20, reason: "not_accepted" },
        { id: 99, reason: "unknown_candidate" },
      ],
    });
    const cands = sqlite
      .prepare("SELECT id, verdict, reasons FROM website_candidates ORDER BY id")
      .all() as { id: number; verdict: string; reasons: string }[];
    expect(cands.map((c) => [c.id, c.verdict])).toEqual([
      [10, "pending"],
      [11, "pending"],
      [20, "rejected"],
    ]);
    expect(JSON.parse(cands[0]!.reasons)).toEqual(["requeued:proxy_503"]);
    const gov = sqlite
      .prepare(
        "SELECT website_url, status AS website_status, candidate_id AS website_candidate_id FROM government_websites WHERE government_id = '1'",
      )
      .get() as Record<string, unknown>;
    expect(gov).toEqual({
      website_url: null,
      website_status: "unresolved",
      website_candidate_id: null,
    });
    const runs = sqlite
      .prepare("SELECT status, method, failure_reason, note FROM flow_runs ORDER BY id")
      .all();
    expect(runs).toHaveLength(2);
    expect(runs[0]).toEqual({
      status: "requeued",
      method: "admin",
      failure_reason: "requeued:proxy_503",
      note: "https://www.cityofgoodwater.com/",
    });
  });

  it("refuses a reason that is not a short slug", async () => {
    const { db } = await setup();
    await expect(requeueCandidates(db, [10], "because I said so")).rejects.toThrow(/reason/);
  });
});

describe("requeueCandidates promotes another accepted candidate meanwhile (real SQL)", () => {
  async function setup(rows: string) {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "TOWN OF GOODWATER", state: "AL" }]);
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons)
      VALUES (10, '1', 'https://www.cityofgoodwater.com/', 'directory', '2026-10-01', 'accepted', '[]'),
             ${rows};
      INSERT OR REPLACE INTO government_websites
        (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('1', 'https://www.cityofgoodwater.com/', 'found', 10, '2026-10-01');
      UPDATE website_candidates SET verified_at = '2026-12-19T03:00:00Z';
    `);
    const site = () =>
      sqlite
        .prepare("SELECT status, candidate_id FROM government_websites WHERE government_id = '1'")
        .get();
    return { db, sqlite, site };
  }
  const AT = new Date("2026-10-14T00:00:00Z");

  it("gives the website to the best remaining accepted candidate and logs it", async () => {
    const { db, sqlite, site } = await setup(
      `(11, '1', 'https://goodwateral.gov/', 'cisa_dotgov', '2026-10-01', 'accepted', '[]')`,
    );
    const s = await requeueCandidates(db, [10], "rule_change", AT);
    expect(s).toMatchObject({ requeued: 1, websitesWithdrawn: 1, websitesPromoted: 1 });
    expect(site()).toEqual({ status: "found", candidate_id: 11 });
    expect(sqlite.prepare("SELECT method FROM flow_runs WHERE status = 'promoted'").get()).toEqual({
      method: "admin",
    });
  });

  it("never promotes a copy of the requeued site, whose acceptance is in doubt", async () => {
    const { db, site } = await setup(
      `(11, '1', 'http://cityofgoodwater.com/home', 'census', '2026-10-01', 'accepted', '[]')`,
    );
    const s = await requeueCandidates(db, [10], "proxy_503", AT);
    expect(s.websitesPromoted).toBe(0);
    expect(site()).toMatchObject({ candidate_id: null });
  });
});
