#!/usr/bin/env node
// Finds the pages a county's official website devotes to each of its municipalities and
// townships (warrencountypa.gov/1261/Brokenstraw-Township, co.fulton.pa.us/municipalities-ayr-
// township.php) — such a page is that government's website when it has none of its own (user
// decision 2026-10-11), and neither the address probe, Wikipedia nor a state directory sees it.
// Needs core built: pnpm turbo build --filter=@gap-map/core
//
//   node projects/gap-map/scripts/county-pages.mjs --state PA [--out FILE] [--counties A,B]
//
// For every county of the state whose website is verified: reads its homepage and the pages it
// links whose link text or address says municipalities / townships / boroughs / cities /
// communities / local government, and keeps each link whose text is exactly one of that
// county's governments ("Brokenstraw Township", "Borough of Bear Lake") — on the county's site
// (a dedicated page) or off it (the government's own site, linked by its county). Writes a
// county-listings results file (directories/county_listings.mjs); load it with
//   node projects/gap-map/scripts/load-directory.mjs <st>_county_listings --listings FILE
// which fetches every listing page again and stores it raw. Rows become `directory` candidates
// for the verifier; no blanks are recorded (links_websites is false: a county page that does
// not link a government says nothing about whether it has a site). The same file is the
// county-pages check, which does record them:
//   node projects/gap-map/scripts/load-directory.mjs <st>_county_pages --pages FILE
// (directories/county_pages.mjs): for every county whose site was read, each government with no
// page there gets an absence — required before "confirmed no website" (website-absence.ts).
// Reads only; writes the file.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import {
  MAX_GOVERNMENT_LIST,
  TOWNSHIP_PATH_RE,
  bareTownshipLookup,
  dropOfficeWords,
  nameForms,
  normalizeText,
  prioritizeSitemaps,
  pageBaseUrl,
} from "../core/dist/index.js";
import { RobotsRefused, SiteRefusedBefore, politeFetcher } from "./lib/polite-request.mjs";

const args = process.argv.slice(2);
const call = adminClient(args);
const state = option(args, "state", "").toUpperCase();
if (!/^[A-Z]{2}$/.test(state)) {
  process.stderr.write("usage: county-pages.mjs --state ST [--out FILE] [--counties A,B]\n");
  process.exit(2);
}
const onlyCounties = new Set(
  option(args, "counties", "")
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean),
);
const out = option(args, "out", join(tmpdir(), `${state.toLowerCase()}-county-pages.json`));
/** Known once the counties are (below), before the first page is asked for. */
let refusedBefore = () => true;
const { politeFetch } = politeFetcher({ refusedBefore: (url) => refusedBefore(url) });

async function governments(extra) {
  const all = [];
  for (let offset = 0; ; offset += MAX_GOVERNMENT_LIST) {
    const qs = new URLSearchParams({
      state,
      limit: String(MAX_GOVERNMENT_LIST),
      offset: String(offset),
      ...extra,
    });
    const { governments: page } = await call("GET", `/admin/governments?${qs}`);
    all.push(...page);
    if (page.length < MAX_GOVERNMENT_LIST) return all;
  }
}

/** Pages robots.txt or an earlier refusal kept us from, in the whole run. */
let closed = 0;
async function fetchPage(url) {
  try {
    const res = await politeFetch(url, {
      headers: { Accept: "text/html,*/*" },
      timeoutMs: 20_000,
    });
    if (!res.ok) return null;
    return { url: res.url, body: (await res.text()).slice(0, 2_000_000) };
  } catch (err) {
    if (err instanceof RobotsRefused || err instanceof SiteRefusedBefore) {
      closed++;
      process.stderr.write(`${err.message}\n`);
    }
    return null;
  }
}

/**
 * Every <a href>…</a> on the page, resolved: { url, texts } — the link text, and its aria-label
 * or title, the quoted part if any ("Detail page for 'Abbott Township'" under a "Read More").
 */
function links(page) {
  const found = [];
  const clean = (t) =>
    t
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&#0?39;|&apos;|&#8217;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;|&#160;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const base = pageBaseUrl(page.body, null, page.url);
  for (const m of page.body.matchAll(
    /<a\b([^>]*?)href\s*=\s*["']([^"'#]+)["']([^>]*)>([\s\S]*?)<\/a>/gi,
  )) {
    try {
      const url = new URL(m[2].replace(/&amp;/g, "&"), base);
      if (!/^https?:$/.test(url.protocol)) continue;
      const texts = [clean(m[4])];
      for (const a of (m[1] + m[3]).matchAll(/\b(?:aria-label|title)\s*=\s*"([^"]*)"/gi)) {
        const v = clean(a[1]);
        texts.push(/'([^']+)'/.exec(v)?.[1] ?? v);
      }
      found.push({ url: url.href, texts: texts.filter(Boolean) });
    } catch {
      // not a URL
    }
  }
  return found;
}

