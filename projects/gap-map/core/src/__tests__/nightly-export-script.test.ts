// scripts/nightly-export.mjs end to end against a folder store and a local api that serves only the
// fingerprint: the change check, the build, the upload skip, the pointers and retention. The row
// exports themselves are export-v1.mjs and export-release.mjs (--raw-dir stands in for them).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DICTIONARY, buildScriptTree } from "./script-tree.js";
import { NIGHTLY_FILE_NAMES, NIGHTLY_PACKS } from "../nightly-fingerprint.js";
import { V1_DIRECTORY, V1_TABLES } from "../release-v1.js";

let SCRIPT = "";
let cleanup = () => {};
let api: Server;
let apiBase = "";
let fingerprintRows = 1;

beforeAll(async () => {
  const tree = buildScriptTree();
  SCRIPT = join(tree.scripts, "nightly-export.mjs");
  cleanup = tree.cleanup;
  api = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (
      req.url !== "/admin/export-nightly/fingerprint" ||
      req.headers.authorization !== "Bearer k"
    ) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    const e = { rows: fingerprintRows, latest: "2026-12-01" };
    res.end(
      JSON.stringify({
        directory: { governments: e },
        meetings: { meetings: e },
        links: { meeting_documents: e },
        finance: { src_census_finance: e },
        officials: { officials: e },
        jobs: { src_census_employment: e },
        permits: { src_census_bps: e },
        water: { src_epa_water_systems: e },
        opioid: { src_opioid_payments: e },
      }),
    );
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
}, 120_000);
afterAll(() => {
  api.close();
  cleanup();
});

const tables = [V1_DIRECTORY, ...V1_TABLES];

function rawFolder(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), "odw-raw-"));
  for (const t of tables) {
    writeFileSync(join(dir, `${t.file}.csv`), `id\n${tag}-${t.name}\n`);
    writeFileSync(join(dir, `${t.file}.parquet`), `PAR1${tag}${t.name}`);
  }
  writeFileSync(
    join(dir, "manifest-v1.json"),
    JSON.stringify({ tables: tables.map((t) => ({ table: t.name, rows: 7, governments: 3 })) }),
  );
  return dir;
}

function run(store: string, raw: string, now: string, extra: string[] = []) {
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(
      process.execPath,
      [
        SCRIPT,
        ...extra,
        "--store-dir",
        store,
        "--raw-dir",
        raw,
        "--out",
        join(store, "..", "built"),
        "--api",
        apiBase,
        "--dictionary",
        DICTIONARY,
        "--now",
        now,
      ],
      {
        env: {
          ...process.env,
          ADMIN_SECRET: "k",
          NODE_USE_ENV_PROXY: "",
          HTTPS_PROXY: "",
          HTTP_PROXY: "",
        },
      },
    );
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("close", (code) => done({ code, out, err }));
  });
}
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));

