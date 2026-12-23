import { describe, it, expect } from "vitest";
import {
  externalQueue,
  KEPT_RETRY_DAYS,
  RECHECK_AFTER_DAYS,
  recordExternalPages,
  RETRY_AFTER,
  RETRY_GAP_MS,
  verifyWebsiteCandidates,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

// website_candidates.verified_at is public (website_last_verified, the town page): only a check
// that confirmed the website may move it. On 2026-12-23, 98 current websites were dated by a check
// that had read nothing.
const CONFIRMED = "2026-10-08T00:00:00.000Z";
const NOW = new Date("2027-01-08T12:00:00.000Z");
const DAY = 86_400_000;
const after = (ms: number) => new Date(NOW.getTime() + ms);
const SITE = "https://oakmere.example/";
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const GOOD =
  "<title>City of Oakmere, Ohio</title><nav>Agendas Minutes City Council Clerk</nav><p>City of Oakmere, Ohio</p>";

/** Each request answered with this status and page; robots.txt with `robots`. */
const answer = (status: number, body: string, robots = "") =>
  ((url: string) => {
    const isRobots = url.endsWith("/robots.txt");
    const r = new Response(isRobots ? robots : body, {
      status: isRobots ? 200 : status,
      headers: { "content-type": isRobots ? "text/plain" : "text/html" },
    });
    Object.defineProperty(r, "url", { value: url });
    return Promise.resolve(r);
  }) as unknown as typeof fetch;
const silent = ((url: string) =>
  url.endsWith("/robots.txt")
    ? answer(200, "")(url)
    : Promise.reject(new Error("request timed out"))) as unknown as typeof fetch;

async function setup(via: "worker" | "container", verdict = "accepted", verifiedAt = CONFIRMED) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "CITY OF OAKMERE", state: "OH" }]);
  sqlite
    .prepare(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
       VALUES (1, '1', ?, 'census', '2026-09-01', ?, ?, ?)`,
    )
    .all(SITE, verdict, verifiedAt, JSON.stringify(["title_phrase", `via:${via}`]));
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
       VALUES ('1', ?, 'found', 1, ?)`,
    )
    .all(SITE, CONFIRMED);
  sqlite
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, note, ran_at)
       VALUES ('website_verify', '1', 'accepted', ?, ?, ?)`,
    )
    .all(via, SITE, CONFIRMED);
  const row = () =>
    sqlite
      .prepare(
        `SELECT c.verdict, c.verified_at, c.reasons, w.status FROM website_candidates c
         JOIN government_websites w ON w.government_id = c.government_id WHERE c.id = 1`,
      )
      .all()[0]! as { verdict: string; verified_at: string; reasons: string; status: string };
  const retryAt = () =>
    (JSON.parse(row().reasons) as string[])
      .find((r) => r.startsWith(RETRY_AFTER))
      ?.slice(RETRY_AFTER.length);
  const run = (fetchImpl: typeof fetch, at = NOW, candidateIds?: number[]) =>
    verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      recheckStale: true,
      fetchImpl,
      sleep: noSleep,
      now: () => at,
      ...(candidateIds ? { candidateIds } : {}),
    });
  return { db, row, retryAt, run };
}

describe("a check that confirmed nothing never dates the website (real SQL)", () => {
  it("keeps the date when another path verified it, and tries again within days", async () => {
    const t = await setup("container");
    expect(await t.run(silent, NOW, [1])).toMatchObject({ kept: 1 });
    expect(t.row()).toMatchObject({
      verdict: "accepted",
      verified_at: CONFIRMED,
      status: "found",
    });
    expect(t.retryAt()).toBe(after(KEPT_RETRY_DAYS * DAY).toISOString());

    expect(await t.run(answer(200, GOOD), after(DAY))).toMatchObject({ checked: 0 });
    expect(await externalQueue(t.db, 0, 10, after(DAY))).toEqual([]);
    const due = after(KEPT_RETRY_DAYS * DAY + 1);
    expect(await externalQueue(t.db, 0, 10, due)).toHaveLength(1);
    expect(await t.run(answer(200, GOOD), due)).toMatchObject({ checked: 1, websitesFound: 1 });
    expect(t.row().verified_at).toBe(due.toISOString());
    expect(t.retryAt()).toBeUndefined();
  });

  it("keeps the date on a first timeout and looks again after the gap", async () => {
    const t = await setup("worker");
    expect(await t.run(silent)).toMatchObject({ kept: 1, websitesWithdrawn: 0 });
    expect(t.row()).toMatchObject({ verdict: "accepted", verified_at: CONFIRMED });
    expect(t.retryAt()).toBe(after(RETRY_GAP_MS).toISOString());
    expect(await t.run(silent, after(RETRY_GAP_MS - 1000))).toMatchObject({ checked: 0 });
    expect(await t.run(silent, after(RETRY_GAP_MS + 1000))).toMatchObject({ websitesWithdrawn: 1 });
  });

  it("keeps the date behind a wall, by the Worker or from outside", async () => {
    const wall = "<title>Access Denied</title><p>denied</p>";
    const t = await setup("worker");
    await t.run(answer(403, wall));
    expect(t.row()).toMatchObject({ verified_at: CONFIRMED, status: "found" });
    expect(t.retryAt()).toBe(after(RECHECK_AFTER_DAYS.retry * DAY).toISOString());
    expect(await t.run(answer(403, wall), after(DAY))).toMatchObject({ checked: 0 });

    const o = await setup("container");
    const page = { status: 403, finalUrl: SITE, contentType: "text/html", body: wall };
    await recordExternalPages(o.db, bucket, [{ candidateId: 1, page }], "container", () => NOW);
    expect(o.row()).toMatchObject({ verified_at: CONFIRMED, status: "found" });
  });

  it("gives a website claimed by a dead run its verdict and date back, from the log", async () => {
    const claimed = after(-DAY).toISOString();
    const t = await setup("worker", "checking", claimed);
    // The tick that finds the dead claim, before anything reads the site.
    await verifyWebsiteCandidates(t.db, bucket, {
      limit: 5,
      fetchImpl: silent,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(t.row()).toMatchObject({ verdict: "accepted", verified_at: CONFIRMED, status: "found" });
    // Its old date makes it due, so the next re-check reads it.
    expect(await t.run(answer(200, GOOD))).toMatchObject({ checked: 1, websitesFound: 1 });

    // Asked for by id while still claimed: the log dates it too.
    for (const fetchImpl of [silent, answer(200, GOOD, "User-agent: *\nDisallow: /")]) {
      const o = await setup("worker", "checking", claimed);
      await o.run(fetchImpl, NOW, [1]);
      expect(o.row()).toMatchObject({
        verdict: "accepted",
        verified_at: CONFIRMED,
        status: "found",
      });
    }
  });
});
