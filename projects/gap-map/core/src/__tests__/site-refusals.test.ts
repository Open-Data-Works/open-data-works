// A refusal is final for every reader of ours: no queue hands a session the address of a site that
// refused the Worker, or the other way round. A new queue of addresses to fetch belongs in QUEUES.
import { describe, expect, it } from "vitest";
import { parseCrawlReports, recordCrawls, essentialsQueue } from "../essentials-crawl.js";
import { standardCheckQueue } from "../essentials-standard.js";
import {
  parseVerifyReports,
  recordVerifications,
  requeueLocations,
  verifyQueue,
} from "../essentials-verify.js";
import { verifyEssentialsBatch } from "../essentials-verify-job.js";
import { recordClientRefusal } from "../client-refusals.js";
import { discoveryTargets, rediscoveryTargets } from "../meetings-rediscover.js";
import {
  REFUSAL_RETRY_DAYS,
  REFUSED_WORKER,
  SITE_REFUSAL_STATUSES,
  SiteAnswers,
  correctMisreadRefusal,
  MAX_NOTED_HOSTS,
  isRefusalReason,
  isWorkerBlocked,
  loadSiteAnswers,
  noteSiteAnswer,
  noteUnnotedHosts,
  unnotedRefusingHosts,
} from "../site-refusals.js";
import { websiteCheckText } from "../website-check.js";
import {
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
          sqlite.exec(`UPDATE website_candidates SET source = 'wikidata', reasons = '["title_phrase","via:container"]',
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

  const agendaCenterRefuses = ({ db }: Town) =>
    recordClientRefusal(
      db,
      {
        ...{ platform: "agendacenter", client: SITE, reason: "robots_wall_403" },
        ...{ script: "x.mjs", at: ago(2) },
      },
      NOW,
    );
  it.each(Object.entries(QUEUES))("%s, after its AgendaCenter refused a loader", async (_, q) => {
    const t = await town();
    q.set?.(t);
    await agendaCenterRefuses(t);
    expect(await q.read(t)).toHaveLength(0);
  });
  it("the link sweep and the other scripts are told of it too, and the Worker", async () => {
    const t = await town();
    await agendaCenterRefuses(t);
    // What POST /admin/sites/refusing answers (scripts/lib/refusing-sites.mjs).
    const answers = await loadSiteAnswers(t.db, [], { everywhere: true });
    expect(answers.refusing("outside", NOW)).toEqual(["coeymans.example"]);
    expect(answers.refusing("worker", NOW)).toEqual(["coeymans.example"]);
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
      `UPDATE website_candidates SET source = 'wikidata', reasons = '["title_phrase","via:container"]', http_status = 200`,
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
    t.sqlite.exec(
      `UPDATE website_candidates SET source = 'wikidata', reasons = '["title_phrase","via:container"]'`,
    );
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

describe("the ways a refusal could get lost", () => {
  const CHALLENGE =
    "<html><head><title>Just a moment...</title></head><body>cf-chl-x</body></html>";
  const asking = (answer: (url: string) => Response) => {
    const asked: string[] = [];
    const fetchImpl = ((u: string | URL) => {
      asked.push(String(u));
      const robots = String(u).endsWith("robots.txt");
      return Promise.resolve(robots ? new Response("", { status: 404 }) : answer(String(u)));
    }) as unknown as typeof fetch;
    return { asked, opts: { fetchImpl, sleep: noSleep, now: () => NOW } };
  };
  const challenge = () =>
    new Response(CHALLENGE, { status: 503, headers: { "content-type": "text/html" } });
  const location = (t: Town, url: string, extra: Record<string, string> = {}) => {
    const id = addLocation(t, url);
    for (const [k, v] of Object.entries(extra))
      t.sqlite.prepare(`UPDATE essential_locations SET ${k} = ? WHERE id = ?`).all(v, id);
    return id;
  };
  const row = (t: Town, id: number) =>
    t.sqlite.prepare("SELECT verdict, verified_at FROM essential_locations WHERE id = ?").get(id);

  it("a challenge page served as a 503, for the homepage or a page", async () => {
    const home = await town();
    const { opts } = asking(challenge);
    await verifyWebsiteCandidates(home.db, bucket, { limit: 5, candidateIds: [10], ...opts });
    expect(await essentialsQueue(home.db)).toEqual([]);
    const page = await town();
    addLocation(page);
    location(page, `${SITE}budget`, { category: "budget_finance" });
    await verifyEssentialsBatch(page.db, bucket, { limit: 1, ...opts });
    expect(await verifyQueue(page.db, { now: NOW })).toEqual([]);
  });

  it("a refusal behind a redirect is the other site's, not the town's", async () => {
    const t = await town();
    addLocation(t);
    location(t, `${SITE}budget`, { category: "budget_finance" });
    const { opts } = asking((u) =>
      u.includes("/agendas")
        ? new Response(null, { status: 302, headers: { location: "https://vendor.example/town" } })
        : new Response("no", { status: 403 }),
    );
    await verifyEssentialsBatch(t.db, bucket, { limit: 1, ...opts });
    const answers = await loadSiteAnswers(t.db, ["1"]);
    expect(answers.refusing("outside", NOW)).toEqual(["vendor.example"]);
    expect((await verifyQueue(t.db, { now: NOW })).map((r) => r.url)).toEqual([`${SITE}budget`]);
    // The other site is not asked through the same redirect a second time.
    t.sqlite.exec("UPDATE essential_locations SET verdict = 'pending', verified_at = NULL");
    const again = asking(
      () =>
        new Response(null, { status: 302, headers: { location: "https://vendor.example/town" } }),
    );
    await verifyEssentialsBatch(t.db, bucket, { limit: 1, ...again.opts });
    expect(again.asked).toContain(`${SITE}agendas`);
    expect(again.asked.join(" ")).not.toContain("vendor.example");
  });

  it("a vendor's host that refused for one government's page is closed for another's", async () => {
    const t = await town();
    t.sqlite.exec(`CREATE TEMP TABLE g AS SELECT * FROM governments; UPDATE g SET id = '2';
      INSERT INTO governments SELECT * FROM g`);
    t.sqlite
      .exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
        VALUES (20, '2', 'https://beth.example/', 'directory', '2026-10-01', 'accepted', '2026-10-08', '[]');
      INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
        VALUES ('2', 'https://beth.example/', 'found', 20, '2026-10-08')`);
    const id = location(t, "https://codes.example/CO1", { host_kind: "vendor" });
    const report = (locationId: number, status: number) => ({
      ...{ locationId, access: "ok" as const, status, contentType: null, body: "" },
      ...{ finalUrl: "https://codes.example/CO1", fetchedAt: NOW.toISOString() },
    });
    await recordVerifications(t.db, bucket, [report(id, 403)], "cron", () => NOW);
    const other = location(t, "https://codes.example/BE1", { host_kind: "vendor" });
    t.sqlite.exec(
      `UPDATE essential_locations SET government_id = '2', website_candidate_id = 20 WHERE id = ${other}`,
    );
    expect(await verifyQueue(t.db, { now: NOW })).toEqual([]);
    // Until it answers the Worker again.
    await recordVerifications(
      t.db,
      bucket,
      [{ ...report(other, 200), fetchedAt: ago(-1) }],
      "cron",
      () => new Date(+NOW + DAY),
    );
    const statuses = t.sqlite
      .prepare("SELECT status FROM flow_runs WHERE flow = 'site_refusal'")
      .all();
    expect(statuses.map((r) => r["status"])).toEqual([...SITE_REFUSAL_STATUSES]);
  });

  it("the page checks from before that was noted, once", async () => {
    const t = await town();
    const id = location(t, "https://www.codes.example/CO1", { host_kind: "vendor" });
    const log = (method: string, detail: object, days: number) =>
      t.sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
          VALUES ('essentials_verify', '1', 'x', ?, ?, ?)`,
        )
        .all(method, JSON.stringify({ location_id: id, ...detail }), ago(days));
    log("container", { reason: "vendor_page", http_status: 200 }, 90);
    log("cron", { reason: "blocked", http_status: 403 }, 60);
    log("cron", { reason: "no_answer", http_status: 0 }, 50);
    const worker = { reader: "worker", status: "refused", at: ago(60) } as const;
    const outside = { reader: "outside", status: "answered", at: ago(90) } as const;
    const found = [{ host: "codes.example", notes: [worker, outside] }];
    expect(await unnotedRefusingHosts(t.db)).toEqual(found);
    expect((await loadSiteAnswers(t.db, [])).refusing("outside", new Date(ago(55)))).toEqual([]);
    // Noted as it happened, without the earlier answer: only that one is missing.
    await noteSiteAnswer(t.db, {
      ...{ url: "https://codes.example/", reader: "worker", refused: true, at: ago(60) },
    });
    expect(await unnotedRefusingHosts(t.db)).toEqual([{ host: "codes.example", notes: [outside] }]);
    t.sqlite.exec("DELETE FROM flow_runs WHERE flow = 'site_refusal'");
    expect(await noteUnnotedHosts(t.db, found)).toBe(2);
    expect(await noteUnnotedHosts(t.db, found)).toBe(0);
    expect(await unnotedRefusingHosts(t.db)).toEqual([]);
    // A crawl's and a listed website's too, with or without a scheme.
    t.sqlite
      .exec(`INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, crawled_at)
        VALUES ('1', 10, 'blocked_waf', '${ago(3)}');
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
        VALUES (12, '1', 'www.listed.example', 'directory', '2026-10-01', 'inconclusive', '${ago(4)}', '["blocked:http_403","via:worker"]')`);
    expect(await unnotedRefusingHosts(t.db)).toEqual([
      { host: "coeymans.example", notes: [{ reader: "outside", status: "refused", at: ago(3) }] },
      { host: "listed.example", notes: [{ reader: "worker", status: "refused", at: ago(4) }] },
    ]);
    const noted = await loadSiteAnswers(t.db, []);
    // The session had been answered there before: it waits, as the Worker does.
    expect(noted.refusing("outside", new Date(ago(55)))).toEqual(["codes.example"]);
    expect(noted.refusing("outside", NOW)).toEqual([]);
  });

  it("a full step of hosts in one statement, whole hosts only", async () => {
    const t = await town();
    const note = (reader: "worker" | "outside", status: "refused" | "answered", days: number) => ({
      ...{ reader, status, at: ago(days) },
    });
    const hosts = Array.from({ length: MAX_NOTED_HOSTS }, (_, i) => ({
      host: `h${i}.example`,
      // The same answer from two logs is one note.
      notes: [
        note("outside", "answered", 9),
        note("worker", "refused", 8),
        note("worker", "refused", 8),
      ],
    }));
    let statements = 0;
    const db = {
      prepare: (sql: string) => (statements++, t.db.prepare(sql)),
    } as unknown as D1Database;
    expect(await noteUnnotedHosts(db, hosts)).toBe(2 * MAX_NOTED_HOSTS);
    expect(statements).toBe(1);
  });

  it("a wall halfway through a crawl", async () => {
    const t = await town();
    const parsed = parseCrawlReports({
      via: "container",
      reports: [
        {
          ...{ government_id: "1", website_candidate_id: 10, crawled_at: ago(1) },
          ...{ site_access: "partial", pages: [], refused_url: `${SITE}clerk` },
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(t.db, bucket, parsed.reports, "container");
    expect(await essentialsQueue(t.db, { retryPartial: true })).toEqual([]);
  });

  it("a website kept after it refused the Worker, when no government is named", async () => {
    const t = await town();
    t.sqlite.exec(
      `UPDATE website_candidates SET source = 'wikidata', reasons = '["title_phrase","via:container"]'`,
    );
    const { opts } = asking(() => new Response("no", { status: 403 }));
    await verifyWebsiteCandidates(t.db, bucket, { limit: 5, candidateIds: [10], ...opts });
    expect(t.sqlite.prepare("SELECT reasons FROM website_candidates").get()?.["reasons"]).toContain(
      REFUSED_WORKER,
    );
    const answers = await loadSiteAnswers(t.db, [], { everywhere: true });
    expect(answers.standing(SITE, "worker")).toBe(NOW.toISOString());
    expect(answers.refusing("outside", NOW)).toEqual(["coeymans.example"]);
  });

  it("a page nobody asked for gains no date and no confirmation", async () => {
    const t = await town();
    const vendor = { method: "vendor_link", host_kind: "vendor", vendor: "civicclerk" };
    const url = "https://coeymansny.portal.civicclerk.com/";
    const id = location(t, url, { ...vendor, verdict: "confirmed", verified_at: "2026-11-01" });
    await requeueLocations(t.db, [id], "test", () => NOW);
    const { asked, opts } = asking(() => new Response("", { status: 200 }));
    await verifyEssentialsBatch(t.db, bucket, { limit: 5, ...opts });
    expect(asked).toEqual([]);
    expect(row(t, id)).toMatchObject({ verdict: "confirmed", verified_at: "2026-11-01" });
    const fresh = await town();
    const pending = location(fresh, url, vendor);
    await verifyEssentialsBatch(fresh.db, bucket, { limit: 5, ...opts });
    expect(row(fresh, pending)).toMatchObject({ verdict: "unreadable" });
  });

  it("an answer nobody asked for is no new refusal", async () => {
    const t = await town();
    t.log("container", ["blocked:http_403", "via:container"], 403, 20);
    t.sqlite
      .exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
      VALUES (11, '1', 'http://coeymans.example/', 'wikidata', '2026-12-01', 'pending')`);
    const { asked, opts } = asking(() => new Response("", { status: 200 }));
    await verifyWebsiteCandidates(t.db, bucket, { limit: 5, candidateIds: [11], ...opts });
    expect(asked).toEqual([]);
    const answers = await loadSiteAnswers(t.db, ["1"], { everywhere: true });
    expect(answers.standing(SITE, "worker")).toBeNull();
    expect(answers.refusal(SITE, "outside", new Date(+NOW + 11 * DAY))).toBeNull();
  });

  it("a website refused at one government's page of a shared host, for either reader", async () => {
    const t = await town();
    t.sqlite.exec(`CREATE TEMP TABLE g AS SELECT * FROM governments; UPDATE g SET id = '2';
      INSERT INTO governments SELECT * FROM g;
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
        VALUES (20, '2', '${SITE}towns/b', 'directory', '2026-10-01', 'accepted', '2026-10-08', '[]');
      INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
        VALUES ('2', '${SITE}towns/b', 'found', 20, '2026-10-08')`);
    const id = location(t, `${SITE}towns/b/code`);
    t.sqlite.exec(
      `UPDATE essential_locations SET government_id = '2', website_candidate_id = 20 WHERE id = ${id}`,
    );
    const page = { status: 403, finalUrl: SITE, contentType: null, body: "" };
    await recordExternalPages(t.db, bucket, [{ candidateId: 10, page }], "container", () => NOW);
    const { asked, opts } = asking(() => new Response("", { status: 200 }));
    await verifyEssentialsBatch(t.db, bucket, { limit: 5, ...opts });
    expect(asked).toEqual([]);
  });

  it("a refusal by the www twin, or by the page a homepage only points on to", async () => {
    const site = async (answer: (url: string) => Response) => {
      const t = await town();
      t.sqlite.exec(`DELETE FROM government_websites;
        UPDATE website_candidates SET url = 'https://coeymans.example/', verdict = 'pending', verified_at = NULL, reasons = NULL`);
      const { asked, opts } = asking(answer);
      await verifyWebsiteCandidates(t.db, bucket, { limit: 5, candidateIds: [10], ...opts });
      const noted = t.sqlite
        .prepare(
          `SELECT subject_id AS host, json_extract(detail, '$.http_status') AS http
          FROM flow_runs WHERE flow = 'site_refusal' AND status = 'refused'`,
        )
        .all()
        .map((r) => ({ ...r }));
      return { t, asked, noted };
    };
    const twin = await site((u) => {
      if (!u.includes("//www.")) throw new Error("connection refused");
      return new Response("Denied", { status: 403 });
    });
    expect(twin.asked).toContain("https://www.coeymans.example/");
    expect(twin.noted).toEqual([{ host: "coeymans.example", http: 403 }]);
    expect(await externalQueue(twin.t.db, 0, 10, new Date(+NOW + 60 * DAY))).toEqual([]);
    // What the listed address said is still that it did not connect.
    const row = twin.t.sqlite.prepare("SELECT verdict FROM website_candidates").get();
    expect(row).toMatchObject({ verdict: "unreachable" });

    const moved = `<title>Moved</title><meta http-equiv="refresh" content="0;url=https://new.example/">`;
    const html = { headers: { "content-type": "text/html" } };
    const hop = await site((u) =>
      u.includes("new.example")
        ? new Response("Denied", { status: 403 })
        : new Response(moved, html),
    );
    expect(hop.noted).toEqual([{ host: "new.example", http: 403 }]);
  });

  it("a challenge served for a homepage with a 202: no answer that lifts the refusal", async () => {
    const t = await town();
    await noteSiteAnswer(t.db, { url: SITE, reader: "worker", refused: true, at: ago(31) });
    const waf = `<script>window.gokuProps = {"key":"x"};</script>`;
    const { asked, opts } = asking(
      () => new Response(waf, { status: 202, headers: { "content-type": "text/html" } }),
    );
    await verifyWebsiteCandidates(t.db, bucket, { limit: 5, candidateIds: [10], ...opts });
    expect(asked).toContain(SITE);
    expect((await loadSiteAnswers(t.db, ["1"])).standing(SITE, "worker")).toBe(NOW.toISOString());
  });

  it("the old site's, when a crawl reads the site that the website moved to", async () => {
    const t = await town();
    await noteSiteAnswer(t.db, { url: SITE, reader: "outside", refused: true, at: ago(14) });
    const standing = async () => (await loadSiteAnswers(t.db, ["1"])).standing(SITE, "outside");
    t.sqlite
      .exec(`INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, crawled_at)
        VALUES ('1', 10, 'ok', '${ago(9)}');
      UPDATE website_candidates SET final_url = 'https://www.coeymans.gov.example/'`);
    expect(await standing()).toBe(ago(14));
    // A crawl of its own host does lift it.
    t.sqlite.exec("UPDATE website_candidates SET final_url = 'https://coeymans.example/home'");
    expect(await standing()).toBeNull();
  });

  it("a meeting loader's, by any wall, for the reader that names no government", async () => {
    const portal = "https://sample.iqm2.example/Citizens/Calendar.aspx";
    for (const reason of ["wall_403", "wall_200", "wall_202", "wall_503"]) {
      const t = await town();
      t.sqlite.exec(`INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform,
          tenant, portal_url, status, last_fetched_at, last_outcome, created_at)
        VALUES (7, '1', 10, 'iqm2', 'sample', '${portal}', 'failing', '${ago(1)}', 'fetch_failed', '2026-10-01')`);
      t.sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, failure_reason, detail, ran_at)
           VALUES ('meetings_load', 'meeting_source:7', 'fetch_failed', ?, ?, ?)`,
        )
        .all(reason, JSON.stringify({ url: portal }), ago(1));
      const named = async () => (await loadSiteAnswers(t.db, ["1"])).refusing("outside", NOW);
      const all = async () =>
        (await loadSiteAnswers(t.db, [], { meetingLoads: true })).refusing("worker", NOW);
      expect([await named(), await all()], reason).toEqual([
        ["sample.iqm2.example"],
        ["sample.iqm2.example"],
      ]);
      // Another client on that host was read since.
      t.sqlite.exec(`INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform,
          tenant, portal_url, status, last_fetched_at, last_outcome, created_at)
        VALUES (8, '1', 10, 'iqm2', 'other', 'https://sample.iqm2.example/b', 'active', '${ago(0)}', 'loaded', '2026-10-01')`);
      expect(await all(), reason).toEqual([]);
    }
  });

  it("a crawl refused where its homepage redirects", async () => {
    const t = await town();
    const landed = { siteAccess: "blocked_waf" as const, refusedUrl: "https://new.example/" };
    const crawl = { governmentId: "1", candidateId: 10, crawledAt: ago(1), pages: [] };
    await recordCrawls(t.db, bucket, [{ ...crawl, ...landed, sitemapUrls: null }], "container");
    location(t, "https://new.example/code");
    expect(await verifyQueue(t.db, { now: NOW })).toEqual([]);
  });

  it("a 451, which withdraws nothing", async () => {
    const t = await town();
    const { opts } = asking(() => new Response("", { status: 451 }));
    await verifyWebsiteCandidates(t.db, bucket, { limit: 5, candidateIds: [10], ...opts });
    expect(t.sqlite.prepare("SELECT status FROM government_websites").get()).toMatchObject({
      status: "found",
    });
    const page = await town();
    const id = addLocation(page);
    await verifyEssentialsBatch(page.db, bucket, { limit: 5, ...opts });
    expect(row(page, id)).toMatchObject({ verdict: "unreadable" });
  });

  it("the date of a refusal is its own, not that of the last confirmation", async () => {
    const t = await town();
    t.sqlite.exec(`UPDATE website_candidates SET verified_at = '${ago(140)}',
      reasons = '["blocked:http_403","via:container","retry_after:${ago(-29)}"]'`);
    const answers = await loadSiteAnswers(t.db, [], { everywhere: true });
    expect(answers.standing(SITE, "outside")).toBe(ago(1));
    expect(answers.refusing("outside", NOW)).toEqual(["coeymans.example"]);
  });

  it("no website is published because of its source when nobody asked for it", async () => {
    const t = await town();
    t.log("container", ["blocked:http_403", "via:container"], 403, 5);
    t.sqlite.exec(`DELETE FROM government_websites;
      UPDATE website_candidates SET source = 'cisa_dotgov', verdict = 'pending', verified_at = NULL, reasons = NULL`);
    const { asked, opts } = asking(() => new Response("", { status: 200 }));
    await verifyWebsiteCandidates(t.db, bucket, { limit: 5, candidateIds: [10], ...opts });
    expect(asked).toEqual([]);
    expect(t.sqlite.prepare("SELECT verdict FROM website_candidates").get()).toMatchObject({
      verdict: "inconclusive",
    });
    expect(
      t.sqlite.prepare("SELECT 1 FROM government_websites WHERE status = 'found'").all(),
    ).toEqual([]);
  });

  it("a page read before the refusal but reported after it", async () => {
    const t = await town();
    const note = (refused: boolean, days: number) =>
      noteSiteAnswer(t.db, { url: SITE, reader: "outside", refused, at: ago(days) });
    await note(true, 40);
    await note(false, 41);
    const standing = async () => (await loadSiteAnswers(t.db, [])).standing(SITE, "outside");
    expect(await standing()).toBe(ago(40));
    // The answer after the wait still lifts it.
    await note(false, 5);
    expect(await standing()).toBeNull();
  });

  it("a 403 whose page was rejected for its title or host first", async () => {
    const t = await town();
    await noteSiteAnswer(t.db, { url: SITE, reader: "outside", refused: true, at: ago(40) });
    const body = "<html><title>Account Suspended</title></html>";
    const page = { status: 403, finalUrl: SITE, contentType: "text/html", body };
    await recordExternalPages(t.db, bucket, [{ candidateId: 10, page }], "container", () => NOW);
    for (const ids of [[], ["1"]])
      expect((await loadSiteAnswers(t.db, ids)).standing(SITE, "outside")).toBe(NOW.toISOString());
  });

  it("the backfill leaves out a host that has answered since at another address", async () => {
    const t = await town();
    t.sqlite
      .exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at, reasons)
      VALUES (11, '1', 'http://www.coeymans.example/old', 'directory', '2026-10-01', 'inconclusive', '${ago(20)}', '["blocked:http_403","via:worker"]')`);
    for (const url of ["https://coeymans.example:443/x", "https://www.coeymans.example?p=1"]) {
      t.sqlite.prepare("UPDATE website_candidates SET url = ? WHERE id = 11").all(url);
      expect((await unnotedRefusingHosts(t.db)).map((h) => h.host)).toEqual(["coeymans.example"]);
    }
    t.log("cron", ["title_phrase", "via:worker"], 200, 2);
    expect(await unnotedRefusingHosts(t.db)).toEqual([]);
  });

  it("a queue steps over many refusing sites without many queries, whatever its limit", async () => {
    const t = await town();
    const add = t.sqlite.prepare(`INSERT INTO website_candidates
      (id, government_id, url, source, found_at, verdict, verified_at, reasons)
      VALUES (?, ?, ?, 'directory', '2026-10-01', 'accepted', '2026-10-08', '["blocked:http_403","via:worker"]')`);
    t.sqlite.exec("CREATE TEMP TABLE g AS SELECT * FROM governments");
    for (let i = 1000; i < 1450; i++) {
      t.sqlite.exec(`UPDATE g SET id = '${i}'; INSERT INTO governments SELECT * FROM g`);
      add.all(i, String(i), `https://s${i}.example/`);
      t.sqlite
        .exec(`INSERT OR REPLACE INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
        VALUES ('${i}', 'https://s${i}.example/', 'found', ${i}, '2026-10-08')`);
    }
    let queries = 0;
    const db = {
      prepare: (sql: string) => (queries++, t.db.prepare(sql)),
    } as unknown as D1Database;
    expect((await essentialsQueue(db, { limit: 1 })).map((r) => r.id)).toEqual(["1"]);
    expect(queries).toBeLessThan(40);
  });

  it("a script may report a page it did not ask for only as refused", () => {
    const report = {
      ...{ location_id: 1, fetched_at: ago(0), status: 403, final_url: SITE, body: "" },
      ...{ access: "blocked_waf", asked: false },
    };
    expect(parseVerifyReports({ via: "container", reports: [report] })).toMatchObject({
      reports: [{ notAsked: true }],
    });
    expect(
      parseVerifyReports({ via: "container", reports: [{ ...report, access: "ok" }] }).ok,
    ).toBe(false);
  });
});

