// scripts/confirm-precheck.mjs against a local api: the queue is read, the stored survivors'
// fresh steps (a standard.json) are classified, and the three files are written.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(__dirname, "../../../scripts/confirm-precheck.mjs");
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
const queue = [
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

beforeAll(async () => {
  api = createServer((req, res) => {
    urls.push(req.url ?? "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ items: queue }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
afterAll(() => {
  api.closeAllConnections();
  api.close();
});

describe("confirm-precheck.mjs", () => {
  it("writes the none file, the needs-model list and the audit sample", async () => {
    const dir = mkdtempSync(join(tmpdir(), "precheck-"));
    const std = join(dir, "standard.json");
    const steps = {
      registries: step,
      parent_pages: step,
      address_probes: step,
      hosting_platforms: step,
    };
    writeFileSync(
      std,
      JSON.stringify({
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
    const env: NodeJS.ProcessEnv = { ...process.env, ADMIN_SECRET: "test-key" };
    for (const k of [
      "HTTPS_PROXY",
      "https_proxy",
      "HTTP_PROXY",
      "http_proxy",
      "NODE_USE_ENV_PROXY",
    ])
      delete env[k];
    const out = join(dir, "out");
    const r = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
      const c = spawn(
        process.execPath,
        [SCRIPT, "--out", out, "--api", apiBase, "--standard-json", std, "--seed", "5"],
        { env },
      );
      let stdout = "";
      let stderr = "";
      c.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      c.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      c.on("close", (code) => done({ code, stdout, stderr }));
    });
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
    // One clearly-none government is the whole audit sample: nothing is recorded without a check.
    expect(JSON.parse(readFileSync(join(out, "precheck-none.json"), "utf8"))).toEqual({ none: [] });
  }, 30_000);
});
