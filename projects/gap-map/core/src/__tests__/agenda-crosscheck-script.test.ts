import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CROSSCHECK_QUIET_UTC,
  crosscheckReport,
  inCrosscheckQuietHours,
  isCrosscheckRefusal,
  parseMeetingIds,
} from "../agenda-crosscheck.js";
import { buildScriptTree } from "./script-tree.js";

const totals = { meetings: 3, match: 2, mismatch: 1, unreadable: 0, noAnswer: 0, failures: {} };
const report = (over: object, stopped: string | null = null) =>
  crosscheckReport({
    now: new Date("2026-12-23T19:41:00Z"),
    minutes: 4.4,
    due: 9,
    totals: { ...totals, ...over },
    stopped,
  });

describe("the rules of a run", () => {
  it("keeps clear of the backup and the nightly files", () => {
    const at = (t: string) => inCrosscheckQuietHours(new Date(`2026-12-24T${t}:00Z`));
    expect(at(CROSSCHECK_QUIET_UTC.from)).toBe(true);
    expect(at("04:45")).toBe(true);
    expect(at("03:44")).toBe(false);
    expect(at(CROSSCHECK_QUIET_UTC.to)).toBe(false);
  });

  it("knows a refusal from a missing file and from a robots rule", () => {
    for (const o of ["wall_403", "wall_200", "http_401", "http_403", "http_429"])
      expect(isCrosscheckRefusal(o), o).toBe(true);
    for (const o of ["fetched", "robots", "http_404", "http_500", "no_answer", "too_large"])
      expect(isCrosscheckRefusal(o), o).toBe(false);
  });

  it("reports in one line, a problem first", () => {
    expect(report({})).toEqual({
      line:
        "agenda check 2026-12-23T19:41Z, 4 min: 3 of 9 due read; match 2, mismatch 1, " +
        "template 0, unreadable 0, no answer 0",
      problem: false,
    });
    expect(report({}, "max_minutes").problem).toBe(false);
    expect(report({}, "quiet_hours").line).toContain("the rest is due next time");
    expect(report({}, "refused:wall_403").line).toMatch(
      /^PROBLEM the vendor refused us \(wall_403\)/,
    );
    expect(report({}, "vendor_down").problem).toBe(true);
    expect(report({}, "db_busy").line).toMatch(/^PROBLEM the database was busy/);
    expect(report({ failures: { script_error: 2 } }).line).toMatch(/^PROBLEM 2 meetings/);
    expect(report({ failures: { http_404: 1 } }).line).toContain("not read: http_404 1");
  });
});

describe("parseMeetingIds", () => {
  it("keeps the file's order, each id once", () => {
    expect(parseMeetingIds("30\n4 30\r\n\n12\n")).toEqual([30, 4, 12]);
  });
  it("refuses an empty file and anything that is not an id", () => {
    for (const t of ["", " \n", "12,13", "4\n0", "-3", "1.5", "id\n4"])
      expect(() => parseMeetingIds(t), t).toThrow();
  });
});

