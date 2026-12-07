import { describe, expect, it } from "vitest";
import {
  FACT_KIND_FAMILY,
  MISSING_FAMILIES,
  WONDER_FAMILIES,
  WONDER_QUERIES,
  WONDER_RESULT_COLUMNS,
  WONDER_RULES,
  WONDER_SHAPES,
  WONDER_TABLE_ROWS_SQL,
  Z_QUALIFY,
  contrastFacts,
  contrastLogRarity,
  logTailBound,
  exampleRarity,
  factsPer100kRows,
  median,
  missingFamilyGains,
  normalQuantileUpper,
  normalTail,
  outlierFacts,
  rankFacts,
  scoreOutliers,
  sizeBand,
  wonderIndex,
  wonderReportMarkdown,
  type WonderFamilyId,
  type WonderObservation,
  type WonderResult,
} from "../data-wonder.js";
import { FACT_KINDS, ODD_AGENDA_TERMS } from "../fact-finder.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

type Db = Awaited<ReturnType<typeof migratedD1>>["sqlite"];
const run = (db: Db, sql: string, ...params: unknown[]) => db.prepare(sql).all(...params);
const result = (db: Db, id: WonderFamilyId) =>
  run(db, WONDER_QUERIES[id])[0] as unknown as WonderResult;