const host = (u) => new URL(u).hostname.replace(/^www\./, "").toLowerCase();
// Plural or generic words only: "Ayr Township" is a government, "Townships" an index.
const INDEX_RE =
  /municipal|townships\b|boroughs\b|cities\b|villages\b|communities|local[ -]government|\btowns\b/i;
// In an address the singular is an index too: deltacountymi.gov/township-information/.
const PATH_INDEX_RE = /municipal|township|borough|cities|villages|communities|local-government/i;
// Sections that list townships, where a bare name is a township's.
const TOWNSHIP_SECTION_RE = /township|county[-_]?directory|officials|local[-_]?gov/i;
// Sections whose pages are about something other than a government: elections and maps,
// taxes, roads, public safety, courts, records.
const OTHER_SUBJECT_RE =
  /voter|precinct|election|polling|ballot|maps?\b|gis|assess|tax|treasur|auditor|road|highway|engineer|fire|police|sheriff|ems\b|court|clerk|record|cemeter|school|park|library|budget|minutes|agenda|ordinance|plat|zoning/i;
// Menus that often hold the municipalities page (Warren County: Community → Bear Lake Borough).
const WEAK_INDEX_RE = /\bcommunity\b|\bgovernment\b/i;
const DOCUMENT_RE = /\.(pdf|docx?|xlsx?|jpe?g|png)(\?|$)/i;
// What a link's text may add around the name: "Brokenstraw Township, PA", "Ayr Twp."
const tidy = (t) =>
  normalizeText(t)
    .replace(/\btwp\b/g, "township")
    .replace(/\bboro\b/g, "borough")
    .replace(/ (?:pa|pennsylvania|county|\d+)+ $/g, " ");
// The key a name is compared by: tidied, an office word after it dropped and spaces removed —
// lakecountyin.gov/departments/cedarcreek-township-trustee is Cedar Creek Township's page
// (an independent re-check of a research "none", 2026-10-12).
const keyOf = (t) => dropOfficeWords(tidy(t)).replace(/ /g, "");

const counties = (await governments({ gov_type: "county", status: "found" })).filter(
  (c) => c.website_url && (onlyCounties.size === 0 || onlyCounties.has(c.county_name ?? "")),
);
const locals = (await governments({})).filter((g) => g.gov_type !== "county");
const byCounty = new Map();
for (const g of locals) {
  const k = g.county_name ?? "";
  if (!byCounty.has(k)) byCounty.set(k, []);
  byCounty.get(k).push(g);
}
process.stdout.write(`${state}: ${counties.length} counties with a website\n`);
refusedBefore = await refusingSites(args, { governmentIds: counties.map((c) => c.id) });

