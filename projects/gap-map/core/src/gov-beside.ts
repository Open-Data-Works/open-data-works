/**
 * Governments with a .gov address accepted beside the website we show, when that one is not a .gov.
 * Often the .gov is the same site at its new address; sometimes it is another office's, an older
 * site or a second one (bakerfl.gov beside bakercountyfl.org). This lists the pairs for a look at
 * their stored pages (scripts read those with GET /admin/websites/stored-pages/:id). Reads only.
 * @module
 */

/** Most pairs one listing returns. */
export const MAX_GOV_BESIDE_LIST = 500;

export interface GovBesidePage {
  candidate_id: number;
  url: string;
  final_url: string | null;
  verified_at: string | null;
  title: string | null;
  reasons: string | null;
  /** Whether that check's page is stored. */
  stored: number;
}

export interface GovBeside {
  government_id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  /** The website we show. */
  website_url: string;
  current: GovBesidePage;
  gov: GovBesidePage & { source: string };
}

const isGovSql = (url: string) => `(${url} LIKE '%.gov' OR ${url} LIKE '%.gov/%')`;

/** One keyset page of the pairs, by the .gov candidate's government, then its id. */
export async function listGovBeside(
  db: D1Database,
  after: { governmentId: string; candidateId: number },
  limit: number,
): Promise<{ items: GovBeside[]; next_after: string | null }> {
  const n = Math.max(1, Math.min(Math.floor(limit) || 1, MAX_GOV_BESIDE_LIST));
  type Row = Record<string, string | number | null>;
  const { results } = await db
    .prepare(
      `SELECT g.id AS government_id, g.name, g.gov_type, g.state, g.county_name, w.website_url,
              c.id AS g_id, c.url AS g_url, c.final_url AS g_final, c.verified_at AS g_at,
              c.page_title AS g_title, c.reasons AS g_reasons, c.source AS g_source,
              c.evidence_r2_key IS NOT NULL AS g_stored,
              o.id AS o_id, o.url AS o_url, o.final_url AS o_final, o.verified_at AS o_at,
              o.page_title AS o_title, o.reasons AS o_reasons,
              o.evidence_r2_key IS NOT NULL AS o_stored
       FROM website_candidates c
       JOIN government_websites w ON w.government_id = c.government_id AND w.status = 'found'
        AND w.candidate_id <> c.id
       JOIN website_candidates o ON o.id = w.candidate_id
       JOIN governments g ON g.id = c.government_id AND g.is_active = 1
       WHERE c.verdict = 'accepted' AND c.government_id >= ?1
         AND (c.government_id > ?1 OR c.id > ?2)
         AND ${isGovSql("COALESCE(c.final_url, c.url)")} AND NOT ${isGovSql("w.website_url")}
       ORDER BY c.government_id, c.id LIMIT ?3`,
    )
    .bind(after.governmentId, after.candidateId, n)
    .all<Row>();
  const page = (r: Row, p: "g" | "o"): GovBesidePage => ({
    candidate_id: r[`${p}_id`] as number,
    url: r[`${p}_url`] as string,
    final_url: r[`${p}_final`] as string | null,
    verified_at: r[`${p}_at`] as string | null,
    title: r[`${p}_title`] as string | null,
    reasons: r[`${p}_reasons`] as string | null,
    stored: r[`${p}_stored`] as number,
  });
  const items = results.map((r) => ({
    government_id: r["government_id"] as string,
    name: r["name"] as string,
    gov_type: r["gov_type"] as string,
    state: r["state"] as string,
    county_name: r["county_name"] as string | null,
    website_url: r["website_url"] as string,
    current: page(r, "o"),
    gov: { ...page(r, "g"), source: r["g_source"] as string },
  }));
  const last = items.length === n ? items.at(-1)! : null;
  return { items, next_after: last ? `${last.government_id}:${last.gov.candidate_id}` : null };
}
