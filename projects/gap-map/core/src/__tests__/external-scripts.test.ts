// End-to-end checks of verify-external.mjs, its weekly run, the archive scripts and the roster pages.
// Run as child processes against a local server or stub children: no network and no admin key. Most
// of the time is the scripts' own polite waiting, so files run side by side: keep each well under
// the length of the longest one instead of adding to it.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { USER_AGENT } from "../polite-get.js";
import { runNode, scriptRig } from "./script-run.js";

const { TREE, SCRIPTS } = scriptRig();

describe(
  "verify-external.mjs: robots.txt first, on every hop; blocked pages never fetched",
  { timeout: 30_000 },
  () => {
    const servers: Server[] = [];
    const hits: Record<string, { url: string; ua: string | undefined }[]> = {
      a: [],
      b: [],
      c: [],
      d: [],
      e: [],
      f: [],
      g: [],
    };
    const reports: Record<string, unknown>[] = [];
    let apiPort = 0;
    const base: Record<string, string> = {};

    const listen = async (
      name: string,
      handler: (url: string) => [number, string, string?] | "hang up",
    ) => {
      const srv = createServer((req, res) => {
        hits[name]?.push({ url: req.url ?? "", ua: req.headers["user-agent"] });
        const answer = handler(req.url ?? "");
        if (answer === "hang up") {
          req.socket.destroy();
          return;
        }
        const [status, body, location] = answer;
        res.statusCode = status;
        if (location) res.setHeader("location", location);
        res.end(body);
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      servers.push(srv);
      return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    };

    beforeAll(async () => {
      base["b"] = await listen("b", (url) =>
        url === "/robots.txt" ? [503, "down"] : [200, "<title>B</title>"],
      );
      base["c"] = await listen("c", (url) =>
        url === "/robots.txt"
          ? [200, "User-agent: *\nCrawl-delay: 120\n"]
          : [200, "<title>C</title>"],
      );
      // e's robots.txt disallows everything; d's robots.txt redirects there (apex → www.).
      base["e"] = await listen("e", (url) =>
        url === "/robots.txt" ? [200, "User-agent: *\nDisallow: /\n"] : [200, "<title>E</title>"],
      );
      base["d"] = await listen("d", (url) =>
        url === "/robots.txt" ? [301, "", `${base["e"]}/robots.txt`] : [200, "<title>D</title>"],
      );
      base["f"] = await listen("f", (url) =>
        url === "/robots.txt" ? [429, "slow down"] : [200, "<title>F</title>"],
      );
      let gRobots = 0;
      base["g"] = await listen("g", (url) =>
        url === "/robots.txt" && gRobots++ === 0 ? "hang up" : [200, "<title>G</title>"],
      );
      base["a"] = await listen("a", (url) => {
        if (url === "/robots.txt") return [200, "User-agent: *\nDisallow: /private/\n"];
        if (url === "/moved") return [302, "", "/private/y"];
        if (url === "/cross") return [301, "", `${base["b"]}/home`];
        return [200, "<title>Township of A</title>"];
      });
      const items = [
        { id: 1, url: `${base["a"]}/home` },
        { id: 2, url: `${base["a"]}/private/x` },
        { id: 3, url: `${base["a"]}/moved` },
        { id: 4, url: `${base["a"]}/cross` },
        { id: 5, url: "http://127.0.0.1:9/" }, // nothing listens: no answer
        { id: 6, url: `${base["c"]}/` },
        { id: 7, url: `${base["d"]}/` }, // robots.txt redirects to a file that disallows all
        { id: 8, url: `${base["f"]}/` }, // robots.txt answers 429
        { id: 9, url: `${base["g"]}/one` }, // robots.txt hangs up once: no answer
        { id: 10, url: `${base["g"]}/two` }, // asked again, not taken from the first failure
      ].map((i) => ({ ...i, fetch_url: i.url, source: "census", government: "X", state: "IN" }));
      const api = createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/admin/sites/refusing") return void res.end('{"sites":[]}');
        if (req.url?.startsWith("/admin/websites/external-queue")) {
          const after = Number(new URL(req.url, "http://x").searchParams.get("after"));
          res.end(
            JSON.stringify(
              after === 0 ? { items, next_after: 10 } : { items: [], next_after: null },
            ),
          );
          return;
        }
        let body = "";
        req.on("data", (d: Buffer) => (body += d.toString()));
        req.on("end", () => {
          const r = JSON.parse(body) as { pages: unknown[] };
          reports.push(r);
          res.end(JSON.stringify({ checked: r.pages.length, websitesFound: 0, verdicts: {} }));
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      servers.push(api);
      apiPort = (api.address() as AddressInfo).port;
    });

    afterAll(() => {
      for (const s of servers) {
        s.closeAllConnections();
        s.close();
      }
    });

    it("reports disallowed, unreachable-robots and crawl-delay pages as blocked_by_robots", async () => {
      const r = await runNode(
        [
          join(SCRIPTS, "verify-external.mjs"),
          ...["--api", `http://127.0.0.1:${apiPort}`, "--concurrency", "1"],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
      );
      expect(r.code, r.stderr).toBe(0);
      // Disallowed URLs, directly or as a redirect hop, are never requested; robots.txt comes first.
      expect(hits["a"]!.map((h) => h.url)).toEqual(["/robots.txt", "/home", "/moved", "/cross"]);
      expect(hits["b"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
      expect(hits["c"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
      expect(hits["d"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
      expect(hits["e"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
      expect(hits["f"]!.map((h) => h.url)).toEqual(["/robots.txt"]);
      expect(hits["g"]!.map((h) => h.url)).toEqual(["/robots.txt", "/robots.txt", "/two"]);
      // Our real User-Agent, never a browser's.
      const uas = new Set(Object.values(hits).flatMap((h) => h.map((x) => x.ua)));
      expect([...uas]).toEqual([USER_AGENT]);
      const all = <T>(k: string) => reports.flatMap((x) => (x[k] as T[] | undefined) ?? []);
      expect(all<{ candidate_id: number; status: number }>("pages")).toEqual([
        expect.objectContaining({ candidate_id: 1, status: 200, final_url: `${base["a"]}/home` }),
        // A wall or a 429 in place of robots.txt is the site's refusal.
        expect.objectContaining({ candidate_id: 8, final_url: `${base["f"]}/`, body: "" }),
        expect.objectContaining({ candidate_id: 10, status: 200, final_url: `${base["g"]}/two` }),
      ]);
      expect(all<number>("no_answer")).toEqual([5, 9]);
      expect(all("blocked_by_robots")).toEqual([
        { candidate_id: 2, reason: "disallowed", blocked_url: `${base["a"]}/private/x` },
        { candidate_id: 3, reason: "disallowed", blocked_url: `${base["a"]}/private/y` },
        { candidate_id: 4, reason: "robots_unreachable", blocked_url: `${base["b"]}/home` },
        { candidate_id: 6, reason: "crawl_delay", blocked_url: `${base["c"]}/` },
        { candidate_id: 7, reason: "disallowed", blocked_url: `${base["d"]}/` },
      ]);
      expect(r.stdout).toMatch(/"blockedByRobots":5/);
    }, 60_000);
  },
);

describe(
  "verify-external.mjs --ids: only the listed candidates, walk stops past the last",
  { timeout: 30_000 },
  () => {
    const servers: Server[] = [];
    const siteHits: string[] = [];
    const queueAfters: number[] = [];
    const reports: { pages: { candidate_id: number }[] }[] = [];
    let apiPort = 0;

    beforeAll(async () => {
      const site = createServer((req, res) => {
        siteHits.push(req.url ?? "");
        res.statusCode = req.url === "/robots.txt" ? 404 : 200;
        res.end("<title>Township</title>");
      });
      await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
      servers.push(site);
      const siteBase = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
      // Queue ids 3..14, served six per page in id order like GET /admin/websites/external-queue.
      const queue = Array.from({ length: 12 }, (_, i) => i + 3).map((id) => ({
        id,
        url: `${siteBase}/c${id}`,
        fetch_url: `${siteBase}/c${id}`,
        source: "census",
        government: "X",
        state: "MN",
      }));
      const api = createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/admin/sites/refusing") return void res.end('{"sites":[]}');
        if (req.url?.startsWith("/admin/websites/external-queue")) {
          const after = Number(new URL(req.url, "http://x").searchParams.get("after"));
          queueAfters.push(after);
          const items = queue.filter((q) => q.id > after).slice(0, 6);
          res.end(JSON.stringify({ items, next_after: items.at(-1)?.id ?? null }));
          return;
        }
        let body = "";
        req.on("data", (d: Buffer) => (body += d.toString()));
        req.on("end", () => {
          const r = JSON.parse(body) as { pages: { candidate_id: number }[] };
          reports.push(r);
          res.end(JSON.stringify({ checked: r.pages.length, websitesFound: 0, verdicts: {} }));
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      servers.push(api);
      apiPort = (api.address() as AddressInfo).port;
    });

    afterAll(() => {
      for (const s of servers) {
        s.closeAllConnections();
        s.close();
      }
    });

    const run = (ids: string) =>
      runNode(
        [
          join(SCRIPTS, "verify-external.mjs"),
          ...["--api", `http://127.0.0.1:${apiPort}`, "--ids", ids],
        ],
        TREE,
        { ADMIN_SECRET: "test" },
      );
    const reset = () => {
      siteHits.length = 0;
      queueAfters.length = 0;
      reports.length = 0;
    };

    it("fetches only the listed ids, starts just below the lowest and stops past the highest", async () => {
      reset();
      const r = await run("7, 5,5");
      expect(r.code, r.stderr).toBe(0);
      expect(queueAfters).toEqual([4]); // ids 5..10 come back: 7 is covered, no second page
      expect(siteHits.filter((u) => u !== "/robots.txt")).toEqual(["/c5", "/c7"]);
      expect(reports.flatMap((x) => x.pages.map((p) => p.candidate_id))).toEqual([5, 7]);
      expect(r.stdout).not.toMatch(/not in the external queue/);
    }, 30_000);

    it("names listed ids the queue does not hold, and fetches nothing for them", async () => {
      reset();
      const r = await run("12,40");
      expect(r.code, r.stderr).toBe(0);
      expect(siteHits.filter((u) => u !== "/robots.txt")).toEqual(["/c12"]);
      expect(r.stdout).toMatch(/not in the external queue: 40/);
    }, 30_000);

    it.each(["", "5,x", "0", "-3", "1.5"])("rejects --ids %j before any request", async (ids) => {
      reset();
      const r = await run(ids);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/--ids/);
      expect(queueAfters).toEqual([]);
    });

    // A narrowing option that fails must stop the run, never widen it to the whole queue.
    it.each([[["--ids"]], [["--ids=5,7"]], [["--ids", "5", "--limit", "1"]]])(
      "exits 2 on %j before any request",
      async (extra) => {
        reset();
        const r = await runNode(
          [join(SCRIPTS, "verify-external.mjs"), "--api", `http://127.0.0.1:${apiPort}`, ...extra],
          TREE,
          { ADMIN_SECRET: "test" },
        );
        expect(r.code).toBe(2);
        expect(r.stderr).toMatch(/--ids/);
        expect(queueAfters).toEqual([]);
      },
    );
  },
);

describe(
  "datacenter-snapshots.mjs: archive only files whose sha256 matches",
  { timeout: 30_000 },
  () => {
    let api: Server;
    let port = 0;
    const calls: string[] = [];
    const parts = new Map<string, Buffer[]>();
    const stored = new Map<string, Buffer>();
    const begun: Record<string, unknown>[] = [];

    beforeAll(async () => {
      api = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        calls.push(`${req.method} ${url.pathname}`);
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks);
          res.setHeader("content-type", "application/json");
          if (url.pathname === "/admin/research-archive/begin") {
            const b = JSON.parse(body.toString()) as Record<string, unknown>;
            if (String(b.filename).startsWith("dddd")) {
              res.statusCode = 409;
              res.end(JSON.stringify({ error: "already stored" }));
              return;
            }
            begun.push(b);
            const key = `sources/${String(b.source)}/${String(b.fetched_at).slice(0, 10)}/${String(b.filename)}`;
            parts.set(key, []);
            res.end(JSON.stringify({ duplicate: false, r2Key: key, uploadId: "u1" }));
          } else if (url.pathname === "/admin/research-archive/part") {
            const key = url.searchParams.get("key")!;
            parts.get(key)!.push(body);
            const n = Number(url.searchParams.get("part"));
            res.end(JSON.stringify({ partNumber: n, etag: `e${n}` }));
          } else if (url.pathname === "/admin/research-archive/complete") {
            const b = JSON.parse(body.toString()) as { key: string };
            stored.set(b.key, Buffer.concat(parts.get(b.key)!));
            res.end(JSON.stringify({ snapshotId: 40 + stored.size, r2Key: b.key, bytes: 0 }));
          } else {
            res.statusCode = 404;
            res.end("{}");
          }
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      port = (api.address() as AddressInfo).port;
    });

    afterAll(() => {
      api.closeAllConnections();
      api.close();
    });

    it("verifies, uploads matches in parts, lists mismatches, and skips stored files on a re-run", async () => {
      const { createHash } = await import("node:crypto");
      const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
      const dir = mkdtempSync(join(tmpdir(), "dc-snapshots-"));
      const pdf = Buffer.from("%PDF-1.7 minutes, data center moratorium, 25 bytes+");
      const json = Buffer.from('{"MatterId":1}');
      const changed = Buffer.from("%PDF the agenda as it is now");
      const refused = Buffer.from("%PDF the api refuses this one");
      const id = (b: Buffer) => sha(b).slice(0, 16);
      const csv = [
        "snapshot_id,source_file,sha256,bytes,fetched_at,text_method",
        `${id(pdf)},"https://a.example/v1/File(fileId=1,plainText=false)",${sha(pdf)},${pdf.length},2026-12-02T18:00:00Z,pdftotext`,
        `${id(json)},https://webapi.example/v1/x/matters/1,${sha(json)},${json.length},2026-12-02T18:00:00Z,json`,
        `aaaaaaaaaaaaaaaa,https://b.example/agenda.pdf,${"a".repeat(64)},9,2026-12-02T18:00:00Z,pdftotext`,
        `bbbbbbbbbbbbbbbb,https://c.example/walled.pdf,${"b".repeat(64)},9,2026-12-02T18:00:00Z,pdftotext`,
        `cccccccccccccccc,https://d.example/never.pdf,${"c".repeat(64)},9,2026-12-02T18:00:00Z,pdftotext`,
        `dddddddddddddddd,https://e.example/refused.pdf,${sha(refused)},${refused.length},2026-12-02T18:00:00Z,pdftotext`,
      ].join("\n");
      writeFileSync(join(dir, "snapshots.csv"), `${csv}\n`);
      const fetchDir = join(dir, "fetch");
      cpSync(dir, fetchDir, { recursive: true, filter: () => false });
      spawnSync("mkdir", ["-p", fetchDir]);
      writeFileSync(join(fetchDir, "0.pdf"), pdf);
      writeFileSync(join(fetchDir, "1.json"), json);
      writeFileSync(join(fetchDir, "2.pdf"), changed);
      writeFileSync(join(fetchDir, "3.pdf"), refused);
      writeFileSync(
        join(fetchDir, "fetch.json"),
        JSON.stringify([
          {
            url: "https://a.example/v1/File(fileId=1,plainText=false)",
            outcome: "fetched",
            file: "0.pdf",
            contentType: "application/pdf",
          },
          {
            url: "https://webapi.example/v1/x/matters/1",
            outcome: "fetched",
            file: "1.json",
            contentType: "application/json; charset=utf-8",
          },
          {
            url: "https://b.example/agenda.pdf",
            outcome: "fetched",
            file: "2.pdf",
            contentType: "application/pdf",
          },
          { url: "https://c.example/walled.pdf", outcome: "wall_403" },
          {
            url: "https://e.example/refused.pdf",
            outcome: "fetched",
            file: "3.pdf",
            contentType: "application/pdf",
            fetchedAt: "2026-12-01T10:00:00.000Z",
          },
        ]),
      );
      const script = join(SCRIPTS, "datacenter-snapshots.mjs");
      const common = ["--pilot", dir, "--api", `http://127.0.0.1:${port}`];
      const verify = await runNode([script, "verify", fetchDir, ...common], dir);
      expect(verify.code, verify.stderr).toBe(0);
      expect(calls).toEqual([]); // verify never calls the api
      const small = await runNode(
        [script, "upload", fetchDir, ...common, "--max-file-bytes", "1"],
        dir,
        { ADMIN_SECRET: "test-key" },
      );
      expect(small.code, small.stderr).toBe(0);
      expect(calls).toEqual([]); // every file is over 1 byte: nothing is sent
      expect(small.stdout).toContain("stored=0/6");
      expect(readFileSync(join(dir, "archive.csv"), "utf8")).toContain(
        `,${sha(json)},${json.length},`,
      );
      expect(
        readFileSync(join(dir, "archive.csv"), "utf8").match(/,not stored: size\n/g),
      ).toHaveLength(3); // the three matches, each kept with its sha and bytes
      const named = await runNode(
        [script, "verify", fetchDir, ...common, "--max-file-bytes", "1", "--include", id(json)],
        dir,
      );
      expect(named.code, named.stderr).toBe(0);
      expect(
        readFileSync(join(dir, "archive.csv"), "utf8").match(/,not stored: size\n/g),
      ).toHaveLength(2); // --include keeps the named file in
      const up = await runNode([script, "upload", fetchDir, ...common, "--part-bytes", "8"], dir, {
        ADMIN_SECRET: "test-key",
      });
      expect(up.code, up.stderr).toBe(0);
      expect(up.stdout).toContain(
        '{"match":3,"mismatch":1,"wall_403":1,"not_fetched":1} stored=2/6',
      );

      // Only the two matching files were sent, byte for byte, the PDF in 8-byte parts.
      const day = new Date().toISOString().slice(0, 10);
      expect([...stored.keys()].sort()).toEqual(
        [
          `sources/datacenter_research/${day}/${id(json)}.json`,
          `sources/datacenter_research/${day}/${id(pdf)}.pdf`,
        ].sort(),
      );
      expect(stored.get(`sources/datacenter_research/${day}/${id(pdf)}.pdf`)).toEqual(pdf);
      expect(calls.filter((c) => c.endsWith("/part"))).toHaveLength(
        Math.ceil(pdf.length / 8) + Math.ceil(json.length / 8),
      );
      expect(begun.map((b) => b.source_url)).toContain(
        "https://a.example/v1/File(fileId=1,plainText=false)",
      );
      expect(begun.every((b) => b.source === "datacenter_research")).toBe(true);

      const archive = readFileSync(join(dir, "archive.csv"), "utf8").trim().split("\n");
      expect(archive[0]).toBe(
        "snapshot_id,outcome,fetched_sha256,fetched_bytes,fetched_at,r2_key,snapshot_row,note",
      );
      const byId = new Map(archive.slice(1).map((l) => [l.split(",")[0], l.split(",")]));
      expect(byId.get("aaaaaaaaaaaaaaaa")!.slice(1, 3)).toEqual(["mismatch", sha(changed)]);
      expect(byId.get("aaaaaaaaaaaaaaaa")![5]).toBe(""); // a mismatch gets no key
      expect(byId.get("bbbbbbbbbbbbbbbb")![1]).toBe("wall_403");
      expect(byId.get("cccccccccccccccc")![1]).toBe("not_fetched");
      expect(byId.get(id(pdf))![6]).toMatch(/^4[12]$/);
      // A refused begin is reported and the run goes on; fetch.json's fetchedAt dates the key.
      expect(up.stdout).toMatch(/failed\tdddddddddddddddd\t.*409/);
      expect(byId.get("dddddddddddddddd")!.slice(4, 7)).toEqual([
        "2026-12-01T10:00:00Z",
        "sources/datacenter_research/2026-12-01/dddddddddddddddd.pdf",
        "",
      ]);

      // A re-run stores nothing twice.
      const before = calls.length;
      const again = await runNode([script, "upload", fetchDir, ...common], dir, {
        ADMIN_SECRET: "test-key",
      });
      expect(again.code, again.stderr).toBe(0);
      // Only the refused file is tried again (one begin, refused again).
      expect(calls.slice(before)).toEqual(["POST /admin/research-archive/begin"]);
      expect(again.stdout).toContain("stored=2/6");

      // A later run over only some URLs (the large files) keeps every other row as it was.
      const partDir = join(dir, "part");
      spawnSync("mkdir", ["-p", partDir]);
      writeFileSync(join(partDir, "0.pdf"), refused);
      writeFileSync(
        join(partDir, "fetch.json"),
        JSON.stringify([
          {
            url: "https://e.example/refused.pdf",
            outcome: "fetched",
            file: "0.pdf",
            contentType: "application/pdf",
            fetchedAt: "2026-12-03T10:00:00.000Z",
          },
        ]),
      );
      const partial = await runNode([script, "verify", partDir, ...common], dir);
      expect(partial.code, partial.stderr).toBe(0);
      expect(partial.stdout).toContain(
        '{"match":3,"mismatch":1,"wall_403":1,"not_fetched":1} stored=2/6',
      );
      const kept = new Map(
        readFileSync(join(dir, "archive.csv"), "utf8")
          .trim()
          .split("\n")
          .slice(1)
          .map((l) => [l.split(",")[0], l.split(",")]),
      );
      expect(kept.get("aaaaaaaaaaaaaaaa")!.slice(1, 3)).toEqual(["mismatch", sha(changed)]);
      expect(kept.get("bbbbbbbbbbbbbbbb")![1]).toBe("wall_403");
      expect(kept.get(id(pdf))).toEqual(byId.get(id(pdf)));
      expect(kept.get("dddddddddddddddd")!.slice(4, 6)).toEqual([
        "2026-12-03T10:00:00Z",
        "sources/datacenter_research/2026-12-03/dddddddddddddddd.pdf",
      ]);
    }, 60_000);
  },
);

describe(
  "research-snapshots.mjs: one archive script for every research topic",
  { timeout: 30_000 },
  () => {
    let api: Server;
    let port = 0;
    const calls: string[] = [];
    const begun: Record<string, unknown>[] = [];
    const stored = new Map<string, Buffer>();

    beforeAll(async () => {
      const parts = new Map<string, Buffer[]>();
      api = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        calls.push(`${req.method} ${url.pathname}`);
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks);
          res.setHeader("content-type", "application/json");
          if (url.pathname === "/admin/research-archive/begin") {
            const b = JSON.parse(body.toString()) as Record<string, unknown>;
            begun.push(b);
            const key = `sources/${String(b.source)}/${String(b.fetched_at).slice(0, 10)}/${String(b.filename)}`;
            parts.set(key, []);
            res.end(JSON.stringify({ duplicate: false, r2Key: key, uploadId: "u1" }));
          } else if (url.pathname === "/admin/research-archive/part") {
            parts.get(url.searchParams.get("key")!)!.push(body);
            const n = Number(url.searchParams.get("part"));
            res.end(JSON.stringify({ partNumber: n, etag: `e${n}` }));
          } else if (url.pathname === "/admin/research-archive/complete") {
            const b = JSON.parse(body.toString()) as { key: string };
            stored.set(b.key, Buffer.concat(parts.get(b.key)!));
            res.end(JSON.stringify({ snapshotId: 70 + stored.size, r2Key: b.key, bytes: 0 }));
          } else {
            res.statusCode = 404;
            res.end("{}");
          }
        });
      });
      await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
      port = (api.address() as AddressInfo).port;
    });

    afterAll(() => {
      api.closeAllConnections();
      api.close();
    });

    /** A pilot folder with one PDF and one Legistar record, both fetched and matching. */
    async function pilot(prefix: string) {
      const { createHash } = await import("node:crypto");
      const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
      const dir = mkdtempSync(join(tmpdir(), prefix));
      const pdf = Buffer.from(`%PDF-1.7 ${prefix} tax abatement agreement`);
      const json = Buffer.from(`{"MatterId":2,"p":"${prefix}"}`);
      writeFileSync(
        join(dir, "snapshots.csv"),
        [
          "snapshot_id,source_file,sha256,bytes,fetched_at,text_method",
          `${sha(pdf).slice(0, 16)},https://a.example/abatement.pdf,${sha(pdf)},${pdf.length},2026-12-02T18:00:00Z,pdftotext`,
          `${sha(json).slice(0, 16)},https://webapi.example/v1/x/matters/2,${sha(json)},${json.length},2026-12-02T18:00:00Z,json`,
        ].join("\n") + "\n",
      );
      const fetchDir = join(dir, "fetch");
      spawnSync("mkdir", ["-p", fetchDir]);
      writeFileSync(join(fetchDir, "0.pdf"), pdf);
      writeFileSync(join(fetchDir, "1.json"), json);
      writeFileSync(
        join(fetchDir, "fetch.json"),
        JSON.stringify([
          {
            url: "https://a.example/abatement.pdf",
            outcome: "fetched",
            file: "0.pdf",
            contentType: "application/pdf",
            fetchedAt: "2026-12-03T09:00:00.000Z",
          },
          {
            url: "https://webapi.example/v1/x/matters/2",
            outcome: "fetched",
            file: "1.json",
            contentType: "application/json",
            fetchedAt: "2026-12-03T09:00:05.000Z",
          },
        ]),
      );
      return { dir, fetchDir, pdf, json, id: (b: Buffer) => sha(b).slice(0, 16) };
    }

    it("stores a tax-incentives pilot's files under tax_incentives_research", async () => {
      const p = await pilot("ti-snapshots-");
      const script = join(SCRIPTS, "research-snapshots.mjs");
      const common = ["--pilot", p.dir, "--api", `http://127.0.0.1:${port}`];
      const up = await runNode(
        [script, "--topic", "tax_incentives", "upload", p.fetchDir, ...common],
        p.dir,
        { ADMIN_SECRET: "test-key" },
      );
      expect(up.code, up.stderr).toBe(0);
      expect(up.stdout).toContain('{"match":2} stored=2/2');
      const pdfKey = `sources/tax_incentives_research/2026-12-03/${p.id(p.pdf)}.pdf`;
      const jsonKey = `sources/tax_incentives_research/2026-12-03/${p.id(p.json)}.json`;
      expect(stored.get(pdfKey)).toEqual(p.pdf);
      expect(stored.get(jsonKey)).toEqual(p.json);
      expect(begun.map((b) => [b.topic, b.source])).toEqual([
        ["tax_incentives", "tax_incentives_research"],
        ["tax_incentives", "tax_incentives_research"],
      ]);
      expect(readFileSync(join(p.dir, "archive.csv"), "utf8")).toContain(`,${pdfKey},71,`);
    }, 60_000);

    it("datacenter-snapshots.mjs is the datacenter topic", async () => {
      const p = await pilot("dc-wrapper-");
      const before = begun.length;
      const up = await runNode(
        [
          join(SCRIPTS, "datacenter-snapshots.mjs"),
          "upload",
          p.fetchDir,
          "--pilot",
          p.dir,
          "--api",
          `http://127.0.0.1:${port}`,
        ],
        p.dir,
        { ADMIN_SECRET: "test-key" },
      );
      expect(up.code, up.stderr).toBe(0);
      expect(begun.slice(before).map((b) => [b.topic, b.source])).toEqual([
        ["datacenter", "datacenter_research"],
        ["datacenter", "datacenter_research"],
      ]);
      const again = await runNode(
        [
          join(SCRIPTS, "datacenter-snapshots.mjs"),
          "--topic",
          "tax_incentives",
          "verify",
          p.fetchDir,
        ],
        p.dir,
      );
      expect(again.code).toBe(2);
      expect(again.stderr).toMatch(/--topic datacenter only/);
    }, 60_000);

    it("datacenter-snapshots.mjs survives the proxy relaunch (cloud sessions set HTTPS_PROXY)", async () => {
      // lib/proxy-relaunch.mjs re-runs the wrapper with the argv it was given, --topic included.
      const p = await pilot("dc-relaunch-");
      const r = await runNode(
        [join(SCRIPTS, "datacenter-snapshots.mjs"), "verify", p.fetchDir, "--pilot", p.dir],
        p.dir,
        { HTTPS_PROXY: "http://127.0.0.1:9" }, // verify makes no request, so the proxy is never used
      );
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout).toContain('{"match":2} stored=0/2');
    }, 60_000);

    it("refuses an unknown or missing topic, and a pilot with no snapshots.csv, before any call", async () => {
      const p = await pilot("bad-topic-");
      const script = join(SCRIPTS, "research-snapshots.mjs");
      const before = calls.length;
      const api_ = ["--api", `http://127.0.0.1:${port}`];
      for (const topic of [["--topic", "zoning"], [], ["--topic", "datacenter_research"]]) {
        const r = await runNode([script, ...topic, "upload", p.fetchDir, ...api_], p.dir, {
          ADMIN_SECRET: "test-key",
        });
        expect(r.code).toBe(2);
        expect(r.stderr).toMatch(/--topic must be one of: datacenter, tax_incentives/);
      }
      const empty = mkdtempSync(join(tmpdir(), "no-pilot-"));
      const none = await runNode(
        [script, "--topic", "energy_siting", "upload", p.fetchDir, "--pilot", empty, ...api_],
        p.dir,
        { ADMIN_SECRET: "test-key" },
      );
      expect(none.code).toBe(2);
      expect(none.stderr).toMatch(/no snapshots\.csv .*topic energy_siting/);
      expect(calls.length).toBe(before);
    }, 60_000);
  },
);

describe(
  "officials-roster-pages.mjs --probe: robots.txt redirects and raw bytes",
  { timeout: 30_000 },
  () => {
    it("follows a robots.txt redirect and obeys the file it lands on; saves the bytes as sent", async () => {
      const seen: string[] = [];
      const page = Buffer.from([0x3c, 0x70, 0x3e, 0x4a, 0x6f, 0x73, 0xe9, 0x20, 0x4c, 0x65, 0x65]); // "<p>José Lee" in latin1
      const site = createServer((req, res) => {
        seen.push(req.url ?? "");
        if (req.url === "/robots.txt") {
          res.statusCode = 301;
          res.setHeader("location", "/real-robots.txt");
          return res.end();
        }
        if (req.url === "/real-robots.txt") return res.end("User-agent: *\nDisallow: /hidden\n");
        res.setHeader("content-type", "text/html; charset=iso-8859-1");
        res.end(page);
      });
      await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
      const dir = mkdtempSync(join(tmpdir(), "roster-pages-"));
      writeFileSync(
        join(dir, "c.json"),
        JSON.stringify([
          { gid: "1", url: `${base}/hidden` },
          { gid: "2", url: `${base}/council` },
        ]),
      );
      writeFileSync(
        join(dir, "o.json"),
        JSON.stringify([{ gid: "2", id: 1, name_key: "josé lee", display_name: "José Lee" }]),
      );
      const r = await runNode(
        [
          join(SCRIPTS, "officials-roster-pages.mjs"),
          "--probe",
          join(dir, "c.json"),
          "--officials",
          join(dir, "o.json"),
          "--save-dir",
          join(dir, "pages"),
          "--out",
          join(dir, "out.json"),
        ],
        dir,
      );
      site.closeAllConnections();
      site.close();
      expect(r.code, r.stderr).toBe(0);
      const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as {
        rows: { gid: string; failure?: string; listed?: string[] }[];
      };
      expect(out.rows.map((x) => x.failure ?? x.listed)).toEqual(["robots", ["José Lee"]]);
      expect(seen).toEqual(["/robots.txt", "/real-robots.txt", "/council"]);
      expect([...readFileSync(join(dir, "pages", "2.html"))]).toEqual([...page]);
    }, 60_000);
  },
);

describe(
  "officials-roster-pages.mjs --probe: polite fetching, nothing stored",
  { timeout: 30_000 },
  () => {
    it("reads robots.txt first, skips disallowed, walled and redirected pages, stops at a 5xx", async () => {
      const seen: { url: string; at: number }[] = [];
      const site = createServer((req, res) => {
        seen.push({ url: req.url ?? "", at: Date.now() });
        if (req.url === "/robots.txt") return res.end("User-agent: *\nDisallow: /private/\n");
        if (req.url === "/walled") {
          res.statusCode = 403;
          return res.end("Access denied");
        }
        if (req.url === "/moved") {
          res.statusCode = 301;
          res.setHeader("location", "/council-2");
          return res.end();
        }
        if (req.url === "/down") {
          res.statusCode = 503;
          return res.end("busy");
        }
        res.setHeader("content-type", "text/html");
        res.end(
          "<ul><li>Mayor Jane Doe</li><li>Stanley T. Grot</li><li>Planning: Pat Roe</li></ul>", // pr-gate: allow (an elected clerk, roster test)
        );
      });
      await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
      const dir = mkdtempSync(join(tmpdir(), "roster-pages-"));
      const cands = [
        { gid: "1", url: `${base}/council` },
        { gid: "2", url: `${base}/private/council` },
        { gid: "3", url: `${base}/walled` },
        { gid: "4", url: `${base}/moved` },
        { gid: "5", url: `${base}/down` },
        { gid: "6", url: `${base}/never` },
      ];
      const officials = [
        { gid: "1", id: 10, name_key: "jane doe", display_name: "Jane Doe" },
        { gid: "1", id: 11, name_key: "stanley grot", display_name: "Stanley Grot" },
        { gid: "1", id: 12, name_key: "sam other", display_name: "Sam Other" },
      ];
      writeFileSync(join(dir, "c.json"), JSON.stringify(cands));
      writeFileSync(join(dir, "o.json"), JSON.stringify(officials));
      const r = await runNode(
        [
          join(SCRIPTS, "officials-roster-pages.mjs"),
          "--probe",
          join(dir, "c.json"),
          "--officials",
          join(dir, "o.json"),
          "--save-dir",
          join(dir, "pages"),
          "--out",
          join(dir, "out.json"),
        ],
        dir,
      );
      site.closeAllConnections();
      site.close();
      expect(r.code, r.stderr).toBe(0);
      const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as {
        rows: { gid: string; failure?: string; listed?: string[] }[];
        stoppedAt: string | null;
        requests: number;
      };
      expect(out.rows.map((x) => [x.gid, x.failure ?? x.listed])).toEqual([
        ["1", ["Jane Doe", "Stanley Grot"]], // pr-gate: allow (an elected clerk, roster test)
        ["2", "robots"],
        ["3", "wall_403"],
        ["4", "redirect 301 -> /council-2"],
        ["5", undefined],
      ]);
      expect(out.stoppedAt).toMatch(/\/down answered 503/);
      // robots.txt once and first; never the disallowed path, the redirect target or a page after the stop.
      expect(seen.map((s) => s.url)).toEqual([
        "/robots.txt",
        "/council",
        "/walled",
        "/moved",
        "/down",
      ]);
      expect(out.requests).toBe(5);
      // At least 2 s between two requests to the host.
      for (let i = 1; i < seen.length; i++) {
        expect(seen[i]!.at - seen[i - 1]!.at).toBeGreaterThanOrEqual(1_990);
      }
      expect(readFileSync(join(dir, "pages", "1.html"), "utf8")).toContain("Stanley T. Grot");
    }, 60_000);
  },
);

describe("external-weekly.mjs, with verify-external.mjs under it", { timeout: 30_000 }, () => {
  const servers: Server[] = [];
  let apiUrl = "";
  let siteBase = "";
  let siteHits: string[] = [];
  let asked: string[] = [];
  let scopeKnown = true;
  let refusePost = false;
  let count = 0;
  let hiccups = 0;
  let locked = false;
  let twinFlags: unknown[] = [];
  let listedHost = "";
  let refusing: string[] = [];
  let robotsAway = false;
  let vendorRefuses = false;
  let told: string[] = [];
  let tried = new Set<number>();

  beforeAll(async () => {
    const site = createServer((req, res) => {
      // Some machines resolve every *.localhost name to themselves (CI's runners, at times), so a
      // host that never answers is one the server hangs up on, not one without a DNS record.
      if (req.headers.host?.startsWith("www.")) {
        req.socket.destroy();
        return;
      }
      siteHits.push(req.url ?? "");
      if (req.url === "/town/robots.txt") {
        res.statusCode = 403;
        return void res.end();
      }
      if (
        (vendorRefuses || refusing.length > 0) &&
        req.url === (robotsAway ? "/robots.txt" : "/c1")
      ) {
        const to = robotsAway ? "town/robots.txt" : "home";
        res.statusCode = 302;
        res.setHeader("location", `${siteBase.replace("127.0.0.1", "localhost")}/${to}`);
        return void res.end();
      }
      res.statusCode = req.url === "/robots.txt" ? 404 : 200;
      res.end("<title>Township</title>");
    });
    const api = createServer((req, res) => {
      if (!locked && req.url === "/admin/sites/refusing")
        return void res.end(JSON.stringify({ sites: refusing }));
      if (req.url === "/admin/sites/refused") {
        req.on("data", (d: Buffer) => told.push(d.toString()));
        return void req.on("end", () => res.end("{}"));
      }
      const u = new URL(req.url ?? "", "http://x");
      asked.push(`${req.method} ${u.pathname}${u.search}`);
      res.setHeader("content-type", "application/json");
      if (locked) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.method === "GET") {
        const after = Number(u.searchParams.get("after"));
        const items = Array.from({ length: count }, (_, i) => i + 1)
          .filter((id) => id > after && !tried.has(id))
          .slice(0, 2)
          .map((id) => {
            const url = `${siteBase.replace("127.0.0.1", listedHost)}/c${id}`;
            return { id, url, fetch_url: url, www_twin: listedHost !== "127.0.0.1" };
          });
        const scope = scopeKnown ? { scope: u.searchParams.get("scope") } : {};
        res.end(JSON.stringify({ items, next_after: items.at(-1)?.id ?? null, ...scope }));
        return;
      }
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        if (hiccups-- > 0) {
          res.statusCode = 502;
          res.end("<html>Bad gateway</html>");
          return;
        }
        if (refusePost) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "no" }));
          return;
        }
        const { pages } = JSON.parse(body) as {
          pages: { candidate_id: number; twin?: boolean }[];
        };
        twinFlags.push(...pages.map((p) => p.twin));
        for (const p of pages) tried.add(p.candidate_id);
        const verdicts = { accepted: pages.length };
        res.end(JSON.stringify({ checked: pages.length, websitesFound: pages.length, verdicts }));
      });
    });
    for (const s of [site, api]) {
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      servers.push(s);
    }
    const [sitePort, apiPort] = servers.map((s) => (s.address() as AddressInfo).port);
    siteBase = `http://127.0.0.1:${sitePort}`;
    apiUrl = `http://127.0.0.1:${apiPort}`;
  });
  beforeEach(() => {
    [siteHits, asked, scopeKnown, refusePost, count, hiccups] = [[], [], true, false, 3, 0];
    listedHost = "127.0.0.1";
    refusing = [];
    [robotsAway, vendorRefuses, told] = [false, false, []];
    locked = false;
    twinFlags = [];
    tried = new Set();
  });
  afterAll(() => {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });
  const run = (...more: string[]) =>
    runNode([join(SCRIPTS, "external-weekly.mjs"), "--api", apiUrl, ...more], TREE, {
      ADMIN_SECRET: "test",
    });
  const last = (out: string) => out.trimEnd().split("\n").at(-1);

  it("checks what is due, in the weekly scope only, and ends with the report", async () => {
    const r = await run();
    expect(r.code, r.stderr).toBe(0);
    expect(asked.filter((a) => a.startsWith("GET")).every((a) => a.endsWith("&scope=weekly"))).toBe(
      true,
    );
    expect(last(r.stdout)).toMatch(
      /^Outside check \d{4}-\d\d-\d\d: 3 due, 3 tried, 0 left \| 3 websites found \| verdicts: accepted 3 \|/,
    );
  }, 60_000);

  it("stops at --limit and says what is left", async () => {
    const r = await run("--limit", "1");
    expect(r.code, r.stderr).toBe(0);
    expect(siteHits.filter((u) => u !== "/robots.txt")).toEqual(["/c1"]);
    expect(last(r.stdout)).toMatch(/3 due, 1 tried, 2 left \(limit 1\)/);
  }, 60_000);

  it("reports a PROBLEM when the checker fails", async () => {
    refusePost = true;
    const r = await run();
    expect(r.code).toBe(1);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(the checker ended without a summary\)/);
  }, 60_000);

  it("sends a batch again after a gateway hiccup", async () => {
    hiccups = 1;
    const r = await run();
    expect(r.code, r.stderr).toBe(0);
    expect(last(r.stdout)).toMatch(/3 due, 3 tried, 0 left/);
  }, 60_000);

  it("reads the twin of a host that never answers", async () => {
    listedHost = "www.localhost"; // hung up on; its twin, localhost, serves the page
    count = 1;
    const r = await run();
    expect(r.code, r.stderr).toBe(0);
    expect(siteHits).toContain("/c1");
    expect(twinFlags).toEqual([true]);
    expect(last(r.stdout)).toMatch(/1 due, 1 tried, 0 left \\| 1 websites found/);
  }, 60_000);

  it("follows no redirect to a site that refused us, and records nothing", async () => {
    refusing = ["localhost"];
    count = 1;
    const r = await run();
    expect(siteHits, r.stderr).toEqual(["/robots.txt", "/c1"]);
    expect(twinFlags).toEqual([]);
  }, 60_000);

  it("asks nothing of a site whose robots.txt is kept on one that refused us", async () => {
    [refusing, robotsAway, count] = [["localhost"], true, 1];
    const r = await run();
    expect(siteHits, r.stderr).toEqual(["/robots.txt"]);
    expect(twinFlags).toEqual([]);
  }, 60_000);

  it("writes down a vendor that refuses a site's robots.txt, and not the site", async () => {
    [vendorRefuses, robotsAway, count] = [true, true, 1];
    const r = await run();
    expect(siteHits, r.stderr).toEqual(["/robots.txt", "/town/robots.txt"]);
    expect(told).toEqual([expect.stringContaining("//localhost:")]);
    expect(twinFlags).toEqual([]);
  }, 60_000);

  it("still ends with a report when the api refuses its key", async () => {
    locked = true;
    const r = await run();
    expect(r.code).toBe(1);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(the api did not list the work: .*401.*not started$/);
  }, 60_000);

  it("--count asks no site and writes nothing", async () => {
    const r = await run("--count");
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toBe("due 3\n");
    expect(siteHits).toEqual([]);
    expect(asked.some((a) => a.startsWith("POST"))).toBe(false);
  }, 60_000);

  it("does not run on an api that would hand over the whole queue", async () => {
    scopeKnown = false;
    const r = await run();
    expect(r.code).toBe(3);
    expect(last(r.stdout)).toMatch(/^PROBLEM \(this api has no weekly scope yet\)/);
    expect(siteHits).toEqual([]);
    const direct = await runNode(
      [join(SCRIPTS, "verify-external.mjs"), "--api", apiUrl, "--scope", "weekly"],
      TREE,
      { ADMIN_SECRET: "test" },
    );
    expect(direct.code).not.toBe(0);
    expect(siteHits).toEqual([]);
  }, 60_000);

  it.each([[["--limit"]], [["--limit", "0"]], [["--limit", "201"]], [["--ids", "5"]]])(
    "exits 2 on %j before any request",
    async (more) => {
      const r = await run(...more);
      expect(r.code).toBe(2);
      expect(asked).toEqual([]);
    },
  );
});