// counties: listing-shaped (directories/county_listings.mjs); checks + pages: every county read
// and every page read, for the county-pages check (directories/county_pages.mjs).
const result = { state, counties: [], checks: [], pages: [] };
let total = 0;
for (const county of counties) {
  const govs = byCounty.get(county.county_name ?? "") ?? [];
  // A link text names a government when, tidied, it is one of its typed phrases exactly — or,
  // for a city or town, its bare name when that is distinctive: county sites link towns by name
  // alone (boonecountyar.com/zinc; Crittenden County's "ANTHONYVILLE"; Arkansas spot-check,
  // 2026-10-12). A wrong match only adds a candidate for the verifier, never a confirmation.
  const phrases = new Map();
  const claim = (k, g) => phrases.set(k, phrases.has(k) && phrases.get(k) !== g ? null : g);
  for (const g of govs) {
    const forms = nameForms(g);
    for (const p of forms.phrases) claim(keyOf(p), g); // shared → no one
    if (g.gov_type === "municipal" && !forms.generic)
      for (const n of forms.names) if (n.trim().length >= 4) claim(keyOf(n), g);
  }
  // A township's bare name only within a township section (below): Minnesota counties address
  // township pages by it — ottertailcounty.gov/township/inman/,
  // mcleodcountymn.gov/…/county_directory/helen.php (calibration sample, 2026-10-13). A bare name
  // a city or village of the county also bears is no township's, except under a section that is
  // only townships (core/src/county-pages.ts: Otter Tail County's Bluffton, Deer Creek, Henning).
  const bareTownship = bareTownshipLookup(govs, (g) => nameForms(g).names, keyOf);
  const closedBefore = closed;
  const home = await fetchPage(county.website_url);
  if (!home) {
    result.counties.push({
      county: county.county_name,
      listing_url: null,
      note: closed > closedBefore ? "homepage closed to us" : "homepage unreachable",
    });
    process.stdout.write(`  ${county.county_name}: ${result.counties.at(-1).note}\n`);
    continue;
  }
  const countyHost = host(home.url);
  /** The government a link names, with the text that names it; null: a shared name. */
  const naming = (l, inTownshipSection = false) => {
    for (const t of l.texts) {
      if (t.length > 80) continue;
      const g = phrases.get(keyOf(t));
      if (g !== undefined) return { g, text: t };
      const b = inTownshipSection
        ? bareTownship(t, TOWNSHIP_PATH_RE.test(new URL(l.url).pathname))
        : undefined;
      if (b) return { g: b, text: `${t} Township` };
    }
    return undefined;
  };
  const named = (l) => naming(l)?.g;
  // Index pages: up to two levels below the homepage, at most 12 pages; links that say
  // municipalities/townships first, then the community and government menus.
  const indexKind = (l) => {
    if (host(l.url) !== countyHost || DOCUMENT_RE.test(l.url) || named(l) !== undefined) return 0;
    const path = new URL(l.url).pathname;
    if (l.texts.some((t) => INDEX_RE.test(t)) || PATH_INDEX_RE.test(path)) return 2;
    if (l.texts.some((t) => t.length < 40 && WEAK_INDEX_RE.test(t))) return 1;
    return 0;
  };
  const pages = [home];
  const indexes = new Set();
  let indexesRead = 0;
  let frontier = [home];
  for (let depth = 0; depth < 2 && indexes.size < 12; depth++) {
    const next = [];
    const wanted = frontier
      .flatMap((page) => links(page).map((l) => ({ l, kind: indexKind(l) })))
      .filter((x) => x.kind > 0)
      .sort((a, b) => b.kind - a.kind);
    for (const { l } of wanted) {
      const u = l.url.replace(/#.*$/, "");
      if (indexes.has(u) || u === home.url || indexes.size >= 12) continue;
      indexes.add(u);
      const p = await fetchPage(u);
      if (p) {
        pages.push(p);
        next.push(p);
      }
      indexesRead += p ? 1 : 0;
    }
    frontier = next;
  }
  // The sitemap: every page the site has, at any menu depth (CivicPlus sites bury township
  // pages several menus down — bradfordcountypa.gov/231/Standing-Stone-Township). A page whose
  // address names one government (a path segment "standing-stone-township") is its page; the
  // sitemap files are stored with the pages as the evidence that the site lists them.
  const sitemapPages = [];
  const sitemapUrls = [];
  // Where the site says its sitemap is (robots.txt "Sitemap:"), else the usual place:
  // lakecountyin.gov serves it at /api/vtl/sitemap.
  const origin = new URL(home.url).origin;
  const robots = await fetchPage(`${origin}/robots.txt`);
  // (a relative "Sitemap: /sitemap.xml" — wrightcountymn.gov, crowwing.gov — resolves against the site)
  const declared = robots
    ? [...robots.body.matchAll(/^\s*sitemap:\s*(\S+)/gim)]
        .map((m) => new URL(m[1], origin).href)
        .slice(0, 4)
    : [];
  const queue = declared.length > 0 ? declared : [`${origin}/sitemap.xml`];
  while (queue.length > 0 && sitemapPages.length < 8) {
    const sm = await fetchPage(queue.shift());
    if (!sm || !/<(?:urlset|sitemapindex)\b/i.test(sm.body)) continue;
    sitemapPages.push(sm);
    const locs = [...sm.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) =>
      m[1].replace(/&amp;/g, "&"),
    );
    // Only a few are read: the township and city sitemaps of a large index first.
    if (/<sitemapindex\b/i.test(sm.body)) queue.push(...prioritizeSitemaps(locs).slice(0, 20));
    else sitemapUrls.push(...locs.slice(0, 50_000));
  }
  pages.push(...sitemapPages);
  const decode = (seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg; // a malformed escape in a county's sitemap (Wisconsin, 2026-10-11)
    }
  };
  const segmentName = (seg) =>
    decode(seg)
      .replace(/\.(?:php|aspx?|html?)$/i, "")
      .replace(/[-_+]+/g, " ");
  const sitemapLinks = [];
  for (const u of sitemapUrls) {
    let url;
    try {
      url = new URL(u);
    } catch {
      continue;
    }
    if (host(url.href) !== countyHost || DOCUMENT_RE.test(url.pathname)) continue;
    const segs = url.pathname.split("/").filter(Boolean);
    // The first segment that names a government; the page is the address up to it — unless it
    // sits under a section about something else (lakecountyin.gov/departments/voters/maps-gis/
    // individual-precinct-maps/ross-twp/ is a precinct map, not Ross Township's page).
    for (let i = 0; i < segs.length; i++) {
      if (OTHER_SUBJECT_RE.test(segs.slice(0, i).join("/"))) break;
      let g = phrases.get(keyOf(segmentName(segs[i])));
      let text = segmentName(segs[i]);
      if (g === undefined && TOWNSHIP_SECTION_RE.test(segs.slice(0, i).join("/"))) {
        g = bareTownship(text, TOWNSHIP_PATH_RE.test(segs.slice(0, i).join("/")));
        text = `${text} Township`;
      }
      if (g === undefined) continue;
      const page = `${url.origin}/${segs.slice(0, i + 1).join("/")}${i + 1 < segs.length || url.pathname.endsWith("/") ? "/" : ""}`;
      sitemapLinks.push({
        url: page,
        texts: [text],
        listing: sitemapPages[0]?.url,
      });
      break;
    }
  }

  const seen = new Map(); // government id → { name, website, listing }
  const urlOwners = new Map(); // url → ids of the governments it was linked for
  const linksOf = (page) =>
    page === sitemapPages[0] ? sitemapLinks : sitemapPages.includes(page) ? [] : links(page);
  for (const page of pages) {
    for (const l of linksOf(page)) {
      if (DOCUMENT_RE.test(l.url)) continue;
      const hit = naming(l, TOWNSHIP_SECTION_RE.test(new URL(page.url).pathname));
      if (!hit?.g) continue;
      const g = hit.g;
      const url = l.url.replace(/#.*$/, "");
      // The county's own pages about it must be its own page, not an index or the homepage.
      if (
        host(url) === countyHost &&
        (url === page.url || indexes.has(url) || new URL(url).pathname.length < 3)
      )
        continue;
      if (!seen.has(g.id)) seen.set(g.id, { name: hit.text, website: url, listing: page.url });
      if (!urlOwners.has(url)) urlOwners.set(url, new Set());
      urlOwners.get(url).add(g.id);
    }
  }
  // One page for several governments (a county's "townships" page) is no one's own.
  const own = (r) => r && urlOwners.get(r.website).size === 1;
  const rows = [...seen.values()].filter(own);
  // Read only if the site let us past its homepage — an index page or the sitemap loaded, or
  // it links none: Elkhart County, IN serves its homepage but blocks every inner page (403),
  // where it has a page for each township (2026-10-11). Unread, only the pages found count.
  // A page robots.txt closes may list what the open ones do not: no evidence of absence either.
  const read =
    closed === closedBefore && (indexes.size === 0 || indexesRead > 0 || sitemapPages.length > 0);
  result.pages.push(...pages.map((p) => ({ url: p.url, body: p.body })));
  result.checks.push({
    county: county.county_name,
    homepage: home.url,
    read,
    pages: pages.map((p) => p.url),
    governments: govs
      .map((g) => ({
        name: g.name,
        website: own(seen.get(g.id)) ? seen.get(g.id).website : "",
      }))
      .filter((g) => read || g.website),
  });
  if (!read)
    process.stdout.write(`  ${county.county_name}: inner pages unreachable or closed, no check\n`);
  const perListing = new Map();
  for (const r of rows) {
    if (!perListing.has(r.listing)) perListing.set(r.listing, []);
    perListing.get(r.listing).push({ name: r.name, website: r.website });
  }
  for (const [listing, townships] of perListing)
    result.counties.push({
      county: county.county_name,
      listing_url: listing,
      links_websites: false,
      townships,
    });
  if (perListing.size === 0)
    result.counties.push({
      county: county.county_name,
      listing_url: null,
      note: "no government pages found",
    });
  total += rows.length;
  const onCounty = rows.filter((r) => host(r.website) === countyHost).length;
  process.stdout.write(
    `  ${county.county_name}: ${rows.length}/${govs.length} (${onCounty} on the county site)\n`,
  );
}
writeFileSync(out, JSON.stringify(result, null, 1));
process.stdout.write(`${total} government pages; written to ${out}\n`);
