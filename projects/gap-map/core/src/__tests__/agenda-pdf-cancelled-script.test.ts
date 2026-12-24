// scripts/agenda-pdf-cancelled.mjs against a fake api serving synthetic one-page PDFs: it judges
// page 1, skips rows already read, checks the stored sha256 and stops when reads keep failing.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

let SCRIPT = "";
let cleanup = () => {};
let server: Server;
let base = "";
let dir = "";
const asked: string[] = [];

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

const FILES: Record<string, string> = {
  "1": onePagePdf("Sample City Council Regular Meeting December 9, 2026 MEETING CANCELLED"),
  "2": onePagePdf("Sample City Council Regular Meeting December 9, 2026 Agenda Call to Order"),
  "3": onePagePdf(""),
  "4": onePagePdf("Sample City Council Regular Meeting December 9, 2026 Agenda Call to Order"),
};

beforeAll(async () => {
  const tree = buildScriptTree();
  SCRIPT = join(tree.scripts, "agenda-pdf-cancelled.mjs");
  cleanup = tree.cleanup;
  server = createServer((req, res) => {
    asked.push(req.url ?? "");
    const id = /^\/receipts\/snapshot\/(\d+)$/.exec(req.url ?? "")?.[1] ?? "";
    const file = FILES[id];
    // Snapshots from 1000 up: four of five fail.
    if (Number(id) >= 1000 && Number(id) % 5 === 0) return res.end(FILES["2"]);
    if (req.headers.authorization !== "Bearer test-key" || file === undefined) {
      res.statusCode = 503;
      return res.end();
    }
    const sha = createHash("sha256").update(file).digest("hex");
    res.setHeader("x-snapshot-sha256", id === "4" ? "0".repeat(64) : sha);
    res.end(file);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => {
  server.close();
  cleanup();
});
beforeEach(() => {
  asked.length = 0;
  dir = mkdtempSync(join(tmpdir(), "pdf-cancelled-"));
  return () => rmSync(dir, { recursive: true, force: true });
});

function run(rows: unknown[], extra: string[] = []) {
  writeFileSync(join(dir, "sample.json"), JSON.stringify(rows));
  const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  const args = ["--sample", join(dir, "sample.json"), "--out", join(dir, "out.jsonl")];
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const c = spawn(
      process.execPath,
      [SCRIPT, ...args, "--api", base, "--backoff-ms", "1", ...extra],
      { env },
    );
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    c.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    c.on("close", (code) => done({ code, stdout, stderr }));
  });
}
const row = (id: number, snapshot = id) => ({
  meeting_id: id,
  snapshot_id: snapshot,
  date: "2026-12-09",
});
const lines = () =>
  readFileSync(join(dir, "out.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { meeting_id: number; outcome: string; status?: unknown });

describe("agenda-pdf-cancelled.mjs", { timeout: 30_000 }, () => {
  it("judges page 1, refuses altered bytes, and a rerun reads only what failed", async () => {
    const rows = [row(1), row(2), row(3), row(4)];
    const first = await run(rows, ["--concurrency", "1"]);
    expect(first.code, first.stderr).toBe(0);
    expect(lines().map((l) => [l.meeting_id, l.outcome])).toEqual([
      [1, "cancelled"],
      [2, "not_cancelled"],
      [3, "no_text"],
      [4, "failed"],
    ]);
    asked.length = 0;
    await run(rows);
    expect(asked).toEqual(["/receipts/snapshot/4"]);
  });

  it("stops after five failed reads in a row", async () => {
    const out = await run(
      Array.from({ length: 20 }, (_, i) => row(100 + i)),
      ["--concurrency", "1"],
    );
    expect(out.code).toBe(1);
    expect(asked).toHaveLength(5);
    expect(JSON.parse(out.stdout)).toMatchObject({ failed: 5, left: 15, stopped: true });
  });

  it("stops when most reads fail, though never five in a row", async () => {
    const out = await run(
      Array.from({ length: 200 }, (_, i) => row(1000 + i)),
      ["--concurrency", "1"],
    );
    expect(out.code).toBe(1);
    expect(asked).toHaveLength(20);
  });

  it("drops a half-written last line and reads that row again", async () => {
    const whole = JSON.stringify({ meeting_id: 1, snapshot_id: 1, outcome: "cancelled" });
    writeFileSync(join(dir, "out.jsonl"), `${whole}\n{"meeting_id":2,"snapshot_id":2,"outc`);
    const out = await run([row(1), row(2)]);
    expect(out.code, out.stderr).toBe(0);
    expect(asked).toEqual(["/receipts/snapshot/2"]);
    expect(lines().map((l) => l.meeting_id)).toEqual([1, 2]);
  });

  it("refuses a malformed sample or a run over the cap before any request", async () => {
    expect((await run([{ meeting_id: 1 }])).code).toBe(2);
    expect((await run([row(1)], ["--max", "3001"])).code).toBe(2);
    expect(asked).toEqual([]);
  });
});
