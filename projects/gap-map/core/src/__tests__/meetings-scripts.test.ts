// End-to-end checks of the meetings loaders: meetings-load.mjs, -reload.mjs, -rediscover.mjs and the link sweep.
// Run as child processes against a local server or stub children: no network and no admin key. Most
// of the time is the scripts' own polite waiting, so files run side by side: keep each well under
// the length of the longest one instead of adding to it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endRunMarker, holdRunMarker } from "../run-marker.js";
import { runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS, answersRunMarker, markers, refusals, keyed } = scriptRig();

/** For a preload: a polite wait takes no time but moves the clock on; every city has its own server. */
const NO_WAITS = `import { promises as dns } from "node:dns";
       const timer = globalThis.setTimeout;
       const clock = Date.now;
       let skipped = 0;
       Date.now = () => clock() + skipped;
       globalThis.setTimeout = (fn, ms, ...a) =>
         ms <= 2000 ? timer(() => { skipped += ms || 0; fn(...a); }, 0) : timer(fn, ms, ...a);
       dns.lookup = async (host) => [{ address: host, family: 4 }];`;

describe("meetings-load.mjs dry run: AgendaCenter over http", { timeout: 30_000 }, () => {
  const fixture = readFileSync(
    resolve(__dirname, "fixtures/meetings/agendacenter-ankeny-update-category-list.html"),
    "utf8",
  );
  let site: Server; // http only, like Green River WY: an https request to it fails the handshake
  let moved: Server; // http redirects to https, which fails: Deerfield NH's expired certificate
  let sitePort = 0;
  let movedPort = 0;
  const seen: { url: string; cookie: string | undefined; authorization: string | undefined }[] = [];

  beforeAll(async () => {
    site = createServer((req, res) => {
      seen.push({
        url: req.url ?? "",
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      });
      if (req.url === "/robots.txt") {
        res.setHeader("set-cookie", "session=1; Path=/");
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end(fixture);
    });
    moved = createServer((req, res) => {
      if (req.url === "/robots.txt") {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.statusCode = 302;
      res.setHeader("location", `https://127.0.0.1:${movedPort}/AgendaCenter`);
      res.end();
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => moved.listen(0, "127.0.0.1", r));
    sitePort = (site.address() as AddressInfo).port;
    movedPort = (moved.address() as AddressInfo).port;
  });

  afterAll(() => {
    for (const s of [site, moved]) {
      s.closeAllConnections();
      s.close();
    }
  });

  it("reads a site whose https gives no answer over http, never into a broken https redirect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetings-"));
    writeFileSync(
      join(dir, "sources.tsv"),
      [
        `1\tagendacenter\thttps://127.0.0.1:${sitePort}`,
        `2\tagendacenter\thttps://127.0.0.1:${movedPort}`,
      ].join("\n"),
    );
    const out = join(dir, "out");
    const r = await runNode(
      [join(SCRIPTS, "meetings-load.mjs"), "--sources", join(dir, "sources.tsv"), "--out", out],
      dir,
      keyed(),
    );
    expect(r.code, r.stderr).toBe(0);
    const { totals, summary } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
      totals: Record<string, number>;
      summary: { id: number; url: string; outcome: string; meetings?: number; reason?: string }[];
    };
    expect(summary).toEqual([
      expect.objectContaining({
        id: 1,
        url: `http://127.0.0.1:${sitePort}/AgendaCenter`,
        outcome: "loaded",
        meetings: 5,
      }),
      expect.objectContaining({
        id: 2,
        url: `http://127.0.0.1:${movedPort}/AgendaCenter`,
        outcome: "fetch_failed",
        reason: "no_answer",
      }),
    ]);
    expect(totals).toMatchObject({ httpFallbacks: 2, responses: 1, noAnswer: 1 });
    // Over http: robots.txt first, then the page, with no cookie (one was set) or credential.
    expect(seen.map((s) => s.url)).toEqual(["/robots.txt", "/AgendaCenter"]);
    for (const s of seen) {
      expect(s.cookie).toBeUndefined();
      expect(s.authorization).toBeUndefined();
    }
  }, 60_000);
});

describe(
  "meetings-load.mjs: a redirect is asked for only by its own robots.txt",
  { timeout: 30_000 },
  () => {
    const seen: string[] = [];
    const servers: Server[] = [];
    /** Redirects /AgendaCenter to `target`; its robots.txt closes /AgendaCenter/closed. */
    const site = async (target: () => string) => {
      const server = createServer((req, res) => {
        const port = (server.address() as AddressInfo).port;
        seen.push(`${port}${req.url}`);
        if (req.url === "/robots.txt") {
          res.setHeader("content-type", "text/plain");
          res.end("User-agent: *\nDisallow: /AgendaCenter/closed\n");
          return;
        }
        res.statusCode = req.url === "/blocked" ? 403 : 302;
        if (res.statusCode === 302) res.setHeader("location", target());
        res.end();
      });
      servers.push(server);
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      return (server.address() as AddressInfo).port;
    };
    afterAll(() => {
      for (const s of servers) {
        s.closeAllConnections();
        s.close();
      }
    });

    it("asks neither another site nor a closed page of its own", async () => {
      const other = await site(() => "/never");
      const away = await site(() => `http://localhost:${other}/AgendaCenter`);
      const closed = await site(() => "/AgendaCenter/closed");
      const walled = await site(() => "/blocked");
      const dir = mkdtempSync(join(tmpdir(), "meetings-"));
      writeFileSync(
        join(dir, "sources.tsv"),
        [away, closed, walled]
          .map((p, i) => `${i + 1}\tagendacenter\thttps://127.0.0.1:${p}`)
          .join("\n"),
      );
      const out = join(dir, "out");
      const r = await runNode(
        [join(SCRIPTS, "meetings-load.mjs"), "--sources", join(dir, "sources.tsv"), "--out", out],
        dir,
        keyed(),
      );
      expect(r.code, r.stderr).toBe(0);
      const { summary } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
        summary: { id: number; reason?: string }[];
      };
      expect(summary.map((s) => [s.id, s.reason])).toEqual([
        [1, "redirected_off_tenant"],
        [2, "robots"],
        [3, "wall_403"], // its own block page: a refusal, not a page elsewhere
      ]);
      expect(seen).toEqual([
        `${away}/robots.txt`,
        `${away}/AgendaCenter`,
        `${closed}/robots.txt`,
        `${closed}/AgendaCenter`,
        `${walled}/robots.txt`,
        `${walled}/AgendaCenter`,
        `${walled}/blocked`,
      ]);
    }, 60_000);
  },
);

