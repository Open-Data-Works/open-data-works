// Michigan Townships Association, "Find a Township": a blank search returns all 1,240
// townships with county, website and the 5-digit county-subdivision code.
export const sourceUrl = "https://michigantownships.org/find-a-township/";

export async function fetchPages(get, post) {
  const body = await post(sourceUrl, { township: "", county: "", submit: "Search" });
  return [{ url: `${sourceUrl} (POST, blank search)`, body }];
}

const text = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&rsquo;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

export function parse(pages) {
  const rows = [];
  const entry =
    /<div><a [^>]*href='\?fips=(\d+)'>([^<]+)<\/a><\/div><div>([^<]*)<\/div><div>([\s\S]*?)<\/div>/g;
  for (const p of pages) {
    for (const [, fips, name, county, site] of p.body.matchAll(entry)) {
      const href = /href='([^']*)'/.exec(site)?.[1] ?? "";
      rows.push({ name: text(name), county: text(county), website: href.trim(), ref: fips });
    }
  }
  return rows;
}
