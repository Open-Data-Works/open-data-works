import { describe, expect, it } from "vitest";
import { RENDER_HELD_STATUS, verifyEssentialsBatch } from "../essentials-verify-job.js";
import { isSiteRefusal, isWall, robotsAnswer } from "../bot-wall.js";
import { USER_AGENT } from "../polite-get.js";
import { verifyQueue } from "../essentials-verify.js";
import { readStoredLocation } from "../stored-pages.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const AGENDAS = `<html><head><title>Agendas &amp; Minutes | Union Township</title></head><body>
  <h1>Agendas &amp; Minutes</h1><p>${"Trustee meeting agenda and minutes archive. ".repeat(10)}</p></body></html>`;
const OFFICE = `<html><head><title>Treasurer | Union</title></head><body><h1>Treasurer</h1>
  <p>${"The treasurer manages the township budget and taxes. ".repeat(4)}</p></body></html>`;

type Reply = { status?: number; body?: string; headers?: Record<string, string> } | "throw";

/** A fetch stand-in: replies by exact URL, records every request. */
function fakeFetch(replies: Record<string, Reply>) {
  const calls: { url: string; ua: string | null }[] = [];
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({ url, ua: headers.get("User-Agent") });
    const r = replies[url] ?? { status: 404, body: "not found" };
    if (r === "throw") return Promise.reject(new Error("network down"));
    return Promise.resolve(
      new Response(r.body ?? "", {
        status: r.status ?? 200,
        headers: { "content-type": "text/html", ...(r.headers ?? {}) },
      }),
    );
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function mockBucket() {
  const puts: string[] = [];
  const bucket = {
    put: (key: string) => {
      puts.push(key);
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

/** Governments 1..n, each with a found website on its own host and a pending meetings location. */
async function seed(
  hosts: string[],
  extra: { govId: number; category: string; path: string }[] = [],
) {
  const { db, sqlite } = await migratedD1();
  seedGovernments(
    sqlite,
    hosts.map((_, i) => ({
      id: String(i + 1),
      name: `Town ${i + 1}`,
      status: "found",
      population: 1000 - i,
      state: "OH",
    })),
  );
  hosts.forEach((h, i) => {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(100 + i, String(i + 1), `https://${h}/`);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      )
      .all(`https://${h}/`, 100 + i, String(i + 1));
  });
  const loc = (gid: number, category: string, url: string) =>
    Number(
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, found_at) VALUES (?, ?, ?, ?, 'own_site', 'strong_label', '2026-10-14')
           RETURNING id`,
        )
        .get(String(gid), 100 + gid - 1, category, url)?.id,
    );
  const ids = hosts.map((h, i) => loc(i + 1, "meetings", `https://${h}/agendas`));
  const more = extra.map((e) => loc(e.govId, e.category, `https://${hosts[e.govId - 1]}${e.path}`));
  return { db, sqlite, ids, more };
}

const verdict = (sqlite: Awaited<ReturnType<typeof seed>>["sqlite"], id: number) =>
  (
    sqlite.prepare(`SELECT verdict FROM essential_locations WHERE id = ?`).get(id) as {
      verdict: string;
    }
  ).verdict;

const noWait = { sleep: () => Promise.resolve() };

