// End-to-end checks of meetings-page-reread.mjs, as a child process against a local server that is
// both the api and the websites: no network and no admin key.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endRunMarker } from "../run-marker.js";
import { runNode, scriptRig } from "./script-run.js";

const { SCRIPTS, answersRunMarker, markers } = scriptRig();

describe("meetings-page-reread.mjs", { timeout: 30_000 }, () => {
  let server: Server;
  let port = 0;
  let dir = "";
  /** Links current rows wait for: an answer recorded for one takes it away, as the api does. */
  let waiting: string[] = [];
  /** Each call that took or kept the run marker. */
  let holders: { script: string; runId: string }[] = [];
  let postFails = false;
  let slow = false;
  let askedBefore: string[] = [];
  let found: string[] = [];
  let recorded: string[] = [];
  let asked: string[] = [];
  let writes: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/admin/run-marker")
        req.on("data", (d: Buffer) => {
          holders.push(JSON.parse(d.toString()) as { script: string; runId: string });
        });
      if (answersRunMarker(req, res)) return;
      const url = new URL(req.url!, "http://x");
      const json = (body: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(body));
      };
      if (url.pathname.startsWith("/admin/")) {
        let text = "";
        req.on("data", (d: Buffer) => (text += d.toString()));
        req.on("end", () => {
          if (req.method === "POST") writes.push(url.pathname);
          if (url.pathname === "/admin/meetings/reread")
            return json({ due: 1, send: [1], read: found.length > 0 ? [2] : [] });
          if (url.pathname === "/admin/essentials/requeue") return json({ requeued: 1 });
          if (url.pathname === "/admin/meetings/extract")
            return json({
              inserted: 1,
              byOutcome: { no_meetings: 0, no_evidence: 0 },
              locations: [{ new_links: found }],
            });
          if (url.pathname === "/admin/meetings/unchecked-links") {
            // Two pages, split in the middle.
            const half = Math.ceil(waiting.length / 2);
            const second = url.searchParams.get("gov") === "1";
            const links = second ? waiting.slice(half) : waiting.slice(0, half);
            return json({
              rows: links.map((u) => ({ government_id: second ? "2" : "1", urls: u.split(" ") })),
              asked: second ? askedBefore : [],
              next: second ? null : { gov: "1", id: 9 },
            });
          }
          if (url.pathname === "/admin/sites/refusing") return json({ sites: ["closed.example"] });
          if (url.pathname === "/admin/sites/refused") return json({ recorded: true });
          if (url.pathname === "/admin/meetings/link-checks") {
            if (postFails) {
              res.statusCode = 400;
              return json({ error: "no" });
            }
            const { checks } = JSON.parse(text) as { checks: { url: string }[] };
            recorded.push(...checks.map((c) => c.url));
            waiting = waiting.filter((u) => !recorded.includes(u));
            return json({ inserted: checks.length });
          }
          res.statusCode = 404;
          json({});
        });
        return;
      }
      if (req.url === "/robots.txt") res.statusCode = 404;
      else {
        asked.push(`http://${req.headers.host}${req.url}`);
        if (req.url === "/refused") res.statusCode = 403;
        else if (req.url === "/none") res.statusCode = 500;
        else if (slow) return void setTimeout(() => res.end(), 1_000);
        else res.setHeader("content-type", "application/pdf");
      }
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
    dir = mkdtempSync(join(tmpdir(), "page-reread-"));
    [waiting, askedBefore, found, recorded, asked, writes] = [[], [], [], [], [], []];
    holders = [];
    [postFails, slow] = [false, false];
    return () => rmSync(dir, { recursive: true, force: true });
  });

  const link = (n: number, path = "/a.pdf") => `http://127.0.0.${n}:${port}${path}`;
  const start = async (
    more: string[] = [],
    env: NodeJS.ProcessEnv = {},
    onStart?: Parameters<typeof runNode>[3],
  ) => {
    const r = await runNode(
      [
        join(SCRIPTS, "meetings-page-reread.mjs"),
        ...[...more, "--work", join(dir, "work"), "--api", `http://127.0.0.1:${port}`],
      ],
      dir,
      {
        ADMIN_SECRET: "k",
        // Twelve hours from now, so that the hour the tests run at does not matter.
        GAPMAP_NIGHT_STOP_UTC: `${(new Date().getUTCHours() + 12) % 24}:0`,
        ...env,
      },
      onStart,
    );
    const last = r.stdout.trim().split("\n").at(-1) ?? "";
    const json = /^(?:done|dry run) (\{.*\})$/.exec(last)?.[1];
    return { ...r, report: json ? (JSON.parse(json) as Record<string, unknown>) : null };
  };

  it("checks the new links and those earlier runs left, and not again once answered", async () => {
    found = [link(10, "/new.pdf")];
    waiting = [link(10), link(10, "/new.pdf"), link(11)];
    askedBefore = ["127.0.0.10", "127.0.0.11"];
    const r = await start();
    expect(r.code, r.stderr).toBe(0);
    expect([...recorded].sort()).toEqual([link(10), link(10, "/new.pdf"), link(11)].sort());
    const today = JSON.parse(readFileSync(join(dir, "work/urls.json"), "utf8")) as string[];
    expect(today[0]).toBe(link(10, "/new.pdf"));
    expect(r.report).toMatchObject({ sent: 1, new: 1, newLinks: 1, links: 3, left: 0 });
    expect(r.report).toMatchObject({ linkCheck: "ok" });

    [found, asked] = [[], []];
    const again = await start();
    expect(again.code, again.stderr).toBe(0);
    expect(again.report).toMatchObject({ links: 0, left: 0 });
    expect(asked).toEqual([]);
  });

  it("asks a link that said nothing again the next day, not the same day", async () => {
    waiting = [link(12, "/none")];
    for (const day of ["work", "work", "next"]) {
      const r = await start(["--work", join(dir, day)]);
      expect(r.code, r.stderr).toBe(0);
      expect(r.report).toMatchObject({ links: 1, left: 1 });
      expect(asked).toHaveLength(day === "next" ? 2 : 1);
    }
    expect(recorded).toEqual([]);
  });

  it("records a failed run's answers the next time without asking again", async () => {
    waiting = [link(16), link(17)];
    postFails = true;
    const r = await start();
    expect(r.code).toBe(1);
    expect(r.report).toMatchObject({ linkCheck: "exit 1", left: 2 });
    postFails = false;
    const again = await start();
    expect(again.code, again.stderr).toBe(0);
    expect(again.report).toMatchObject({ links: 2, left: 0 });
    expect([...recorded].sort()).toEqual([link(16), link(17)]);
    expect(asked).toHaveLength(2);
  });

  it("asks no site any more once it is stopped", async () => {
    waiting = Array.from({ length: 30 }, (_, i) => link(18, `/${i}.pdf`));
    askedBefore = ["127.0.0.18"];
    slow = true;
    const r = await start([], {}, (kill) => {
      const wait = setInterval(() => {
        if (asked.length === 0) return;
        clearInterval(wait);
        kill("SIGTERM");
      }, 20);
    });
    expect(r.code).toBe(143);
    const then = asked.length;
    await new Promise((done) => setTimeout(done, 3_500));
    expect(asked.length).toBeLessThanOrEqual(then + 1);
    // A stopped run's marker frees itself after some minutes: not waited for here.
    await endRunMarker(markers().db, holders[0]!.runId, new Date());
  });

  it("keeps the run marker while its links are asked", async () => {
    // By the rounds too, so that it is kept if the run that started them is killed.
    waiting = Array.from({ length: 4 }, (_, i) => link(19, `/${i}.pdf`));
    askedBefore = ["127.0.0.19"];
    slow = true;
    const r = await start([], { GAPMAP_RUN_MARKER_REFRESH_MS: "100" });
    expect(r.code, r.stderr).toBe(0);
    expect(recorded).toHaveLength(4);
    const by = (script: string) => holders.filter((h) => h.script === script).length;
    expect(by("meetings-page-reread.mjs")).toBeGreaterThan(5);
    expect(by("meetings-link-rounds.mjs")).toBeGreaterThan(5);
  });

  it("does nothing during the backup and the nightly export", async () => {
    waiting = [link(26)];
    const now = new Date();
    const r = await start([], {
      GAPMAP_NIGHT_STOP_UTC: `${now.getUTCHours()}:${now.getUTCMinutes()}`,
    });
    expect(r.code).toBe(5);
    expect([...asked, ...writes]).toEqual([]);
  });

  it("leaves out rows with a link on a site that refused us or a host the sweep never asks", async () => {
    // An address off this machine, or the script would not ask who refused us.
    const file = "https://drive.google.com/file/1";
    waiting = ["https://closed.example/a.pdf", file, `${link(27)} ${file}`, link(13)];
    const r = await start();
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "work/urls.json"), "utf8"))).toEqual([link(13)]);
    expect(asked).toEqual([link(13)]);
    expect(r.report).toMatchObject({ links: 1 });
  });

  it("ends well when five sites refuse, and asks nothing more that day", async () => {
    waiting = [20, 21, 22, 23, 24].map((n) => link(n, "/refused"));
    const r = await start(["--concurrency", "5"]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.report).toMatchObject({ linkCheck: "stopped: 5 sites refused us" });
    expect(existsSync(join(dir, "work/refusals.jsonl"))).toBe(true);
    [waiting, asked] = [[link(25)], []];
    const again = await start();
    expect(again.code, again.stderr).toBe(0);
    expect(again.report).toMatchObject({ linkCheck: "stopped: 5 sites refused us", left: 1 });
    expect(asked).toEqual([]);
  });

  it("a dry run counts the links and writes and asks nothing", async () => {
    waiting = [link(14), link(15)];
    const r = await start(["--dry-run"]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.report).toMatchObject({ toSend: 1, links: 2 });
    expect([...asked, ...writes]).toEqual([]);
  });
});
