// End-to-end checks of meetings-link-rounds.mjs, as a child process against a local server that is
// both the api and the websites: no network and no admin key.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nextLinkRound } from "../meetings-links.js";
import { endRunMarker, holdRunMarker } from "../run-marker.js";
import { runNode, scriptRig } from "./script-run.js";

const { SCRIPTS, answersRunMarker, markers } = scriptRig();

describe("nextLinkRound", () => {
  const urls = (...links: string[]) => links.map((u) => `https://${u}`);
  const pending = urls("a/1", "a/2", "www.a/3", "b/1", "c/1", "b/1");
  const asked = new Set(["a", "b", "c"]);
  const o = { size: 9, perSite: 9, newSites: 2, asked };
  it("takes one link of each site first, few of one, and keeps the order of the rest", () => {
    expect(nextLinkRound(pending, { ...o, perSite: 2 })).toEqual({
      take: urls("a/1", "b/1", "c/1", "a/2"),
      rest: urls("www.a/3"),
    });
    expect(nextLinkRound(pending, { ...o, size: 2 }).take).toEqual(urls("a/1", "b/1"));
  });
  it("leaves out the sites another run is asking", () => {
    const { take, rest } = nextLinkRound(pending, { ...o, leaveOut: new Set(["a"]) });
    expect(take).toEqual(urls("b/1", "c/1"));
    expect(rest).toHaveLength(3);
  });
  it("spreads a few sites never asked before over the round, one link each", () => {
    const more = [...urls("n/1", "n/2", "m/1", "o/1"), ...pending];
    const { take, rest } = nextLinkRound(more, { ...o, size: 6 });
    expect(take).toEqual(urls("n/1", "a/1", "b/1", "m/1", "c/1", "a/2"));
    expect(rest).toEqual(urls("n/2", "o/1", "www.a/3"));
    expect(nextLinkRound(more, { ...o, asked: new Set() }).take).toEqual(urls("n/1", "m/1"));
  });
});