describe("verifyEssentialsBatch", () => {
  it("fetches robots.txt then the page with our User-Agent, and records the verdict", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": { status: 404 },
      "https://union.gov/agendas": { body: AGENDAS },
      "https://union.gov/": { body: "<title>Union</title><p>Welcome home</p>" },
    });
    const { bucket, puts } = mockBucket();
    const out = await verifyEssentialsBatch(db, bucket, { limit: 5, fetchImpl, ...noWait });
    expect(out).toMatchObject({ checked: 1, confirmed: 1, noAnswer: 0, held: 0 });
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
    expect(puts).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://union.gov/robots.txt");
    expect(calls.every((c) => c.ua === USER_AGENT)).toBe(true);
    const run = sqlite
      .prepare(`SELECT method FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { method: string };
    expect(run.method).toBe("cron");
  });

  it("writes down a vendor's refusal of a town's robots.txt for the vendor, not the town", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    sqlite.exec("UPDATE essential_locations SET verdict = 'confirmed', verified_at = NULL");
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": {
        status: 302,
        headers: { location: "https://cms.vendor.com/union/robots.txt" },
      },
      "https://cms.vendor.com/union/robots.txt": { status: 403 },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(calls).toHaveLength(2);
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
    const noted = sqlite.prepare("SELECT subject_id FROM flow_runs WHERE flow = 'site_refusal'");
    expect(noted.all()).toEqual([{ subject_id: "cms.vendor.com" }]);
  });

  it("checks one location per host per tick and leaves the rest pending", async () => {
    const { db, sqlite, ids, more } = await seed(
      ["union.gov", "sharon.gov"],
      [{ govId: 1, category: "meetings", path: "/minutes" }],
    );
    const { fetchImpl } = fakeFetch({
      "https://union.gov/agendas": { body: AGENDAS },
      "https://union.gov/minutes": { body: AGENDAS },
      "https://sharon.gov/agendas": { body: AGENDAS },
    });
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 10,
      fetchImpl,
      ...noWait,
    });
    expect(out.checked).toBe(2);
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
    expect(verdict(sqlite, ids[1]!)).toBe("confirmed");
    expect(verdict(sqlite, more[0]!)).toBe("pending");
    // The next tick takes it.
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 10, fetchImpl, ...noWait });
    expect(verdict(sqlite, more[0]!)).toBe("confirmed");
  });

  it("leaves a page whose server another run is asking in the queue, and takes the next one", async () => {
    const { db, sqlite, ids } = await seed(["busy.gov", "free.gov", "moved.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://free.gov/agendas": { body: AGENDAS },
      "https://moved.gov/agendas": { status: 301, headers: { location: "https://busy.gov/x" } },
    });
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 2,
      fetchImpl,
      ...noWait,
      serverOf: (host) => Promise.resolve(host),
      busyServer: (server) => server === "busy.gov",
    });
    expect(out).toMatchObject({ checked: 1, confirmed: 1, serverBusy: 2, noAnswer: 0 });
    expect(calls.map((c) => new URL(c.url).hostname)).not.toContain("busy.gov");
    expect(ids.map((id) => verdict(sqlite, id))).toEqual(["pending", "confirmed", "pending"]);
    const attempts = sqlite
      .prepare(`SELECT status FROM flow_runs WHERE status = 'no_answer'`)
      .all();
    expect(attempts).toEqual([]);
  });

  it("respects the batch limit and a limit of 0", async () => {
    const { db, sqlite, ids } = await seed(["a.gov", "b.gov", "c.gov"]);
    const { fetchImpl, calls } = fakeFetch({});
    expect(
      await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 0, fetchImpl }),
    ).toMatchObject({
      queued: 0,
      checked: 0,
    });
    expect(calls).toHaveLength(0);
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 2, fetchImpl, ...noWait });
    const pending = ids.filter((id) => verdict(sqlite, id) === "pending");
    expect(pending).toHaveLength(1);
  });

  it("does not fetch a page robots.txt disallows (blocked_robots, unreadable)", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": { body: "User-agent: *\nDisallow: /agendas\n" },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
    expect(calls.map((c) => c.url)).toEqual(["https://union.gov/robots.txt"]);
  });

  it("records a bot wall as blocked and never works around it", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/agendas": { status: 403, body: "<title>Access Denied</title>" },
    });
    const { bucket, puts } = mockBucket();
    await verifyEssentialsBatch(db, bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
    expect(calls.filter((c) => c.url === "https://union.gov/agendas")).toHaveLength(1);
    // The refusal itself is kept, to be able to prove it.
    expect(puts).toEqual([expect.stringMatching(/\.wall\.html$/)]);
  });

  it("keeps what a wall served for robots.txt, and says that it was not the page", async () => {
    const { db, ids } = await seed(["union.gov"]);
    const challenge = "<title>Just a moment...</title>";
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": { status: 503, body: challenge },
    });
    const kept = new Map<string, string>();
    const bucket = {
      put: (key: string, body: string) => Promise.resolve(kept.set(key, body)),
      get: (key: string) => Promise.resolve({ text: () => Promise.resolve(kept.get(key)) }),
    } as unknown as R2Bucket;
    await verifyEssentialsBatch(db, bucket, { limit: 5, fetchImpl, ...noWait });
    expect(calls.map((c) => c.url)).toEqual(["https://union.gov/robots.txt"]);
    expect(await readStoredLocation(db, bucket, ids[0]!)).toMatchObject({
      verdict: "unreadable",
      page: null,
      blocked: { served_for: "robots.txt", http_status: 503, page: challenge },
    });
  });

  it("logs no answer as an attempt: pending until the third", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl } = fakeFetch({
      "https://union.gov/agendas": "throw",
    });
    for (const expected of ["pending", "pending", "unreadable"]) {
      const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
        limit: 5,
        fetchImpl,
        ...noWait,
      });
      expect(out.noAnswer).toBe(1);
      expect(verdict(sqlite, ids[0]!)).toBe(expected);
    }
  });

  it("an unreachable robots.txt is no answer, not a rejection", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl } = fakeFetch({ "https://union.gov/robots.txt": "throw" });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("pending");
  });

  it("reports nothing when most of the tick got no answer (our network)", async () => {
    const hosts = Array.from({ length: 12 }, (_, i) => `h${i}.gov`);
    const { db, sqlite, ids } = await seed(hosts);
    const replies: Record<string, Reply> = {};
    for (const h of hosts) replies[`https://${h}/agendas`] = "throw";
    const { fetchImpl } = fakeFetch(replies);
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 12,
      fetchImpl,
      ...noWait,
    });
    expect(out.outage).toBe(true);
    expect(out.checked).toBe(0);
    expect(ids.every((id) => verdict(sqlite, id) === "pending")).toBe(true);
    expect(
      sqlite.prepare(`SELECT COUNT(*) n FROM flow_runs WHERE status = 'no_answer'`).get(),
    ).toEqual({
      n: 0,
    });
  });

  it("writes a refusal down also when the tick got no answer elsewhere: it is not asked again", async () => {
    const hosts = Array.from({ length: 12 }, (_, i) => `h${i}.gov`);
    const { db, sqlite, ids } = await seed(hosts);
    const replies: Record<string, Reply> = {};
    for (const h of hosts) replies[`https://${h}/agendas`] = "throw";
    replies["https://h0.gov/agendas"] = { status: 403 };
    replies["https://h1.gov/agendas"] = { body: "<title>Just a moment...</title>" };
    const { bucket, puts } = mockBucket();
    const tick = async () => {
      const { fetchImpl, calls } = fakeFetch(replies);
      const out = await verifyEssentialsBatch(db, bucket, { limit: 12, fetchImpl, ...noWait });
      return { out, asked: calls.map((c) => new URL(c.url).hostname) };
    };
    const first = await tick();
    expect(first.out).toMatchObject({ outage: true, checked: 0 });
    expect(ids.every((id) => verdict(sqlite, id) === "pending")).toBe(true);
    expect(puts).toEqual([expect.stringMatching(/^site-refusals\/h1\.gov\//)]);
    const { asked } = await tick();
    expect(asked).toContain("h2.gov");
    expect(asked).not.toContain("h0.gov");
    expect(asked).not.toContain("h1.gov");
  });

  it("leaves a budget page that needs a browser pending, logged render_held, and queues it last", async () => {
    const { db, sqlite, ids, more } = await seed(
      ["union.gov", "sharon.gov"],
      [{ govId: 1, category: "budget_finance", path: "/treasurer" }],
    );
    // Make the budget location the only one on its host's turn: judge the meetings one first.
    const { fetchImpl } = fakeFetch({
      "https://union.gov/agendas": { body: AGENDAS },
      "https://union.gov/treasurer": { body: OFFICE },
      "https://sharon.gov/agendas": { body: AGENDAS },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      ...noWait,
    });
    expect(out).toMatchObject({ held: 1, checked: 0 });
    expect(verdict(sqlite, more[0]!)).toBe("pending");
    const held = sqlite
      .prepare(`SELECT COUNT(*) n FROM flow_runs WHERE flow = 'essentials_verify' AND status = ?`)
      .get(RENDER_HELD_STATUS) as { n: number };
    expect(held.n).toBe(1);
    // The cron does not ask for it again (no refetch, no second log row); the script still can.
    const again = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      ...noWait,
    });
    expect(again).toMatchObject({ queued: 0, held: 0 });
    const rows = sqlite
      .prepare(`SELECT COUNT(*) n FROM flow_runs WHERE status = ?`)
      .get(RENDER_HELD_STATUS) as { n: number };
    expect(rows.n).toBe(1);
    expect((await verifyQueue(db)).map((l) => l.location_id)).toContain(more[0]);
    expect(
      (await verifyQueue(db, { skipRenderHeld: true })).map((l) => l.location_id),
    ).not.toContain(more[0]);
  });
});

