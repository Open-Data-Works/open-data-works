import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BPS_BASE_URL,
  BPS_JOIN_ON,
  BPS_REP_COLUMNS,
  BPS_ROWS_PER_STATEMENT,
  BPS_VALUE_COLUMNS,
  BpsInputError,
  CENSUS_BPS_SOURCE,
  MAX_BPS_UPSERT_ROWS,
  bpsAnnualFiles,
  bpsFile,
  bpsFileFromUrl,
  bpsJoinKey,
  bpsMonthlyFiles,
  censusBpsSnapshotFile,
  censusBpsStatus,
  parseBpsFile,
  splitCsvLine,
  storeCensusBpsSnapshot,
  upsertCensusBps,
  validateBpsRow,
  type BpsFile,
  type BpsRow,
} from "../census-bps.js";
import { isD1Overloaded } from "../d1-overload.js";
import { storeSourceSnapshot } from "../sources.js";
import { migratedD1 } from "./sqlite-d1.js";
import { noSleep } from "./polite-test.js";

const readText = readFileSync as unknown as (path: URL, encoding: "latin1") => string;
/** Excerpts of the real files (header + a few rows, byte for byte), fetched 2026-12-04. */
const fixture = (name: string) =>
  readText(new URL(`./fixtures/census-bps/${name}`, import.meta.url), "latin1");
const parse = (name: string) => parseBpsFile(fixture(name), bpsFile(name));
const byName = (rows: BpsRow[], name: string) => {
  const r = rows.find((x) => x.name === name);
  if (!r) throw new Error(`no row ${name}`);
  return r;
};

describe("bpsFile", () => {
  it("maps each file we load to where Census publishes it", () => {
    expect(bpsFile("so2025a.txt")).toEqual({
      filename: "so2025a.txt",
      url: `${BPS_BASE_URL}/Place/South%20Region/so2025a.txt`,
      geo_level: "place",
      frequency: "annual",
      period: "2025",
      region: "so",
    });
    expect(bpsFile("pl2610c.txt")).toMatchObject({
      url: `${BPS_BASE_URL}/Place/Combined%20Regions/pl2610c.txt`,
      geo_level: "place",
      frequency: "monthly",
      period: "2026-10",
    });
    expect(bpsFile("co2025a.txt")).toMatchObject({
      url: `${BPS_BASE_URL}/County/co2025a.txt`,
      geo_level: "county",
      frequency: "annual",
      period: "2025",
    });
    expect(bpsFile("co2610c.txt")).toMatchObject({ frequency: "monthly", period: "2026-10" });
    expect(bpsFile("co9905c.txt").period).toBe("1999-05");
  });

  it("refuses anything else, so no caller can make the api fetch another URL", () => {
    for (const bad of [
      "",
      "so2025y.txt", // year-to-date files are not loaded
      "so2610c.txt", // regional monthly place files: retired by Census for the combined file
      "pl2512c.txt", // the combined file starts with 2026
      "pl2613c.txt",
      "pl2025a.txt", // combined annual layout not published yet
      "co2600c.txt",
      "../co2025a.txt",
      "co2025a.txt?x=1",
      "CO2025A.TXT",
      "xx2025a.txt",
      "co1989a.txt",
    ]) {
      expect(() => bpsFile(bad), bad).toThrow(BpsInputError);
    }
  });

  it("reads a snapshot's file back from its URL and rejects a URL that is not ours", () => {
    const f = bpsFile("we2024a.txt");
    expect(bpsFileFromUrl(f.url)).toEqual(f);
    expect(() => bpsFileFromUrl("https://example.com/we2024a.txt")).toThrow(BpsInputError);
  });

  it("lists a year's five files and a month's two", () => {
    expect(bpsAnnualFiles(2025).map((f) => f.filename)).toEqual([
      "ne2025a.txt",
      "mw2025a.txt",
      "so2025a.txt",
      "we2025a.txt",
      "co2025a.txt",
    ]);
    expect(bpsMonthlyFiles("2026-03").map((f) => f.filename)).toEqual([
      "pl2603c.txt",
      "co2603c.txt",
    ]);
    expect(() => bpsMonthlyFiles("2026-3")).toThrow(BpsInputError);
    // Two-digit years: co9503c.txt is 1995, so neither 1995 nor 2095 maps to a consistent pair.
    expect(() => bpsMonthlyFiles("1995-03")).toThrow(BpsInputError);
    expect(() => bpsMonthlyFiles("2095-03")).toThrow(/holds 1995-03/);
  });
});

