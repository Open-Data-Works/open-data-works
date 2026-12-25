// End-to-end checks of the agenda loaders, the run marker and check-fetch.mjs.
// Run as child processes against a local server or stub children: no network and no admin key. Most
// of the time is the scripts' own polite waiting, so files run side by side: keep each well under
// the length of the longest one instead of adding to it.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RUN_MARKER_FLOW, holdRunMarker } from "../run-marker.js";
import { localEnv, runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS, answersRunMarker, markers, refusals } = scriptRig();

describe("check-fetch.mjs: hand-check fetches obey robots.txt first", { timeout: 30_000 }, () => {
  let site: Server;
  let port = 0;
  const seen: { url: string; cookie: string | undefined }[] = [];

  beforeAll(async () => {
    site = createServer((req, res) => {
      seen.push({ url: req.url ?? "", cookie: req.headers.cookie });
      if (req.url === "/robots.txt") {
        res.setHeader("set-cookie", "s=1; Path=/");
        res.end("User-agent: *\nDisallow: /meetings/\n");
        return;
      }
      if (req.url === "/moved") {
        res.statusCode = 302;
        res.setHeader("location", "/meetings/agenda.pdf");
        res.end();
        return;
      }
      if (req.url === "/walled") {
        res.statusCode = 403;
        res.end("Access denied");
        return;
      }
      if (req.url === "/video.mp4") {
        res.setHeader("content-type", "video/mp4");
        res.end(Buffer.alloc(200_000, 7));
        return;
      }
      if (req.url === "/minutes.docx") {
        res.setHeader(
          "content-type",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        );
        res.end(Buffer.from("PK\u0003\u0004 minutes"));
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end("<html><body>Agenda 1. Call to order</body></html>");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  it("never requests a disallowed URL, directly or through a redirect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-fetch-"));
    const base = `http://127.0.0.1:${port}`;
    const r = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "out"),
        `${base}/agenda`,
        `${base}/meetings/agenda.pdf`,
        `${base}/moved`,
        `${base}/walled`,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const results = JSON.parse(readFileSync(join(dir, "out", "fetch.json"), "utf8")) as {
      url: string;
      outcome: string;
      file?: string;
    }[];
    expect(results.map((x) => x.outcome)).toEqual(["fetched", "robots", "robots", "wall_403"]);
    expect(readFileSync(join(dir, "out", results[0]!.file!), "utf8")).toContain("Call to order");
    // robots.txt first, once; the disallowed path is never requested; no cookie is sent back.
    expect(seen.map((s) => s.url)).toEqual(["/robots.txt", "/agenda", "/moved", "/walled"]);
    expect(seen.every((s) => s.cookie === undefined)).toBe(true);

    // The host refused /walled: a later command does not ask it again, robots.txt included.
    seen.length = 0;
    const again = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "again"),
        `${base}/agenda`,
      ],
      dir,
    );
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).toContain("host_stopped");
    expect(seen).toEqual([]);
  }, 60_000);

  it("stops reading an answer past --max-bytes and saves a Word file as .docx", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-fetch-"));
    const base = `http://127.0.0.1:${port}`;
    const r = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "out"),
        "--max-bytes",
        "100000",
        `${base}/video.mp4`,
        `${base}/minutes.docx`,
      ],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const results = JSON.parse(readFileSync(join(dir, "out", "fetch.json"), "utf8")) as {
      outcome: string;
      file?: string;
    }[];
    expect(results.map((x) => x.outcome)).toEqual(["too_large", "fetched"]);
    expect(results[1]!.file).toMatch(/\.docx$/);
    // The content type is kept, so an archive can store the file under the right extension.
    expect((results[1] as { contentType?: string }).contentType).toMatch(/wordprocessingml/);
  }, 60_000);
});