describe("agenda-crosscheck.mjs", () => {
  let tree: ReturnType<typeof buildScriptTree>;
  let server: Server;
  let base: string;
  const asked: string[] = [];
  const posted: Record<string, unknown>[] = [];
  let held = true;
  let busy = false;

  beforeAll(async () => {
    tree = buildScriptTree();
    // Stands in for poppler, which a CI machine may not have; it reads no PDF.
    mkdirSync(join(tree.repo, "bin"));
    writeFileSync(join(tree.repo, "bin/pdftotext"), '#!/bin/sh\n[ "$1" = "-v" ]\n', {
      mode: 0o755,
    });
    server = createServer((req, res) => {
      const url = req.url!;
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        const json = (v: unknown) => res.end(JSON.stringify(v));
        if (url === "/admin/run-marker")
          return json({
            held,
            holder: { script: "other.mjs", since: "x", lastSeen: "y" },
            expiryMinutes: 10,
          });
        if (url.startsWith("/admin/agenda-items/crosscheck")) {
          if (req.method === "GET")
            return json({
              items: [1, 2, 3, 4].map((n) => ({
                meetingId: n,
                tenant: `t${n}`,
                agendaUrl: `${base}/a/${n}`,
              })),
              next_after_id: null,
            });
          posted.push(JSON.parse(body) as Record<string, unknown>);
          if (busy) {
            // A 4xx is not retried, so the test does not sit through the waits for a busy database.
            res.statusCode = 400;
            return json({ error: "D1 DB is overloaded", error_kind: "db_overloaded" });
          }
          return json({ verdict: "match" });
        }
        if (url.startsWith("/admin/")) return json({});
        asked.push(url);
        if (url === "/robots.txt") return res.end("User-agent: *\nDisallow: /a/1\n");
        if (url === "/a/2") return res.end("%PDF-not really");
        res.statusCode = 403;
        return res.end("no");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);
  afterAll(() => {
    server?.close();
    tree?.cleanup();
  });

  const run = (path = `${join(tree.repo, "bin")}:${process.env["PATH"]}`, args: string[] = []) =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ADMIN_SECRET: "x",
        GAPMAP_API_URL: base,
      };
      for (const k of Object.keys(env)) if (/proxy|^GAPMAP_RUN/i.test(k)) delete env[k];
      env["PATH"] = path;
      const child = spawn(
        process.execPath,
        [join(tree.scripts, "agenda-crosscheck.mjs"), ...args],
        {
          env,
        },
      );
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.on("close", (code) => done({ code, out }));
    });

  it.skipIf(inCrosscheckQuietHours(new Date()))(
    "obeys robots.txt, and stops at the first refusal",
    async () => {
      const { code, out } = await run();
      expect(asked).toEqual(["/robots.txt", "/a/2", "/a/3"]);
      expect(posted.map((p) => [p["meeting_id"], p["failure"]])).toEqual([
        [1, "robots"],
        [2, "pdftotext_failed"],
        [3, expect.stringMatching(/^(wall|http)_403$/)],
      ]);
      expect(code).toBe(1);
      expect(out.trim().split("\n").at(-1)).toMatch(/^PROBLEM the vendor refused us/);
    },
    60_000,
  );

  it.skipIf(inCrosscheckQuietHours(new Date()))(
    "reads only the --ids that are due, in the file's order, and stops at a busy database",
    async () => {
      const file = join(tree.repo, "ids.txt");
      writeFileSync(file, "99\n2\n1\n");
      asked.length = posted.length = 0;
      const first = await run(undefined, ["--ids", file]);
      expect(posted.map((p) => p["meeting_id"])).toEqual([2, 1]);
      expect(first.out).toContain("--ids: 3 listed, 1 of them not due");
      expect(first.code).toBe(0);

      asked.length = posted.length = 0;
      busy = true;
      const second = await run(undefined, ["--ids", file]);
      busy = false;
      expect(posted.map((p) => p["meeting_id"])).toEqual([2]);
      expect(second.code).toBe(1);
      expect(second.out.trim().split("\n").at(-1)).toMatch(/^PROBLEM the database was busy/);
    },
    60_000,
  );

  it.skipIf(inCrosscheckQuietHours(new Date()))("refuses a bad --ids before asking", async () => {
    asked.length = posted.length = 0;
    expect((await run(undefined, ["--ids"])).code).toBe(2);
    expect((await run(undefined, ["--ids", "/nonexistent"])).code).toBe(2);
    expect([...asked, ...posted]).toEqual([]);
  });

  it.skipIf(inCrosscheckQuietHours(new Date()))("does not start without pdftotext", async () => {
    asked.length = posted.length = 0;
    expect((await run("/nonexistent")).code).toBe(2);
    expect([...asked, ...posted]).toEqual([]);
  });

  it.skipIf(inCrosscheckQuietHours(new Date()))(
    "asks for nothing while another run has the marker",
    async () => {
      held = false;
      asked.length = 0;
      expect((await run()).code).toBe(3);
      expect(asked).toEqual([]);
    },
    60_000,
  );
});
