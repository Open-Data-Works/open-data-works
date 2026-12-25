// The check of a published build (scripts/nightly-check.mjs), run on a small build served locally.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { parquetWriteBuffer } from "hyparquet-writer";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  NIGHTLY_FORMATS,
  NIGHTLY_PACKS,
  nightlyZipName,
  type NightlyPackId,
} from "../nightly-fingerprint.js";
import { packZip } from "../nightly-pack.js";
import {
  V1_DIRECTORY,
  V1_TABLES,
  v1CsvHeader,
  v1CsvLines,
  v1ParquetColumns,
  type V1Row,
  type V1Table,
} from "../release-v1.js";
import { runNode } from "./script-run.js";
import { buildScriptTree } from "./script-tree.js";

const DAY = "2026-12-26";
const BEFORE = "2026-12-24"; // a day without a build between them
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const tableOf = (name: string): V1Table =>
  [V1_DIRECTORY, ...V1_TABLES].find((t) => t.name === name)!;

/** Row k of a table: every column has a value, and every id points at row k of its own table. */
const rowOf = (t: V1Table, k: number): V1Row =>
  Object.fromEntries(
    t.columns.map((c) => {
      if (/_id$/.test(c.name) || c.type !== "string")
        return [c.name, c.type === "string" ? String(k) : k];
      return [c.name, c.name.endsWith("_url") ? `https://a.example/${k}` : `Say "${k}", é\nend`];
    }),
  );

interface Build {
  /** Changes a table's rows, in both formats or in one. */
  rows?: (table: string, rows: V1Row[], format: string) => V1Row[];
  csv?: (table: string, text: string) => string;
  manifest?: (m: { files: { name: string; sha256: string }[]; not_rebuilt?: unknown }) => void;
  without?: string;
  size?: number;
}
const served = new Map<string, Uint8Array>();

function publish(day: string, b: Build = {}): void {
  const files = NIGHTLY_PACKS.flatMap((pack) =>
    NIGHTLY_FORMATS.map((format) => {
      const all = Array.from({ length: b.size ?? 3 }, (_, i) => i + 1);
      const tables = pack.tables.map((name) => {
        const t = tableOf(name);
        const plain = all.map((k) => rowOf(t, k));
        return { t, rows: b.rows?.(name, plain, format) ?? plain };
      });
      const members = tables.map(({ t, rows }) => {
        const text = v1CsvHeader(t) + v1CsvLines(t, rows);
        const data =
          format === "csv"
            ? new TextEncoder().encode(b.csv?.(t.name, text) ?? text)
            : new Uint8Array(parquetWriteBuffer({ columnData: v1ParquetColumns(t, rows) }));
        return { name: `${t.file}.${format}`, data };
      });
      const dictionary = { name: "DATA-DICTIONARY.md", data: new TextEncoder().encode("words") };
      const zip = packZip(day, pack.id, format, [...members, dictionary]);
      const name = nightlyZipName(pack.id, format);
      if (name !== b.without) served.set(`/${day}/${name}`, zip);
      const counts = tables.map(({ t, rows }) => ({
        table: t.name,
        rows: rows.length,
        governments: new Set(rows.map((r) => r["government_id"]).filter(Boolean)).size,
      }));
      return { name, pack: pack.id, format, tables: counts, bytes: zip.length, sha256: sha(zip) };
    }),
  );
  const manifest = { build_date: day, built_at: `${day}T04:45:00Z`, files };
  b.manifest?.(manifest);
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  served.set(`/${day}/manifest.json`, bytes);
  served.set("/latest/manifest.json", bytes);
}