describe("check-fetch.mjs --min-delay-ms", { timeout: 30_000 }, () => {
  it("spaces requests to one host by at least the asked delay", async () => {
    const times: number[] = [];
    const site = createServer((req, res) => {
      if (req.url !== "/robots.txt") times.push(Date.now());
      res.setHeader("content-type", "application/json");
      res.end(req.url === "/robots.txt" ? "" : "{}");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const dir = mkdtempSync(join(tmpdir(), "check-fetch-"));
    const r = await runNode(
      [
        join(SCRIPTS, "check-fetch.mjs"),
        "--stops",
        join(dir, "stops"),
        "--out",
        join(dir, "out"),
        "--min-delay-ms",
        "3500",
        `${base}/a`,
        `${base}/b`,
      ],
      dir,
    );
    site.closeAllConnections();
    site.close();
    expect(r.code, r.stderr).toBe(0);
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(3400);
  }, 60_000);
});

describe(
  "agenda-items-load.mjs: a PDF's redirect is asked for only by its own robots.txt",
  { timeout: 30_000 },
  () => {
    it("asks neither another site nor a closed page of its own, and follows an allowed one", async () => {
      const seen: string[] = [];
      const posted: { meeting_id: number; failure?: string }[] = [];
      const site = createServer((req, res) => {
        seen.push(`${req.headers.host!.split(":")[0]}${req.url}`);
        if (req.url === "/robots.txt")
          return void res.end("User-agent: *\nDisallow: /AgendaCenter/closed\n");
        const to = {
          "/AgendaCenter/1": `http://127.0.0.2:${sitePort}/AgendaCenter/file`,
          "/AgendaCenter/2": "/AgendaCenter/closed",
          "/AgendaCenter/3": "/AgendaCenter/gone",
        }[req.url!];
        res.writeHead(to ? 302 : 404, to ? { location: to } : {});
        res.end();
      });
      await new Promise<void>((r) => site.listen(0, "0.0.0.0", r));
      const sitePort = (site.address() as AddressInfo).port;
      const api = createServer((req, res) => {
        if (answersRunMarker(req, res)) return;
        let body = "";
        req.on("data", (d: Buffer) => (body += d.toString()));
        req.on("end", () => {
          res.setHeader("content-type", "application/json");
          if (req.method === "POST") posted.push(JSON.parse(body) as (typeof posted)[number]);
          const items = [1, 2, 3].map((id) => ({
            meetingId: id,
            governmentId: "1",
            platform: "agendacenter",
            tenant: `https://127.0.0.1:${sitePort}`,
            vendorEventId: String(id),
            meetingDate: "2026-12-01",
            agendaUrl: `http://127.0.0.1:${sitePort}/AgendaCenter/${id}`,
            itemsLoadedAt: null,
          }));
          res.end(JSON.stringify(req.method === "POST" ? {} : { items, next_after_id: null }));
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      try {
        const r = await runNode(
          [
            join(SCRIPTS, "agenda-items-load.mjs"),
            ...["--api", `http://127.0.0.1:${(api.address() as AddressInfo).port}`],
            ...["--platform", "agendacenter"],
          ],
          TREE,
          { ADMIN_SECRET: "test" },
        );
        expect(r.stdout, r.stderr).toContain('"redirected_off_tenant":1');
        expect(r.stdout).toContain('"robots":1');
        expect(r.stdout).toContain('"http_404":1');
        expect(seen).toEqual(
          ["robots.txt", ...["1", "2", "3", "gone"].map((p) => `AgendaCenter/${p}`)].map(
            (p) => `127.0.0.1/${p}`,
          ),
        );
      } finally {
        for (const s of [site, api]) {
          s.closeAllConnections();
          s.close();
        }
      }
    }, 60_000);
  },
);

describe("agenda-items-load.mjs: AgendaCenter sites on one server", () => {
  it("asks the server one request every 2 seconds, however many of its sites it reads", async () => {
    const asked: number[] = [];
    const sites = await Promise.all(
      [1, 2, 3].map(async () => {
        const site = createServer((_, res) => {
          asked.push(Date.now());
          res.writeHead(404).end();
        });
        await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
        return site;
      }),
    );
    const api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      req.resume();
      const items = sites.map((site, i) => {
        const tenant = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
        return {
          ...{ meetingId: i + 1, governmentId: String(i), platform: "agendacenter", tenant },
          ...{ vendorEventId: "1", meetingDate: "2026-12-01", itemsLoadedAt: null },
          agendaUrl: `${tenant}/AgendaCenter/1`,
        };
      });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.method === "POST" ? {} : { items, next_after_id: null }));
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    try {
      const r = await runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", `http://127.0.0.1:${(api.address() as AddressInfo).port}`],
          ...["--platform", "agendacenter", "--hosts", "3"],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
      );
      // robots.txt and one agenda of each.
      expect(asked, r.stderr).toHaveLength(6);
      const gaps = asked.slice(1).map((t, i) => t - asked[i]!);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1800);
    } finally {
      for (const s of [...sites, api]) {
        s.closeAllConnections();
        s.close();
      }
    }
  }, 60_000);
});

describe("agenda-items-load.mjs: an AgendaCenter site that refuses us", () => {
  it.each([
    [403, "Forbidden", 200, 1],
    [200, "<html><title>Just a moment...</title>challenge-platform</html>", 200, 1],
    [404, "<html>Not found</html>", 404, 3],
    // The page refuses: its second meeting is not asked for (piercecountywa.gov, 2026-12-24).
    [404, "<html>Not found</html>", 403, 2],
    [404, "<html>Not found</html>", 429, 2],
  ])(
    "robots.txt answers %i: %s; an agenda answers %i",
    async (status, answer, page, requests) => {
      const seen: string[] = [];
      const posted: { failure?: string }[] = [];
      const site = createServer((req, res) => {
        seen.push(req.url!);
        res.writeHead(req.url === "/robots.txt" ? status : page, { "content-type": "text/html" });
        res.end(req.url === "/robots.txt" ? answer : "");
      });
      await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
      const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
      const api = createServer((req, res) => {
        if (answersRunMarker(req, res)) return;
        let body = "";
        req.on("data", (d: Buffer) => (body += d.toString()));
        req.on("end", () => {
          res.setHeader("content-type", "application/json");
          if (req.method === "POST") posted.push(JSON.parse(body) as (typeof posted)[number]);
          const items = [1, 2].map((id) => ({
            meetingId: id,
            governmentId: "1",
            platform: "agendacenter",
            tenant: origin,
            vendorEventId: String(id),
            meetingDate: "2026-12-01",
            agendaUrl: `${origin}/AgendaCenter/${id}`,
            itemsLoadedAt: null,
          }));
          res.end(JSON.stringify(req.method === "POST" ? {} : { items, next_after_id: null }));
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      try {
        const r = await runNode(
          [
            join(SCRIPTS, "agenda-items-load.mjs"),
            ...["--api", `http://127.0.0.1:${(api.address() as AddressInfo).port}`],
            ...["--platform", "agendacenter"],
          ],
          TREE,
          { ADMIN_SECRET: "test" },
        );
        // Its robots.txt is asked for once, and none of its agendas when it was refused.
        expect(seen, r.stderr).toHaveLength(requests);
        // Written down for the site at once; its meetings stay due, with no failure of their own.
        expect(posted.map((p) => p.failure)).toEqual(page === 404 ? ["http_404", "http_404"] : []);
        expect(refusals.sent).toEqual(
          page === 404
            ? []
            : [
                {
                  ...{ platform: "agendacenter", client: origin },
                  ...{
                    reason: requests === 1 ? `robots_wall_${status}` : `wall_${page}`,
                    script: "agenda-items-load.mjs",
                  },
                },
              ],
        );
        if (page !== 404) expect(r.stdout).toContain('"left":2');
        // One site's answer: the platform is not stopped for the others.
        expect(r.stdout).not.toContain("PROBLEM");
        expect(r.code, r.stderr).toBe(0);
      } finally {
        for (const s of [site, api]) {
          s.closeAllConnections();
          s.close();
        }
      }
    },
    60_000,
  );
});

describe("agenda-items-load.mjs: an AgendaCenter site that refused another reader of ours", () => {
  /** Runs the loader on `tenants` (one meeting each) against one server, and says what was asked. */
  const run = async (
    tenants: (port: number) => string[],
    closed: string[] | null,
    robots: (host: string, port: number) => string | null = () => null,
  ) => {
    const log: string[] = [];
    const posted: { meeting_id: number }[] = [];
    let asked: unknown;
    const site = createServer((req, res) => {
      const host = req.headers.host!.split(":")[0]!;
      log.push(`${host}${req.url}`);
      const to = req.url === "/robots.txt" ? robots(host, sitePort) : null;
      const other = req.url!.startsWith("/refuses/") ? 403 : 404;
      res.writeHead(to ? 302 : other, to ? { location: to } : {}).end();
    });
    await new Promise<void>((r) => site.listen(0, "0.0.0.0", r));
    const sitePort = (site.address() as AddressInfo).port;
    const api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/admin/sites/refusing") {
          log.push("look-up");
          asked = JSON.parse(body);
          if (closed === null) res.statusCode = 500;
          return void res.end(JSON.stringify(closed === null ? { error: "x" } : { sites: closed }));
        }
        if (req.method === "POST") posted.push(JSON.parse(body) as (typeof posted)[number]);
        const items = tenants(sitePort).map((tenant, i) => ({
          ...{ meetingId: i + 1, governmentId: `g${i + 1}`, platform: "agendacenter", tenant },
          ...{ vendorEventId: "1", meetingDate: "2026-12-01", itemsLoadedAt: null },
          agendaUrl: `${tenant}/AgendaCenter/${i + 1}`,
        }));
        res.end(JSON.stringify(req.method === "POST" ? {} : { items, next_after_id: null }));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    try {
      const r = await runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", `http://127.0.0.1:${(api.address() as AddressInfo).port}`],
          ...["--platform", "agendacenter"],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
      );
      return { r, log, posted, asked };
    } finally {
      for (const s of [site, api]) {
        s.closeAllConnections();
        s.close();
      }
    }
  };

  it("looks the sites up before its first request and asks no closed one", async () => {
    const { r, log, posted, asked } = await run(
      (port) => [
        `http://127.0.0.2:${port}`,
        `http://127.0.0.1:${port}`,
        "https://www.closed.example",
      ],
      ["127.0.0.2", "closed.example"],
    );
    expect(r.stdout, r.stderr).toContain("2 left out, still due: 2 AgendaCenter sites refused");
    expect(asked).toEqual({ government_ids: ["g1", "g2", "g3"] });
    expect(log).toEqual(["look-up", "127.0.0.1/robots.txt", "127.0.0.1/AgendaCenter/2"]);
    // Nothing is recorded against the meetings left out.
    expect(posted.map((p) => p.meeting_id)).toEqual([2]);
    expect(r.code, r.stderr).toBe(0);
  }, 60_000);

  it("follows no robots.txt to a closed site", async () => {
    const { log, posted } = await run(
      (port) => [`http://127.0.0.1:${port}`, "https://closed.example"],
      ["127.0.0.2", "closed.example"],
      (host, port) => (host === "127.0.0.1" ? `http://127.0.0.2:${port}/robots.txt` : null),
    );
    expect(log).toEqual(["look-up", "127.0.0.1/robots.txt"]);
    expect(posted).toEqual([]);
  }, 60_000);

  it("asks a vendor that refused one town's robots.txt for no other town's", async () => {
    const { r, log, posted } = await run(
      (port) => [`http://127.0.0.3:${port}`, `http://127.0.0.4:${port}`, "https://closed.example"],
      ["closed.example"],
      (host, port) => `http://127.0.0.2:${port}/refuses/${host}/robots.txt`,
    );
    expect(
      log.filter((l) => l.startsWith("127.0.0.2")),
      r.stderr,
    ).toHaveLength(1);
    // The vendor's refusal is written down, and nothing against a town or its meetings.
    expect(posted).toMatchObject([{ url: expect.stringContaining("//127.0.0.2:") as string }]);
    expect(refusals.sent).toEqual([]);
  }, 60_000);

  it("asks no site when the look-up fails", async () => {
    const { r, log } = await run(
      (port) => [`http://127.0.0.1:${port}`, "https://open.example"],
      null,
    );
    expect(r.code).not.toBe(0);
    expect(new Set(log)).toEqual(new Set(["look-up"]));
  }, 60_000);
});

describe("agenda-items-load.mjs: a run told to stop", () => {
  it("reads no further meeting, says its totals and gives the marker back", async () => {
    let kill = (_: NodeJS.Signals) => {};
    const seen: string[] = [];
    const site = createServer((req, res) => {
      seen.push(req.url!);
      if (seen.length === 2) kill("SIGTERM");
      setTimeout(() => {
        res.statusCode = 404;
        res.end();
      }, 300);
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const tenant = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    let ended = 0;
    const api = createServer((req, res) => {
      if (req.url === "/admin/run-marker/end") ended++;
      if (answersRunMarker(req, res)) return;
      req.resume();
      const items = [1, 2, 3].map((id) => ({
        ...{ meetingId: id, governmentId: "1", platform: "agendacenter", tenant },
        ...{ vendorEventId: String(id), meetingDate: "2026-12-01", itemsLoadedAt: null },
        agendaUrl: `${tenant}/AgendaCenter/${id}`,
      }));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.method === "POST" ? {} : { items, next_after_id: null }));
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    try {
      const r = await runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", `http://127.0.0.1:${(api.address() as AddressInfo).port}`],
          ...["--platform", "agendacenter"],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
        (k) => (kill = k),
      );
      expect(seen).toEqual(["/robots.txt", "/AgendaCenter/1"]);
      expect(r.stdout, r.stderr).toMatch(/^done \{.*"meetings":1,.*"left":2,/m);
      expect(r.code).toBe(130);
      expect(ended).toBe(1);
    } finally {
      for (const s of [site, api]) {
        s.closeAllConnections();
        s.close();
      }
    }
  }, 60_000);
});

describe("agenda-items-load.mjs resume options (matcher-v2)", { timeout: 30_000 }, () => {
  let api: Server;
  let port = 0;
  const asked: string[] = [];

  beforeAll(async () => {
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      asked.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      const afterId = Number(new URL(req.url ?? "/", "http://x").searchParams.get("after_id"));
      // One page past --after-id: two meetings already re-read, one read before the cut.
      const items =
        afterId === 500
          ? [
              {
                meetingId: 501,
                platform: "legistar",
                tenant: "t",
                vendorEventId: "1",
                itemsLoadedAt: "2026-12-02T16:00:00.000Z",
              },
              {
                meetingId: 502,
                platform: "legistar",
                tenant: "t",
                vendorEventId: "2",
                itemsLoadedAt: "2026-12-02T15:45:00.000Z",
              },
              {
                meetingId: 503,
                platform: "legistar",
                tenant: "t",
                vendorEventId: "3",
                itemsLoadedAt: "2026-12-02T09:00:00.000Z",
              },
            ]
          : [];
      res.end(JSON.stringify({ items, next_after_id: null }));
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });

  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });

  it("starts past --after-id and skips meetings read since --not-read-since; --max-minutes stops before any fetch", async () => {
    const r = await runNode(
      [
        join(SCRIPTS, "agenda-items-load.mjs"),
        ...["--api", `http://127.0.0.1:${port}`, "--platform", "legistar"],
        ...["--after-id", "500", "--not-read-since", "2026-12-02T15:45:00Z"],
        // Any time is up at once: nothing is fetched from webapi.legistar.com in a test.
        ...["--max-minutes", "0.0001"],
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(r.stderr).not.toMatch(/Error/);
    expect(asked[0]).toMatch(/after_id=500/);
    // 501 and 502 were read at or after the cut; only 503 is left, and it is not started.
    expect(r.stdout).toMatch(/^meetings 1 on 1 hosts/m);
    expect(r.stdout).toMatch(/stopped after .* with 1 meetings left/);
    expect(r.stdout).toMatch(/"meetings":0/);
  }, 60_000);

  it("refuses a bad --not-read-since", async () => {
    const r = await runNode(
      [
        join(SCRIPTS, "agenda-items-load.mjs"),
        "--api",
        "http://127.0.0.1:9",
        "--not-read-since",
        "yesterday",
      ],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--not-read-since/);
  });
});

describe(
  "agenda-reread.mjs, with agenda-items-load.mjs and agenda-name-screen.mjs under it",
  { timeout: 30_000 },
  () => {
    let api: Server;
    let port = 0;
    let busy = false;
    /** Clients per meeting id order; what the stand-in Legistar answers each. */
    let clients: string[] = [];
    let refusing: string[] = [];
    /** Meeting dates, in the clients' order; all the same day unless a test says otherwise. */
    let dates: string[] = [];
    /** Meetings whose agenda the api could not read (parse_failed). */
    let unreadable: number[] = [];
    /** Meetings no run has asked about (--catch-up), with their government's people. */
    let older: { client: string; date: string; population?: number }[] = [];
    let olderOn = "civicclerk";
    let overloaded: number[] = [];
    const asked: string[] = [];
    const posted: { failure?: string; meeting_id?: number }[] = [];
    const log = join(TREE, "legistar.log");
    /** Loaded first in every child: Legistar is a stand-in, and its 2 s politeness passes at once. */
    const preload = join(TREE, "fake-legistar.mjs");

    beforeAll(async () => {
      writeFileSync(
        preload,
        `import { appendFileSync, existsSync } from "node:fs";
       import { promises as dns } from "node:dns";
       // Every city on an address of its own: a vendor's pace must not depend on that.
       dns.lookup = async (host) => [{ address: "10.0." + (host.charCodeAt(0) + host.length) + ".1" }];
       const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => {
         if (process.env.FAKE_DOWN && ms > 1000 && ms <= 2000) appendFileSync(process.env.FAKE_LOG, "wait " + ms + "\\n");
         // --catch-up books its turns ahead on one server; the stand-in passes those at once too.
         const passed = process.env.FAKE_BOOKED ? 25_000 : 2000;
         if (ms > 2000 && ms <= passed) appendFileSync(process.env.FAKE_LOG, "booked " + ms + "\\n");
         return timer(fn, ms <= passed ? 0 : ms, ...a);
       };
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         appendFileSync(process.env.FAKE_LOG, u.href + "\\n");
         if (process.env.FAKE_DOWN) throw new Error("no answer");
         if (u.pathname === "/robots.txt")
           return process.env.FAKE_REFUSING === "robots"
             ? new Response("slow down", { status: 429 })
             : new Response("", { status: 404 });
         while (process.env.FAKE_GATE && !existsSync(process.env.FAKE_GATE)) await new Promise((r) => timer(r, 20));
         if (process.env.FAKE_BROKEN && u.hostname.startsWith(process.env.FAKE_BROKEN + "."))
         {
           if (u.pathname.includes("/Events")) return new Response("oops", { status: 500 });
           if (process.env.FAKE_SILENT) throw new Error("no answer");
         }
         const listed = /startDateTime ge/.test(u.searchParams.get("$filter") ?? "");
         if (listed && !process.env.FAKE_REFUSING.split(",").includes(u.hostname.split(".")[0]))
         {
           const [from, to] = u.searchParams.get("$filter").match(/\\d{4}-\\d\\d-\\d\\d/g);
           const all = JSON.parse(process.env.FAKE_EVENTS || "[]");
           return Response.json({ value: all.filter((e) => e.startDateTime >= from && (!to || e.startDateTime < to)) });
         }
         const client = u.hostname === "webapi.legistar.com" ? u.pathname.split("/")[2] : u.hostname.split(".")[0];
         return process.env.FAKE_REFUSING.split(",").includes(client)
           ? new Response("Access Denied", { status: 403 })
           : Response.json([]);
       };`,
      );
      api = createServer((req, res) => {
        if (answersRunMarker(req, res)) return;
        const url = new URL(req.url ?? "/", "http://x");
        asked.push(`${req.method} ${url.pathname}${url.search}`);
        let body = "";
        req.on("data", (d: Buffer) => (body += d.toString()));
        req.on("end", () => {
          res.setHeader("content-type", "application/json");
          const answer = (): unknown => {
            if (url.pathname.endsWith("/busy"))
              return {
                busy,
                last: busy ? { method: "reshape", ranAt: "2026-12-22T19:17:00.000Z" } : null,
                minutes: 5,
              };
            if (url.searchParams.get("never_asked") === "1")
              return {
                items: (url.searchParams.get("platform") === olderOn ? older : []).map(
                  ({ client, date, population }, i) => ({
                    meetingId: 100 + i + 1,
                    governmentId: client,
                    platform: olderOn,
                    tenant: client,
                    vendorEventId: String(i + 1),
                    meetingDate: date,
                    itemsLoadedAt: null,
                    population,
                  }),
                ),
                next_after_id: null,
              };
            if (url.pathname.endsWith("/meetings"))
              return {
                items: clients.map((client, i) => ({
                  meetingId: i + 1,
                  governmentId: client,
                  platform: client.includes(":") ? client.split(":")[0] : "legistar",
                  tenant: client.split(":").at(-1),
                  vendorEventId: String(i + 1),
                  meetingDate: dates[i] ?? "2099-01-01",
                  itemsLoadedAt: null,
                })),
                next_after_id: null,
              };
            if (url.pathname.endsWith("/rollcalls"))
              return {
                items: clients.map((tenant, i) => ({
                  meetingId: i + 1,
                  tenant,
                  vendorItemId: String(i + 1),
                })),
                next_after_id: null,
              };
            if (url.pathname.endsWith("/responses")) {
              const post = JSON.parse(body) as (typeof posted)[number];
              if (overloaded.includes(post.meeting_id!)) {
                res.statusCode = 503;
                return { error: "busy", error_kind: "db_overloaded" };
              }
              posted.push(post);
              if (unreadable.includes(post.meeting_id!)) return { outcome: "parse_failed" };
              return { outcome: "loaded", items: 2, inserted: 1 };
            }
            return req.method === "POST"
              ? { screened: 1, flagged: 0, skipped: 0, nextAfterId: null }
              : { pending: 0 };
          };
          res.end(JSON.stringify(answer()));
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      port = (api.address() as AddressInfo).port;
    });

    beforeEach(() => {
      busy = false;
      dates = [];
      unreadable = [];
      older = [];
      olderOn = "civicclerk";
      overloaded = [];
      asked.length = 0;
      posted.length = 0;
      writeFileSync(log, "");
    });

    afterAll(() => {
      api.closeAllConnections();
      api.close();
    });

    const childEnv = () => ({
      ADMIN_SECRET: "test",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
      FAKE_LOG: log,
      FAKE_REFUSING: refusing.join(","),
    });
    const reread = (...more: string[]) =>
      runNode([join(SCRIPTS, "agenda-reread.mjs"), ...more], TREE, childEnv());
    const legistarAsked = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes("/v1/"));
    const lastLine = (out: string) => out.trimEnd().split("\n").at(-1);

    it("reads what is due, screens the names and ends on one line", async () => {
      clients = ["a", "a", "b"];
      refusing = [];
      const r = await reread();
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(lastLine(r.stdout)).toMatch(
        /^Re-read \d{4}-\d\d-\d\d: 3 due, 3 read, 0 left \| 6 items, 3 new \| 0 roll calls \| failed: none \| screen: 1 titles, 0 pending \| 0 min$/,
      );
      const list = asked.find((a) => a.includes("/meetings?"))!;
      expect(list).toMatch(/pending=1/);
      expect(list).toMatch(/backoff=1/);
      expect(list).toMatch(/span=50000/);
      expect(legistarAsked()).toHaveLength(3);
    }, 60_000);

    it("stops asking Legistar after three clients in a row refuse, and still screens", async () => {
      clients = ["a", "b", "b", "c", "d", "e", "f", "g", "h"];
      refusing = clients;
      const r = await reread();
      expect(r.code).toBe(1);
      expect(legistarAsked()).toHaveLength(3);
      // No meeting is blamed: one record, for the platform.
      expect(posted).toEqual([]);
      expect(asked.filter((a) => a === "POST /admin/meetings/platform-refusal")).toHaveLength(1);
      expect(r.stdout).toMatch(
        /^PROBLEM legistar refused us \(a wall_403, b wall_403, c wall_403\)/m,
      );
      expect(lastLine(r.stdout)).toMatch(
        /^PROBLEM \(legistar refused us; stopped asking\) .*: 9 due, 0 read, 9 left/,
      );
      expect(asked).toContain("POST /admin/agenda-items/name-screen");
    }, 60_000);

    it("goes on past one city that refuses", async () => {
      clients = [...Array<string>(8).fill("shut"), "b", "c"];
      refusing = ["shut"];
      const r = await reread();
      // Asked once: its other meetings wait, for 30 days (core client-refusals.ts).
      expect(legistarAsked()).toHaveLength(3);
      expect(lastLine(r.stdout)).toMatch(/10 due, 2 read, 7 left/);
      expect(r.stdout).not.toMatch(/PROBLEM legistar/);
      expect(refusals.sent.map((s) => s["client"])).toEqual(["shut"]);
      expect(posted.filter((p) => p.failure)).toHaveLength(1);
    }, 60_000);

    it("agenda-rollcalls.mjs: a refusing platform stops it with every item still pending", async () => {
      const pass = () => runNode([join(SCRIPTS, "agenda-rollcalls.mjs")], TREE, childEnv());
      clients = ["a", "a", "b", "c", "d"];
      refusing = clients;
      const r = await pass();
      expect(r.code).toBe(1);
      expect(legistarAsked()).toHaveLength(3);
      expect(posted).toEqual([]);
      expect(r.stdout).toMatch(/^PROBLEM legistar refused us/m);
      expect(asked.filter((a) => a === "POST /admin/meetings/platform-refusal")).toHaveLength(1);
      // One client's own refusal is recorded once another answers, and the pass goes on.
      clients = ["a", "b", "a"];
      refusing = ["a"];
      const one = await pass();
      expect(one.code).toBe(0);
      expect(posted.filter((p) => p.failure).map((p) => p.meeting_id)).toEqual([1]);
    }, 60_000);

    it("counts a refused robots.txt: no meeting is asked for and nothing is recorded", async () => {
      clients = ["a", "b", "c", "d", "e", "f", "g"];
      refusing = ["robots"];
      const r = await reread();
      expect(r.code).toBe(1);
      expect(legistarAsked()).toHaveLength(0);
      expect(posted).toHaveLength(0);
      expect(lastLine(r.stdout)).toMatch(/legistar refused us.*7 due, 0 read, \d left/);
    }, 60_000);

    it("asks one city's refused robots.txt once, and leaves its other meetings", async () => {
      clients = Array<string>(6).fill("a");
      refusing = ["robots"];
      const r = await reread();
      expect(readFileSync(log, "utf8").trimEnd().split("\n")).toHaveLength(1);
      expect(lastLine(r.stdout)).toMatch(/6 due, 0 read, 5 left/);
    }, 60_000);

    it("records a refused CivicClerk listing as its meetings' failure, never as no agenda", async () => {
      clients = ["civicclerk:shut", "civicclerk:shut", "civicclerk:fine", "a"];
      refusing = ["shut"];
      const r = await reread();
      expect(posted.filter((p) => p.failure).map((p) => [p.meeting_id, p.failure])).toEqual([
        [1, "wall_403"],
        [2, "wall_403"],
      ]);
      expect(lastLine(r.stdout)).toMatch(/4 due, 1 read, 0 left .* failed: wall_403 2/);
    }, 60_000);

    const fetched = () => readFileSync(log, "utf8").trimEnd().split("\n");
    const events = (n: number) =>
      JSON.stringify(
        Array.from({ length: n }, (_, i) => ({
          id: i + 1,
          agendaId: 100 + i + 1,
          startDateTime: `${dates[i]}T18:00:00Z`,
        })),
      );

    it("asks a CivicClerk city for its listing right before its own meetings, only for their dates", async () => {
      clients = ["civicclerk:x", "civicclerk:x", "civicclerk:y"];
      dates = ["2026-12-01", "2026-12-03", "2026-12-02"];
      refusing = [];
      const r = await runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, {
        ...childEnv(),
        FAKE_EVENTS: events(3),
      });
      expect(lastLine(r.stdout)).toMatch(/3 due, 3 read, 0 left/);
      const listings = fetched().filter((l) => l.includes("/v1/Events"));
      expect(listings).toHaveLength(2);
      const x = new URL(listings.find((l) => l.includes("//x."))!).searchParams.get("$filter");
      expect(x).toBe(
        "startDateTime ge 2026-11-30T00:00:00Z and startDateTime lt 2026-12-05T00:00:00Z",
      );
      for (const id of [101, 102])
        expect(fetched()).toContain(`https://x.api.civicclerk.com/v1/Meetings/${id}`);
    }, 60_000);

    it("finds a CivicClerk meeting its city moved since, with one listing of the whole window", async () => {
      const day = (ago: number) =>
        new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
      clients = ["civicclerk:x", "civicclerk:x"];
      dates = [day(20), day(30)];
      const moved = events(2);
      // The index still has the old dates; a third meeting is on the portal no more.
      clients.push("civicclerk:x");
      dates = [day(33), day(33), day(33)];
      refusing = [];
      const r = await runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, {
        ...childEnv(),
        FAKE_EVENTS: moved,
      });
      expect(lastLine(r.stdout)).toMatch(/3 due, 2 read, 0 left .*no agenda 1/);
      // Recorded, so the next runs widen the gap; the report counts no failure.
      expect(posted.filter((p) => p.failure).map((p) => [p.meeting_id, p.failure])).toEqual([
        [3, "not_listed"],
      ]);
      expect(fetched().filter((l) => l.includes("/v1/Events"))).toHaveLength(2);
    }, 60_000);

    it("records a meeting with no agenda only once it has settled", async () => {
      const day = (ago: number) =>
        new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
      clients = ["civicclerk:x", "civicclerk:x"];
      dates = [day(20), day(5)];
      refusing = [];
      const r = await runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, {
        ...childEnv(),
        FAKE_EVENTS: events(2).replaceAll(/"agendaId":\d+/g, '"agendaId":0'),
      });
      expect(lastLine(r.stdout)).toMatch(/2 due, 0 read, 0 left .*no agenda 2/);
      // An agenda not out yet for a recent meeting says nothing.
      expect(posted.map((p) => [p.meeting_id, p.failure])).toEqual([[1, "no_agenda"]]);
    }, 60_000);

    describe("--catch-up", () => {
      let broken = "";
      const catchUp = (...more: string[]) =>
        runNode(
          [
            join(SCRIPTS, "agenda-items-load.mjs"),
            ...["--catch-up", "--platform", "civicclerk", "--hosts", "1", ...more],
          ],
          TREE,
          { ...childEnv(), FAKE_EVENTS: olderEvents(), FAKE_BROKEN: broken, FAKE_BOOKED: "1" },
        );
      const olderEvents = () =>
        JSON.stringify(
          older.map((o, i) => ({ id: i + 1, agendaId: i + 1, startDateTime: `${o.date}T18:00Z` })),
        );
      const four = () => [
        { client: "small", date: "2026-03-01", population: 900 },
        { client: "big", date: "2026-02-01", population: 90_000 },
        { client: "big", date: "2026-05-01", population: 90_000 },
        { client: "mid", date: "2026-04-01", population: 5_000 },
      ];
      const order = () => posted.map((p) => p.meeting_id);

      beforeEach(() => {
        older = four();
        refusing = [];
        broken = "";
      });

      it("holds a city's broken listing against none of its meetings, and goes on", async () => {
        broken = "big";
        const r = await catchUp();
        expect(r.code).toBe(0);
        expect(posted.map((p) => [p.meeting_id, p.failure])).toEqual([
          [104, undefined],
          [101, undefined],
        ]);
        // Asked once for the city, not once a meeting.
        expect(fetched().filter((l) => l.includes("//big.") && l.includes("/v1/"))).toHaveLength(1);
        expect(r.stdout).toMatch(/"meetings":2,"meetingsFailed":0,"left":2/);
      }, 60_000);

      it("waits twice at most for an eScribe city that does not answer", async () => {
        olderOn = "escribe";
        older = Array.from({ length: 5 }, () => ({
          client: "big",
          date: "2026-02-01",
          population: 9,
        }));
        const r = await runNode(
          [join(SCRIPTS, "agenda-items-load.mjs"), "--catch-up", "--platform", "escribe"],
          TREE,
          { ...childEnv(), FAKE_BROKEN: "big", FAKE_SILENT: "1", FAKE_BOOKED: "1" },
        );
        // robots.txt, then two of its five meetings.
        expect(fetched().filter((l) => l.startsWith("https:"))).toHaveLength(3);
        expect(r.stdout).toMatch(/"left":3/);
        expect(posted).toEqual([]);
      }, 60_000);

      it("sends nothing after a refusal, not even a robots.txt another slot waits to ask", async () => {
        refusing = ["robots"];
        const r = await catchUp("--hosts", "3");
        expect(r.code).toBe(1);
        expect(posted).toEqual([]);
        expect(fetched().filter((l) => l.startsWith("https:"))).toHaveLength(1);
        // The one that got the 429; the others were not asked.
        expect(r.stdout).toMatch(/"left":\d.*"noAnswer":1/);
      }, 60_000);

      it("reads the biggest governments first, and only what was never asked", async () => {
        const r = await catchUp();
        expect(r.stderr).toBe("");
        expect(r.code).toBe(0);
        expect(order()).toEqual([103, 102, 104, 101]);
        const list = asked.filter((a) => a.includes("/meetings?"));
        expect(list).toHaveLength(1);
        expect(list[0]).toMatch(/since=2026-01-01.*span=50000/);
        // Three cities, one server: each request is booked 2 s after the one before, whoever's.
        const booked = fetched().filter((l) => l.startsWith("booked "));
        expect(booked.length).toBeGreaterThan(5);
        posted.length = 0;
        await catchUp("--limit", "1");
        expect(order()).toEqual([103]);
      }, 60_000);

      it("ends at the first refusal and blames no meeting", async () => {
        refusing = ["mid"];
        const r = await catchUp();
        expect(r.code).toBe(1);
        expect(order()).toEqual([103, 102]);
        expect(fetched().some((l) => l.includes("//small."))).toBe(false);
        expect(r.stdout).toMatch(/^PROBLEM civicclerk refused us \(mid wall_403\)/m);
        expect(r.stdout).toMatch(/"left":2/);
      }, 60_000);

      it("ends the first time the database is busy", async () => {
        overloaded = [102];
        const r = await catchUp();
        expect(r.code).toBe(1);
        expect(order()).toEqual([103]);
        expect(r.stdout).toMatch(/stopped because the database is busy with 2 meetings left/);
        expect(r.stdout).toMatch(/"meetings":1,"meetingsFailed":0,"left":3,.*"databaseBusy":true/);
      }, 60_000);

      it("does not run against an api that ignores never_asked", async () => {
        older = four().map(({ client, date }) => ({ client, date }));
        const r = await catchUp();
        expect(r.code).toBe(1);
        expect(r.stderr).toMatch(/deploy it first/);
        expect(fetched().filter((l) => l.startsWith("https:"))).toEqual([]);
      }, 60_000);

      it("follows the daily read, but asks no platform that refused us in it", async () => {
        clients = ["civicclerk:now"];
        dates = ["2026-12-01"];
        const env = () => ({ ...childEnv(), FAKE_EVENTS: olderEvents(), FAKE_BOOKED: "1" });
        const daily = () => runNode([join(SCRIPTS, "agenda-reread.mjs")], TREE, env());
        const r = await daily();
        expect(r.code, r.stderr).toBe(0);
        expect(lastLine(r.stdout)).toMatch(
          /\| civicclerk catch-up: 4 read, 8 items, 0 left \| screen/,
        );
        const lists = asked.filter((x) => x.includes("never_asked"));
        expect(lists.map((x) => /platform=(\w+)/.exec(x)![1])).toEqual(["escribe", "civicclerk"]);
        posted.length = 0;
        asked.length = 0;
        clients = ["escribe:a", "escribe:b", "escribe:c"];
        refusing = ["a", "b", "c"];
        const refused = await daily();
        expect(refused.code).toBe(1);
        expect(lastLine(refused.stdout)).toMatch(/PROBLEM.*escribe refused us/);
        expect(asked.filter((x) => x.includes("never_asked"))).toHaveLength(1);
        expect(asked.find((x) => x.includes("never_asked"))).toContain("platform=civicclerk");
        expect(posted.map((p) => p.meeting_id).sort()).toEqual([101, 102, 103, 104]);
      }, 60_000);
    });

    it("lists no CivicClerk city it does not get to", async () => {
      clients = ["civicclerk:x", "civicclerk:y"];
      refusing = [];
      const r = await reread("--max-minutes", "0.00001");
      expect(readFileSync(log, "utf8")).toBe("");
      expect(lastLine(r.stdout)).toMatch(/2 due, 0 read, 2 left/);
    }, 60_000);

    it("reads the oldest meetings first, and Legistar from the start", async () => {
      clients = ["escribe:p", "escribe:q", "escribe:p", "escribe:r", "a", "b"];
      dates = ["2026-12-09", "2026-12-01", "2026-12-02", "2026-12-08", "2026-12-07", "2026-12-06"];
      refusing = [];
      const r = await reread();
      expect(r.code).toBe(0);
      const order = posted.map((p) => p.meeting_id!);
      expect(order.indexOf(6)).toBeLessThan(order.indexOf(5));
      expect(order.indexOf(6)).toBeLessThan(3);
      expect(order.at(-1)).not.toBe(2);
      expect(order.indexOf(3)).toBeLessThan(order.indexOf(1));
      expect(order.indexOf(2)).toBeLessThan(order.indexOf(1));
    }, 60_000);

    it("--first-only: newest first, and no more of a government once an agenda was read", async () => {
      clients = ["escribe:p", "escribe:p", "escribe:p", "escribe:q", "escribe:q"];
      dates = ["2026-01-01", "2026-03-01", "2026-02-01", "2026-01-05", "2026-01-06"];
      refusing = [];
      unreadable = [2];
      const load = (...more: string[]) =>
        runNode(
          [
            join(SCRIPTS, "agenda-items-load.mjs"),
            ...["--api", `http://127.0.0.1:${port}`, "--pending", "--first-only"],
            ...["--max-population", "9999", ...more],
          ],
          TREE,
          childEnv(),
        );
      const r = await load();
      expect(r.stderr).toBe("");
      // p: March could not be read, February could; January is not asked for. q: its newest only.
      const order = posted.map((p) => p.meeting_id!);
      expect(order.filter((id) => id < 4)).toEqual([2, 3]);
      expect(order.filter((id) => id > 3)).toEqual([5]);
      expect(r.stdout).toMatch(/"notNeeded":2/);
      const list = asked.find((a) => a.includes("/meetings?"))!;
      expect(list).toMatch(/without_items=1/);
      expect(list).toMatch(/max_population=9999/);
      expect(list).not.toMatch(/parser=/);
      // --limit takes the newest of all, not the first listed.
      posted.length = 0;
      unreadable = [];
      await load("--limit", "1");
      expect(posted.map((p) => p.meeting_id)).toEqual([2]);
      // AgendaCenter with the rule reader names its parser, so what it refused is left out.
      clients = [];
      asked.length = 0;
      await load("--platform", "agendacenter");
      expect(asked.find((a) => a.includes("/meetings?"))).toMatch(/parser=agenda-pdf%2F/);
      asked.length = 0;
      await load("--platform", "agendacenter", "--reader", "ai", "--budget-usd", "1");
      expect(asked.find((a) => a.includes("/meetings?"))).not.toMatch(/parser=/);
      expect((await load("--oldest-first")).code).toBe(2);
    }, 60_000);

    it("keeps its pace from one city to the next when no robots.txt answers", async () => {
      clients = ["escribe:p", "escribe:q", "escribe:r"];
      refusing = [];
      const r = await runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", `http://127.0.0.1:${port}`, "--oldest-first", "--hosts", "1"],
        ],
        TREE,
        { ...childEnv(), FAKE_DOWN: "1" },
      );
      expect(r.stdout).toMatch(/"noAnswer":3/);
      // The stand-in passes a wait at once but logs it: one between each two cities.
      expect(fetched().filter((l) => l.startsWith("wait "))).toHaveLength(2);
    }, 60_000);

    it("refuses a --progress-minutes no timer can hold", async () => {
      const r = await runNode(
        [
          join(SCRIPTS, "agenda-items-load.mjs"),
          ...["--api", "http://127.0.0.1:9", "--progress-minutes", "40000"],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
      );
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/--progress-minutes/);
    });

    it("prints the loader's lines as they come, with progress while it waits", async () => {
      clients = ["a"];
      refusing = [];
      const gate = join(TREE, "gate");
      rmSync(gate, { force: true });
      // Legistar does not answer until the test has seen the line, which only a live stream shows.
      const child = spawn(
        process.execPath,
        [join(SCRIPTS, "agenda-reread.mjs"), "--progress-minutes", "0.001"],
        { cwd: TREE, env: { ...localEnv(), ...childEnv(), FAKE_GATE: gate } },
      );
      let out = "";
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
        if (/^progress .*0 of 1 done.*legistar 0\/1/m.test(out)) writeFileSync(gate, "");
      });
      const code = await new Promise((r) => child.on("close", r));
      expect(code).toBe(0);
      expect(out).toMatch(/^progress \d+ min: 0 of 1 done, 0 failed \(legistar 0\/1\)$/m);
      expect(lastLine(out)).toMatch(/^Re-read .*1 due, 1 read/);
    }, 60_000);

    it("stops one platform whose clients have a host each, and goes on with the other", async () => {
      const cities = Array.from({ length: 20 }, (_, i) => `city${i}`);
      clients = [...cities.map((c) => `escribe:${c}`), "a", "b"];
      refusing = cities;
      const r = await reread();
      expect(r.code).toBe(1);
      expect(r.stdout).toMatch(/^PROBLEM escribe refused us/m);
      const pages = readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes("escribemeetings") && !l.endsWith("/robots.txt"));
      // Three queues run side by side: at most two requests were already out when the third came back.
      expect(pages.length).toBeGreaterThanOrEqual(3);
      expect(pages.length).toBeLessThanOrEqual(5);
      expect(legistarAsked()).toHaveLength(2);
    }, 60_000);

    it("meetings-discover.mjs ends the run when its listing load was refused", async () => {
      const state = join(TREE, "discover-load.json");
      const at = "2026-12-22T00:00:00.000Z";
      writeFileSync(
        state,
        JSON.stringify({
          version: 1,
          scope: "no_source",
          unread_platforms: {},
          chunks: [
            {
              from: null,
              next: "next-government",
              stage: "screen",
              started_at: at,
              finished: { load: at, agenda: at },
              counts: { load: { listed: 9, refusedBy: ["civicclerk"] }, agenda: { meetings: 0 } },
              sources: [],
            },
          ],
        }),
      );
      const r = await runNode(
        [
          join(SCRIPTS, "meetings-discover.mjs"),
          ...["--state", state, "--session", "https://session.example/", "--chunks", "5"],
        ],
        TREE,
        childEnv(),
      );
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("civicclerk refused us; ended the run");
      expect(
        (JSON.parse(readFileSync(state, "utf8")) as { chunks: unknown[] }).chunks,
      ).toHaveLength(1);
    }, 60_000);

    it("meetings-discover.mjs still screens after a refusal, then ends the run", async () => {
      clients = ["a", "b", "c", "d", "e", "f"];
      refusing = clients;
      const state = join(TREE, "discover.json");
      const at = "2026-12-22T00:00:00.000Z";
      writeFileSync(
        state,
        JSON.stringify({
          version: 1,
          scope: "no_source",
          unread_platforms: {},
          chunks: [
            {
              from: null,
              next: "next-government",
              stage: "agenda",
              started_at: at,
              finished: { load: at },
              counts: {},
              sources: clients.map((tenant) => ({ platform: "legistar", tenant })),
            },
          ],
        }),
      );
      const r = await runNode(
        [
          join(SCRIPTS, "meetings-discover.mjs"),
          ...["--state", state, "--session", "https://session.example/", "--chunks", "5"],
        ],
        TREE,
        childEnv(),
      );
      expect(r.stderr).toMatch(/legistar refused us; ended the run/);
      expect(r.code).toBe(1);
      expect(asked).toContain("POST /admin/agenda-items/name-screen");
      const saved = JSON.parse(readFileSync(state, "utf8")) as {
        chunks: { stage: string; counts: { agenda: { left: number } } }[];
      };
      expect(saved.chunks).toHaveLength(1);
      expect(saved.chunks[0]!.stage).toBe("done");
      expect(saved.chunks[0]!.counts.agenda.left).toBe(6);
    }, 60_000);

    it("does not start while another load or reshape is writing", async () => {
      busy = true;
      clients = ["a"];
      const r = await reread();
      expect(r.code).toBe(3);
      expect(r.stderr).toMatch(/not started.*reshape/);
      expect(asked).toEqual(["GET /admin/agenda-items/busy"]);
    }, 60_000);

    it("--count lists what is due and asks no platform", async () => {
      clients = ["a", "b"];
      refusing = [];
      const r = await reread("--count");
      expect(r.stdout).toMatch(/^due .* \{"legistar":2\}$/m);
      expect(asked).toHaveLength(1);
      expect(legistarAsked()).toHaveLength(0);
    }, 60_000);
  },
);

describe("the run marker: one long run at a time (lib/run-marker.mjs)", { timeout: 30_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "run-marker-"));
  const FILE = join(dir, "sweeps.jsonl");
  const OTHER = "11111111-1111-4111-8111-111111111111";
  let api: Server;
  let port = 0;
  /** Everything a script asked but its marker. */
  let asked: string[] = [];
  let markerCalls = 0;
  /** From this marker call on, the api is down for them. */
  let downFrom = Infinity;
  let release: (() => void) | undefined;
  let slow = false;
  let reply: unknown;

  beforeAll(async () => {
    writeFileSync(FILE, "");
    api = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/admin/run-marker") && ++markerCalls >= downFrom) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "no" }));
        return;
      }
      if (answersRunMarker(req, res)) return;
      asked.push(req.url ?? "");
      const answer = () => res.end(JSON.stringify(reply));
      if (slow) release = answer;
      else answer();
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    asked = [];
    markerCalls = 0;
    downFrom = Infinity;
    slow = false;
    release = undefined;
    reply = { nextAfterId: null, samples: [] };
    markers().sqlite.prepare(`DELETE FROM flow_runs WHERE flow = ?`).all(RUN_MARKER_FLOW);
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const start = (script: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
    runNode([join(SCRIPTS, script), ...args, "--api", `http://127.0.0.1:${port}`], dir, {
      ADMIN_SECRET: "k",
      ...env,
    });
  const reshape = (env?: NodeJS.ProcessEnv) =>
    start("meetings-reshape.mjs", ["--platform", "legistar"], env);
  const other = () =>
    holdRunMarker(markers().db, { runId: OTHER, script: "another.mjs" }, new Date());
  const until = async (ready: () => boolean) => {
    while (!ready()) await new Promise((r) => setTimeout(r, 20));
  };

  it.each([
    ["meetings-load.mjs", ["--due"]],
    ["meetings-load.mjs", ["--refresh"]],
    ["meetings-load.mjs", ["--apply-sweeps", FILE]],
    ["meetings-load.mjs", ["--sources", FILE, "--out", join(dir, "out")]],
    ["meetings-reload.mjs", []],
    ["meetings-discover.mjs", ["--state", join(dir, "state.json"), "--session", "s"]],
    ["meetings-reshape.mjs", ["--platform", "legistar"]],
    ["agenda-items-load.mjs", ["--pending"]],
    ["agenda-items-load.mjs", ["--tenants", FILE, "--out", join(dir, "out")]],
    ["agenda-items-reshape.mjs", []],
    ["agenda-reread.mjs", []],
    ["agenda-rollcalls.mjs", []],
    ["agenda-rollcalls.mjs", ["--items", FILE, "--out", join(dir, "out")]],
    ["meetings-page-reread.mjs", []],
    ["meetings-link-recheck.mjs", ["--labelled"]],
    ["meetings-link-sweep.mjs", ["--state", "WI"]],
    ["meetings-link-sweep.mjs", ["--urls", FILE]],
  ])("%s %j does not start beside another run, and says whose", async (script, args) => {
    const { holder } = await other();
    const r = await start(script, args);
    expect(r.code, r.stderr).toBe(3);
    expect(r.stderr).toContain(`another.mjs has been running since ${holder.since}`);
    expect(asked).toEqual([]);
  });

  it("lets one of two starts at the same moment run, and the next one after it", async () => {
    slow = true;
    const runs = [reshape(), reshape()];
    const first = await Promise.race(runs);
    expect(first.code, first.stderr).toBe(3);
    await until(() => release !== undefined);
    release!();
    expect((await Promise.all(runs)).map((r) => r.code).sort()).toEqual([0, 3]);
    slow = false;
    expect((await reshape()).code).toBe(0);
  });

  it.each([
    ["by its own exit", "agenda-rollcalls.mjs", ["--items", join(dir, "bad.tsv")], 2],
    ["by an error nobody caught", "meetings-load.mjs", ["--sources", join(dir, "none.tsv")], 1],
  ])("gives the marker back when the script fails %s", async (_, script, args, code) => {
    writeFileSync(join(dir, "bad.tsv"), "not an item\n");
    const r = await start(script, args);
    expect(r.code, r.stderr).toBe(code);
    expect(markerCalls).toBe(2);
    expect(await other()).toMatchObject({ held: true });
  });

  it("keeps the marker when a script fails while one it started still works", async () => {
    // Its child outlives it by a second, as a load does when its reload fails.
    writeFileSync(
      join(SCRIPTS, "parent.mjs"),
      `import { spawn } from "node:child_process";
       import { holdRunMarker, underRunMarker } from "./lib/run-marker.mjs";
       await holdRunMarker(process.argv.slice(2));
       const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], { stdio: "ignore" });
       underRunMarker(child);
       process.exit(1);`,
    );
    expect((await start("parent.mjs", [])).code).toBe(1);
    expect(await other()).toMatchObject({ held: false, holder: { script: "parent.mjs" } });
    // Every script that starts one that loads names it.
    for (const script of ["meetings-reload.mjs", "agenda-reread.mjs", "meetings-discover.mjs"])
      expect(readFileSync(join(SCRIPTS, script), "utf8")).toContain("underRunMarker(");
  });

  it("keeps the marker while the script that took it waits for its link sweep", async () => {
    // spawnSync stops the parent's own refreshes: the sweep it waits for makes them.
    writeFileSync(
      join(SCRIPTS, "waits.mjs"),
      `import { spawnSync } from "node:child_process";
       import { holdRunMarker } from "./lib/run-marker.mjs";
       const args = process.argv.slice(2);
       await holdRunMarker(args);
       process.exitCode = spawnSync(process.execPath,
         [new URL("./meetings-link-sweep.mjs", import.meta.url).pathname, "--state", "WI", ...args]).status;`,
    );
    slow = true;
    const run = start("waits.mjs", [], { GAPMAP_RUN_MARKER_REFRESH_MS: "50" });
    await until(() => release !== undefined);
    const before = markerCalls;
    await until(() => markerCalls > before + 3);
    expect(await other()).toMatchObject({ held: false, holder: { script: "waits.mjs" } });
    reply = { items: [] };
    release!();
    const r = await run;
    expect(r.code, r.stderr).toBe(0);
    expect(await other()).toMatchObject({ held: true });
  });

  it("does not start when the marker cannot be taken", async () => {
    downFrom = 1;
    const r = await reshape();
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not started: no run marker/);
    expect(asked).toEqual([]);
  });

  it("goes on when a refresh fails", async () => {
    slow = true;
    downFrom = 2;
    const run = reshape({ GAPMAP_RUN_MARKER_REFRESH_MS: "50" });
    await until(() => markerCalls > 4 && release !== undefined);
    release!();
    const r = await run;
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/not refreshed, going on/);
  });

  it("stops when another run took over after its marker lapsed", async () => {
    slow = true;
    const run = reshape({ GAPMAP_RUN_MARKER_REFRESH_MS: "50" });
    await until(() => release !== undefined);
    // In one step, as after a machine asleep: past its expiry, and taken.
    markers()
      .sqlite.prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         SELECT flow, subject_id, 'running', 'another.mjs', ?, ran_at FROM flow_runs
         WHERE flow = ? ORDER BY id DESC LIMIT 1`,
      )
      .all(JSON.stringify({ runId: OTHER, startedAt: "2026-12-23T01:00:00Z" }), RUN_MARKER_FLOW);
    const r = await run;
    expect(r.code).toBe(3);
    expect(r.stderr).toMatch(/stopped, this run no longer has the marker: another\.mjs/);
  });

  it("joins the marker of the script that started it, and leaves it to that one", async () => {
    await other();
    const r = await reshape({ GAPMAP_RUN_MARKER: OTHER });
    expect(r.code, r.stderr).toBe(0);
    expect(
      await holdRunMarker(
        markers().db,
        { runId: OTHER.replace("1", "2"), script: "x" },
        new Date(),
      ),
    ).toMatchObject({
      held: false,
      holder: { script: "another.mjs" },
    });
  });

  it("runs a dry run with no admin key unmarked, and says so", async () => {
    const r = await start("agenda-rollcalls.mjs", ["--items", FILE, "--out", join(dir, "out")], {
      ADMIN_SECRET: "",
      HOME: dir,
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/no admin key, so no run marker/);
    expect(markerCalls).toBe(0);
  });
});