describe("splitCsvLine", () => {
  it("keeps commas and doubled quotes inside a quoted field", () => {
    expect(splitCsvLine('a, b ,"x, ""y"", z",')).toEqual(["a", " b ", 'x, "y", z', ""]);
    expect(() => splitCsvLine('a,"open')).toThrow(BpsInputError);
  });
});

describe("parseBpsFile", () => {
  it("annual place file: codes, months reported, totals and the reported-only block", () => {
    const rows = parse("so2025a.txt");
    expect(rows).toHaveLength(4);
    expect(byName(rows, "Abbeville")).toEqual({
      fips_state: "01",
      bps_id: "001000",
      fips_county: "067",
      fips_place: "00124",
      fips_mcd: null,
      name: "Abbeville",
      population: 2553,
      months_reported: 12,
      source_code: null,
      footnote_code: null,
      footnote: null,
      bldgs_1: 40,
      units_1: 40,
      value_1: 11840668,
      bldgs_2: 0,
      units_2: 0,
      value_2: 0,
      bldgs_3_4: 0,
      units_3_4: 0,
      value_3_4: 0,
      bldgs_5p: 0,
      units_5p: 0,
      value_5p: 0,
      rep_bldgs_1: 40,
      rep_units_1: 40,
      rep_value_1: 11840668,
      rep_bldgs_2: 0,
      rep_units_2: 0,
      rep_value_2: 0,
      rep_bldgs_3_4: 0,
      rep_units_3_4: 0,
      rep_value_3_4: 0,
      rep_bldgs_5p: 0,
      rep_units_5p: 0,
      rep_value_5p: 0,
    });
    const baldwin = byName(rows, "Baldwin County Unincorporated Area");
    expect(baldwin).toMatchObject({ fips_place: "99990", footnote_code: "2" });
    // An annual-only reporter: totals without monthly reports.
    const sussex = byName(rows, "Sussex County");
    expect(sussex).toMatchObject({ fips_place: null, fips_mcd: null, months_reported: 12 });
  });

  it("annual place file (Northeast): MCD-only towns and blank codes", () => {
    const rows = parse("ne2025a.txt");
    expect(byName(rows, "Cherry Hill township")).toMatchObject({
      fips_state: "34",
      fips_place: null,
      fips_mcd: "12280",
      units_3_4: 28,
      units_5p: 14,
    });
    expect(byName(rows, "Woodstock village")).toMatchObject({
      fips_place: "85900",
      fips_mcd: "85975",
    });
    // Maine Unorganized Territory has no place, MCD or population, and county 000.
    expect(byName(rows, "Maine Unorganized Territory")).toMatchObject({
      fips_county: "000",
      fips_place: null,
      fips_mcd: null,
      population: null,
    });
  });

  it("monthly combined place file: source code, quoted footnotes with commas, no rep block", () => {
    const rows = parse("pl2610c.txt");
    expect(rows).toHaveLength(5);
    const baldwin = byName(rows, "Baldwin County Unincorporated Area");
    expect(baldwin.source_code).toBe("3");
    expect(baldwin.months_reported).toBeNull();
    expect(baldwin.footnote).toBe(
      "Permit system also covers Elberta, Magnolia Springs and Perdido Beach towns.",
    );
    expect(byName(rows, "Abbeville").footnote).toBeNull();
    for (const r of rows) for (const c of BPS_REP_COLUMNS) expect(r[c]).toBeNull();
    expect(byName(rows, "Mountain House")).toMatchObject({ fips_mcd: null, population: null });
  });

  it("county files, annual and monthly", () => {
    const annual = parse("co2025a.txt");
    expect(annual.map((r) => [r.bps_id, r.name])).toEqual([
      ["001", "Autauga County"],
      ["003", "Baldwin County"],
    ]);
    expect(annual[1]).toMatchObject({
      fips_county: "003",
      units_1: 2517,
      units_5p: 132,
      rep_units_1: 2422,
      population: null,
      fips_place: null,
    });
    const monthly = parse("co2610c.txt");
    expect(monthly[1]).toMatchObject({ units_1: 201, units_5p: 5, rep_units_1: 144 });
  });

  it("fails loudly on a changed header, a wrong period, a short row or a duplicate", () => {
    const text = fixture("so2025a.txt");
    const file = bpsFile("so2025a.txt");
    // The monthly layout under an annual name.
    expect(() => parseBpsFile(fixture("pl2610c.txt"), file)).toThrow(/header/);
    expect(() => parseBpsFile(text.replace("Months Rep", "Months"), file)).toThrow(/header/);
    expect(() => parseBpsFile(text, bpsFile("so2024a.txt"))).toThrow(/survey date 2025/);
    const lines = text.split("\n");
    const short = [...lines.slice(0, 3), lines[3]!.split(",").slice(0, 30).join(",")].join("\n");
    expect(() => parseBpsFile(short, file)).toThrow(/30 fields, expected 41/);
    const dup = [...lines.slice(0, 4), lines[3]!].join("\n");
    expect(() => parseBpsFile(dup, file)).toThrow(/duplicate/);
    const neg = [...lines.slice(0, 3), lines[3]!.replace(",40,40,", ",-40,40,")].join("\n");
    expect(() => parseBpsFile(neg, file)).toThrow(/whole number/);
    expect(() => parseBpsFile("", file)).toThrow(BpsInputError);
  });
});

