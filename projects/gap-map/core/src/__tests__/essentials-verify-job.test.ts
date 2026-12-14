import { describe, expect, it } from "vitest";
import {
  ESSENTIALS_USER_AGENT,
  RENDER_HELD_STATUS,
  isWall,
  parseRobots,
  robotsAnswer,
  verifyEssentialsBatch,
} from "../essentials-verify-job.js";
import { verifyQueue } from "../essentials-verify.js";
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
    expect(calls.every((c) => c.ua === ESSENTIALS_USER_AGENT)).toBe(true);
    const run = sqlite
      .prepare(`SELECT method FROM flow_runs WHERE flow = 'essentials_verify' ORDER BY id DESC`)
      .get() as { method: string };
    expect(run.method).toBe("cron");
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
    await verifyEssentialsBatch(db, mockBucket().bucket, { limit: 5, fetchImpl, ...noWait });
    expect(verdict(sqlite, ids[0]!)).toBe("unreadable");
    expect(calls.filter((c) => c.url === "https://union.gov/agendas")).toHaveLength(1);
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
    // A fresh location now sorts ahead of it.
    sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, method, found_at) VALUES ('2', 101, 'budget_finance', 'https://sharon.gov/b',
           'own_site', 'strong_label', '2026-10-14')`,
      )
      .all();
    const queue = await verifyQueue(db);
    expect(queue.at(-1)?.location_id).toBe(more[0]);
  });
});

describe("polite fetch helpers", () => {
  it("parses our group, else *, with a Crawl-delay of at least 2 s", () => {
    const r = parseRobots(
      "User-agent: *\nDisallow: /private\nCrawl-delay: 5\n\nUser-agent: CivicLedger\nDisallow: /x\n",
    );
    expect(r.rules).toEqual([{ allow: false, path: "/x" }]);
    expect(r.delayMs).toBe(2000);
    expect(parseRobots("User-agent: *\nCrawl-delay: 5\n").delayMs).toBe(5000);
    expect(parseRobots("").delayMs).toBe(2000);
  });

  it("reads a wall by status or challenge page, but not a form's captcha on a real page", () => {
    expect(isWall({ status: 403, body: "" })).toBe(true);
    expect(isWall({ status: 200, body: "<title>Just a moment...</title>" })).toBe(true);
    expect(
      isWall({ status: 200, body: `<p>${"x".repeat(20_000)}</p><div class="captcha"></div>` }),
    ).toBe(false);
  });

  it("answers robots.txt: file, wall or none", () => {
    const p = (status: number, body: string) => ({ status, finalUrl: "", contentType: "", body });
    expect(robotsAnswer(p(200, "User-agent: *"))).toBe("file");
    expect(robotsAnswer(p(404, "nope"))).toBe("none");
    expect(robotsAnswer(p(429, ""))).toBe("wall");
  });
});
