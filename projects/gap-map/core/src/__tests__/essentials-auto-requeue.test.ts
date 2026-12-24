import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AUTO_REQUEUE_THRESHOLD,
  COHORT_FLOW,
  COHORT_RECHECK_HOURS,
  MAX_AUTO_REQUEUE_BATCH,
  REQUEUE_COHORTS,
  autoRequeueBatchSize,
  autoRequeueEssentials,
  countServablePending,
  isAutoRequeueTick,
} from "../essentials-auto-requeue.js";
import { verifyQueue } from "../essentials-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const dir = new URL("../../../ops/queries/", import.meta.url);
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const opsSql = (name: string) =>
  readText(new URL(name, dir), "utf8")
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n")
    .trim()
    .replace(/;$/, "")
    .replace(/\nLIMIT 1000$/, "");

/** A confirmed location the cron sent back keeps `confirmed` with verified_at cleared. */
const state = (
  sqlite: { prepare: (sql: string) => { get: (...a: unknown[]) => unknown } },
  id: number,
) => {
  const r = sqlite
    .prepare("SELECT verdict, verified_at FROM essential_locations WHERE id = ?")
    .get(id) as { verdict: string; verified_at: string | null };
  return r.verdict === "confirmed" && r.verified_at === null ? "rechecking" : r.verdict;
};

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Union Township", status: "found", population: 6000, state: "OH" },
    { id: "2", name: "Sharon Township", status: "found", population: 4000, state: "OH" },
    { id: "3", name: "Gone Township", status: "found", population: 10, state: "OH" },
  ]);
  for (const [gid, cid] of [
    ["1", 11],
    ["2", 22],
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
  let n = 0;
  const add = (
    gid: string,
    cid: number,
    category: string,
    label: string,
    over: { verdict?: string; url?: string; verified?: string } = {},
  ) =>
    Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, label, verdict, found_at, verified_at)
           VALUES (?, ?, ?, ?, 'own_site', 'strong_label', ?, ?, '2026-10-14', ?) RETURNING id`,
        )
        .get(
          gid,
          cid,
          category,
          over.url ?? `https://x.gov/${n++}`,
          label,
          over.verdict ?? "confirmed",
          over.verified ?? "2026-11-01T00:00:00Z",
        )?.id,
    );
  return { db, sqlite, add };
}

describe("auto requeue configuration", () => {
  it("reads ESSENTIALS_AUTO_REQUEUE: unset, 0 and junk are off; capped", () => {
    expect(autoRequeueBatchSize({})).toBe(0);
    expect(autoRequeueBatchSize({ ESSENTIALS_AUTO_REQUEUE: "0" })).toBe(0);
    expect(autoRequeueBatchSize({ ESSENTIALS_AUTO_REQUEUE: "lots" })).toBe(0);
    expect(autoRequeueBatchSize({ ESSENTIALS_AUTO_REQUEUE: "-5" })).toBe(0);
    expect(autoRequeueBatchSize({ ESSENTIALS_AUTO_REQUEUE: "50" })).toBe(50);
    expect(autoRequeueBatchSize({ ESSENTIALS_AUTO_REQUEUE: "5000" })).toBe(MAX_AUTO_REQUEUE_BATCH);
  });

  it("ticks on an even minute only, once in ten", () => {
    const at = (m: number) => Date.UTC(2026, 11, 15, 10, m);
    expect([4, 14, 24, 34, 44, 54].every((m) => isAutoRequeueTick(at(m)))).toBe(true);
    expect([0, 1, 3, 5, 10, 13, 30].some((m) => isAutoRequeueTick(at(m)))).toBe(false);
  });
});

describe("cohort queries match the ops queries", () => {
  it("embeds the ops SQL verbatim (minus comments and LIMIT)", () => {
    const files: Record<string, string> = {
      notices: "27-essentials-notices-requeue.sql",
      permits: "26-essentials-permits-requeue.sql",
      budget: "29-essentials-budget-requeue.sql",
      newsflash: "31-essentials-newsflash-requeue.sql",
      strict: "28-essentials-strict-requeue.sql",
    };
    expect(REQUEUE_COHORTS.map((c) => c.name)).toEqual(Object.keys(files));
    for (const c of REQUEUE_COHORTS) expect(c.sql).toBe(opsSql(files[c.name]!));
  });
});

