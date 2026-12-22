// The stale aggregate was rewritten on 2026-12-22 to read and compute less (group by the stored
// body before cleaning it, withdrawn meetings as a set). The query it replaced is kept here and both
// run on the same generated meetings: every government's row must be the same.
import { describe, expect, it } from "vitest";
import { governingStaleAggregateSql } from "../meetings-stale.js";
import { governingBodySql, normalizedNameSql } from "../governing-body-names.js";
import { quorumNoticeSql, quorumPhraseSql } from "../meeting-notices.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

/** The aggregate as it was before 2026-12-22 (`?1` is today). */
function aggregateBefore(): string {
  return `WITH src AS (
  SELECT ms.id, ms.government_id, ms.platform || ':' || ms.tenant AS label,
         CASE WHEN ms.status = 'active' AND ms.last_outcome = 'loaded' THEN 1 ELSE 0 END AS ok,
         EXISTS (SELECT 1 FROM meetings h
                 LEFT JOIN meeting_details hd ON hd.meeting_id = h.id
                 WHERE h.meeting_source_id = ms.id AND hd.withdrawn_at IS NULL) AS holds
  FROM meeting_sources ms
  JOIN governments g ON g.id = ms.government_id AND g.is_active = 1
  JOIN government_websites gw
    ON gw.government_id = ms.government_id AND gw.status = 'found'
   AND gw.candidate_id = ms.website_candidate_id
  JOIN essential_locations el ON el.id = ms.essential_location_id AND el.verdict = 'confirmed'
  WHERE ms.status <> 'shared'
), b AS (
  SELECT m.government_id, ${normalizedNameSql("m.body")} AS nb, max(m.meeting_date) AS latest
  FROM meetings m
  JOIN src ON src.id = m.meeting_source_id
  LEFT JOIN meeting_details d ON d.meeting_id = m.id
  WHERE m.cancelled = 0 AND d.withdrawn_at IS NULL AND m.meeting_date <= ?1
    AND NOT ${quorumNoticeSql("m")}
  GROUP BY 1, 2
), bg AS (
  SELECT b.government_id, b.latest,
         CASE WHEN ${governingBodySql("b.nb")} THEN 1 ELSE 0 END AS governing FROM b
), k AS (
  SELECT government_id,
         max(CASE WHEN governing = 1 THEN latest END) AS governing_latest,
         max(CASE WHEN governing = 0 THEN latest END) AS other_latest
  FROM bg GROUP BY 1
), r AS (
  SELECT government_id, max(ok) AS reachable, max(holds) AS holds,
         group_concat(label, ', ') AS sources
  FROM src GROUP BY 1
)
SELECT g.id AS government_id, g.name, g.state, g.population,
       k.governing_latest, k.other_latest, r.reachable, r.holds, r.sources
FROM r JOIN governments g ON g.id = r.government_id
LEFT JOIN k ON k.government_id = r.government_id`;
}

