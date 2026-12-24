import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  HELD_BY_CAP,
  recordExternalPages,
  verifyWebsiteCandidates,
  WITHDRAWAL_FLOW,
  WITHDRAWAL_STATUSES,
  WITHDRAWALS_PER_DAY,
} from "../website-verify.js";
import { directoryStatus } from "../status.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const TODAY = new Date("2027-01-06T12:00:00.000Z");
const EXTRA = 5;
const TOTAL = WITHDRAWALS_PER_DAY + EXTRA;
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
/** A page some rule turns down: another government's title. */
const WRONG = "<title>City of Elsewhere</title><nav>Agendas Minutes Clerk</nav>";
const answer = (status: number, body: string) =>
  ((url: string) => {
    const r = new Response(body, { status, headers: { "content-type": "text/html" } });
    Object.defineProperty(r, "url", { value: url });
    return Promise.resolve(r);
  }) as unknown as typeof fetch;

/** `count` governments whose accepted website was last checked long ago. */
async function setup(count = TOTAL, via = "worker") {
  const { db, sqlite } = await migratedD1();
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  seedGovernments(
    sqlite,
    ids.map((i) => ({
      id: `${i}`,
      name: `CITY OF OAKMERE${"ABCDEFGHIJ"[i % 10]}${i}`,
      state: "OH",
    })),
  );
  for (const i of ids) {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
         VALUES (?, ?, ?, 'census', '2026-09-01', 'accepted', '2026-10-08T00:00:00.000Z', ?)`,
      )
      .all(i, `${i}`, `https://site${i}.example/`, JSON.stringify(["title_phrase", `via:${via}`]));
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
         VALUES (?, ?, 'found', ?, '2026-10-08')`,
      )
      .all(`${i}`, `https://site${i}.example/`, i);
  }
  const found = () =>
    sqlite.prepare("SELECT COUNT(*) n FROM government_websites WHERE status = 'found'").all()[0]![
      "n"
    ];
  const ledger = () =>
    sqlite
      .prepare("SELECT status, COUNT(*) n FROM flow_runs WHERE flow = ? GROUP BY 1 ORDER BY 1")
      .all(WITHDRAWAL_FLOW)
      .map((r) => [r["status"], r["n"]]);
  const recheck = (fetchImpl: typeof fetch, now = TODAY, candidateIds?: number[]) =>
    verifyWebsiteCandidates(db, bucket, {
      limit: 40,
      recheckStale: true,
      fetchImpl,
      sleep: noSleep,
      now: () => now,
      ...(candidateIds ? { candidateIds } : {}),
    });
  return { db, sqlite, ids, found, ledger, recheck };
}

const query = () =>
  (readFileSync as unknown as (path: URL, encoding: "utf8") => string)(
    new URL("../../../ops/queries/14-websites-held.sql", import.meta.url),
    "utf8",
  )
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n");

