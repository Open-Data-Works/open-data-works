import { describe, expect, it } from "vitest";
import {
  BenchmarkError,
  POPULATION_BANDS,
  allocate,
  coverageMarkdown,
  directoryCoverage,
  mulberry32,
  populationBand,
  seededShuffle,
  statusSample,
  stratifiedSample,
  stratumOf,
  weightedRate,
} from "../directory-benchmark.js";
import type { BenchmarkRow } from "../directory-benchmark.js";
import { releaseExportPage } from "../release-export.js";
import { directoryStatus } from "../status.js";
import { RESOLVED_STATUSES, WEBSITE_STATUSES } from "../website-absence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const row = (id: string, status: string, over: Partial<BenchmarkRow> = {}): BenchmarkRow => ({
  government_id: id,
  name: `Gov ${id}`,
  gov_type: "municipal",
  state: "IN",
  population: 500,
  is_active: 1,
  website_status: status,
  website_url: status === "found" ? `https://g${id}.gov/` : null,
  ...over,
});

describe("populationBand", () => {
  it("uses the ops 03 band edges, a missing population counting as 0", () => {
    expect(populationBand(100_000)).toBe("1: 100k+");
    expect(populationBand(99_999)).toBe("2: 25k-100k");
    expect(populationBand(25_000)).toBe("2: 25k-100k");
    expect(populationBand(5_000)).toBe("3: 5k-25k");
    expect(populationBand(1_000)).toBe("4: 1k-5k");
    expect(populationBand(999)).toBe("5: <1k");
    expect(populationBand(0)).toBe("5: <1k");
    expect(populationBand(null)).toBe("5: <1k");
  });

  it("names five bands, the last one open below", () => {
    expect(POPULATION_BANDS.map((b) => b.band)).toEqual([
      "1: 100k+",
      "2: 25k-100k",
      "3: 5k-25k",
      "4: 1k-5k",
      "5: <1k",
    ]);
  });
});

describe("directoryCoverage", () => {
  it("counts every website status, resolved = RESOLVED_STATUSES, inactive left out", () => {
    const rows = [
      row("1", "found", { population: 1000 }),
      row("2", "confirmed_none", { population: 300 }),
      row("3", "none_found", { population: 200 }),
      row("4", "unresolved", { population: 500, gov_type: "township", state: "OH" }),
      row("5", "found", { population: 9999, is_active: 0 }),
    ];
    const c = directoryCoverage(rows);
    expect(c.rowsRead).toBe(5);
    expect(c.inactive).toBe(1);
    expect(c.overall.units).toBe(4);
    expect(c.overall.population).toBe(2000);
    expect(c.overall.byStatus.found).toEqual({ units: 1, population: 1000 });
    expect(c.overall.resolved).toEqual({ units: 2, population: 1300 });
    expect(c.overall.pct).toEqual({ found: 25, resolved: 50, foundPop: 50, resolvedPop: 65 });
    expect(Object.keys(c.overall.byStatus)).toEqual([...WEBSITE_STATUSES]);
    expect(RESOLVED_STATUSES).toEqual(["found", "confirmed_none"]);
    expect(Object.keys(c.byType)).toEqual(["municipal", "township"]);
    expect(c.byState.OH?.units).toBe(1);
    expect(c.byBand["4: 1k-5k"]?.units).toBe(1);
  });

  it("gives null percentages for a group with no population, not NaN", () => {
    const c = directoryCoverage([row("1", "found", { population: null })]);
    expect(c.overall.pct.found).toBe(100);
    expect(c.overall.pct.foundPop).toBeNull();
  });

  it("rejects an unknown status and a duplicate government", () => {
    expect(() => directoryCoverage([row("1", "maybe")])).toThrow(BenchmarkError);
    expect(() => directoryCoverage([row("1", "found"), row("1", "found")])).toThrow(/duplicate/);
  });

  it("handles no rows", () => {
    const c = directoryCoverage([]);
    expect(c.overall.units).toBe(0);
    expect(c.overall.pct.resolved).toBeNull();
  });
});

