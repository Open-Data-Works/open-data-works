// County governments' own pages listing the townships (or towns) in the county, one state at a
// time — for states with no statewide directory (Indiana trustees, Illinois, Kansas, Minnesota,
// the Dakotas). A research agent finds each county's listing and reads it into a results file
// (--listings FILE, shape below); this module fetches every listing page itself and stores it
// raw, so the bundle carries the page each row was read from. Loaded as slug
// `<st>_county_listings` (publisher `directory_<st>_county_listings`).
//
// Two guards keep an agent's misreading out of the directory:
// - a website is kept only if the stored page actually links to that host;
// - a township "listed without a website" counts only if the page names it, and only from a
//   listing that links township websites at all (links_websites) — a bare contact list says
//   nothing about websites.
// A listing the script cannot fetch contributes nothing.
//
// Results file:
// { "state": "IN", "counties": [
//   { "county": "Adams", "listing_url": "https://…/townships", "links_websites": true,
//     "townships": [{ "name": "Blue Creek Township", "website": "https://…" },
//                   { "name": "French Township", "website": "" }] },
//   { "county": "Allen", "listing_url": null, "note": "no county page lists its townships" } ] }
import { readFileSync } from "node:fs";

let input = null;
export function configure(args) {
  const i = args.indexOf("--listings");
  if (i < 0 || !args[i + 1]) throw new Error("county listings need --listings <results.json>");
  input = JSON.parse(readFileSync(args[i + 1], "utf8"));
}

// The upload needs an http(s) source_url: the first listing read (the bundle holds them all).
export const sourceUrlFor = () => input.counties.find((c) => c.listing_url)?.listing_url ?? "";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchPages(get) {
  const pages = [];
  for (const c of input.counties) {
    if (!c.listing_url) continue;
    const reading = {
      county: c.county,
      links_websites: Boolean(c.links_websites),
      townships: c.townships ?? [],
    };
    try {
      pages.push({ url: c.listing_url, body: await get(c.listing_url), reading });
    } catch (err) {
      process.stderr.write(`${c.county}: ${err.message}\n`);
      pages.push({ url: c.listing_url, body: "", error: String(err), reading });
    }
    await pause(300);
  }
  return pages;
}

const host = (u) => {
  try {
    return new URL(/^https?:\/\//i.test(u) ? u : `http://${u}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const plain = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
const coreName = (name) =>
  name
    .toLowerCase()
    .replace(/\b(charter )?(township|twp\.?|town|of)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function parse(pages) {
  const rows = [];
  for (const p of pages) {
    if (!p.body) continue;
    const text = plain(p.body);
    const hrefs = p.body.toLowerCase();
    for (const t of p.reading.townships) {
      const website = (t.website ?? "").trim();
      const ref = `${p.reading.county}:${t.name}`.slice(0, 200);
      if (website) {
        const h = host(website);
        // A page on the listing's own site (Warren County's /1261/Brokenstraw-Township) is
        // linked relatively: its path must be among the links. Another site: its host.
        const own = h && h === host(p.url);
        const path = own ? new URL(website).pathname.toLowerCase() : "";
        if (h && (own ? path.length > 1 && hrefs.includes(path) : hrefs.includes(h))) {
          rows.push({ name: t.name, county: p.reading.county, website, ref });
        }
      } else if (p.reading.links_websites && coreName(t.name) && text.includes(coreName(t.name))) {
        rows.push({ name: t.name, county: p.reading.county, website: "", ref });
      }
    }
  }
  return rows;
}
