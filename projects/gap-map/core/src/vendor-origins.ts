/**
 * Found websites whose stored URL sits on a hosting vendor's origin (isVendorOriginHost:
 * ky-independence.civicplus.com, bisgreengovprd.wpenginepowered.com) instead of the government's
 * own domain — the worklist for re-verifying them under the origin-aware ranking
 * (GET /admin/websites/vendor-origins, scripts/vendor-origins.mjs). Reads only.
 * @module
 */
import { VENDOR_ORIGIN_DOMAINS, isVendorOriginHost, websiteHostRank } from "./cisa-dotgov.js";
import type { GovernmentIdentity } from "./website-assess.js";
import { normalizeCandidateUrl } from "./website-verify.js";

/** Most governments one page of the vendor-origin worklist returns. */
export const MAX_VENDOR_ORIGIN_LIST = 500;

/** Government ids per accepted-candidate lookup: well inside D1's 100 bound parameters. */
const CANDIDATE_CHUNK = 90;

/** One accepted candidate of a government on the worklist. */
export interface VendorOriginCandidate {
  id: number;
  url: string;
  final_url: string | null;
  source: string;
  verified_at: string | null;
  /**
   * True when re-verifying this candidate can store its url in front of a vendor origin: the
   * same test as the verifier's (a host off any vendor origin that carries the government's
   * name and no department word, websiteHostRank 2; a bare census host gets http:// first).
   */
  own_domain: boolean;
}

export interface VendorOriginWebsite {
  government_id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
  website_url: string;
  /** The candidate the website came from. */
  candidate_id: number | null;
  /** Every accepted candidate of the government, the website's own included. */
  accepted: VendorOriginCandidate[];
  /**
   * Pending candidates (a research proposal, a new directory row). The cron leaves these alone
   * while the government has a website (they wait as alternates), so they are checked only when
   * asked for by id (POST /admin/websites/verify).
   */
  pending: VendorOriginCandidate[];
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function onOrigin(url: string | null): boolean {
  const host = hostOf(url);
  return host !== null && isVendorOriginHost(host);
}

function ownDomain(url: string, gov: GovernmentIdentity): boolean {
  const own = normalizeCandidateUrl(url);
  return own !== null && !onOrigin(own) && websiteHostRank(own, gov) === 2;
}

/**
 * Active governments with a found website on a vendor origin, most populous first, each with its
 * accepted and pending candidates. SQL narrows to URLs containing a vendor domain; the exact host check drops
 * the rest (a domain named only in the path), so a page may hold fewer than `limit` items —
 * page on with `offset += limit` (the clamped `limit` returned) until a page of SQL rows comes back short (`done`).
 */
export async function vendorOriginWebsites(
  db: D1Database,
  f: { state?: string | null; limit: number; offset?: number },
): Promise<{ items: VendorOriginWebsite[]; done: boolean; limit: number }> {
  const limit = Math.max(1, Math.min(Math.floor(f.limit), MAX_VENDOR_ORIGIN_LIST));
  const offset = Math.max(0, Math.floor(f.offset ?? 0));
  const { results } = await db
    .prepare(
      `SELECT g.id government_id, g.name, g.gov_type, g.state, g.population,
              w.website_url, w.candidate_id
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       WHERE g.is_active = 1 AND w.status = 'found' AND w.website_url IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(?1) d
                     WHERE instr(lower(w.website_url), d.value) > 0)
         AND (?2 IS NULL OR g.state = ?2)
       ORDER BY g.population DESC, g.id LIMIT ?3 OFFSET ?4`,
    )
    .bind(JSON.stringify(VENDOR_ORIGIN_DOMAINS), f.state ?? null, limit, offset)
    .all<Omit<VendorOriginWebsite, "accepted" | "pending">>();
  const done = results.length < limit;
  const rows = results.filter((r) => onOrigin(r.website_url));
  const byGov = new Map<
    string,
    { accepted: VendorOriginCandidate[]; pending: VendorOriginCandidate[] }
  >(rows.map((r) => [r.government_id, { accepted: [], pending: [] }]));
  const govs = new Map<string, GovernmentIdentity>(rows.map((r) => [r.government_id, r]));
  const ids = [...byGov.keys()];
  for (let i = 0; i < ids.length; i += CANDIDATE_CHUNK) {
    const chunk = ids.slice(i, i + CANDIDATE_CHUNK);
    const { results: cands } = await db
      .prepare(
        `SELECT id, government_id, verdict, url, final_url, source, verified_at FROM website_candidates
         WHERE verdict IN ('accepted', 'pending') AND government_id IN (${chunk.map(() => "?").join(", ")})
         ORDER BY government_id, id`,
      )
      .bind(...chunk)
      .all<
        Omit<VendorOriginCandidate, "own_domain"> & {
          government_id: string;
          verdict: "accepted" | "pending";
        }
      >();
    for (const { government_id, verdict, ...c } of cands) {
      const gov = govs.get(government_id);
      const lists = byGov.get(government_id);
      if (gov && lists) lists[verdict].push({ ...c, own_domain: ownDomain(c.url, gov) });
    }
  }
  return {
    items: rows.map((r) => ({
      ...r,
      ...(byGov.get(r.government_id) ?? { accepted: [], pending: [] }),
    })),
    done,
    limit,
  };
}