describe("directoryCoverage agrees with the status report on the same database", () => {
  it("matches directoryStatus by type and overall", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "100", name: "A Township", status: "found", population: 1200 },
      { id: "200", name: "B Township", status: "confirmed_none", population: 300 },
      { id: "300", name: "C Township", status: "none_found", population: 50 },
      { id: "400", name: "D Township", population: 700 },
      { id: "500", name: "E Township", status: "found", population: 900 },
    ]);
    const run = (sql: string, ...p: unknown[]) => sqlite.prepare(sql).all(...p);
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict, verified_at)
       VALUES (1, '100', 'https://a.gov/', 'cisa', '2026-10-01', 'accepted', '2026-10-02')`,
    );
    run(
      `UPDATE government_websites SET website_url = 'https://a.gov/', candidate_id = 1
       WHERE government_id = '100'`,
    );
    run(`UPDATE governments SET is_active = 0 WHERE id = '500'`);
    const page = await releaseExportPage(db, "", 1000);
    const cov = directoryCoverage(page.rows as unknown as BenchmarkRow[]);
    const status = await directoryStatus(db, new Date("2026-12-05T00:00:00Z"));
    const all = status.coverage.find((r) => r.gov_type === "all");
    expect(all).toBeDefined();
    expect(cov.overall.units).toBe(all?.governments);
    expect(cov.overall.byStatus.found.units).toBe(all?.found);
    expect(cov.overall.resolved.units).toBe(all?.resolved);
    expect(cov.overall.byStatus.confirmed_none.units).toBe(all?.confirmed_none);
    expect(cov.overall.byStatus.none_found.units).toBe(all?.none_found);
    expect(cov.overall.pct.resolved).toBe(all?.resolved_pct);
    expect(cov.overall.pct.resolvedPop).toBe(all?.resolved_pop_pct);
    expect(cov.overall.pct.foundPop).toBe(all?.pop_pct);
    expect(cov.inactive).toBe(1);
  });
});

describe("seeded randomness", () => {
  it("mulberry32 is deterministic and in [0, 1)", () => {
    const a = mulberry32(20261205);
    const b = mulberry32(20261205);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });

  it("seededShuffle is a permutation, deterministic per seed, and leaves its input alone", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const s = seededShuffle(items, 7);
    expect([...s].sort((x, y) => x - y)).toEqual(items);
    expect(seededShuffle(items, 7)).toEqual(s);
    expect(seededShuffle(items, 8)).not.toEqual(s);
    expect(items[0]).toBe(0);
    expect(seededShuffle([], 1)).toEqual([]);
  });
});

describe("allocate", () => {
  it("is proportional with a floor, sums to n and never exceeds a stratum", () => {
    const out = allocate({ a: 900, b: 90, c: 9, d: 1, e: 0 }, 100);
    expect(Object.values(out).reduce((s, x) => s + x, 0)).toBe(100);
    expect(out.e).toBeUndefined();
    expect(out.d).toBe(1);
    expect(out.c).toBeGreaterThanOrEqual(1);
    expect(out.a).toBeGreaterThan(out.b ?? 0);
  });

  it("spills over when a stratum is smaller than its share", () => {
    const out = allocate({ a: 2, b: 1000 }, 50, 5);
    expect(out.a).toBe(2);
    expect(out.b).toBe(48);
  });

  it("does not depend on key order", () => {
    expect(allocate({ b: 5, a: 5, c: 5 }, 4)).toEqual(allocate({ c: 5, a: 5, b: 5 }, 4));
  });

  it("rejects a sample larger than the rows or below the floor", () => {
    expect(() => allocate({ a: 3 }, 4)).toThrow(BenchmarkError);
    expect(() => allocate({ a: 3, b: 3, c: 3 }, 2)).toThrow(/floor/);
    expect(() => allocate({ a: 3 }, -1)).toThrow(BenchmarkError);
  });
});

describe("stratifiedSample", () => {
  const rows: BenchmarkRow[] = [];
  for (let i = 0; i < 400; i++) {
    const t = i % 4 === 0 ? "county" : i % 4 === 1 ? "township" : "municipal";
    const pop = [150_000, 30_000, 8_000, 2_000, 400][i % 5] ?? 0;
    rows.push(row(String(10000 + i), "found", { gov_type: t, population: pop }));
  }
  rows.push(row("90001", "confirmed_none"));
  rows.push(row("90002", "found", { is_active: 0 }));
  rows.push(row("90003", "found", { website_url: null }));

  it("draws n found, active rows with a URL, the quota per stratum, deterministically", () => {
    const s = stratifiedSample(rows, 100, 20261205);
    expect(s.rows).toHaveLength(100);
    expect(new Set(s.rows.map((r) => r.government_id)).size).toBe(100);
    expect(s.rows.every((r) => r.website_status === "found" && r.is_active === 1)).toBe(true);
    expect(s.rows.some((r) => r.government_id.startsWith("9000"))).toBe(false);
    for (const [k, v] of Object.entries(s.strata))
      expect(s.rows.filter((r) => stratumOf(r) === k)).toHaveLength(v.drawn);
    expect(Object.values(s.strata).reduce((n, v) => n + v.size, 0)).toBe(400);
    const again = stratifiedSample([...rows].reverse(), 100, 20261205);
    expect(again.rows.map((r) => r.government_id)).toEqual(s.rows.map((r) => r.government_id));
    expect(stratifiedSample(rows, 100, 1).rows).not.toEqual(s.rows);
  });

  it("leaves out excluded governments", () => {
    const s = stratifiedSample(rows, 399, 3, new Set(["10000"]));
    expect(s.rows.map((r) => r.government_id)).not.toContain("10000");
  });
});

describe("statusSample", () => {
  it("draws only active rows with that status", () => {
    const rows = [
      row("1", "confirmed_none"),
      row("2", "confirmed_none"),
      row("3", "confirmed_none", { is_active: 0 }),
      row("4", "found"),
    ];
    const s = statusSample(rows, "confirmed_none", 2, 5);
    expect(s.map((r) => r.government_id).sort()).toEqual(["1", "2"]);
    expect(() => statusSample(rows, "confirmed_none", 3, 5)).toThrow(BenchmarkError);
  });
});

describe("weightedRate", () => {
  const strata = { a: { size: 900, population: 100 }, b: { size: 100, population: 900 } };
  it("weights each stratum's pass rate by count or population", () => {
    const judged = { a: { pass: 9, n: 10 }, b: { pass: 10, n: 10 } };
    expect(weightedRate(strata, judged, "count")).toBe(91);
    expect(weightedRate(strata, judged, "population")).toBe(99);
  });
  it("skips strata with nothing judged and returns null when none were", () => {
    expect(weightedRate(strata, { a: { pass: 1, n: 2 }, b: { pass: 0, n: 0 } }, "count")).toBe(50);
    expect(weightedRate(strata, {}, "count")).toBeNull();
  });
});

describe("coverageMarkdown", () => {
  it("renders every status, type, band and state, weakest state first", () => {
    const c = directoryCoverage([
      row("1", "found", { state: "AA", population: 1000 }),
      row("2", "unresolved", { state: "BB", population: 1000 }),
      row("3", "none_found", { state: "BB", gov_type: "township" }),
      row("4", "confirmed_none", { state: "AA" }),
    ]);
    const md = coverageMarkdown(c);
    for (const s of WEBSITE_STATUSES) expect(md).toContain(`| ${s} |`);
    expect(md).toContain("| township | 1 | 0 | 0 | 1 | 0 |");
    expect(md).toContain("| **all** | 4 | 1 | 1 | 2 | 2 | 25.0% | 50.0% |");
    expect(md.indexOf("| BB |")).toBeLessThan(md.indexOf("| AA |"));
    expect(md).toContain("| 4: 1k-5k |");
  });
});