describe("bpsJoinKey", () => {
  const row = (p: string | null, m: string | null) => ({
    fips_county: "007",
    fips_place: p,
    fips_mcd: m,
  });
  it("place code first and only; MCD when there is no place; else the county", () => {
    expect(bpsJoinKey("place", row("00124", null))).toEqual({ key: "00124", on: "place" });
    // A village inside a town: never the town's MCD.
    expect(bpsJoinKey("place", row("85900", "85975"))).toEqual({ key: "85900", on: "place" });
    expect(bpsJoinKey("place", row(null, "12280"))).toEqual({ key: "12280", on: "mcd" });
    expect(bpsJoinKey("place", row("99990", null))).toEqual({ key: "99007", on: "county" });
    expect(bpsJoinKey("place", row(null, null))).toEqual({ key: "99007", on: "county" });
    expect(bpsJoinKey("county", row(null, null))).toEqual({ key: "99007", on: "county" });
  });
  it("emits only labels in BPS_JOIN_ON", () => {
    const seen = new Set(
      [row("1", null), row(null, "2"), row(null, null), row("99990", "3")].map(
        (r) => bpsJoinKey("place", r).on,
      ),
    );
    expect([...seen].sort()).toEqual([...BPS_JOIN_ON].sort());
  });
});

describe("validateBpsRow", () => {
  const annual = bpsFile("so2025a.txt");
  const monthly = bpsFile("pl2610c.txt");
  const county = bpsFile("co2025a.txt");
  const abbeville = () => ({ ...byName(parse("so2025a.txt"), "Abbeville") });

  it("accepts what the parser produces for each layout", () => {
    for (const name of ["so2025a.txt", "ne2025a.txt", "pl2610c.txt", "co2025a.txt"]) {
      const file = bpsFile(name);
      for (const r of parse(name)) expect(validateBpsRow(r, file)).toEqual(r);
    }
  });

  it("rejects bad codes, negative or fractional counts, and fields the file does not have", () => {
    const bad: [Record<string, unknown>, BpsFile, RegExp][] = [
      [{ ...abbeville(), fips_state: "1" }, annual, /fips_state/],
      [{ ...abbeville(), bps_id: "1000" }, annual, /bps_id/],
      [{ ...abbeville(), fips_place: "124" }, annual, /fips_place/],
      [{ ...abbeville(), name: " " }, annual, /name/],
      [{ ...abbeville(), units_1: -1 }, annual, /units_1/],
      [{ ...abbeville(), value_5p: 1.5 }, annual, /value_5p/],
      [{ ...abbeville(), months_reported: 13 }, annual, /0-12/],
      [{ ...abbeville(), rep_units_1: null }, annual, /rep_units_1/],
      [
        { ...abbeville(), months_reported: null, rep_units_1: 4 },
        monthly,
        /rep_bldgs_1 must be null in a monthly place file/,
      ],
      [{ ...abbeville(), months_reported: 12, rep_units_1: null }, monthly, /months_reported/],
      [{ ...abbeville(), bps_id: "067", fips_county: "067" }, county, /fips_place/],
      [
        { ...parse("co2025a.txt")[0]!, bps_id: "999" },
        county,
        /bps_id must be the county FIPS code/,
      ],
      [{ ...parse("co2025a.txt")[0]!, population: 5 }, county, /population must be null/],
    ];
    for (const [row, file, err] of bad) expect(() => validateBpsRow(row, file)).toThrow(err);
    expect(() => validateBpsRow(null, annual)).toThrow(BpsInputError);
  });
});

