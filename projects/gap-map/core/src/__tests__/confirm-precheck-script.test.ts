// scripts/confirm-precheck.mjs against a local api: the queue is read, the stored survivors'
// fresh steps (a standard.json) are classified, and the three files are written.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";

let tree: ReturnType<typeof buildScriptTree>;
const step = {
  checked: 2,
  answered: 1,
  naming: [] as string[],
  walls: [] as string[],
  gaps: [] as string[],
};
const facts = (id: string) => ({
  governmentId: id,
  active: true,
  status: "none_found",
  absencePublishers: ["directory_nd_county_pages"],
  candidates: {},
  hasResearchAbsence: false,
  notFound: {
    ranAt: new Date().toISOString(),
    version: "standard-search-v2",
    queries: 4,
    note: "aggregators only",
  },
});
let queue = [
  { id: "1", facts: facts("1"), stored: { outcome: "clearly_none", reasons: [] } },
  {
    id: "2",
    facts: facts("2"),
    stored: { outcome: "needs_model", reasons: ["a candidate is pending"] },
  },
  { id: "3", facts: facts("3"), stored: { outcome: "clearly_none", reasons: [] } },
];
let api: Server;
let apiBase = "";
const urls: string[] = [];
const steps = {
  registries: step,
  parent_pages: step,
  address_probes: step,
  hosting_platforms: step,
};

function run(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NODE_USE_ENV_PROXY"])
    delete env[k];
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const c = spawn(process.execPath, [join(tree.scripts, "confirm-precheck.mjs"), ...args], {
      env,
    });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    c.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    c.on("close", (code) => done({ code, stdout, stderr }));
  });
}

beforeAll(async () => {
  tree = buildScriptTree();
  api = createServer((req, res) => {
    urls.push(req.url ?? "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ items: queue }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
}, 120_000);
afterAll(() => {
  api.closeAllConnections();
  api.close();
  tree.cleanup();
});

describe("confirm-precheck.mjs", { timeout: 30_000 }, () => {
  it("writes the needs-model list and the audit sample; nothing proposable from one clearly-none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "precheck-"));
    const std = join(dir, "standard.json");
    writeFileSync(
      std,
      JSON.stringify({
        createdAt: new Date().toISOString(),
        governments: [
          { government_id: "1", settlement: { action: "model" }, steps },
          {
            government_id: "3",
            settlement: { action: "model" },
            steps: { ...steps, parent_pages: { ...step, naming: ["https://c/"] } },
          },
        ],
      }),
    );
    const out = join(dir, "out");
    const r = await run(["--out", out, "--api", apiBase, "--standard-json", std, "--seed", "5"]);
    expect(r.code, r.stderr).toBe(0);
    expect(urls[0]).toBe("/admin/websites/confirm-queue?limit=100&offset=0");
    expect(JSON.parse(r.stdout)).toMatchObject({
      queue: 3,
      clearly_none: 1,
      needs_model: 2,
      audit: 1,
      recorded: 0,
    });
    const needs = JSON.parse(readFileSync(join(out, "needs-model.json"), "utf8")) as {
      government_id: string;
    }[];
    expect(needs.map((n) => n.government_id)).toEqual(["2", "3"]);
    expect(JSON.parse(readFileSync(join(out, "audit-sample.json"), "utf8"))).toEqual(["1"]);
    expect(existsSync(join(out, "precheck-none.pending.json"))).toBe(false);
    expect(existsSync(join(out, "precheck-none.json"))).toBe(false);
  }, 30_000);

  it("proposes nothing until the blind check passes for this run's own sample", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => String(i + 100));
    queue = ids.map((id) => ({
      id,
      facts: facts(id),
      stored: { outcome: "clearly_none", reasons: [] },
    }));
    const dir = mkdtempSync(join(tmpdir(), "precheck-"));
    const std = join(dir, "standard.json");
    writeFileSync(
      std,
      JSON.stringify({
        createdAt: new Date().toISOString(),
        governments: ids.map((id) => ({
          government_id: id,
          settlement: { action: "model" },
          steps,
        })),
      }),
    );
    const out = join(dir, "out");
    const r = await run(["--out", out, "--api", apiBase, "--standard-json", std, "--seed", "5"]);
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ clearly_none: 30, audit: 10, recorded: 20 });
    expect(existsSync(join(out, "precheck-none.json"))).toBe(false);
    const sample = JSON.parse(readFileSync(join(out, "audit-sample.json"), "utf8")) as string[];
    const result = (file: string, body: unknown) => {
      writeFileSync(join(dir, file), JSON.stringify(body));
      return join(dir, file);
    };

    const failed = await run([
      "release",
      "--out",
      out,
      "--audit-result",
      result("fail.json", { sample, sites_found: 2 }),
    ]);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("batch fails");
    const other = await run([
      "release",
      "--out",
      out,
      "--audit-result",
      result("other.json", { sample: ["1"], sites_found: 0 }),
    ]);
    expect(other.code).toBe(1);
    expect(existsSync(join(out, "precheck-none.json"))).toBe(false);

    const ok = await run([
      "release",
      "--out",
      out,
      "--audit-result",
      result("ok.json", { sample, sites_found: 1 }),
    ]);
    expect(ok.code, ok.stderr).toBe(0);
    const file = JSON.parse(readFileSync(join(out, "precheck-none.json"), "utf8")) as {
      source: string;
      none: { government_id: string }[];
      audit: { sample: string[]; sites_found: number };
    };
    expect(file.audit).toEqual({ sample, sites_found: 1 });
    expect(file.source).toBe("script_precheck");
    expect(file.none).toHaveLength(20);
    expect(file.none.some((n) => sample.includes(n.government_id))).toBe(false);
  }, 30_000);

  it("clears an earlier run's files, so one run's pending file is never released for another's sample", async () => {
    const dir = mkdtempSync(join(tmpdir(), "precheck-"));
    const out = join(dir, "out");
    mkdirSync(out);
    writeFileSync(join(out, "precheck-none.pending.json"), "{}");
    writeFileSync(join(out, "precheck-none.json"), "{}");
    const std = join(dir, "standard.json");
    writeFileSync(std, JSON.stringify({ createdAt: new Date().toISOString(), governments: [] }));
    queue = [];
    const r = await run(["--out", out, "--api", apiBase, "--standard-json", std]);
    expect(r.code, r.stderr).toBe(0);
    expect(existsSync(join(out, "precheck-none.pending.json"))).toBe(false);
    expect(existsSync(join(out, "precheck-none.json"))).toBe(false);
    // An empty run drew no sample: a "passing" result for it releases nothing.
    const res = join(dir, "r.json");
    writeFileSync(res, JSON.stringify({ sample: [], sites_found: 0 }));
    const rel = await run(["release", "--out", out, "--audit-result", res]);
    expect(rel.code).toBe(1);
  }, 30_000);
});