describe("a day's scheduled re-checks withdraw at most the cap (real SQL)", () => {
  it("holds the rest: website and accepted verdict stay, and each is logged", async () => {
    const t = await setup();
    const s = await t.recheck(answer(200, WRONG));
    expect(s).toMatchObject({ websitesWithdrawn: WITHDRAWALS_PER_DAY, held: EXTRA, kept: 0 });
    expect(t.found()).toBe(EXTRA);
    expect(t.ledger()).toEqual([
      ["held", EXTRA],
      ["withdrawn", WITHDRAWALS_PER_DAY],
    ]);
    const standing = t.sqlite
      .prepare(
        `SELECT c.verdict v, COUNT(*) n FROM government_websites w
         JOIN website_candidates c ON c.id = w.candidate_id GROUP BY 1`,
      )
      .all();
    expect(standing.map((r) => [r["v"], r["n"]])).toEqual([["accepted", EXTRA]]);
    const checks = t.sqlite
      .prepare("SELECT COUNT(*) n FROM flow_runs WHERE failure_reason = ?")
      .all(HELD_BY_CAP);
    expect(checks[0]!["n"]).toBe(EXTRA);
  });

  it("counts the day's earlier runs, starts again the next day, and leaves a hold to a person", async () => {
    const t = await setup();
    await t.recheck(answer(200, WRONG));
    // Later the same day and the next: a held site is not due, so the schedule never drains it.
    for (const hours of [1, 24]) {
      const at = new Date(TODAY.getTime() + hours * 3_600_000);
      expect(await t.recheck(answer(200, WRONG), at)).toMatchObject({ checked: 0 });
    }
    t.sqlite
      .prepare(
        // As if the wait were over (RETRY_AFTER).
        `UPDATE website_candidates SET reasons = REPLACE(reasons, 'retry_after:2027', 'retry_after:2026')
         WHERE verdict = 'accepted'`,
      )
      .all();
    const same = await t.recheck(answer(200, WRONG), new Date(TODAY.getTime() + 7_200_000));
    expect(same).toMatchObject({ websitesWithdrawn: 0, held: EXTRA });
    t.sqlite
      .prepare(
        // As if the wait were over (RETRY_AFTER).
        `UPDATE website_candidates SET reasons = REPLACE(reasons, 'retry_after:2027', 'retry_after:2026')
         WHERE verdict = 'accepted'`,
      )
      .all();
    const next = await t.recheck(answer(200, WRONG), new Date(TODAY.getTime() + 86_400_000));
    expect(next).toMatchObject({ websitesWithdrawn: EXTRA, held: 0 });
  });

  it("does not count or hold a site that is gone, whatever the number", async () => {
    const t = await setup();
    const s = await t.recheck(answer(404, "<title>Not found</title>"));
    expect(s).toMatchObject({ websitesWithdrawn: TOTAL, held: 0 });
    expect(t.ledger()).toEqual([]);
  });

  it("does not cap the check a person asks for by id", async () => {
    const t = await setup();
    await t.recheck(answer(200, WRONG));
    const held = t.sqlite
      .prepare("SELECT id FROM website_candidates WHERE verdict = 'accepted'")
      .all();
    const s = await t.recheck(
      answer(200, WRONG),
      TODAY,
      held.map((r) => Number(r["id"])),
    );
    expect(s).toMatchObject({ websitesWithdrawn: EXTRA, held: 0 });
    expect(t.found()).toBe(0);
  });

  it("caps pages fetched outside Cloudflare too, before the candidates are claimed", async () => {
    const t = await setup(TOTAL, "container");
    const pages = t.ids.map((i) => ({
      candidateId: i,
      page: {
        status: 200,
        finalUrl: `https://site${i}.example/`,
        contentType: "text/html",
        body: WRONG,
      },
    }));
    const s = await recordExternalPages(t.db, bucket, pages, "container", () => TODAY);
    expect(s).toMatchObject({ websitesWithdrawn: WITHDRAWALS_PER_DAY, held: EXTRA });
    expect((await directoryStatus(t.db, TODAY)).withdrawals.held).toBe(EXTRA);
  });

  it("keeps a hold on the list when the check by id meets a wall", async () => {
    const t = await setup(TOTAL);
    await t.recheck(answer(200, WRONG), TODAY);
    const ids = t.sqlite
      .prepare(query())
      .all("200")
      .map((r) => Number(r["candidate_id"]));
    expect(ids).toHaveLength(EXTRA);
    const later = new Date(TODAY.getTime() + 60_000);
    await t.recheck(answer(403, "Forbidden"), later, ids);
    expect(t.sqlite.prepare(query()).all("200")).toHaveLength(EXTRA);
    expect((await directoryStatus(t.db, later)).withdrawals.held).toBe(EXTRA);
  });

  it("lists holds from the ledger, never by walking the accepted candidates", async () => {
    const t = await setup(1);
    const plan = t.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${query()}`)
      .all("200")
      .map((r) => String(r["detail"]));
    expect(
      plan.find((d) => /\bSEARCH c\b/.test(d)),
      plan.join(" / "),
    ).toContain("PRIMARY KEY");
  });

  it("keeps a hold on the list when the check by id cannot decide it", async () => {
    // Verified outside Cloudflare: the Worker's own look never withdraws it (`kept`).
    const t = await setup(TOTAL, "container");
    const pages = t.ids.map((i) => ({
      candidateId: i,
      page: {
        status: 200,
        finalUrl: `https://site${i}.example/`,
        contentType: "text/html",
        body: WRONG,
      },
    }));
    await recordExternalPages(t.db, bucket, pages, "container", () => TODAY);
    const ids = t.sqlite
      .prepare(query())
      .all("200")
      .map((r) => Number(r["candidate_id"]));
    expect(ids).toHaveLength(EXTRA);
    const later = new Date(TODAY.getTime() + 60_000);
    expect(await t.recheck(answer(200, WRONG), later, ids)).toMatchObject({ kept: EXTRA });
    expect((await directoryStatus(t.db, later)).withdrawals.held).toBe(EXTRA);
    // Held a second time, it is still one website on the list.
    await recordExternalPages(
      t.db,
      bucket,
      pages.filter((p) => ids.includes(p.candidateId)),
      "container",
      () => later,
    );
    expect((await directoryStatus(t.db, later)).withdrawals.held).toBe(EXTRA);
    expect(t.sqlite.prepare(query()).all("200")).toHaveLength(EXTRA);
  });

  it("reports the held in the status and lists them until each is looked at", async () => {
    const t = await setup();
    expect((await directoryStatus(t.db, TODAY)).withdrawals).toEqual({
      today: 0,
      cap: WITHDRAWALS_PER_DAY,
      held: 0,
      held_top_reason: null,
      held_top_count: 0,
    });
    await t.recheck(answer(200, WRONG));
    const reason = "name_not_found";
    expect((await directoryStatus(t.db, TODAY)).withdrawals).toEqual({
      today: WITHDRAWALS_PER_DAY,
      cap: WITHDRAWALS_PER_DAY,
      held: EXTRA,
      held_top_reason: reason,
      held_top_count: EXTRA,
    });
    const rows = t.sqlite.prepare(query()).all("200");
    expect(rows).toHaveLength(EXTRA);
    expect(rows[0]).toMatchObject({ day: "2027-01-06", reason, state: "OH" });
    // The site is right after all: a later check that accepts it takes it off the list.
    const id = Number(rows[0]!["candidate_id"]);
    const name = `${rows[0]!["name"] as string}`.replace("CITY OF ", "City of ");
    const right = `<title>${name}</title><nav>Agendas Minutes Clerk Council</nav>`;
    await t.recheck(answer(200, right), new Date(TODAY.getTime() + 60_000), [id]);
    expect(t.sqlite.prepare(query()).all("200")).toHaveLength(EXTRA - 1);
    expect((await directoryStatus(t.db, TODAY)).withdrawals.held).toBe(EXTRA - 1);
  });

  it("knows only these ledger statuses (completeness)", async () => {
    const t = await setup();
    await t.recheck(answer(200, WRONG));
    expect(t.ledger().map(([status]) => status)).toEqual([...WITHDRAWAL_STATUSES].sort());
  });

  it("counts a day through the subject index", async () => {
    const t = await setup(1);
    const plan = t.sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM flow_runs
         WHERE flow = 'x' AND subject_id = 'y' AND status = 'withdrawn'`,
      )
      .all();
    expect(`${plan[0]!["detail"] as string}`).toContain("idx_flow_runs_subject");
  });
});