describe("nightly-export.mjs", { timeout: 30_000 }, () => {
  it("publishes, stamps, skips unchanged and identical nights, and keeps the newest 30", async () => {
    const root = mkdtempSync(join(tmpdir(), "odw-store-"));
    const store = join(root, "store");
    mkdirSync(store);
    const raw = rawFolder("a");

    // Night 1: nothing published yet.
    let r = await run(store, raw, "2026-12-14T04:50:00.000Z");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("published 2026-12-14");
    for (const f of NIGHTLY_FILE_NAMES) expect(existsSync(join(store, "2026-12-14", f))).toBe(true);
    expect(readJson(join(store, "latest.json"))).toMatchObject({ date: "2026-12-14" });
    const manifest = readJson(join(store, "2026-12-14", "manifest.json")) as {
      build_date: string;
      schema_version: string;
      files: { name: string; bytes: number; sha256: string; rows: number }[];
    };
    expect(manifest).toMatchObject({ build_date: "2026-12-14", schema_version: "1" });
    expect(manifest.files).toHaveLength(NIGHTLY_PACKS.length * 2);
    const meetingsZip = readFileSync(join(store, "2026-12-14", "odw-meetings-csv.zip"));
    const entry = manifest.files.find((f) => f.name === "odw-meetings-csv.zip")!;
    expect(entry.bytes).toBe(meetingsZip.length);
    expect(entry.rows).toBe(28);
    const members = unzipSync(new Uint8Array(meetingsZip));
    expect(Object.keys(members).sort()).toEqual(
      [
        "DATA-DICTIONARY.md",
        "VERSION.txt",
        "odw-agenda-items.csv",
        "odw-meeting-pages.csv",
        "odw-meetings.csv",
        "odw-votes.csv",
      ].sort(),
    );
    expect(new TextDecoder().decode(members["VERSION.txt"])).toContain("build_date: 2026-12-14");

    // Night 2: fingerprint unchanged → exits at the check, builds nothing.
    r = await run(store, raw, "2026-12-15T04:50:00.000Z");
    expect(r.code).toBe(0);
    expect(r.out).toContain("unchanged since 2026-12-14");
    expect(existsSync(join(store, "2026-12-15"))).toBe(false);

    // Night 3: fingerprint moved but the data is byte-identical → upload skipped.
    fingerprintRows = 2;
    r = await run(store, raw, "2026-12-16T04:50:00.000Z");
    expect(r.code).toBe(0);
    expect(r.out).toContain("upload skipped");
    expect(existsSync(join(store, "2026-12-16"))).toBe(false);
    expect(readJson(join(store, "latest.json"))).toMatchObject({ date: "2026-12-14" });
    // ... and the refreshed state means night 4 stops at the check.
    r = await run(store, raw, "2026-12-17T04:50:00.000Z");
    expect(r.out).toContain("unchanged");

    // Night 5: real change → a new dated folder, latest moves, the old folder stays.
    fingerprintRows = 3;
    r = await run(store, rawFolder("b"), "2026-12-18T04:50:00.000Z");
    expect(r.code).toBe(0);
    expect(r.out).toContain("published 2026-12-18");
    expect(readJson(join(store, "latest.json"))).toMatchObject({ date: "2026-12-18" });
    expect(existsSync(join(store, "2026-12-14", "manifest.json"))).toBe(true);
    expect(readJson(join(store, "index.json"))).toEqual({ dates: ["2026-12-14", "2026-12-18"] });

    // Retention: with 30 dates already kept, a 31st deletes the oldest folder's files.
    const dates = Array.from({ length: 29 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
    for (const d of dates) {
      mkdirSync(join(store, d), { recursive: true });
      writeFileSync(join(store, d, "manifest.json"), "{}");
    }
    writeFileSync(join(store, "index.json"), JSON.stringify({ dates: [...dates, "2026-12-14"] }));
    fingerprintRows = 4;
    r = await run(store, rawFolder("c"), "2026-12-19T04:50:00.000Z");
    expect(r.code).toBe(0);
    expect(r.out).toContain("pruned 2026-11-01");
    expect(existsSync(join(store, "2026-11-01", "manifest.json"))).toBe(false);
    expect(existsSync(join(store, "2026-11-02", "manifest.json"))).toBe(true);
    expect((readJson(join(store, "index.json")) as { dates: string[] }).dates).toHaveLength(30);
  });

  it("fails loudly, publishing nothing, when a file was not produced or the api answers an error", async () => {
    const root = mkdtempSync(join(tmpdir(), "odw-store-"));
    const store = join(root, "store");
    mkdirSync(store);
    const raw = rawFolder("a");
    writeFileSync(join(raw, "odw-finance.parquet.gone"), "");
    const bad = mkdtempSync(join(tmpdir(), "odw-raw-"));
    writeFileSync(join(bad, "manifest-v1.json"), JSON.stringify({ tables: [] }));
    fingerprintRows = 9;
    let r = await run(store, bad, "2026-12-14T04:50:00.000Z");
    expect(r.code).toBe(1);
    expect(r.err).toContain("nightly export failed");
    expect(existsSync(join(store, "latest.json"))).toBe(false);

    r = await run(store, raw, "2026-12-14T04:50:00.000Z", ["--api", `${apiBase}/nope`]);
    expect(r.code).toBe(1);
    expect(existsSync(join(store, "latest.json"))).toBe(false);
  });
});