describe("verifyEssentialsBatch: etiquette and limits", () => {
  it("waits out a Crawl-delay of 10 s and still fetches the page", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const waits: number[] = [];
    const { fetchImpl } = fakeFetch({
      "https://union.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 10\n" },
      "https://union.gov/agendas": { body: AGENDAS },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      clock: () => 0, // stands still: the whole delay is waited, however slow the machine
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(waits[0]).toBe(10_000);
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
  });

  it("refuses a Crawl-delay over 30 s as blocked_robots without fetching the page", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 60\n" },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
    expect(calls).toHaveLength(1);
  });

  it("does not read a document's body and caps a page's", async () => {
    const { db, ids, sqlite } = await seed(["union.gov", "sharon.gov"]);
    let pulled = 0;
    const huge = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1_000_000;
        c.enqueue(new Uint8Array(1_000_000).fill(97));
        if (pulled >= 50_000_000) c.close();
      },
    });
    const pdf = new Response(new Uint8Array(10), {
      headers: { "content-type": "application/pdf" },
    });
    const fetchImpl = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://union.gov/agendas") return Promise.resolve(pdf);
      if (url === "https://sharon.gov/agendas")
        return Promise.resolve(new Response(huge, { headers: { "content-type": "text/html" } }));
      return Promise.resolve(new Response("", { status: 404 }));
    }) as typeof fetch;
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(pulled).toBeLessThan(10_000_000);
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable"); // not_html
  });

  it("asks a vendor that refuses the Worker for nothing, and settles its page as blocked", async () => {
    const { db, sqlite } = await seed(["a.gov"]);
    sqlite.exec(
      `UPDATE essential_locations SET url = 'https://t.portal.civicclerk.com/', host_kind = 'vendor'`,
    );
    const { fetchImpl, calls } = fakeFetch({});
    const s = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      ...noWait,
    });
    expect(calls).toEqual([]);
    expect(s).toMatchObject({ notAsked: 1 });
  });

  it("reads a robots.txt served as application/octet-stream and obeys it", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": {
        body: "User-agent: *\nDisallow: /\n",
        headers: { "content-type": "application/octet-stream" },
      },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(calls.map((c) => c.url)).toEqual(["https://union.gov/robots.txt"]);
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
  });

  it("counts Cloudflare 52x answers as no answer, so an incident trips the outage guard", async () => {
    const hosts = Array.from({ length: 12 }, (_, i) => `h${i}.gov`);
    const { db, sqlite, ids } = await seed(hosts);
    const replies: Record<string, Reply> = {};
    for (const h of hosts)
      replies[`https://${h}/agendas`] = {
        status: 522,
        body: "<title>Cloudflare | Connection timed out</title>",
      };
    const { fetchImpl } = fakeFetch(replies);
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 12,
      fetchImpl,
      ...noWait,
    });
    expect(out.outage).toBe(true);
    expect(ids.every((id) => verdict(sqlite, id) === "pending")).toBe(true);
  });

  it("treats www. and the bare host as one host in a tick", async () => {
    const { db, sqlite, ids, more } = await seed(
      ["union.gov"],
      [{ govId: 1, category: "meetings", path: "/minutes" }],
    );
    sqlite
      .prepare(`UPDATE essential_locations SET url = 'https://www.union.gov/minutes' WHERE id = ?`)
      .all(more[0]);
    const { fetchImpl } = fakeFetch({
      "https://union.gov/agendas": { body: AGENDAS },
      "https://www.union.gov/minutes": { body: AGENDAS },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
    expect(verdict(sqlite, more[0]!)).toBe("pending");
  });

  const to = (location: string): Reply => ({ status: 302, headers: { location } });
  const lastReason = (sqlite: Awaited<ReturnType<typeof seed>>["sqlite"]) =>
    (
      sqlite
        .prepare(
          `SELECT json_extract(detail, '$.reason') reason FROM flow_runs
           WHERE flow = 'essentials_verify' ORDER BY id DESC`,
        )
        .get() as { reason: string }
    ).reason;

  it.each([
    ["another site", "https://other.example/agendas"],
    ["a closed page of its own", "https://union.gov/private/agendas"],
  ])("does not follow a redirect to %s that robots.txt closes", async (_, target) => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": { body: "User-agent: *\nDisallow: /private/\n" },
      "https://union.gov/agendas": to(target),
      "https://other.example/robots.txt": { body: "User-agent: CivicLedger\nDisallow: /\n" },
      [target]: { body: AGENDAS },
    });
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      ...noWait,
    });
    expect(calls.map((c) => c.url)).not.toContain(target);
    expect(out).toMatchObject({ blockedByRobots: 1, unreadable: 1, noAnswer: 0 });
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
    expect(lastReason(sqlite)).toBe("blocked_robots");
  });

  it("follows a redirect its robots.txt allows, after asking it", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/agendas": to("https://www.union.gov/agendas"),
      "https://www.union.gov/agendas": { body: AGENDAS },
    });
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(calls.slice(0, 4).map((c) => c.url)).toEqual([
      "https://union.gov/robots.txt",
      "https://union.gov/agendas",
      "https://www.union.gov/robots.txt",
      "https://www.union.gov/agendas",
    ]);
    expect(verdict(sqlite, ids[0]!)).toBe("confirmed");
  });

  it.each(["pending", "confirmed"])(
    "does not reject a %s location for a sign-in step robots.txt closes: it may lead on",
    async (before) => {
      const { db, sqlite, ids } = await seed(["union.gov"]);
      if (before === "confirmed")
        sqlite.exec(`UPDATE essential_locations SET verdict = 'confirmed', verified_at = NULL`);
      const { fetchImpl, calls } = fakeFetch({
        "https://union.gov/robots.txt": { body: "User-agent: *\nDisallow: /login\n" },
        "https://union.gov/agendas": to("/login?ReturnUrl=/agendas"),
      });
      await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
      expect(calls).toHaveLength(2);
      expect(verdict(sqlite, ids[0]!)).toBe(before === "confirmed" ? "confirmed" : "unreadable");
    },
  );

  it("records the tries of many sites whose robots.txt fails: that is no outage of ours", async () => {
    const hosts = Array.from({ length: 13 }, (_, i) => `h${i}.gov`);
    const { db, sqlite, ids } = await seed(hosts);
    const replies: Record<string, Reply> = { "https://h0.gov/agendas": { body: AGENDAS } };
    for (const h of hosts.slice(1)) replies[`https://${h}/robots.txt`] = { status: 503 };
    const { fetchImpl } = fakeFetch(replies);
    const run = () =>
      verifyEssentialsBatch(db, mockBucket().bucket, { limit: 13, fetchImpl, ...noWait });
    expect(await run()).toMatchObject({ outage: false, robotsUnreachable: 12, confirmed: 1 });
    await run();
    await run();
    expect(ids.slice(1).every((id) => verdict(sqlite, id) === "unreadable")).toBe(true);
  });

  it("says a site's long Crawl-delay, not silence, when it takes the location's whole time", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl } = fakeFetch({
      "https://union.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 20\n" },
    });
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      deadlineMs: 20,
      sleep: () => new Promise((r) => setTimeout(r, 200)),
    });
    expect(out).toMatchObject({ blockedByRobots: 1, noAnswer: 0 });
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
    expect(lastReason(sqlite)).toBe("blocked_robots");
  });

  it("asks for no page while robots.txt answers with a server error, and counts it", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    const { fetchImpl, calls } = fakeFetch({
      "https://union.gov/robots.txt": { status: 503 },
      "https://union.gov/agendas": { body: AGENDAS },
    });
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      ...noWait,
    });
    expect(calls.map((c) => c.url)).toEqual(["https://union.gov/robots.txt"]);
    expect(out).toMatchObject({ robotsUnreachable: 1, noAnswer: 1 });
    expect(verdict(sqlite, ids[0]!)).toBe("pending");
  });

  it("stops a location's page fetch at its deadline and records no answer", async () => {
    const { db, sqlite, ids } = await seed(["union.gov"]);
    let aborted = false;
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/robots.txt")) return Promise.resolve(new Response("", { status: 404 }));
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    }) as typeof fetch;
    const out = await verifyEssentialsBatch(db, mockBucket().bucket, {
      limit: 5,
      fetchImpl,
      deadlineMs: 20,
      ...noWait,
    });
    expect(aborted).toBe(true);
    expect(out.noAnswer).toBe(1);
    expect(verdict(sqlite, ids[0]!)).toBe("pending");
  });
});