describe("statistics", () => {
  it("normalTail and its inverse match the standard normal", () => {
    expect(normalTail(0)).toBeCloseTo(0.5, 7);
    expect(normalTail(1.959964)).toBeCloseTo(0.025, 6);
    expect(normalTail(-1.959964)).toBeCloseTo(0.975, 6);
    expect(normalTail(3.090232) / 0.001).toBeCloseTo(1, 4);
    // Two-sided: far above and far below each get half of 1 in 1,000.
    expect(Z_QUALIFY).toBeCloseTo(3.2905, 3);
    // The Mills-ratio bound is never below the exact tail and within 10% from x = 3.
    for (const x of [3, 4, 6, 10]) {
      const exact = Math.log(normalTail(x));
      expect(logTailBound(x)).toBeGreaterThanOrEqual(exact);
      expect(logTailBound(x) - exact).toBeLessThan(Math.log(1.1));
    }
    expect(normalQuantileUpper(0.025)).toBeCloseTo(1.96, 3);
    expect(() => normalQuantileUpper(0.7)).toThrow(RangeError);
  });

  it("median averages the middle two of an even count", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow();
  });

  it("size bands start at minPopulation", () => {
    expect(sizeBand(999)).toBeNull();
    expect(sizeBand(1_000)).toBe(0);
    expect(sizeBand(2_500)).toBe(1);
    expect(sizeBand(9_999)).toBe(1);
    expect(sizeBand(250_000)).toBe(4);
    expect(sizeBand(Number.NaN)).toBeNull();
  });

  it("scores outliers against same-state, same-band peers only", () => {
    const peers = (state: string, n: number, size: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${state}${size}-${i}`,
        state,
        size,
        value: 100 + (i % 7) * 10,
      }));
    const obs: WonderObservation[] = [
      ...peers("OH", 25, 5_000),
      { id: "far", state: "OH", size: 5_000, value: 100_000 },
      // The same value among other peers (another band) and in a too-small group.
      ...peers("OH", 25, 20_000).map((o) => ({ ...o, value: o.value * 1_000 })),
      { id: "big-normal", state: "OH", size: 20_000, value: 100_000 },
      ...peers("TX", 5, 5_000),
      { id: "tiny-group", state: "TX", size: 5_000, value: 100_000 },
      { id: "zero", state: "OH", size: 5_000, value: 0 },
      { id: "small", state: "OH", size: 500, value: 100_000 },
    ];
    const facts = outlierFacts(obs);
    expect(facts.map((f) => f.id)).toEqual(["far"]);
    expect(facts[0]!.rarity).toBeLessThan(WONDER_RULES.rarityMax);
    const scored = scoreOutliers(obs).map((s) => s.id);
    expect(scored).not.toContain("tiny-group");
    expect(scored).not.toContain("zero");
    expect(scored).not.toContain("small");
  });

  it("a group with no spread (MAD 0) scores nothing", () => {
    const obs = Array.from({ length: 30 }, (_, i) => ({
      id: String(i),
      state: "OH",
      size: 5_000,
      value: i === 0 ? 1_000 : 5,
    }));
    expect(scoreOutliers(obs)).toEqual([]);
  });

  it("on peers with no real outliers, about 1 in 1,000 qualify, and contrasts rarely", () => {
    // Lognormal peers from a fixed seed: nothing here is a real outlier or a real contrast.
    let seed = 42;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    const groups = 200;
    const size = 500;
    const obs: WonderObservation[] = [];
    for (let g = 0; g < groups; g++) {
      for (let i = 0; i < size; i++) {
        obs.push({ id: `${g}-${i}`, state: `S${g}`, size: 5_000, value: Math.exp(gauss()) });
      }
    }
    const share = outlierFacts(obs).length / obs.length;
    expect(share).toBeGreaterThan(0.0003);
    expect(share).toBeLessThan(0.003);
    // Before the pairs-searched factor, nearly every group of 500 qualified a contrast.
    expect(contrastFacts(obs).length / groups).toBeLessThan(0.02);
    expect(contrastLogRarity(0, 30)).toBe(Infinity);
  });

  it("ranks qualify only when the group is big enough for 1 in 1,000", () => {
    const group = (g: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `${g}${i}`, group: g, value: i }));
    expect(rankFacts(group("OH", 1_000))).toEqual([]); // first of 1,000 is exactly 1 in 1,000
    const big = rankFacts(group("PA", 2_500));
    expect(big.map((r) => [r.id, r.rank])).toEqual([
      ["PA2499", 1],
      ["PA2498", 2],
    ]);
  });
});

describe("the index", () => {
  it("is the effective number of families", () => {
    const four = ["a", "b", "c", "d"].map((family) => ({ family, facts: 10 }));
    expect(wonderIndex(four).index).toBeCloseTo(4, 10);
    expect(wonderIndex([{ family: "a", facts: 99 }]).index).toBe(1);
    expect(wonderIndex([]).index).toBe(0);
    // A family with no qualifying fact does not count; an uneven split counts less than 2.
    const uneven = wonderIndex([
      { family: "a", facts: 90 },
      { family: "b", facts: 10 },
      { family: "c", facts: 0 },
    ]);
    expect(uneven.families).toBe(2);
    expect(uneven.index).toBeGreaterThan(1);
    expect(uneven.index).toBeLessThan(2);
    expect(uneven.shares.map((s) => s.family)).toEqual(["a", "b"]);
    expect(factsPer100kRows(5, 1_000_000)).toBe(0.5);
    expect(factsPer100kRows(5, 0)).toBe(0);
  });

  it("ranks missing families by the gain from their expected facts", () => {
    const results = [
      {
        family: "src_census_finance:long_term_debt_outstanding:per_resident_outlier",
        facts: 20,
        rows: 10_000,
      },
      { family: "agenda_items:title:text_oddity", facts: 200, rows: 500_000 },
    ];
    const gains = missingFamilyGains(results, [
      {
        id: "x:a:per_resident_outlier",
        shape: "per_resident_outlier",
        label: "A",
        source: "s",
        rows: 5_000,
      },
      { id: "x:b:vote_split", shape: "vote_split", label: "B", source: "s", rows: 5_000 },
    ]);
    // Same-shape rate 20/10,000 -> 10 facts; no vote_split measured -> overall 220/510,000 -> 2.
    expect(gains.map((g) => [g.id, g.expectedFacts])).toEqual([
      ["x:a:per_resident_outlier", 10],
      ["x:b:vote_split", 2],
    ]);
    expect(gains[0]!.gain).toBeGreaterThan(gains[1]!.gain);
    expect(gains[0]!.indexWith).toBeCloseTo(
      wonderIndex([...results, { family: "x", facts: 10 }]).index,
      10,
    );
  });

  it("the example's rarity is its normal tail or its share", () => {
    expect(exampleRarity({ ex_z: -Z_QUALIFY, ex_share: null })).toBeCloseTo(0.001, 6);
    expect(exampleRarity({ ex_z: Z_QUALIFY, ex_share: null })).toBeCloseTo(0.001, 6);
    expect(exampleRarity({ ex_z: null, ex_share: 0.002 })).toBe(0.002);
    expect(exampleRarity({ ex_z: null, ex_share: null })).toBeNull();
  });
});

describe("registries", () => {
  it("every family is unique, has a known shape and a statement", () => {
    const ids = WONDER_FAMILIES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of WONDER_FAMILIES) {
      expect(WONDER_SHAPES).toContain(f.shape);
      expect(f.id).toBe(`${f.table}:${f.field}:${f.shape}`);
    }
    expect(Object.keys(WONDER_QUERIES).sort()).toEqual([...ids].sort());
  });

  it("every fact kind maps to a measured family", () => {
    expect(Object.keys(FACT_KIND_FAMILY).sort()).toEqual([...FACT_KINDS].sort());
    const ids = new Set<string>(WONDER_FAMILIES.map((f) => f.id));
    for (const family of Object.values(FACT_KIND_FAMILY)) expect(ids.has(family)).toBe(true);
    // The repeats the principal named: all odd agenda items are one family.
    expect(FACT_KIND_FAMILY.agenda_odd_item).toBe(FACT_KIND_FAMILY.agenda_recurring_item);
    // A pickleball count is a count of governments with a term, as "the only one" is.
    expect(FACT_KIND_FAMILY.agenda_keyword).toBe(FACT_KIND_FAMILY.agenda_only_one);
  });

  it("every shape is measured or has a candidate source", () => {
    const shapes = new Set([
      ...WONDER_FAMILIES.map((f) => f.shape),
      ...MISSING_FAMILIES.map((m) => m.shape),
    ]);
    expect([...shapes].sort()).toEqual([...WONDER_SHAPES].sort());
    const measured = new Set<string>(WONDER_FAMILIES.map((f) => f.id));
    for (const m of MISSING_FAMILIES) expect(measured.has(m.id)).toBe(false);
  });

  it("statements are read-only and fit D1 (no LIKE pattern over 50 bytes)", () => {
    for (const sql of [...Object.values(WONDER_QUERIES), WONDER_TABLE_ROWS_SQL]) {
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE)\b/i);
      for (const m of sql.matchAll(/LIKE '((?:[^']|'')*)'/g)) {
        expect(new TextEncoder().encode(m[1] ?? "").length).toBeLessThanOrEqual(50);
      }
    }
  });
});

// ---------------------------------------------------------------- the statements on real SQLite

function snapshot(db: Db, id: number, source: string, rowCount: number | null = 1) {
  run(
    db,
    `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count)
     VALUES (?, ?, ?, ?, 's', 1, '2026-10-01', ?)`,
    id,
    source,
    `u-${source}`,
    `k-${id}`,
    rowCount,
  );
}

/**
 * Two survey years: 2022 for every government, the 2024 sample for every other one (and
 * OH5000-9, whose value grows 40-fold). A few governments are far out on their newest row.
 */
function seedFinance(db: Db) {
  snapshot(db, 2, "census_finance");
  snapshot(db, 3, "census_finance");
  const govs: { id: string; name: string; state: string; population: number }[] = [];
  for (const [state, n, pop] of [
    ["OH", 40, 5_000],
    ["OH", 22, 30_000],
    ["TX", 30, 5_000],
    ["TX", 8, 30_000], // too few peers
  ] as const) {
    for (let i = 0; i < n; i++) {
      govs.push({
        id: `${state}${pop}-${i}`,
        name: `${state} town ${pop}-${i}`,
        state,
        population: pop,
      });
    }
  }
  seedGovernments(db, govs);
  const insert = (
    snap: number,
    year: number,
    g: (typeof govs)[number],
    value: number,
    imputed = 0,
  ) =>
    run(
      db,
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state, unit_type,
         name, data_year, item_count, imputed_item_count, reported_item_count, imputed,
         long_term_debt_outstanding, property_tax, total_expenditure)
       VALUES (?, ?, ?, '39', 'township', ?, ?, 10, 0, ?, ?, ?, ?, ?)`,
      snap,
      `${snap}-${g.id}-${imputed}`,
      g.id,
      g.name,
      year,
      imputed ? 0 : 10,
      imputed,
      value,
      value / 3,
      value * 2,
    );
  const far: Record<string, number> = {
    "OH5000-3": 40_000, // far above
    "OH5000-4": 0.05, // far below
    "TX5000-7": 9_000,
    "TX30000-1": 90_000, // too few peers to count
  };
  const older = new Map<string, number>();
  const newest = new Map<string, number>();
  govs.forEach((g, i) => {
    const old = (50 + ((i * 13) % 61)) * g.population;
    insert(2, 2022, g, old);
    older.set(g.id, old);
    newest.set(g.id, old);
    if (i % 2 === 1 || g.id === "OH5000-9") {
      const ratio = g.id === "OH5000-9" ? 40 : 1 + ((i * 7) % 11) / 100;
      const value = far[g.id] !== undefined ? far[g.id]! * g.population : old * ratio;
      insert(3, 2024, g, value);
      newest.set(g.id, value);
    } else if (far[g.id] !== undefined) {
      run(
        db,
        "UPDATE src_census_finance SET long_term_debt_outstanding = ? WHERE government_id = ?",
        far[g.id]! * g.population,
        g.id,
      );
      older.set(g.id, far[g.id]! * g.population);
      newest.set(g.id, far[g.id]! * g.population);
    }
  });
  // An imputed newer row never replaces the reported one, nor counts as a change.
  insert(3, 2024, govs[0]!, 1e12, 1);
  const change = new Map(
    govs
      .filter((g, i) => i % 2 === 1 || g.id === "OH5000-9")
      .map((g) => [g.id, newest.get(g.id)! / older.get(g.id)!]),
  );
  return { govs, debt: newest, change };
}

describe("WONDER_QUERIES on real SQLite match the reference scorers", () => {
  it("every statement runs on an empty database and returns one row of the result columns", async () => {
    const { sqlite } = await migratedD1();
    for (const [id, sql] of Object.entries(WONDER_QUERIES)) {
      const rows = run(sqlite, sql);
      expect(rows, id).toHaveLength(1);
      expect(Object.keys(rows[0]!).sort(), id).toEqual([...WONDER_RESULT_COLUMNS].sort());
      expect(rows[0]!.family).toBe(id);
      expect(rows[0]!.facts).toBe(0);
    }
    expect(Object.keys(run(sqlite, WONDER_TABLE_ROWS_SQL)[0]!).sort()).toEqual(
      [...new Set(WONDER_FAMILIES.map((f) => f.table))].sort(),
    );
  });

  it("finance outliers, ranks, contrasts and changes", async () => {
    const { sqlite } = await migratedD1();
    const { govs, debt, change } = seedFinance(sqlite);
    const obs = govs.map((g) => ({
      id: g.id,
      state: g.state,
      size: g.population,
      value: debt.get(g.id)! / g.population,
    }));
    const nameOf = (id: string) => govs.find((g) => g.id === id)!.name;

    const outliers = outlierFacts(obs);
    expect(outliers.map((o) => o.id)).toEqual(
      expect.arrayContaining(["OH5000-3", "OH5000-4", "TX5000-7"]),
    );
    expect(outliers.map((o) => o.id)).not.toContain("TX30000-1");
    const out = result(
      sqlite,
      "src_census_finance:long_term_debt_outstanding:per_resident_outlier",
    );
    expect(out.facts).toBe(outliers.length);
    expect(out.rows).toBe(govs.length);
    const top = [...scoreOutliers(obs)].sort((a, b) => Math.abs(b.z) - Math.abs(a.z))[0]!;
    expect(out.ex_name).toBe(nameOf(top.id));
    expect(out.ex_z).toBeCloseTo(top.z, 9);
    // OH 5k, OH 30k and TX 5k have 20+ peers; TX 30k has 8.
    expect(out.peer_groups).toBe(3);

    const contrasts = contrastFacts(obs);
    const con = result(sqlite, "src_census_finance:long_term_debt_outstanding:pair_contrast");
    expect(con.facts).toBe(contrasts.length);
    expect(con.facts).toBeGreaterThan(0);
    const best = [...contrasts].sort((a, b) => b.spread - a.spread)[0]!;
    expect(con.ex_name).toBe(`${nameOf(best.hi)} vs ${nameOf(best.lo)}`);
    expect(con.ex_z).toBeNull();
    expect(Math.log(con.ex_share!)).toBeCloseTo(Math.log(best.rarity), 9);

    const changes = outlierFacts(
      govs
        .filter((g) => change.has(g.id))
        .map((g) => ({ id: g.id, state: g.state, size: g.population, value: change.get(g.id)! })),
    );
    const chg = result(sqlite, "src_census_finance:long_term_debt_outstanding:change_over_time");
    expect(chg.facts).toBe(changes.length);
    expect(changes.map((c) => c.id)).toContain("OH5000-9");

    // Ranks: 1 in 1,000 needs 1,000+ peers in a state; these states are far smaller.
    const ranks = rankFacts(obs.map((o) => ({ id: o.id, group: o.state, value: o.value })));
    const rank = result(sqlite, "src_census_finance:long_term_debt_outstanding:rank");
    expect(rank.facts).toBe(ranks.length);
    expect(rank.facts).toBe(0);
    // The rarest rank is first of the bigger state (OH, 62 places).
    expect(rank.ex_name).toBe(nameOf("OH5000-3"));
    expect(rank.ex_share).toBeCloseTo(1 / 62, 12);
  });

  it("a re-loaded survey year counts once; an unfinished load is not read", async () => {
    const { sqlite } = await migratedD1();
    const { govs } = seedFinance(sqlite);
    const before = result(sqlite, "src_census_finance:long_term_debt_outstanding:change_over_time");
    const rowsBefore = run(sqlite, WONDER_TABLE_ROWS_SQL)[0]!.src_census_finance;
    // The 2024 file loaded again (snapshot 4, finished) and a 2026 load still running (5).
    snapshot(sqlite, 4, "census_finance");
    snapshot(sqlite, 5, "census_finance", null);
    run(
      sqlite,
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count, imputed,
         long_term_debt_outstanding, property_tax, total_expenditure)
       SELECT 4, '4-' || finance_id, government_id, fips_state, unit_type, name, data_year,
         item_count, imputed_item_count, reported_item_count, imputed, long_term_debt_outstanding,
         property_tax, total_expenditure FROM src_census_finance WHERE snapshot_id = 3`,
    );
    run(
      sqlite,
      `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
         unit_type, name, data_year, item_count, imputed_item_count, reported_item_count, imputed,
         long_term_debt_outstanding)
       VALUES (5, 'x', ?, '39', 'township', 'x', 2026, 10, 0, 10, 0, 1)`,
      govs[0]!.id,
    );
    const after = result(sqlite, "src_census_finance:long_term_debt_outstanding:change_over_time");
    expect(after.rows).toBe(before.rows);
    expect(after.facts).toBe(before.facts);
    expect(run(sqlite, WONDER_TABLE_ROWS_SQL)[0]!.src_census_finance).toBe(rowsBefore);
  });

  it("a contrast that does not qualify never shows a rarity above 1", async () => {
    const { sqlite } = await migratedD1();
    snapshot(sqlite, 2, "census_finance");
    const govs = Array.from({ length: 25 }, (_, i) => ({
      id: `c${i}`,
      name: `Even town ${i}`,
      state: "OH",
      population: 5_000,
    }));
    seedGovernments(sqlite, govs);
    govs.forEach((g, i) =>
      run(
        sqlite,
        `INSERT INTO src_census_finance (snapshot_id, finance_id, government_id, fips_state,
           unit_type, name, data_year, item_count, imputed_item_count, reported_item_count,
           imputed, long_term_debt_outstanding)
         VALUES (2, ?, ?, '39', 'township', ?, 2022, 10, 0, 10, 0, ?)`,
        g.id,
        g.id,
        g.name,
        (1 + (i % 4)) * 5_000,
      ),
    );
    const con = result(sqlite, "src_census_finance:long_term_debt_outstanding:pair_contrast");
    expect(con.facts).toBe(0);
    expect(con.ex_share).toBeLessThanOrEqual(1);
    expect(
      contrastFacts(
        govs.map((g, i) => ({ id: g.id, state: "OH", size: 5_000, value: 1 + (i % 4) })),
      ),
    ).toEqual([]);
  });

  it("current rows: the all-functions employment total, live items, each item's own roll call", async () => {
    const { sqlite } = await migratedD1();
    sqlite.exec("PRAGMA foreign_keys = OFF");
    snapshot(sqlite, 2, "census_employment");
    seedGovernments(sqlite, [{ id: "e", name: "E" }]);
    for (const fn of ["000", "040", "062"]) {
      run(
        sqlite,
        `INSERT INTO src_census_employment (snapshot_id, unit_id, pid6, government_id, unit_type,
           name, function_code, ft_employees, ft_payroll, pt_employees, pt_payroll)
         VALUES (2, 'u', 'p', 'e', 'township', 'E', ?, 1, 1, 0, 0)`,
        fn,
      );
    }
    run(
      sqlite,
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
         meeting_date, cancelled, snapshot_id, first_seen_at, updated_at)
       VALUES (1, 1, 'e', 'legistar', 'a', '2026-11-01', 0, 2, 'x', 'x'),
              (2, 1, 'e', 'legistar', 'b', '2026-11-02', 1, 2, 'x', 'x')`,
    );
    run(
      sqlite,
      `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id, title,
         snapshot_id, first_seen_at, updated_at, superseded_at)
       VALUES (1, 1, 'e', 'legistar', '1', 't', 2, 'x', 'x', NULL),
              (2, 1, 'e', 'legistar', '2', 't', 2, 'x', 'x', '2026-11-03'),
              (3, 2, 'e', 'legistar', '3', 't', 2, 'x', 'x', NULL)`,
    );
    run(
      sqlite,
      `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, person_name, vote, snapshot_id,
         updated_at, attribution)
       VALUES (1, 0, 'a', 'yes', 2, 'x', NULL), (1, 1, 'a', 'yes', 2, 'x', NULL),
              (1, 0, 'b', 'no', 2, 'x', 'mismatch'), (2, 0, 'a', 'yes', 2, 'x', NULL)`,
    );
    const rows = run(sqlite, WONDER_TABLE_ROWS_SQL)[0]!;
    expect(rows.src_census_employment).toBe(1);
    expect(rows.agenda_items).toBe(1); // superseded and cancelled-meeting items left out
    expect(rows.agenda_item_votes).toBe(1); // motion 1, a mismatch and a superseded item left out
  });

  it("employment: each field is read by its own reported flag", async () => {
    const { sqlite } = await migratedD1();
    snapshot(sqlite, 2, "census_employment");
    const govs = Array.from({ length: 30 }, (_, i) => ({
      id: `e${i}`,
      name: `Staff town ${i}`,
      state: "OH",
      population: 5_000,
    }));
    seedGovernments(sqlite, govs);
    const rows = govs.map((g, i) => ({
      g,
      ft: 20 + (i % 9),
      payroll: 100_000 + (i % 11) * 5_000,
      ftFlag: "R",
      payFlag: "R",
    }));
    // e0: huge payroll, but Census imputed it. e1: imputed headcount, huge reported payroll.
    Object.assign(rows[0]!, { payroll: 90_000_000, payFlag: "I" });
    Object.assign(rows[1]!, { payroll: 80_000_000, ftFlag: "I" });
    for (const r of rows) {
      run(
        sqlite,
        `INSERT INTO src_census_employment (snapshot_id, unit_id, pid6, government_id, unit_type,
           name, function_code, ft_employees, ft_employees_flag, ft_payroll, ft_payroll_flag,
           pt_employees, pt_payroll)
         VALUES (2, ?, ?, ?, 'township', ?, '000', ?, ?, ?, ?, 0, 0)`,
        r.g.id,
        r.g.id,
        r.g.id,
        r.g.name,
        r.ft,
        r.ftFlag,
        r.payroll,
        r.payFlag,
      );
    }
    const ref = (field: "ft" | "payroll", flag: "ftFlag" | "payFlag") =>
      outlierFacts(
        rows
          .filter((r) => r[flag] === "R")
          .map((r) => ({ id: r.g.id, state: "OH", size: 5_000, value: r[field] / 5_000 })),
      );
    const pay = result(sqlite, "src_census_employment:ft_payroll:per_resident_outlier");
    expect(ref("payroll", "payFlag").map((f) => f.id)).toEqual(["e1"]);
    expect(pay.facts).toBe(1);
    expect(pay.ex_name).toBe("Staff town 1");
    expect(pay.rows).toBe(29);
    const staff = result(sqlite, "src_census_employment:ft_employees:per_resident_outlier");
    expect(staff.rows).toBe(29);
    expect(staff.facts).toBe(ref("ft", "ftFlag").length);
  });

  it("water: lead levels above the unit-error cap are not read", async () => {
    const { sqlite } = await migratedD1();
    snapshot(sqlite, 2, "epa_sdwis");
    seedGovernments(sqlite, [{ id: "w", name: "Water town" }]);
    const systems = Array.from({ length: 25 }, (_, i) => ({
      id: `OH${String(i).padStart(7, "0")}`,
      lead: 0.002 + (i % 5) * 0.001,
    }));
    systems[0]!.lead = 0.09; // far above its peers
    systems[1]!.lead = 0.47; // a unit error: not read
    for (const sys of systems) {
      run(
        sqlite,
        `INSERT INTO src_epa_water_systems (snapshot_id, pwsid, name, state, owner_type,
           population_served, is_wholesaler, violations_5y, health_violations_5y,
           open_health_violations, lead_copper_violations_5y, lead_90th_mg_l,
           lead_exceedances_5y, government_id, match_reason)
         VALUES (2, ?, ?, 'OH', 'L', 5000, 0, 0, 0, 0, 0, ?, 0, 'w', 'matched')`,
        sys.id,
        `System ${sys.id}`,
        sys.lead,
      );
    }
    const ref = outlierFacts(
      systems
        .filter((x) => x.lead <= WONDER_RULES.leadMaxMgL)
        .map((x) => ({ id: x.id, state: "OH", size: 5_000, value: x.lead })),
    );
    const lead = result(sqlite, "src_epa_water_systems:lead_90th_mg_l:per_resident_outlier");
    expect(lead.rows).toBe(24);
    expect(lead.facts).toBe(ref.length);
    expect(lead.ex_name).toBe(`System ${systems[0]!.id}`);
    // Zero violations everywhere: nothing to score.
    const viol = result(sqlite, "src_epa_water_systems:health_violations_5y:per_resident_outlier");
    expect(viol.facts).toBe(0);
    expect(viol.peer_groups).toBe(0);
  });

  it("rank facts in a state with 1,000+ peers", async () => {
    const { sqlite } = await migratedD1();
    snapshot(sqlite, 2, "census_bps");
    const govs = Array.from({ length: 2_100 }, (_, i) => ({
      id: `g${i}`,
      name: `Place ${i}`,
      state: "PA",
      population: 3_000,
    }));
    seedGovernments(sqlite, govs);
    govs.forEach((g, i) =>
      run(
        sqlite,
        `INSERT INTO src_census_bps (snapshot_id, period, geo_level, fips_state, bps_id, fips_county,
           name, government_id, join_on, months_reported, bldgs_1, units_1, value_1, bldgs_2,
           units_2, value_2, bldgs_3_4, units_3_4, value_3_4, bldgs_5p, units_5p, value_5p)
         VALUES (2, '2025', 'place', '42', ?, '001', ?, ?, 'place', 12, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
        `b${i}`,
        g.name,
        g.id,
        i,
      ),
    );
    const ranks = rankFacts(govs.map((g, i) => ({ id: g.id, group: "PA", value: i })));
    const r = result(sqlite, "src_census_bps:units:rank");
    expect(r.facts).toBe(ranks.length);
    expect(r.facts).toBe(2); // first and second of 2,100
    expect(r.ex_name).toBe("Place 2099");
  });

  it("agenda text oddity, unique occurrence and vote splits", async () => {
    const { sqlite } = await migratedD1();
    // The statements are the subject, not the meeting_sources chain behind each meeting.
    sqlite.exec("PRAGMA foreign_keys = OFF");
    snapshot(sqlite, 60, "legistar");
    const govs = Array.from({ length: 1_200 }, (_, i) => ({
      id: `a${i}`,
      name: `Agenda town ${i}`,
      population: 5_000,
    }));
    seedGovernments(sqlite, govs);
    run(
      sqlite,
      `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
         meeting_date, cancelled, snapshot_id, first_seen_at, updated_at)
       SELECT rowid, 1, id, 'legistar', 'e' || rowid, '2026-11-01', 0, 60, '2026-10-01', '2026-10-01'
       FROM governments`,
    );
    // 1,200 governments x 2 items of routine business = 2,400 items.
    run(
      sqlite,
      `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
         snapshot_id, first_seen_at, updated_at)
       SELECT m.id, m.government_id, 'legistar', 'i' || m.id || '-' || k.n, 'Approve the claims list',
         60, '2026-10-01', '2026-10-01'
       FROM meetings m, (SELECT 1 AS n UNION ALL SELECT 2) k`,
    );
    const leaf = ODD_AGENDA_TERMS.find((t) => t.key === "leaf_blowers")!.needles[0];
    const goat = ODD_AGENDA_TERMS.find((t) => t.key === "goats")!.needles[0];
    const item = (gov: string, title: string, superseded = false) =>
      run(
        sqlite,
        `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
           snapshot_id, first_seen_at, updated_at, superseded_at)
         SELECT id, government_id, 'legistar', 'x' || ?, ?, 60, '2026-10-01', '2026-10-01', ?
         FROM meetings WHERE government_id = ?`,
        `${gov}-${title}`,
        title,
        superseded ? "2026-11-02" : null,
        gov,
      );
    // Leaf blowers: 2 items at one government (2 / 2,403 items: rarer than 1 in 1,000).
    item("a1", `Ordinance on gas ${leaf}s`);
    item("a1", `Second reading: ${leaf} hours`);
    // Goats: 3 items at 3 governments (3 / 2,403: not rarer than 1 in 1,000).
    for (const g of ["a2", "a3", "a4"]) item(g, `Contract for ${goat} grazing`);
    item("a5", `${leaf} ban`, true); // superseded: not read
    const text = result(sqlite, "agenda_items:title:text_oddity");
    expect(text.rows).toBe(2_405);
    expect(text.facts).toBe(1); // (leaf_blowers, a1); goats too common here
    expect(text.ex_name).toBe("leaf_blowers");
    expect(text.ex_share).toBeCloseTo(2 / 2_405, 12);
    // 1 of 1,200 governments: rarer than 1 in 1,000; 3 of 1,200 is not.
    const uniq = result(sqlite, "agenda_items:title:unique_occurrence");
    expect(uniq.facts).toBe(1);
    expect(uniq.ex_share).toBeCloseTo(1 / 1_200, 12);

    // Roll calls: 1,500 five-member 5-0 votes and one 2-3; 10 three-member votes (too few peers).
    const items = run(
      sqlite,
      "SELECT id, government_id FROM agenda_items ORDER BY id LIMIT 1511",
    ) as {
      id: number;
    }[];
    const vote = (itemId: number, person: string, v: string, attribution: string | null = null) =>
      run(
        sqlite,
        `INSERT INTO agenda_item_votes (agenda_item_id, motion_seq, person_name, vote, snapshot_id,
           updated_at, attribution) VALUES (?, 0, ?, ?, 60, '2026-10-01', ?)`,
        itemId,
        person,
        v,
        attribution,
      );
    items.forEach((it, i) => {
      if (i < 1_500) for (let p = 0; p < 5; p++) vote(it.id, `p${p}`, "yes");
      else if (i === 1_500) for (let p = 0; p < 5; p++) vote(it.id, `p${p}`, p < 2 ? "yes" : "no");
      else for (let p = 0; p < 3; p++) vote(it.id, `p${p}`, p === 0 ? "no" : "yes");
    });
    // A misattributed vote is not read.
    vote(items[0]!.id, "ghost", "no", "mismatch");
    const split = result(sqlite, "agenda_item_votes:vote:vote_split");
    expect(split.rows).toBe(1_511);
    expect(split.peer_groups).toBe(1); // only the 5-voter size has 20+ roll calls
    expect(split.facts).toBe(1);
    expect(split.ex_name).toBe("2 to 3");
    expect(split.ex_share).toBeCloseTo(1 / 1_501, 12);
  });
});

describe("the baseline document", () => {
  const results: WonderResult[] = WONDER_FAMILIES.map((f, i) => ({
    family: f.id,
    rows: 1_000,
    peer_groups: 5,
    facts: i < 3 ? 10 * (i + 1) : 0,
    ex_name: i === 0 ? "Somewhere" : null,
    ex_state: i === 0 ? "OH" : null,
    ex_z: i === 0 ? 4 : null,
    ex_share: null,
  }));
  const tableRows = Object.fromEntries(WONDER_FAMILIES.map((f) => [f.table, 100_000]));

  it("reports the index, the family counts and the top gains", () => {
    const md = wonderReportMarkdown({ date: "2026-12-05", results, tableRows });
    expect(md).toContain("# Data-wonder index — 2026-12-05");
    expect(md).toContain(`**${wonderIndex(results).index.toFixed(2)}**`);
    expect(md).toContain("| Families with a qualifying fact | 3 of");
    expect(md).toContain("Somewhere (OH)");
    for (const m of MISSING_FAMILIES) expect(md).toContain(m.source);
  });

  it("refuses a run with a family or a table missing", () => {
    expect(() =>
      wonderReportMarkdown({ date: "2026-12-05", results: results.slice(1), tableRows }),
    ).toThrow(/no result for/);
    expect(() =>
      wonderReportMarkdown({
        date: "2026-12-05",
        results: [...results, { ...results[0]!, family: "nope:x:rank" }],
        tableRows,
      }),
    ).toThrow(/unknown family/);
    expect(() =>
      wonderReportMarkdown({ date: "2026-12-05", results: [...results, results[0]!], tableRows }),
    ).toThrow(/duplicate result/);
    expect(() =>
      wonderReportMarkdown({
        date: "2026-12-05",
        results: [{ ...results[0]!, facts: "10" as unknown as number }, ...results.slice(1)],
        tableRows,
      }),
    ).toThrow(/facts must be a whole number/);
    expect(() =>
      wonderReportMarkdown({
        date: "2026-12-05",
        results,
        tableRows: { ...tableRows, agenda_items: "45003" as unknown as number },
      }),
    ).toThrow(/no row count/);
    const noAgenda = { ...tableRows };
    delete noAgenda.agenda_items;
    expect(() =>
      wonderReportMarkdown({ date: "2026-12-05", results, tableRows: noAgenda }),
    ).toThrow(/no row count/);
  });
});