/** A small seeded generator (mulberry32), so a failure reproduces. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Spellings that clean up to one name, governing and other bodies, quorum notices, no name.
const BODIES = [
  "City Council",
  "City  Council",
  "CITY-COUNCIL",
  " City Council ",
  "City Council (Special)",
  "Council",
  "Board of County Commissioners",
  "Planning Commission",
  "Planning/Zoning Commission",
  "Library Board",
  "Notice of Quorum",
  "City Council - Possible Quorum",
  "Quorum Court",
  "--",
  "",
  null,
];
const TITLES = [null, "", "Regular Meeting", "NOTICE OF QUORUM - ribbon cutting", "Quorum Court"];
const TODAY = "2026-12-22";
const GOVERNMENTS = 40;

async function generated(seed: number) {
  const rnd = random(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const { db, sqlite } = await migratedD1();
  seedGovernments(
    sqlite,
    Array.from({ length: GOVERNMENTS }, (_, i) => ({
      id: String(i + 1),
      name: `Town ${i + 1}`,
      status: "found" as const,
      population: i * 100,
    })),
  );
  sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
               VALUES (2, 'meetings_legistar', 'x', 'k2', 's', 1, '2026-12-01')`);
  const run = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params);
  let source = 0;
  let meeting = 0;
  let withdrawn = 0;
  for (let g = 1; g <= GOVERNMENTS; g++) {
    const id = String(g);
    run(
      `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (?, ?, 'https://x.gov/', 'manual', '2026-10-01', 'accepted')`,
      g,
      id,
    );
    run(
      `UPDATE government_websites SET candidate_id = ?, website_url = 'https://x.gov/'
       WHERE government_id = ?`,
      g,
      id,
    );
    run(
      `INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
         host_kind, method, verdict, found_at)
       VALUES (?, ?, ?, 'meetings', 'https://x.gov/m', 'own_site', 'vendor_link', ?, '2026-10-01')`,
      g,
      id,
      g,
      rnd() < 0.9 ? "confirmed" : "rejected",
    );
    for (let s = 0; s < 1 + Math.floor(rnd() * 3); s++) {
      source++;
      run(
        `INSERT INTO meeting_sources (id, government_id, website_candidate_id,
           essential_location_id, platform, tenant, portal_url, status, last_outcome, created_at)
         VALUES (?, ?, ?, ?, 'legistar', ?, 'x', ?, ?, '2026-10-01')`,
        source,
        id,
        g,
        g,
        `t${source}`,
        pick(["active", "active", "active", "failing", "shared"]),
        pick(["loaded", "loaded", "fetch_failed", null]),
      );
      const sourceWithdraws = rnd() < 0.3;
      for (let m = 0; m < Math.floor(rnd() * 12); m++) {
        meeting++;
        const day = new Date(Date.parse(`${TODAY}T00:00:00Z`) + (rnd() * 830 - 800) * 86_400_000);
        run(
          `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
             body, title, meeting_date, cancelled, snapshot_id, first_seen_at, updated_at)
           VALUES (?, ?, ?, 'legistar', ?, ?, ?, ?, ?, 2, '2026-12-01', '2026-12-01')`,
          meeting,
          source,
          id,
          `e${meeting}`,
          pick(BODIES),
          pick(TITLES),
          day.toISOString().slice(0, 10),
          rnd() < 0.1 ? 1 : 0,
        );
        if (rnd() < 0.8) {
          const gone = sourceWithdraws && rnd() < 0.5;
          if (gone) withdrawn++;
          run(
            `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id,
               withdrawn_at, updated_at) VALUES (?, '2026-12-01', 2, ?, '2026-12-01')`,
            meeting,
            gone ? "2026-12-02" : null,
          );
        }
      }
    }
  }
  return { db, withdrawn };
}

describe("governingStaleAggregateSql", () => {
  it.each([1, 2, 3, 4, 5])("answers as the query it replaced (seed %i)", async (seed) => {
    const { db, withdrawn } = await generated(seed);
    expect(withdrawn).toBeGreaterThan(5);
    const read = async (sql: string) =>
      (await db.prepare(`${sql} ORDER BY g.id`).bind(TODAY).all<Record<string, unknown>>()).results;
    const before = await read(aggregateBefore());
    expect(before.length).toBeGreaterThan(20);
    expect(before.some((r) => r["governing_latest"] && r["other_latest"])).toBe(true);
    expect(await read(governingStaleAggregateSql())).toEqual(before);
  });

  it("looks no meeting up in meeting_details unless its source has a withdrawn one", async () => {
    const { db } = await generated(1);
    const { results } = await db
      .prepare(`EXPLAIN QUERY PLAN ${governingStaleAggregateSql()}`)
      .bind(TODAY)
      .all<{ detail: string }>();
    const plan = results.map((r) => r.detail);
    expect(plan.filter((d) => /MATERIALIZE src/.test(d))).toHaveLength(1);
    expect(plan.some((d) => /SEARCH d USING INTEGER PRIMARY KEY/.test(d))).toBe(false);
  });
});

describe("quorumPhraseSql", () => {
  it("is quorumNoticeSql's test for one column", async () => {
    const { db } = await generated(6);
    const bad = await db
      .prepare(
        `SELECT COUNT(*) n, SUM(${quorumNoticeSql("m")}) notices,
                SUM(${quorumNoticeSql("m")} <>
                    (${quorumPhraseSql("m.body")} OR ${quorumPhraseSql("m.title")})) differ
         FROM meetings m`,
      )
      .first<{ n: number; notices: number; differ: number }>();
    expect(bad?.differ).toBe(0);
    expect(bad?.notices).toBeGreaterThan(0);
  });
});
