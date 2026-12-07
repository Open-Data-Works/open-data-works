// Pennsylvania Office of Open Records, "Find Agency Open Records Officers": every local agency
// registers an Open Records Officer and, in the same record, its website — or the statement that
// "the agency does not maintain an Internet website". A public directory of the Commonwealth
// (Right-to-Know Law); no terms of use, and robots.txt has no rule against it (checked
// 2026-10-15, lead: OK as an additional source).
//
// Reads the county listings of local agencies (67 pages), then the info page of every borough,
// township and city. Each record carries a "Last Updated" date and many are years old, so:
//   - a website in the record is a lead for the verifier whatever its age;
//   - "does not maintain an Internet website" counts as an absence only when the record was
//     updated within the last two years (lead's rule, 2026-10-15); older statements are dropped
//     (Henderson Township's 2018 record said "no website" and it now has a .gov).
// A blank here is a research hint, not evidence: 17 of the first 33 blanks named a government
// with a verified website. Blanks are not sent; the website leads still are.
export const blanksAreEvidence = false;
export const sourceUrl = "https://www.openrecords.pa.gov/RTKL/AOROSearch.cfm";
const ORIGIN = "https://www.openrecords.pa.gov/RTKL";
// PA_OOR_COUNTIES="1,2" limits the crawl to those county numbers (a trial run).
const COUNTIES = process.env.PA_OOR_COUNTIES
  ? process.env.PA_OOR_COUNTIES.split(",").map(Number)
  : Array.from({ length: 67 }, (_, i) => i + 1);
const PAUSE_MS = 500;
const MAX_STATEMENT_AGE_DAYS = 730;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const MUNICIPAL = /(?:\b(?:Borough|Township|City)|^City of .+|^Township of .+|^Borough of .+)$/i;
const NOT_MUNICIPAL =
  /authority|school|district|police|fire|library|council|commission|department|county/i;

export async function fetchPages(get) {
  const polite = async (url) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const body = await get(url);
        await pause(PAUSE_MS);
        return body;
      } catch (e) {
        if (attempt >= 2) throw e;
        await pause(2000 * (attempt + 1));
      }
    }
  };
  const ids = new Map();
  const pages = [];
  for (const c of COUNTIES) {
    const url = `${ORIGIN}/AOROSearch.cfm?action=search&agency=&county=${c}&type=Local`;
    const body = await polite(url);
    pages.push({ url, body });
    for (const m of body.matchAll(/AOROInfo\.cfm\?id=(\d+)[^>]*>\s*([^<]+?)\s*</g)) {
      const name = m[2].replace(/&amp;/g, "&");
      if (MUNICIPAL.test(name) && !NOT_MUNICIPAL.test(name)) ids.set(m[1], name);
    }
  }
  const fetchedAt = new Date().toISOString();
  for (const id of ids.keys()) {
    const url = `${ORIGIN}/AOROInfo.cfm?id=${id}`;
    pages.push({ url, body: await polite(url), fetchedAt });
  }
  return pages;
}

const text = (html) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** A website as written ("www.x.org", "http://x.org/") → a URL, or "" for none. */
function site(raw) {
  const s = raw.trim().replace(/[;,.]+$/, "");
  if (!s || /^(?:n\/?a|none)$/i.test(s)) return "";
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

export function parse(pages) {
  const out = [];
  for (const p of pages) {
    if (!p.url.includes("AOROInfo.cfm")) continue;
    const t = text(p.body);
    const rec =
      /Agency Open Records Officer Info \(Last Updated: (\d\d)\/(\d\d)\/(\d{4})\)\s+Agency: (.+?) Officer:/.exec(
        t,
      );
    if (!rec) continue;
    const updated = new Date(`${rec[3]}-${rec[1]}-${rec[2]}T00:00:00Z`);
    const county = /\bCounty: ([A-Za-z .'-]+?) Municipality:/.exec(t)?.[1]?.trim() ?? "";
    const website = site(/\bWebsite:\s*(\S*)\s+Address:/.exec(t)?.[1] ?? "");
    const none = /does not maintain an Internet website/i.test(t);
    const fetched = new Date(p.fetchedAt ?? Date.now());
    const recent = (fetched - updated) / 86_400_000 <= MAX_STATEMENT_AGE_DAYS;
    if (!county) continue;
    if (website) out.push({ name: rec[4].trim(), county, website, ref: p.url });
    else if (none && recent) out.push({ name: rec[4].trim(), county, website: "", ref: p.url });
  }
  return out;
}