describe(
  "meetings-load.mjs --hosts: several hosts at once, one request at a time per host",
  { timeout: 30_000 },
  () => {
    const fixture = readFileSync(
      resolve(__dirname, "fixtures/meetings/agendacenter-ankeny-update-category-list.html"),
      "utf8",
    );
    const sites: Server[] = [];
    const hosts: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    /** Per site: requests answered, and the most it was ever asked at once. */
    const perSite: { hits: string[]; busy: number; maxBusy: number; at: number[] }[] = [];

    beforeAll(async () => {
      for (let i = 0; i < 3; i++) {
        const me = { hits: [] as string[], busy: 0, maxBusy: 0, at: [] as number[] };
        perSite.push(me);
        const site = createServer((req, res) => {
          me.hits.push(req.url ?? "");
          me.at.push(Date.now());
          me.busy++;
          me.maxBusy = Math.max(me.maxBusy, me.busy);
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          // A slow answer, so overlapping requests would be seen.
          setTimeout(() => {
            me.busy--;
            inFlight--;
            if (req.url === "/robots.txt") {
              res.statusCode = 404;
              res.end();
              return;
            }
            res.setHeader("content-type", "text/html");
            res.end(fixture);
          }, 300);
        });
        // An address of its own each: sites on one address take turns (below).
        await new Promise<void>((r) => site.listen(0, `127.0.0.${i + 1}`, r));
        sites.push(site);
        hosts.push(`127.0.0.${i + 1}:${(site.address() as AddressInfo).port}`);
      }
    });

    afterAll(() => {
      for (const s of sites) {
        s.closeAllConnections();
        s.close();
      }
    });

    it("refuses a --hosts that is not 1 to 32", async () => {
      for (const bad of ["0", "-2", "1.5", "x", "33"]) {
        const r = await runNode(
          [
            join(SCRIPTS, "meetings-load.mjs"),
            "--sources",
            "none.tsv",
            "--out",
            "o",
            "--hosts",
            bad,
          ],
          tmpdir(),
        );
        expect(r.code, bad).toBe(2);
        expect(r.stderr).toContain("--hosts");
      }
    });

    it("loads every source, sites side by side, each site's requests one at a time and 2 s apart", async () => {
      const dir = mkdtempSync(join(tmpdir(), "meetings-hosts-"));
      // Two sources a site; listed interleaved so grouping by host is what keeps them apart.
      const lines: string[] = [];
      for (let n = 0; n < 2; n++)
        hosts.forEach((h, i) => lines.push(`${1 + i + 3 * n}\tagendacenter\thttps://${h}`));
      writeFileSync(join(dir, "sources.tsv"), lines.join("\n"));
      const out = join(dir, "out");
      const r = await runNode(
        [
          join(SCRIPTS, "meetings-load.mjs"),
          "--sources",
          join(dir, "sources.tsv"),
          "--out",
          out,
          "--hosts",
          "3",
        ],
        dir,
        keyed(),
      );
      expect(r.code, r.stderr).toBe(0);
      expect(r.stderr).toContain("sources 6 on 3 hosts, 3 at a time");
      const { totals, summary } = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
        totals: Record<string, number>;
        summary: { id: number; outcome: string; meetings?: number }[];
      };
      expect(summary.map((x) => x.id).sort()).toEqual([1, 2, 3, 4, 5, 6]);
      for (const x of summary) expect(x).toMatchObject({ outcome: "loaded", meetings: 5 });
      expect(totals).toMatchObject({ sources: 6, responses: 6, failures: 0 });
      // Sites were read at the same time, never one site twice at once.
      expect(maxInFlight).toBeGreaterThanOrEqual(2);
      for (const site of perSite) {
        expect(site.maxBusy).toBe(1);
        // robots.txt once, then both pages, at least the 2 s floor apart (start to start).
        expect(site.hits).toEqual(["/robots.txt", "/AgendaCenter", "/AgendaCenter"]);
        for (let k = 1; k < site.at.length; k++)
          expect(site.at[k]! - site.at[k - 1]!).toBeGreaterThanOrEqual(1_900);
      }
    }, 60_000);

    it("asks one address one request every 2 seconds, however many of its sites it reads", async () => {
      const asked: number[] = [];
      const shared = [1, 2, 3].map(() =>
        createServer((_, res) => {
          asked.push(Date.now());
          res.writeHead(404).end();
        }),
      );
      const dir = mkdtempSync(join(tmpdir(), "meetings-server-"));
      try {
        for (const s of shared) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
        const at = shared.map((s) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`);
        writeFileSync(
          join(dir, "sources.tsv"),
          at.map((url, i) => `${i + 1}\tagendacenter\t${url}`).join("\n"),
        );
        const r = await runNode(
          [
            join(SCRIPTS, "meetings-load.mjs"),
            ...["--sources", join(dir, "sources.tsv"), "--out", join(dir, "out"), "--hosts", "3"],
          ],
          dir,
          keyed(),
        );
        // robots.txt and the listing of each.
        expect(asked, r.stderr).toHaveLength(6);
        const gaps = asked.slice(1).map((t, i) => t - asked[i]!);
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1_800);
      } finally {
        for (const s of shared) {
          s.closeAllConnections();
          s.close();
        }
      }
    }, 60_000);
  },
);

describe("meetings-load.mjs: what a sweep marks, source by source", { timeout: 30_000 }, () => {
  let api: Server;
  let port = 0;
  /** An api from before dry runs: it sweeps whatever it is asked. */
  let old = false;
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const preload = join(TREE, "fake-civicclerk.mjs");
  const dir = mkdtempSync(join(tmpdir(), "meetings-sweep-"));
  const sweeps = join(dir, "sweeps.jsonl");

  beforeAll(async () => {
    writeFileSync(
      preload,
      `const real = globalThis.fetch;
       const timer = globalThis.setTimeout;
       globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms <= 2000 ? 0 : ms, ...a);
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         if (process.env.FAKE_OFFLINE) throw new Error("asked " + u.href);
         return u.pathname === "/robots.txt" ? new Response("", { status: 404 }) : Response.json({ value: [] });
       };`,
    );
    writeFileSync(
      join(dir, "sources.tsv"),
      ["1\tcivicclerk\taa", "2\tcivicclerk\tbb", "3\tcivicclerk\tcc"].join("\n"),
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        const body = JSON.parse(text) as Record<string, unknown>;
        asked.push({ path: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        const id = body.meeting_source_id;
        if (id === 4) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "meeting source 4 is shared by several governments" }));
          return;
        }
        if (id === 5) {
          res.end(
            JSON.stringify({ outcome: "swept", withdrawn: 2, undetailed: 0, heldUndetailed: 39 }),
          );
          return;
        }
        const dry = body.dry_run === true && !old;
        const answer = (req.url ?? "").endsWith("/responses")
          ? {
              outcome: "loaded",
              loadedAt: "2026-12-22T10:00:00.000Z",
              snapshotId: 9,
              nextUrl: null,
              listedIds: ["1"],
            }
          : id === 2
            ? { outcome: "skipped", reason: "suspicious", withdrawn: 0, unseen: 189, listed: 420 }
            : id === 3
              ? { outcome: dry ? "would_sweep" : "swept", withdrawn: 0, unseen: 0, undetailed: 0 }
              : dry
                ? { outcome: "would_sweep", withdrawn: 0, unseen: 4, undetailed: 3 }
                : { outcome: "swept", withdrawn: 4, undetailed: 3 };
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    old = false;
    asked.length = 0;
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const load = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    runNode([join(SCRIPTS, "meetings-load.mjs"), ...args], dir, {
      ADMIN_SECRET: "test",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
      ...env,
    });
  const completes = () => asked.filter((a) => a.path.endsWith("/complete")).map((a) => a.body);

  it("a dry run marks nothing and saves the sweeps; they are applied later without a fetch", async () => {
    const r = await load(["--sources", "sources.tsv", "--sweep-dry-run", sweeps]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("sweep 1 civicclerk aa: would mark 4 (3 with no details row)\n");
    expect(r.stdout).toContain(
      "sweep 2 civicclerk bb: held by the 25% rule, 189 of 609 not listed\n",
    );
    expect(r.stdout).not.toContain("sweep 3");
    expect(r.stdout).toMatch(/"withdrawn":0,"suspicious":1,"wouldWithdraw":4/);
    expect(completes().map((b) => b.dry_run)).toEqual([true, true, true]);
    expect(readFileSync(sweeps, "utf8").trimEnd().split("\n")).toHaveLength(3);

    asked.length = 0;
    const done = await load(["--apply-sweeps", sweeps], { FAKE_OFFLINE: "1" });
    expect(done.code, done.stderr).toBe(0);
    expect(done.stdout).toContain("sweep 1 civicclerk aa: marked 4 (3 with no details row)\n");
    expect(done.stdout).toContain("sweep 2 civicclerk bb: held by the 25% rule");
    expect(asked.every((a) => a.path.endsWith("/complete") && !("dry_run" in a.body))).toBe(true);
    expect(completes()[0]).toMatchObject({ meeting_source_id: 1, snapshot_id: 9 });
  }, 60_000);

  it("applies the rest when one saved sweep is refused, and exits 1", async () => {
    const line = (id: number) =>
      JSON.stringify({ platform: "civicclerk", tenant: "t", body: { meeting_source_id: id } });
    const file = join(dir, "refused.jsonl");
    writeFileSync(file, `${[1, 4, 1].map(line).join("\n")}\n`);
    const r = await load(["--apply-sweeps", file], { FAKE_OFFLINE: "1" });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/source 4 .*shared/);
    expect(completes().map((b) => b.meeting_source_id)).toEqual([1, 4, 1]);
    expect(r.stdout).toMatch(/^done .*"failures":1.*"withdrawn":8/m);
  }, 60_000);

  it("says when only the meetings with no details row are held", async () => {
    const file = join(dir, "part.jsonl");
    writeFileSync(
      file,
      JSON.stringify({ platform: "civicclerk", tenant: "dd", body: { meeting_source_id: 5 } }),
    );
    const r = await load(["--apply-sweeps", file]);
    expect(r.stdout).toContain("sweep 5 civicclerk dd: marked 2 (0 with no details row)\n");
    expect(r.stdout).toContain(
      "sweep 5 civicclerk dd: held by the 25% rule, 39 with no details row\n",
    );
  }, 60_000);

  it("refuses a sweep option without its file, before asking anything", async () => {
    for (const args of [
      ["--sources", "sources.tsv", "--sweep-dry-run"],
      ["--sources", "sources.tsv", "--sweep-dry-run", "--platform", "civicclerk"],
      ["--sources", "sources.tsv", "--apply-sweeps"],
    ]) {
      const r = await load(args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stderr).toMatch(/needs a FILE/);
    }
    expect(asked).toEqual([]);
  }, 60_000);

  it("stops at once when the api does not know dry runs", async () => {
    old = true;
    const r = await load(["--sources", "sources.tsv", "--sweep-dry-run", join(dir, "x.jsonl")]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/api does not know dry runs/);
    expect(completes()).toHaveLength(1);
  }, 60_000);
});

describe("meetings-load.mjs: held meetings are looked up one by one", { timeout: 30_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "meetings-lookup-"));
  const preload = join(TREE, "fake-lookups.mjs");
  let api: Server;
  let port = 0;
  const asked: Record<string, unknown>[] = [];
  /** Per source: what the api holds. */
  const held: Record<number, object> = {};
  /** The api does not take the answers. */
  let refuse = false;
  const needs = { outcome: "needs_lookup", withdrawn: 0, lookupIds: ["50", "51", "52", "53"] };

  beforeAll(async () => {
    // Every portal request is written to asked.txt. A tenant's name says how it answers.
    writeFileSync(
      preload,
      `${NO_WAITS}
       import { appendFileSync } from "node:fs";
       const real = globalThis.fetch;
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         const id = u.pathname.split("/").pop();
         const legistar = u.hostname === "webapi.legistar.com";
         const tenant =
           legistar && id !== "robots.txt" ? u.pathname.split("/")[2] : u.hostname.split(".")[0];
         appendFileSync(${JSON.stringify(join(dir, "asked.txt"))}, tenant + " " + id + "\\n");
         if (id === "robots.txt")
           return tenant === "norobots"
             ? new Response("User-agent: *\\nDisallow: /v1/Events/", { status: 200 })
             : new Response("", { status: 404 });
         if (id === "Events") return Response.json({ value: [] });
         if (tenant === "slow") await new Promise((r) => timer(r, 700));
         if (tenant.startsWith("shut") || (tenant === "wall" && id === "51")) return new Response("no", { status: 403 });
         if (tenant === "error" && id === "51") return new Response("no", { status: 500 });
         const listed = Number(id) < 10;
         if (listed ? tenant === "badcontrol" : !(tenant === "oneopen" && id === "52"))
           return new Response("", { status: 404 });
         return Response.json({ [legistar ? "EventId" : "id"]: Number(id) });
       };`,
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        const body = JSON.parse(text) as Record<string, unknown>;
        res.setHeader("content-type", "application/json");
        if ((req.url ?? "").endsWith("/responses")) {
          const loadedAt = "2026-12-22T10:00:00.000Z";
          const listedIds = ["1", "2", "3"];
          res.end(JSON.stringify({ outcome: "loaded", loadedAt, snapshotId: 9, listedIds }));
          return;
        }
        asked.push(body);
        const lookup = body.lookup as { status: number }[] | undefined;
        const gone = lookup?.filter((a) => a.status === 404).length ?? 0;
        if (lookup && refuse) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "the lookup does not cover every held meeting" }));
          return;
        }
        const answer = lookup
          ? {
              ...{ outcome: "swept", withdrawn: gone, undetailed: 0, lookedUp: 4, gone },
              ...{ open: 4 - gone, kept: 2, refused: 0 },
            }
          : body.can_look_up === true
            ? (held[body.meeting_source_id as number] ?? needs)
            : { outcome: "skipped", reason: "suspicious", withdrawn: 0, unseen: 4, listed: 3 };
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    asked.length = 0;
    writeFileSync(join(dir, "asked.txt"), "");
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const load = (args: string[]) =>
    runNode([join(SCRIPTS, "meetings-load.mjs"), ...args], dir, {
      ADMIN_SECRET: "test",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
    });
  let platform = "civicclerk";
  const apply = (tenants: string[], ...more: string[]) => {
    const file = join(dir, "sweeps.jsonl");
    const line = (tenant: string, i: number) =>
      JSON.stringify({
        ...{ platform, tenant },
        body: {
          meeting_source_id: i + 1,
          listed_ids: ["1", "2", "3"],
          snapshot_id: 9,
          loaded_through: day,
        },
      });
    if (!more.includes("--resume")) rmSync(`${file}.done`, { force: true });
    writeFileSync(file, tenants.map(line).join("\n"));
    return load(["--apply-sweeps", file, ...more]);
  };
  let day = "2026-12-22";
  const portal = () => readFileSync(join(dir, "asked.txt"), "utf8").split("\n").filter(Boolean);
  const totalsOf = (stdout: string) =>
    JSON.parse(/^done (.*)$/m.exec(stdout)![1]!) as Record<string, unknown>;

  it("applies a saved sweep: asks for each, controls among them, and posts the answers", async () => {
    const r = await apply(["allgone", "oneopen"]);
    expect(r.code, r.stderr).toBe(0);
    expect(portal().slice(0, 8)).toEqual(
      ["robots.txt", "1", "50", "51", "2", "52", "53", "3"].map((x) => `allgone ${x}`),
    );
    expect(asked).toHaveLength(4);
    const lookup = asked[1]!.lookup as Record<string, unknown>[];
    expect(lookup).toHaveLength(7);
    expect(lookup[1]).toMatchObject({
      id: "50",
      url: "https://allgone.api.civicclerk.com/v1/Events/50",
      status: 404,
      body: "",
    });
    expect(lookup[0]).toMatchObject({ id: "1", status: 200, body: '{"id":1}' });
    expect(r.stdout).toContain(
      "sweep 1 civicclerk allgone: looked up 4: 4 gone, 0 still open; " +
        "2 past ones with an agenda or minutes kept\n",
    );
    expect(r.stdout).toContain("sweep 2 civicclerk oneopen: looked up 4: 3 gone, 1 still open");
    expect(totalsOf(r.stdout)).toMatchObject({
      ...{ lookedUp: 8, gone: 7, open: 1, kept: 4, withdrawn: 7, suspicious: 0, left: 0 },
    });
  }, 60_000);

  it("asks Legistar at its shared host, one robots file for all its clients", async () => {
    platform = "legistar";
    const r = await apply(["allgone", "oneopen"]);
    platform = "civicclerk";
    expect(r.code, r.stderr).toBe(0);
    const ids = ["1", "50", "51", "2", "52", "53", "3"];
    expect(portal()).toEqual([
      "webapi robots.txt",
      ...ids.map((x) => `allgone ${x}`),
      ...ids.map((x) => `oneopen ${x}`),
    ]);
    const lookup = asked[1]!.lookup as Record<string, unknown>[];
    expect(lookup[1]).toMatchObject({
      url: "https://webapi.legistar.com/v1/allgone/events/50",
      status: 404,
    });
    expect(totalsOf(r.stdout)).toMatchObject({ lookedUp: 8, gone: 7, open: 1, suspicious: 0 });
  }, 60_000);

  it("stops at a wall, an error, a robots rule or a control that does not open, and goes on", async () => {
    const r = await apply(["wall", "error", "norobots", "badcontrol", "allgone"]);
    expect(r.code, r.stderr).toBe(0);
    const why = ["wall_403", "http_500", "robots", "a listed meeting did not open (http_404)"];
    for (const [i, w] of why.entries())
      expect(r.stdout).toMatch(
        new RegExp(
          `sweep ${i + 1} .*: lookup of 4 meetings stopped: ${w.replace(/[()]/g, "\\$&")}`,
        ),
      );
    // Never asked again, and nothing after it on that portal.
    expect(portal().filter((l) => l.startsWith("wall"))).toEqual(
      ["robots.txt", "1", "50", "51"].map((x) => `wall ${x}`),
    );
    expect(portal().filter((l) => l.startsWith("norobots"))).toEqual(["norobots robots.txt"]);
    expect(portal().filter((l) => l.startsWith("badcontrol"))).toHaveLength(2);
    // Each is then posted plain, so the api holds it as before.
    expect(
      asked.filter((b) => !b.can_look_up && !b.lookup).map((b) => b.meeting_source_id),
    ).toEqual([1, 2, 3, 4]);
    expect(totalsOf(r.stdout)).toMatchObject({ suspicious: 4, gone: 4, failures: 0 });
  }, 60_000);

  it("settles no lookup when the platform refuses us: every source stays due", async () => {
    const r = await apply(["shuta", "shutb", "shutc", "allgone"]);
    expect(r.code, r.stderr).toBe(1);
    expect(new Set(portal().map((l) => l.split(" ")[0]))).toEqual(
      new Set(["shuta", "shutb", "shutc"]),
    );
    // Only the questions were posted, then one record for the platform: nothing held, nothing marked.
    expect(asked.filter((b) => b.meeting_source_id).every((b) => b.can_look_up === true)).toBe(
      true,
    );
    expect(asked.at(-1)).toMatchObject({ platform: "civicclerk", script: "meetings-load.mjs" });
    expect(r.stdout).toContain("4 sweeps not applied, out of time or refused: run it again");
    expect(totalsOf(r.stdout)).toMatchObject({ left: 4, suspicious: 0, refusedBy: ["civicclerk"] });
  }, 60_000);

  it("asks for nothing when the api holds too many or the source was asked again since", async () => {
    held[1] = {
      ...{ outcome: "skipped", reason: "suspicious", withdrawn: 0, unseen: 301, listed: 9 },
      overLookupCap: 301,
    };
    held[2] = { outcome: "skipped", reason: "newer_load", withdrawn: 0 };
    const r = await apply(["allgone", "allgone"]);
    delete held[1];
    delete held[2];
    expect(r.stdout).toContain("held by the 25% rule, 301 of 310 not listed\n");
    expect(r.stdout).toContain("301 are too many to look up\n");
    expect(r.stdout).toContain("not applied: the source was asked again since\n");
    expect(portal()).toEqual([]);
    expect(asked).toHaveLength(2);
  }, 60_000);

  it("posts the sweep plain when the api does not take the answers", async () => {
    refuse = true;
    const r = await apply(["allgone"]);
    refuse = false;
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/the api did not take the lookup: .*cover every held/);
    expect(asked).toHaveLength(3);
    expect(totalsOf(r.stdout)).toMatchObject({ suspicious: 1, gone: 0, failures: 0 });
  }, 60_000);

  it("resumes: neither a settled source nor one behind a wall is asked again", async () => {
    await apply(["wall", "allgone"]);
    writeFileSync(join(dir, "asked.txt"), "");
    asked.length = 0;
    const r = await apply(["wall", "allgone", "oneopen"], "--resume");
    expect(r.code, r.stderr).toBe(0);
    expect(new Set(portal().map((l) => l.split(" ")[0]))).toEqual(new Set(["oneopen"]));
    expect(asked.every((b) => b.meeting_source_id === 3)).toBe(true);
    expect(r.stdout).toContain("skipped 2 sweeps");
    // The next week's sweep of an unchanged listing has the same snapshot, and is not skipped.
    day = "2026-12-29";
    asked.length = 0;
    await apply(["allgone"], "--resume");
    day = "2026-12-22";
    expect(asked).toHaveLength(2);
  }, 60_000);

  it("posts nothing when time runs out, and says to run it again", async () => {
    const r = await apply(["slow", "allgone"], "--max-minutes", "0.1");
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("out of time to look up 4 meetings: nothing marked, run it again");
    expect(r.stdout).toContain("2 sweeps not applied, out of time: run it again\n");
    expect(asked).toEqual([expect.objectContaining({ meeting_source_id: 1, can_look_up: true })]);
    expect(totalsOf(r.stdout)).toMatchObject({ left: 2, gone: 0, withdrawn: 0 });
  }, 60_000);

  it("does the same in a live load; a source out of time is left, not read whole", async () => {
    writeFileSync(join(dir, "s.tsv"), "1\tcivicclerk\tallgone\n2\tcivicclerk\tslow");
    const r = await load(["--sources", "s.tsv"]);
    expect(r.code, r.stderr).toBe(0);
    expect(totalsOf(r.stdout)).toMatchObject({ complete: 2, gone: 8, left: 0 });
    asked.length = 0;
    writeFileSync(join(dir, "s.tsv"), "2\tcivicclerk\tslow");
    // 9 seconds, polite waits counted: time to start and read the listing on a busy runner (6 were
    // not always enough), not to ask its four look-ups, 2 s apart.
    const cut = await load(["--sources", "s.tsv", "--max-minutes", "0.15"]);
    expect(totalsOf(cut.stdout)).toMatchObject({ complete: 0, gone: 0, left: 1 });
    expect(asked).toHaveLength(1);
    // A dry run says it is held, and looks nothing up.
    writeFileSync(join(dir, "asked.txt"), "");
    await load(["--sources", "s.tsv", "--sweep-dry-run", join(dir, "dry.jsonl")]);
    expect(portal()).toEqual(["slow robots.txt", "slow Events"]);
  }, 60_000);
});

describe("meetings-reload.mjs, with meetings-load.mjs --due under it", { timeout: 30_000 }, () => {
  let api: Server;
  let port = 0;
  let busy = false;
  let due: Record<string, unknown>[] = [];
  /** The sites POST /admin/sites/refusing names; null: it fails. */
  let closed: string[] | null = [];
  /** Look-ups that fail with a 502 before one is answered. */
  let hiccups = 0;
  const lookedUp: unknown[] = [];
  const posted: { path: string; body: Record<string, unknown> }[] = [];
  const preload = join(TREE, "fake-reload.mjs");
  const log = join(TREE, "reload.log");
  const source = (id: number, tenant: string, more: Record<string, unknown> = {}) => ({
    id,
    governmentId: `g${id}`,
    platform: "civicclerk",
    tenant,
    lastComplete: "2026-12-10",
    since: "2026-11-22",
    full: false,
    failing: false,
    ...more,
  });

  beforeAll(async () => {
    // Every city lists two pages of one meeting; "broken" answers its second page with a 500, and
    // the cities in FAKE_REFUSING refuse.
    writeFileSync(
      preload,
      `${NO_WAITS}
       import { appendFileSync } from "node:fs";
       const real = globalThis.fetch;
       globalThis.fetch = async (url, init) => {
         const u = new URL(String(url));
         if (u.hostname === "127.0.0.1") return real(url, init);
         appendFileSync(process.env.FAKE_LOG, u.href + "\\n");
         const denied = () => new Response("<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD></HTML>", { status: 403 });
         const oneHost = u.hostname === "webapi.legistar.com";
         if (oneHost && process.env.FAKE_REFUSING === "robots") return denied();
         const to = { "into.example": "https://webapi.legistar.com/v1/shut/events", "webapi.legistar.com": "https://elsewhere.example/x" }[u.hostname];
         if (to && process.env.FAKE_REFUSING === "elsewhere" && u.pathname !== "/robots.txt") return Response.redirect(to, 302);
         if (u.hostname.startsWith("private") && u.pathname === "/robots.txt") return new Response("no", { status: 403 });
         if (u.hostname.startsWith("kept")) return Response.redirect("https://vendor.example/" + u.hostname + "/robots.txt", 302);
         if (u.hostname === "vendor.example") return denied();
         if (u.hostname === "moved.example") return Response.redirect("https://shut.example/robots.txt", 302);
         if (u.pathname === "/robots.txt") return new Response("", { status: 404 });
         const city = oneHost ? u.pathname.split("/")[2] : u.hostname.split(".")[0];
         if (oneHost && !process.env.FAKE_REFUSING.split(",").includes(city)) return Response.json([]);
         if (process.env.FAKE_REFUSING.split(",").includes(city)) return new Response("Access Denied", { status: 403 });
         if (city === "endless" && u.href.includes("2025-12-22")) {
           const more = new URL(u);
           more.searchParams.set("$skip", String(Number(u.searchParams.get("$skip") ?? 0) + 15));
           return Response.json({ value: [], "@odata.nextLink": more.href });
         }
         const second = u.searchParams.has("$skip");
         if (second && city === "broken") return new Response("oops", { status: 500 });
         const next = new URL(u);
         next.searchParams.set("$skip", "15");
         return Response.json({ value: [], ...(second ? {} : { "@odata.nextLink": next.href }) });
       };`,
    );
    api = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      let text = "";
      req.on("data", (d: Buffer) => (text += d.toString()));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        const path = req.url ?? "";
        const answer = () => {
          if (path.includes("/busy"))
            return { busy, last: busy ? { ranAt: "2026-12-22T19:17:00.000Z" } : null, minutes: 5 };
          if (path.includes("/late")) return { sources: 9, late: 4 };
          if (path.startsWith("/admin/meetings/sources?")) {
            const q = new URL(path, "http://x").searchParams;
            const [from, size] = [Number(q.get("offset")), Number(q.get("limit"))];
            const items = due.slice(from, from + size);
            return { items, next_offset: items.length === size ? from + size : null };
          }
          if (path.includes("/due")) return { items: due, next_after_id: null };
          if (path === "/admin/sites/refusing") {
            lookedUp.push((JSON.parse(text) as { government_ids: unknown }).government_ids);
            if (closed === null) res.statusCode = 400;
            if (hiccups-- > 0) {
              res.statusCode = 502;
              return { error: "x" };
            }
            return closed === null ? { error: "x" } : { sites: closed };
          }
          posted.push({ path, body: JSON.parse(text) as Record<string, unknown> });
          return path.endsWith("/responses")
            ? {
                outcome: "loaded",
                loadedAt: "2026-12-22T10:00:00.000Z",
                snapshotId: 9,
                nextUrl: null,
                listedIds: [String(posted.length)],
              }
            : posted.at(-1)!.body.dry_run === true
              ? { outcome: "would_sweep", withdrawn: 0, unseen: 1, undetailed: 0 }
              : { outcome: "swept", withdrawn: 1, undetailed: 0 };
        };
        res.end(JSON.stringify(answer()));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    port = (api.address() as AddressInfo).port;
  });
  beforeEach(() => {
    busy = false;
    due = [];
    closed = [];
    hiccups = 0;
    lookedUp.length = 0;
    posted.length = 0;
    writeFileSync(log, "");
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  const reload = (more: string[] = [], refusing = "") =>
    runNode([join(SCRIPTS, "meetings-reload.mjs"), ...more], TREE, {
      ...process.env,
      NODE_OPTIONS: `--import ${preload}`,
      NODE_USE_ENV_PROXY: "0",
      ADMIN_SECRET: "x",
      GAPMAP_API_URL: `http://127.0.0.1:${port}`,
      FAKE_LOG: log,
      FAKE_REFUSING: refusing,
    });
  const completes = () => posted.filter((p) => p.path.endsWith("/complete")).map((p) => p.body);
  const last = (stdout: string) => stdout.trim().split("\n").at(-1)!;

  it("reads each due source from its own day, the oldest first, and sweeps by all its pages' ids", async () => {
    due = [
      source(1, "newer"),
      source(2, "older", { lastComplete: "2026-12-09", since: "2025-12-22" }),
    ];
    const r = await reload();
    expect(r.stderr).not.toContain("Error");
    expect(r.code).toBe(0);
    expect(completes()).toMatchObject([
      { meeting_source_id: 2, since: "2025-12-22", listed_ids: ["1", "2"] },
      { meeting_source_id: 1, since: "2026-11-22", listed_ids: ["4", "5"] },
    ]);
    const asked = readFileSync(log, "utf8");
    expect(asked).toMatch(/older\.\S*2025-12-22/);
    expect(last(r.stdout)).toMatch(
      /^Meetings reload \S+: 2 due, 2 read whole, 0 left \|.* 2 withdrawn/,
    );
  });

  it("never sweeps a source whose later page failed: a part of the listing is not the listing", async () => {
    due = [source(1, "broken"), source(2, "fine")];
    const r = await reload();
    expect(completes().map((b) => b.meeting_source_id)).toEqual([2]);
    expect(last(r.stdout)).toContain("2 due, 1 read whole, 0 left");
  });

  it("resumes a sweep's dry run: keeps FILE and skips the sources saved in it", async () => {
    const file = join(TREE, "resumed-sweeps.jsonl");
    const ids = () =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(
          (l) => (JSON.parse(l) as { body: { meeting_source_id: number } }).body.meeting_source_id,
        );
    // "broken" is not read whole, so nothing is saved for it and it is asked again.
    due = [source(1, "one"), source(2, "broken")];
    await reload(["--sweep-dry-run", file]);
    expect(ids()).toEqual([1]);
    expect(completes()).toMatchObject([{ meeting_source_id: 1, dry_run: true }]);
    writeFileSync(log, "");
    due = [source(1, "one"), source(2, "broken"), source(3, "three")];
    const r = await reload(["--sweep-dry-run", file]);
    expect(ids()).toEqual([1, 3]);
    expect(readFileSync(log, "utf8")).not.toContain("one.");
    expect(last(r.stdout)).toContain("2 due, 1 read whole, 0 left");
  });

  it("sends no sweep of a listing longer than a load reads, and says so", async () => {
    due = [source(1, "endless", { since: "2025-12-22", full: true })];
    const r = await reload();
    expect(completes()).toEqual([]);
    expect(last(r.stdout)).toMatch(
      /^PROBLEM \(1 listings longer than a load reads\).* 0 read whole/,
    );
  });

  describe("an AgendaCenter whose site refused another reader of ours", () => {
    const own = (id: number, host: string, more: Record<string, unknown> = {}) =>
      source(id, `https://${host}`, { platform: "agendacenter", ...more });
    const asked = () => readFileSync(log, "utf8");

    it("is not asked, keeps its record, and is counted in the report without a PROBLEM", async () => {
      closed = ["shut.example", "elsewhere.example"];
      due = [
        own(1, "www.shut.example", { lastComplete: "2026-11-01" }),
        own(2, "open.example"),
        source(3, "city"),
      ];
      const r = await reload();
      expect(lookedUp).toEqual([["g1", "g2"]]);
      expect(asked()).not.toContain("shut.example");
      expect(asked()).toContain("https://open.example/AgendaCenter");
      expect(asked()).toContain("city.api.civicclerk.com");
      expect(posted.map((p) => p.body.meeting_source_id)).not.toContain(1);
      expect(last(r.stdout), r.stderr).toMatch(/^Meetings reload \S+: 2 due, 2 read whole, 0 left/);
      expect(last(r.stdout)).toContain(
        "not asked, the town's own site refused another of our readers: 1 |",
      );
      expect(r.code).toBe(0);
    });

    it("a closed site its robots.txt leads to is not asked either, and nothing is recorded", async () => {
      closed = ["shut.example"];
      due = [own(1, "moved.example")];
      const r = await reload();
      expect(asked().trim()).toBe("https://moved.example/robots.txt");
      expect(posted).toEqual([]);
      expect(last(r.stdout)).toContain("0 due, 0 read whole, 0 left");
      expect(last(r.stdout)).toContain("another of our readers: 1 |");
      expect(r.code).toBe(0);
    });

    it("a vendor that refuses one town's robots.txt is asked for no other's", async () => {
      due = [own(1, "kept1.example"), own(2, "kept2.example")];
      const r = await reload();
      expect(asked().match(/vendor\.example/g), r.stderr).toHaveLength(1);
      expect(posted.map((p) => p.path)).toEqual(["/admin/sites/refused"]);
      expect(refusals.sent).toEqual([]);
    });

    it("no site is asked when the look-up fails, and the report says PROBLEM", async () => {
      closed = null;
      due = [own(1, "open.example"), source(2, "city")];
      const r = await reload();
      expect(asked()).toBe("");
      expect(last(r.stdout)).toMatch(/^PROBLEM/);
      expect(r.code).toBe(1);
    });

    it("a passing fault of our api does not end the run", async () => {
      hiccups = 1;
      due = [source(1, "city"), own(2, "open.example")];
      const r = await reload();
      expect(lookedUp).toHaveLength(2);
      expect(last(r.stdout), r.stderr).toMatch(/^Meetings reload \S+: 2 due, 2 read whole/);
    });

    it("no site is asked when an older api does not say whose the sources are", async () => {
      due = [own(1, "open.example", { governmentId: undefined })];
      const r = await reload();
      expect(asked()).toBe("");
      expect(last(r.stdout)).toMatch(/^PROBLEM/);
    });

    it("--limit counts the sources that may be asked", async () => {
      closed = ["shut1.example", "shut2.example"];
      due = ["shut1", "shut2", "open1", "open2"].map((h, i) => own(i + 1, `${h}.example`));
      const loader = [join(SCRIPTS, "meetings-load.mjs"), "--platform", "agendacenter"];
      const r = await runNode([...loader, "--limit", "1"], TREE, {
        NODE_OPTIONS: `--import ${preload}`,
        ADMIN_SECRET: "x",
        GAPMAP_API_URL: `http://127.0.0.1:${port}`,
        FAKE_LOG: log,
        FAKE_REFUSING: "",
      });
      expect(r.stdout, r.stderr).toContain("2 AgendaCenter sources not asked");
      expect(asked()).toContain("https://open1.example/AgendaCenter");
      expect(asked()).not.toMatch(/shut|open2/);
    });

    it("the vendors' platforms go by their own rule: no look-up", async () => {
      closed = ["city.api.civicclerk.com"];
      due = [source(1, "city")];
      const r = await reload();
      expect(lookedUp).toEqual([]);
      expect(last(r.stdout), r.stderr).toContain("1 due, 1 read whole, 0 left");
      expect(last(r.stdout)).not.toContain("another of our readers");
    });

    it("is left out of a load from a file too, by the government its line names", async () => {
      closed = ["shut.example"];
      const file = join(TREE, "own-sources.tsv");
      writeFileSync(
        file,
        "1\tagendacenter\thttps://shut.example\tg1\n2\tagendacenter\thttps://open.example\n",
      );
      const r = await runNode([join(SCRIPTS, "meetings-load.mjs"), "--sources", file], TREE, {
        NODE_OPTIONS: `--import ${preload}`,
        ADMIN_SECRET: "x",
        GAPMAP_API_URL: `http://127.0.0.1:${port}`,
        FAKE_LOG: log,
        FAKE_REFUSING: "",
      });
      expect(lookedUp).toEqual([["g1"]]);
      expect(asked()).not.toContain("shut.example");
      expect(asked()).toContain("https://open.example/AgendaCenter");
      expect(r.stdout, r.stderr).toContain("1 AgendaCenter sources not asked");
      expect(r.stderr).toContain("1 AgendaCenter lines without a government id");
    });
  });

  describe("other readers", () => {
    const script = (name: string, args: string[], refusing: string) =>
      runNode([join(SCRIPTS, name), ...args], TREE, {
        ...process.env,
        NODE_OPTIONS: `--import ${preload}`,
        NODE_USE_ENV_PROXY: "0",
        ADMIN_SECRET: "x",
        GAPMAP_API_URL: `http://127.0.0.1:${port}`,
        FAKE_LOG: log,
        FAKE_REFUSING: refusing,
      });
    const urls = ["shut", "fine", "no"].map((c) => `https://webapi.legistar.com/v1/${c}/events/1`);
    const outcomes = (stdout: string) =>
      stdout.split("\n").flatMap((l) => (l.includes("\thttps://") ? [l.split("\t")[0]] : []));

    it("a hand check asks no client that refused before, and writes a new refusal down", async () => {
      const dir = join(TREE, "check");
      refusals.clients = [{ platform: "legistar", client: "shut", until: "2027-01-22" }];
      const args = ["--out", dir, "--stops", join(TREE, "stops-1"), ...urls];
      const r = await script("check-fetch.mjs", args, "no");
      expect(outcomes(r.stdout)).toEqual(["host_stopped", "fetched", "wall_403"]);
      expect(readFileSync(log, "utf8")).not.toContain("/shut/");
      expect(refusals.sent).toMatchObject([
        { client: "no", reason: "wall_403", script: "check-fetch.mjs" },
      ]);
      expect(posted).toEqual([]);
    });

    it("a hand check records a refused robots.txt for the whole host, once", async () => {
      const args = ["--out", join(TREE, "check"), "--stops", join(TREE, "stops-2"), ...urls];
      const r = await script("check-fetch.mjs", args, "robots");
      expect(outcomes(r.stdout)).toEqual(["host_stopped", "host_stopped", "host_stopped"]);
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
      expect(refusals.sent).toEqual([]);
      expect(posted).toMatchObject([
        { path: "/admin/meetings/platform-refusal", body: { platform: "legistar" } },
      ]);
    });

    it("a hand check minds redirects: into the shared host, and out of it to a site that refuses", async () => {
      refusals.clients = [{ platform: "legistar", client: "shut", until: "2027-01-22" }];
      const args = ["--out", join(TREE, "check"), "--stops", join(TREE, "stops-3")];
      const r = await script(
        "check-fetch.mjs",
        [...args, "https://into.example/x", "https://webapi.legistar.com/v1/out/events"],
        "elsewhere",
      );
      expect(outcomes(r.stdout)).toEqual(["host_stopped", "wall_403"]);
      expect(readFileSync(log, "utf8")).not.toContain("/shut/");
      expect(refusals.sent).toEqual([]);
      // The site that refused is closed to every reader, not Legistar.
      expect(posted).toEqual([
        { path: "/admin/sites/refused", body: { url: "https://elsewhere.example/x", status: 403 } },
      ]);
    });

    it("a hand check minds AgendaCenter sites: who refused before, and a new refusal", async () => {
      refusals.clients = [
        { platform: "agendacenter", client: "shut.example", until: "2027-01-22" },
      ];
      const args = ["--out", join(TREE, "check"), "--stops", join(TREE, "stops-5")];
      const pages = ["https://www.shut.example", "https://private.example", "https://no.example"];
      const r = await script(
        "check-fetch.mjs",
        [...args, ...pages.map((o) => `${o}/AgendaCenter/ViewFile/Agenda/_1`), `${pages[0]}/clerk`],
        "no",
      );
      // Its other pages are not its AgendaCenter.
      expect(outcomes(r.stdout)).toEqual(["host_stopped", "host_stopped", "wall_403", "fetched"]);
      expect(refusals.sent).toMatchObject([
        { platform: "agendacenter", client: "https://private.example", reason: "robots_wall_403" },
        { platform: "agendacenter", client: "https://no.example", reason: "wall_403" },
      ]);
    });

    it("a hand check never takes scattered refusals of AgendaCenter sites for the platform's", async () => {
      const args = ["--out", join(TREE, "check"), "--stops", join(TREE, "stops-6")];
      const sites = ["r1", "ok1", "r2", "ok2", "r3", "ok3", "r4"];
      const r = await script(
        "check-fetch.mjs",
        [...args, ...sites.map((c) => `https://${c}.example/AgendaCenter/ViewFile/Agenda/_1`)],
        "r1,r2,r3,r4",
      );
      expect(outcomes(r.stdout), r.stderr).toEqual(
        sites.map((c) => (c.startsWith("r") ? "wall_403" : "fetched")),
      );
      expect(refusals.sent).toHaveLength(4);
      expect(posted.filter((p) => p.path.endsWith("/platform-refusal"))).toEqual([]);
    });

    it("a hand check goes on with other hosts when our api cannot say who refused", async () => {
      // An api older than the script.
      const old = createServer((req, res) => {
        const knows = req.url === "/admin/sites/refusing";
        res.statusCode = knows ? 200 : 404;
        res.end(knows ? '{"sites":[]}' : "{}");
      });
      await new Promise<void>((r) => old.listen(0, "127.0.0.1", r));
      const args = ["--out", join(TREE, "check"), "--stops", join(TREE, "stops-4")];
      const r = await runNode(
        [join(SCRIPTS, "check-fetch.mjs"), ...args, urls[1]!, "https://ok.example/p"],
        TREE,
        {
          NODE_OPTIONS: `--import ${preload}`,
          ADMIN_SECRET: "x",
          GAPMAP_API_URL: `http://127.0.0.1:${(old.address() as AddressInfo).port}`,
          FAKE_LOG: log,
          FAKE_REFUSING: "",
        },
      );
      old.close();
      expect(outcomes(r.stdout)).toEqual(["host_stopped", "fetched"]);
      expect(r.code).toBe(1);
      expect(readFileSync(log, "utf8")).not.toContain("legistar");
    });

    it("officials-terms does not run beside another reader", async () => {
      const db = markers().db;
      const run = { runId: "11111111-1111-4111-8111-111111111111", script: "other.mjs" };
      await holdRunMarker(db, run, new Date());
      const r = await script("officials-terms.mjs", ["--all"], "");
      await endRunMarker(db, run.runId, new Date());
      expect(r.code).toBe(3);
      expect(readFileSync(log, "utf8")).toBe("");
    });
  });

  it("stops at three clients refusing in a row, not counting those that refused before", async () => {
    const cities = ["a", "b", "c", "d", "e", "f"];
    due = cities.map((c, i) => source(i + 1, c, { failing: true }));
    const known = await reload([], cities.join(","));
    expect(last(known.stdout)).not.toContain("refused");
    // Nothing answered after them, so nothing is recorded against them either.
    expect(posted).toEqual([]);
    due = [...cities.map((c, i) => source(i + 1, c)), source(9, "waiting")];
    writeFileSync(log, "");
    const r = await reload([], cities.join(","));
    expect(r.code).toBe(1);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(civicclerk refused us; stopped asking/);
    expect(last(r.stdout)).toContain("7 due, 0 read whole, 7 left");
    expect(readFileSync(log, "utf8")).not.toContain("//d.");
    expect(posted).toEqual([
      {
        path: "/admin/meetings/platform-refusal",
        body: {
          platform: "civicclerk",
          script: "meetings-load.mjs",
          // The two oldest, then the one read most recently after the last ("waiting").
          refusals: ["a", "b", "f"].map((tenant) => ({ tenant, reason: "wall_403" })),
        },
      },
    ]);
  });

  it("a refused robots.txt stops Legistar at once, and the others go on", async () => {
    due = [
      ...["a", "b", "c", "d"].map((c, i) => source(i + 1, c, { platform: "legistar" })),
      source(9, "fine"),
    ];
    const r = await reload([], "robots");
    expect(r.code).toBe(1);
    const asked = readFileSync(log, "utf8").trim().split("\n");
    expect(asked.filter((l) => l.includes("legistar"))).toHaveLength(1);
    expect(r.stdout).toMatch(/^PROBLEM legistar refused us \(a robots_wall_403\)/m);
    expect(refusals.sent).toEqual([]);
    expect(r.stdout).toMatch(/^robots.txt answers .*"legistar 403":1/m);
    expect(last(r.stdout)).toContain("5 due, 1 read whole, 4 left");
    // No legistar source is posted about: no failure, no sweep.
    expect(posted.filter((p) => Number(p.body.meeting_source_id) < 9)).toEqual([]);
    expect(posted.filter((p) => p.path.endsWith("/platform-refusal"))).toHaveLength(1);
  });

  it("writes a Legistar client's refusal down at once and leaves alone who refused before", async () => {
    refusals.clients = [{ platform: "legistar", client: "before", until: "2027-01-01" }];
    due = ["Before", "shut", "good"].map((c, i) => source(i + 1, c, { platform: "legistar" }));
    const r = await reload([], "shut");
    const asked = readFileSync(log, "utf8").trim().split("\n");
    expect(asked.join(" ")).not.toMatch(/before/i);
    expect(
      asked.filter((l) => l.includes("/shut/")),
      r.stderr,
    ).toHaveLength(1);
    expect(asked.some((l) => l.includes("/good/"))).toBe(true);
    expect(refusals.sent).toEqual([
      ...[
        { platform: "legistar", client: "shut", reason: "wall_403", script: "meetings-load.mjs" },
      ],
    ]);
  });

  it("goes on when clients that refused last time refuse again", async () => {
    const old = ["a", "b", "c", "d", "e", "f"];
    refusals.again = old.map((client) => ({ platform: "legistar", client }));
    due = [...old, "good"].map((c, i) => source(i + 1, c, { platform: "legistar" }));
    const r = await reload([], old.join(","));
    expect(readFileSync(log, "utf8"), r.stderr).toContain("/good/");
    expect(refusals.sent.map((s) => s["client"]).sort()).toEqual(old);
    expect(posted.filter((p) => p.path.endsWith("/platform-refusal"))).toEqual([]);
  });

  it("asks nothing of Legistar while its last refusal of all is fresh", async () => {
    refusals.closed = [{ platform: "legistar", until: "2027-01-01" }];
    due = [source(1, "good", { platform: "legistar" }), source(9, "fine")];
    const r = await reload([], "");
    expect(readFileSync(log, "utf8")).not.toContain("legistar");
    expect(readFileSync(log, "utf8")).toContain("fine");
    expect(
      posted.filter((p) => p.path.endsWith("/platform-refusal")),
      r.stderr,
    ).toEqual([]);
  });

  it("asks nothing of a vendor's host whose robots.txt is a 403; nor of an AgendaCenter site's", async () => {
    due = [
      source(1, "private"),
      source(2, "fine", { lastComplete: "2026-12-11" }),
      source(3, "https://private.example.gov", { platform: "agendacenter" }),
      source(4, "https://open.example.gov", { platform: "agendacenter" }),
    ];
    const r = await reload();
    const asked = readFileSync(log, "utf8").trim().split("\n");
    expect(asked.filter((l) => l.includes("//private.api"))).toHaveLength(1);
    expect(
      posted
        .filter((p) => p.body.failure === "wall_403")
        .map((p) => p.body.meeting_source_id)
        .sort(),
    ).toEqual([1, 3]);
    // Asked for its robots.txt only, and written down at once.
    expect(asked.filter((l) => l.includes("//private.example.gov"))).toHaveLength(1);
    expect(refusals.sent, r.stderr).toEqual([
      ...[{ platform: "agendacenter", client: "https://private.example.gov" }].map((c) => ({
        ...{ ...c, reason: "robots_wall_403", script: "meetings-load.mjs" },
      })),
    ]);
  });

  it("asks no AgendaCenter site that refused before, www or not", async () => {
    refusals.clients = [
      { platform: "agendacenter", client: "shut.example.gov", until: "2027-01-01" },
    ];
    due = ["https://www.shut.example.gov", "https://open.example.gov"].map((t, i) =>
      source(i + 1, t, { platform: "agendacenter" }),
    );
    const r = await reload();
    const asked = readFileSync(log, "utf8");
    expect(asked, r.stderr).toContain("open.example.gov");
    expect(asked).not.toContain("shut.example.gov");
  });

  it("records one city's own refusal once another city answers", async () => {
    due = [source(1, "shut", { lastComplete: "2026-12-01" }), source(2, "fine")];
    const r = await reload([], "shut");
    expect(last(r.stdout)).toContain("2 due, 1 read whole, 0 left");
    expect(posted.filter((p) => p.body.failure)).toMatchObject([
      { body: { meeting_source_id: 1, failure: "wall_403" } },
    ]);
    expect(posted.some((p) => p.path.endsWith("/platform-refusal"))).toBe(false);
  });

  it("starts no source after its minutes, and leaves the rest due", async () => {
    due = [source(1, "one"), source(2, "two")];
    const r = await reload(["--max-minutes", "0.000001"]);
    expect(last(r.stdout)).toContain("2 due, 0 read whole, 2 left");
    expect(r.code).toBe(1); // a source of 2026-12-10 still waits
    expect(readFileSync(log, "utf8")).toBe("");
  });

  it("does not start beside another load, and --count asks no platform", async () => {
    due = [source(1, "one", { full: true })];
    const count = await reload(["--count"]);
    expect(count.stdout).toBe('due {"civicclerk":{"sources":1,"full":1,"oldest":"2026-12-10"}}\n');
    busy = true;
    expect((await reload()).code).toBe(3);
    expect((await reload(["--sweep-dry-run"])).code).toBe(2);
    expect((await reload(["--platform", "x"])).code).toBe(2);
    expect(readFileSync(log, "utf8")).toBe("");
    expect(posted).toEqual([]);
  });
});

