// scripts/research.mjs propose against a local api: a results file's not_found entries (the
// standard search's dated findings) are sent with its items and none, never dropped.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(__dirname, "../../../scripts/research.mjs");
let api: Server;
let apiBase = "";
const bodies: Record<string, unknown[]>[] = [];

beforeAll(async () => {
  api = createServer((req, res) => {
    let raw = "";
    req.on("data", (d: Buffer) => (raw += d.toString()));
    req.on("end", () => {
      bodies.push(JSON.parse(raw) as Record<string, unknown[]>);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ snapshotId: 1, duplicate: false, counts: {}, candidateIds: [] }));
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(() => {
  api.closeAllConnections();
  api.close();
});

function run(args: string[]): Promise<{ code: number | null; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => done({ code, stderr }));
  });
}

describe("research.mjs propose", () => {
  it("sends not_found entries, alone or beside items and none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "research-"));
    const nf = { government_id: "3", searched_at: "2026-12-09T19:00:00Z", queries: [], steps: {} };
    const only = join(dir, "only.json");
    writeFileSync(only, JSON.stringify({ not_found: [nf] }));
    const mixed = join(dir, "mixed.json");
    writeFileSync(
      mixed,
      JSON.stringify({
        items: [{ government_id: "1", url: "https://a.example/", evidence: [] }],
        none: [{ government_id: "2", note: "x" }],
        not_found: [nf],
      }),
    );
    const r = await run([
      "propose",
      only,
      mixed,
      "--session",
      "https://claude.ai/code/session_redacted03",
      "--api",
      apiBase,
    ]);
    expect(r.code, r.stderr).toBe(0);
    expect(
      bodies.map((b) => [b["items"]!.length, b["none"]!.length, b["not_found"]!.length]),
    ).toEqual([
      [0, 0, 1],
      [1, 1, 1],
    ]);
  }, 30_000);

  it("records a file under the source it names (settled.json: standard_search)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "research-"));
    const file = join(dir, "settled.json");
    writeFileSync(
      file,
      JSON.stringify({
        source: "standard_search",
        items: [{ government_id: "1", url: "https://a.example/", evidence: [] }],
      }),
    );
    bodies.length = 0;
    const session = ["--session", "https://claude.ai/code/session_redacted03", "--api", apiBase];
    expect((await run(["propose", file, ...session])).code).toBe(0);
    expect(bodies.map((b) => b["source"])).toEqual(["standard_search"]);
    // A --source that disagrees with the file is refused before anything is sent.
    const r = await run(["propose", file, ...session, "--source", "ai"]);
    expect(r.code).toBe(2);
    expect(bodies).toHaveLength(1);
  }, 30_000);

  it("sends not_searched (searches cut short) only when the file has some", async () => {
    const dir = mkdtempSync(join(tmpdir(), "research-"));
    const cut = join(dir, "cut.json");
    writeFileSync(cut, JSON.stringify({ not_searched: [{ government_id: "4", note: "limit" }] }));
    const plain = join(dir, "plain.json");
    writeFileSync(plain, JSON.stringify({ none: [{ government_id: "2", note: "x" }] }));
    bodies.length = 0;
    const session = ["--session", "https://claude.ai/code/session_redacted03", "--api", apiBase];
    expect((await run(["propose", cut, plain, ...session])).code).toBe(0);
    expect(bodies[0]!["not_searched"]).toEqual([{ government_id: "4", note: "limit" }]);
    // No key when empty: a file proposed before v2 keeps the body (and sha256) it had.
    expect("not_searched" in bodies[1]!).toBe(false);
  }, 30_000);
});

describe("reopen.mjs", () => {
  const REOPEN = resolve(__dirname, "../../../scripts/reopen.mjs");
  const runReopen = (args: string[]) =>
    new Promise<{ code: number | null; stderr: string }>((done) => {
      const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
      for (const k of [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "NODE_USE_ENV_PROXY",
      ])
        delete env[k];
      const child = spawn(process.execPath, [REOPEN, ...args], { env });
      let stderr = "";
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      child.on("close", (code) => done({ code, stderr }));
    });

  it("refuses without a reason, evidence or by; sends all three with the ids", async () => {
    bodies.length = 0;
    const r = await runReopen(["191102", "--reason", "site_found", "--api", apiBase]);
    expect(r.code).toBe(2);
    expect(bodies).toHaveLength(0);
    const ok = await runReopen([
      "191102",
      "191103",
      "--reason",
      "site_found",
      "--evidence",
      "https://x.example/ names it",
      "--by",
      "session_x",
      "--api",
      apiBase,
    ]);
    expect(ok.code, ok.stderr).toBe(0);
    expect(bodies).toEqual([
      {
        government_ids: ["191102", "191103"],
        reason: "site_found",
        evidence: "https://x.example/ names it",
        by: "session_x",
      },
    ]);
  }, 30_000);
});
