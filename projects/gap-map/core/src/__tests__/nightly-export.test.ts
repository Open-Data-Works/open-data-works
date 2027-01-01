import { describe, expect, it } from "vitest";
import {
  FINGERPRINT_MAX_REST_MS,
  FINGERPRINT_OVERLOAD_RETRIES,
  FINGERPRINT_OVERLOAD_WAIT_MS,
  NIGHTLY_ALONE_PACKS,
  NIGHTLY_FILE_NAMES,
  NIGHTLY_FINGERPRINT_SOURCES,
  NIGHTLY_PACKS,
  NIGHTLY_FORMATS,
  NightlyError,
  REMOVAL_KEYS,
  buildNightlyManifest,
  changedPacks,
  isNightlyDate,
  isNightlyFileName,
  nightlyDatesToPrune,
  nightlyFingerprint,
  nightlyVersionText,
  nightlyZipName,
  sameNightlyContent,
  type NightlyFileInfo,
  type NightlyFingerprint,
} from "../nightly-fingerprint.js";
import { packZip } from "../nightly-pack.js";
import { FINANCE_BLANK_VERSION, FINANCE_MEASURE_KEYS } from "../census-finance.js";
import { V1_DIRECTORY, V1_TABLES, v1ExportPage } from "../release-v1.js";
import { REFUSED_WORKER } from "../site-refusals.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { unzipSync } from "fflate";

const hex = (c: string) => c.repeat(64);

function files(content = "a"): NightlyFileInfo[] {
  return NIGHTLY_PACKS.flatMap((p) =>
    NIGHTLY_FORMATS.map((format) => ({
      name: nightlyZipName(p.id, format),
      pack: p.id,
      format,
      rows: 1,
      tables: p.tables.map((table) => ({ table, rows: 1, governments: 1 })),
      bytes: 10,
      sha256: hex("b"),
      content_sha256: hex(content),
    })),
  );
}
const fp = (n = 1): NightlyFingerprint => ({
  directory: { governments: { rows: n, latest: "2026-12-01" } },
  meetings: { meetings: { rows: n, latest: null } },
  links: { meeting_documents: { rows: n, latest: null } },
  finance: { src_census_finance: { rows: n, latest: 2 } },
  officials: { officials: { rows: n, latest: "2026-12-03" } },
  jobs: {},
  permits: {},
  water: {},
  opioid: {},
});

describe("nightly packs and file names", () => {
  it("every table of every pack is a published table, and every published table is in a pack", () => {
    const published = [V1_DIRECTORY, ...V1_TABLES].map((t) => t.name).sort();
    expect(NIGHTLY_PACKS.flatMap((p) => p.tables).sort()).toEqual(published);
  });
  it("publishes one zip per pack and format, plus the manifest, and nothing else", () => {
    expect(NIGHTLY_FILE_NAMES).toHaveLength(NIGHTLY_PACKS.length * 2 + 1);
    expect(isNightlyFileName("odw-meetings-csv.zip")).toBe(true);
    expect(isNightlyFileName("manifest.json")).toBe(true);
    expect(isNightlyFileName("../manifest.json")).toBe(false);
    expect(isNightlyFileName("odw-meetings-csv.zip.bak")).toBe(false);
  });
  it("every pack has fingerprint sources", () => {
    for (const p of NIGHTLY_PACKS)
      expect(NIGHTLY_FINGERPRINT_SOURCES[p.id].length).toBeGreaterThan(0);
  });
  it("the meetings pack has every check of names removed on request, for the packs that fail", () => {
    const keys = NIGHTLY_FINGERPRINT_SOURCES.meetings.map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining([...REMOVAL_KEYS]));
    expect(NIGHTLY_ALONE_PACKS).not.toContain("meetings");
  });
  it("accepts real dates only", () => {
    expect(isNightlyDate("2026-12-14")).toBe(true);
    for (const bad of ["2026-02-30", "latest", "2026-1-1", "", "2026-12-14/x"])
      expect(isNightlyDate(bad)).toBe(false);
  });
});

