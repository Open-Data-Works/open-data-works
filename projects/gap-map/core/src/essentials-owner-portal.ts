/**
 * A town whose website is a page on another government's site (a county's page about the town) shows
 * that site's menu, and the menu links the county's own portals. Such a link is not the town's
 * (chief, 2026-12-24: ten towns showed their county's meetings, permits or records portal).
 *
 * Narrow on purpose. All of it must hold: the portal is the site owner's (its address names the owner,
 * or it is the owner's own confirmed portal), and the owner's homepage has the same link with the
 * same words, so it belongs to the site's template, and the town's stored pages have it in no
 * other words, and the address does not name the town. A link the page makes for the town itself stays
 * (Darwin MN: "submitted minutes are found HERE", on the county's AgendaCenter), and so do a state's
 * services. Reads stored pages only.
 * @module
 */
import { STATE_HOST_RE } from "./essentials-detect.js";
import { outboundAnchors } from "./html.js";
import { samePageKey, storedPages, type StoredPage } from "./essentials-link-evidence.js";
import { norm, selfNames, type GovName } from "./other-government.js";
import { hostSql, siteHostOf } from "./site-refusals.js";
import { vendorStanding, type VendorCategory } from "./vendors.js";

export interface OwnerPortal {
  /** The government whose site and portal it is. */
  owner_id: string;
  /** Its stored homepage (R2) with the same link. */
  key: string;
}

/** The same portal, whatever session an ASP.NET address carries: `/(S(uoiihs0e...))/`. */
const portalKey = (url: string): string =>
  samePageKey(url.replace(/\/\(S\([a-z0-9]+\)\)(?=\/)/i, ""));
