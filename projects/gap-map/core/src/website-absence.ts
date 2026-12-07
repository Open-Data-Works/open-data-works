/**
 * "No website" with provenance: the mirror of website candidates for governments that have no
 * website at all (most small townships). Each `website_absences` row is one publisher saying so,
 * with where it said it:
 *
 * - a directory row listing the government without a website (directory.ts; publisher = the
 *   directory snapshot's source, e.g. `directory_pa_municipalities`);
 * - a research "none": a researcher searched and found no site (website-research.ts;
 *   publisher `research`, however many sessions agree);
 * - a Wikipedia article whose infobox gives no website (loaded as a directory, publisher
 *   `directory_<st>_wikipedia`);
 * - the address probe: no likely hostname serves a page naming the government
 *   (address-probe.ts; publisher `address_probe`, only where the probe is calibrated).
 *
 * government_websites.status follows from that evidence (refreshNoneStatus), never set by hand:
 *
 * - `none_found`: one publisher says no website. Still in the research queue, where a search
 *   either finds a site or adds the second voice.
 * - `confirmed_none`: no candidate is still a live lead (pending, being checked, or inconclusive
 *   — a site that answered but could not be confirmed), and either
 *   - a researcher searched and found none, and one other publisher agrees; or
 *   - a directory lists it without one, the address probe found nothing, and its Wikipedia
 *     article gives none — all three. (A directory blank and a probe miss alone are not enough:
 *     a small township with an unusual address escapes both — Eden Township, MI, 2026-10-10 —
 *     while Wikipedia listed every such site we found.); or
 *   - a strong probe miss and an empty Wikipedia infobox, for states with no directory: "strong"
 *     only where the probe finds ≥ 85% of the state's known sites and its Wikipedia blanks are
 *     ≤ 3% stale, decided when the probe report is recorded (address-probe.ts; user decision
 *     2026-10-11).
 *   The last two also need the county's website read with no page devoted to the government
 *   (publisher `directory_<st>_county_pages`, scripts/county-pages.mjs): such a page is its
 *   website, and neither the probe, Wikipedia nor a state directory sees it — 4 of 11
 *   Pennsylvania boroughs had one (user decision 2026-10-11). A researcher's "none" already
 *   looks there.
 *   Resolved: counts toward coverage, leaves the research queue.
 * - An accepted website always wins: a `found` government is never touched here, and a website
 *   accepted later replaces either none status (website-verify.ts).
 * @module
 */
import type { CandidateVerdict } from "./website-assess.js";

/**
 * Layer 1 results live in `government_websites` (migration 0005). A government with no row is
 * 'unresolved': readers `LEFT JOIN government_websites w ON w.government_id = g.id` and use
 * these, so a new Census government needs no layer-1 write.
 */
export const WEBSITE_JOIN = "LEFT JOIN government_websites w ON w.government_id = g.id";
export const WEBSITE_STATUS_SQL = "COALESCE(w.status, 'unresolved')";

/** Every value government_websites.status can hold. Owned by code, not a CHECK constraint. */
export const WEBSITE_STATUSES = ["unresolved", "found", "none_found", "confirmed_none"] as const;
export type WebsiteStatus = (typeof WEBSITE_STATUSES)[number];

/** Statuses that count as resolved toward the coverage milestones. */
export const RESOLVED_STATUSES: readonly WebsiteStatus[] = ["found", "confirmed_none"];

/** The address probe's publisher (address-probe.ts re-exports it). */
export const PROBE_PUBLISHER = "address_probe";
/** The probe's publisher where it and Wikipedia are both measured reliable in that state. */
export const STRONG_PROBE_PUBLISHER = "address_probe_strong";
/** A Wikipedia directory's publisher ends with this: `directory_mi_wikipedia`. */
export const WIKIPEDIA_PUBLISHER_SUFFIX = "_wikipedia";
/** The county-pages check's publisher ends with this: `directory_pa_county_pages`. */
export const COUNTY_PAGES_PUBLISHER_SUFFIX = "_county_pages";

/** Candidate verdicts that still might prove a website exists, so block confirmed_none. */
export const LIVE_LEAD_VERDICTS: readonly CandidateVerdict[] = [
  "pending",
  "checking",
  "inconclusive",
  "accepted",
];

/** The publisher of every research "none", whichever session or person recorded it. */
export const RESEARCH_PUBLISHER = "research";

/**
 * A withdrawn absence is kept, renamed to this prefix plus where it came from and its id
 * (`withdrawn_research:812`), with who withdrew it and why appended to its note: history, no
 * longer evidence. Every rule below ignores it, and the original publisher's slot is free again,
 * so a later run can record a fresh absence (website-research.ts withdrawResearchAbsences).
 */
export const WITHDRAWN_PUBLISHER_PREFIX = "withdrawn_";

export interface Absence {
  governmentId: string;
  /** directory | ai | manual */
  source: string;
  publisher: string;
  sourceRef: string;
  note?: string | null;
}