describe("polite fetch helpers", () => {
  it("reads a wall by status or challenge page, but not a form's captcha on a real page", () => {
    expect(isWall({ status: 403, body: "" })).toBe(true);
    expect(isWall({ status: 200, body: "<title>Just a moment...</title>" })).toBe(true);
    expect(isWall({ status: 200, body: "<title>One moment, please...</title>" })).toBe(true);
    // A firewall's error page, served with 200 (eplweb.charlestoncounty.gov, 2026-10-27).
    const said = "This page can't be displayed. Contact support for additional information.";
    expect(
      isWall({ status: 200, body: `<title>Error</title>${said}<br/>The incident ID is: N/A.` }),
    ).toBe(true);
    expect(isWall({ status: 200, body: `<title>Help</title><p>${said}</p>` })).toBe(false);
    const crafted = `<script src=//www.google.com/recaptcha/api.js `.repeat(180);
    const started = performance.now();
    expect(isWall({ status: 200, body: crafted })).toBe(true);
    expect(performance.now() - started).toBeLessThan(50);
    // A small log-in page that loads Google's script is no wall; one that shows a captcha is.
    const loads = `<script src="https://www.google.com/recaptcha/api.js?render=explicit" async defer></script>`;
    const home = `<title>Welcome to the City of Union!</title>${loads}<div id="login"></div>`;
    expect(isWall({ status: 200, body: home })).toBe(false);
    expect(isWall({ status: 200, body: `${home}<div class="g-recaptcha"></div>` })).toBe(true);
    expect(
      isWall({ status: 200, body: `<p>${"x".repeat(20_000)}</p><div class="captcha"></div>` }),
    ).toBe(false);
  });

  it("knows AWS WAF's 202 and Imperva's 200 challenge, not the scripts ordinary pages carry", () => {
    const aws = `<!DOCTYPE html><title></title><script>window.awsWafCookieDomainList = []; window.gokuProps = {"key":"x"};</script>`;
    const imperva = "<title>Pardon Our Interruption</title><p>As you were browsing</p>";
    for (const p of [
      { status: 202, body: aws },
      { status: 200, body: imperva },
      { status: 404, body: imperva },
    ])
      expect(isWall(p), p.body).toBe(true);
    expect(isSiteRefusal({ status: 202, contentType: "text/html", body: aws })).toBe(true);
    const page = { status: 202, finalUrl: "", contentType: "text/html", body: aws };
    expect(robotsAnswer(page)).toBe("wall");
    const town = "<title>Town of Union</title><p>Agendas and minutes</p>";
    for (const own of [
      `<script>window.awsWafCookieDomainList = ["union.gov"];</script>`,
      `<script src="https://a.token.awswaf.com/a/challenge.js" defer></script>`,
      `<script>ssConf("cu", "validate.perfdrive.com, ssc");</script>`,
      `<script>a.src='/cdn-cgi/challenge-platform/h/b/scripts/jsd/main.js'</script>`,
      "<p>Pardon our interruption of water service</p>",
    ])
      expect(isWall({ status: 200, body: town + own }), own).toBe(false);
    const large = `${town}<p>${"x".repeat(10_000)}</p>gokuProps`;
    expect(isWall({ status: 200, body: large })).toBe(false);
  });

  it("answers robots.txt: file, wall or none", () => {
    const p = (status: number, body: string) => ({ status, finalUrl: "", contentType: "", body });
    expect(robotsAnswer(p(200, "User-agent: *"))).toBe("file");
    expect(robotsAnswer(p(404, "nope"))).toBe("none");
    expect(robotsAnswer(p(429, ""))).toBe("wall");
  });
});