describe("manifest", () => {
  it("is stamped with the build date and the schema version, files sorted", () => {
    const m = buildNightlyManifest({
      builtAt: "2026-12-14T04:50:00.000Z",
      files: files(),
      fingerprint: fp(),
    });
    expect(m.build_date).toBe("2026-12-14");
    expect(m.schema_version).toBe("1");
    expect(m.files.map((f) => f.name)).toEqual([...m.files.map((f) => f.name)].sort());
  });
  it("refuses a missing file, a bad hash and an empty file", () => {
    const base = { builtAt: "2026-12-14T04:50:00Z", fingerprint: fp() };
    expect(() => buildNightlyManifest({ ...base, files: files().slice(1) })).toThrow(NightlyError);
    const bad = files();
    bad[0] = { ...bad[0]!, sha256: "xyz" };
    expect(() => buildNightlyManifest({ ...base, files: bad })).toThrow(/sha256/);
    const empty = files();
    empty[0] = { ...empty[0]!, bytes: 0 };
    expect(() => buildNightlyManifest({ ...base, files: empty })).toThrow(/empty/);
    expect(() => buildNightlyManifest({ ...base, builtAt: "nope", files: files() })).toThrow(
      NightlyError,
    );
  });
});

describe("change check and upload skip", () => {
  it("lists changed packs, all when there was no last build", () => {
    expect(changedPacks(fp(1), fp(1))).toEqual([]);
    expect(changedPacks(null, fp(1))).toEqual(NIGHTLY_PACKS.map((p) => p.id));
    const next = fp(1);
    next.finance = { src_census_finance: { rows: 2, latest: 2 } };
    expect(changedPacks(fp(1), next)).toEqual(["finance"]);
  });
  it("same content ignores the zip's own hash and date; any data hash differing is a change", () => {
    const a = buildNightlyManifest({
      builtAt: "2026-12-13T04:50:00Z",
      files: files("a"),
      fingerprint: fp(),
    });
    const sameData = files("a").map((f) => ({ ...f, sha256: hex("c") }));
    const b = buildNightlyManifest({
      builtAt: "2026-12-14T04:50:00Z",
      files: sameData,
      fingerprint: fp(),
    });
    expect(sameNightlyContent(a, b)).toBe(true);
    const changed = files("a");
    changed[3] = { ...changed[3]!, content_sha256: hex("d") };
    expect(
      sameNightlyContent(
        a,
        buildNightlyManifest({
          builtAt: "2026-12-14T04:50:00Z",
          files: changed,
          fingerprint: fp(),
        }),
      ),
    ).toBe(false);
    expect(sameNightlyContent(null, b)).toBe(false);
  });
});

describe("retention", () => {
  it("keeps the newest 30 dates and ignores non-dates", () => {
    const dates = Array.from({ length: 33 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 10, 1 + i));
      return d.toISOString().slice(0, 10);
    });
    const prune = nightlyDatesToPrune([...dates, "latest", "junk"]);
    expect(prune).toEqual(["2026-11-03", "2026-11-02", "2026-11-01"]);
    expect(nightlyDatesToPrune(dates.slice(0, 5))).toEqual([]);
  });
});

