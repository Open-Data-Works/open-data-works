// A refusal is final for every reader of ours: no queue hands a session the address of a site that
// refused the Worker, or the other way round. A new queue of addresses to fetch belongs in QUEUES.
import { describe, expect, it } from "vitest";
import { essentialsQueue } from "../essentials-crawl.js";
import { standardCheckQueue } from "../essentials-standard.js";
import { recordVerifications, verifyQueue } from "../essentials-verify.js";
import { verifyEssentialsBatch } from "../essentials-verify-job.js";
import { discoveryTargets, rediscoveryTargets } from "../meetings-rediscover.js";
import {
  REFUSAL_RETRY_DAYS,
  SiteAnswers,
  isRefusalReason,
  isWorkerBlocked,
  loadSiteAnswers,
} from "../site-refusals.js";
import { websiteCheckText } from "../website-check.js";
import {
  REFUSED_WORKER,
  externalQueue,
  markRefusedWorker,
  recordExternalPages,
  verifyWebsiteCandidates,
} from "../website-verify.js";
import { noSleep } from "./polite-test.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;
const SITE = "https://www.coeymans.example/";
const HOME = `<html><head><title>Town of Coeymans, New York</title></head><body>Town of Coeymans town board agenda minutes clerk New York</body></html>`;

/** Government 1 with a website; `refuse` logs what the site answered to one of our readers. */
async function town() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "TOWN OF COEYMANS", state: "NY", county: "ALBANY" }]);
  sqlite.exec(`INSERT INTO website_candidates
      (id, government_id, url, source, found_at, verdict, verified_at, reasons) VALUES
      (10, '1', '${SITE}', 'directory', '2026-10-01', 'accepted', '2026-10-08', '["title_phrase"]');
    INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
      VALUES ('1', '${SITE}', 'found', 10, '2026-10-08')`);
  const log = (
    reader: "cron" | "container",
    reasons: string[],
    http: number | null,
    daysAgo: number,
  ) =>
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES ('website_verify', '1', 'inconclusive', ?, ?, ?, ?)`,
      )
      .all(
        reader,
        SITE,
        JSON.stringify({ candidate_id: 10, http_status: http, final_url: null, reasons }),
        ago(daysAgo),
      );
  return { db, sqlite, log };
}
type Town = Awaited<ReturnType<typeof town>>;

const addLocation = ({ sqlite }: Town, url = `${SITE}agendas`) =>
  Number(
    sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, method, found_at) VALUES ('1', 10, 'meetings', ?, 'own_site', 'strong_label', '2026-10-14')
         RETURNING id`,
      )
      .get(url)?.id,
  );

describe("the rule", () => {
  const add = (a: SiteAnswers, outside: boolean, refused: boolean, daysAgo: number) =>
    a.add({
      url: SITE,
      landed: null,
      outside: outside ? 1 : 0,
      refused: refused ? 1 : 0,
      since: ago(daysAgo),
      at: ago(daysAgo),
    });
  const answers = (...rows: [boolean, boolean, number][]) => {
    const a = new SiteAnswers();
    for (const [outside, refused, days] of rows) add(a, outside, refused, days);
    return a;
  };

  it("closes the site to the other reader, however long ago, until the refused one is answered", () => {
    const a = answers([false, true, 200]);
    expect(a.refusal(SITE, "outside", NOW)).toMatchObject({ reader: "worker", until: null });
    // www. or not, any page.
    expect(a.refusal("http://coeymans.example/clerk", "outside", NOW)).not.toBeNull();
    add(a, false, false, 1);
    expect(a.refusal(SITE, "outside", NOW)).toBeNull();
  });
  it("lets the refused reader ask again after the wait", () => {
    expect(answers([false, true, 29]).refusal(SITE, "worker", NOW)?.until).toBe(
      new Date(Date.parse(ago(29)) + REFUSAL_RETRY_DAYS * DAY).toISOString(),
    );
    expect(answers([false, true, 31]).refusal(SITE, "worker", NOW)).toBeNull();
  });
  it("is not lifted by what another reader was given after it", () => {
    const a = answers([false, true, 60], [true, false, 59]);
    expect(a.refusal(SITE, "outside", NOW)).toMatchObject({ until: null });
  });
  it("only makes a reader wait that the site had answered before it first refused the other", () => {
    expect(answers([true, false, 90], [false, true, 40]).refusal(SITE, "outside", NOW)).toBeNull();
    expect(
      answers([true, false, 90], [false, true, 5]).refusal(SITE, "outside", NOW),
    ).toMatchObject({ until: expect.any(String) as string });
  });
  it("counts what a site says, not a silence or a server error", () => {
    for (const r of [
      "blocked:http_403",
      "blocked:http_401",
      "blocked:http_429",
      "http_451",
      "blocked:challenge_page",
      "blocked:location",
    ])
      expect(isRefusalReason(r), r).toBe(true);
    for (const r of ["blocked:http_503", "blocked:cf_routing", "network:timeout", "http_502"])
      expect(isRefusalReason(r), r).toBe(false);
  });
  it("closes a vendor's pages, not its data host", () => {
    expect(isWorkerBlocked("https://x.portal.civicclerk.com/")).toBe(true);
    expect(isWorkerBlocked("https://x.legistar.com/Calendar.aspx")).toBe(true);
    expect(isWorkerBlocked("https://x.api.civicclerk.com/v1/Events")).toBe(false);
    expect(isWorkerBlocked("https://webapi.legistar.com/v1/x/events")).toBe(false);
  });
});

