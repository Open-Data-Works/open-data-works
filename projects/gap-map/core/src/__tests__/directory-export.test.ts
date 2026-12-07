import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EXPORT_COLUMNS,
  EXPORT_PAGE_MAX,
  ExportError,
  extractRows,
  mergeExportRows,
  summarizeExport,
  toCsv,
  toJson,
} from "../directory-export.js";
import type { ExportRow, ExportSummary } from "../directory-export.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// The export query (ops/queries/30-export-directory.sql) runs against the real migrations.
const QUERY = resolve(__dirname, "../../../ops/queries/30-export-directory.sql");
const sql = () =>
  readFileSync(QUERY, "utf8")
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n")
    .trim();

async function seeded() {
  const { sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "100", name: "Union Township", status: "found", population: 6000, state: "OH" },
    { id: "200", name: 'Café, "Old" Town', status: "found", population: 50, state: "PA" },
    { id: "300", name: "No Site Township", status: "confirmed_none", population: 900 },
    { id: "400", name: "Maybe Township", status: "none_found", population: 10 },
    { id: "500", name: "Unknown Township", population: 20 },
    // Status withdrawn back to unresolved but the old url and candidate still on the row.
    { id: "600", name: "Withdrawn Township", status: "unresolved", population: 30 },
    // Found, but its candidate was never accepted (2 such rows live on 2026-11-25).
    { id: "700", name: "Shaky Township", status: "found", population: 40 },
  ]);
  const cand = (id: number, gid: string, url: string, source: string, verdict: string) =>
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, source_ref, found_at, verdict, verified_at)
         VALUES (?, ?, ?, ?, 'https://claude.ai/code/session_redacted02', '2026-10-01', ?, '2026-10-02T03:04:05Z')`,
      )
      .all(id, gid, url, source, verdict);
  cand(11, "100", "https://union.gov/", "cisa_dotgov", "accepted");
  cand(22, "200", "https://cafe.example/", "ai", "accepted");
  cand(66, "600", "https://gone.example/", "census", "rejected");
  cand(77, "700", "https://shaky.example/", "directory", "inconclusive");
  const site = (gid: string, url: string, cid: number) =>
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ?, checked_at = '2026-10-03' WHERE government_id = ?`,
      )
      .all(url, cid, gid);
  site("100", "https://union.gov/", 11);
  site("200", "https://cafe.example/", 22);
  site("700", "https://shaky.example/", 77);
  sqlite
    .prepare(
      `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
       VALUES ('600', 'https://gone.example/', 'unresolved', 66, '2026-10-01')`,
    )
    .all();
  sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '400'`).all();
  return sqlite;
}

type Db = Awaited<ReturnType<typeof seeded>>;
const page = (db: Db, after: string, limit: string) =>
  db.prepare(sql()).all(after, limit) as unknown as ExportRow[];

function allPages(db: Db, size: string): ExportRow[][] {
  const pages: ExportRow[][] = [];
  let after = "";
  for (;;) {
    const rows = page(db, after, size);
    if (rows.length === 0) break;
    pages.push(rows);
    after = rows[rows.length - 1]!.government_id as string;
  }
  return pages;
}

interface ExportDoc {
  generated_at: string;
  columns: string[];
  summary: ExportSummary;
  rows: ExportRow[];
}
const parseDoc = (text: string) => JSON.parse(text) as ExportDoc;

describe("export query", () => {
  it("selects exactly EXPORT_COLUMNS, in order", async () => {
    const rows = page(await seeded(), "", "10");
    expect(Object.keys(rows[0]!)).toEqual([...EXPORT_COLUMNS]);
  });

  it("gives the website and its provenance only for found governments", async () => {
    const rows = page(await seeded(), "", "10");
    const by = (id: string) => rows.find((r) => r.government_id === id)!;
    expect(by("100")).toMatchObject({
      website_status: "found",
      website_url: "https://union.gov/",
      candidate_id: 11,
      candidate_source: "cisa_dotgov",
      candidate_verdict: "accepted",
      verified_at: "2026-10-02T03:04:05Z",
      checked_at: "2026-10-03",
      registry_snapshot_id: 1,
      is_active: 1,
      state: "OH",
      population: 6000,
    });
    // Exported as the directory has it, with the verdict that shows it was never accepted.
    expect(by("700")).toMatchObject({
      website_status: "found",
      website_url: "https://shaky.example/",
      candidate_verdict: "inconclusive",
    });
    expect(by("300")).toMatchObject({ website_status: "confirmed_none", website_url: null });
    expect(by("400")).toMatchObject({ website_status: "none_found", is_active: 0 });
    // No government_websites row at all: unresolved, no website.
    expect(by("500")).toMatchObject({ website_status: "unresolved", website_url: null });
    // A leftover url/candidate on a row that is not found is never exported.
    expect(by("600")).toMatchObject({
      website_status: "unresolved",
      website_url: null,
      candidate_id: null,
      candidate_source: null,
      candidate_verdict: null,
      verified_at: null,
    });
  });

  it("never exports candidate source_ref (AI session links are private)", async () => {
    const text = JSON.stringify(page(await seeded(), "", "10"));
    expect(text).not.toContain("claude.ai");
  });

  it("keyset pages cover every government exactly once", async () => {
    const db = await seeded();
    const pages = allPages(db, "4");
    expect(pages.map((p) => p.length)).toEqual([4, 3]);
    expect(mergeExportRows(pages).map((r) => r.government_id)).toEqual([
      "100",
      "200",
      "300",
      "400",
      "500",
      "600",
      "700",
    ]);
  });

  it("caps the page size at EXPORT_PAGE_MAX and treats 0 or junk as 1", async () => {
    const db = await seeded();
    expect(sql()).toContain(`${EXPORT_PAGE_MAX})`);
    expect(page(db, "", "999999")).toHaveLength(7);
    expect(page(db, "", "0")).toHaveLength(1);
    expect(page(db, "", "abc")).toHaveLength(1);
  });
});

function row(over: Partial<ExportRow> = {}): ExportRow {
  const base = Object.fromEntries(EXPORT_COLUMNS.map((c) => [c, null])) as ExportRow;
  return {
    ...base,
    government_id: "1",
    name: "A",
    gov_type: "township",
    state: "IN",
    is_active: 1,
    website_status: "unresolved",
    ...over,
  };
}

describe("extractRows", () => {
  it("accepts a bare array, a D1 result, a list of D1 results and an MCP wrapper", () => {
    const r = [row()];
    expect(extractRows(r)).toEqual(r);
    expect(extractRows({ results: r })).toEqual(r);
    expect(extractRows([{ results: r }, { results: r }])).toHaveLength(2);
    expect(extractRows({ result: [{ results: r }] })).toEqual(r);
    expect(extractRows([])).toEqual([]);
  });

  it("rejects anything else", () => {
    expect(() => extractRows("x")).toThrow(ExportError);
    expect(() => extractRows({ rows: [] })).toThrow(ExportError);
  });
});

describe("mergeExportRows", () => {
  it("drops exact duplicates from overlapping pages and sorts by id", () => {
    const a = row({ government_id: "2" });
    const b = row({ government_id: "1" });
    expect(mergeExportRows([[a, b], [a]]).map((r) => r.government_id)).toEqual(["1", "2"]);
  });

  it("rejects a government that appears twice with different values", () => {
    expect(() => mergeExportRows([[row()], [row({ name: "B" })]])).toThrow(/appears twice/);
  });

  it("rejects missing and unexpected columns", () => {
    const missing: Record<string, unknown> = { ...row() };
    delete missing.verified_at;
    expect(() => mergeExportRows([[missing]])).toThrow(/missing column verified_at/);
    expect(() => mergeExportRows([[{ ...row(), source_ref: "x" }]])).toThrow(/unexpected/);
  });

  it("rejects bad values", () => {
    expect(() => mergeExportRows([[row({ website_status: "maybe" })]])).toThrow(/website_status/);
    expect(() => mergeExportRows([[row({ website_status: "found" })]])).toThrow(/website_url/);
    expect(() => mergeExportRows([[row({ website_url: "https://x/" })]])).toThrow(/website_url/);
    expect(() => mergeExportRows([[row({ government_id: "" })]])).toThrow(/government_id/);
    expect(() => mergeExportRows([[{ ...row(), population: {} }]])).toThrow(/population/);
    expect(() => mergeExportRows([["x"]])).toThrow(/not an object/);
  });

  it("returns nothing for no pages", () => {
    expect(mergeExportRows([])).toEqual([]);
  });
});

describe("toCsv", () => {
  it("writes a header, quotes only when needed, keeps non-ASCII, nulls as empty", () => {
    const csv = toCsv([
      row({ name: 'Café, "Old" Town', population: 50 }),
      row({ government_id: "2", name: "Line\nbreak" }),
    ]);
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(EXPORT_COLUMNS.join(","));
    expect(lines[1]).toBe(`1,"Café, ""Old"" Town",township,IN,,,,,50,1,unresolved,,,,,,,`);
    expect(lines[2]).toBe(`2,"Line\nbreak",township,IN,,,,,,1,unresolved,,,,,,,`);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("writes only the header for no rows", () => {
    expect(toCsv([])).toBe(`${EXPORT_COLUMNS.join(",")}\r\n`);
  });
});

describe("summary and JSON", () => {
  it("counts active governments by status and found ones by source", () => {
    const rows = [
      row({
        government_id: "1",
        website_status: "found",
        website_url: "u",
        candidate_source: "ai",
        candidate_verdict: "accepted",
      }),
      row({
        government_id: "2",
        website_status: "found",
        website_url: "u",
        candidate_source: null,
      }),
      row({ government_id: "3", website_status: "confirmed_none" }),
      row({ government_id: "4", is_active: 0 }),
    ];
    expect(summarizeExport(rows)).toEqual({
      governments: 4,
      active: 3,
      by_status: { unresolved: 0, found: 2, none_found: 0, confirmed_none: 1 },
      found_by_source: { ai: 1, unknown: 1 },
      found_not_accepted: ["2"],
    });
  });

  it("round-trips the rows with metadata", () => {
    const rows = [row()];
    const doc = parseDoc(toJson(rows, "2026-11-25T00:00:00Z"));
    expect(doc).toMatchObject({
      generated_at: "2026-11-25T00:00:00Z",
      columns: [...EXPORT_COLUMNS],
      rows,
    });
    expect(doc.summary.governments).toBe(1);
  });
});

// The script end to end, as a child process against a temporary build of core (as in
// essentials-scripts.test.ts: turbo's `test` does not build core itself).
describe("scripts/export-directory.mjs", () => {
  const CORE = resolve(__dirname, "../..");
  const TREE = mkdtempSync(join(tmpdir(), "gapmap-export-"));

  beforeAll(() => {
    mkdirSync(join(TREE, "scripts"));
    cpSync(
      resolve(CORE, "../scripts/export-directory.mjs"),
      join(TREE, "scripts/export-directory.mjs"),
    );
    cpSync(join(CORE, "package.json"), join(TREE, "core/package.json"));
    symlinkSync(join(CORE, "node_modules"), join(TREE, "core/node_modules"), "dir");
    const tsc = spawnSync(
      join(CORE, "node_modules/.bin/tsc"),
      ["--project", "tsconfig.json", "--outDir", join(TREE, "core/dist")],
      { cwd: CORE, encoding: "utf8" },
    );
    if (tsc.status !== 0) throw new Error(`core build failed: ${tsc.stdout}${tsc.stderr}`);
  }, 120_000);

  afterAll(() => rmSync(TREE, { recursive: true, force: true }));

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(TREE, "scripts/export-directory.mjs"), ...args], {
      encoding: "utf8",
    });

  it("turns saved query pages into directory.csv and directory.json", async () => {
    const pagesDir = join(TREE, "pages");
    mkdirSync(pagesDir);
    // Saved the way the D1 MCP tool returns results: a list of { results }.
    allPages(await seeded(), "4").forEach((p, i) =>
      writeFileSync(join(pagesDir, `page-${i + 1}.json`), JSON.stringify([{ results: p }])),
    );
    const out = join(TREE, "out");
    const r = run(pagesDir, "--out", out, "--as-of", "2026-11-25T00:00:00Z", "--expect", "7");
    expect(r.stderr).toBe(
      "warning: 1 found website(s) rest on a candidate that is not accepted (see candidate_verdict): 700\n",
    );
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ pages: 2, governments: 7, active: 6 });
    const csv = readFileSync(join(out, "directory.csv"), "utf8").split("\r\n");
    expect(csv).toHaveLength(9); // header + 7 rows + trailing empty
    expect(csv[1]).toContain("https://union.gov/");
    const doc = parseDoc(readFileSync(join(out, "directory.json"), "utf8"));
    expect(doc.generated_at).toBe("2026-11-25T00:00:00Z");
    expect(doc.rows).toHaveLength(7);
    expect(doc.summary.found_by_source).toEqual({ cisa_dotgov: 1, ai: 1, directory: 1 });
    expect(doc.summary.found_not_accepted).toEqual(["700"]);

    // A missing page is caught by --expect.
    const short = run(pagesDir, "--out", join(TREE, "out2"), "--expect", "8");
    expect(short.status).toBe(1);
    expect(short.stderr).toMatch(/expected 8 governments, the pages hold 7/);
  }, 30_000);

  it("fails clearly on a bad page, no pages and empty pages", () => {
    const bad = join(TREE, "bad");
    mkdirSync(bad);
    expect(run(bad, "--expect", "1").stderr).toMatch(/no \.json page files/);
    writeFileSync(join(bad, "p.json"), "{not json");
    const r = run(bad, "--out", join(TREE, "out3"), "--expect", "1");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^export failed: p\.json: /);
    // A first page read with a wrong after-id comes back empty: never a silent empty export.
    const empty = join(TREE, "empty");
    mkdirSync(empty);
    writeFileSync(join(empty, "page-1.json"), JSON.stringify([{ results: [] }]));
    const e = run(empty, "--out", join(TREE, "out4"), "--expect", "38736");
    expect(e.status).toBe(1);
    expect(e.stderr).toMatch(/expected 38736 governments, the pages hold 0/);
  });

  it("requires --expect as a positive whole number", () => {
    const dir = join(TREE, "pages");
    expect(run().status).toBe(2);
    expect(run(dir).status).toBe(2);
    expect(run(dir, "--expect").status).toBe(2);
    expect(run(dir, "--expect", "--out", "x").status).toBe(2);
    expect(run(dir, "--expect", "0").status).toBe(2);
    expect(run(dir, "--expect", "6.5").status).toBe(2);
  });
});