describe("meetings-rediscover.mjs --scope stale", { timeout: 30_000 }, () => {
  const FLAGGED = 450;
  let api: Server;
  let apiBase = "";
  let asked: URLSearchParams[] = [];
  let routeMax = 5000;

  /** A government whose address the script refuses (`bad_url`), so no page is fetched. */
  const target = (i: number) => ({
    government_id: String(i),
    name: `Town ${i}`,
    state: "TX",
    population: 1,
    website_url: "not a url",
    sources: [],
    pages: [],
  });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

  beforeAll(async () => {
    api = createServer((req, res) => {
      if (req.url === "/admin/sites/refusing") return void res.end('{"sites":[]}');
      const q = new URL(req.url ?? "", "http://x").searchParams;
      asked.push(q);
      const offset = Number(q.get("offset") ?? "0");
      const end = Math.min(offset + Math.min(Number(q.get("limit")), routeMax), FLAGGED);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          items: Array.from({ length: end - offset }, (_, i) => target(offset + i)),
          next_offset: end < FLAGGED ? end : null,
        }),
      );
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    api.closeAllConnections();
    api.close();
  });
  beforeEach(() => {
    asked = [];
    routeMax = 5000;
  });

  async function scan(...args: string[]) {
    const out = join(mkdtempSync(join(TREE, "rediscover-")), "out.json");
    const r = await runNode(
      [join(SCRIPTS, "meetings-rediscover.mjs"), "--api", apiBase, "--out", out, ...args],
      TREE,
      { ADMIN_SECRET: "test-key" },
    );
    expect(r.code, r.stderr).toBe(0);
    const report = JSON.parse(readFileSync(out, "utf8")) as {
      next: unknown;
      results: { government_id: string }[];
    };
    return { next: report.next, ids: report.results.map((x) => Number(x.government_id)) };
  }

  it("reads the whole stale list in one call", async () => {
    expect(await scan()).toEqual({ next: null, ids: range(0, FLAGGED) });
    expect(asked).toHaveLength(1);
  });

  it("keeps --offset and --limit, and says where the next chunk starts", async () => {
    expect(await scan("--offset", "100", "--limit", "250")).toEqual({
      next: { offset: 350 },
      ids: range(100, 350),
    });
    expect(asked).toHaveLength(1);
  });

  it("still pages an api that lists fewer at a time (a deploy behind the script)", async () => {
    routeMax = 200;
    expect((await scan()).ids).toEqual(range(0, FLAGGED));
    expect(asked.map((q) => q.get("offset"))).toEqual(["0", "200", "400"]);
  });
});