describe("autoRequeueEssentials", () => {
  it("does nothing while enough locations are pending", async () => {
    const { db, add } = await seeded();
    add("1", 11, "notices_news", "News");
    for (let i = 0; i < AUTO_REQUEUE_THRESHOLD; i++)
      add("1", 11, "meetings", "x", { verdict: "pending" });
    expect(await countServablePending(db)).toBe(AUTO_REQUEUE_THRESHOLD);
    const r = await autoRequeueEssentials(db, { limit: 10 });
    expect(r).toMatchObject({ enough: true, requeued: 0, pending: AUTO_REQUEUE_THRESHOLD });
  });

  it("is off with a limit of 0", async () => {
    const { db, add } = await seeded();
    const id = add("1", 11, "notices_news", "News");
    expect(await autoRequeueEssentials(db, { limit: 0 })).toMatchObject({ requeued: 0 });
    const row = await db
      .prepare("SELECT verdict FROM essential_locations WHERE id = ?")
      .bind(id)
      .first<{ verdict: string }>();
    expect(row?.verdict).toBe("confirmed");
  });

  it("requeues cohorts in order up to the limit, logs it, and never repeats a location", async () => {
    const { db, sqlite, add } = await seeded();
    const n1 = add("1", 11, "notices_news", "News");
    const n2 = add("2", 22, "notices_news", "Notices");
    const p1 = add("1", 11, "permits_licensing", "Parking Permits");
    const b1 = add("1", 11, "budget_finance", "Finance Office");
    add("1", 11, "budget_finance", "Budget", { verified: "2026-12-05T00:00:00Z" }); // judged under the guards
    const m1 = add("1", 11, "meetings", "Agenda"); // strict cohort, last
    add("1", 11, "meetings", "Agendas", { verified: "2026-12-16T00:00:00Z" }); // judged under the guards
    add("1", 11, "permits_licensing", "Building Permits"); // no cohort
    const r1 = await autoRequeueEssentials(db, { limit: 2 });
    expect(r1).toMatchObject({
      requeued: 2,
      enough: false,
      exhausted: false,
      cohorts: { notices: 2 },
    });
    const verdict = (id: number) => state(sqlite, id);
    expect([verdict(n1), verdict(n2), verdict(p1), verdict(b1)]).toEqual([
      "rechecking",
      "rechecking",
      "confirmed",
      "confirmed",
    ]);
    const logged = sqlite
      .prepare(`SELECT method, status FROM flow_runs WHERE flow = 'essentials_requeue'`)
      .all();
    expect(logged).toEqual([
      { method: "notices-guards-2026-12", status: "requeued" },
      { method: "notices-guards-2026-12", status: "requeued" },
    ]);
    // Next tick carries on with the next cohorts.
    const r2 = await autoRequeueEssentials(db, { limit: 5 });
    expect(r2).toMatchObject({
      requeued: 3,
      cohorts: { permits: 1, budget: 1, strict: 1 },
      exhausted: false,
    });
    expect([verdict(p1), verdict(b1), verdict(m1)]).toEqual([
      "rechecking",
      "rechecking",
      "rechecking",
    ]);
    // Everything listed is now pending (and under the threshold): nothing left.
    const r3 = await autoRequeueEssentials(db, { limit: 5 });
    expect(r3).toMatchObject({ requeued: 0, exhausted: true });
  });

  it("does not list what a by-hand requeue already sent under the same reason", async () => {
    const { db, add, sqlite } = await seeded();
    const done = add("1", 11, "notices_news", "News");
    const next = add("1", 11, "notices_news", "Notices");
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_requeue', '1', 'requeued', 'notices-guards-2026-12', json_object('location_id', ?), '2026-12-14')`,
      )
      .all(done);
    const r = await autoRequeueEssentials(db, { limit: 5 });
    expect(r.requeued).toBe(1);
    expect(state(sqlite, next)).toBe("rechecking");
  });

  it("logs a refused address as skipped and does not requeue or relist it", async () => {
    const { db, add, sqlite } = await seeded();
    const login = add("1", 11, "notices_news", "News", {
      url: "https://x.gov/login?token=abcdef123456",
    });
    const ok = add("2", 22, "notices_news", "Notices");
    const r1 = await autoRequeueEssentials(db, { limit: 1 });
    expect(r1).toMatchObject({ requeued: 0, skippedRefused: 1 });
    expect(
      (
        sqlite.prepare("SELECT verdict FROM essential_locations WHERE id = ?").get(login) as {
          verdict: string;
        }
      ).verdict,
    ).toBe("confirmed");
    const r2 = await autoRequeueEssentials(db, { limit: 1 });
    expect(r2.requeued).toBe(1);
    expect(state(sqlite, ok)).toBe("rechecking");
    const skipped = sqlite
      .prepare(
        `SELECT status FROM flow_runs WHERE flow = 'essentials_requeue' AND status = 'skipped_refused'`,
      )
      .all();
    expect(skipped).toHaveLength(1);
  });

  it("leaves a website lane A dropped alone", async () => {
    const { db, add, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (999, '2', 'https://old.gov/', 'manual', '2026-09-01', 'accepted')`,
      )
      .all();
    add("2", 999, "notices_news", "News");
    expect(await autoRequeueEssentials(db, { limit: 5 })).toMatchObject({
      requeued: 0,
      exhausted: true,
    });
  });

  it("leaves out rows verified under the guards and inactive governments", async () => {
    const { db, add, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict) VALUES (33, '3', 'https://g.gov/', 'manual', '2026-10-01', 'accepted')`,
      )
      .all();
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://g.gov/', candidate_id = 33 WHERE government_id = '3'`,
      )
      .all();
    sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '3'`).all();
    const old = add("1", 11, "notices_news", "News", { verified: "2026-12-01T00:00:00Z" });
    add("1", 11, "notices_news", "Notices", { verified: "2026-12-15T08:00:00Z" });
    add("1", 11, "permits_licensing", "Parking Permits", { verified: "2026-12-11T00:00:00Z" });
    add("3", 33, "notices_news", "News", { verified: "2026-12-01T00:00:00Z" });
    const r = await autoRequeueEssentials(db, { limit: 10 });
    expect(r.requeued).toBe(1);
    expect(r.cohorts).toEqual({ notices: 1 });
    expect(state(sqlite, old)).toBe("rechecking");
  });

  it("never sends a CivicClerk or Legistar page to the cron, and does not list it again", async () => {
    const { db, add, sqlite } = await seeded();
    const portal = add("1", 11, "meetings", "Agendas", {
      url: "https://x.portal.civicclerk.com/",
    });
    const legistar = add("2", 22, "meetings", "Meetings", {
      url: "https://x.legistar.com/Calendar.aspx",
    });
    const own = add("1", 11, "meetings", "Agendas", { url: "https://x.gov/agendas" });
    const r1 = await autoRequeueEssentials(db, { limit: 10 });
    expect(r1).toMatchObject({ requeued: 1, skippedWorkerBlocked: 2, cohorts: { strict: 1 } });
    expect([state(sqlite, portal), state(sqlite, legistar), state(sqlite, own)]).toEqual([
      "confirmed",
      "confirmed",
      "rechecking",
    ]);
    const r2 = await autoRequeueEssentials(db, { limit: 10 });
    expect(r2).toMatchObject({ requeued: 0, skippedWorkerBlocked: 0, exhausted: true });
  });

  it("counts confirmed locations waiting for a recheck toward the threshold", async () => {
    const { db, add, sqlite } = await seeded();
    for (let i = 0; i < AUTO_REQUEUE_THRESHOLD; i++) {
      const id = add("1", 11, "meetings", "x");
      sqlite.prepare("UPDATE essential_locations SET verified_at = NULL WHERE id = ?").all(id);
    }
    add("1", 11, "notices_news", "News");
    expect(await autoRequeueEssentials(db, { limit: 10 })).toMatchObject({
      enough: true,
      requeued: 0,
    });
  });

  it("drains News Flash listings (not their item pages) before the strict cohort", async () => {
    const { db, add, sqlite } = await seeded();
    const meet = add("1", 11, "meetings", "Agendas");
    const flash = add("1", 11, "notices_news", "News", {
      url: "https://x.gov/CivicAlerts.aspx",
      verified: "2026-12-16T00:00:00Z",
    });
    add("2", 22, "notices_news", "News", {
      url: "https://x.gov/CivicAlerts.aspx?AID=12",
      verified: "2026-12-16T00:00:00Z",
    });
    const r = await autoRequeueEssentials(db, { limit: 1 });
    expect(r.cohorts).toEqual({ newsflash: 1 });
    expect([state(sqlite, flash), state(sqlite, meet)]).toEqual(["rechecking", "confirmed"]);
  });

  it("never lists a location already waiting for its recheck, so it cannot hold a later cohort", async () => {
    const { db, add, sqlite } = await seeded();
    // In both the notices and the News Flash cohorts.
    const both = add("1", 11, "notices_news", "News", {
      url: "https://x.gov/CivicAlerts.aspx",
      verified: "2026-12-01T00:00:00Z",
    });
    const meet = add("2", 22, "meetings", "Agendas");
    expect(await autoRequeueEssentials(db, { limit: 1 })).toMatchObject({
      requeued: 1,
      cohorts: { notices: 1 },
    });
    expect(await autoRequeueEssentials(db, { limit: 1 })).toMatchObject({
      requeued: 1,
      cohorts: { strict: 1 },
    });
    expect([state(sqlite, both), state(sqlite, meet)]).toEqual(["rechecking", "rechecking"]);
  });

  it("does not read a finished cohort again for a day, then does", async () => {
    const { db, add, sqlite } = await seeded();
    const read: string[] = [];
    const spied = spy(db, read);
    const cohortReads = () =>
      REQUEUE_COHORTS.filter((c) => read.some((q) => q.startsWith(c.sql))).map((c) => c.name);
    const meet = add("1", 11, "meetings", "Agendas");
    const more = add("2", 22, "meetings", "Agendas");
    const t0 = new Date();
    const later = (h: number) => new Date(t0.getTime() + h * 3_600_000);

    await autoRequeueEssentials(spied, { limit: 1, now: t0 });
    expect(cohortReads()).toEqual(["notices", "permits", "budget", "newsflash", "strict"]);
    expect(
      sqlite.prepare("SELECT subject_id FROM flow_runs WHERE flow = ?").all(COHORT_FLOW),
    ).toHaveLength(4);

    // Only the cohort that still had a row is read; finding it empty finishes it too.
    read.length = 0;
    expect(await autoRequeueEssentials(spied, { limit: 1, now: later(1) })).toMatchObject({
      requeued: 1,
      cohorts: { strict: 1 },
      exhausted: false,
    });
    expect(cohortReads()).toEqual(["strict"]);
    expect([state(sqlite, meet), state(sqlite, more)]).toEqual(["rechecking", "rechecking"]);
    expect(await autoRequeueEssentials(spied, { limit: 1, now: later(2) })).toMatchObject({
      exhausted: true,
    });
    read.length = 0;
    expect(await autoRequeueEssentials(spied, { limit: 1, now: later(3) })).toMatchObject({
      requeued: 0,
      exhausted: true,
    });
    expect(cohortReads()).toEqual([]);

    // A website put back adds an old location: found once the day is over.
    const back = add("1", 11, "notices_news", "News");
    expect(
      await autoRequeueEssentials(spied, { limit: 1, now: later(COHORT_RECHECK_HOURS + 1) }),
    ).toMatchObject({ cohorts: { notices: 1 } });
    expect(state(sqlite, back)).toBe("rechecking");
  });
});

/** `db`, noting each statement prepared. */
function spy(db: D1Database, read: string[]): D1Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare")
        return (sql: string) => {
          read.push(sql);
          return target.prepare(sql);
        };
      const v = Reflect.get(target, key) as unknown;
      return typeof v === "function" ? (v.bind(target) as unknown) : v;
    },
  });
}

describe("the waiting locations are found by their own index", () => {
  it("reads essential_locations first, for the count and the queue, and answers as a plain join", async () => {
    const { db, add, sqlite } = await seeded();
    const waiting = [
      add("1", 11, "meetings", "a", { verdict: "pending" }),
      add("2", 22, "elections", "b", { verdict: "pending" }),
      add("2", 22, "public_records", "c"),
    ];
    sqlite
      .prepare("UPDATE essential_locations SET verified_at = NULL WHERE id = ?")
      .all(waiting[2]);
    add("1", 11, "meetings", "judged");
    add("1", 11, "meetings", "no", { verdict: "rejected" });
    const sql: string[] = [];
    const spied = spy(db, sql);
    expect(await countServablePending(spied)).toBe(3);
    const queue = await verifyQueue(spied, { limit: 10, skipRenderHeld: true });
    expect(queue.map((q) => q.location_id)).toEqual([waiting[0], waiting[1], waiting[2]]);
    // The rest of what the queue reads is what the sites answered before (site-refusals.ts).
    const waitingSql = sql.filter((q) => q.includes("CROSS JOIN government_websites w"));
    expect(waitingSql).toHaveLength(2);
    for (const q of waitingSql) {
      const args = q.includes("?4") ? [null, null, 10, 0] : [];
      const plan = sqlite
        .prepare(`EXPLAIN QUERY PLAN ${q}`)
        .all(...args)
        .map((r) => String(r["detail"]));
      const at = (re: RegExp) => plan.findIndex((d) => re.test(d));
      expect(at(/SEARCH l USING INDEX idx_essential_locations_/), plan.join("\n")).toBeGreaterThan(
        -1,
      );
      expect(at(/\bl\b/)).toBeLessThan(at(/\bw\b/));
      expect(plan.some((d) => /SCAN (l|w|g)\b|idx_government_websites_status/.test(d))).toBe(false);
      const plain = q.replaceAll("CROSS JOIN", "JOIN");
      expect(sqlite.prepare(q).all(...args)).toEqual(sqlite.prepare(plain).all(...args));
    }
  });
});