describe("no queue hands a session a site that refused the Worker", () => {
  const QUEUES: Record<string, { set?: (t: Town) => void; read: (t: Town) => Promise<unknown[]> }> =
    {
      externalQueue: {
        set: ({ sqlite }) =>
          sqlite.exec(`DELETE FROM government_websites;
            UPDATE website_candidates SET verdict = 'unreachable', reasons = '["network:timeout"]'`),
        read: ({ db }) => externalQueue(db, 0, 10, NOW),
      },
      "externalQueue, a website due again": {
        set: ({ sqlite }) =>
          sqlite.exec(`UPDATE website_candidates SET reasons = '["title_phrase","via:container"]',
            verified_at = '2026-07-01'`),
        read: ({ db }) => externalQueue(db, 0, 10, NOW),
      },
      verifyQueue: {
        set: (t) => void addLocation(t),
        read: ({ db }) => verifyQueue(db, { now: NOW }),
      },
      essentialsQueue: { read: ({ db }) => essentialsQueue(db, {}) },
      "essentialsQueue, random": { read: ({ db }) => essentialsQueue(db, { random: true }) },
      discoveryTargets: {
        read: async ({ db }) => (await discoveryTargets(db, { limit: 10 })).items,
      },
      rediscoveryTargets: {
        read: ({ db }) =>
          rediscoveryTargets(db, [
            {
              government_id: "1",
              name: "TOWN OF COEYMANS",
              state: "NY",
              population: 7000,
              governing_latest: null,
              other_latest: null,
              reason: "no_source",
            },
          ]),
      },
      standardCheckQueue: {
        set: ({ sqlite }) =>
          sqlite.exec(`INSERT INTO government_essentials (government_id, category, status,
              website_candidate_id, updated_at) VALUES ('1', 'elections', 'none_found', 10, '2026-11-01')`),
        read: ({ db }) => standardCheckQueue(db, {}),
      },
    };

  it.each(Object.entries(QUEUES))("%s", async (_, queue) => {
    const asked = await town();
    queue.set?.(asked);
    asked.log("cron", ["network:timeout"], null, 3);
    expect(await queue.read(asked)).toHaveLength(1);
    const refused = await town();
    queue.set?.(refused);
    refused.log("cron", ["blocked:http_403", "via:worker"], 403, 45);
    // Later silence says nothing about the refusal.
    refused.log("cron", ["network:timeout", "via:worker"], null, 3);
    expect(await queue.read(refused)).toHaveLength(0);
  });

  it("knows a refusal met on a page, in a crawl, and by another government on the same host", async () => {
    const t = await town();
    const id = addLocation(t);
    t.sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('essentials_verify', '1', 'unreadable', 'cron', ?, ?)`,
      )
      .all(JSON.stringify({ location_id: id, reason: "blocked", http_status: 403 }), ago(2));
    expect((await loadSiteAnswers(t.db, ["1"])).refusing("outside", NOW)).toEqual([
      "coeymans.example",
    ]);

    const c = await town();
    c.sqlite
      .exec(`INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, crawled_at)
      VALUES ('1', 10, 'blocked_waf', '${ago(2)}')`);
    expect((await loadSiteAnswers(c.db, ["1"])).refusing("worker", NOW)).toHaveLength(1);

    const o = await town();
    o.sqlite.exec(
      `UPDATE website_candidates SET reasons = '["blocked:http_403","via:worker"]', verified_at = '${ago(2)}'`,
    );
    expect((await loadSiteAnswers(o.db, [])).refusing("outside", NOW)).toEqual([]);
    expect(
      (await loadSiteAnswers(o.db, [], { everywhere: true })).refusing("outside", NOW),
    ).toEqual(["coeymans.example"]);
  });
});

describe("the Worker does not ask a site that refused us", () => {
  const counting = () => {
    const calls: string[] = [];
    const fetchImpl = ((url: string) => {
      calls.push(String(url));
      return Promise.resolve(
        new Response(HOME, { status: 200, headers: { "content-type": "text/html" } }),
      );
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  it("checking a website: kept with its date, asked for nothing", async () => {
    const t = await town();
    t.log("container", ["blocked:http_403", "via:container"], 403, 3);
    const { calls, fetchImpl } = counting();
    const s = await verifyWebsiteCandidates(t.db, bucket, {
      limit: 5,
      candidateIds: [10],
      fetchImpl,
      sleep: noSleep,
      now: () => NOW,
    });
    expect(calls).toEqual([]);
    expect(s).toMatchObject({ notAsked: 1, websitesWithdrawn: 0 });
    expect(t.sqlite.prepare("SELECT verdict, verified_at FROM website_candidates").get()).toEqual({
      verdict: "accepted",
      verified_at: "2026-10-08",
    });
  });

  it("checking a page: settled by the refusal, asked for nothing", async () => {
    const t = await town();
    const id = addLocation(t);
    t.log("container", ["blocked:http_403", "via:container"], 403, 3);
    const { calls, fetchImpl } = counting();
    const s = await verifyEssentialsBatch(t.db, bucket, {
      limit: 5,
      fetchImpl,
      sleep: () => Promise.resolve(),
      now: () => NOW,
    });
    expect(calls).toEqual([]);
    expect(s).toMatchObject({ notAsked: 1 });
    expect(
      t.sqlite.prepare("SELECT verdict FROM essential_locations WHERE id = ?").get(id),
    ).toEqual({ verdict: "unreadable" });
    // The log says no request was made, so it does not renew the refusal.
    const at = (await loadSiteAnswers(t.db, ["1"])).standing(SITE, "worker");
    expect(at).toBeNull();
  });

  it("a page refused once is not asked again within hours", async () => {
    const t = await town();
    const id = addLocation(t);
    await recordVerifications(
      t.db,
      bucket,
      [
        {
          locationId: id,
          access: "blocked_waf",
          status: 403,
          finalUrl: SITE,
          contentType: null,
          body: "",
          fetchedAt: ago(0),
        },
      ],
      "cron",
      () => NOW,
    );
    expect(await verifyQueue(t.db, { reader: "worker", now: NOW })).toEqual([]);
  });
});

describe("websites read from outside after a refusal", () => {
  it("are marked, say the site blocks automated visits, and keep their date", async () => {
    const t = await town();
    t.sqlite.exec(
      `UPDATE website_candidates SET reasons = '["title_phrase","via:container"]', http_status = 200`,
    );
    t.log("cron", ["blocked:http_403", "via:worker"], 403, 20);
    t.log("container", ["title_phrase", "via:container"], 200, 19);
    const dry = await markRefusedWorker(t.db, false);
    expect(dry).toEqual([{ candidate_id: 10, government_id: "1", refused_at: ago(20) }]);
    expect(await markRefusedWorker(t.db, true)).toHaveLength(1);
    expect(await markRefusedWorker(t.db, true)).toEqual([]);
    const row = t.sqlite
      .prepare("SELECT reasons, http_status, verified_at FROM website_candidates")
      .get() as { reasons: string; http_status: number; verified_at: string };
    expect(JSON.parse(row.reasons)).toContain(REFUSED_WORKER);
    expect(row.verified_at).toBe("2026-10-08");
    expect(websiteCheckText(row).sentence).toMatch(/^The site blocks automated visits\./);
  });

  it("are not marked when the Worker only got no answer", async () => {
    const t = await town();
    t.sqlite.exec(`UPDATE website_candidates SET reasons = '["title_phrase","via:container"]'`);
    t.log("cron", ["network:timeout", "via:worker"], null, 20);
    expect(await markRefusedWorker(t.db, false)).toEqual([]);
  });

  it("a refusal met outside closes the site to the Worker", async () => {
    const t = await town();
    t.sqlite.exec(`DELETE FROM government_websites;
      UPDATE website_candidates SET verdict = 'unreachable', reasons = '["network:timeout"]'`);
    await recordExternalPages(
      t.db,
      bucket,
      [
        {
          candidateId: 10,
          page: { status: 403, finalUrl: SITE, contentType: null, body: "" },
        },
      ],
      "container",
      () => NOW,
    );
    const answers = await loadSiteAnswers(t.db, ["1"]);
    expect(answers.refusal(SITE, "worker", NOW)).toMatchObject({ reader: "outside", until: null });
    expect(await externalQueue(t.db, 0, 10, new Date(NOW.getTime() + 10 * DAY))).toEqual([]);
  });
});
