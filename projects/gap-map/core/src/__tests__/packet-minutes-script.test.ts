// scripts/packet-minutes.mjs against a stand-in api and site, with stand-ins for poppler.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inCrosscheckQuietHours } from "../agenda-crosscheck.js";
import { isGoverningBodyName } from "../governing-body-names.js";
import { buildScriptTree } from "./script-tree.js";

interface Row {
  meeting_id: number;
  government_id: string;
  platform: string;
  body: string;
  title: string;
  meeting_date: string;
  cancelled: number;
  agenda_url: string | null;
  minutes_url: string | null;
}
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
// The script reads nothing in the quiet hours, nor in the 20 minutes before them (SEND_MINUTES).
const quiet = [0, 10, 21].some((m) => inCrosscheckQuietHours(new Date(Date.now() + m * 60_000)));

describe("packet-minutes.mjs", () => {
  let tree: ReturnType<typeof buildScriptTree>;
  let server: Server;
  let base: string;
  let work: string;
  const asked: string[] = [];
  const posts: { results: Record<string, unknown>[] }[] = [];
  const pages: string[] = [];
  let held = true;
  let apiDown = false;
  let refuseRow = 0;
  let known: { meetingId: number; status: string; packetUrl: string | null; at: string }[] = [];

  beforeAll(async () => {
    tree = buildScriptTree();
    const bin = join(tree.repo, "bin");
    mkdirSync(bin);
    // The "PDF" is its own text after the first line; a page break is a form feed.
    const tool = (name: string, sh: string) =>
      writeFileSync(join(bin, name), `#!/bin/sh\n${sh}\n`, { mode: 0o755 });
    tool("pdftotext", '[ "$1" = "-v" ] || tail -n +2 "$2"');
    tool("pdfseparate", 'echo "%PDF page $2" > "$6"');
    const day = (iso: string) =>
      new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
    const pad = " The council heard reports from staff on several items.".repeat(3);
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
        if (url.startsWith("/admin/meetings/documents")) {
          pages.push(decodeURIComponent(url.split("url=")[1]!), body);
          return json({ snapshotId: 77 });
        }
        if (url.startsWith("/admin/meetings/packet-minutes")) {
          if (req.method === "GET") return json({ items: known, nextAfterId: null });
          if (apiDown) {
            res.statusCode = 503;
            return json({ error: "down" });
          }
          const post = JSON.parse(body) as (typeof posts)[number];
          if (post.results.some((r) => r["meeting_id"] === refuseRow)) {
            res.statusCode = 400;
            return json({ error: "not a later meeting" });
          }
          posts.push(post);
          return json({ added: 1, skipped: 0 });
        }
        if (url.startsWith("/admin/")) return json({});
        asked.push(url);
        if (url === "/robots.txt") return res.end("User-agent: *\nDisallow:\n");
        if (url.startsWith("/ViewFile/Agenda/_11?packet"))
          return res.end(
            `%PDF-1.4\nAGENDA ${day(ago(190))}${pad}\n\fCITY COUNCIL MINUTES\n${day(ago(200))}\n` +
              `The meeting was called to order at 7 p.m. Members present: all. It was moved and seconded.${pad}\n\f`,
          );
        if (url === "/plain/61.pdf") {
          res.statusCode = 500;
          return res.end("");
        }
        if (url.startsWith("/ViewFile/Agenda/_21"))
          return res.end(`%PDF-1.4\nAGENDA ${day(ago(170))}${pad}\n\f`);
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
  beforeEach(() => {
    asked.length = posts.length = pages.length = 0;
    held = true;
    apiDown = false;
    refuseRow = 0;
    known = [{ meetingId: 40, status: "found", packetUrl: null, at: "2026-01-01" }];
    work = mkdtempSync(join(tree.repo, "work-"));
    writeFileSync(join(work, "rows.json"), JSON.stringify(rows()));
  });

  const row = (id: number, gov: string, date: string, over: Partial<Row> = {}): Row => ({
    meeting_id: id,
    government_id: gov,
    platform: "agendacenter",
    body: "City Council",
    title: "City Council Meeting",
    meeting_date: date,
    cancelled: 0,
    agenda_url: `${base}/ViewFile/Agenda/_${id}`,
    minutes_url: null,
    ...over,
  });
  /** Meetings 10 (found), 20 (not found), 30 (refused), 40 (read before), 50 (behind the refusal). */
  const rows = () => [
    row(10, "a", ago(200)),
    row(11, "a", ago(190), { minutes_url: "https://a.example/m" }),
    row(20, "b", ago(180)),
    row(21, "b", ago(170), { minutes_url: "https://b.example/m" }),
    row(30, "c", ago(160)),
    row(31, "c", ago(150), { minutes_url: "https://c.example/m" }),
    row(40, "d", ago(155)),
    row(41, "d", ago(145), { minutes_url: "https://d.example/m" }),
    row(50, "e", ago(140)),
    row(51, "e", ago(130), { minutes_url: "https://e.example/m" }),
  ];
  const run = (...more: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "x", GAPMAP_API_URL: base };
      for (const k of Object.keys(env)) if (/proxy|^GAPMAP_RUN/i.test(k)) delete env[k];
      env["PATH"] = `${join(tree.repo, "bin")}:${process.env["PATH"]}`;
      const child = spawn(
        process.execPath,
        [
          join(tree.scripts, "packet-minutes.mjs"),
          ...["--rows", join(work, "rows.json"), "--state", join(work, "state")],
          ...["--stops", join(work, "stops"), ...more],
        ],
        { env },
      );
      let [out, err] = ["", ""];
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("close", (code) => done({ code, out: out.trim().split("\n").at(-1)!, err }));
    });

  it("lists regular meetings without minutes, oldest first, each with its next packet", async () => {
    const { packetMinutesDue } = (await import(
      pathToFileURL(resolve(__dirname, "../../../scripts/lib/packet-minutes-due.mjs")).href
    )) as {
      packetMinutesDue: (
        rows: Row[],
        opts: { today: string; isMainBoard: typeof isGoverningBodyName; read?: Set<number> },
      ) => { meeting: Row; next: Row }[];
    };
    const due = (list: Row[], read?: Set<number>) =>
      packetMinutesDue(list, {
        today: ago(0),
        isMainBoard: isGoverningBodyName,
        ...(read ? { read } : {}),
      }).map((d) => [d.meeting.meeting_id, d.next.meeting_id]);
    expect(due(rows().reverse(), new Set([40]))).toEqual([
      [10, 11],
      [20, 21],
      [30, 31],
      [50, 51],
    ]);
    const next = row(2, "a", ago(100), { minutes_url: "x" });
    expect(due([row(1, "a", ago(120)), next])).toEqual([[1, 2]]);
    for (const over of [
      { title: "Special Meeting" },
      { cancelled: 1 },
      { minutes_url: "x" },
      { agenda_url: null },
      { body: "Zoning Board" },
      { platform: "legistar" },
      { meeting_date: ago(400) },
    ])
      expect(due([row(1, "a", ago(120), over), next]), JSON.stringify(over)).toEqual([]);
    expect(due([row(1, "a", ago(80)), row(2, "a", ago(70))])).toEqual([]);
  });

  it.skipIf(quiet)(
    "sends what it read, with the proof page, and stops at a refusal",
    async () => {
      const { code, out, err } = await run();
      expect(code, err).toBe(0);
      expect(asked).toEqual([
        "/robots.txt",
        "/ViewFile/Agenda/_11?packet=true",
        "/ViewFile/Agenda/_21?packet=true",
        "/ViewFile/Agenda/_31?packet=true",
      ]);
      expect(pages[0]).toBe(`${base}/ViewFile/Agenda/_11?packet=true#page=2`);
      expect(pages[1]).toContain("%PDF page 2");
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ rules: expect.stringMatching(/^[0-9a-f]{64}$/) as string });
      expect(posts[0]!.results).toEqual([
        {
          meeting_id: 10,
          packet_meeting_id: 11,
          packet_url: `${base}/ViewFile/Agenda/_11?packet=true`,
          status: "found",
          page: 2,
          evidence_snapshot_id: 77,
        },
        expect.objectContaining({ meeting_id: 20, status: "not_found" }),
        expect.objectContaining({ meeting_id: 30, status: "refused" }),
      ]);
      expect(out).toMatch(
        /^packet.*2 of 4 due read.*found 1 \(1 links added.*refused us 1.*behind a refusal 1$/,
      );
      expect(err).toContain("1 host(s) refused us in this run, 0 at robots.txt");
      expect(existsSync(join(work, "state/packet-10.pdf"))).toBe(false);
    },
    60_000,
  );

  it.skipIf(quiet)(
    "keeps its results while another run has the marker, then sends them",
    async () => {
      held = false;
      const first = await run("--limit", "1");
      expect(first.code).toBe(3);
      expect(first.out).toContain("another long job is on; 1 kept, run it again");
      expect(posts).toEqual([]);
      held = true;
      asked.length = 0;
      const again = await run();
      expect(again.code, again.err).toBe(0);
      expect(asked).toEqual([]); // it sends what was kept, and reads nothing more
      expect(posts[0]!.results.map((r) => r["meeting_id"])).toEqual([10]);
      expect(kept()).toEqual([]);
      expect((await run("--gb", "0.0000001")).out).toContain("stopped at gb"); // counted across runs
      expect(asked).toEqual([]);
    },
    60_000,
  );

  const kept = () =>
    (JSON.parse(readFileSync(join(work, "state/state.json"), "utf8")) as { unsent: unknown[] })
      .unsent;

  it.skipIf(quiet)(
    "drops a row the api refuses, and sends the others",
    async () => {
      refuseRow = 20;
      const { code, out, err } = await run();
      expect(code, err).toBe(0);
      expect(posts.flatMap((p) => p.results.map((r) => r["meeting_id"]))).toEqual([10, 30]);
      expect(out).toContain("1 refused by the api and dropped");
      expect(kept()).toEqual([]);
    },
    60_000,
  );

  it.skipIf(quiet)(
    "keeps everything when the api is down, trying one batch only",
    async () => {
      apiDown = true;
      const { code, out, err } = await run("--limit", "2");
      expect(code).toBe(1);
      expect(out).toMatch(/^PROBLEM the api did not take the results .*2 kept, run it again/);
      expect(err.match(/packet-minutes: attempt/g)).toHaveLength(4);
      expect(kept()).toHaveLength(2);
    },
    90_000,
  );

  it.skipIf(quiet)(
    "leaves a host that refused us alone for a week, then asks again",
    async () => {
      const at = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
      known = [{ meetingId: 30, status: "refused", packetUrl: `${base}/x`, at: at(2) }];
      expect((await run()).out).toContain("0 of 4 due read");
      expect(asked).toEqual([]);
      known[0]!.at = at(8);
      await run("--limit", "1");
      expect(asked).toContain("/ViewFile/Agenda/_11?packet=true");
    },
    60_000,
  );

  it.skipIf(quiet)(
    "does not call a packet that gave no answer read",
    async () => {
      writeFileSync(
        join(work, "rows.json"),
        JSON.stringify([
          row(60, "f", ago(200)),
          row(61, "f", ago(190), { agenda_url: `${base}/plain/61.pdf`, minutes_url: "x" }),
        ]),
      );
      expect((await run()).out).toContain("0 of 1 due read");
      expect(posts[0]!.results).toEqual([
        expect.objectContaining({ meeting_id: 60, status: "no_answer" }),
      ]);
    },
    60_000,
  );

  it.skipIf(quiet)(
    "reports in one line even when it breaks off",
    async () => {
      writeFileSync(join(work, "rows.json"), "[]");
      const { code, out } = await run();
      expect(code).toBe(1);
      expect(out).toMatch(/^PROBLEM the run broke off/);
    },
    60_000,
  );
});