let server: Server;
let tree: ReturnType<typeof buildScriptTree>;
beforeAll(async () => {
  tree = buildScriptTree();
  server = createServer((req, res) => {
    const body = served.get(req.url ?? "");
    if (!body) res.statusCode = 404;
    res.end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  tree.cleanup();
});
let env: NodeJS.ProcessEnv = {};
beforeEach(() => {
  env = { ADMIN_SECRET: "", HOME: tree.repo };
  served.clear();
  publish(BEFORE);
});

const site = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const check = async (...args: string[]) => {
  const data = site();
  const run = await runNode(
    [join(tree.scripts, "nightly-check.mjs"), "--data", data, ...args],
    tree.repo,
    env,
  );
  /** Everything said about one file: its verdict, then the reasons. */
  const about = (pack: NightlyPackId, format: string) => {
    const lines = run.stdout.split("\n");
    const at = lines.findIndex((l) => l.endsWith(`  ${nightlyZipName(pack, format as "csv")}`));
    const end = lines.findIndex((l, i) => i > at && !l.startsWith("      "));
    return lines.slice(at, end).map((l) => l.trim());
  };
  return { ...run, about };
};
/** Changes row 2 of one table. */
const second = (table: string, change: V1Row) => (name: string, rows: V1Row[]) =>
  name === table ? rows.map((r, i) => (i === 1 ? { ...r, ...change } : r)) : rows;

describe("nightly-check.mjs", { timeout: 30_000 }, () => {
  it("passes a sound build, and compares it with the last one there is", async () => {
    publish(DAY);
    const { code, stdout, stderr } = await check();
    expect(stdout, stderr).toContain("PASS: all 18 files");
    expect(stdout).toContain(`compared with the build of ${BEFORE}`);
    expect(stdout).not.toContain("FAIL");
    expect(stdout).toContain("end time was not checked");
    expect(code).toBe(0);
  });

  it("checks the end time in the api's status when it has the key", async () => {
    publish(DAY);
    env = { ...env, ADMIN_SECRET: "x", GAPMAP_API_URL: site() };
    const status = (latest: object) =>
      served.set(
        "/admin/export-nightly/status",
        new TextEncoder().encode(JSON.stringify({ latest })),
      );
    const latest = { date: DAY, built_at: `${DAY}T04:45:00Z` };
    status({ ...latest, finished_at: `${DAY}T06:00:00Z` });
    expect((await check()).code).toBe(0);
    status(latest);
    const without = await check();
    expect(without.stdout).toContain("FAIL  status: finished_at is absent");
    expect(without.code).toBe(1);
  });

  it("names what is wrong with the rows of each file, and passes the others", async () => {
    const changes = [
      second("meetings", { meeting_id: 1 }),
      second("agenda_items", { meeting_id: 77 }),
      second("officials", { government_id: "99" }),
      second("epa_water_systems", { name: "undefined" }),
      (name: string, rows: V1Row[]) =>
        name === "census_employment" ? rows.map((r) => ({ ...r, function_name: null })) : rows,
      (name: string, rows: V1Row[]) => (name === "census_finance" ? rows.slice(0, 2) : rows),
    ];
    publish(DAY, {
      rows: (name, rows, format) => {
        const out = changes.reduce((r, change) => change(name, r), rows);
        return format === "parquet" ? second("opioid_payments", { state: "XX" })(name, out) : out;
      },
    });
    const { code, stdout, about } = await check();
    expect(about("meetings", "csv")).toEqual([
      "FAIL  odw-meetings-csv.zip",
      "odw-meetings: 1 rows whose meeting_id is there twice (first: 1)",
      "odw-agenda-items: 1 meeting_id values are not in odw-meetings (first: 77)",
      "odw-votes: 1 meeting_id values are not in odw-meetings (first: 2)",
    ]);
    expect(about("meetings", "parquet")).toEqual([
      "FAIL  odw-meetings-parquet.zip",
      "its CSV fails",
    ]);
    expect(about("officials", "csv")[1]).toBe(
      "odw-officials: 1 government_id values are not in odw-governments (first: 99)",
    );
    expect(about("water", "csv")[1]).toContain('1 name cells that say "undefined"');
    expect(about("jobs", "csv")[1]).toBe("odw-jobs: no row has a value in function_name");
    expect(about("finance", "csv")[1]).toBe("odw-finance: 2 rows, the build before had 3");
    expect(about("opioid", "csv")).toEqual(["PASS  odw-opioid-csv.zip"]);
    expect(about("opioid", "parquet")[1]).toContain(
      "a value differs from the CSV's in rows 1 to 3",
    );
    expect(about("permits", "csv")).toEqual(["PASS  odw-permits-csv.zip"]);
    // The links files point at the meeting that is gone, too.
    expect(about("links", "csv")[1]).toContain("odw-meeting-documents: 1 meeting_id");
    expect(stdout).toContain("FAIL: 13 of 18 files");
    expect(code).toBe(1);
  });

  it("names a file that is missing, not as listed, not rebuilt or not readable", async () => {
    publish(DAY, {
      without: "odw-water-parquet.zip",
      csv: (name, text) =>
        name === "census_finance"
          ? `${text}"cut`
          : name === "officials"
            ? text.replace("official_id,", "person_id,")
            : name === "epa_water_systems"
              ? text.replace("\r\n", "\r\nextra,")
              : text,
      manifest: (m) => {
        m.files.find((f) => f.name === "odw-jobs-csv.zip")!.sha256 = "0".repeat(64);
        m.not_rebuilt = [{ pack: "permits", files_from: DAY }];
      },
    });
    const { code, about } = await check("--date", DAY);
    expect(about("water", "parquet")[1]).toBe("listed in the manifest and not there");
    expect(about("water", "csv")[1]).toContain("1 rows with another number of cells");
    expect(about("jobs", "csv")[1]).toBe("not the manifest's sha256");
    expect(about("jobs", "parquet")[1]).toContain("no CSV to compare it with");
    expect(about("permits", "csv")[1]).toBe(`not rebuilt: the files of ${DAY}`);
    expect(about("finance", "csv")[1]).toContain("not readable as CSV after line 4");
    expect(about("officials", "csv")[1]).toContain("its columns are person_id");
    expect(code).toBe(1);
  });

  it("says when it cannot run at all", async () => {
    const { code, stderr } = await check("--date", DAY);
    expect(stderr).toContain("there is no build at");
    expect(code).toBe(2);
    expect((await check("--date", "today")).code).toBe(2);
  });
});
