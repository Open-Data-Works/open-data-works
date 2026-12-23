// scripts/check-harness.mjs --type packet_minutes end to end against a local api and site: the draw
// with its controls, the packet's pages as text, the readers and the benchmark. No network.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkedIds } from "../check-harness.js";
import { isAccuracyBenchmark } from "../release-v1.js";
import { makePdf } from "./make-pdf.js";
import { buildScriptTree } from "./script-tree.js";

interface Packet {
  n: number;
  claim: { minutes_of: string; starts_on_page: number };
  pages: { page: number; text: string }[];
}

describe("check-harness.mjs --type packet_minutes", () => {
  let tree: ReturnType<typeof buildScriptTree>;
  let server: Server;
  let base = "";
  let dir = "";
  const asked: string[] = [];

  beforeAll(async () => {
    tree = buildScriptTree();
    server = createServer((req, res) => {
      const url = req.url ?? "";
      asked.push(url);
      if (url.startsWith("/admin/check-sample")) {
        const row = (id: number, path: string) => ({
          row_id: id,
          document_id: id,
          name: "City of One",
          state: "TX",
          body: "Council",
          meeting_date: "2026-06-02",
          packet_date: "2026-06-16",
          url: `${base}${path}`,
        });
        res.setHeader("content-type", "application/json");
        const rows = [
          row(11, "/packet-a?packet=true#page=2"),
          row(12, "/packet-a?packet=true#page=3"),
          row(13, "/gone#page=2"),
          row(14, "/packet-b#page=1"),
          row(15, "/scan#page=1"),
          row(16, "/packet-b#page=2"),
        ];
        const n = Number(new URL(url, base).searchParams.get("n"));
        return void res.end(
          JSON.stringify({ type: "packet_minutes", seed: 7, rows: rows.slice(0, n) }),
        );
      }
      if (url === "/robots.txt") return void res.end("User-agent: *\nAllow: /\n");
      if (url === "/gone") {
        res.statusCode = 404;
        return void res.end("");
      }
      res.setHeader("content-type", "application/pdf");
      res.end(url === "/scan" ? makePdf([[]]) : makePdf([["Agenda"], ["Minutes"], ["Motion"]]));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);
  afterAll(() => {
    server.closeAllConnections();
    server.close();
    tree.cleanup();
  });
  beforeEach(() => {
    asked.length = 0;
    dir = mkdtempSync(join(tmpdir(), "minutes-check-"));
  });

  function run(...args: string[]) {
    const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "k", TMPDIR: tree.repo };
    for (const k of [
      "HTTPS_PROXY",
      "https_proxy",
      "HTTP_PROXY",
      "http_proxy",
      "NODE_USE_ENV_PROXY",
    ])
      delete env[k];
    return new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const c = spawn(
        process.execPath,
        [join(tree.scripts, "check-harness.mjs"), ...args, "--dir", dir],
        { env },
      );
      let out = "";
      let err = "";
      c.stdout.on("data", (d: Buffer) => (out += d.toString()));
      c.stderr.on("data", (d: Buffer) => (err += d.toString()));
      c.on("close", (code) => done({ code, out, err }));
    });
  }
  const read = <T>(f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")) as T;
  const packets = () =>
    readFileSync(join(dir, "packets.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Packet);
  const isControl = (p: Packet) => p.claim.minutes_of === "2026-06-16";

  /** Draws 5 finds and 1 control, fetches and sorts them, and writes both readers' answers. */
  async function sheets(answer: (p: Packet) => string) {
    for (const step of [
      [
        "draw",
        "--type",
        "packet_minutes",
        "--seed",
        "7",
        "--n",
        "5",
        "--controls",
        "1",
        "--api",
        base,
      ],
      ["fetch"],
      ["triage"],
    ]) {
      const r = await run(...step);
      expect(r.code, r.err).toBe(0);
    }
    const answers = packets().map((p) => ({ n: p.n, verdict: answer(p) }));
    for (const f of ["a.json", "b.json"]) writeFileSync(join(dir, f), JSON.stringify(answers));
  }
  const tally = () =>
    run(
      ...["tally", "--a", join(dir, "a.json"), "--b", join(dir, "b.json")],
      ...["--benchmark", join(dir, "bench.json"), "--checked-on", "2026-12-24"],
      ...["--scope", "Minutes in packets, test", "--source", "docs/audits/x/README.md"],
    );

  it("shows readers the pages and the claim only, and keeps controls out of the count", async () => {
    await sheets((p) => (isControl(p) ? "wrong" : "correct"));
    // Two finds in one packet are one download, and the page is not part of the address.
    expect(asked.filter((u) => u.startsWith("/packet-a"))).toEqual(["/packet-a?packet=true"]);
    const shown = packets();
    expect(shown).toHaveLength(4);
    expect(shown.filter(isControl)).toHaveLength(1);
    const page1 = shown.find((p) => p.claim.starts_on_page === 1)!;
    expect(page1.pages).toEqual([
      { page: 1, text: "Agenda" },
      { page: 2, text: "Minutes" },
    ]);
    for (const p of shown) expect(JSON.stringify(p)).not.toMatch(/control|packet_date|http/);

    const r = await tally();
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("controls: reader a caught 1 of 1, reader b 1");
    expect(r.out).toMatch(/3\/4 correct/);
    const bench = read<{ rows: Record<string, unknown>[]; method: string }>("bench.json");
    expect(isAccuracyBenchmark(bench)).toBe(true);
    expect(bench).toMatchObject({ drawn: 5, judged: 4, correct: 3, readers: { rows: 3 } });
    expect(bench.method).toContain("the two readers caught 1 and 1");
    expect(bench.rows).toContainEqual(
      expect.objectContaining({ document_id: 13, verdict: "wrong", kind: "dead_404" }),
    );
    expect(bench.rows).toContainEqual(
      expect.objectContaining({ document_id: 15, verdict: "not_judged", kind: "no_text" }),
    );
    // The next check leaves these out; the control was not judged as itself, so it can be drawn.
    expect([...checkedIds("packet_minutes", [bench])].sort()).toEqual([
      "11",
      "12",
      "13",
      "14",
      "15",
    ]);
  }, 60_000);

  it("writes no benchmark when one reader misses a control, however well the other reads", async () => {
    await sheets((p) => (isControl(p) ? "wrong" : "correct"));
    const careless = packets().map((p) => ({ n: p.n, verdict: "correct" }));
    writeFileSync(join(dir, "a.json"), JSON.stringify(careless));
    const args = ["--a", join(dir, "a.json"), "--b", join(dir, "b.json")];
    // The disagreement on a control is no question for a third reader.
    expect((await run("third", ...args)).out).toContain("0 rows need a third reading");
    const r = await tally();
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/reader a caught 0 of 1, reader b 1; MISSED by a: row \d/);
    expect(r.err).toContain("two new readers");
  }, 60_000);

  it("writes no benchmark when a reader is only uncertain about the controls", async () => {
    await sheets((p) => (isControl(p) ? "uncertain" : "correct"));
    const r = await tally();
    expect(r.code).toBe(2);
    expect(r.err).toContain("caught no control");
  }, 60_000);
});