describe("meetings-link-rounds.mjs", { timeout: 30_000 }, () => {
  let otherRun = "";
  let server: Server;
  let port = 0;
  let dir = "";
  let posts: { url: string; reason: string }[][] = [];
  let asked: string[] = [];
  let busy = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (answersRunMarker(req, res)) return;
      if (req.url === "/admin/meetings/link-checks") {
        let text = "";
        req.on("data", (d: Buffer) => (text += d.toString()));
        req.on("end", () => {
          res.setHeader("content-type", "application/json");
          if (busy > 0) {
            busy--;
            res.statusCode = 503;
            res.end('{"error":"the database is busy","error_kind":"db_overloaded"}');
            return;
          }
          const { checks } = JSON.parse(text) as { checks: { url: string; reason: string }[] };
          posts.push(checks);
          res.end(JSON.stringify({ inserted: checks.length }));
        });
        return;
      }
      asked.push(`${req.headers.host!.split(":")[0]!}${req.url}`);
      if (req.url === "/robots.txt") res.statusCode = 404;
      else if (req.url === "/refused") res.statusCode = 403;
      else if (req.url === "/none") res.statusCode = 500;
      else if (req.url === "/challenge.pdf") {
        res.setHeader("content-type", "text/html");
        res.setHeader("cf-mitigated", "challenge");
        res.end("<title>One moment</title>");
        return;
      } else res.setHeader("content-type", "application/pdf");
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "link-rounds-"));
    posts = [];
    asked = [];
    busy = 0;
    otherRun = randomUUID();
    return async () => {
      await endRunMarker(markers().db, otherRun, new Date());
      rmSync(dir, { recursive: true, force: true });
    };
  });

  const link = (n: number, path = "/a.pdf") => `http://127.0.0.${n}:${port}${path}`;
  /** Twelve hours from now, so that the hour the tests run at does not matter. */
  const later = () => `${(new Date().getUTCHours() + 12) % 24}:0`;
  const start = (urls: string[], more: string[] = [], env: NodeJS.ProcessEnv = {}) => {
    writeFileSync(join(dir, "urls.json"), JSON.stringify(urls));
    return runNode(
      [
        join(SCRIPTS, "meetings-link-rounds.mjs"),
        ...["--urls", join(dir, "urls.json"), "--work", join(dir, "work")],
        ...["--api", `http://127.0.0.1:${port}`, ...more],
      ],
      dir,
      {
        ADMIN_SECRET: "k",
        GAPMAP_BUSY_PAUSE_MS: "20",
        GAPMAP_MARKER_WAIT_MS: "200",
        GAPMAP_NIGHT_STOP_UTC: later(),
        ...env,
      },
    );
  };
  const left = () =>
    (JSON.parse(readFileSync(join(dir, "work/state.json"), "utf8")) as { pending: string[] })
      .pending;
  const recorded = () => posts.flat().map((c) => c.url);
  const other = (script: string) =>
    holdRunMarker(markers().db, { runId: otherRun, script }, new Date());

  it("asks in rounds, records each, and leaves out what says nothing new and the busy sites", async () => {
    writeFileSync(join(dir, "busy.json"), JSON.stringify(["127.0.0.13"]));
    const r = await start(
      [link(10), link(11, "/none"), link(12), link(13)],
      ["--round", "2", "--leave-out", join(dir, "busy.json")],
    );
    expect(r.code, r.stderr).toBe(0);
    expect(recorded()).toEqual([link(10), link(12)]);
    expect(posts).toHaveLength(2);
    expect(left()).toEqual([link(13)]);
    expect(asked.filter((a) => a.startsWith("127.0.0.13"))).toEqual([]);
    expect(await other("another.mjs")).toMatchObject({ held: true });
  });

  it("keeps the proof of each refusal: marker, size, WAF header and page", async () => {
    const r = await start([link(20, "/challenge.pdf"), link(21, "/refused"), link(22)]);
    expect(r.code, r.stderr).toBe(0);
    const proof = readFileSync(join(dir, "work/refusals.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .sort((a, b) => String(a.url).localeCompare(String(b.url)));
    expect(proof).toMatchObject([
      {
        url: link(20, "/challenge.pdf"),
        http_status: 200,
        waf_action: "challenge",
        marker: "waf challenge",
        chars: 25,
        body: "<title>One moment</title>",
      },
      { url: link(21, "/refused"), http_status: 403, waf_action: null, marker: "status 403" },
    ]);
  });

  it("waits for another run's marker to record, and resumes a round that was not recorded", async () => {
    await other("meetings-load.mjs");
    const soon = new Date(Date.now() + 61_500).toISOString(); // no time for a round, some to record
    await start([link(14)], ["--stop-at", soon]);
    expect(posts).toEqual([]);
    const answer = {
      url: link(14),
      status: "live",
      reason: "ok",
      checked_at: new Date().toISOString(),
    };
    writeFileSync(join(dir, "work/round-1.json"), JSON.stringify([answer]));
    const waiting = await start([], ["--stop-at", new Date(Date.now() + 61_500).toISOString()]);
    expect(waiting.stderr).toContain("meetings-load.mjs has been running");
    expect(posts).toEqual([]);
    await endRunMarker(markers().db, otherRun, new Date());
    writeFileSync(join(dir, "work/state.json"), '{"pending":[]}');
    expect((await start([])).code).toBe(0);
    expect(recorded()).toEqual([link(14)]);
    expect(readdirSync(join(dir, "work"))).toContain("round-1.json.recorded");
  });

  it.each([
    ["agenda-items-load.mjs", 1],
    ["agenda-reread.mjs", 0],
  ])("beside %s it records %i rounds without the marker", async (script, rounds) => {
    await other(script);
    const run = start([link(15)], ["--beside-agenda-load"]);
    if (rounds === 0) {
      while (
        !existsSync(join(dir, "work")) ||
        !readdirSync(join(dir, "work")).some((f) => /^round-\d+\.json$/.test(f))
      )
        await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 1500));
      expect(posts).toHaveLength(0);
      await endRunMarker(markers().db, otherRun, new Date());
    }
    const r = await run;
    expect(r.code, r.stderr).toBe(0);
    expect(recorded()).toEqual([link(15)]);
    if (rounds === 1) expect(await other("x.mjs")).toMatchObject({ held: true });
  });

  it("only fetches while another run has the marker for hours, and records later in one go", async () => {
    await other("agenda-items-load.mjs");
    const rounds = () =>
      readdirSync(join(dir, "work")).filter((f) => /^round-\d+\.json(\.recorded)?$/.test(f));
    const urls = [link(10), link(11), link(12)];
    const fetched = await start(urls, ["--fetch-only", "--round", "2"]);
    expect(fetched.code).toBe(0);
    expect(fetched.stdout).toContain("0 links left; the answers wait");
    expect(rounds()).toHaveLength(2);
    const held = await start(urls, ["--record-only"]);
    expect(held.code).toBe(3);
    expect(posts).toEqual([]);
    await endRunMarker(markers().db, otherRun, new Date());
    asked = [];
    expect((await start(urls, ["--record-only"])).code).toBe(0);
    expect(asked).toEqual([]);
    expect(recorded().sort()).toEqual(urls);
    expect(rounds().every((f) => f.endsWith(".recorded"))).toBe(true);
    expect((await start(urls, ["--fetch-only", "--record-only"])).code).toBe(2);
  });

  it("logs every request by host, time and status, and nothing of the page or its address", async () => {
    const r = await start([link(23, "/a.pdf?name=Voss"), link(24, "/refused")]);
    expect(r.code, r.stderr).toBe(0);
    const day = new Date().toISOString().slice(0, 10);
    const text = readFileSync(join(dir, `work/requests-${day}.jsonl`), "utf8");
    const lines = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { n: string; host?: string; robots?: boolean; status?: number });
    const got = lines
      .filter((l) => l.host)
      .map((l) => [l.host, l.robots, lines.find((a) => a.n === l.n && !a.host)?.status]);
    expect(got.sort()).toEqual([
      [`127.0.0.23:${port}`, false, 200],
      [`127.0.0.23:${port}`, true, 404],
      [`127.0.0.24:${port}`, false, 403],
      [`127.0.0.24:${port}`, true, 404],
    ]);
    expect(got).toHaveLength(asked.length);
    expect(text).not.toMatch(/Voss|a\.pdf|admin/);
  });

  it("keeps the answers of a round that was stopped, and asks only its other links", async () => {
    mkdirSync(join(dir, "work"));
    const part = join(dir, "work/round-5.json.part.jsonl");
    const answer = { url: link(25), status: "live", reason: "ok", http_status: 200 };
    const full = { ...answer, final_url: link(25), content_type: null, checked_at: "2026-12-25" };
    writeFileSync(part, `${JSON.stringify(full)}\n{"url":"http://127.0.0.26`);
    const r = await start([link(25), link(26)]);
    expect(r.code, r.stderr).toBe(0);
    expect(asked.filter((a) => a.startsWith("127.0.0.25"))).toEqual([]);
    expect(recorded()).toEqual([link(25), link(26)]);
    expect(left()).toEqual([]);
    expect(readdirSync(join(dir, "work")).filter((f) => f.includes(".part"))).toEqual([]);
  });

  it("pauses while the database is busy and ends at the third time, losing nothing", async () => {
    busy = 2;
    expect((await start([link(16)])).code).toBe(0);
    expect(recorded()).toEqual([link(16)]);

    rmSync(join(dir, "work"), { recursive: true });
    posts = [];
    busy = 3;
    const r = await start([link(17), link(18)], ["--round", "1"]);
    expect(r.code, r.stderr).toBe(4);
    expect(r.stderr).toContain("busy (3 of 3)");
    expect(posts).toEqual([]);
    expect(left()).toEqual([link(18)]);
    expect((await start([])).code).toBe(0);
    expect(recorded()).toEqual([link(17), link(18)]);
  });

  it("asks a server no more after its second site refuses, and keeps its links for another day", async () => {
    const urls = [link(21), link(22), link(23, "/refused")];
    mkdirSync(join(dir, "work"));
    const file = join(dir, `work/servers-${new Date().toISOString().slice(0, 10)}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        refused: { "127.0.0.21": ["one.town", "two.town"], "127.0.0.23": ["one.town"] },
        links: [],
      }),
    );
    const r = await start(urls);
    expect(r.code, r.stderr).toBe(0);
    expect(asked.filter((a) => a.endsWith("a.pdf"))).toEqual(["127.0.0.22/a.pdf"]);
    expect(left()).toEqual([urls[0]]);
    const { refused } = JSON.parse(readFileSync(file, "utf8")) as { refused: object };
    expect(refused).toMatchObject({ "127.0.0.23": ["one.town", "127.0.0.23"] });
    asked = [];
    await start([]); // the same day: not asked again
    expect(asked).toEqual([]);
    expect(left()).toEqual([urls[0]]);
  });

  it("ends for the day when five sites refuse in one round", async () => {
    const urls = [41, 42, 43, 44, 45].map((n) => link(n, "/refused"));
    const more = [...urls, link(46), link(46, "/b.pdf")];
    const r = await start(more, ["--concurrency", "1"]);
    expect(r.code, r.stderr).toBe(7);
    expect(r.stderr).toContain("stopped: 5 sites refused us");
    expect(asked.filter((a) => a.startsWith("127.0.0.46"))).toEqual([]);
    expect(left().sort()).toEqual([link(46), link(46, "/b.pdf")]);
    asked = [];
    expect((await start([])).code).toBe(7);
    expect(asked).toEqual([]);
  });

  it("asks a site it never asked for one link, and for more once it has answered", async () => {
    const urls = [link(47), link(47, "/b.pdf"), link(48), link(48, "/b.pdf")];
    writeFileSync(join(dir, "asked.json"), JSON.stringify(["127.0.0.48"]));
    const r = await start(urls, ["--asked", join(dir, "asked.json")]);
    expect(r.code, r.stderr).toBe(0);
    expect(posts.map((p) => p.map((c) => c.url).sort())).toEqual([
      [link(47), link(48), link(48, "/b.pdf")],
      [link(47, "/b.pdf")],
    ]);
  });

  it("keeps the site's own time between two requests to it", async () => {
    const r = await start([link(49), link(49, "/b.pdf")], ["--new-sites", "1"], {
      GAPMAP_LINK_SITE_DELAY_MS: "4000",
    });
    expect(r.code, r.stderr).toBe(0);
    // Two rounds, each robots.txt and one link: 4 s in each, where the server's pace alone asks 2.
    expect(r.ms).toBeGreaterThan(8_000);
  });

  it("starts no round shortly before the night stop, whatever --stop-at says", async () => {
    const soon = new Date(Date.now() + 10 * 60_000);
    const r = await start([link(19)], ["--stop-at", "2099-01-01T00:00:00Z"], {
      GAPMAP_NIGHT_STOP_UTC: `${soon.getUTCHours()}:${soon.getUTCMinutes()}`,
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("1 links left");
    expect(asked).toEqual([]);
  });

  it("does not start during the backup and the nightly export", async () => {
    const ago = new Date(Date.now() - 180 * 60_000);
    const r = await start([link(20)], [], {
      GAPMAP_NIGHT_STOP_UTC: `${ago.getUTCHours()}:${ago.getUTCMinutes()}`,
    });
    expect(r.code).toBe(5);
    expect(r.stderr).toContain("not started");
    expect(asked).toEqual([]);
  });

  it("wants a list of links, a folder and a time it can read", async () => {
    const script = join(SCRIPTS, "meetings-link-rounds.mjs");
    expect((await runNode([script, "--work", dir], dir)).code).toBe(2);
    expect((await start([], ["--stop-at", "tonight"])).code).toBe(2);
    expect((await start([], ["--round", "0"])).code).toBe(2);
  });
});
