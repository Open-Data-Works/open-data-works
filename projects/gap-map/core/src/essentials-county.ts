/**
 * Lane B, layer 2: a town's elections page on its county's site. In most states the county runs
 * every election in it (registration, ballots, results); a town's own site often publishes
 * nothing about elections, or only links out. The pilot found 9 of 36 governments' elections on
 * another government's site, most often the county's.
 *
 * For a town (municipality or township) whose own site was read in full and offered no elections page (its crawl recorded an absence),
 * in a state where counties administer elections, this proposes the county's confirmed elections
 * page as a `pending` location (method `county_office`, host `other_site`), with the county's
 * location as provenance (`source_ref`). Verification then fetches it like any other location;
 * only a confirmed one makes the town's elections `found`. It never overrides the town's own page:
 * a town with any live (pending, confirmed, unreadable) elections location is left alone, and an
 * own-site page outranks it later (lower score).
 * @module
 */
import { refreshEssentials } from "./essentials-crawl.js";
import { linkPenalty } from "./essentials-detect.js";
import { recordFlowRun } from "./flow-runs.js";

export const ESSENTIALS_COUNTY_FLOW = "essentials_county";
/** essential_locations.method for a location taken from the county's confirmed page. */
export const COUNTY_OFFICE_METHOD = "county_office";
/**
 * Below every own-site detection, penalised ones included (their lowest is above 0): when a town's
 * own page is confirmed too, refreshEssentials (highest score) picks the town's own page.
 */
export const COUNTY_OFFICE_SCORE = 0;
/** About 10 D1 statements per town (insert, flow run, 7-category refresh): 50 keeps a request small. */
export const MAX_COUNTY_PROPOSALS = 50;

/**
 * States whose towns do NOT have their elections run by the county: New England's town clerks
 * (CT, ME, MA, NH, RI, VT), Michigan's and Wisconsin's municipal clerks, and the states that run
 * elections themselves (AK, DE). Everywhere else a county office (clerk, auditor, board of
 * elections, supervisor of elections, registrar) administers the elections held in its towns.
 */
export const TOWN_RUN_ELECTION_STATES: ReadonlySet<string> = new Set([
  "CT",
  "ME",
  "MA",
  "NH",
  "RI",
  "VT",
  "MI",
  "WI",
  "AK",
  "DE",
]);

/**
 * One county page goes to every town in the county, so only the office's own page is passed on: its
 * label or address names elections or voter registration as a whole, not one event, one year's
 * results, early voting or a ballot request (each confirmed for the county, too narrow for its towns).
 */
const OFFICE_RE =
  /\b(elections?|voter registration|voters?|voting|board of elections|registrar|election (commission|board))\b/i;
const NARROW_RE =
  /\b(results?|audit|early|calendar|event|ballots?|sample|canvass|notices?|absentee|polling|precincts?|candidates?|petitions?|past|history|archive|forms?|maps?|judges?|workers?|districts?|locations?|mail|accessible|returns|night)\b/i;

/** Whether a county's confirmed elections page is its office's page (see OFFICE_RE). */
export function isCountyOfficePage(url: string, label: string | null): boolean {
  let last: string;
  let host: string;
  try {
    const u = new URL(url);
    host = u.hostname;
    last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    return false;
  }
  const words = `${label ?? ""} ${last.replace(/[-_.]+/g, " ")}`;
  return (
    OFFICE_RE.test(words) &&
    !NARROW_RE.test(words) &&
    // The county page is on the county's own site (washingtonco.illinois.gov is the county).
    linkPenalty("elections", url, label ?? "", host) === 0
  );
}

interface Candidate {
  government_id: string;
  candidate_id: number;
  state: string;
  county_id: string;
  county_name: string;
  county_location_id: number;
  county_url: string;
  county_label: string | null;
}

/**
 * Proposes the county's confirmed elections page for towns that publish none, paged by
 * government id (repeat with the returned `next` until null). Idempotent: a proposal already
 * made (same town, website and URL) is skipped.
 */
