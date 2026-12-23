// scripts/check-harness.mjs end to end against a local api and a local site: draw through
// GET /admin/check-sample, fetch with the polite fetcher, triage, two readers, a third reading
// and the benchmark JSON. No network.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drawSeeded } from "../check-harness.js";
import { isAccuracyBenchmark } from "../release-v1.js";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
let server: Server;
let base = "";
const asked: string[] = [];
/** Paths that answer 503 until taken out (fetch --retry). */
const down = new Set<string>();

/** A one-page PDF that shows one line of text. */
function onePagePdf(line: string): string {
  const ops = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
    `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = out.length;
  return `${out}xref\n0 6\n0000000000 65535 f \n${at.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

function run(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
  env["TMPDIR"] = tree.repo; // the shared list of hosts that refused us (lib/stop-list.mjs)
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const c = spawn(process.execPath, [join(tree.scripts, "check-harness.mjs"), ...args], { env });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    c.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    c.on("close", (code) => done({ code, stdout, stderr }));
  });
}

beforeAll(async () => {
  tree = buildScriptTree();
  server = createServer((req, res) => {
    const url = req.url ?? "";
    asked.push(url);
    if (url === "/refused") {
      res.statusCode = 403;
      return void res.end("Forbidden");
    }
    if (url.startsWith("/admin/check-sample")) {
      res.setHeader("content-type", "application/json");
      const row = (id: number, path: string) => ({
        row_id: id,
        location_id: id,
        government_id: String(id),
        category: "meetings",
        url: `${base}${path}`,
      });
      res.end(
        JSON.stringify({
          type: "essentials",
          seed: 20261222,
          category: "meetings",
          key: "key",
          frame: "frame",
          rows: [
            row(11, "/meetings"),
            row(12, "/gone"),
            row(13, "/minutes"),
            row(14, "/x"),
            { ...row(15, ""), url: "https://library.municode.com/oh/x" },
          ],
        }),
      );
      return;
    }
    if (url === "/robots.txt") {
      res.setHeader("content-type", "text/plain");
      res.end("User-agent: *\nAllow: /\n");
      return;
    }
    if (down.has(url)) {
      res.statusCode = 503;
      res.end("busy");
      return;
    }
    if (url === "/gone") {
      res.statusCode = 404;
      res.end("not here");
      return;
    }
    if (url === "/agenda.pdf") {
      res.setHeader("content-type", "application/pdf");
      res.end(onePagePdf("Agenda of page one"));
      return;
    }
    res.setHeader("content-type", "text/html");
    res.end(`<html><head><title>Page ${url}</title></head><body><h1>Council</h1>
      <p>Agendas and minutes</p><a href="/a.pdf">Agenda</a></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(() => {
  server.closeAllConnections();
  server.close();
  tree.cleanup();
});

describe("check-harness.mjs", { timeout: 30_000 }, () => {
  it("refuses a working folder inside the repository", async () => {
    const r = await run(["triage", "--dir", join(tree.repo, "projects/tmp-sheets")]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/inside the repository/);
    // A name that starts with two dots is still inside, and nothing is created there.
    const dotted = join(tree.repo, "..sheets");
    const d = await run(["triage", "--dir", dotted]);
    expect(d.code).toBe(2);
    expect(d.stderr).toMatch(/inside the repository/);
    expect(existsSync(dotted)).toBe(false);
  });

  it("leaves out the rows a committed benchmark lists, unless asked to keep them", async () => {
    const bench = join(tree.repo, "docs/benchmarks");
    mkdirSync(bench, { recursive: true });
    writeFileSync(
      join(bench, "earlier.json"),
      JSON.stringify({ kind: "accuracy", rows: [{ location_id: 12 }, { location_id: 15 }] }),
    );
    try {
      const drawn = async (...more: string[]) => {
        const dir = mkdtempSync(join(tmpdir(), "check-checked-"));
        const r = await run(
          `draw --dir ${dir} --type essentials --category meetings --seed 20261222 --n 3 --api ${base}`
            .split(" ")
            .concat(more),
        );
        expect(r.code, r.stderr).toBe(0);
        const s = JSON.parse(readFileSync(join(dir, "sample.json"), "utf8")) as {
          rows: { row_id: number }[];
          excluded_ids?: number[];
        };
        return { ids: s.rows.map((x) => x.row_id), out: s.excluded_ids };
      };
      // 15 is listed too, but the draw was full before it.
      expect(await drawn()).toEqual({ ids: [11, 13, 14], out: [12] });
      expect(await drawn("--include-checked")).toEqual({ ids: [11, 12, 13], out: undefined });
    } finally {
      rmSync(bench, { recursive: true, force: true });
    }
  }, 60_000);

  it("stops a host at its first refusal, in this fetch and the next", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-stop-"));
    const rows = join(dir, "rows.json");
    const stops = join(dir, "stops");
    writeFileSync(
      rows,
      JSON.stringify([1, 2].map((id) => ({ id, url: `${base}/${id === 1 ? "refused" : "page"}` }))),
    );
    const draw = `draw --dir ${dir} --type rows --rows ${rows} --seed 5 --n 2`;
    expect((await run(draw.split(" "))).code).toBe(0);
    asked.length = 0;
    const r = await run(["fetch", "--dir", dir, "--stops", stops]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain("1 host(s) refused us in this run, 0 at robots.txt");
    expect(asked.filter((u) => u === "/refused")).toHaveLength(1);
    asked.length = 0;
    const again = await run(["fetch", "--dir", dir, "--stops", stops, "--retry"]);
    expect(again.code, again.stderr).toBe(0);
    expect(asked).toEqual([]);
    const t = await run(["triage", "--dir", dir]);
    expect(t.code, t.stderr).toBe(0);
  }, 60_000);

  it("--retry asks again for a 503 and never reuses another page's file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-retry-"));
    const rows = join(dir, "rows.json");
    writeFileSync(rows, JSON.stringify([1, 2].map((id) => ({ id, url: `${base}/flaky${id}` }))));
    down.add("/flaky1");
    down.add("/flaky2");
    let r = await run([
      "draw",
      "--dir",
      dir,
      "--type",
      "rows",
      "--rows",
      rows,
      "--seed",
      "5",
      "--n",
      "2",
    ]);
    expect(r.code, r.stderr).toBe(0);
    r = await run(["fetch", "--dir", dir]);
    expect(r.stdout.match(/http_503/g)).toHaveLength(2);
    down.delete("/flaky1");
    r = await run(["fetch", "--dir", dir, "--retry"]);
    expect(r.code, r.stderr).toBe(0);
    down.delete("/flaky2");
    r = await run(["fetch", "--dir", dir, "--retry"]);
    expect(r.code, r.stderr).toBe(0);
    const f = JSON.parse(readFileSync(join(dir, "fetch.json"), "utf8")) as {
      url: string;
      outcome: string;
      file: string;
    }[];
    expect(f.map((x) => x.outcome)).toEqual(["fetched", "fetched"]);
    expect(new Set(f.map((x) => x.file)).size).toBe(2);
    for (const x of f)
      expect(readFileSync(join(dir, x.file), "utf8")).toContain(new URL(x.url).pathname);
  }, 60_000);

  it("numbers a finding's rows itself, keeping a source column named n", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-rows-"));
    const rows = join(dir, "rows.json");
    writeFileSync(
      rows,
      JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ id: i + 1, n: 7 }))),
    );
    const r = await run([
      "draw",
      "--dir",
      dir,
      "--type",
      "rows",
      "--rows",
      rows,
      "--seed",
      "20261218",
      "--n",
      "4",
    ]);
    expect(r.code, r.stderr).toBe(0);
    const s = JSON.parse(readFileSync(join(dir, "sample.json"), "utf8")) as {
      rows: { n: number; source_n: number }[];
    };
    expect(s.rows.map((x) => x.n)).toEqual([1, 2, 3, 4]);
    expect(s.rows.every((x) => x.source_n === 7)).toBe(true);
  });

  it("meetings: prints the draw's SQL, and refuses rows that are not in the seed's order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-"));
    const file = join(dir, "rows.json");
    const args = ["draw", "--dir", dir, "--type", "meetings", "--seed", "20261222"];
    const more = ["--since", "2026-12-21T08:00:00Z", "--strata", "legistar=2,escribe=3"];
    let r = await run([...args, ...more, "--print-sql"]);
    expect(r.code, r.stderr).toBe(0);
    const printed = r.stdout.trim().split("\n");
    expect(printed.map((l) => (JSON.parse(l) as { binds: unknown[] }).binds)).toEqual([
      ["legistar", "2026-12-21T08:00:00Z", 2],
      ["escribe", "2026-12-21T08:00:00Z", 3],
    ]);

    const inOrder = drawSeeded([{ id: 5 }, { id: 6 }, { id: 7 }], {
      kind: "lcg2",
      seed: 20261222,
      n: 3,
      idOf: (x) => x.id,
    }).map((x) => ({ row_id: x.id, platform: "legistar" }));
    const given = [...inOrder, { row_id: 9, platform: "escribe" }];
    writeFileSync(file, JSON.stringify(given));
    // One row of three asked: a cut paste, unless the caller says the frame is that small.
    r = await run([...args, ...more, "--d1-rows", file]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/1 escribe rows for the 3 asked/);
    expect(existsSync(join(dir, "sample.json"))).toBe(false);
    r = await run([...args, ...more, "--d1-rows", file, "--frame-complete", "escribe"]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/escribe: the frame holds 1 of the 3 asked/);
    const sample = JSON.parse(readFileSync(join(dir, "sample.json"), "utf8")) as {
      strata: Record<string, number>;
      rows: { n: number; row_id: number }[];
    };
    expect(sample.strata).toEqual({ legistar: 2, escribe: 1 });
    expect(sample.rows.map((x) => x.row_id)).toEqual(
      [...inOrder.slice(0, 2), given[3]!].map((x) => x.row_id),
    );

    writeFileSync(file, JSON.stringify([...inOrder].reverse()));
    r = await run([...args, ...more, "--d1-rows", file]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/not in the seed's order/);
    r = await run([...args, "--since", "2026-12-21T08:00:00Z"]);
    expect(r.stderr).toMatch(/--strata/);
    // The route's own checks hold for handed-in rows too.
    r = await run([...args, "--strata", "legistar=1", "--d1-rows", file]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/since must be/);
    r = await run([...args, ...more.slice(0, 2), "--strata", "legistarr=1", "--d1-rows", file]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/platform must be one of/);
  });

  it("meetings: fetches the record and the agenda, and the packet holds the agenda's page 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-"));
    const file = join(dir, "rows.json");
    writeFileSync(
      file,
      JSON.stringify([
        {
          row_id: 9,
          platform: "escribe",
          tenant: "pub-x",
          vendor_event_id: "e1",
          detail_url: `${base}/meeting`,
          agenda_url: `${base}/agenda.pdf`,
          minutes_url: null,
        },
      ]),
    );
    let r = await run([
      ...["draw", "--dir", dir, "--type", "meetings", "--seed", "20261222"],
      ...["--since", "2026-12-21T08:00:00Z", "--strata", "escribe=1", "--d1-rows", file],
    ]);
    expect(r.code, r.stderr).toBe(0);
    r = await run(["fetch", "--dir", dir, "--min-delay-ms", "1"]);
    expect(r.code, r.stderr).toBe(0);
    r = await run(["triage", "--dir", dir]);
    expect(r.code, r.stderr).toBe(0);
    const packet = JSON.parse(readFileSync(join(dir, "packets.jsonl"), "utf8")) as {
      n: number;
      pages: { role: string; outcome: string }[];
    };
    expect(packet.pages.map((x) => [x.role, x.outcome])).toEqual([
      ["record", "fetched"],
      ["agenda", "fetched"],
    ]);
    expect(JSON.stringify(packet)).toContain("Agenda of page one");
  }, 60_000);

  it("draws, fetches, triages, tallies and writes the benchmark", async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-"));
    const exclude = join(dir, "exclude.txt");
    writeFileSync(exclude, "14\n");
    let r = await run([
      "draw",
      "--dir",
      dir,
      "--api",
      base,
      "--type",
      "essentials",
      "--category",
      "meetings",
      "--seed",
      "20261222",
      "--n",
      "4",
      "--exclude",
      exclude,
    ]);
    expect(r.code, r.stderr).toBe(0);
    expect(asked.filter((u) => u.startsWith("/admin/")).at(-1)).toBe(
      "/admin/check-sample?type=essentials&seed=20261222&n=5&category=meetings",
    );
    const sample = JSON.parse(readFileSync(join(dir, "sample.json"), "utf8")) as {
      rows: { n: number; row_id: number }[];
    };
    expect(sample.rows.map((x) => [x.n, x.row_id])).toEqual([
      [1, 11],
      [2, 12],
      [3, 13],
      [4, 15],
    ]);

    r = await run(["fetch", "--dir", dir]);
    expect(r.code, r.stderr).toBe(0);
    // Municode is never asked for while its crawling is paused.
    expect(r.stdout).not.toMatch(/municode/);
    const fetched = JSON.parse(readFileSync(join(dir, "fetch.json"), "utf8")) as {
      outcome: string;
    }[];
    expect(fetched.map((f) => f.outcome).sort()).toEqual(["fetched", "fetched", "http_404"]);

    r = await run(["triage", "--dir", dir]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/2 settled by rule/);
    const packets = readFileSync(join(dir, "packets.jsonl"), "utf8").trim().split("\n");
    expect(packets.map((p) => (JSON.parse(p) as { n: number }).n)).toEqual([1, 3]);
    expect(packets[0]).toContain("Agendas and minutes");
    expect(packets[0]).not.toMatch(/triage|dead_404/);

    const a = join(dir, "a.json");
    const b = join(dir, "b.json");
    const t = join(dir, "t.json");
    writeFileSync(
      a,
      JSON.stringify([
        { n: 1, verdict: "correct" },
        { n: 3, verdict: "correct" },
      ]),
    );
    writeFileSync(
      b,
      JSON.stringify([
        { n: 1, verdict: "correct" },
        { n: 3, verdict: "wrong", kind: "one_board" },
      ]),
    );
    r = await run(["tally", "--dir", dir, "--a", a, "--b", b]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/no third reading on rows: 3/);

    r = await run(["third", "--dir", dir, "--a", a, "--b", b, "--on-fail"]);
    expect(r.code, r.stderr).toBe(0);
    // --on-fail asks for row 3 only (row 1 both read right): a third file without it is refused.
    writeFileSync(t, JSON.stringify([]));
    r = await run(["tally", "--dir", dir, "--a", a, "--b", b, "--third", t]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/third reading missing for rows: 3/);
    expect(readFileSync(join(dir, "third-packets.jsonl"), "utf8")).toContain('"n":3');
    writeFileSync(t, JSON.stringify([{ n: 3, verdict: "wrong", kind: "one_board" }]));

    const out = join(dir, "bench.json");
    r = await run([
      "tally",
      "--dir",
      dir,
      "--a",
      a,
      "--b",
      b,
      "--third",
      t,
      "--benchmark",
      out,
      "--checked-on",
      "2026-12-22",
      "--scope",
      "Civic essential: Meetings, test",
      "--source",
      "docs/audits/x/README.md",
      "--id-name",
      "location_id",
    ]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/1\/3 correct/);
    const bench = JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
    expect(isAccuracyBenchmark(bench)).toBe(true);
    expect(bench).toMatchObject({
      drawn: 4,
      judged: 3,
      correct: 1,
      run_card: { rows: 4, reader_rows: 2, reader_rows_before: 4 },
      rows: [
        { location_id: 11, verdict: "correct", decided_by: "readers" },
        { location_id: 12, verdict: "wrong", kind: "dead_404", decided_by: "rule:dead_page" },
        { location_id: 13, verdict: "wrong", kind: "one_board", decided_by: "third" },
        {
          location_id: 15,
          verdict: "not_judged",
          kind: "paused_host",
          decided_by: "rule:paused_host",
        },
      ],
    });
    expect(readFileSync(out, "utf8")).not.toMatch(/Agendas and minutes|Council/);
    expect(existsSync(join(dir, "tally.json"))).toBe(true);
  }, 60_000);
});