describe("a refusal that was our own misreading", () => {
  const LOGIN = `<title>Welcome to the City of Union!</title><script src="https://www.google.com/recaptcha/api.js"></script>`;
  const WALL = "<title>Just a moment...</title>";
  const AT = "2026-12-24T08:16:32.000Z";
  const URL_ = "https://portal.example/UNION";
  const KEY = `k-${"a".repeat(24)}.html`;
  const setup = async (kept: { status?: number; page?: string } = {}) => {
    const { db, sqlite } = await migratedD1();
    const files = new Map<string, string>(kept.page === undefined ? [] : [[KEY, kept.page]]);
    const r2 = {
      put: (k: string, v: string) => Promise.resolve(void files.set(k, v)),
      get: (k: string) =>
        Promise.resolve(files.has(k) ? { text: () => Promise.resolve(files.get(k)!) } : null),
    } as unknown as R2Bucket;
    const note = (
      at: string,
      status?: number,
      reader: "worker" | "outside" = "outside",
      wallKey: string | null = kept.page === undefined ? null : KEY,
      byHeader = false,
    ) =>
      noteSiteAnswer(db, {
        ...{ url: URL_, reader, refused: true, at, status },
        ...{ wallKey, byHeader },
      });
    await note(AT, kept.status);
    const rows = () =>
      sqlite.prepare("SELECT * FROM flow_runs WHERE flow = 'site_refusal' ORDER BY id").all();
    const fix = (more: Partial<Parameters<typeof correctMisreadRefusal>[2]> = {}) =>
      correctMisreadRefusal(db, r2, {
        ...{ host: "portal.example", reader: "outside", reason: "captcha-loader", apply: true },
        ...more,
      });
    const closed = async (reader: "worker" | "outside" = "outside") =>
      (await loadSiteAnswers(db, [])).refusal(URL_, reader, NOW) !== null;
    return { files, note, rows, fix, closed, sql: (q: string) => sqlite.exec(q) };
  };
  const page = { url: URL_, status: 200, at: "2026-12-24T08:16:23.000Z", body: LOGIN };

  it("is noted as an answer with the page kept, and nothing is deleted; a dry run writes nothing", async () => {
    const t = await setup();
    expect(await t.closed()).toBe(true);
    expect(await t.fix({ page, apply: false })).toMatchObject({ ok: true, applied: false });
    expect([t.rows().length, t.files.size]).toEqual([1, 0]);
    const done = await t.fix({ page });
    expect(done).toMatchObject({
      ok: true,
      applied: true,
      answered_at: "2026-12-24T08:16:32.001Z",
    });
    expect([...t.files.values()]).toEqual([LOGIN]);
    expect(t.rows()).toMatchObject([
      { status: "refused", ran_at: AT },
      { status: "answered", method: "outside", note: "misread: captcha-loader" },
    ]);
    expect(await t.closed()).toBe(false);
    expect(await t.closed("worker")).toBe(false);
    expect(await t.fix({ page })).toMatchObject({ ok: false }); // nothing stands any more
  });

  it("goes by the page kept with the refusal, when there is one", async () => {
    const t = await setup({ status: 200, page: LOGIN });
    expect(await t.fix({ page })).toMatchObject({ ok: false });
    expect(await t.fix()).toMatchObject({ ok: true, proof: KEY });
    expect(await (await setup({ status: 200, page: WALL })).fix()).toMatchObject({ ok: false });
  });

  it("never lifts a challenge that a firewall's header named, whatever its page", async () => {
    const t = await setup({ status: 200, page: LOGIN });
    await t.note("2026-12-24T08:16:50.000Z", 200, "outside", null, true);
    expect(t.rows()).toHaveLength(2);
    expect(await t.fix()).toMatchObject({
      ok: false,
      error: expect.stringContaining("header") as string,
    });
  });

  it("keeps to what the link check calls a challenge too", async () => {
    const human = "<h1>Verify you are human</h1>";
    expect(await (await setup({ status: 200, page: human })).fix()).toMatchObject({ ok: false });
  });

  it("never lifts the site's own no, nor what one page cannot prove", async () => {
    for (const status of [401, 403, 429, 451, 503])
      expect(await (await setup({ status })).fix({ page }), String(status)).toMatchObject({
        ok: false,
      });
    const t = await setup();
    const no = [
      {},
      { page: { ...page, status: 403 } },
      { page: { ...page, body: WALL } },
      { page: { ...page, body: " " } },
      { page: { ...page, url: "https://other.example/" } },
      { page: { ...page, at: "2026-12-23T08:16:23.000Z" } },
      { page, reader: "worker" as const },
      { page, host: "other.example" },
    ];
    for (const more of no)
      expect(await t.fix(more), JSON.stringify(more)).toMatchObject({ ok: false });
    expect([t.rows().length, t.files.size]).toEqual([1, 0]);
  });

  it("does not go by a page when the refusal may have been the site's own", async () => {
    const t = await setup();
    t.sql(`INSERT INTO flow_runs (flow, subject_id, status, failure_reason, ran_at)
      VALUES ('client_refusal', 'legistar:portal.example', 'refused', 'wall_403',
        '2026-12-24T08:16:35.000Z')`);
    expect(await t.fix({ page })).toMatchObject({ ok: false });
    for (const set of ["note = 'from the log'", "ran_at = '2026-12-25T08:16:32.000Z'"]) {
      const u = await setup();
      u.sql(`UPDATE flow_runs SET ${set}`);
      const later = { ...page, at: "2026-12-25T08:16:23.000Z" };
      expect(await u.fix({ page: set.startsWith("ran") ? later : page })).toMatchObject({
        ok: false,
      });
    }
  });

  it("a challenge soon after, whatever its status, blocks the correction; the same page does not", async () => {
    for (const status of [200, 202, 503]) {
      const t = await setup({ status: 200, page: LOGIN });
      await t.note("2026-12-24T08:20:00.000Z", status, "outside", `x-${"b".repeat(24)}.wall.html`);
      expect(await t.fix(), String(status)).toMatchObject({ ok: false });
      expect(await t.closed()).toBe(true);
    }
    const same = await setup({ status: 200, page: LOGIN });
    await same.note("2026-12-24T08:20:00.000Z", 200, "outside", `7-${"a".repeat(24)}.wall.html`);
    expect(same.rows()).toHaveLength(1);
  });

  it("says for which governments another log still closes the host", async () => {
    const t = await setup({ status: 200, page: LOGIN });
    t.sql("PRAGMA foreign_keys = OFF");
    t.sql(`INSERT INTO flow_runs (flow, subject_id, status, method, ran_at, detail) VALUES ('essentials_verify', '1',
        'rejected', 'container', '2026-12-24T08:17:00.000Z',
        '{"location_id":7,"reason":"blocked","http_status":200}')`);
    t.sql(`INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
        host_kind, method, found_at, verdict) VALUES (7, '1', 10, 'permits_licensing', '${URL_}',
        'vendor', 'vendor_link', '2026-10-01', 'pending')`);
    expect(await t.fix({ governmentIds: ["1", "2"], apply: false })).toMatchObject({
      still_closed: true,
    });
  });

  it("counts the same reading noted again without its page, and no other", async () => {
    const t = await setup({ status: 200, page: LOGIN });
    await t.note("2026-12-24T08:17:00.000Z", undefined, "outside", null); // a crawl's own report
    const done = await t.fix();
    expect(done).toMatchObject({ ok: true, answered_at: "2026-12-24T08:17:00.001Z" });
    expect(done.ok && done.refusal_ids).toHaveLength(2);
    expect(await t.closed()).toBe(false);
    // A website check keeps no page: it may have met a real challenge.
    const late = await setup({ status: 200, page: LOGIN });
    await late.note("2026-12-24T08:18:00.000Z", 200, "outside", null);
    expect(await late.fix()).toMatchObject({ ok: false });
  });

  it("the same page with a 403 is the site's own no", async () => {
    const t = await setup({ status: 200, page: LOGIN });
    await t.note("2026-12-24T08:20:00.000Z", 403);
    expect(t.rows()).toHaveLength(2);
    expect(await t.fix()).toMatchObject({ ok: false });
  });

  it("asks for the very page that was read, and minds any 4xx logged within the hour", async () => {
    const t = await setup({ status: 200 });
    const other = { ...page, url: "https://portal.example/login" };
    expect(await t.fix({ page: other })).toMatchObject({ ok: false });
    t.sql("UPDATE flow_runs SET detail = NULL");
    t.sql(`INSERT INTO flow_runs (flow, subject_id, status, ran_at, note, detail) VALUES
      ('website_verify', '1', 'inconclusive', '2026-12-24T08:50:00.000Z', 'https://portal.example/',
       '{"http_status":406}')`);
    expect(await t.fix({ page })).toMatchObject({ ok: false });
    t.sql("DELETE FROM flow_runs WHERE flow = 'website_verify'");
    expect(await t.fix({ page })).toMatchObject({ ok: true });
  });

  it("leaves a real refusal soon after standing", async () => {
    const t = await setup();
    await t.note("2026-12-24T08:20:00.000Z"); // the same one met again: not noted twice
    expect(t.rows()).toHaveLength(1);
    await t.note("2026-12-24T08:21:00.000Z", 403);
    expect(t.rows()).toHaveLength(2);
    expect(await t.fix({ page })).toMatchObject({ ok: false });
    expect(await t.closed()).toBe(true);
  });
});