function markLoaded(sqlite: { exec(sql: string): void }, id: number) {
  sqlite.exec(`UPDATE source_snapshots SET row_count = 1 WHERE id = ${id}`);
  return Promise.resolve();
}

/** A migrated database with a census_gus snapshot, BPS snapshots and a few governments. */
async function seeded() {
  const { db, sqlite } = await migratedD1();
  const snap = sqlite.prepare(
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
     VALUES (?, ?, ?, ?, 's', 1, '2026-12-04')`,
  );
  snap.all(1, "census_gus", "x", "k1");
  for (const [id, name] of [
    [10, "so2025a.txt"],
    [11, "ne2025a.txt"],
    [12, "pl2610c.txt"],
    [13, "co2025a.txt"],
  ] as const) {
    snap.all(id, CENSUS_BPS_SOURCE, bpsFile(name).url, `sources/census_bps/2026-12-04/${name}`);
  }
  snap.all(20, "cisa_dotgov", "y", "k2");
  const gov = sqlite.prepare(
    `INSERT INTO governments (id, name, gov_type, state, fips_state, fips_county, fips_place,
       population, is_active, snapshot_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, '2026-10-01')`,
  );
  gov.all("160626", "CITY OF ABBEVILLE", "municipal", "AL", "01", "067", "00124", 2379);
  gov.all("100002", "COUNTY OF BALDWIN", "county", "AL", "01", "003", "99003", 250000);
  gov.all("184021", "TOWNSHIP OF CHERRY HILL", "township", "NJ", "34", "007", "12280", 75474);
  gov.all("190001", "TOWN OF WOODSTOCK", "township", "VT", "50", "027", "85975", 3000);
  // Same place code in another state: must not join.
  gov.all("200001", "CITY OF SOMEWHERE", "municipal", "GA", "13", "001", "00124", 1000);
  // Not in BPS at all: counts against coverage.
  gov.all("300001", "TOWN OF NOWHERE", "township", "NY", "36", "001", "11111", 6000);
  return { db, sqlite };
}

describe("upsertCensusBps", () => {
  it("binds at most 100 parameters per statement", () => {
    expect(BPS_ROWS_PER_STATEMENT).toBeGreaterThanOrEqual(1);
    const perRow = 11 + BPS_VALUE_COLUMNS.length + BPS_REP_COLUMNS.length + 1;
    expect(3 + perRow * BPS_ROWS_PER_STATEMENT).toBeLessThanOrEqual(100);
  });

  it("writes every row with the snapshot's period and level and joins on FIPS", async () => {
    const { db, sqlite } = await seeded();
    const so = await censusBpsSnapshotFile(db, 10);
    expect(await upsertCensusBps(db, 10, so, parse("so2025a.txt"))).toEqual({
      upserted: 4,
      joined: 2,
    });
    const ne = await censusBpsSnapshotFile(db, 11);
    expect(await upsertCensusBps(db, 11, ne, parse("ne2025a.txt"))).toEqual({
      upserted: 5,
      joined: 2,
    });
    const got = sqlite
      .prepare(
        `SELECT snapshot_id, period, geo_level, name, government_id, join_on FROM src_census_bps
         ORDER BY snapshot_id, fips_state, bps_id`,
      )
      .all();
    expect(got).toEqual([
      // Abbeville AL: place code; the GA government with the same code is not taken.
      {
        snapshot_id: 10,
        period: "2025",
        geo_level: "place",
        name: "Abbeville",
        government_id: "160626",
        join_on: "place",
      },
      expect.objectContaining({ name: "Adamsville", government_id: null, join_on: null }),
      // Unincorporated area → the county.
      expect.objectContaining({
        name: "Baldwin County Unincorporated Area",
        government_id: "100002",
        join_on: "county",
      }),
      expect.objectContaining({ name: "Sussex County", government_id: null }),
      expect.objectContaining({ name: "Maine Unorganized Territory", government_id: null }),
      expect.objectContaining({ name: "Abington town", government_id: null }),
      expect.objectContaining({
        snapshot_id: 11,
        name: "Cherry Hill township",
        government_id: "184021",
        join_on: "mcd",
      }),
      expect.objectContaining({ name: "Woodstock town", government_id: "190001" }),
      // The village has its own place code: never credited to the town around it.
      expect.objectContaining({ name: "Woodstock village", government_id: null, join_on: null }),
    ]);
  });

  it("is idempotent: re-posting replaces rows, so a stopped load can just run again", async () => {
    const { db, sqlite } = await seeded();
    const file = await censusBpsSnapshotFile(db, 12);
    const rows = parse("pl2610c.txt");
    await upsertCensusBps(db, 12, file, rows.slice(0, 3));
    await upsertCensusBps(db, 12, file, rows);
    const changed = rows.map((r) => (r.name === "Abbeville" ? { ...r, units_1: 99 } : r));
    await upsertCensusBps(db, 12, file, changed);
    const n = sqlite.prepare(`SELECT COUNT(*) n FROM src_census_bps WHERE snapshot_id = 12`).get();
    expect(n).toEqual({ n: 5 });
    const abb = sqlite
      .prepare(`SELECT period, units_1, rep_units_1, footnote FROM src_census_bps WHERE bps_id = ?`)
      .get("001000");
    expect(abb).toEqual({ period: "2026-10", units_1: 99, rep_units_1: null, footnote: null });
  });

  it("county files join every row to its county", async () => {
    const { db, sqlite } = await seeded();
    const file = await censusBpsSnapshotFile(db, 13);
    expect(await upsertCensusBps(db, 13, file, parse("co2025a.txt"))).toEqual({
      upserted: 2,
      joined: 1,
    });
    expect(
      sqlite.prepare(`SELECT bps_id, geo_level, government_id, join_on FROM src_census_bps`).all(),
    ).toEqual([
      { bps_id: "001", geo_level: "county", government_id: null, join_on: null },
      { bps_id: "003", geo_level: "county", government_id: "100002", join_on: "county" },
    ]);
  });

  it("refuses a snapshot that is not a BPS file, duplicates and oversized requests", async () => {
    const { db } = await seeded();
    await expect(censusBpsSnapshotFile(db, 20)).rejects.toThrow(/cisa_dotgov/);
    await expect(censusBpsSnapshotFile(db, 999)).rejects.toThrow(/unknown snapshot/);
    const file = await censusBpsSnapshotFile(db, 10);
    const [a] = parse("so2025a.txt");
    await expect(upsertCensusBps(db, 10, file, [a!, a!])).rejects.toThrow(/duplicate/);
    const many = Array.from({ length: MAX_BPS_UPSERT_ROWS + 1 }, (_, i) => ({
      ...a!,
      bps_id: String(i).padStart(6, "0"),
    }));
    await expect(upsertCensusBps(db, 10, file, many)).rejects.toThrow(/at most/);
    expect(await upsertCensusBps(db, 10, file, [])).toEqual({ upserted: 0, joined: 0 });
  });
});

describe("censusBpsStatus", () => {
  it("is empty before any load", async () => {
    const { db } = await seeded();
    expect(await censusBpsStatus(db)).toEqual({
      snapshots: [],
      coverage_period: null,
      coverage: [],
      unmatched: [],
      unmatched_rows: 0,
    });
  });

  it("reports per-file joins, coverage by count and population, and unmatched rows", async () => {
    const { db } = await seeded();
    for (const [id, name] of [
      [10, "so2025a.txt"],
      [11, "ne2025a.txt"],
      [12, "pl2610c.txt"],
      [13, "co2025a.txt"],
    ] as const) {
      await upsertCensusBps(db, id, await censusBpsSnapshotFile(db, id), parse(name));
    }
    const s = await censusBpsStatus(db, { unmatchedLimit: 2 });
    expect(s.snapshots.map((x) => [x.filename, x.period, x.rows, x.joined])).toEqual([
      ["pl2610c.txt", "2026-10", 5, 2],
      ["co2025a.txt", "2025", 2, 1],
      ["ne2025a.txt", "2025", 5, 2],
      ["so2025a.txt", "2025", 4, 2],
    ]);
    expect(s.snapshots.find((x) => x.filename === "ne2025a.txt")!.joined_by).toEqual({
      place: 0,
      mcd: 2,
      county: 0,
    });
    // The newest annual place period; the county file does not count towards coverage.
    expect(s.coverage_period).toBe("2025");
    const all = s.coverage.find((c) => c.gov_type === "all")!;
    // Abbeville, Baldwin County, Cherry Hill, Woodstock of 6 governments.
    expect(all).toMatchObject({ governments: 6, with_permits: 4, pct: 66.7 });
    const pop = 2379 + 250000 + 75474 + 3000;
    expect(all.pop_pct).toBe(Math.round((1000 * pop) / (pop + 1000 + 6000)) / 10);
    expect(s.coverage.map((c) => c.gov_type)).toEqual(["all", "county", "municipal", "township"]);
    // 2025 place rows without a government: most units first.
    expect(s.unmatched_rows).toBe(5);
    expect(s.unmatched.map((u) => u.name)).toEqual([
      "Sussex County",
      "Maine Unorganized Territory",
    ]);

    const monthly = await censusBpsStatus(db, { period: "2026-10" });
    expect(monthly.coverage_period).toBe("2026-10");
    expect(monthly.coverage[0]).toMatchObject({ with_permits: 2 });
  });

  it("counts one snapshot per file: the newest finished load, else the newest", async () => {
    const { db, sqlite } = await seeded();
    const file = bpsFile("so2025a.txt");
    await upsertCensusBps(db, 10, file, parse("so2025a.txt"));
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (30, ?, ?, 'k30', 't', 1, '2026-12-05')`,
      )
      .all(CENSUS_BPS_SOURCE, file.url);
    await upsertCensusBps(db, 30, file, parse("so2025a.txt").slice(0, 1));
    const s = await censusBpsStatus(db);
    expect(s.snapshots.map((x) => [x.id, x.rows])).toEqual([[30, 1]]);
    // Once the older load is marked finished and the newer one is not, the finished one counts:
    // a stopped re-load of a revised file does not replace a complete load.
    sqlite.prepare(`UPDATE source_snapshots SET row_count = 4 WHERE id = 10`).all();
    const t = await censusBpsStatus(db);
    expect(t.snapshots.map((x) => [x.id, x.rows])).toEqual([[10, 4]]);
    sqlite.prepare(`UPDATE source_snapshots SET row_count = 1 WHERE id = 30`).all();
    expect((await censusBpsStatus(db)).snapshots.map((x) => x.id)).toEqual([30]);
  });
});