describe(
  "meetings-link-sweep.mjs --urls: a recheck of published links",
  { timeout: 30_000 },
  () => {
    const asked: string[] = [];
    let server: Server;
    let port = 0;

    beforeAll(async () => {
      server = createServer((req, res) => {
        const host = (req.headers.host ?? "").split(":")[0]!;
        asked.push(`${host}${req.url}`);
        if (req.url === "/robots.txt") {
          res.statusCode = 404;
          res.end();
        } else if (req.url?.startsWith("/go")) {
          res.statusCode = 302;
          res.setHeader("location", `http://localhost:${port}/file${req.url}`);
          res.end();
        } else if (host === "localhost") {
          res.statusCode = 403;
          res.end("Forbidden");
        } else if (req.url === "/error.pdf") {
          res.statusCode = 500;
          res.end();
        } else {
          res.setHeader("content-type", "application/pdf");
          res.end("%PDF-1.4");
        }
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });

    const done = (stdout: string) =>
      JSON.parse(/^done (.*)$/m.exec(stdout)![1]!) as Record<string, unknown>;

    it("asks a refusing host no more, whichever link leads there, and records neither the wall nor a 500", async () => {
      const dir = mkdtempSync(join(tmpdir(), "sweep-"));
      const base = `http://127.0.0.1:${port}`;
      const urls = ["/go1", "/error.pdf", "/go2", "/live.pdf"].map((p) => base + p);
      writeFileSync(join(dir, "urls.json"), JSON.stringify(urls));
      const script = join(SCRIPTS, "meetings-link-sweep.mjs");
      const out = join(dir, "out.json");
      const r = await runNode(
        [script, "--urls", join(dir, "urls.json"), "--dry-run", "--out", out],
        dir,
      );
      expect(r.code, r.stderr).toBe(0);
      expect(done(r.stdout)).toMatchObject({ live: 1, refused: 1, notRecorded: 2 });
      const answers = JSON.parse(readFileSync(out, "utf8")) as { url: string; reason: string }[];
      expect(answers.map((a) => a.reason)).toEqual(["blocked_waf", "server_error", "ok"]);
      expect(asked.filter((a) => a.startsWith("localhost/file"))).toEqual(["localhost/file/go1"]);

      const again = await runNode([script, "--post", out, "--dry-run"], dir);
      expect(done(again.stdout)).toMatchObject({ notRecorded: 2, live: 0 });
    }, 60_000);

    it("wants exactly one of --state, --urls and --post", async () => {
      const r = await runNode(
        [join(SCRIPTS, "meetings-link-sweep.mjs"), "--state", "WI", "--urls", "x"],
        tmpdir(),
      );
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("exactly one of");
    }, 60_000);
  },
);
