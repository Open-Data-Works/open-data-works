/**
 * Lane B, layer 2: where the civic-essentials work stands, for the admin console
 * (GET /admin/essentials/status and scripts/essentials-status.mjs). One read, cheap enough to call
 * any time: every (state, category, class) cell of the governments with a found website, by count
 * and population, plus the crawl and location tallies. Reads only; layer 1 is joined, never written.
 * @module
 */
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";

/**
 * What a (government, category) pair is, in the order the first match wins. `found`,
 * `confirmed_none` and `not_found` are answers; the rest say why there is none yet.
 */
export const STATUS_CLASSES = [
  "found", // a confirmed location
  "confirmed_none", // the crawl and research both say the site has none
  "not_found", // the standard check ran in full and found nothing that holds up (a dated finding)
  "not_crawled", // the current website has not been crawled yet
  "blocked", // the crawl met a bot wall or robots.txt: recorded, not worked around
  "pending", // a location is proposed and awaits verification
  "unreadable", // every proposed location could not be read
  "rejected", // every proposed location was rejected
  "none_found", // crawled, nothing proposed, a crawl absence on record
  "unresolved", // crawled (partial or unreachable), nothing proposed, no absence
] as const;
export type StatusClass = (typeof STATUS_CLASSES)[number];

export interface StatusCell {
  state: string;
  category: string;
  cls: StatusClass;
  n: number;
  pop: number;
}

export interface EssentialsStatus {
  at: string;
  /** Governments with a found website, and how many of them have a crawl for it. */
  sites: { total: number; crawled: number; population: number };
  cells: StatusCell[];
  crawls: { site_access: string; n: number }[];
  locations: { verdict: string; n: number }[];
}

const CATEGORY_VALUES = ESSENTIAL_CATEGORIES.map((c) => `('${c}')`).join(", ");

// Per-(government, category) aggregates are computed once (GROUP BY) and joined, not looked up
// per row: 25k sites × 7 categories would otherwise run a few subqueries each.
const CLASSES_CTE = `
WITH cats(category) AS (VALUES ${CATEGORY_VALUES}),
sites AS (
  SELECT g.id, g.state, COALESCE(g.population, 0) pop, w.candidate_id
  FROM governments g JOIN government_websites w ON w.government_id = g.id
  WHERE g.is_active = 1 AND w.status = 'found' AND w.candidate_id IS NOT NULL
),
crawl AS (
  SELECT s.id, COUNT(c.id) crawls,
         COALESCE(MAX(c.site_access IN ('blocked_waf', 'blocked_robots')), 0) blocked,
         MAX(CASE WHEN c.site_access IN ('blocked_waf', 'blocked_robots') THEN c.site_access END) access
  FROM sites s LEFT JOIN essential_crawls c
    ON c.government_id = s.id AND c.website_candidate_id = s.candidate_id
  GROUP BY s.id
),
loc AS (
  SELECT l.government_id, l.category,
         SUM(l.verdict = 'pending') pend, SUM(l.verdict = 'unreadable') unr,
         SUM(l.verdict = 'rejected') rej
  FROM essential_locations l
  JOIN sites s ON s.id = l.government_id AND s.candidate_id = l.website_candidate_id
  GROUP BY l.government_id, l.category
),
cur AS (
  SELECT s.id, s.candidate_id, s.state, c.category, s.pop, cr.access,
         CASE
           WHEN e.status = 'found' THEN 'found'
           WHEN e.status = 'confirmed_none' THEN 'confirmed_none'
           WHEN e.status = 'not_found' THEN 'not_found'
           WHEN cr.crawls = 0 THEN 'not_crawled'
           WHEN cr.blocked = 1 THEN 'blocked'
           WHEN COALESCE(loc.pend, 0) > 0 THEN 'pending'
           WHEN COALESCE(loc.unr, 0) > 0 THEN 'unreadable'
           WHEN COALESCE(loc.rej, 0) > 0 THEN 'rejected'
           WHEN e.status = 'none_found' THEN 'none_found'
           ELSE 'unresolved'
         END cls
  FROM sites s CROSS JOIN cats c
  JOIN crawl cr ON cr.id = s.id
  LEFT JOIN government_essentials e
    ON e.government_id = s.id AND e.category = c.category AND e.website_candidate_id = s.candidate_id
  LEFT JOIN loc ON loc.government_id = s.id AND loc.category = c.category
)`;

const CELLS_SQL = `${CLASSES_CTE}
SELECT state, category, cls, COUNT(*) n, SUM(pop) pop FROM cur GROUP BY state, category, cls`;

/** Most rows one page of the blocked worklist returns. */
export const MAX_BLOCKED_LIST = 500;

/** One government whose crawl met a bot wall or robots.txt and has nothing found for a category. */
export interface BlockedItem {
  government_id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number;
  website_url: string;
  website_candidate_id: number;
  /** blocked_waf or blocked_robots. */
  site_access: string;
}

/**
 * The worklist for off-wall research (GET /admin/essentials/blocked): the governments whose pair
 * for `category` is in class `blocked` (same rule as the scoreboard, so the counts agree), most
 * populous first. Each carries the website_candidate_id that research entries must quote.
 */
export async function essentialsBlocked(
  db: D1Database,
  f: { category: string; state?: string | null; limit: number; offset?: number },
): Promise<BlockedItem[]> {
  const limit = Math.max(1, Math.min(Math.floor(f.limit), MAX_BLOCKED_LIST));
  const offset = Math.max(0, Math.floor(f.offset ?? 0));
  const { results } = await db
    .prepare(
      `${CLASSES_CTE}
       SELECT cur.id government_id, g.name, g.gov_type, g.state, cur.pop population,
              w.website_url, cur.candidate_id website_candidate_id, cur.access site_access
       FROM cur JOIN governments g ON g.id = cur.id
       JOIN government_websites w ON w.government_id = cur.id
       WHERE cur.cls = 'blocked' AND cur.category = ?1 AND (?2 IS NULL OR g.state = ?2)
       ORDER BY cur.pop DESC, cur.id LIMIT ?3 OFFSET ?4`,
    )
    .bind(f.category, f.state ?? null, limit, offset)
    .all<BlockedItem>();
  return results;
}

export async function essentialsStatus(
  db: D1Database,
  now: Date = new Date(),
): Promise<EssentialsStatus> {
  const [cells, sites, crawls, locations] = await db.batch([
    db.prepare(CELLS_SQL),
    db.prepare(
      `SELECT COUNT(*) total, COALESCE(SUM(COALESCE(g.population, 0)), 0) population,
              SUM(EXISTS (SELECT 1 FROM essential_crawls c
                          WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id)) crawled
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       WHERE g.is_active = 1 AND w.status = 'found' AND w.candidate_id IS NOT NULL`,
    ),
    db.prepare(
      `SELECT site_access, COUNT(*) n FROM essential_crawls GROUP BY site_access ORDER BY n DESC`,
    ),
    db.prepare(
      `SELECT verdict, COUNT(*) n FROM essential_locations GROUP BY verdict ORDER BY n DESC`,
    ),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  const s = rows<{ total: number; crawled: number | null; population: number }>(sites)[0];
  return {
    at: now.toISOString(),
    sites: { total: s?.total ?? 0, crawled: s?.crawled ?? 0, population: s?.population ?? 0 },
    cells: rows<StatusCell>(cells),
    crawls: rows<EssentialsStatus["crawls"][number]>(crawls),
    locations: rows<EssentialsStatus["locations"][number]>(locations),
  };
}
