// The cron's claim of pending candidates (QUICK_PENDING_SQL) must pick what the complete query does.
import { describe, expect, it } from "vitest";
import { WEBSITE_STATUSES } from "../website-absence.js";
import { PENDING_SQL, QUICK_PENDING_SQL, verifyWebsiteCandidates } from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noRobots, noSleep } from "./polite-test.js";

/** The claim's inner query as it was before 2026-12-22. */
const BEFORE = `SELECT id FROM website_candidates WHERE verdict = 'pending'
                      AND government_id NOT IN
                        (SELECT government_id FROM government_websites WHERE status = 'found')
                    ORDER BY verdict, government_id LIMIT ?`;
const VERDICTS = ["pending", "pending", "accepted", "rejected", "unreachable", "checking"];

/** A small seeded generator (mulberry32), so a failure reproduces. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function generated(seed: number) {
  const rnd = random(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const { db, sqlite } = await migratedD1();
  const ids = Array.from({ length: 80 }, (_, i) => String(1000 + i));
  seedGovernments(
    sqlite,
    ids.map((id) => ({ id, name: `Town ${id}` })),
  );
  for (const id of ids)
    sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, status, updated_at) VALUES (?, ?, 'x')`,
      )
      .all(id, pick(WEBSITE_STATUSES));
  // Out of government order, several to a government.
  for (let i = 1; i <= 300; i++)
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', ?)`,
      )
      .all(i, pick(ids), `https://x${i}.gov/`, pick(VERDICTS));
  const rows = (sql: string, limit: number) =>
    sqlite
      .prepare(sql)
      .all(limit)
      .map((r) => Number(r["id"]));
  const plan = (sql: string) =>
    sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(20)
      .map((r) => String(r["detail"]));
  return { db, sqlite, rows, plan };
}

describe("the pending website candidates", () => {
  it.each([1, 2, 3, 4, 5])("are the same, in the same order, as before (seed %i)", async (seed) => {
    const { rows } = await generated(seed);
    expect(rows(BEFORE, 500).length).toBeGreaterThan(50);
    for (const limit of [1, 7, 20, 500]) {
      expect(rows(QUICK_PENDING_SQL, limit)).toEqual(rows(BEFORE, limit));
      expect(rows(PENDING_SQL, limit)).toEqual(rows(BEFORE, limit));
    }
  });

  it("are found from the governments without a website, by index", async () => {
    const { plan } = await generated(1);
    const p = plan(QUICK_PENDING_SQL);
    expect(p[0]).toMatch(/SEARCH w USING .*idx_government_websites_status/);
    expect(p[1]).toMatch(/SEARCH c USING COVERING INDEX idx_candidates_pending \(verdict=\? AND/);
    expect(p.some((d) => /SCAN/.test(d))).toBe(false);
    // The complete one still reads the queue in index order, without a sort.
    expect(plan(PENDING_SQL).some((d) => /TEMP B-TREE/.test(d))).toBe(false);
  });

  it("of a government with no row yet are claimed by the complete query only", async () => {
    const { db, sqlite, rows } = await generated(1);
    sqlite.prepare(`UPDATE website_candidates SET verdict = 'rejected'`).all();
    seedGovernments(sqlite, [{ id: "1", name: "Newtown" }], { snapshot: false });
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (900, '1', 'https://new.gov/', 'manual', '2026-10-01', 'pending')`,
      )
      .all();
    expect(rows(QUICK_PENDING_SQL, 20)).toEqual([]);
    expect(rows(PENDING_SQL, 20)).toEqual([900]);
    const bucket = { put: async () => ({}) } as unknown as R2Bucket;
    const fetchImpl = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const run = (quickClaim: boolean) =>
      verifyWebsiteCandidates(db, bucket, { limit: 5, quickClaim, fetchImpl, sleep: noSleep });
    expect((await run(true)).checked).toBe(0);
    expect((await run(false)).checked).toBe(1);
  });
});

describe("the re-check of old rejections", () => {
  it("passes over audits and department domains, and takes the rest", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "TOWN OF NEWTOWN" }]);
    const rejected = [
      [1, "https://old.example/", '["parked_domain","via:worker"]'],
      [2, "https://newtownsheriff.gov/", '["department_domain","department_of:1"]'],
      [3, "https://audited.example/", '["audit:not_official"]'],
      [4, "https://bare.example/", null],
    ] as const;
    for (const [id, url, reasons] of rejected)
      sqlite
        .prepare(
          `INSERT INTO website_candidates
             (id, government_id, url, source, found_at, verdict, verified_at, reasons)
           VALUES (?, '1', ?, 'manual', '2026-01-01', 'rejected', '2026-01-01T00:00:00Z', ?)`,
        )
        .all(id, url, reasons);
    const fetched: string[] = [];
    const fetchImpl = (async (url: string) => {
      fetched.push(url);
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const bucket = { put: async () => ({}) } as unknown as R2Bucket;
    const summary = await verifyWebsiteCandidates(db, bucket, {
      limit: 10,
      recheckStale: true,
      fetchImpl: noRobots(fetchImpl),
      sleep: noSleep,
      now: () => new Date("2026-12-22T00:00:00Z"),
    });
    expect(summary.rechecked).toBe(2);
    expect(fetched.sort()).toEqual(["https://bare.example/", "https://old.example/"]);
  });
});
