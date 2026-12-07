// The county-pages check (scripts/county-pages.mjs --state ST writes its input): for every
// county whose official website was read, each of its townships and municipalities, with the
// page the county's site devotes to it or links for it — or "" when the site has none. Loaded as
// slug `<st>_county_pages` (publisher `directory_<st>_county_pages`): a page becomes a candidate;
// a blank is the absence "confirmed no website" requires beside the probe and Wikipedia (a
// dedicated county page is the government's website, and only this check sees it; user decision
// 2026-10-11). A county whose site could not be read contributes nothing, so its governments
// cannot be confirmed.
//
// The bundle holds every page the crawler read, byte for byte as served, plus its summary; a
// page row is kept only if a stored page of that county links it.
import { readFileSync } from "node:fs";
import { option } from "../lib/admin.mjs";

const SUMMARY_URL = "county-pages:summary";
let input = null;
export function configure(args) {
  const file = option(args, "pages", "");
  if (!file) throw new Error("the county-pages check needs --pages <county-pages.json>");
  input = JSON.parse(readFileSync(file, "utf8"));
}

export const sourceUrlFor = () => input.checks[0]?.homepage ?? "";

/** The crawler already read the pages: they are the bundle, with the summary of each county. */
export async function fetchPages() {
  return [
    ...input.pages,
    { url: SUMMARY_URL, body: JSON.stringify({ state: input.state, checks: input.checks }) },
  ];
}

export function parse(pages) {
  const summary = pages.find((p) => p.url === SUMMARY_URL);
  if (!summary) return [];
  const bodies = new Map(pages.map((p) => [p.url, p.body.toLowerCase()]));
  const rows = [];
  for (const check of JSON.parse(summary.body).checks) {
    const read = check.pages.map((u) => bodies.get(u) ?? "");
    for (const g of check.governments) {
      const ref = `${check.county}:${g.name}`.slice(0, 200);
      if (!g.website) {
        rows.push({ name: g.name, county: check.county, website: "", ref });
        continue;
      }
      const u = new URL(g.website);
      const sameSite = u.hostname === new URL(check.homepage).hostname;
      const needle = (sameSite ? u.pathname : u.hostname.replace(/^www\./, "")).toLowerCase();
      if (needle.length > 1 && read.some((b) => b.includes(needle)))
        rows.push({ name: g.name, county: check.county, website: g.website, ref });
    }
  }
  return rows;
}