/** The front page of a host, and not a page of it such as `/union.php`. */
const isFrontPage = (url: string): boolean =>
  /^https?:\/\/[^/?#]+\/?((index|default|home)(\.[a-z]{3,5})?\/?)?(#.*)?$/i.test(url);
/**
 * Whether the address names this owner. Three letters are found in many words ("lee"), so a name that
 * short needs its "co" or "county".
 */
const namesOwner = (address: string, owner: GovName): boolean =>
  selfNames(owner).some((n) => address.includes(n.length > 3 ? n : `${n}co`));
/** Whether it names the town: "cityofadams" does on Adams County's site, "adamscountyin" does not. */
const namesTown = (address: string, town: GovName): boolean =>
  selfNames(town).some((n) =>
    address.replaceAll(`${n}county`, "").replaceAll(`${n}parish`, "").includes(n),
  );
const words = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Whether a link on a town's page is its site owner's own portal, from the site's menu; else null. */
export async function ownerPortal(
  db: D1Database,
  bucket: R2Bucket,
  loc: {
    government_id: string;
    website_candidate_id: number;
    gov_name: string;
    gov_type: string;
    category: string;
    method: string;
    url: string;
    label: string | null;
    state: string;
    website_url: string | null;
  },
): Promise<OwnerPortal | null> {
  if (loc.method !== "vendor_link" || !loc.website_url || !words(loc.label ?? "")) return null;
  const host = siteHostOf(loc.website_url);
  if (host === null || isFrontPage(loc.website_url)) return null;
  const portalHost = siteHostOf(loc.url);
  // A county's own host may look like a state's (adamscounty.in.gov).
  if (portalHost === null || (portalHost !== host && STATE_HOST_RE.test(portalHost))) return null;
  const { results: owners } = await db
    .prepare(
      `SELECT g.id, g.name, g.gov_type AS govType, w.website_url, w.candidate_id,
              (SELECT c.evidence_r2_prefix FROM essential_crawls c
               WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id
                 AND c.pages_fetched > 0 AND c.evidence_r2_prefix IS NOT NULL
               ORDER BY c.id DESC LIMIT 1) AS prefix
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       WHERE g.state = ? AND g.is_active = 1 AND g.id <> ? AND w.status = 'found'
         AND ${hostSql("w.website_url")} = ?
       ORDER BY g.gov_type = 'county' DESC, g.id LIMIT 200`,
    )
    .bind(loc.state, loc.government_id, host)
    .all<{
      id: string;
      name: string;
      govType: string;
      website_url: string;
      candidate_id: number;
      prefix: string | null;
    }>();
  const owner = owners.find((o) => isFrontPage(o.website_url));
  if (!owner?.prefix) return null;
  const portal = portalKey(loc.url);
  const address = norm(portal);
  if (namesTown(address, { id: loc.government_id, name: loc.gov_name, govType: loc.gov_type }))
    return null;
  if (!namesOwner(address, owner)) {
    if (vendorStanding(loc.category as VendorCategory, loc.url) !== "portal") return null;
    const { results: theirs } = await db
      .prepare(
        `SELECT url FROM essential_locations
         WHERE government_id = ? AND website_candidate_id = ? AND verdict = 'confirmed' LIMIT 100`,
      )
      .bind(owner.id, owner.candidate_id)
      .all<{ url: string }>();
    if (!theirs.some((l) => portalKey(l.url) === portal)) return null;
  }
  const wordsOn = (page: StoredPage): string[] =>
    [...outboundAnchors(page.html, page.finalUrl)]
      .filter((l) => portalKey(l.url) === portal)
      .map((l) => words(l.text));
  const menu = await storedPageAt(bucket, owner.prefix, owner.website_url);
  if (menu === null) return null;
  const said = new Set(wordsOn(menu));
  if (!said.has(words(loc.label ?? ""))) return null;
  // The town's pages may link the same address itself, in its own words ("Town of Union minutes").
  const crawl = await db
    .prepare(
      `SELECT evidence_r2_prefix AS prefix FROM essential_crawls
       WHERE government_id = ? AND website_candidate_id = ? AND pages_fetched > 0
         AND evidence_r2_prefix IS NOT NULL ORDER BY id DESC LIMIT 1`,
    )
    .bind(loc.government_id, loc.website_candidate_id)
    .first<{ prefix: string }>();
  if (!crawl) return null;
  const front = samePageKey(loc.website_url);
  const folder = `${front.replace(/\/(index|default|home)\.[a-z]+$|\.[a-z]{3,5}$/, "")}/`;
  let inMenu = false;
  for await (const page of storedPages(bucket, crawl.prefix)) {
    const at = [samePageKey(page.url), samePageKey(page.finalUrl)];
    const isFront = at.includes(front);
    if (!isFront && !at.some((a) => a.startsWith(folder))) continue;
    const linked = wordsOn(page);
    if (linked.some((w) => w !== "" && !said.has(w))) return null;
    // Not on the town's front page: then it is no menu there, and a page of the town's own links it.
    if (isFront) inMenu = linked.includes(words(loc.label ?? ""));
  }
  if (!inMenu) return null;
  return { owner_id: owner.id, key: menu.key };
}

async function storedPageAt(
  bucket: R2Bucket,
  prefix: string,
  url: string,
): Promise<StoredPage | null> {
  const wanted = samePageKey(url);
  for await (const page of storedPages(bucket, prefix))
    if (samePageKey(page.url) === wanted || samePageKey(page.finalUrl) === wanted) return page;
  return null;
}
/** Websites read per call: each may cost a look at another government's homepage. */
export const MAX_OWNER_PORTAL_SITES = 50;

/**
 * Confirmed links that `ownerPortal` turns down, for `essentials-requeue.mjs --reject`. Reads only;
 * paged by `after`, a government id.
 */
export async function ownerPortalLocations(
  db: D1Database,
  bucket: R2Bucket,
  after = "",
): Promise<{
  locations: ({ id: number; government: string; category: string; url: string } & OwnerPortal)[];
  sites: number;
  next: string | null;
}> {
  // A website in a folder of a host: only there can the site be another government's.
  const { results: sites } = await db
    .prepare(
      `SELECT w.government_id, w.candidate_id AS website_candidate_id, w.website_url,
              g.name AS gov_name, g.gov_type, g.state
       FROM government_websites w JOIN governments g ON g.id = w.government_id
       WHERE w.government_id > ? AND w.status = 'found' AND w.website_url LIKE 'http%://%/_%'
         AND EXISTS (SELECT 1 FROM essential_locations l
                     WHERE l.government_id = w.government_id AND l.method = 'vendor_link'
                       AND l.website_candidate_id = w.candidate_id AND l.verdict = 'confirmed')
       ORDER BY w.government_id LIMIT ${MAX_OWNER_PORTAL_SITES}`,
    )
    .bind(after)
    .all<{
      government_id: string;
      website_candidate_id: number;
      website_url: string;
      gov_name: string;
      gov_type: string;
      state: string;
    }>();
  const locations = [];
  for (const s of sites) {
    if (isFrontPage(s.website_url)) continue;
    const { results } = await db
      .prepare(
        `SELECT id, category, method, url, label FROM essential_locations
         WHERE government_id = ? AND website_candidate_id = ? AND method = 'vendor_link'
           AND verdict = 'confirmed' ORDER BY id LIMIT 20`,
      )
      .bind(s.government_id, s.website_candidate_id)
      .all<{ id: number; category: string; method: string; url: string; label: string | null }>();
    for (const l of results) {
      const found = await ownerPortal(db, bucket, { ...s, ...l });
      if (found)
        locations.push({
          ...{
            id: l.id,
            government: `${s.gov_name}, ${s.state}`,
            category: l.category,
            url: l.url,
          },
          ...found,
        });
    }
  }
  const next = sites.length === MAX_OWNER_PORTAL_SITES ? sites.at(-1)!.government_id : null;
  return { locations, sites: sites.length, next };
}
