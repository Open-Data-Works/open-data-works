import { describe, expect, it } from "vitest";
import { listStoredPages, readStoredPage } from "../stored-pages.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(
    sqlite,
    ["1", "2", "3", "4"].map((id) => ({ id, name: `TOWN OF OAKMERE${id}` })),
  );
  const add = (id: number, gov: string, verdict: string, reasons: string[], key: string | null) =>
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, reasons,
                                         http_status, final_url, evidence_r2_key)
         VALUES (?, ?, ?, 'census', '2026-09-01', ?, ?, 200, ?, ?)`,
      )
      .all(id, gov, `https://s${id}.example/`, verdict, JSON.stringify(reasons), "https://f/", key);
  add(1, "1", "accepted", ["title_phrase"], "k1"); // the website
  add(2, "1", "accepted", ["title_phrase"], "k2"); // an alternate
  add(3, "2", "rejected", ["audit:wrong"], "k3"); // audited
  add(4, "2", "rejected", ["name_not_found"], "k4"); // rejected by the rules
  add(5, "3", "accepted", ["registry_owner"], null); // a website with no page stored
  add(6, "4", "inconclusive", ["blocked:challenge_page"], "k6"); // a website kept at a wall
  for (const [gov, c] of [
    ["1", 1],
    ["3", 5],
    ["4", 6],
  ] as const)
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
         VALUES (?, 'https://x.example/', 'found', ?, '2026-10-08')`,
      )
      .all(gov, c);
  return { db, sqlite };
}
const bucket = {
  get: (key: string) => Promise.resolve({ text: () => Promise.resolve(`page ${key}`) }),
} as unknown as R2Bucket;

describe("stored pages (real SQL)", () => {
  it("lists websites and audited pages only, page by page", async () => {
    const { db } = await setup();
    const all = await listStoredPages(db, 0, 10);
    expect(all.items.map((x) => [x.id, x.audited])).toEqual([
      [1, 0],
      [3, 1],
      [6, 0],
    ]);
    expect(all.next_after).toBeNull();
    const first = await listStoredPages(db, 0, 1);
    expect(first.next_after).toBe(1);
    expect((await listStoredPages(db, 1, 1)).items.map((x) => x.id)).toEqual([3]);
    expect((await listStoredPages(db, 6, 1)).items).toEqual([]);
  });

  it("reads only a page the list names, or an accepted address's", async () => {
    const { db } = await setup();
    expect(await readStoredPage(db, bucket, 3)).toBe("page k3");
    expect(await readStoredPage(db, bucket, 2)).toBe("page k2");
    for (const id of [4, 5, 99]) expect(await readStoredPage(db, bucket, id)).toBeNull();
  });

  it("reads each page of the list by id, never sorting every candidate", async () => {
    const { db, sqlite } = await setup();
    let sql = "";
    const recording = { prepare: (q: string) => db.prepare((sql = q)) } as unknown as D1Database;
    await listStoredPages(recording, 0, 10);
    const plan = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((x) => String(x["detail"]));
    expect(plan[0]).toBe("SEARCH c USING INTEGER PRIMARY KEY (rowid>?)");
    expect(plan.join("\n")).not.toContain("TEMP B-TREE");
  });
});