export async function proposeCountyElections(
  db: D1Database,
  opts: { afterId?: string; limit?: number; reason: string },
  now: () => Date = () => new Date(),
): Promise<{ proposed: number; skipped: number; next: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? MAX_COUNTY_PROPOSALS, 1), MAX_COUNTY_PROPOSALS);
  const excluded = [...TOWN_RUN_ELECTION_STATES];
  const { results } = await db
    .prepare(
      // Starts from the counties' confirmed pages (hundreds) and joins their towns by FIPS: the
      // other way round, a town-by-town lookup of its county has no index and times out in D1.
      `WITH county_pages AS MATERIALIZED (
         SELECT c.fips_state, c.fips_county, c.id AS county_id, c.name AS county_name,
                cl.id AS county_location_id, cl.url AS county_url, cl.label AS county_label
         FROM government_essentials ce
         JOIN governments c ON c.id = ce.government_id AND c.gov_type = 'county' AND c.is_active = 1
         JOIN government_websites cw ON cw.government_id = c.id AND cw.status = 'found'
           AND cw.candidate_id = ce.website_candidate_id
         JOIN essential_locations cl ON cl.id = ce.location_id AND cl.verdict = 'confirmed'
           AND cl.host_kind = 'own_site'
         WHERE ce.category = 'elections' AND ce.status = 'found')
       SELECT g.id AS government_id, w.candidate_id, g.state, cp.county_id, cp.county_name,
              cp.county_location_id, cp.county_url, cp.county_label
       FROM county_pages cp
       JOIN governments g ON g.fips_state = cp.fips_state AND g.fips_county = cp.fips_county
         AND g.gov_type IN ('municipal', 'township') AND g.is_active = 1
       JOIN government_websites w ON w.government_id = g.id AND w.status = 'found'
       WHERE g.id > ?1
         AND g.state NOT IN (${excluded.map((_, i) => `?${i + 3}`).join(", ")})
         -- The town's own site was read in full and its crawl recorded no elections page. A crawl
         -- that found nothing at all (a scripted site) records no absence, so it does not count.
         AND EXISTS (SELECT 1 FROM essential_absences a
                     WHERE a.government_id = g.id AND a.website_candidate_id = w.candidate_id
                       AND a.category = 'elections' AND a.publisher = 'crawl')
         -- Nothing of its own is live: no page proposed, confirmed, or waiting behind a wall.
         AND NOT EXISTS (SELECT 1 FROM essential_locations l
                         WHERE l.government_id = g.id AND l.website_candidate_id = w.candidate_id
                           AND l.category = 'elections'
                           AND l.verdict IN ('pending', 'confirmed', 'unreadable'))
       ORDER BY g.id
       LIMIT ?2`,
    )
    .bind(opts.afterId ?? "", limit, ...excluded)
    .all<Candidate>();
  let proposed = 0;
  let skipped = 0;
  const seen = new Set<string>();
  for (const t of results) {
    // Two county rows for one town (a consolidated county) would give it two proposals.
    if (seen.has(t.government_id) || !isCountyOfficePage(t.county_url, t.county_label)) {
      skipped++;
      continue;
    }
    seen.add(t.government_id);
    const at = now().toISOString();
    const inserted = await db
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, vendor, method, score, label, found_on_url, crawl_id, source_ref, verdict,
           found_at)
         VALUES (?, ?, 'elections', ?, 'other_site', NULL, ?, ?, ?, NULL, NULL, ?, 'pending', ?)
         ON CONFLICT (government_id, website_candidate_id, category, url) DO NOTHING
         RETURNING id`,
      )
      .bind(
        t.government_id,
        t.candidate_id,
        t.county_url,
        COUNTY_OFFICE_METHOD,
        COUNTY_OFFICE_SCORE,
        `${t.county_name} elections`,
        `essential_locations/${t.county_location_id}`,
        at,
      )
      .first<{ id: number }>();
    if (!inserted) {
      skipped++;
      continue;
    }
    await recordFlowRun(db, {
      flow: ESSENTIALS_COUNTY_FLOW,
      subjectId: t.government_id,
      status: "proposed",
      method: opts.reason,
      detail: {
        website_candidate_id: t.candidate_id,
        location_id: inserted.id,
        county_id: t.county_id,
        county_location_id: t.county_location_id,
      },
    });
    // A live guess keeps the town from confirmed_none until verify has judged it.
    await refreshEssentials(db, t.government_id, t.candidate_id, at);
    proposed++;
  }
  const last = results[results.length - 1];
  return { proposed, skipped, next: results.length === limit && last ? last.government_id : null };
}