describe("fingerprint reads the real schema", () => {
  it("every source query runs against the migrated database", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "City of One", state: "TX", status: "found" }]);
    const f = await nightlyFingerprint(db);
    expect(f.directory["governments"]?.rows).toBe(1);
    expect(f.officials["officials"]).toEqual({ rows: 0, latest: null });
    expect(f.finance["src_census_finance"]?.rows).toBe(0);
  });
  it("meetings and links are built every night, and their tables are not counted", async () => {
    const { db } = await migratedD1();
    const before = await nightlyFingerprint(db);
    await new Promise((done) => setTimeout(done, 5));
    const after = await nightlyFingerprint(db);
    expect(changedPacks(before, after)).toEqual(["meetings", "links"]);
    expect(Object.keys(after.links)).toEqual(["every_night", "takedowns"]);
  });
  it("a mark on a website's check rebuilds the directory files", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "City of One", state: "TX", status: "found" }]);
    sqlite.exec(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict,
        reasons, http_status)
      VALUES (11, '1', 'https://one.example/', 'manual', 'x', 'accepted', '["name_match"]', 200);
      UPDATE government_websites SET candidate_id = 11`);
    const before = await nightlyFingerprint(db);
    const mark = JSON.stringify(["name_match", REFUSED_WORKER]);
    sqlite.exec(`UPDATE website_candidates SET reasons = '${mark}'`);
    expect(changedPacks(before, await nightlyFingerprint(db))).toContain("directory");
  });
  it("taking an official's name down rebuilds the officials and meetings files", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "City of One", state: "TX", status: "found" }]);
    sqlite.exec(`INSERT INTO officials (government_id, display_name, name_key, status, created_at,
      updated_at) VALUES ('1', 'Sample Member', 'sample member', 'observed', 'x', 'x')`);
    const before = await nightlyFingerprint(db);
    sqlite.exec("UPDATE officials SET status = 'retired'");
    const after = await nightlyFingerprint(db);
    expect(changedPacks(before, after)).toContain("officials");
    expect(before.meetings["officials_retired"]?.rows).toBe(0);
    expect(after.meetings["officials_retired"]?.rows).toBe(1);
  });
});

describe("fingerprint keeps within D1's 10-second allowance", () => {
  const OVERLOADED =
    "D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.";
  // A source two packs name is scanned once.
  const sources = new Set(
    NIGHTLY_PACKS.flatMap((p) => NIGHTLY_FINGERPRINT_SOURCES[p.id].map((s) => s.sql)),
  ).size;
  /** A clock that `tookMs` per query moves on; `fail(n)` is what the nth query throws, if any. */
  function paced(tookMs: number, fail: (n: number) => Error | null = () => null) {
    let clock = 0;
    let queries = 0;
    const waits: number[] = [];
    const db = {
      prepare: () => ({
        first: () => {
          clock += tookMs;
          const err = fail(++queries);
          return err ? Promise.reject(err) : Promise.resolve({ n: 1, latest: "x" });
        },
      }),
    } as unknown as D1Database;
    const read = () =>
      nightlyFingerprint(db, {
        now: () => clock,
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      });
    return { read, waits, queries: () => queries };
  }

  it("a failed check of a pack that fails alone counts as a change and stops nothing", async () => {
    // The last query is one of the last pack's.
    const p = paced(5, (n) => (n === sources ? new Error("no such table: x") : null));
    const f = await p.read();
    expect(Object.keys(f.opioid)).toEqual(["check_failed"]);
    expect(f.opioid["check_failed"]?.latest).toContain("no such table");
    expect(Object.keys(f.finance).length).toBeGreaterThan(1);
  });

  it("rests after each scan in proportion to what it took, up to a cap", async () => {
    const short = paced(300);
    await short.read();
    expect(short.waits).toEqual(Array(sources).fill(600));
    const long = paced(60_000);
    await long.read();
    expect(new Set(long.waits)).toEqual(new Set([FINGERPRINT_MAX_REST_MS]));
  });

  it("asks a refused source again after the window, and counts nothing twice", async () => {
    const p = paced(0, (n) => (n === 5 ? new Error(OVERLOADED) : null));
    const f = await p.read();
    expect(p.waits).toEqual([FINGERPRINT_OVERLOAD_WAIT_MS]);
    expect(FINGERPRINT_OVERLOAD_WAIT_MS).toBeGreaterThan(10_000);
    expect(p.queries()).toBe(sources + 1);
    expect(
      Object.values(f)
        .flatMap((x) => Object.values(x))
        .every((e) => e.rows === 1),
    ).toBe(true);
  });

  it("gives up when D1 stays overloaded, and at once on any other error", async () => {
    const down = paced(0, () => new Error(OVERLOADED));
    await expect(down.read()).rejects.toThrow("overloaded");
    expect(down.queries()).toBe(FINGERPRINT_OVERLOAD_RETRIES + 1);
    const broken = paced(0, () => new Error("no such table: x"));
    await expect(broken.read()).rejects.toThrow("no such table");
    expect(broken.queries()).toBe(1);
  });
});

describe("census_finance table", () => {
  it("exports only units joined to a government, paged on the rowid", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "City of One", state: "TX", status: "found" }]);
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (9, 'census_finance_2022', 'https://census.example/', 'k9', 'h9', 1, '2026-11-01T00:00:00Z')`,
    );
    const ins = (finance_id: string, gov: string | null) =>
      run(
        `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type, name,
           data_year, item_count, imputed_item_count, reported_item_count, imputed, total_revenue)
         VALUES (9, ?, ?, '48', 'municipal', 'ONE', 2022, 3, 0, 3, 0, 1234)`,
        finance_id,
        gov,
      );
    ins("48200000001", "1");
    ins("48200000002", null);
    ins("48200000003", "1");
    const first = await v1ExportPage(db, "census_finance", 0, 1);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({
      finance_id: "48200000001",
      government_id: "1",
      total_revenue: 1234,
    });
    expect(first.rows[0]).not.toHaveProperty("cursor");
    expect(first.next_after).not.toBeNull();
    const second = await v1ExportPage(db, "census_finance", first.next_after!, 5);
    expect(second.rows.map((r) => r["finance_id"])).toEqual(["48200000003"]);
    expect(second.next_after).toBeNull();
  });
});

