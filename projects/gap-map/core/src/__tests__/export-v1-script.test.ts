// scripts/export-v1.mjs, the fallback for the nightly job, run for real: a seeded database behind a
// local api, every table written and read back. Until 2026-12-23 no test ran it on rows, and a new
// column type that its own read-back check refused went unnoticed.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listPageExtractions } from "../meetings-page.js";
import { withPublishDecisions } from "../meetings-links.js";
import {
  V1_TABLES,
  isV1SqlTable,
  v1CsvHeader,
  v1CsvLines,
  v1ExportCount,
  v1ExportPage,
  type V1Row,
} from "../release-v1.js";
import { NOW, exported, seeded } from "./export-seed.js";
import { buildScriptTree } from "./script-tree.js";

let db: D1Database;
let api: Server;
let script = "";
let out = "";
let cleanup = () => {};
const unknown: string[] = [];

/** The admin reads the script makes (workers/api/src/routes), from the same core functions. */
async function answer(url: URL): Promise<unknown> {
  const q = url.searchParams;
  const table = q.get("table");
  if (url.pathname === "/admin/agenda-items/name-screen") return { pending: 0, version: "test" };
  if (url.pathname === "/admin/export-v1/page" && isV1SqlTable(table))
    return v1ExportPage(db, table, Number(q.get("after")), Number(q.get("limit")));
  if (url.pathname === "/admin/export-v1/count" && isV1SqlTable(table))
    return v1ExportCount(db, table);
  if (url.pathname === "/admin/meetings/extractions") {
    const items = await listPageExtractions(db, {
      state: q.get("state")!,
      afterId: Number(q.get("after_id")),
      limit: Number(q.get("limit")),
    });
    return { items: await withPublishDecisions(db, items, NOW) };
  }
  unknown.push(url.pathname + url.search);
  return null;
}

beforeAll(async () => {
  db = await seeded();
  // Not in the seed: export-rules.test.ts records a hash of its rows.
  await db.prepare("UPDATE agenda_items SET sequence = id").run();
  const sizes = ["1", "2", "3_4", "5p"];
  await db
    .prepare(
      `UPDATE src_census_bps SET population = 900, months_reported = 12, ${sizes
        .map((n) => `rep_bldgs_${n} = 2, rep_units_${n} = 3, rep_value_${n} = 5000000000`)
        .join(", ")}`, // more dollars than 32 bits hold
    )
    .run();
  await db
    .prepare("UPDATE src_epa_water_systems SET population_served = 800, service_connections = 300")
    .run();
  const tree = buildScriptTree();
  script = join(tree.scripts, "export-v1.mjs");
  cleanup = tree.cleanup;
  out = mkdtempSync(join(tmpdir(), "odw-export-v1-"));
  api = createServer((req, res) => {
    void answer(new URL(req.url ?? "/", "http://localhost")).then(
      (body) => {
        res.statusCode = body === null ? 404 : 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(body ?? {}));
      },
      (err: unknown) => {
        res.statusCode = 422;
        res.end(JSON.stringify({ error: String(err) }));
      },
    );
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
}, 120_000);
afterAll(() => {
  api.close();
  cleanup();
  rmSync(out, { recursive: true, force: true });
});

function run(...args: string[]) {
  const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  return new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(process.execPath, [script, "--api", base, "--out", out, ...args], {
      env: {
        ...process.env,
        ADMIN_SECRET: "k",
        NODE_USE_ENV_PROXY: "",
        HTTPS_PROXY: "",
        HTTP_PROXY: "",
      },
    });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    p.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    p.on("close", (code) => done({ code, out: stdout, err: stderr }));
  });
}
interface Manifest {
  tables: { table: string; rows: number; governments: number }[];
}
const governmentsOf = (rows: V1Row[]) =>
  new Set(rows.map((r) => r["government_id"]).filter(Boolean)).size;

describe("export-v1.mjs on real rows", { timeout: 30_000 }, () => {
  it("writes every table: the CSV and the Parquet file hold exactly the exported rows", async () => {
    const r = await run();
    expect(r.code, r.err).toBe(0);

    expect(unknown).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(out, "manifest-v1.json"), "utf8")) as Manifest;
    expect(manifest.tables.map((t) => t.table)).toEqual(V1_TABLES.map((t) => t.name));
    for (const [i, table] of V1_TABLES.entries()) {
      const rows = (await exported(db, table.name)).rows as V1Row[];
      expect(rows.length, `${table.name}: seed a row for it in export-seed.ts`).toBeGreaterThan(0);
      expect(manifest.tables[i]).toMatchObject({
        rows: rows.length,
        governments: governmentsOf(rows),
      });
      expect(readFileSync(join(out, `${table.file}.csv`), "utf8"), table.name).toBe(
        v1CsvHeader(table) + v1CsvLines(table, rows),
      );
      const bytes = readFileSync(join(out, `${table.file}.parquet`));
      const back = (await parquetReadObjects({
        file: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      })) as Record<string, unknown>[];
      const plain = back.map((b) =>
        Object.fromEntries(
          Object.entries(b).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : (v ?? null)]),
        ),
      );
      expect(plain, table.name).toEqual(rows);
    }
  }, 60_000);

  it("estimates every table without writing", async () => {
    const r = await run("--dry-run");
    expect(r.code, r.err).toBe(0);

    const { tables } = JSON.parse(r.out) as Manifest;
    for (const t of tables) {
      const rows = (await exported(db, t.table)).rows as V1Row[];
      expect(t).toMatchObject({ rows: rows.length, governments: governmentsOf(rows) });
    }
  }, 60_000);
});

it("seeds a value for every column that is not text, so each Parquet type is written", async () => {
  const empty = [];
  for (const table of V1_TABLES) {
    const rows = (await exported(db, table.name)).rows as V1Row[];
    for (const c of table.columns)
      if (c.type !== "string" && rows.every((r) => (r[c.name] ?? null) === null))
        empty.push(`${table.name}.${c.name}`);
  }
  expect(empty).toEqual([]);
});