describe("storeCensusBpsSnapshot", () => {
  it("stores a new file raw, then skips an identical re-download of the same URL", async () => {
    const { db, sqlite } = await seeded();
    const puts: string[] = [];
    const bucket = {
      head: (key: string) => Promise.resolve(puts.includes(key) ? {} : null),
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const urls: string[] = [];
    const body = fixture("co2610c.txt");
    const fetchImpl = ((url: string) => {
      if (url.endsWith("/robots.txt")) return Promise.resolve(new Response("", { status: 404 }));
      urls.push(url);
      return Promise.resolve(new Response(body, { status: 200 }));
    }) as unknown as typeof fetch;
    const now = () => new Date("2026-12-04T15:00:00Z");
    const first = await storeCensusBpsSnapshot(db, bucket, "co2610c.txt", {
      fetchImpl,
      now,
      sleep: noSleep,
    });
    expect(first).toMatchObject({
      source: CENSUS_BPS_SOURCE,
      sourceUrl: `${BPS_BASE_URL}/County/co2610c.txt`,
      r2Key: "sources/census_bps/2026-12-04/co2610c.txt",
      duplicate: false,
      file: { period: "2026-10", geo_level: "county" },
    });
    const again = await storeCensusBpsSnapshot(db, bucket, "co2610c.txt", {
      fetchImpl,
      now,
      sleep: noSleep,
    });
    expect(first.rowCount).toBeNull();
    expect(again).toMatchObject({ snapshotId: first.snapshotId, duplicate: true, rowCount: null });
    sqlite.prepare(`UPDATE source_snapshots SET row_count = 2 WHERE id = ?`).all(first.snapshotId);
    const loaded = await storeCensusBpsSnapshot(db, bucket, "co2610c.txt", {
      fetchImpl,
      now,
      sleep: noSleep,
    });
    expect(loaded).toMatchObject({ duplicate: true, rowCount: 2 });
    // Same bytes under another file name is another file, stored on its own.
    const other = await storeCensusBpsSnapshot(db, bucket, "co2609c.txt", {
      fetchImpl,
      sleep: noSleep,
      now: () => new Date("2026-12-05T15:00:00Z"),
    });
    expect(other.duplicate).toBe(false);
    expect(puts).toEqual([
      "sources/census_bps/2026-12-04/co2610c.txt",
      "sources/census_bps/2026-12-05/co2609c.txt",
    ]);
    expect(urls[3]).toBe(`${BPS_BASE_URL}/County/co2609c.txt`);
    expect(await censusBpsSnapshotFile(db, other.snapshotId)).toMatchObject({ period: "2026-09" });
    const n = sqlite
      .prepare(`SELECT COUNT(*) n FROM source_snapshots WHERE source = ?`)
      .get(CENSUS_BPS_SOURCE);
    expect(n).toEqual({ n: 6 });
  });

  it("never overwrites a stored file: a changed file fetched twice in one day is refused", async () => {
    const { db, sqlite } = await seeded();
    const stored = new Map<string, string>();
    const bucket = {
      head: (key: string) => Promise.resolve(stored.has(key) ? {} : null),
      put: (key: string, data: ArrayBuffer) => {
        stored.set(key, new TextDecoder().decode(data));
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    let body = fixture("co2610c.txt");
    const fetchImpl = (() =>
      Promise.resolve(new Response(body, { status: 200 }))) as unknown as typeof fetch;
    const now = () => new Date("2026-12-04T15:00:00Z");
    await storeCensusBpsSnapshot(db, bucket, "co2610c.txt", { fetchImpl, now, sleep: noSleep });
    body = body.replace("Autauga", "AUTAUGA");
    await expect(
      storeCensusBpsSnapshot(db, bucket, "co2610c.txt", { fetchImpl, now, sleep: noSleep }),
    ).rejects.toThrow(/already holds another version/);
    expect([...stored.values()]).toEqual([fixture("co2610c.txt")]);
    const n = sqlite
      .prepare(`SELECT COUNT(*) n FROM source_snapshots WHERE source = ?`)
      .get(CENSUS_BPS_SOURCE);
    expect(n).toEqual({ n: 5 });
  });

  it("storeSourceSnapshot (one file per source) still dedupes on the source's newest snapshot", async () => {
    const { db } = await seeded();
    const keys: string[] = [];
    const bucket = {
      head: () => Promise.resolve(null),
      put: (key: string) => {
        keys.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const fetchImpl = (() =>
      Promise.resolve(new Response("domain\n", { status: 200 }))) as unknown as typeof fetch;
    const a = await storeSourceSnapshot(db, bucket, "cisa_dotgov", { fetchImpl, sleep: noSleep });
    const b = await storeSourceSnapshot(db, bucket, "cisa_dotgov", { fetchImpl, sleep: noSleep });
    expect(a.duplicate).toBe(false);
    expect(b).toMatchObject({ snapshotId: a.snapshotId, duplicate: true });
    expect(keys).toHaveLength(1);
  });

  it("rejects an unknown file before fetching anything", async () => {
    const { db } = await seeded();
    let fetched = false;
    const fetchImpl = (() => {
      fetched = true;
      return Promise.resolve(new Response(""));
    }) as unknown as typeof fetch;
    await expect(
      storeCensusBpsSnapshot(db, {} as R2Bucket, "https://evil.example/x", {
        fetchImpl,
        sleep: noSleep,
      }),
    ).rejects.toThrow(BpsInputError);
    expect(fetched).toBe(false);
  });
});

describe("isD1Overloaded", () => {
  it("recognizes D1's overload error and nothing else", () => {
    expect(
      isD1Overloaded(new Error("D1_ERROR: D1 DB is overloaded. Too many requests queued.")),
    ).toBe(true);
    expect(isD1Overloaded(new Error("Error 7429: rate limited"))).toBe(true);
    expect(isD1Overloaded(new Error("UNIQUE constraint failed"))).toBe(false);
  });
});

describe("censusBpsStatus query plan", () => {
  it("coverage reads src_census_bps through its government index, not a per-row scan", async () => {
    // D1 does not build automatic indexes the way local SQLite does; turn them off so the test
    // sees the plan production gets (the JOIN-on-DISTINCT form timed out in D1 on 2026-12-04).
    const { db, sqlite } = await seeded();
    sqlite.exec("PRAGMA automatic_index = OFF");
    const file = await censusBpsSnapshotFile(db, 10);
    await upsertCensusBps(db, 10, file, parse("so2025a.txt"));
    await markLoaded(sqlite, 10);
    const seen: string[] = [];
    const spy = {
      ...db,
      prepare: (sql: string) => {
        seen.push(sql);
        return db.prepare(sql);
      },
      batch: db.batch.bind(db),
    } as unknown as D1Database;
    const s = await censusBpsStatus(spy);
    expect(s.coverage[0]).toMatchObject({ governments: 6, with_permits: 2 });
    const coverageSql = seen.find((q) => q.includes("FROM governments g"))!;
    const plan = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${coverageSql}`)
      .all()
      .map((r) => String(r["detail"]))
      .join(" | ");
    expect(plan).toContain("idx_src_census_bps_government");
    expect(plan).not.toMatch(/SCAN b\b|AUTOMATIC/);
  });
});

describe("migration 0030", () => {
  it("adds src_census_bps and two indexes, and changes no existing table", async () => {
    const before = await migratedD1({ through: "0029_census_employment.sql" });
    const after = await migratedD1({ through: "0030_census_bps.sql" });
    const schema = (s: typeof before) =>
      s.sqlite
        .prepare(`SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name`)
        .all();
    const old = schema(before);
    const now = schema(after);
    expect(now.filter((t) => !old.some((o) => o.name === t.name)).map((t) => t.name)).toEqual([
      "idx_governments_fips",
      "idx_src_census_bps_government",
      "src_census_bps",
    ]);
    for (const t of old) expect(now).toContainEqual(t);
  });

  it("the join lookup uses the governments FIPS index", async () => {
    const { sqlite } = await migratedD1();
    const plan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT g.id FROM governments g
         WHERE g.fips_state = '01' AND g.fips_place = '00124'`,
      )
      .all()
      .map((r) => String(r["detail"]));
    expect(plan.join(" ")).toContain("idx_governments_fips");
  });
});
