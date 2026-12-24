// scripts/zenodo-deposit.mjs against a fake Zenodo and a folder store: no token skips cleanly,
// the first deposit creates the record, an unchanged month is skipped, a changed month adds a
// version to the same concept record, and a failed upload surfaces.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildScriptTree } from "./script-tree.js";
import {
  NIGHTLY_FILE_NAMES,
  NIGHTLY_FORMATS,
  NIGHTLY_PACKS,
  buildNightlyManifest,
  nightlyZipName,
  type NightlyFileInfo,
} from "../nightly-fingerprint.js";
import { SCREEN_MODE } from "../screen-mode.js";
import { V1_AGENDA_ITEMS, v1CsvHeader, v1CsvLines, type V1Row } from "../release-v1.js";
import { ZENODO_FILES } from "../zenodo.js";

let SCRIPT = "";
let cleanup = () => {};
let server: Server;
let base = "";
const calls: string[] = [];
const uploaded: Record<string, number> = {};
let failUploads = false;

beforeAll(async () => {
  const tree = buildScriptTree();
  SCRIPT = join(tree.scripts, "zenodo-deposit.mjs");
  cleanup = tree.cleanup;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      const url = req.url ?? "";
      calls.push(`${req.method} ${url}`);
      const ok = (body: unknown, status = 200) => {
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== "Bearer tok") return ok({ message: "no" }, 401);
      const draft = (id: number, files: unknown[] = []) => ({
        id,
        files,
        links: {
          bucket: `${base}/files/b${id}`,
          self: `${base}/api/deposit/depositions/${id}`,
          publish: `${base}/api/deposit/depositions/${id}/actions/publish`,
        },
      });
      if (req.method === "POST" && url === "/api/deposit/depositions") return ok(draft(10), 201);
      if (req.method === "POST" && url === "/api/deposit/depositions/10/actions/newversion")
        return ok({ links: { latest_draft: `${base}/api/deposit/depositions/11` } }, 201);
      if (req.method === "GET" && url === "/api/deposit/depositions/11")
        return ok(
          draft(11, [
            { filename: "old.zip", links: { self: `${base}/api/deposit/depositions/11/files/f1` } },
          ]),
        );
      if (req.method === "DELETE") return ok(null, 204);
      if (req.method === "PUT" && url.startsWith("/files/")) {
        if (failUploads) return ok({ message: "disk full" }, 400);
        uploaded[url] = Buffer.concat(chunks).length;
        return ok({ key: url }, 201);
      }
      if (req.method === "PUT" && url.startsWith("/api/deposit/depositions/"))
        return ok(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (req.method === "POST" && url.endsWith("/actions/publish")) {
        const id = Number(/depositions\/(\d+)\//.exec(url)![1]);
        return ok({
          id,
          doi: `10.5281/zenodo.${id}`,
          conceptdoi: "10.5281/zenodo.9",
          links: { html: `https://zenodo.example/records/${id}` },
        });
      }
      return ok({ message: "unexpected" }, 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(() => {
  server.close();
  cleanup();
});

const hex = (c: string) => c.repeat(64);
const recordFile = (store: string) => join(store, "record.json");
const MEETINGS_CSV = nightlyZipName("meetings", "csv");
const ITEMS = Array.from({ length: 400 }, (_, i) => ({
  item_id: i + 1,
  meeting_id: 5000 + i,
  title: `Item ${i + 1}`,
  section: null,
  matter_file: null,
  action: null,
  updated_at: "x",
}));
const meetingsZip = (content: string) =>
  Buffer.from(
    zipSync(
      {
        "odw-agenda-items.csv": strToU8(
          v1CsvHeader(V1_AGENDA_ITEMS) +
            v1CsvLines(V1_AGENDA_ITEMS, ITEMS as unknown as readonly V1Row[]),
        ),
        "x.txt": strToU8(content),
      },
      { mtime: new Date("2026-12-14T00:00:00Z") },
    ),
  );
const bytesOf = (content: string, name: string) =>
  name === MEETINGS_CSV ? meetingsZip(content) : Buffer.from(`data-${content}-${name}`);
/** Publishes a build and writes the stored record it is compared with. */
function publish(store: string, date: string, content: string, record: object = {}) {
  const files: NightlyFileInfo[] = NIGHTLY_PACKS.flatMap((p) =>
    NIGHTLY_FORMATS.map((format) => ({
      name: nightlyZipName(p.id, format),
      pack: p.id,
      format,
      rows: 3,
      tables: [],
      bytes: 5,
      sha256: createHash("sha256")
        .update(bytesOf(content, nightlyZipName(p.id, format)))
        .digest("hex"),
      content_sha256: hex(content),
    })),
  );
  const manifest = buildNightlyManifest({
    builtAt: `${date}T04:50:00Z`,
    files,
    fingerprint: {
      directory: {},
      meetings: {},
      finance: {},
      officials: {},
      links: {},
      jobs: {},
      permits: {},
      water: {},
      opioid: {},
    },
  });
  mkdirSync(join(store, date), { recursive: true });
  for (const n of NIGHTLY_FILE_NAMES)
    writeFileSync(
      join(store, date, n),
      n === "manifest.json" ? JSON.stringify(manifest) : bytesOf(content, n),
    );
  writeFileSync(join(store, "latest.json"), JSON.stringify({ date }));
  writeFileSync(recordFile(store), JSON.stringify({ items: ITEMS, takedowns: [], ...record }));
}

function run(
  store: string,
  env: Record<string, string>,
  extra: string[] = [],
  record: string | null = recordFile(store),
) {
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(
      process.execPath,
      [
        SCRIPT,
        ...extra, // first: the script takes the first of a repeated option
        "--store-dir",
        store,
        "--zenodo-api",
        `${base}/api`,
        ...(record ? ["--record", record] : []),
      ],
      {
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: "",
          HTTPS_PROXY: "",
          HTTP_PROXY: "",
          ZENODO_TOKEN: "",
          ...env,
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

describe("zenodo-deposit.mjs", { timeout: 30_000 }, () => {
  it("skips cleanly, with a clear line and no call, when ZENODO_TOKEN is absent", async () => {
    const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
    publish(store, "2026-12-14", "a");
    const before = calls.length;
    const r = await run(store, {});
    expect(r.code).toBe(0);
    expect(r.out).toContain("ZENODO_TOKEN is not set: skipping the Zenodo deposit");
    expect(calls.length).toBe(before);
    expect(existsSync(join(store, "zenodo.json"))).toBe(false);
  });

  it.runIf(SCREEN_MODE === "names")("deposits nothing while names are masked", async () => {
    const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
    publish(store, "2026-12-14", "a");
    const before = calls.length;
    const r = await run(store, { ZENODO_TOKEN: "tok" });
    expect(r.code).toBe(1);
    expect(r.err).toContain("REFUSED: names are masked in this setting");
    expect(calls.length).toBe(before);
  });

  describe.runIf(SCREEN_MODE === "full")("with text as published", () => {
    it("creates the record, skips an unchanged month, then adds a version to the same record", async () => {
      const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
      publish(store, "2026-12-14", "a");
      const dry = await run(store, { ZENODO_TOKEN: "tok" }, ["--dry-run"]);
      expect(dry.out).toContain("dry run");
      expect(existsSync(join(store, "zenodo.json"))).toBe(false);

      let r = await run(store, { ZENODO_TOKEN: "tok" });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(Object.keys(uploaded).filter((k) => k.startsWith("/files/b10/"))).toHaveLength(
        ZENODO_FILES.length,
      );
      const state: unknown = JSON.parse(readFileSync(join(store, "zenodo.json"), "utf8"));
      expect(state).toMatchObject({
        concept_doi: "10.5281/zenodo.9",
        version_doi: "10.5281/zenodo.10",
        latest_id: 10,
        build_date: "2026-12-14",
      });

      // A month later, the same data: skipped.
      publish(store, "2027-01-01", "a");
      const before = calls.length;
      r = await run(store, { ZENODO_TOKEN: "tok" });
      expect(r.code).toBe(0);
      expect(r.out).toContain(
        "no deposit this month: data unchanged since the deposit of 2026-12-14",
      );
      expect(calls.length).toBe(before);

      // Changed data: a new version of the same concept record (10 → draft 11, old file removed).
      publish(store, "2027-01-02", "b");
      r = await run(store, { ZENODO_TOKEN: "tok" });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(calls).toContain("POST /api/deposit/depositions/10/actions/newversion");
      expect(calls).toContain("DELETE /api/deposit/depositions/11/files/f1");
      expect(Object.keys(uploaded).filter((k) => k.startsWith("/files/b11/"))).toHaveLength(
        ZENODO_FILES.length,
      );
      expect(JSON.parse(readFileSync(join(store, "zenodo.json"), "utf8"))).toMatchObject({
        concept_doi: "10.5281/zenodo.9",
        version_doi: "10.5281/zenodo.11",
        latest_id: 11,
        build_date: "2027-01-02",
      });
    });

    it("refuses, before any Zenodo call and even with --force, a build that is not the record", async () => {
      const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
      const refused = async (why: RegExp, extra: string[] = []) => {
        const before = calls.length;
        const r = await run(store, { ZENODO_TOKEN: "tok" }, extra);
        expect(r.code).toBe(1);
        expect(r.err).toMatch(why);
        expect(calls.length).toBe(before);
        expect(existsSync(join(store, "zenodo.json"))).toBe(false);
      };
      const changed = ITEMS.map((r) => (r.item_id === 7 ? { ...r, title: "Other words" } : r));
      publish(store, "2027-01-01", "a", { items: changed });
      await refused(/REFUSED: items that differ from the stored record: 1 \(item 7\)/);
      await refused(/REFUSED/, ["--force"]);
      await refused(/REFUSED/, ["--dry-run"]);
      publish(store, "2027-01-01", "a", { items: [] });
      await refused(/differ from the stored record: 400/);
      const down = { meeting_id: 5006, words: ["Item"] };
      publish(store, "2027-01-01", "a", { takedowns: [{ ...down, since: "2027-01-02" }] });
      await refused(/on request in 1 places after this build started/);
      // An own-website removal has no meeting.
      const site = { meeting_id: null, words: ["Item"], since: "2027-01-02" };
      publish(store, "2027-01-01", "a", { takedowns: [site] });
      await refused(/on request in 1 places after this build started/);
      publish(store, "2027-01-01", "a", { takedowns: [{ ...down, since: "2026-12-02" }] });
      await refused(/still shows words removed on request: 1 \(item 7\)/);
      writeFileSync(recordFile(store), "{");
      await refused(/zenodo deposit failed/);
    });

    it("refuses files that are not the ones the manifest lists, and can deposit a dated build", async () => {
      const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
      publish(store, "2027-01-01", "a");
      publish(store, "2027-01-02", "b");
      const zip = join(store, "2027-01-01", "odw-finance-csv.zip");
      const good = readFileSync(zip);
      writeFileSync(zip, "swapped");
      const bad = await run(store, { ZENODO_TOKEN: "tok" }, ["--build-date", "2027-01-01"]);
      expect(bad.err).toContain("is not the file its manifest lists");
      writeFileSync(zip, good);
      const ok = await run(store, { ZENODO_TOKEN: "tok" }, ["--build-date", "2027-01-01"]);
      expect(ok.err).toBe("");
      expect(ok.out).toContain("depositing the 2027-01-01 build");
      expect(ok.out).toContain("record check: 400 agenda items equal the stored record");
    });

    it("surfaces a failed upload, names the draft, and records no deposit", async () => {
      const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
      publish(store, "2026-12-14", "a");
      failUploads = true;
      const r = await run(store, { ZENODO_TOKEN: "tok" });
      failUploads = false;
      expect(r.code).toBe(1);
      expect(r.err).toContain("disk full");
      expect(r.err).toContain("delete it on Zenodo before running again");
      expect(existsSync(join(store, "zenodo.json"))).toBe(false);
    });

    it("stops before any Zenodo call when a published file is missing from the store", async () => {
      const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
      mkdirSync(join(store, "2026-12-14"), { recursive: true });
      publish(store, "2026-12-14", "a");
      const { unlinkSync } = await import("node:fs");
      unlinkSync(join(store, "2026-12-14", "odw-finance-csv.zip"));
      const before = calls.length;
      const r = await run(store, { ZENODO_TOKEN: "tok" });
      expect(r.code).toBe(1);
      expect(r.err).toContain("odw-finance-csv.zip is missing");
      expect(calls.length).toBe(before);
    });
  });

  it("holds every deposit on the real host until names in a permanent copy are decided", async () => {
    const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
    publish(store, "2027-01-01", "a");
    const real = ["--zenodo-api", "https://zenodo.org/api", "--force"];
    const r = await run(store, { ZENODO_TOKEN: "tok" }, real, null);
    expect(r.code).toBe(1);
    expect(r.err).toContain("a permanent copy may hold them is not decided");
  });

  it("takes no other record than the stored one for the real host", async () => {
    const store = mkdtempSync(join(tmpdir(), "odw-zs-"));
    publish(store, "2027-01-01", "a");
    const r = await run(store, { ZENODO_TOKEN: "tok" }, ["--zenodo-api", "https://zenodo.org/api"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("for rehearsals");
  });
});