describe("census_finance amounts", () => {
  it("leaves every amount Census does not list empty, never 0, and keeps the counts", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "City of One", state: "TX", status: "found" }]);
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (9, 'census_finance_2024', 'https://census.example/', 'k9', 'h9', 1, '2026-11-01T00:00:00Z')`,
    );
    run(
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type,
         name, data_year, item_count, imputed_item_count, reported_item_count, imputed,
         ${FINANCE_MEASURE_KEYS.join(", ")})
       VALUES (9, '48200000001', '1', '48', 'municipal', 'ONE', 2024, 3, 0, 3, 0,
         ${FINANCE_MEASURE_KEYS.map((k) => (k === "interest_on_debt" ? 165 : k === "charges" ? -4 : 0)).join(", ")})`,
    );
    const row = (await v1ExportPage(db, "census_finance", 0, 5)).rows[0]!;
    for (const k of FINANCE_MEASURE_KEYS) {
      expect(row[k], k).toBe(k === "interest_on_debt" ? 165 : k === "charges" ? -4 : null);
    }
    expect(row).toMatchObject({ imputed: 0, imputed_item_count: 0 });
  });

  it("the change check names the blank rule, so the old file with zeros is rebuilt", async () => {
    const { db } = await migratedD1();
    const now = await nightlyFingerprint(db);
    expect(now.finance["finance_blank_rule"]?.latest).toBe(FINANCE_BLANK_VERSION);
    const before = structuredClone(now);
    delete before.finance["finance_blank_rule"];
    expect(changedPacks(before, now)).toEqual(["finance"]);
  });
});

describe("census_finance reissued year", () => {
  it("exports only the newest snapshot of a source, so a unit-year is one row", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "City of One", state: "TX", status: "found" }]);
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    for (const [id, amount] of [
      [9, 100],
      [10, 200],
    ] as const) {
      run(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (?, 'census_finance_2022', 'https://census.example/', ?, ?, 1, '2026-11-01T00:00:00Z')`,
        id,
        `k${id}`,
        `h${id}`,
      );
      run(
        `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type, name,
           data_year, item_count, imputed_item_count, reported_item_count, imputed, total_revenue)
         VALUES (?, '48200000001', '1', '48', 'municipal', 'ONE', 2022, 3, 0, 3, 0, ?)`,
        id,
        amount,
      );
    }
    const page = await v1ExportPage(db, "census_finance", 0, 10);
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]).toMatchObject({ snapshot_id: 10, total_revenue: 200 });
  });
});

describe("packZip", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it("is deterministic, stamps VERSION.txt, and round-trips", () => {
    const m = [{ name: "odw-finance.csv", data: enc("a,b\n1,2\n") }];
    const one = packZip("2026-12-14", "finance", "csv", m);
    expect(Buffer.from(packZip("2026-12-14", "finance", "csv", m)).equals(Buffer.from(one))).toBe(
      true,
    );
    const back = unzipSync(one);
    expect(new TextDecoder().decode(back["odw-finance.csv"])).toBe("a,b\n1,2\n");
    expect(new TextDecoder().decode(back["VERSION.txt"])).toBe(
      nightlyVersionText("2026-12-14", "finance", "csv"),
    );
    expect(new TextDecoder().decode(back["VERSION.txt"])).toContain("build_date: 2026-12-14");
  });
  it("refuses no members, duplicates and path tricks", () => {
    expect(() => packZip("2026-12-14", "finance", "csv", [])).toThrow(/no members/);
    const d = { name: "a.csv", data: enc("x") };
    expect(() => packZip("2026-12-14", "finance", "csv", [d, d])).toThrow(/duplicate/);
    expect(() =>
      packZip("2026-12-14", "finance", "csv", [{ name: "../a.csv", data: enc("x") }]),
    ).toThrow(/bad member/);
  });
});