/** One absence, recorded once per (government, publisher); RETURNING id only when new. */
export function absenceStatement(db: D1Database, a: Absence, at: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO website_absences (government_id, source, publisher, source_ref, found_at, note)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (government_id, publisher) DO NOTHING RETURNING id`,
    )
    .bind(
      a.governmentId,
      a.source,
      a.publisher.slice(0, 100),
      a.sourceRef.slice(0, 300),
      at,
      a.note ? a.note.slice(0, 500) : null,
    );
}

const quoted = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");

const said = (publisherCondition: string) =>
  `EXISTS (SELECT 1 FROM website_absences a
           WHERE a.government_id = governments.id AND ${publisherCondition})`;
const likeSuffix = (suffix: string) => `'%${suffix.replace(/_/g, "\\_")}' ESCAPE '\\'`;
const WIKI_LIKE = likeSuffix(WIKIPEDIA_PUBLISHER_SUFFIX);
const COUNTY_PAGES_LIKE = likeSuffix(COUNTY_PAGES_PUBLISHER_SUFFIX);

/**
 * Publishers whose blanks are research hints only: a blank there often means "not filled in"
 * (PA Office of Open Records: 17 of 33 blanks belonged to governments with a verified website).
 * They never count toward confirmation and never move a government off unresolved.
 */
export const HINT_ONLY_PUBLISHERS = ["directory_pa_oor"] as const;
/** An absence that counts as a publisher's voice: not a hint, not withdrawn. */
const NOT_HINT = `a.publisher NOT IN (${quoted(HINT_ONLY_PUBLISHERS)})
  AND a.publisher NOT LIKE '${WITHDRAWN_PUBLISHER_PREFIX.replace(/_/g, "\\_")}%' ESCAPE '\\'`;

/** The status the evidence supports for a government that has no accepted website. */
export const NONE_STATUS_SQL = `CASE
    WHEN NOT EXISTS (SELECT 1 FROM website_candidates c
                     WHERE c.government_id = governments.id
                       AND c.verdict IN (${quoted(LIVE_LEAD_VERDICTS)}))
     AND ((${said(`a.publisher = '${RESEARCH_PUBLISHER}'`)}
           AND (SELECT COUNT(DISTINCT a.publisher) FROM website_absences a
                WHERE a.government_id = governments.id AND ${NOT_HINT}) >= 2)
          OR (${said(`a.publisher LIKE ${COUNTY_PAGES_LIKE}`)}
              AND ((${said(`a.publisher = '${STRONG_PROBE_PUBLISHER}'`)}
                    AND ${said(`a.publisher LIKE ${WIKI_LIKE}`)})
                   OR (${said(`a.publisher IN ('${PROBE_PUBLISHER}', '${STRONG_PROBE_PUBLISHER}')`)}
                       AND ${said(`a.publisher LIKE ${WIKI_LIKE}`)}
                       AND ${said(
                         `a.publisher LIKE 'directory\\_%' ESCAPE '\\'
                          AND a.publisher NOT LIKE ${WIKI_LIKE}
                          AND a.publisher NOT LIKE ${COUNTY_PAGES_LIKE}
                          AND ${NOT_HINT}`,
                       )}))))
      THEN 'confirmed_none'
    WHEN EXISTS (SELECT 1 FROM website_absences a
                 WHERE a.government_id = governments.id AND ${NOT_HINT})
      THEN 'none_found'
    ELSE 'unresolved'
  END`;

/**
 * Re-derives website_status for these governments from their absences and candidates. Found
 * governments are left alone; only rows whose status changes are written. Returns how many.
 */
export function refreshNoneStatusStatement(
  db: D1Database,
  governmentIds: readonly string[],
  at: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO government_websites (government_id, status, updated_at)
       SELECT governments.id, ${NONE_STATUS_SQL}, ?1 FROM governments
       LEFT JOIN government_websites w ON w.government_id = governments.id
       WHERE governments.id IN (SELECT value FROM json_each(?2))
         AND COALESCE(w.status, 'unresolved') <> 'found'
         AND COALESCE(w.status, 'unresolved') <> ${NONE_STATUS_SQL}
       ON CONFLICT (government_id) DO UPDATE SET status = excluded.status,
         updated_at = excluded.updated_at`,
    )
    .bind(at, JSON.stringify([...new Set(governmentIds)]));
}

export async function refreshNoneStatus(
  db: D1Database,
  governmentIds: readonly string[],
  at: string = new Date().toISOString(),
): Promise<number> {
  if (governmentIds.length === 0) return 0;
  const r = await refreshNoneStatusStatement(db, governmentIds, at).run();
  return r.meta?.changes ?? 0;
}

/**
 * Re-derives website_status for every government of one state that has no accepted website:
 * after the rule itself changes, a confirmation no new evidence touches must still be revisited.
 * Returns how many statuses changed.
 */
export async function refreshStateNoneStatus(
  db: D1Database,
  state: string,
  at: string = new Date().toISOString(),
): Promise<number> {
  const r = await db
    .prepare(
      `INSERT INTO government_websites (government_id, status, updated_at)
       SELECT governments.id, ${NONE_STATUS_SQL}, ?1 FROM governments
       LEFT JOIN government_websites w ON w.government_id = governments.id
       WHERE governments.state = ?2
         AND COALESCE(w.status, 'unresolved') <> 'found'
         AND COALESCE(w.status, 'unresolved') <> ${NONE_STATUS_SQL}
       ON CONFLICT (government_id) DO UPDATE SET status = excluded.status,
         updated_at = excluded.updated_at`,
    )
    .bind(at, state)
    .run();
  return r.meta?.changes ?? 0;
}
